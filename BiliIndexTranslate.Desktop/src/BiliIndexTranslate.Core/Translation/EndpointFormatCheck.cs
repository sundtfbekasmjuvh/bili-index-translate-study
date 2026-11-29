using System.Text.RegularExpressions;

namespace BiliIndexTranslate.Core.Translation;

public enum EndpointMismatchKind
{
    None,

    /// <summary>DeepLX format, but the address ends like an OpenAI-compatible root or chat endpoint.</summary>
    DeeplxWithOpenAiPath,

    /// <summary>OpenAI format, but the address holds "{apiKey}", which that format does not fill in.</summary>
    OpenAiWithApiKeyPlaceholder,

    /// <summary>OpenAI format, but the address ends in /translate.</summary>
    OpenAiWithDeeplxPath,
}

/// <param name="Kind">What does not fit.</param>
/// <param name="Blocking">True when saving would be refused anyway (<see cref="EndpointResolver"/>); the other mismatches are hints.</param>
/// <param name="TextKey">The <c>UiText</c> key of the message; null when nothing is wrong.</param>
public sealed record EndpointCheck(EndpointMismatchKind Kind, bool Blocking, string? TextKey)
{
    public static readonly EndpointCheck Ok = new(EndpointMismatchKind.None, false, null);
}

/// <summary>
/// Catches an endpoint entered under the wrong API format, with the same rules as the browser extension's settings page.
/// The address checked is the one in use: the relay address when the relay is on, otherwise the endpoint. The custom
/// format is never checked because its template decides what the address looks like.
/// </summary>
public static partial class EndpointFormatCheck
{
    [GeneratedRegex(@"/chat/completions$|/v\d+$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex OpenAiPathRegex();

    [GeneratedRegex(@"/translate$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex TranslatePathRegex();

    [GeneratedRegex(@"\{\{?apiKey\}?\}", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex ApiKeyRegex();

    public static EndpointCheck Check(ApiFormat format, string? baseUrl, bool useRelay, string? relayPrefix)
    {
        if (format == ApiFormat.Custom) return EndpointCheck.Ok;

        var address = ((useRelay ? relayPrefix : baseUrl) ?? string.Empty).Trim();
        var path = PathOf(address);

        if (format == ApiFormat.Deeplx)
            return OpenAiPathRegex().IsMatch(path)
                ? new EndpointCheck(EndpointMismatchKind.DeeplxWithOpenAiPath, false, "Settings_MismatchOpenAiRoot")
                : EndpointCheck.Ok;

        if (ApiKeyRegex().IsMatch(address))
            return new EndpointCheck(EndpointMismatchKind.OpenAiWithApiKeyPlaceholder, true, "Settings_MismatchApiKey");

        return TranslatePathRegex().IsMatch(path)
            ? new EndpointCheck(EndpointMismatchKind.OpenAiWithDeeplxPath, false, "Settings_MismatchDeeplx")
            : EndpointCheck.Ok;
    }

    /// <summary>The path of an absolute http(s) address without query, fragment and trailing slashes; empty for anything else.</summary>
    private static string PathOf(string address)
        => Uri.TryCreate(address, UriKind.Absolute, out var uri) && (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps)
            ? uri.AbsolutePath.TrimEnd('/')
            : string.Empty;

    /// <summary>The placeholder shown in the endpoint box for a format (the browser extension's texts).</summary>
    public static string Placeholder(ApiFormat format) => format switch
    {
        ApiFormat.Deeplx => "https://host/translate?token={apiKey}",
        ApiFormat.Custom => "https://api.example.com/translate",
        _ => Settings.AppSettings.DefaultBaseUrl,
    };

    /// <summary>True when the format sends chat requests, so the model, vision model and glossary apply.</summary>
    public static bool UsesChatModels(ApiFormat format) => format == ApiFormat.OpenAi;
}
