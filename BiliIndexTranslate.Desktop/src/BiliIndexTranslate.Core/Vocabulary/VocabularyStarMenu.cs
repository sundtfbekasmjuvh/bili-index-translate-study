using System.Globalization;

namespace BiliIndexTranslate.Core.Vocabulary;

/// <summary>One row of the star menu: remove one saved sense of the word, or save the card as another sense.</summary>
public sealed record VocabularyStarMenuItem(VocabularyStarMenuAction Action, string? EntryId, string MeaningLabel, int ContextCount);

public enum VocabularyStarMenuAction
{
    /// <summary>Remove the one saved sense with <see cref="VocabularyStarMenuItem.EntryId"/> (nothing else).</summary>
    RemoveSense,

    /// <summary>Save the card as another sense of the word.</summary>
    SaveNewSense,
}

/// <summary>
/// What the study card's star menu lists when the word is already saved: one remove row per saved sense (the meaning cut to 40
/// characters, and how many sentences it has), then "save as a new meaning". The desktop cards have no sentence yet, so no row
/// is about sentences. Kept apart from the window so the rows can be tested.
/// </summary>
public static class VocabularyStarMenu
{
    public const int MeaningChars = 40;

    public static IReadOnlyList<VocabularyStarMenuItem> Build(IEnumerable<VocabularyEntry> senses)
    {
        var items = new List<VocabularyStarMenuItem>();
        foreach (var sense in senses)
            items.Add(new VocabularyStarMenuItem(VocabularyStarMenuAction.RemoveSense, sense.Id, MeaningLabel(sense), sense.Contexts?.Count ?? 0));
        items.Add(new VocabularyStarMenuItem(VocabularyStarMenuAction.SaveNewSense, null, string.Empty, 0));
        return items;
    }

    /// <summary>The meaning (the text when there is none) in one line, cut to <see cref="MeaningChars"/> characters with an ellipsis.</summary>
    public static string MeaningLabel(VocabularyEntry sense)
    {
        var source = VocabularyEntry.NormalizeText(string.IsNullOrWhiteSpace(sense.Meaning) ? sense.Text : sense.Meaning);
        var info = new StringInfo(source);
        return info.LengthInTextElements > MeaningChars ? info.SubstringByTextElements(0, MeaningChars) + "…" : source;
    }
}
