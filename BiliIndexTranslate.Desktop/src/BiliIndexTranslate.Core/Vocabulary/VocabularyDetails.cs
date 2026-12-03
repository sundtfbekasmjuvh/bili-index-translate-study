namespace BiliIndexTranslate.Core.Vocabulary;

/// <summary>
/// What the Vocabulary window's detail area shows for one entry: only the fields that have text, trimmed. Kept apart from
/// the window so the choice of fields can be tested.
/// </summary>
public sealed record VocabularyDetails
{
    /// <summary>The word or sentence (shown large). Whitespace runs are collapsed.</summary>
    public string Text { get; init; } = string.Empty;

    public string Reading { get; init; } = string.Empty;

    /// <summary>Part of speech and register joined with " · ", or whichever of the two exists.</summary>
    public string Grammar { get; init; } = string.Empty;

    /// <summary>The meaning of a word, or the translation of a sentence (a word without a meaning falls back to its translation).</summary>
    public string Meaning { get; init; } = string.Empty;

    public string Nuance { get; init; } = string.Empty;
    public string MemoryAid { get; init; } = string.Empty;

    /// <summary>The collocations with empty ones dropped, joined with "; ".</summary>
    public string Collocations { get; init; } = string.Empty;

    public string ExampleSource { get; init; } = string.Empty;
    public string ExampleTarget { get; init; } = string.Empty;
    public string SourceLanguage { get; init; } = string.Empty;
    public string TargetLanguage { get; init; } = string.Empty;

    /// <summary>The saved sentences of the entry (empty for a sentence or a word met nowhere), each cut into pieces to show.</summary>
    public IReadOnlyList<VocabularyContextLine> Contexts { get; init; } = [];

    /// <summary>Whether the entry was ever reviewed (right + wrong &gt; 0): with none, the review line is not shown.</summary>
    public bool HasReview { get; init; }

    public int ReviewRight { get; init; }
    public int ReviewWrong { get; init; }

    public static VocabularyDetails For(VocabularyEntry entry)
    {
        ArgumentNullException.ThrowIfNull(entry);
        var isWord = entry.Kind == VocabularyKind.Word;
        var meaning = isWord
            ? FirstNonEmpty(entry.Meaning, entry.Translation)
            : FirstNonEmpty(entry.Translation, entry.Meaning);
        var grammar = string.Join(" · ", new[] { Clean(entry.PartOfSpeech), Clean(entry.Register) }.Where(s => s.Length > 0));
        return new VocabularyDetails
        {
            Text = VocabularyEntry.NormalizeText(entry.Text),
            Reading = Clean(entry.Reading),
            Grammar = grammar,
            Meaning = meaning,
            Nuance = Clean(entry.Nuance),
            MemoryAid = Clean(entry.MemoryAid),
            Collocations = string.Join("; ", (entry.Collocations ?? []).Select(Clean).Where(s => s.Length > 0)),
            ExampleSource = Clean(entry.ExampleSource),
            ExampleTarget = Clean(entry.ExampleTarget),
            SourceLanguage = Clean(entry.SourceLanguage),
            TargetLanguage = Clean(entry.TargetLanguage),
            Contexts = (entry.Contexts ?? []).Where(c => !string.IsNullOrEmpty(c?.Text)).Select(VocabularyContextLine.For).ToArray(),
            HasReview = entry.Review is { } r && (long)r.Right + r.Wrong > 0,
            ReviewRight = entry.Review?.Right ?? 0,
            ReviewWrong = entry.Review?.Wrong ?? 0,
        };
    }

    private static string Clean(string? s) => (s ?? string.Empty).Trim();

    private static string FirstNonEmpty(string? a, string? b) => Clean(a).Length > 0 ? Clean(a) : Clean(b);
}
