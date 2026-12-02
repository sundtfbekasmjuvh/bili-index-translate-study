using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using BiliIndexTranslate.Core.Localization;
using BiliIndexTranslate.Core.Study;
using BiliIndexTranslate.Core.Translation;
using Xunit;

namespace BiliIndexTranslate.Core.Tests;

/// <summary>
/// Answers from a script, one step per request, over all three transport kinds; records the requests.
/// A step is a status (with optional Retry-After and body), a thrown exception, or an SSE stream.
/// </summary>
internal sealed class SequencedTransport : ISseTranslationTransport, IRawTranslationTransport
{
    public const string ChatOk = """{"choices":[{"message":{"content":"译文"}}]}""";

    private readonly Queue<Func<Action<string>?, Task<TransportResponse>>> _steps = new();
    public int Requests { get; private set; }
    public List<TimeSpan> Timeouts { get; } = [];

    public SequencedTransport Status(int status, string? retryAfter = null, string body = "")
        => Add(_ => Task.FromResult(new TransportResponse(status, body, "application/json", retryAfter)));

    public SequencedTransport Ok(string body = ChatOk, string contentType = "application/json")
        => Add(_ => Task.FromResult(new TransportResponse(200, body, contentType)));

    public SequencedTransport Throw(Exception ex) => Add(_ => throw ex);

    public SequencedTransport Stream(params string[] texts)
        => Add(onLine =>
        {
            foreach (var t in texts) onLine!(ScriptedSseTransport.Chunk(t));
            return Task.FromResult(new TransportResponse(200, string.Empty, "text/event-stream"));
        });

    /// <summary>The service answers with a status instead of a stream: no line goes to the callback.</summary>
    public SequencedTransport StreamRefused(int status, string? retryAfter = null)
        => Add(_ => Task.FromResult(new TransportResponse(status, "{\"error\":{\"message\":\"busy\"}}", "application/json", retryAfter)));

    /// <summary>A stream that delivers <paramref name="texts"/> and then ends with a status (a response that is already half read).</summary>
    public SequencedTransport StreamThenStatus(int status, params string[] texts)
        => Add(onLine =>
        {
            foreach (var t in texts) onLine!(ScriptedSseTransport.Chunk(t));
            return Task.FromResult(new TransportResponse(status, string.Empty, "text/event-stream"));
        });

    public SequencedTransport Add(Func<Action<string>?, Task<TransportResponse>> step)
    {
        _steps.Enqueue(step);
        return this;
    }

    private Task<TransportResponse> Next(TimeSpan timeout, Action<string>? onLine, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        Requests++;
        Timeouts.Add(timeout);
        return _steps.Count > 0 ? _steps.Dequeue()(onLine) : throw new InvalidOperationException("the script has no step for request " + Requests);
    }

    public Task<TransportResponse> PostJsonAsync(Uri url, string apiKey, string jsonBody, TimeSpan timeout, CancellationToken ct) => Next(timeout, null, ct);

    public Task<TransportResponse> PostSseAsync(Uri url, string apiKey, string jsonBody, TimeSpan timeout, Action<string> onDataLine, CancellationToken ct) => Next(timeout, onDataLine, ct);

    public Task<TransportResponse> SendAsync(string method, Uri url, IReadOnlyList<KeyValuePair<string, string>> headers, string? body, TimeSpan timeout, CancellationToken ct) => Next(timeout, null, ct);
}

/// <summary>A retry whose waits are recorded instead of slept, with a fixed jitter and clock.</summary>
internal sealed class RecordingRetry
{
    public List<TimeSpan> Waits { get; } = [];
    public List<string> Log { get; } = [];
    public Func<TimeSpan, CancellationToken, Task> OnWait { get; init; } = (_, _) => Task.CompletedTask;
    public DateTimeOffset Now { get; } = new(2026, 11, 28, 12, 0, 0, TimeSpan.Zero);

    /// <param name="random">0.5 gives a jitter factor of exactly 1.0.</param>
    public HttpRetry Create(double random = 0.5) => new(
        delay: (t, ct) => { Waits.Add(t); return OnWait(t, ct); },
        random: () => random,
        now: () => Now,
        log: Log.Add);
}

internal static class RetryTestData
{
    public static TranslationRequest Req(ApiFormat format = ApiFormat.OpenAi, CustomApiTemplate? custom = null) =>
        new("hello", "zh-Hans", "Simplified Chinese", "auto", "Index-Translate-9B",
            format == ApiFormat.Deeplx ? "https://h.test/translate" : format == ApiFormat.Custom ? CustomFixtures.Endpoint : "https://index-translate.bilibili.com/v1",
            false, "", "bili", "", format, custom);

    public static ImageTranslationRequest Image() =>
        new("data:image/png;base64,AAAA", "zh-Hans", "Simplified Chinese", "Index-Translate-35B-A3B",
            "https://index-translate.bilibili.com/v1", false, "", "bili");

    public const string DeeplxOk = """{"code":200,"id":1,"data":"你好","source_lang":"EN","target_lang":"ZH"}""";
    public const string CustomOk = """{"translations":[{"text":"你好"}]}""";
    public const string VisionOk = """{"choices":[{"message":{"content":"〖译文〗你好\n〖原文〗hello"}}]}""";

