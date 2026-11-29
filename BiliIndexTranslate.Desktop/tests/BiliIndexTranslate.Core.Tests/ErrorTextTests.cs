using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Runtime.CompilerServices;
using System.Security.Authentication;
using System.Text.RegularExpressions;
using BiliIndexTranslate.Core.Localization;
using BiliIndexTranslate.Core.Study;
using BiliIndexTranslate.Core.Translation;
using Xunit;

namespace BiliIndexTranslate.Core.Tests;

/// <summary>Transport that fails every request with a given exception and reports a fixed proxy.</summary>
internal sealed class FailingTransport(Exception failure, Uri? proxy = null) : ITranslationTransport
{
    public Task<TransportResponse> PostJsonAsync(Uri url, string apiKey, string jsonBody, TimeSpan timeout, CancellationToken ct) => throw failure;

    public Uri? ProxyFor(Uri target) => proxy;
}

public class ErrorTextTests
{
    private const string En = InterfaceLanguage.English;
    private const string Zh = InterfaceLanguage.SimplifiedChinese;

    private static HttpRequestException Refused() => new("refused", new SocketException((int)SocketError.ConnectionRefused));

    private static TranslationRequest Req(bool relay = false, string baseUrl = "https://api.example.com/v1") =>
        new("hello", "zh-Hans", "Simplified Chinese", "auto", "Index-Translate-9B", baseUrl, relay, "https://relay.example.net/https://api.example.com/v1", "key");

    private static async Task<TranslationError> FailureOf(ITranslationTransport transport, TranslationRequest request)
        => (await Assert.ThrowsAsync<TranslationException>(() => new OpenAiCompatibleTranslator(transport).TranslateAsync(request, CancellationToken.None))).Error;

    // ---- rendering ------------------------------------------------------------------------------

    [Fact]
    public void Message_RendersTheKeyInTheRequestedLanguage_AndFallsBackToTheEnglishMessage()
    {
        var error = ErrorText.Create(TranslationErrorKind.Configuration, "Err_NoModel", RequestRoute.Direct);
        Assert.Equal("No model selected.", error.Message);
        Assert.Equal("No model selected.", ErrorText.Message(error, En));
        Assert.Equal("尚未选择模型。", ErrorText.Message(error, Zh));
        Assert.Equal("No model selected.", ErrorText.Message(error, null));

        var plain = new TranslationError(TranslationErrorKind.Http, "whatever the service said", RequestRoute.Direct);
        Assert.Equal("whatever the service said", ErrorText.Message(plain, Zh));
        var unknownKey = new TranslationError(TranslationErrorKind.Http, "english", RequestRoute.Direct) { TextKey = "Err_NoSuchKey" };
        Assert.Equal("english", ErrorText.Message(unknownKey, Zh));
    }

    [Fact]
    public void ServiceText_IsPassedThroughUntranslated()
    {
        var error = ChatCompletionParser.StreamFailure("quota exceeded for org-7", RequestRoute.Direct).Error;
        Assert.Equal("The service reported an error: quota exceeded for org-7", error.Message);
        Assert.Equal("服务返回错误：quota exceeded for org-7", ErrorText.Message(error, Zh));

        var http = ErrorText.HttpFailure(401, "Invalid API key", RequestRoute.Direct);
        Assert.Equal("Unauthorized (HTTP 401). Invalid API key", http.Message);
        Assert.Equal("未授权（HTTP 401）。 Invalid API key", ErrorText.Message(http, Zh));
        Assert.Equal("服务出错（HTTP 503）。", ErrorText.Message(ErrorText.HttpFailure(503, null, RequestRoute.Direct), Zh));
        Assert.Equal("Request failed (HTTP 418).", ErrorText.Message(ErrorText.HttpFailure(418, null, RequestRoute.Direct), En));
    }

