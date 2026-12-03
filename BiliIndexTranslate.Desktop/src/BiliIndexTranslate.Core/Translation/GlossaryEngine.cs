using System.Globalization;
using System.Text.RegularExpressions;

namespace BiliIndexTranslate.Core.Translation;

public readonly record struct GlossaryEntry(string Source, string Target);

/// <summary>
/// Dynamic hit-only glossary &amp; immutable term lock engine aligned with Bilibili Index-Translate's
/// official <c>instTrans</c> constrained translation template.
/// </summary>
public static partial class GlossaryEngine
{
    [GeneratedRegex(@"^(.*?)\s*(?:=>|->|→|\t|=)\s*(.+)$")]
    private static partial Regex ArrowSeparatorRegex();

    [GeneratedRegex(@"`[^`\r\n]{1,120}`")]
    private static partial Regex InlineBacktickCodeRegex();

    public const int DefaultMaxHits = 24;

    // Code point ranges [first, last], sorted, of scripts that are not split by spaces: their characters are not
    // "word characters", so a term in them matches as a fragment. The same table is in bili-index-translate/glossary.js.
    private static readonly (int First, int Last)[] SpacelessRanges =
    [
        (0x0E00, 0x0E7F), // Thai
        (0x0E80, 0x0EFF), // Lao
        (0x1000, 0x109F), // Myanmar
        (0x1100, 0x11FF), // Hangul Jamo
        (0x1780, 0x17FF), // Khmer
        (0x19E0, 0x19FF), // Khmer Symbols
        (0x3005, 0x3007), // 々 〆 〇
        (0x3021, 0x3029), // Hangzhou numerals
        (0x3038, 0x303C), // 〸 〹 〺 〻 〼
        (0x3041, 0x309F), // Hiragana
        (0x30A0, 0x30FF), // Katakana
        (0x3130, 0x318F), // Hangul Compatibility Jamo
        (0x31F0, 0x31FF), // Katakana Phonetic Extensions
        (0x3400, 0x4DBF), // CJK Extension A
        (0x4E00, 0x9FFF), // CJK Unified Ideographs
        (0xA960, 0xA97F), // Hangul Jamo Extended-A
        (0xA9E0, 0xA9FF), // Myanmar Extended-B
        (0xAA60, 0xAA7F), // Myanmar Extended-A
        (0xAC00, 0xD7AF), // Hangul Syllables
        (0xD7B0, 0xD7FF), // Hangul Jamo Extended-B
        (0xF900, 0xFAFF), // CJK Compatibility Ideographs
        (0xFF66, 0xFF9F), // Halfwidth Katakana
        (0xFFA0, 0xFFDC), // Halfwidth Hangul
        (0x1B000, 0x1B16F), // Kana Supplement, Kana Extended-A, Small Kana Extension
        (0x20000, 0x2EE5F), // CJK Extensions B to F, I
        (0x2F800, 0x2FA1F), // CJK Compatibility Ideographs Supplement
        (0x30000, 0x323AF), // CJK Extensions G, H
    ];

    // Tried in this order, before the plain end of the source.
    private static readonly string[] Suffixes = ["'s", "\u2019s", "es", "s"];

    /// <summary>A parsed rule: the entry (source and target without "*") and how it is matched.</summary>
    private sealed record Rule(GlossaryEntry Entry, bool WildLeft, bool WildRight, Regex Finder);

    private sealed record Snapshot(string Raw, IReadOnlyList<Rule> Rules, IReadOnlyList<GlossaryEntry> Entries);

    // The last parsed glossary, so the same text is not parsed (and its regexes built) again for every request.
    private static Snapshot? _cache;

