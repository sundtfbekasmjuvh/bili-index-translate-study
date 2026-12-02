using BiliIndexTranslate.Core.Localization;

namespace BiliIndexTranslate.Core.Translation;

/// <summary>The settings window's "Try a sentence" line: which glossary rules a sentence would hit.</summary>
public static class GlossaryPreview
{
    /// <summary>
    /// Empty while there is no sentence; "No rule hit." when nothing matches; otherwise the count and the entries
    /// ("2 hits: Enter key → 回车键; key → 钥匙"; a locked term is shown once). Uses the matcher the translator uses.
    /// </summary>
    public static string Describe(string? rawGlossary, string? sentence, string? language)
    {
        if (string.IsNullOrWhiteSpace(sentence)) return string.Empty;
        var hits = GlossaryEngine.MatchHits(rawGlossary, sentence);
        if (hits.Count == 0) return UiText.Translate(language, "Settings_GlossaryTryNone");
        var list = string.Join(
            UiText.Translate(language, "Settings_GlossaryTrySeparator"),
            hits.Select(h => h.Source == h.Target ? h.Source : $"{h.Source} → {h.Target}"));
        return UiText.Translate(language, hits.Count == 1 ? "Settings_GlossaryTryHit" : "Settings_GlossaryTryHits", hits.Count, list);
    }
}