    public static string StudyOk()
        => JsonSerializer.Serialize(new
        {
            choices = new[]
            {
                new
                {
                    message = new
                    {
                        content = """{"mode":"word","sourceLang":"en-US","grammarNote":"","cards":[{"term":"hello","pos":"int.","register":"日常高频","meaning":"你好"}]}""",
                    },
                },
            },
        });
}

public class HttpRetryRuleTests
{
    private static readonly DateTimeOffset Now = new(2026, 11, 28, 12, 0, 0, TimeSpan.Zero);

    [Theory]
    [InlineData("2", 2000.0)]
    [InlineData("0", 0.0)]
    [InlineData(" 1.5 ", 1500.0)]
    [InlineData("0.25", 250.0)]
    [InlineData("Sat, 28 Nov 2026 12:00:03 GMT", 3000.0)]
    [InlineData("Sat, 28 Nov 2026 11:59:00 GMT", 0.0)] // a date in the past: no wait
    public void ParseRetryAfter_ReadsSecondsAndHttpDates(string value, double expectedMs)
        => Assert.Equal(TimeSpan.FromMilliseconds(expectedMs), HttpRetry.ParseRetryAfter(value, Now));

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("-3")]
    [InlineData("1e3")]
    [InlineData("1.2.3")]
    [InlineData("soon")]
    [InlineData("12:00:03")]
    public void ParseRetryAfter_IgnoresAnythingElse(string? value)
        => Assert.Null(HttpRetry.ParseRetryAfter(value, Now));

    [Theory]
    [InlineData(429, true)]
    [InlineData(500, true)]
    [InlineData(502, true)]
    [InlineData(503, true)]
    [InlineData(504, true)]
    [InlineData(200, false)]
    [InlineData(400, false)]
    [InlineData(401, false)]
    [InlineData(403, false)]
    [InlineData(404, false)]
    [InlineData(412, false)]
    [InlineData(501, false)]
    [InlineData(505, false)]
    public void OnlyTheListedStatusesAreRetryable(int status, bool expected)
        => Assert.Equal(expected, HttpRetry.IsRetryableStatus(status));

    [Theory]
    [InlineData(0.0, 0, 400.0)]
    [InlineData(0.5, 0, 500.0)]
    [InlineData(1.0, 0, 600.0)]
    [InlineData(0.5, 1, 1000.0)]
    [InlineData(0.0, 1, 800.0)]
    [InlineData(1.0, 1, 1200.0)]
    public void WithoutRetryAfter_TheWaitIsHalfASecondDoubledPerRetryTimesTheJitter(double random, int retried, double expectedMs)
    {
        var wait = new HttpRetry(random: () => random).DelayFor(null, retried, out var fromServer);
        Assert.False(fromServer);
        Assert.Equal(expectedMs, wait!.Value.TotalMilliseconds, 3);
    }

    [Fact]
    public void RetryAfterWins_UpToEightSeconds_AndLongerMeansGiveUp()
    {
        var retry = new HttpRetry(now: () => Now);
        Assert.Equal(TimeSpan.FromSeconds(8), retry.DelayFor("8", 0, out var fromServer));
        Assert.True(fromServer);
        Assert.Null(retry.DelayFor("8.001", 0, out _));
        Assert.Null(retry.DelayFor("30", 1, out _));
        Assert.Null(retry.DelayFor("Sat, 28 Nov 2026 12:00:30 GMT", 0, out _));
    }

    [Fact]
    public async Task ARealWait_IsCutShortByCancellation()
    {
        // The default wait is Task.Delay; the log line comes just before it and cancels, so the 5 s are never slept (no timing is asserted).
        using var cts = new CancellationTokenSource();
        var transport = new SequencedTransport().Status(503, "5");
        var translator = new OpenAiCompatibleTranslator(transport, retry: new HttpRetry(log: _ => cts.Cancel()));
        var ex = await Assert.ThrowsAsync<TranslationException>(() => translator.TranslateAsync(RetryTestData.Req(), cts.Token));
        Assert.Equal(TranslationErrorKind.Cancelled, ex.Error.Kind);
        Assert.Equal(1, transport.Requests);
    }
}

public class TranslatorRetryTests
{
    private static Task<TranslationResult> Translate(ITranslationTransport t, HttpRetry retry, Action<string>? onPartial = null, TranslationRequest? req = null, CancellationToken ct = default)
        => new OpenAiCompatibleTranslator(t, retry: retry).TranslateAsync(req ?? RetryTestData.Req(), ct, onPartial);

    [Fact]
    public async Task A503ThenA200_Succeeds_WithTwoRequestsAndOneWaitOfHalfASecondTimesJitter()
    {
        var transport = new SequencedTransport().Status(503).Ok();
        var rec = new RecordingRetry();

        var result = await Translate(transport, rec.Create(random: 0.5));

        Assert.Equal("译文", result.Translation);
        Assert.Equal(2, transport.Requests);
        Assert.Equal([TimeSpan.FromMilliseconds(500)], rec.Waits);
        Assert.Equal(["retry 1/2 after HTTP 503, waiting 500 ms"], rec.Log);
    }

