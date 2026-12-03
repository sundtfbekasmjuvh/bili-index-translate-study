using System.Text.RegularExpressions;

namespace BiliIndexTranslate.Core.Vocabulary;

/// <summary>
/// Which language a value stands for, for comparing only (the stored value is never changed) and "the same word": two cards are the
/// same headword when kind, text and target language agree and their source languages are compatible. The same table lives in the
/// extension (vocab.js, languageKey); tests/shared/vocab-languages.json and vocab-identity-cases.json are run against both.
/// </summary>
public static class VocabularyLanguages
{
    private static readonly Dictionary<string, string[]> Aliases = new()
    {
        ["zh-hans"] = ["中文", "简体中文", "汉语", "chinese", "simplified chinese", "zh", "zh-cn", "zh-sg", "zh-hans"],
        ["zh-hant"] = ["繁体中文", "繁體中文", "traditional chinese", "zh-tw", "zh-hk", "zh-mo", "zh-hant"],
        ["en"] = ["英语", "英文", "english"],
        ["ja"] = ["日语", "日文", "日本語", "japanese"],
        ["ko"] = ["韩语", "한국어", "korean"],
        ["fr"] = ["法语", "français", "french"],
        ["de"] = ["德语", "deutsch", "german"],
        ["es"] = ["西班牙语", "español", "spanish"],
        ["ru"] = ["俄语", "русский", "russian"],
        ["pt"] = ["葡萄牙语", "português", "portuguese"],
        ["it"] = ["意大利语", "italiano", "italian"],
        ["vi"] = ["越南语", "tiếng việt", "vietnamese"],
        ["th"] = ["泰语", "ไทย", "thai"],
    };

    private static readonly Dictionary<string, string> ByName = Aliases
        .SelectMany(kv => kv.Value.Select(name => (name, code: kv.Key)))
        .ToDictionary(x => x.name, x => x.code, StringComparer.Ordinal);

    private static readonly Regex Tag = new("^[a-z]{2,3}(?:-[a-z0-9]{1,8})*$", RegexOptions.CultureInvariant);

    /// <summary>
    /// "" for none, a known name or code as its code (zh-hans / zh-hant for Chinese), another BCP-47 tag as its primary subtag, anything
    /// else lowercased with its white space collapsed.
    /// </summary>
    public static string Key(string? value)
    {
        var s = VocabularyEntry.NormalizeText(value).ToLowerInvariant();
        if (s.Length == 0) return string.Empty;
        if (ByName.TryGetValue(s, out var known)) return known;
        var tag = s.Replace('_', '-');
        if (ByName.TryGetValue(tag, out known)) return known;
        if (!Tag.IsMatch(tag)) return s;
        var parts = tag.Split('-');
        if (parts[0] != "zh") return parts[0];
        var rest = parts.Skip(1).ToArray();
        if (rest.Contains("hant")) return "zh-hant";
        if (rest.Contains("hans")) return "zh-hans";
        return rest.Any(p => p is "tw" or "hk" or "mo") ? "zh-hant" : "zh-hans";
    }

    /// <summary>
    /// Whether two source languages can belong to the same word: when either is unknown they can, when both are known they must be the
    /// same language. Not transitive, so it is only used to find what a new card matches.
    /// </summary>
    public static bool SourcesCompatible(string? a, string? b)
    {
        var ka = Key(a);
        var kb = Key(b);
        return ka.Length == 0 || kb.Length == 0 || ka == kb;
    }

    /// <summary>Whether <paramref name="entry"/> is the same headword as a card of this kind, text and languages.</summary>
    public static bool IsSameHeadword(VocabularyEntry entry, VocabularyKind kind, string? text, string? sourceLanguage, string? targetLanguage)
        => entry.Kind == kind
           && string.Equals(VocabularyEntry.NormalizeText(entry.Text), VocabularyEntry.NormalizeText(text), StringComparison.OrdinalIgnoreCase)
           && Key(entry.TargetLanguage) == Key(targetLanguage)
           && SourcesCompatible(entry.SourceLanguage, sourceLanguage);

    /// <summary>The entries that are the same headword as this card, newest first (entries with the same time keep their order).</summary>
    public static IReadOnlyList<VocabularyEntry> FindHeadword(IEnumerable<VocabularyEntry> entries, VocabularyKind kind, string? text, string? sourceLanguage, string? targetLanguage)
        => entries.Where(e => IsSameHeadword(e, kind, text, sourceLanguage, targetLanguage)).OrderByDescending(e => e.AddedAt).ToList();
}
