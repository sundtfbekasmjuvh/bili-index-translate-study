using System.Diagnostics;
using System.Net.Http;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using BiliIndexTranslate.Core.Localization;
using BiliIndexTranslate.Core.Settings;

namespace BiliIndexTranslate.Core.Translation;

/// <summary>
/// Zero-OCR multimodal vision translation client with progressive <c>〖译文〗</c> → <c>〖原文〗</c>
/// SSE streaming and a strictly volatile in-RAM LRU cache (never persisted to disk).
/// </summary>
public sealed class VisionTranslationService
{
    private const int MaxVolatileEntries = 16;

    private readonly ITranslationTransport _transport;
    private readonly TimeSpan _timeout;
    private readonly HttpRetry _retry;
    private readonly object _cacheGate = new();
    private readonly Dictionary<string, LinkedListNode<(string Key, ImageTranslationResult Value)>> _cacheMap = new(StringComparer.Ordinal);
    private readonly LinkedList<(string Key, ImageTranslationResult Value)> _cacheLru = new();

    public VisionTranslationService(ITranslationTransport transport, TimeSpan? timeout = null, HttpRetry? retry = null)
    {
        _transport = transport;
        _timeout = timeout ?? TimeSpan.FromSeconds(35);
        _retry = retry ?? new HttpRetry();
    }

    public void ClearVolatileCache()
    {
        lock (_cacheGate)
        {
            _cacheMap.Clear();
            _cacheLru.Clear();
        }
    }

    public async Task<ImageTranslationResult> TranslateImageAsync(
        ImageTranslationRequest request,
        CancellationToken ct,
        Action<ImageTranslationDelta>? onDelta = null)
    {
        if (request.Format != ApiFormat.OpenAi)
            throw new TranslationException(DeeplxProtocol.Unsupported("Image translation", request.UseRelay ? RequestRoute.Relay : RequestRoute.Direct, request.Format));

        if (!EndpointResolver.TryResolve(request.BaseUrl, request.UseRelay, request.RelayPrefix, out var endpoint, out var cfgError))
            throw new TranslationException(ErrorText.FromEnglish(TranslationErrorKind.Configuration, cfgError ?? ErrorText.En("Err_InvalidEndpoint"), request.UseRelay ? RequestRoute.Relay : RequestRoute.Direct));

        var route = endpoint!.Route;
        if (string.IsNullOrWhiteSpace(request.ImageDataUrl) || !request.ImageDataUrl.StartsWith("data:image/", StringComparison.OrdinalIgnoreCase))
            throw new TranslationException(ErrorText.Create(TranslationErrorKind.Configuration, "Err_InvalidImage", route));

        var effectiveModel = VisionPromptBuilder.ResolveVisionModel(request.Model);
        var cacheKey = BuildCacheKey(request, effectiveModel);
        if (TryGetCached(cacheKey, out var cached) && cached is not null)
            return cached with { ElapsedMs = 0, IsCached = true };

        var canStream = onDelta is not null && _transport is ISseTranslationTransport;
        var body = VisionPromptBuilder.BuildRequestJson(
            effectiveModel,
            request.ImageDataUrl,
            request.TargetLanguagePromptName,
            stream: canStream,
            baseUrl: request.BaseUrl,
            glossaryText: request.GlossaryText,
            sourceLanguage: request.SourceLanguage);

        var sw = Stopwatch.StartNew();
        TransportResponse response;
        var streamedContent = new StringBuilder();
        var lastShownTranslation = string.Empty;

        var retries = 0;
        var lineHandedOver = false; // once a streamed line has reached the caller the request is never sent again

        try
        {
            var outcome = await _retry.RunAsync(async () =>
            {
                if (canStream && _transport is ISseTranslationTransport sse)
                {
                    return await sse.PostSseAsync(
                        endpoint.ChatCompletionsUrl,
                        request.ApiKey,
                        body,
                        _timeout,
                        dataJson =>
                        {
                            lineHandedOver = true;
                            var delta = ChatCompletionParser.ReadStreamDelta(dataJson, out var streamError);
                            if (streamError is not null) throw ChatCompletionParser.StreamFailure(streamError, route);
                            if (delta.Length == 0) return;
                            streamedContent.Append(delta);
                            var parsed = VisionPromptBuilder.ParseDualOutput(streamedContent.ToString());
                            if (parsed.Translation.Length == 0 || string.Equals(parsed.Translation, lastShownTranslation, StringComparison.Ordinal))
                                return;
                            lastShownTranslation = parsed.Translation;
                            onDelta!(new ImageTranslationDelta(parsed.Translation, parsed.SourceText, effectiveModel, route));
                        },
                        ct).ConfigureAwait(false);
                }
                return await _transport.PostJsonAsync(endpoint.ChatCompletionsUrl, request.ApiKey, body, _timeout, ct).ConfigureAwait(false);
            }, ct, () => !lineHandedOver, n => retries = n).ConfigureAwait(false);
            response = outcome.Response;
            retries = outcome.Retries;
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw new TranslationException(ErrorText.Cancelled(route));
        }
        catch (TranslationException ex) when (retries > 0 && ex.Error.Retries == 0 && ex.Error.Kind != TranslationErrorKind.Cancelled)
        {
            throw new TranslationException(ex.Error with { Retries = retries }); // an error inside a retried stream
        }
        catch (OperationCanceledException)
        {
            throw new TranslationException(ErrorText.Timeout(_timeout, route) with { Retries = retries });
        }
        catch (TimeoutException)
        {
            throw new TranslationException(ErrorText.Timeout(_timeout, route) with { Retries = retries });
        }
        catch (Exception ex) when (ex is HttpRequestException or SocketException)
        {
            throw new TranslationException(NetworkFailure.Describe(ex, endpoint.ChatCompletionsUrl, route, _transport) with { Retries = retries });
        }
        catch (Exception ex) when (ex is not TranslationException)
        {
            throw new TranslationException(ErrorText.RequestFailed(ex, route) with { Retries = retries });
        }
        sw.Stop();

        if (response.StatusCode is < 200 or >= 300)
        {
            throw new TranslationException(ErrorText.HttpFailure(response.StatusCode, HttpErrorDetail.FromBody(response.Body), route) with { Retries = retries });
        }

        string rawFinal;
        if (canStream && string.Equals(response.ContentType, "text/event-stream", StringComparison.OrdinalIgnoreCase))
        {
            rawFinal = streamedContent.ToString();
        }
        else
        {
            if (!ChatCompletionParser.TryParse(response.Body, out var rawText, out var parseErr))
            {
                var kind = parseErr is not null && parseErr.Contains("empty translation", StringComparison.OrdinalIgnoreCase)
                    ? TranslationErrorKind.EmptyResult
                    : TranslationErrorKind.InvalidResponse;
                throw new TranslationException(ErrorText.FromEnglish(kind, parseErr ?? ErrorText.En("Err_UnreadableVision"), route, response.StatusCode) with { Retries = retries });
            }
            rawFinal = rawText;
        }

        var (translation, extractedSource) = VisionPromptBuilder.ParseDualOutput(rawFinal);
        if (string.IsNullOrWhiteSpace(translation))
            throw new TranslationException(ErrorText.Create(TranslationErrorKind.EmptyResult, "Err_NoReadableText", route, response.StatusCode) with { Retries = retries });

        var hitCount = extractedSource.Length > 0
            ? GlossaryEngine.MatchHits(request.GlossaryText, extractedSource).Count
            : 0;

        var result = new ImageTranslationResult(
            translation,
            extractedSource,
            route,
            sw.Elapsed.TotalMilliseconds,
            effectiveModel,
            hitCount);

        PutCached(cacheKey, result);
        return result;
    }

