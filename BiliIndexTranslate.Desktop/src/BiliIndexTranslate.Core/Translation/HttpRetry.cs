using System.Globalization;

namespace BiliIndexTranslate.Core.Translation;

/// <summary>The last response of a retried request and how many retries it took to get it.</summary>
public readonly record struct RetryOutcome(TransportResponse Response, int Retries);

/// <summary>
/// Automatic back-off for rate limits and temporary server errors, the same rules as the extension's
/// <c>retryRequest</c>: only an answer with status 429, 500, 502, 503 or 504 is retried, on the same route, at
/// most <see cref="MaxRetries"/> times. The wait is the server's <c>Retry-After</c> (seconds, decimals allowed,
/// or an HTTP date), or 500 ms × 2^retries × jitter(0.8–1.2) without one; a <c>Retry-After</c> longer than
/// <see cref="MaxDelay"/> means no retry. Network errors, timeouts and cancellation are never retried: they
/// leave <see cref="RunAsync"/> as the exception they are. Every attempt is a fresh call of the transport, so
/// it has its own timeout; the wait is not part of any attempt. The wait, the jitter and the clock can be
/// replaced so tests never sleep.
/// </summary>
public sealed class HttpRetry
{
    public const int MaxRetries = 2;
    public static readonly TimeSpan BaseDelay = TimeSpan.FromMilliseconds(500);
    public static readonly TimeSpan MaxDelay = TimeSpan.FromSeconds(8);

    private readonly Func<TimeSpan, CancellationToken, Task> _delay;
    private readonly Func<double> _random;
    private readonly Func<DateTimeOffset> _now;
    private readonly Action<string>? _log;

    /// <param name="delay">Waits for the given time; must throw <see cref="OperationCanceledException"/> as soon as the token is cancelled. Default: <see cref="Task.Delay(TimeSpan, CancellationToken)"/>.</param>
    /// <param name="random">A value in [0, 1) that the jitter is made from. Default: <see cref="Random.Shared"/>.</param>
    /// <param name="now">The clock an HTTP-date <c>Retry-After</c> is measured against.</param>
    /// <param name="log">Receives one line per retry; it never contains a URL, a key or any response content.</param>
    public HttpRetry(Func<TimeSpan, CancellationToken, Task>? delay = null, Func<double>? random = null, Func<DateTimeOffset>? now = null, Action<string>? log = null)
    {
        _delay = delay ?? Task.Delay;
        _random = random ?? Random.Shared.NextDouble;
        _now = now ?? (() => DateTimeOffset.UtcNow);
        _log = log;
    }

    public static bool IsRetryableStatus(int status) => status is 429 or 500 or 502 or 503 or 504;

    /// <summary>Retry-After as a wait: seconds (decimals allowed) or an HTTP date (it always has a weekday or month name). Null when absent or anything else.</summary>
    public static TimeSpan? ParseRetryAfter(string? value, DateTimeOffset now)
    {
        if (value is null) return null;
        var text = value.Trim();
        if (text.Length == 0) return null;
        if (text.All(c => c is >= '0' and <= '9' or '.'))
        {
            return double.TryParse(text, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var seconds) && seconds < TimeSpan.MaxValue.TotalSeconds / 2
                ? TimeSpan.FromSeconds(seconds)
                : null;
        }
        if (!text.Any(char.IsLetter)) return null;
        if (!DateTimeOffset.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AllowWhiteSpaces, out var at)) return null;
        var wait = at - now;
        return wait < TimeSpan.Zero ? TimeSpan.Zero : wait;
    }

    /// <summary>The wait before retry number <paramref name="retried"/> + 1, or null when the server asks for more than <see cref="MaxDelay"/>.</summary>
    public TimeSpan? DelayFor(string? retryAfter, int retried, out bool fromServer)
    {
        var asked = ParseRetryAfter(retryAfter, _now());
        fromServer = asked is not null;
        if (asked is { } a) return a > MaxDelay ? null : a;
        var jitter = 0.8 + _random() * 0.4;
        return TimeSpan.FromMilliseconds(BaseDelay.TotalMilliseconds * Math.Pow(2, retried) * jitter);
    }

    /// <summary>
    /// Runs <paramref name="attempt"/> until it returns an answer that is not retryable (or the retries or the
    /// server's patience are used up) and returns that answer. <paramref name="mayRetry"/> is asked before each
    /// retry; a streamed reply that has already handed text to the caller says no, so output is never repeated.
    /// <paramref name="onRetry"/> receives the number of retries made so far each time one is about to start, so a caller whose
    /// later attempt fails with an exception still knows how many retries preceded it.
    /// <paramref name="effectiveStatus"/> says which status decides whether to retry; the default is the HTTP status. A DeepLX
    /// service that is rate limited often answers HTTP 200 with <c>{"code":429}</c>, so that path passes <see cref="DeeplxProtocol.EffectiveStatus"/>.
    /// Cancelling during the wait throws <see cref="OperationCanceledException"/> and no further request is sent.
    /// </summary>
    public async Task<RetryOutcome> RunAsync(Func<Task<TransportResponse>> attempt, CancellationToken ct, Func<bool>? mayRetry = null, Action<int>? onRetry = null, Func<TransportResponse, int>? effectiveStatus = null)
    {
        for (var retried = 0; ; retried++)
        {
            var response = await attempt().ConfigureAwait(false);
            var status = effectiveStatus?.Invoke(response) ?? response.StatusCode;
            if (!IsRetryableStatus(status) || retried >= MaxRetries || mayRetry?.Invoke() == false)
                return new RetryOutcome(response, retried);
            var wait = DelayFor(response.RetryAfter, retried, out var fromServer);
            if (wait is not { } delay) return new RetryOutcome(response, retried);

            onRetry?.Invoke(retried + 1);
            _log?.Invoke($"retry {retried + 1}/{MaxRetries} after HTTP {status}, waiting {delay.TotalMilliseconds.ToString("0", CultureInfo.InvariantCulture)} ms{(fromServer ? " (Retry-After)" : string.Empty)}");
            await _delay(delay, ct).ConfigureAwait(false);
            ct.ThrowIfCancellationRequested();
        }
    }
}