    [Theory]
    [InlineData(0.0, 400.0)]
    [InlineData(0.999999, 599.9998)]
    public async Task TheJitterStaysWithinPlusMinusTwentyPercent(double random, double expectedMs)
    {
        var rec = new RecordingRetry();
        await Translate(new SequencedTransport().Status(502).Ok(), rec.Create(random));
        Assert.Equal(expectedMs, Assert.Single(rec.Waits).TotalMilliseconds, 3);
    }

    [Fact]
    public async Task Status429WithRetryAfter2_WaitsTwoSeconds_AndTheLogSaysWhy()
    {
        var transport = new SequencedTransport().Status(429, "2").Ok();
        var rec = new RecordingRetry();

        await Translate(transport, rec.Create());

        Assert.Equal([TimeSpan.FromSeconds(2)], rec.Waits);
        Assert.Equal(["retry 1/2 after HTTP 429, waiting 2000 ms (Retry-After)"], rec.Log);
    }

    [Fact]
    public async Task RetryAfter30_IsNotRetried_AndTheErrorIsTheHttpErrorWithNoRetriesCounted()
    {
        var transport = new SequencedTransport().Status(429, "30");
        var rec = new RecordingRetry();

        var ex = await Assert.ThrowsAsync<TranslationException>(() => Translate(transport, rec.Create()));

        Assert.Equal(1, transport.Requests);
        Assert.Empty(rec.Waits);
        Assert.Empty(rec.Log);
        Assert.Equal(429, ex.Error.StatusCode);
        Assert.Equal(0, ex.Error.Retries);
        Assert.DoesNotContain("Retried", ErrorText.Message(ex.Error, InterfaceLanguage.English), StringComparison.Ordinal);
    }

    [Fact]
    public async Task RetryAfterAsAnHttpDate_IsMeasuredAgainstTheClock()
    {
        var rec = new RecordingRetry();
        var transport = new SequencedTransport().Status(503, "Sat, 28 Nov 2026 12:00:03 GMT").Ok();

        await Translate(transport, rec.Create());

        Assert.Equal([TimeSpan.FromSeconds(3)], rec.Waits);

        var tooFar = new SequencedTransport().Status(503, "Sat, 28 Nov 2026 12:01:00 GMT");
        await Assert.ThrowsAsync<TranslationException>(() => Translate(tooFar, rec.Create()));
        Assert.Equal(1, tooFar.Requests);
    }