    private static string BuildCacheKey(ImageTranslationRequest req, string model)
    {
        var imgBytes = Encoding.UTF8.GetBytes(req.ImageDataUrl);
        var imgHash = Convert.ToHexString(SHA256.HashData(imgBytes));
        var gHash = string.IsNullOrEmpty(req.GlossaryText)
            ? string.Empty
            : Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(req.GlossaryText)));
        var sourceKey = SourceLanguages.IsAuto(req.SourceLanguage) ? "auto" : req.SourceLanguage.Trim().ToLowerInvariant();
        return $"{model}|{req.TargetLanguageCode}|{req.BaseUrl}|{req.UseRelay}|{sourceKey}|{gHash}|{imgHash}";
    }

    private bool TryGetCached(string key, out ImageTranslationResult? value)
    {
        lock (_cacheGate)
        {
            if (!_cacheMap.TryGetValue(key, out var node))
            {
                value = null;
                return false;
            }
            _cacheLru.Remove(node);
            _cacheLru.AddFirst(node);
            value = node.Value.Value;
            return true;
        }
    }

    private void PutCached(string key, ImageTranslationResult value)
    {
        lock (_cacheGate)
        {
            if (_cacheMap.TryGetValue(key, out var existing))
            {
                _cacheLru.Remove(existing);
                _cacheMap.Remove(key);
            }
            var node = new LinkedListNode<(string Key, ImageTranslationResult Value)>((key, value));
            _cacheLru.AddFirst(node);
            _cacheMap[key] = node;
            while (_cacheMap.Count > MaxVolatileEntries && _cacheLru.Last is { } oldest)
            {
                _cacheLru.RemoveLast();
                _cacheMap.Remove(oldest.Value.Key);
            }
        }
    }
}
