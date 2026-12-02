namespace BiliIndexTranslate.Core.Translation;

/// <summary>The service's own explanation in an OpenAI-style error body, shared by every request that can fail with an HTTP status.</summary>
internal static class HttpErrorDetail
{
    /// <summary>The <c>error.message</c> (or similar) of a JSON error body; null for an empty body, HTML, or text that is not informative.</summary>
    public static string? FromBody(string? responseBody)
    {
        if (string.IsNullOrWhiteSpace(responseBody)) return null;
        var body = responseBody.TrimStart();
        if (body.StartsWith('<')) return null; // never surface HTML
        if (ChatCompletionParser.TryParse(body, out _, out var err) || err is null) return null;
        // TryParse reports {"error":{"message":...}} as an error string; reuse it when it is informative.
        if (err.StartsWith("Response", StringComparison.Ordinal) || err.StartsWith("Empty", StringComparison.Ordinal) || err.StartsWith("The endpoint", StringComparison.Ordinal))
            return null;
        return err;
    }
}
