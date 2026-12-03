using BiliIndexTranslate.Core.Study;
using BiliIndexTranslate.Core.Vocabulary;
using Xunit;

namespace BiliIndexTranslate.Core.Tests;

/// <summary>What the Vocabulary window shows for the sentences and the review of an entry, and the rows of the star menu.</summary>
public class VocabularyDetailsContextTests
{
    private const string Sentence = "She unlocked the door with her key.";

    private static VocabularyEntry Word(string meaning, params VocabularyContext[] contexts)
        => VocabularyEntry.ForStudyCard(
            new StudyCardItem("key", "key", "", "noun", "", meaning, "", "", [], null),
            new StudyDeck(StudyCardMode.Word, "en", "", []), "zh-Hans", new DateTimeOffset(2026, 12, 1, 0, 0, 0, TimeSpan.Zero)) with
        {
            Id = "id-" + meaning,
            Contexts = contexts,
        };

    private static VocabularyContext Ctx(int start, int end, params string[] evidence)
        => new() { Text = Sentence, Start = start, End = end, Evidence = evidence };

    [Fact]
    public void Segments_mark_the_chosen_word_bold_and_the_clue_highlighted_and_add_up_to_the_text()
    {
        var line = VocabularyContextLine.For(Ctx(31, 34, "unlocked the door"));
        Assert.Equal(Sentence, string.Concat(line.Segments.Select(s => s.Text)));
        Assert.Equal(["key"], line.Segments.Where(s => s.Bold).Select(s => s.Text));
        Assert.Equal(["unlocked the door"], line.Segments.Where(s => s.Highlight).Select(s => s.Text));
        Assert.DoesNotContain(line.Segments, s => s.Bold && s.Highlight);
    }

    [Fact]
    public void A_clue_that_overlaps_the_word_gives_pieces_that_are_both()
    {
        var line = VocabularyContextLine.For(Ctx(4, 20, "unlocked the door"));
        Assert.Equal(Sentence, string.Concat(line.Segments.Select(s => s.Text)));
        Assert.Equal(Sentence[4..20], string.Concat(line.Segments.Where(s => s.Bold).Select(s => s.Text)));
        Assert.Equal("unlocked the door", string.Concat(line.Segments.Where(s => s.Highlight).Select(s => s.Text)));
        Assert.Contains(line.Segments, s => s.Bold && s.Highlight);
    }

    [Theory]
    [InlineData(-1, 3)]
    [InlineData(5, 5)]
    [InlineData(9, 3)]
    [InlineData(30, 99)]
    [InlineData(99, 120)]
    public void Indexes_outside_the_text_bold_nothing_and_the_text_is_still_shown(int start, int end)
    {
        var line = VocabularyContextLine.For(Ctx(start, end));
        Assert.Equal(Sentence, string.Concat(line.Segments.Select(s => s.Text)));
        Assert.DoesNotContain(line.Segments, s => s.Bold);
    }

    [Fact]
    public void A_clue_that_is_not_in_the_text_highlights_nothing()
    {
        var line = VocabularyContextLine.For(Ctx(31, 34, "no such phrase", ""));
        Assert.Equal(Sentence, string.Concat(line.Segments.Select(s => s.Text)));
        Assert.DoesNotContain(line.Segments, s => s.Highlight);
        Assert.Equal(["key"], line.Segments.Where(s => s.Bold).Select(s => s.Text));
    }

    [Fact]
    public void Details_list_the_sentences_and_the_review_only_when_there_are_some()
    {
        var plain = VocabularyDetails.For(Word("钥匙"));
        Assert.Empty(plain.Contexts);
        Assert.False(plain.HasReview);

        var rich = VocabularyDetails.For(Word("钥匙", Ctx(31, 34, "unlocked the door"), Ctx(0, 3)) with { Review = new VocabularyReview { Right = 3, Wrong = 1 } });
        Assert.Equal(2, rich.Contexts.Count);
        Assert.True(rich.HasReview);
        Assert.Equal((3, 1), (rich.ReviewRight, rich.ReviewWrong));

        var onlyWrong = VocabularyDetails.For(Word("钥匙") with { Review = new VocabularyReview { Right = 0, Wrong = 2 } });
        Assert.True(onlyWrong.HasReview);
        Assert.False(VocabularyDetails.For(Word("钥匙") with { Review = new VocabularyReview() }).HasReview);
    }

    [Fact]
    public void Star_menu_has_one_remove_row_per_sense_then_save_as_new_sense_and_nothing_about_sentences()
    {
        var items = VocabularyStarMenu.Build([Word("钥匙", Ctx(31, 34), Ctx(0, 3)), Word("关键的")]);
        Assert.Equal(3, items.Count);
        Assert.Equal([VocabularyStarMenuAction.RemoveSense, VocabularyStarMenuAction.RemoveSense, VocabularyStarMenuAction.SaveNewSense], items.Select(i => i.Action));
        Assert.Equal(["id-钥匙", "id-关键的", null], items.Select(i => i.EntryId));
        Assert.Equal([2, 0, 0], items.Select(i => i.ContextCount));
        Assert.Equal(["钥匙", "关键的"], items.Take(2).Select(i => i.MeaningLabel));
    }

    [Fact]
    public void Star_menu_cuts_a_long_meaning_to_40_characters_and_falls_back_to_the_text()
    {
        Assert.Equal(new string('关', 40) + "…", VocabularyStarMenu.MeaningLabel(Word(new string('关', 50))));
        Assert.Equal(new string('关', 40), VocabularyStarMenu.MeaningLabel(Word(new string('关', 40))));
        Assert.Equal("key", VocabularyStarMenu.MeaningLabel(new VocabularyEntry { Kind = VocabularyKind.Word, Text = "key" }));
        // a surrogate pair is one character, not two halves
        var emoji = string.Concat(Enumerable.Repeat("\U0001F511", 45));
        Assert.Equal(string.Concat(Enumerable.Repeat("\U0001F511", 40)) + "…", VocabularyStarMenu.MeaningLabel(Word(emoji)));
    }
}
