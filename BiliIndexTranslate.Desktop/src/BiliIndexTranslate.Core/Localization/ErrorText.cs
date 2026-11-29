using System.Globalization;
using BiliIndexTranslate.Core.Translation;

namespace BiliIndexTranslate.Core.Localization;

/// <summary>
/// Renders a <see cref="TranslationError"/> for the user in the interface language, and builds the errors whose
/// sentences are ours. <see cref="TranslationError.Message"/> stays English (it goes to the log and the diagnostic
/// bundle); what the user reads is <see cref="Message"/> here. Text that is not ours (a service's own words,
/// exception type names, error codes, HTTP statuses) is passed as an argument and is never translated.
/// </summary>
public static class ErrorText
{
    /// <summary>The error text in <paramref name="language"/>; the English <see cref="TranslationError.Message"/> when the error has no key.</summary>
    public static string Message(TranslationError error, string? language)
    {
        var text = Text(error, language);
        return error.Retries > 0 ? text + " " + UiText.Translate(language, "Err_Retried", error.Retries) : text;
    }

    private static string Text(TranslationError error, string? language)
    {
        if (error.TextKey is not { } key || !UiText.English.ContainsKey(key)) return error.Message;
        var args = new object?[error.TextArgs.Count];
        for (var i = 0; i < args.Length; i++)
            args[i] = error.TextArgs[i] is NetworkTarget t ? TargetName(language, t) : error.TextArgs[i];
        return UiText.Translate(language, key, args);
    }

    /// <summary>The suggestion shown under the message in <paramref name="language"/>; null when there is nothing actionable.</summary>
    public static string? Hint(TranslationError error, string? language)
    {
        var key = error.Kind switch
        {
            TranslationErrorKind.Http when error.StatusCode == 412 && error.Route == RequestRoute.Direct => "Err_Hint_Http412Direct",
            TranslationErrorKind.Http when error.StatusCode == 412 && error.Route == RequestRoute.Relay => "Err_Hint_Http412Relay",
            TranslationErrorKind.Http when error.StatusCode is 401 or 403 => "Err_Hint_Auth",
            TranslationErrorKind.Http when error.StatusCode == 404 => "Err_Hint_NotFound",
            TranslationErrorKind.Http when error.StatusCode == 429 => "Err_Hint_RateLimit",
            TranslationErrorKind.Timeout => "Err_Hint_Timeout",
            TranslationErrorKind.Network when error.Target == NetworkTarget.Proxy => "Err_Hint_NetProxy",
            TranslationErrorKind.Network when error.Target == NetworkTarget.Relay => "Err_Hint_NetRelay",
            TranslationErrorKind.Network when error.Target == NetworkTarget.Endpoint => "Err_Hint_NetEndpoint",
            TranslationErrorKind.Network => "Err_Hint_Network",
            TranslationErrorKind.InvalidResponse => "Err_Hint_Invalid",
            TranslationErrorKind.Configuration => "Err_Hint_Config",
            _ => null,
        };
        return key is null ? null : UiText.Translate(language, key);
    }

    /// <summary>The name of a network target in <paramref name="language"/> ("endpoint", "relay", "proxy").</summary>
    public static string TargetName(string? language, NetworkTarget target) => UiText.Translate(language, target switch
    {
        NetworkTarget.Relay => "Err_Target_Relay",
        NetworkTarget.Proxy => "Err_Target_Proxy",
        _ => "Err_Target_Endpoint",
    });

    /// <summary>An error whose English <see cref="TranslationError.Message"/> is the English text of <paramref name="key"/> filled with <paramref name="args"/>.</summary>
    public static TranslationError Create(TranslationErrorKind kind, string key, RequestRoute route, int? statusCode = null, params object?[] args)
        => new(kind, UiText.Translate(InterfaceLanguage.English, key, args), route, statusCode)
        {
            TextKey = key,
            TextArgs = args,
        };

    /// <summary>
    /// The English text of <paramref name="key"/>. Parsers and resolvers report their fixed sentences with this
    /// instead of a copy of the text, so <see cref="FromEnglish"/> always recognizes them.
    /// </summary>
    internal static string En(string key) => UiText.Translate(InterfaceLanguage.English, key);

    /// <summary>
    /// An error for a sentence that parsers and resolvers report in English: when it is one of our fixed
    /// sentences it gets its key, otherwise (a service's own message, a custom template's details) it stays as it is.
    /// </summary>
    public static TranslationError FromEnglish(TranslationErrorKind kind, string english, RequestRoute route, int? statusCode = null)
        => FixedSentences.Value.TryGetValue(english, out var key)
            ? Create(kind, key, route, statusCode)
            : new TranslationError(kind, english, route, statusCode);

    public static TranslationError Cancelled(RequestRoute route) => Create(TranslationErrorKind.Cancelled, "Err_Cancelled", route);

    public static TranslationError Timeout(TimeSpan timeout, RequestRoute route)
        => Create(TranslationErrorKind.Timeout, "Err_Timeout", route, null, timeout.TotalSeconds.ToString("0", CultureInfo.InvariantCulture));

    /// <summary>"The service answered with HTTP <paramref name="status"/>", plus the service's own explanation when it gave one (never translated).</summary>
    public static TranslationError HttpFailure(int status, string? detail, RequestRoute route)
    {
        var tail = string.IsNullOrWhiteSpace(detail) ? string.Empty : " " + detail;
        return status switch
        {
            412 => Create(TranslationErrorKind.Http, "Err_Http412", route, status, tail),
            401 => Create(TranslationErrorKind.Http, "Err_Http401", route, status, tail),
            403 => Create(TranslationErrorKind.Http, "Err_Http403", route, status, tail),
            404 => Create(TranslationErrorKind.Http, "Err_Http404", route, status, tail),
            429 => Create(TranslationErrorKind.Http, "Err_Http429", route, status, tail),
            >= 500 => Create(TranslationErrorKind.Http, "Err_HttpServer", route, status, status, tail),
            _ => Create(TranslationErrorKind.Http, "Err_HttpOther", route, status, status, tail),
        };
    }

    /// <summary>A request that failed with something other than a network or HTTP problem; only the exception's type name is shown.</summary>
    public static TranslationError RequestFailed(Exception ex, RequestRoute route)
        => Create(TranslationErrorKind.Network, "Err_RequestFailedType", route, null, ex.GetType().Name);

    public static TranslationError Unexpected(Exception ex, RequestRoute route)
        => Create(TranslationErrorKind.Network, "Err_Unexpected", route, null, ex.GetType().Name);

    // The English sentences of keys without placeholders, by text. Built from the table so the message and the key cannot drift apart.
    private static readonly Lazy<Dictionary<string, string>> FixedSentences = new(() =>
    {
        var map = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var (key, text) in UiText.English)
        {
            if (!key.StartsWith("Err_", StringComparison.Ordinal) || key.StartsWith("Err_Hint_", StringComparison.Ordinal) || key.StartsWith("Err_Target_", StringComparison.Ordinal)) continue;
            if (System.Text.RegularExpressions.Regex.IsMatch(text, @"\{\d+\}")) continue;
            map.TryAdd(text, key);
        }
        return map;
    });
}
