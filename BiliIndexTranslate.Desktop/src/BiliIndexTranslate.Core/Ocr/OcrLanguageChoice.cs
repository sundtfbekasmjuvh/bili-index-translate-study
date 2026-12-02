namespace BiliIndexTranslate.Core.Ocr;

/// <summary>
/// Picks the OCR language for an explicit Source language setting from the recognizer languages Windows has installed.
/// Pure so it can be tested without Windows; the App layer only reads the list and creates the engine.
/// </summary>
public static class OcrLanguageChoice
{
    /// <summary>Preferred tags for a primary language when several variants are installed, best first.</summary>
    private static readonly Dictionary<string, string[]> Preferred = new(StringComparer.OrdinalIgnoreCase)
    {
        ["zh"] = ["zh-Hans-CN", "zh-Hans", "zh-CN"],
        ["en"] = ["en-US"],
    };

    /// <summary>
    /// The installed language tag to use, or null to keep the system default: when the setting is "auto" or empty,
    /// or no installed language has the same primary language. An exact tag match wins, then the preferred variant
    /// of the primary language (zh-Hans for "zh", en-US for "en"), then the first installed variant.
    /// </summary>
    public static string? Choose(IEnumerable<string>? availableTags, string? sourceLanguage)
    {
        if (availableTags is null || Settings.SourceLanguages.IsAuto(sourceLanguage)) return null;
        var wanted = sourceLanguage!.Trim();
        var available = availableTags.Where(t => !string.IsNullOrWhiteSpace(t)).Select(t => t.Trim()).ToList();

        var exact = available.FirstOrDefault(t => t.Equals(wanted, StringComparison.OrdinalIgnoreCase));
        if (exact is not null) return exact;

        var primary = Primary(wanted);
        var sameLanguage = available.Where(t => Primary(t).Equals(primary, StringComparison.OrdinalIgnoreCase)).ToList();
        if (sameLanguage.Count == 0) return null;

        if (Preferred.TryGetValue(primary, out var order))
        {
            foreach (var tag in order)
            {
                var hit = sameLanguage.FirstOrDefault(t => t.Equals(tag, StringComparison.OrdinalIgnoreCase));
                if (hit is not null) return hit;
            }
        }
        return sameLanguage[0];
    }

    private static string Primary(string tag)
    {
        var i = tag.IndexOfAny(['-', '_']);
        return i < 0 ? tag : tag[..i];
    }
}