    [Fact]
    public async Task ThreeTemporaryErrorsInARow_FailAfterTwoRetries_WithTheCountInBothLanguages()
    {
        var transport = new SequencedTransport().Status(503).Status(503).Status(503);
        var rec = new RecordingRetry();

        var ex = await Assert.ThrowsAsync<TranslationException>(() => Translate(transport, rec.Create(random: 0.5)));

        Assert.Equal(3, transport.Requests);
        Assert.Equal([TimeSpan.FromMilliseconds(500), TimeSpan.FromMilliseconds(1000)], rec.Waits);
        Assert.Equal(["retry 1/2 after HTTP 503, waiting 500 ms", "retry 2/2 after HTTP 503, waiting 1000 ms"], rec.Log);
        var error = ex.Error;
        Assert.Equal(TranslationErrorKind.Http, error.Kind);
        Assert.Equal(503, error.StatusCode);
        Assert.Equal(2, error.Retries);
        Assert.Equal("Service error (HTTP 503). Retried 2 time(s) automatically.", ErrorText.Message(error, InterfaceLanguage.English));
        Assert.Equal("服务出错（HTTP 503）。 已自动重试 2 次。", ErrorText.Message(error, InterfaceLanguage.SimplifiedChinese));
        Assert.EndsWith("(retried 2x)", error.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain("index-translate", error.ToString(), StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task ARetriedRequestThatEndsInAnotherNonRetryableStatus_StillReportsTheRetries()
    {
        var transport = new SequencedTransport().Status(503).Status(401);
        var ex = await Assert.ThrowsAsync<TranslationException>(() => Translate(transport, new RecordingRetry().Create()));
        Assert.Equal(401, ex.Error.StatusCode);
        Assert.Equal(1, ex.Error.Retries);
        Assert.Equal(2, transport.Requests);
    }

    [Theory]
    [InlineData(400)]
    [InlineData(401)]
    [InlineData(403)]
    [InlineData(404)]
    [InlineData(412)]
    [InlineData(501)]
    public async Task OtherStatuses_AreNeverRetried(int status)
    {
        var transport = new SequencedTransport().Status(status);
        var rec = new RecordingRetry();

        var ex = await Assert.ThrowsAsync<TranslationException>(() => Translate(transport, rec.Create()));

        Assert.Equal(1, transport.Requests);
        Assert.Empty(rec.Waits);
        Assert.Equal(status, ex.Error.StatusCode);
        Assert.Equal(0, ex.Error.Retries);
        Assert.Equal(ex.Error.Message, ErrorText.Message(ex.Error, InterfaceLanguage.English));
    }

    [Fact]
    public async Task ANetworkError_IsNotRetried()
    {
        var transport = new SequencedTransport().Throw(new HttpRequestException("refused", new SocketException((int)SocketError.ConnectionRefused)));
        var rec = new RecordingRetry();

        var ex = await Assert.ThrowsAsync<TranslationException>(() => Translate(transport, rec.Create()));

        Assert.Equal(TranslationErrorKind.Network, ex.Error.Kind);
        Assert.Equal(1, transport.Requests);
        Assert.Empty(rec.Waits);
        Assert.Equal(0, ex.Error.Retries);
    }

    [Fact]
    public async Task ATimeout_IsNotRetried()
    {
        var transport = new SequencedTransport().Throw(new TimeoutException());
        var rec = new RecordingRetry();

        var ex = await Assert.ThrowsAsync<TranslationException>(() => Translate(transport, rec.Create()));

        Assert.Equal(TranslationErrorKind.Timeout, ex.Error.Kind);
        Assert.Equal(1, transport.Requests);
        Assert.Empty(rec.Waits);
        Assert.Equal(0, ex.Error.Retries);
    }

    [Fact]
    public async Task ACancelledRequest_IsNotRetried()
    {
        var rec = new RecordingRetry();
        var transport = new SequencedTransport().Throw(new OperationCanceledException());
        var timedOut = await Assert.ThrowsAsync<TranslationException>(() => Translate(transport, rec.Create()));
        Assert.Equal(TranslationErrorKind.Timeout, timedOut.Error.Kind); // a cancellation the caller did not ask for is the timeout
        Assert.Equal(1, transport.Requests);

        using var cts = new CancellationTokenSource();
        var cancelling = new SequencedTransport().Add(_ => { cts.Cancel(); throw new OperationCanceledException(cts.Token); });
        var ex = await Assert.ThrowsAsync<TranslationException>(() => Translate(cancelling, rec.Create(), ct: cts.Token));
        Assert.Equal(TranslationErrorKind.Cancelled, ex.Error.Kind);
        Assert.Equal(1, cancelling.Requests);
        Assert.Empty(rec.Waits);
    }

    [Fact]
    public async Task CancellingDuringTheWait_EndsAtOnceAsCancelled_AndSendsNothingMore()
    {
        using var cts = new CancellationTokenSource();
        var transport = new SequencedTransport().Status(503).Ok();
        var rec = new RecordingRetry { OnWait = (_, _) => { cts.Cancel(); return Task.CompletedTask; } }; // the user selects other text during the wait

        var ex = await Assert.ThrowsAsync<TranslationException>(() => Translate(transport, rec.Create(), ct: cts.Token));

        Assert.Equal(TranslationErrorKind.Cancelled, ex.Error.Kind);
        Assert.Equal(0, ex.Error.Retries); // a cancellation does not count retries
        Assert.Equal(1, transport.Requests);
    }

    [Fact]
    public async Task CancellingDuringTheWait_EvenWhenTheWaitFunctionIgnoresTheToken_SendsNothingMore()
    {
        using var cts = new CancellationTokenSource();
        var transport = new SequencedTransport().Status(503).Ok();
        var retry = new HttpRetry(delay: (_, _) => { cts.Cancel(); return Task.CompletedTask; }, random: () => 0.5);

        var ex = await Assert.ThrowsAsync<TranslationException>(() => Translate(transport, retry, ct: cts.Token));

        Assert.Equal(TranslationErrorKind.Cancelled, ex.Error.Kind);
        Assert.Equal(1, transport.Requests);
    }

    [Fact]
    public async Task EveryAttemptGetsTheFullTimeout_TheWaitIsNotPartOfIt()
    {
        var transport = new SequencedTransport().Status(503).Ok();
        await new OpenAiCompatibleTranslator(transport, TimeSpan.FromSeconds(7), new RecordingRetry().Create()).TranslateAsync(RetryTestData.Req(), CancellationToken.None);
        Assert.Equal([TimeSpan.FromSeconds(7), TimeSpan.FromSeconds(7)], transport.Timeouts);
    }

    [Fact]
    public async Task DeeplxAndCustomFormats_RetryToo()
    {
        var deeplx = new SequencedTransport().Status(502).Ok(RetryTestData.DeeplxOk);
        var rec = new RecordingRetry();
        var r1 = await Translate(deeplx, rec.Create(), req: RetryTestData.Req(ApiFormat.Deeplx));
        Assert.Equal("你好", r1.Translation);
        Assert.Equal(2, deeplx.Requests);

        var custom = new SequencedTransport().Status(504).Status(429, "1").Ok(RetryTestData.CustomOk);
        var rec2 = new RecordingRetry();
        var r2 = await Translate(custom, rec2.Create(random: 0.5), req: RetryTestData.Req(ApiFormat.Custom, CustomFixtures.DeepL));
        Assert.Equal("你好", r2.Translation);
        Assert.Equal(3, custom.Requests);
        Assert.Equal([TimeSpan.FromMilliseconds(500), TimeSpan.FromSeconds(1)], rec2.Waits);
    }

    [Fact]
    public async Task ADeeplxBody_WithCode429_On200_IsRetried_AndSucceeds()
    {
        var transport = new SequencedTransport().Ok("""{"code":429,"message":"Too many requests"}""").Ok(RetryTestData.DeeplxOk);
        var rec = new RecordingRetry();
        var result = await Translate(transport, rec.Create(random: 0.5), req: RetryTestData.Req(ApiFormat.Deeplx));
        Assert.Equal("你好", result.Translation);
        Assert.Equal(2, transport.Requests);
        Assert.Equal(["retry 1/2 after HTTP 429, waiting 500 ms"], rec.Log);
    }

    [Fact]
    public async Task ADeeplxBody_WithCode429_OnEveryAttempt_FailsAsHttp429_WithTheRetryCount()
    {
        var transport = new SequencedTransport()
            .Ok("""{"code":429,"message":"Too many requests"}""")
            .Ok("""{"code":429,"message":"Too many requests"}""")
            .Ok("""{"code":429,"message":"Too many requests"}""");
        var ex = await Assert.ThrowsAsync<TranslationException>(() => Translate(transport, new RecordingRetry().Create(), req: RetryTestData.Req(ApiFormat.Deeplx)));
        Assert.Equal(3, transport.Requests);
        Assert.Equal(429, ex.Error.StatusCode);
        Assert.Equal(2, ex.Error.Retries);
    }

    [Fact]
    public async Task ADeeplxBody_WithCode400_On200_IsNotRetried()
    {
        var transport = new SequencedTransport().Ok("""{"code":400,"message":"bad request"}""");
        var ex = await Assert.ThrowsAsync<TranslationException>(() => Translate(transport, new RecordingRetry().Create(), req: RetryTestData.Req(ApiFormat.Deeplx)));
        Assert.Equal(1, transport.Requests);
        Assert.Equal(400, ex.Error.StatusCode);
        Assert.Equal(0, ex.Error.Retries);
    }

    [Fact]
    public async Task ADeeplxServiceCodeAfterARetry_AndAnUnreadableAnswerAfterARetry_CarryTheRetryCount()
    {
        var code = new SequencedTransport().Status(503).Ok("""{"code":401,"message":"bad token"}""");
        var ex1 = await Assert.ThrowsAsync<TranslationException>(() => Translate(code, new RecordingRetry().Create(), req: RetryTestData.Req(ApiFormat.Deeplx)));
        Assert.Equal(401, ex1.Error.StatusCode);
        Assert.Equal(1, ex1.Error.Retries);

        var unreadable = new SequencedTransport().Status(503).Ok("""{"nothing":true}""");
        var ex2 = await Assert.ThrowsAsync<TranslationException>(() => Translate(unreadable, new RecordingRetry().Create(), req: RetryTestData.Req(ApiFormat.Deeplx)));
        Assert.Equal(TranslationErrorKind.InvalidResponse, ex2.Error.Kind);
        Assert.Equal(1, ex2.Error.Retries);
    }

    [Fact]
    public async Task StudyCardAndVisionHttpErrors_CarryTheServersReason()
    {
        const string body = """{"error":{"message":"Incorrect API key provided"}}""";
        var study = await Assert.ThrowsAsync<TranslationException>(
            () => new StudyCardService(new SequencedTransport().Status(401, body: body), retry: new RecordingRetry().Create()).GenerateAsync(RetryTestData.Req(), CancellationToken.None));
        Assert.Equal(401, study.Error.StatusCode);
        Assert.Contains("Incorrect API key provided", study.Error.Message);

        var vision = await Assert.ThrowsAsync<TranslationException>(
            () => new VisionTranslationService(new SequencedTransport().Status(403, body: body), retry: new RecordingRetry().Create()).TranslateImageAsync(RetryTestData.Image(), CancellationToken.None));
        Assert.Equal(403, vision.Error.StatusCode);
        Assert.Contains("Incorrect API key provided", vision.Error.Message);

        var html = await Assert.ThrowsAsync<TranslationException>(
            () => new StudyCardService(new SequencedTransport().Status(502, body: "<html>bad gateway</html>"), retry: new RecordingRetry().Create()).GenerateAsync(RetryTestData.Req(), CancellationToken.None));
        Assert.DoesNotContain("<html>", html.Error.Message);
    }

    // ---- the retry count on errors that are not the final HTTP status -----------------------------

    [Fact]
    public async Task ANetworkErrorAfterARetry_CarriesTheRetryCount()
    {
        var transport = new SequencedTransport().Status(503).Throw(new HttpRequestException("refused", new SocketException((int)SocketError.ConnectionRefused)));

        var ex = await Assert.ThrowsAsync<TranslationException>(() => Translate(transport, new RecordingRetry().Create()));

        Assert.Equal(TranslationErrorKind.Network, ex.Error.Kind);
        Assert.Equal(2, transport.Requests);
        Assert.Equal(1, ex.Error.Retries);
        Assert.EndsWith("已自动重试 1 次。", ErrorText.Message(ex.Error, InterfaceLanguage.SimplifiedChinese), StringComparison.Ordinal);
        Assert.EndsWith("Retried 1 time(s) automatically.", ErrorText.Message(ex.Error, InterfaceLanguage.English), StringComparison.Ordinal);
    }

    [Fact]
    public async Task ATimeoutAfterARetry_CarriesTheRetryCount()
    {
        var transport = new SequencedTransport().Status(502).Status(503).Throw(new TimeoutException());

        var ex = await Assert.ThrowsAsync<TranslationException>(() => Translate(transport, new RecordingRetry().Create()));

        Assert.Equal(TranslationErrorKind.Timeout, ex.Error.Kind);
        Assert.Equal(2, ex.Error.Retries);
        Assert.EndsWith("已自动重试 2 次。", ErrorText.Message(ex.Error, InterfaceLanguage.SimplifiedChinese), StringComparison.Ordinal);
    }

    [Fact]
    public async Task AnErrorInsideARetriedStream_CarriesTheRetryCount()
    {
        var transport = new SequencedTransport().StreamRefused(503).Add(onLine =>
        {
            onLine!("""{"error":{"message":"model overloaded"}}""");
            return Task.FromResult(new TransportResponse(200, string.Empty, "text/event-stream"));
        });

        var ex = await Assert.ThrowsAsync<TranslationException>(() => Translate(transport, new RecordingRetry().Create(), onPartial: _ => { }));

        Assert.Equal(1, ex.Error.Retries);
        Assert.Equal(2, transport.Requests);
    }

    [Fact]
    public async Task AnUnparsableAnswerAfterARetry_CarriesTheRetryCount()
    {
        // The retries happened whatever the last answer was, so the error says so ("Retried 1 time(s) automatically.").
        var transport = new SequencedTransport().Status(503).Ok("not json");
        var ex = await Assert.ThrowsAsync<TranslationException>(() => Translate(transport, new RecordingRetry().Create()));
        Assert.Equal(TranslationErrorKind.InvalidResponse, ex.Error.Kind);
        Assert.Equal(1, ex.Error.Retries);
    }

    // ---- streaming ------------------------------------------------------------------------------

    [Fact]
    public async Task Streaming_A503BeforeAnyOutput_IsRetried_AndOnlyTheSuccessfulAttemptsLinesReachTheCaller()
    {
        var transport = new SequencedTransport().StreamRefused(503).Stream("你", "好");
        var partials = new List<string>();

        var result = await Translate(transport, new RecordingRetry().Create(), onPartial: partials.Add);

        Assert.Equal("你好", result.Translation);
        Assert.Equal(2, transport.Requests);
        Assert.Equal(["你", "你好"], partials);
    }

    [Fact]
    public async Task Streaming_OnceALineWasHandedOver_NothingIsRetried()
    {
        // A reply that has already produced output and then ends with a retryable status must not be sent again.
        var transport = new SequencedTransport().StreamThenStatus(503, "你").Stream("again");
        var partials = new List<string>();
        var rec = new RecordingRetry();

        var ex = await Assert.ThrowsAsync<TranslationException>(() => Translate(transport, rec.Create(), onPartial: partials.Add));

        Assert.Equal(1, transport.Requests);
        Assert.Empty(rec.Waits);
        Assert.Equal(["你"], partials);
        Assert.Equal(503, ex.Error.StatusCode);
        Assert.Equal(0, ex.Error.Retries);
    }

    [Fact]
    public async Task Streaming_AnErrorInsideTheStream_IsNotRetried()
    {
        var transport = new SequencedTransport()
            .Add(onLine =>
            {
                onLine!("""{"error":{"message":"model overloaded"}}""");
                return Task.FromResult(new TransportResponse(200, string.Empty, "text/event-stream"));
            })
            .Stream("x");

        await Assert.ThrowsAsync<TranslationException>(() => Translate(transport, new RecordingRetry().Create(), onPartial: _ => { }));

        Assert.Equal(1, transport.Requests);
    }

    // ---- the other services ---------------------------------------------------------------------

    [Fact]
    public async Task VisionService_RetriesTemporaryErrors_PlainAndStreamed()
    {
        var plain = new SequencedTransport().Status(503).Ok(RetryTestData.VisionOk);
        var r1 = await new VisionTranslationService(plain, retry: new RecordingRetry().Create()).TranslateImageAsync(RetryTestData.Image(), CancellationToken.None);
        Assert.Equal("你好", r1.Translation);
        Assert.Equal(2, plain.Requests);

        var streamed = new SequencedTransport().StreamRefused(429, "1").Stream("〖译文〗你好", "\n〖原文〗hello");
        var rec = new RecordingRetry();
        var deltas = new List<ImageTranslationDelta>();
        var r2 = await new VisionTranslationService(streamed, retry: rec.Create()).TranslateImageAsync(RetryTestData.Image() with { ImageDataUrl = "data:image/png;base64,BBBB" }, CancellationToken.None, deltas.Add);
        Assert.Equal("你好", r2.Translation);
        Assert.Equal(2, streamed.Requests);
        Assert.Equal([TimeSpan.FromSeconds(1)], rec.Waits);
        Assert.NotEmpty(deltas);
    }

    [Fact]
    public async Task VisionService_GivesUpAfterTwoRetries_AndSaysSo()
    {
        var transport = new SequencedTransport().Status(500).Status(500).Status(500);
        var ex = await Assert.ThrowsAsync<TranslationException>(
            () => new VisionTranslationService(transport, retry: new RecordingRetry().Create()).TranslateImageAsync(RetryTestData.Image(), CancellationToken.None));
        Assert.Equal(3, transport.Requests);
        Assert.Equal(2, ex.Error.Retries);
        Assert.Equal("服务出错（HTTP 500）。 已自动重试 2 次。", ErrorText.Message(ex.Error, InterfaceLanguage.SimplifiedChinese));
    }

    [Fact]
    public async Task VisionService_ATimeoutAfterARetry_CarriesTheRetryCount()
    {
        var transport = new SequencedTransport().Status(503).Throw(new TimeoutException());
        var ex = await Assert.ThrowsAsync<TranslationException>(
            () => new VisionTranslationService(transport, retry: new RecordingRetry().Create()).TranslateImageAsync(RetryTestData.Image(), CancellationToken.None));
        Assert.Equal(TranslationErrorKind.Timeout, ex.Error.Kind);
        Assert.Equal(1, ex.Error.Retries);
    }

    [Fact]
    public async Task VisionService_DoesNotRetryAfterCancellationDuringTheWait()
    {
        using var cts = new CancellationTokenSource();
        var transport = new SequencedTransport().Status(503).Ok(RetryTestData.VisionOk);
        var rec = new RecordingRetry { OnWait = (_, _) => { cts.Cancel(); return Task.CompletedTask; } };
        var ex = await Assert.ThrowsAsync<TranslationException>(
            () => new VisionTranslationService(transport, retry: rec.Create()).TranslateImageAsync(RetryTestData.Image(), cts.Token));
        Assert.Equal(TranslationErrorKind.Cancelled, ex.Error.Kind);
        Assert.Equal(1, transport.Requests);
    }

    [Fact]
    public async Task StudyCardService_RetriesTemporaryErrors_PlainAndStreamed()
    {
        var plain = new SequencedTransport().Status(502).Ok(RetryTestData.StudyOk());
        var deck = await new StudyCardService(plain, retry: new RecordingRetry().Create()).GenerateAsync(RetryTestData.Req(), CancellationToken.None);
        Assert.Equal("hello", Assert.Single(deck.Deck.Cards).Term);
        Assert.Equal(2, plain.Requests);

        var streamed = new SequencedTransport().StreamRefused(503).Stream("""{"mode":"word","sourceLang":"en-US","grammarNote":"","cards":[{"term":"fox","pos":"n.","register":"日常高频","meaning":"狐狸"}]}""");
        var partials = new List<StudyDeckResult>();
        var final = await new StudyCardService(streamed, retry: new RecordingRetry().Create()).GenerateAsync(RetryTestData.Req() with { Text = "fox" }, CancellationToken.None, partials.Add);
        Assert.Equal("fox", Assert.Single(final.Deck.Cards).Term);
        Assert.Equal(2, streamed.Requests);
    }

    [Fact]
    public async Task StudyCardService_GivesUpAfterTwoRetries_AndSaysSo()
    {
        var transport = new SequencedTransport().Status(429).Status(429).Status(429);
        var ex = await Assert.ThrowsAsync<TranslationException>(
            () => new StudyCardService(transport, retry: new RecordingRetry().Create()).GenerateAsync(RetryTestData.Req(), CancellationToken.None));
        Assert.Equal(3, transport.Requests);
        Assert.Equal(2, ex.Error.Retries);
        Assert.Equal("Too many requests (HTTP 429). Retried 2 time(s) automatically.", ErrorText.Message(ex.Error, InterfaceLanguage.English));
    }

    [Fact]
    public async Task StudyCardService_ANetworkErrorAfterARetry_CarriesTheRetryCount()
    {
        var transport = new SequencedTransport().Status(503).Throw(new HttpRequestException("refused", new SocketException((int)SocketError.ConnectionRefused)));
        var ex = await Assert.ThrowsAsync<TranslationException>(
            () => new StudyCardService(transport, retry: new RecordingRetry().Create()).GenerateAsync(RetryTestData.Req(), CancellationToken.None));
        Assert.Equal(TranslationErrorKind.Network, ex.Error.Kind);
        Assert.Equal(1, ex.Error.Retries);
    }
}

/// <summary>The transport reads Retry-After from every kind of request, and a non-2xx answer never reaches the line callback.</summary>
public class RetryAfterOverTheWireTests
{
    /// <summary>Serves one request with the given status line, headers and body, after reading the request completely.</summary>
    private static async Task ServeAsync(TcpListener listener, string statusLine, string headers, string body)
    {
        using var client = await listener.AcceptTcpClientAsync();
        var stream = client.GetStream();
        var buffer = new byte[64 * 1024];
        var received = new StringBuilder();
        while (true)
        {
            var read = await stream.ReadAsync(buffer);
            if (read == 0) return;
            received.Append(Encoding.ASCII.GetString(buffer, 0, read));
            var text = received.ToString();
            var headEnd = text.IndexOf("\r\n\r\n", StringComparison.Ordinal);
            if (headEnd < 0) continue;
            var lengthLine = text[..headEnd].Split("\r\n").FirstOrDefault(l => l.StartsWith("Content-Length:", StringComparison.OrdinalIgnoreCase));
            var bodyLength = lengthLine is null ? 0 : int.Parse(lengthLine["Content-Length:".Length..].Trim(), System.Globalization.CultureInfo.InvariantCulture);
            if (text.Length - (headEnd + 4) >= bodyLength) break;
        }
        var payload = Encoding.UTF8.GetBytes(body);
        var head = Encoding.ASCII.GetBytes($"HTTP/1.1 {statusLine}\r\n{headers}Content-Length: {payload.Length}\r\nConnection: close\r\n\r\n");
        await stream.WriteAsync(head);
        await stream.WriteAsync(payload);
        await stream.FlushAsync();
    }

    private static (TcpListener Listener, Uri Url) Listen()
    {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        return (listener, new Uri($"http://127.0.0.1:{((IPEndPoint)listener.LocalEndpoint).Port}/v1/chat/completions"));
    }

    [Theory]
    [InlineData("Retry-After: 2\r\n", "2")]
    [InlineData("Retry-After: 1.5\r\n", "1.5")]
    [InlineData("Retry-After: Sat, 28 Nov 2026 12:00:03 GMT\r\n", "Sat, 28 Nov 2026 12:00:03 GMT")]
    [InlineData("", null)]
    public async Task PostJson_FillsRetryAfter(string header, string? expected)
    {
        var (listener, url) = Listen();
        try
        {
            var server = ServeAsync(listener, "503 Service Unavailable", "Content-Type: application/json\r\n" + header, "{}");
            using var transport = new HttpTranslationTransport();
            var response = await transport.PostJsonAsync(url, "k", "{}", TimeSpan.FromSeconds(10), CancellationToken.None);
            await server;
            Assert.Equal(503, response.StatusCode);
            Assert.Equal(expected, response.RetryAfter);
        }
        finally { listener.Stop(); }
    }

    [Fact]
    public async Task Send_FillsRetryAfter()
    {
        var (listener, url) = Listen();
        try
        {
            var server = ServeAsync(listener, "429 Too Many Requests", "Content-Type: application/json\r\nRetry-After: 3\r\n", "{}");
            using var transport = new HttpTranslationTransport();
            var response = await transport.SendAsync("POST", url, [], "{}", TimeSpan.FromSeconds(10), CancellationToken.None);
            await server;
            Assert.Equal(429, response.StatusCode);
            Assert.Equal("3", response.RetryAfter);
        }
        finally { listener.Stop(); }
    }

    [Fact]
    public async Task PostSse_FillsRetryAfter_AndAnErrorAnswerNeverGivesALineToTheCallback_EvenIfItsBodyLooksLikeAStream()
    {
        var (listener, url) = Listen();
        try
        {
            var body = "data: {\"choices\":[{\"delta\":{\"content\":\"x\"}}]}\n\ndata: [DONE]\n\n";
            var server = ServeAsync(listener, "503 Service Unavailable", "Content-Type: text/event-stream\r\nRetry-After: 4\r\n", body);
            using var transport = new HttpTranslationTransport();
            var lines = new List<string>();
            var response = await transport.PostSseAsync(url, "k", "{}", TimeSpan.FromSeconds(10), lines.Add, CancellationToken.None);
            await server;
            Assert.Equal(503, response.StatusCode);
            Assert.Equal("4", response.RetryAfter);
            Assert.Empty(lines);
            Assert.Equal(body, response.Body);
        }
        finally { listener.Stop(); }
    }

    [Fact]
    public async Task OverARealSocket_A503ThenA200_IsRetriedByTheTranslator()
    {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        try
        {
            var port = ((IPEndPoint)listener.LocalEndpoint).Port;
            var server = Task.Run(async () =>
            {
                await ServeAsync(listener, "503 Service Unavailable", "Content-Type: application/json\r\nRetry-After: 0\r\n", "{}");
                await ServeAsync(listener, "200 OK", "Content-Type: application/json\r\n", SequencedTransport.ChatOk);
            });
            using var transport = new HttpTranslationTransport();
            var rec = new RecordingRetry();
            var req = RetryTestData.Req() with { BaseUrl = $"http://127.0.0.1:{port}/v1" };

            var result = await new OpenAiCompatibleTranslator(transport, TimeSpan.FromSeconds(10), rec.Create()).TranslateAsync(req, CancellationToken.None);

            await server;
            Assert.Equal("译文", result.Translation);
            Assert.Equal(["retry 1/2 after HTTP 503, waiting 0 ms (Retry-After)"], rec.Log);
        }
        finally { listener.Stop(); }
    }
}