    [Fact]
    public void EnglishMessage_IsUnchanged_ForTheWordingTheLogHasAlwaysHad()
    {
        Assert.Equal("No response within 20 s.", ErrorText.Timeout(TimeSpan.FromSeconds(20), RequestRoute.Direct).Message);
        Assert.Equal("Cancelled.", ErrorText.Cancelled(RequestRoute.Direct).Message);
        Assert.Equal("Request rejected by the service (HTTP 412).", ErrorText.HttpFailure(412, null, RequestRoute.Direct).Message);
        Assert.Equal("Request failed (InvalidOperationException).", ErrorText.RequestFailed(new InvalidOperationException(), RequestRoute.Direct).Message);
        Assert.Equal("Unexpected error (InvalidOperationException).", ErrorText.Unexpected(new InvalidOperationException(), RequestRoute.Direct).Message);
        Assert.Equal("Study Card needs an OpenAI-compatible chat model; the DeepLX API format only translates text.",
            DeeplxProtocol.Unsupported("Study Card", RequestRoute.Direct).Message);
        Assert.Equal("学习卡片需要 OpenAI 兼容的聊天模型；自定义接口格式只能翻译文本。",
            ErrorText.Message(DeeplxProtocol.Unsupported("Study Card", RequestRoute.Direct, ApiFormat.Custom), Zh));
        Assert.Equal("图片翻译需要 OpenAI 兼容的聊天模型；DeepLX 接口格式只能翻译文本。",
            ErrorText.Message(DeeplxProtocol.Unsupported("Image translation", RequestRoute.Direct), Zh));
    }

    [Fact]
    public void FromEnglish_GivesFixedSentencesTheirKey_AndLeavesOtherTextAlone()
    {
        var fixedSentence = ErrorText.FromEnglish(TranslationErrorKind.InvalidResponse, "Response is not valid JSON.", RequestRoute.Direct, 200);
        Assert.Equal("Err_NotJson", fixedSentence.TextKey);
        Assert.Equal(200, fixedSentence.StatusCode);
        Assert.Equal("应答不是有效的 JSON。", ErrorText.Message(fixedSentence, Zh));

        var custom = ErrorText.FromEnglish(TranslationErrorKind.InvalidResponse, "Response has no translation at \"data.x\".", RequestRoute.Direct);
        Assert.Null(custom.TextKey);
        Assert.Equal("Response has no translation at \"data.x\".", ErrorText.Message(custom, Zh));
    }

    [Fact]
    public async Task ErrorsCreatedByTheTranslator_AreLocalizable()
    {
        var noModel = await FailureOf(new FakeTransport(), Req() with { Model = " " });
        Assert.Equal("尚未选择模型。", ErrorText.Message(noModel, Zh));

        var badUrl = await FailureOf(new FakeTransport(), Req(baseUrl: "ftp://x/v1"));
        Assert.Equal("Endpoint must be an absolute http(s) URL.", ErrorText.Message(badUrl, En));
        Assert.Equal("接口地址必须是完整的 http(s) 地址。", ErrorText.Message(badUrl, Zh));

        var timeout = await FailureOf(new FailingTransport(new TimeoutException()), Req());
        Assert.Equal("20 秒内没有响应。", ErrorText.Message(timeout, Zh));

        var html = await FailureOf(new FakeTransport { Handler = (_, _, _, _, _) => Task.FromResult(new TransportResponse(200, "<html></html>", "text/html")) }, Req());
        Assert.Equal("接口返回的是网页，不是 JSON。", ErrorText.Message(html, Zh));

        var forbidden = await FailureOf(new FakeTransport { Handler = (_, _, _, _, _) => Task.FromResult(new TransportResponse(403, """{"error":{"message":"bad key"}}""", "application/json")) }, Req());
        Assert.Equal("禁止访问（HTTP 403）。 bad key", ErrorText.Message(forbidden, Zh));
        Assert.Equal("Forbidden (HTTP 403). bad key", forbidden.Message);
    }

    // ---- hints ----------------------------------------------------------------------------------

    [Theory]
    [InlineData(TranslationErrorKind.Http, 412, RequestRoute.Direct, "enable the relay in Settings → Service", "设置 > 服务 里启用中继")]
    [InlineData(TranslationErrorKind.Http, 412, RequestRoute.Relay, "relay was also rejected", "中继同样被拒绝")]
    [InlineData(TranslationErrorKind.Http, 401, RequestRoute.Direct, "Check the API key", "API Key")]
    [InlineData(TranslationErrorKind.Http, 403, RequestRoute.Direct, "Check the API key", "API Key")]
    [InlineData(TranslationErrorKind.Http, 404, RequestRoute.Direct, "endpoint URL and API format", "接口地址和接口格式")]
    [InlineData(TranslationErrorKind.Http, 429, RequestRoute.Direct, "rate limiting", "限流")]
    [InlineData(TranslationErrorKind.Timeout, null, RequestRoute.Direct, "did not answer in time", "没有及时响应")]
    [InlineData(TranslationErrorKind.Network, null, RequestRoute.Direct, "Check the network connection or the endpoint URL.", "请检查网络连接或接口地址。")]
    [InlineData(TranslationErrorKind.InvalidResponse, null, RequestRoute.Direct, "did not return the expected response", "没有返回预期的应答")]
    [InlineData(TranslationErrorKind.Configuration, null, RequestRoute.Direct, "Open Settings → Service", "设置 > 服务")]
    public void Hint_ExistsInBothLanguages_AndTheEnglishPropertyMatches(TranslationErrorKind kind, int? status, RequestRoute route, string english, string chinese)
    {
        var error = new TranslationError(kind, "x", route, status);
        Assert.Contains(english, ErrorText.Hint(error, En));
        Assert.Contains(chinese, ErrorText.Hint(error, Zh));
        Assert.Equal(ErrorText.Hint(error, En), error.Hint);
    }