    private static Snapshot Load(string raw)
    {
        var cached = _cache;
        if (cached is not null && cached.Raw == raw) return cached;

        var rules = new List<Rule>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        foreach (var rawLine in raw.Split('\n'))
        {
            var line = rawLine.Trim();
            if (line.Length == 0 || line.StartsWith('#') || line.StartsWith("//", StringComparison.Ordinal))
                continue;

            string src;
            string tgt;
            var m = ArrowSeparatorRegex().Match(line);
            var isPair = m.Success;
            if (isPair)
            {
                src = m.Groups[1].Value.Trim();
                tgt = m.Groups[2].Value.Trim();
            }
            else
            {
                // Single term on a line = immutable no-translate lock (src -> src)
                src = line;
                tgt = line;
            }

            var wildLeft = src.StartsWith('*');
            var wildRight = src.EndsWith('*');
            src = src.TrimStart('*').TrimEnd('*').Trim();
            if (!isPair) tgt = src;

            if (src.Length == 0 || tgt.Length == 0) continue;
            if (!seen.Add(src)) continue;
            var finder = new Regex(Regex.Escape(src), RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
            rules.Add(new Rule(new GlossaryEntry(src, tgt), wildLeft, wildRight, finder));
        }

        // Longest source first; OrderByDescending is stable, so equal lengths keep the file order.
        var ordered = rules.OrderByDescending(r => r.Entry.Source.Length).ToList();
        var snapshot = new Snapshot(raw, ordered, ordered.Select(r => r.Entry).ToList());
        _cache = snapshot;
        return snapshot;
    }

    /// <summary>
    /// The entries of a glossary text, longest source first. A "*" at either end of a source is removed here (it only
    /// changes how the entry is matched); empty lines, comments, empty sources and duplicates are dropped.
    /// </summary>
    public static IReadOnlyList<GlossaryEntry> Parse(string? rawText)
    {
        if (string.IsNullOrWhiteSpace(rawText)) return Array.Empty<GlossaryEntry>();
        return Load(rawText).Entries;
    }

    /// <summary>
    /// The entries whose source occurs in the text as a whole word (see the rules in glossary.js; both sides run the
    /// cases in tests/shared/glossary-cases.json), longest source first, at most <paramref name="maxHits"/>.
    /// </summary>
    public static IReadOnlyList<GlossaryEntry> MatchHits(string? rawGlossary, string? sourceText, int maxHits = DefaultMaxHits)
    {
        if (string.IsNullOrWhiteSpace(rawGlossary) || string.IsNullOrWhiteSpace(sourceText))
            return Array.Empty<GlossaryEntry>();

        var rules = Load(rawGlossary).Rules;
        if (rules.Count == 0) return Array.Empty<GlossaryEntry>();

        var hits = new List<GlossaryEntry>();
        var taken = new List<(int Start, int End)>();
        foreach (var rule in rules)
        {
            var free = Occurrences(rule, sourceText).Where(o => !Overlaps(taken, o.Start, o.End)).ToList();
            if (free.Count == 0) continue;
            taken.AddRange(free);
            hits.Add(rule.Entry);
            if (hits.Count >= maxHits) break;
        }
        return hits;
    }

    private static bool Overlaps(List<(int Start, int End)> taken, int start, int end)
    {
        foreach (var t in taken)
            if (start < t.End && t.Start < end) return true;
        return false;
    }

    // All places [start, end) where the rule matches in the text, boundary rules and suffixes applied.
    private static List<(int Start, int End)> Occurrences(Rule rule, string text)
    {
        var source = rule.Entry.Source;
        var first = CodePointAt(source, 0);
        var last = CodePointBefore(source, source.Length);
        var checkLeft = !rule.WildLeft && IsWordCodePoint(first);
        var checkRight = !rule.WildRight && IsWordCodePoint(last);
        var pluralOk = checkRight && IsLetterCodePoint(last);

        var found = new List<(int Start, int End)>();
        var pos = 0;
        while (pos <= text.Length)
        {
            var m = rule.Finder.Match(text, pos);
            if (!m.Success) break;
            var start = m.Index;
            var end = start + m.Length;
            // The next try starts one code point after this start, so overlapping places are seen too.
            pos = start + (CodePointAt(text, start) > 0xFFFF ? 2 : 1);

            if (checkLeft && IsWordCodePoint(CodePointBefore(text, start))) continue;
            if (checkRight)
            {
                var ok = false;
                if (pluralOk)
                {
                    foreach (var suffix in Suffixes)
                    {
                        if (end + suffix.Length <= text.Length
                            && string.Compare(text, end, suffix, 0, suffix.Length, StringComparison.OrdinalIgnoreCase) == 0
                            && !WordAt(text, end + suffix.Length))
                        {
                            end += suffix.Length;
                            ok = true;
                            break;
                        }
                    }
                }
                if (!ok && WordAt(text, end)) continue;
            }
            found.Add((start, end));
        }
        return found;
    }

    private static bool WordAt(string text, int i) => i < text.Length && IsWordCodePoint(CodePointAt(text, i));

    // The code point that starts at index i (a lone surrogate counts as itself).
    private static int CodePointAt(string s, int i)
    {
        var c = s[i];
        if (char.IsHighSurrogate(c) && i + 1 < s.Length && char.IsLowSurrogate(s[i + 1]))
            return char.ConvertToUtf32(c, s[i + 1]);
        return c;
    }

    // The code point that ends just before index i, or -1 at the start of the text.
    private static int CodePointBefore(string s, int i)
    {
        if (i <= 0) return -1;
        var lo = s[i - 1];
        if (char.IsLowSurrogate(lo) && i >= 2 && char.IsHighSurrogate(s[i - 2]))
            return char.ConvertToUtf32(s[i - 2], lo);
        return lo;
    }

    private static bool IsSpaceless(int cp)
    {
        int lo = 0, hi = SpacelessRanges.Length - 1;
        while (lo <= hi)
        {
            var mid = (lo + hi) >> 1;
            var (first, lastCp) = SpacelessRanges[mid];
            if (cp < first) hi = mid - 1;
            else if (cp > lastCp) lo = mid + 1;
            else return true;
        }
        return false;
    }

    /// <summary>A letter, digit, combining mark or "_", outside the scripts that are not split by spaces.</summary>
    private static bool IsWordCodePoint(int cp)
    {
        if (cp < 0 || IsSpaceless(cp)) return false;
        if (cp == '_') return true;
        switch (CharUnicodeInfo.GetUnicodeCategory(cp))
        {
            case UnicodeCategory.UppercaseLetter:
            case UnicodeCategory.LowercaseLetter:
            case UnicodeCategory.TitlecaseLetter:
            case UnicodeCategory.ModifierLetter:
            case UnicodeCategory.OtherLetter:
            case UnicodeCategory.NonSpacingMark:
            case UnicodeCategory.SpacingCombiningMark:
            case UnicodeCategory.EnclosingMark:
            case UnicodeCategory.DecimalDigitNumber:
            case UnicodeCategory.LetterNumber:
            case UnicodeCategory.OtherNumber:
                return true;
            default:
                return false;
        }
    }

    private static bool IsLetterCodePoint(int cp)
    {
        if (!IsWordCodePoint(cp)) return false;
        return CharUnicodeInfo.GetUnicodeCategory(cp) is UnicodeCategory.UppercaseLetter or UnicodeCategory.LowercaseLetter
            or UnicodeCategory.TitlecaseLetter or UnicodeCategory.ModifierLetter or UnicodeCategory.OtherLetter;
    }

    public static string Signature(IReadOnlyList<GlossaryEntry> hits)
        => hits.Count == 0 ? string.Empty : string.Join(';', hits.Select(h => $"{h.Source}->{h.Target}"));

    public static bool HasInlineBacktickCode(string? text)
        => !string.IsNullOrEmpty(text) && InlineBacktickCodeRegex().IsMatch(text);
}