    [Theory]
    [InlineData(TranslationErrorKind.EmptyResult)]
    [InlineData(TranslationErrorKind.Cancelled)]
    public void Hint_IsNull_WhenThereIsNothingToDo(TranslationErrorKind kind)
    {
        var error = new TranslationError(kind, "x", RequestRoute.Direct);
        Assert.Null(ErrorText.Hint(error, Zh));
        Assert.Null(error.Hint);
    }

    [Theory]
    [InlineData(NetworkTarget.Proxy, "The proxy did not respond. Start your proxy software, or turn the proxy off in Windows Settings → Network & Internet → Proxy.", "代理没有响应。请打开代理软件，或在 Windows 设置 > 网络和 Internet > 代理 中关闭代理。")]
    [InlineData(NetworkTarget.Relay, "Check the relay URL, or turn the relay off in Settings → Service.", "请检查中继地址，或在 设置 > 服务 里关闭中继。")]
    [InlineData(NetworkTarget.Endpoint, "Check the endpoint address and port; if the service runs on this computer, make sure it is started.", "请检查接口地址和端口；如果是本机上的服务，确认它已经启动。")]
    public void Hint_OfANetworkFailure_DependsOnTheTarget(NetworkTarget target, string english, string chinese)
    {
        var error = new TranslationError(TranslationErrorKind.Network, "x", RequestRoute.Direct) { Target = target };
        Assert.Equal(english, ErrorText.Hint(error, En));
        Assert.Equal(chinese, ErrorText.Hint(error, Zh));
    }

    // ---- network failures -----------------------------------------------------------------------

    [Fact]
    public void ProxyAddress_IsShownWithoutCredentials_AndNeverInTheEnglishMessage()
    {
        var transport = new FailingTransport(Refused(), new Uri("http://user:pw@127.0.0.1:7890/"));
        var error = NetworkFailure.Describe(Refused(), new Uri("https://api.example.com/v1/chat/completions?token=secret"), RequestRoute.Direct, transport);

        Assert.Equal(NetworkTarget.Proxy, error.Target);
        var zh = ErrorText.Message(error, Zh);
        Assert.Equal("连接被拒绝（代理 127.0.0.1:7890）。", zh);
        Assert.Equal("Connection refused (proxy 127.0.0.1:7890).", ErrorText.Message(error, En));
        foreach (var text in new[] { zh, ErrorText.Message(error, En), error.Message, error.ToString() })
        {
            Assert.DoesNotContain("user", text, StringComparison.Ordinal);
            Assert.DoesNotContain("pw", text, StringComparison.Ordinal);
            Assert.DoesNotContain("secret", text, StringComparison.Ordinal);
            Assert.DoesNotContain("/v1", text, StringComparison.Ordinal);
        }

        Assert.Equal("Connection failed (ConnectionRefused) at the proxy.", error.Message);
        Assert.DoesNotContain("127.0.0.1", error.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("127.0.0.1", error.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain("api.example.com", error.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Endpoint_RefusedConnection_NamesTheEndpoint_WithHostAndPortOnly()
    {
        var error = await FailureOf(new FailingTransport(Refused()), Req(baseUrl: "http://user:pw@localhost:8080/secret/v1"));

        Assert.Equal(NetworkTarget.Endpoint, error.Target);
        Assert.Equal(TranslationErrorKind.Network, error.Kind);
        Assert.Equal("连接被拒绝（接口地址 localhost:8080）。", ErrorText.Message(error, Zh));
        Assert.Equal("Connection refused (endpoint localhost:8080).", ErrorText.Message(error, En));
        Assert.Equal("Connection failed (ConnectionRefused) at the endpoint.", error.Message);
        Assert.DoesNotContain("localhost", error.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain("pw", ErrorText.Message(error, Zh), StringComparison.Ordinal);
        Assert.DoesNotContain("secret", ErrorText.Message(error, Zh), StringComparison.Ordinal);
        Assert.Contains("请检查接口地址和端口", ErrorText.Hint(error, Zh));
    }

    [Fact]
    public async Task Relay_FailureNamesTheRelayHost_NotTheEndpointHost()
    {
        // With the relay on, the request goes to the relay URL itself, so that is the host that refused.
        var transport = new FailingTransport(Refused());
        var error = await FailureOf(transport, Req(relay: true));

        Assert.Equal(RequestRoute.Relay, error.Route);
        Assert.Equal(NetworkTarget.Relay, error.Target);
        Assert.Equal("连接被拒绝（中继 relay.example.net）。", ErrorText.Message(error, Zh));
        Assert.Equal("Connection refused (relay relay.example.net).", ErrorText.Message(error, En));
        Assert.Equal("Connection failed (ConnectionRefused) at the relay.", error.Message);
        Assert.DoesNotContain("example", error.ToString(), StringComparison.Ordinal);
        Assert.Contains("请检查中继地址", ErrorText.Hint(error, Zh));
    }

    [Fact]
    public async Task Proxy_WinsOverTheRoute_AlsoForTheRelay()
    {
        var error = await FailureOf(new FailingTransport(Refused(), new Uri("http://proxy.local:3128")), Req(relay: true));
        Assert.Equal(NetworkTarget.Proxy, error.Target);
        Assert.Equal("连接被拒绝（代理 proxy.local:3128）。", ErrorText.Message(error, Zh));
        Assert.Equal(RequestRoute.Relay, error.Route);
    }

    [Theory]
    [InlineData(SocketError.HostNotFound, "找不到服务器（接口地址 api.example.com）。", "Server not found (endpoint api.example.com).", "Connection failed (HostNotFound) at the endpoint.")]
    [InlineData(SocketError.NoData, "找不到服务器（接口地址 api.example.com）。", "Server not found (endpoint api.example.com).", "Connection failed (NoData) at the endpoint.")]
    [InlineData(SocketError.TimedOut, "连接失败（TimedOut，接口地址 api.example.com）。", "Connection failed (TimedOut, endpoint api.example.com).", "Connection failed (TimedOut) at the endpoint.")]
    [InlineData(SocketError.NetworkUnreachable, "连接失败（NetworkUnreachable，接口地址 api.example.com）。", "Connection failed (NetworkUnreachable, endpoint api.example.com).", "Connection failed (NetworkUnreachable) at the endpoint.")]
    public void SocketErrors_GetTheirOwnWording(SocketError code, string zh, string en, string message)
    {
        var ex = new HttpRequestException("x", new SocketException((int)code));
        var error = NetworkFailure.Describe(ex, new Uri("https://api.example.com/v1/chat/completions"), RequestRoute.Direct, new FailingTransport(ex));
        Assert.Equal(zh, ErrorText.Message(error, Zh));
        Assert.Equal(en, ErrorText.Message(error, En));
        Assert.Equal(message, error.Message);
    }

    [Fact]
    public void ABareSocketException_IsDescribedLikeOneInsideAnHttpRequestException()
    {
        var ex = new SocketException((int)SocketError.ConnectionRefused);
        var error = NetworkFailure.Describe(ex, new Uri("https://api.example.com:8443/v1/chat/completions"), RequestRoute.Direct, new FailingTransport(ex));
        Assert.Equal("连接被拒绝（接口地址 api.example.com:8443）。", ErrorText.Message(error, Zh));
    }

    [Fact]
    public void Tls_Status_AndOtherFailures()
    {
        var uri = new Uri("https://api.example.com/v1/chat/completions");
        var transport = new FailingTransport(Refused());

        var tls = NetworkFailure.Describe(new HttpRequestException("x", new AuthenticationException("bad cert")), uri, RequestRoute.Direct, transport);
        Assert.Equal("TLS 握手失败（接口地址 api.example.com）。", ErrorText.Message(tls, Zh));
        Assert.Equal("TLS handshake failed (endpoint api.example.com).", ErrorText.Message(tls, En));
        Assert.Equal("TLS handshake failed at the endpoint.", tls.Message);

        var status = NetworkFailure.Describe(new HttpRequestException("x", null, HttpStatusCode.BadGateway), uri, RequestRoute.Direct, transport);
        Assert.Equal("请求失败（HTTP 502）。", ErrorText.Message(status, Zh));
        Assert.Equal("Request failed (HTTP 502).", status.Message);
        Assert.Null(status.Target);
        Assert.Equal("Check the network connection or the endpoint URL.", status.Hint);

        var other = NetworkFailure.Describe(new HttpRequestException("x"), uri, RequestRoute.Direct, transport);
        Assert.Equal("连接失败（接口地址 api.example.com）。", ErrorText.Message(other, Zh));
        Assert.Equal("Connection failed (endpoint api.example.com).", ErrorText.Message(other, En));
        Assert.Equal("Connection failed at the endpoint.", other.Message);
    }

    [Fact]
    public void AProxyLookupThatThrows_IsTreatedAsNoProxy()
    {
        var ex = Refused();
        var error = NetworkFailure.Describe(ex, new Uri("https://api.example.com/v1"), RequestRoute.Direct, new ThrowingProxyTransport());
        Assert.Equal(NetworkTarget.Endpoint, error.Target);
    }

    private sealed class ThrowingProxyTransport : ITranslationTransport
    {
        public Task<TransportResponse> PostJsonAsync(Uri url, string apiKey, string jsonBody, TimeSpan timeout, CancellationToken ct) => throw new NotSupportedException();
        public Uri? ProxyFor(Uri target) => throw new InvalidOperationException("no proxy info");
    }

    [Fact]
    public void ATransportThatDoesNotKnowItsProxy_ReportsNone()
    {
        Assert.Null(((ITranslationTransport)new FakeTransport()).ProxyFor(new Uri("https://api.example.com")));
    }

    [Fact]
    public void HttpTransport_ProxyFor_NeverThrows_AndNeverReturnsTheTarget()
    {
        using var transport = new HttpTranslationTransport();
        var target = new Uri("https://api.example.com/v1/chat/completions");
        var proxy = transport.ProxyFor(target);
        Assert.NotEqual(target, proxy);
    }

    [Fact]
    public async Task VisionAndStudyServices_DescribeTheTargetToo()
    {
        var transport = new FailingTransport(Refused(), new Uri("http://127.0.0.1:7890"));

        var vision = (await Assert.ThrowsAsync<TranslationException>(() => new VisionTranslationService(transport).TranslateImageAsync(
            new ImageTranslationRequest("data:image/png;base64,AAAA", "zh-Hans", "Simplified Chinese", "Index-Translate-9B", "https://api.example.com/v1", false, "", "key"), CancellationToken.None))).Error;
        Assert.Equal("连接被拒绝（代理 127.0.0.1:7890）。", ErrorText.Message(vision, Zh));
        Assert.Equal("Connection failed (ConnectionRefused) at the proxy.", vision.Message);

        var study = (await Assert.ThrowsAsync<TranslationException>(() => new StudyCardService(transport).GenerateAsync(Req(), CancellationToken.None))).Error;
        Assert.Equal("连接被拒绝（代理 127.0.0.1:7890）。", ErrorText.Message(study, Zh));
        Assert.Equal("Connection failed (ConnectionRefused) at the proxy.", study.Message);
    }

    // ---- the tables -----------------------------------------------------------------------------

    private static string CoreSourceDirectory([CallerFilePath] string thisFile = "")
        => Path.GetFullPath(Path.Combine(Path.GetDirectoryName(thisFile)!, "..", "..", "src", "BiliIndexTranslate.Core"));

    [Fact]
    public void EveryErrKeyTheCoreUses_ExistsInBothTables_AndEveryErrKeyIsUsedOrMatchedBySentence()
    {
        var dir = CoreSourceDirectory();
        Assert.True(Directory.Exists(dir), "core sources not found at " + dir);
        var literal = new Regex("\"(Err_[A-Za-z0-9_]*[A-Za-z0-9])\"");
        var used = new HashSet<string>(StringComparer.Ordinal);
        foreach (var file in Directory.EnumerateFiles(dir, "*.cs", SearchOption.AllDirectories))
        {
            var sep = Path.DirectorySeparatorChar;
            if (file.EndsWith(sep + "UiText.cs", StringComparison.Ordinal) || file.Contains(sep + "obj" + sep) || file.Contains(sep + "bin" + sep)) continue;
            foreach (Match m in literal.Matches(File.ReadAllText(file))) used.Add(m.Groups[1].Value);
        }

        Assert.True(used.Count > 30, "expected the core to use many Err_ keys, found " + used.Count);
        Assert.Empty(used.Where(k => !UiText.English.ContainsKey(k) || !UiText.SimplifiedChinese.ContainsKey(k)).OrderBy(k => k));

        // The remaining keys are sentences that parsers report in English; they must come back with their key.
        foreach (var (key, english) in UiText.English.Where(kv => kv.Key.StartsWith("Err_", StringComparison.Ordinal) && !used.Contains(kv.Key)))
        {
            Assert.False(Regex.IsMatch(english, @"\{\d+\}"), key + " has placeholders but nothing in the core uses it");
            Assert.Equal(key, ErrorText.FromEnglish(TranslationErrorKind.InvalidResponse, english, RequestRoute.Direct).TextKey);
        }
    }

    [Fact]
    public void ErrorsOfTheCoreParsers_AreRecognizedBySentence()
    {
        Assert.False(ChatCompletionParser.TryParse("", out _, out var empty));
        Assert.Equal("Err_EmptyBody", ErrorText.FromEnglish(TranslationErrorKind.InvalidResponse, empty!, RequestRoute.Direct).TextKey);
        Assert.False(ChatCompletionParser.TryParse("{\"choices\":[]}", out _, out var noChoices));
        Assert.Equal("Err_NoChoices", ErrorText.FromEnglish(TranslationErrorKind.InvalidResponse, noChoices!, RequestRoute.Direct).TextKey);
        Assert.False(DeeplxProtocol.TryParse("{\"x\":1}", out _, out var noData, out _));
        Assert.Equal("Err_NoDataField", ErrorText.FromEnglish(TranslationErrorKind.InvalidResponse, noData!, RequestRoute.Direct).TextKey);
        Assert.False(EndpointResolver.TryResolve("", false, null, out _, out var emptyEndpoint));
        Assert.Equal("Err_EndpointEmpty", ErrorText.FromEnglish(TranslationErrorKind.Configuration, emptyEndpoint!, RequestRoute.Direct).TextKey);
        Assert.False(EndpointResolver.TryResolve("https://a/v1", true, " ", out _, out var emptyRelay));
        Assert.Equal("Err_RelayEmpty", ErrorText.FromEnglish(TranslationErrorKind.Configuration, emptyRelay!, RequestRoute.Direct).TextKey);
        Assert.False(EndpointResolver.TryResolve(ApiFormat.OpenAi, "https://a/{apiKey}", false, null, "k", out _, out var placeholder));
        Assert.Equal("Err_ApiKeyPlaceholder", ErrorText.FromEnglish(TranslationErrorKind.Configuration, placeholder!, RequestRoute.Direct).TextKey);
    }

    [Fact]
    public void TheCoreNeverCopiesAFixedSentence_ItAsksTheTableForIt()
    {
        // A copy could drift from the table by one character and then silently stay English for Chinese users.
        var dir = CoreSourceDirectory();
        var sentences = UiText.English
            // Target names are single words ("proxy") that also occur in comments; they are only ever used by key.
            .Where(kv => kv.Key.StartsWith("Err_", StringComparison.Ordinal) && !kv.Key.StartsWith("Err_Target_", StringComparison.Ordinal) && !Regex.IsMatch(kv.Value, @"\{\d+\}"))
            .Select(kv => (kv.Key, Literal: "\"" + kv.Value.Replace("\\", "\\\\", StringComparison.Ordinal).Replace("\"", "\\\"", StringComparison.Ordinal) + "\""))
            .ToList();
        var copies = new List<string>();
        foreach (var file in Directory.EnumerateFiles(dir, "*.cs", SearchOption.AllDirectories))
        {
            var sep = Path.DirectorySeparatorChar;
            if (file.EndsWith(sep + "UiText.cs", StringComparison.Ordinal) || file.Contains(sep + "obj" + sep) || file.Contains(sep + "bin" + sep)) continue;
            var text = File.ReadAllText(file);
            copies.AddRange(sentences.Where(s => text.Contains(s.Literal, StringComparison.Ordinal)).Select(s => $"{Path.GetFileName(file)}: {s.Key}"));
        }
        Assert.Empty(copies);
    }

    [Fact]
    public void ErrTexts_KeepTheirPlaceholdersAndLiteralBraces_InChinese()
    {
        foreach (var (key, english) in UiText.English.Where(kv => kv.Key.StartsWith("Err_", StringComparison.Ordinal)))
        {
            var chinese = UiText.SimplifiedChinese[key];
            Assert.NotEqual(english, chinese);
            foreach (var literal in new[] { "{apiKey}", "{text}", "{texts}" })
                Assert.Equal(english.Contains(literal, StringComparison.Ordinal), chinese.Contains(literal, StringComparison.Ordinal));
        }
    }
}
