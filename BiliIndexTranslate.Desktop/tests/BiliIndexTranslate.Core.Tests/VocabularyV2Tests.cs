using System.Text.Json.Nodes;
using BiliIndexTranslate.Core.Diagnostics;
using BiliIndexTranslate.Core.Study;
using BiliIndexTranslate.Core.Vocabulary;
using Xunit;

namespace BiliIndexTranslate.Core.Tests;

/// <summary>
/// Vocabulary book schema version 2 (contexts, review), "the same word" (language aliases, headword compatibility, senses), the
/// copy kept when a version 1 file is first saved as version 2, and the 5000-entry limit. The shared cases in tests/shared are
/// the same files the extension's tests run.
/// </summary>
public class VocabularyV2Tests
{
    private static readonly DateTimeOffset At = new(2026, 12, 1, 0, 0, 0, TimeSpan.Zero);

    private static JsonNode SharedFile(string name)
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !File.Exists(Path.Combine(dir.FullName, "tests", "shared", name))) dir = dir.Parent;
        Assert.NotNull(dir);
        return JsonNode.Parse(File.ReadAllText(Path.Combine(dir!.FullName, "tests", "shared", name)))!;
    }

    private static VocabularyEntry Word(string term, string source = "en", string target = "zh-Hans", string meaning = "", DateTimeOffset? at = null)
        => VocabularyEntry.ForStudyCard(
            new StudyCardItem(term, term, "", "noun", "", meaning.Length > 0 ? meaning : "meaning of " + term, "", "", [], new StudyExample("", "")),
            new StudyDeck(StudyCardMode.Word, source, "", []), target, at ?? At);

    private static VocabularyContext Ctx(string text = "She unlocked the door with her key.", int start = 29, int end = 32, params string[] evidence)
        => new() { Text = text, Start = start, End = end, Evidence = evidence.Length > 0 ? evidence : ["unlocked the door"] };

    private const string V1 = """
        {
          "schemaVersion": 1,
          "entries": [
            { "id": "a1", "kind": "word", "text": "key", "meaning": "钥匙", "sourceLanguage": "en", "targetLanguage": "zh-Hans", "addedAt": "2026-01-01T00:00:00+00:00" },
            { "id": "s1", "kind": "sentence", "text": "Hello", "translation": "你好", "targetLanguage": "zh-Hans", "addedAt": "2026-01-02T00:00:00+00:00" }
          ]
        }
        """;

    private static string WriteFile(TempFolder dir, string json, string name = "vocabulary.json")
    {
        Directory.CreateDirectory(dir.Path);
        var path = dir.File(name);
        File.WriteAllText(path, json);
        return path;
    }

    // ---- shared cases ----------------------------------------------------------------------------

    [Fact]
    public void Language_keys_match_the_shared_cases()
    {
        var cases = SharedFile("vocab-languages.json")["cases"]!.AsArray();
        Assert.True(cases.Count >= 50);
        foreach (var c in cases) Assert.Equal((string)c!["key"]!, VocabularyLanguages.Key((string)c["input"]!));
        Assert.Equal("", VocabularyLanguages.Key(null));
    }

    private static VocabularyEntry FromCase(JsonNode c, DateTimeOffset at) => VocabularyEntry.ForStudyCard(
        new StudyCardItem((string)c["text"]!, "", "", "", "", (string?)c["meaning"] ?? "", "", "", [], null),
        new StudyDeck(StudyCardMode.Word, (string)c["sourceLanguage"]!, "", []), (string)c["targetLanguage"]!, at) with { Kind = (string)c["kind"]! == "word" ? VocabularyKind.Word : VocabularyKind.Sentence };

    [Fact]
    public void Headword_compatibility_matches_the_shared_cases()
    {
        foreach (var c in SharedFile("vocab-identity-cases.json")["compatible"]!.AsArray())
        {
            var a = FromCase(c!["a"]!, At);
            var b = FromCase(c["b"]!, At);
            var expected = (bool)c["compatible"]!;
            Assert.True(expected == (VocabularyLanguages.FindHeadword([a], b.Kind, b.Text, b.SourceLanguage, b.TargetLanguage).Count == 1), (string)c["name"]!);
            Assert.True(expected == (VocabularyLanguages.FindHeadword([b], a.Kind, a.Text, a.SourceLanguage, a.TargetLanguage).Count == 1), (string)c["name"]! + " (swapped)");
        }
    }

    [Fact]
    public void AddSense_matches_the_shared_cases()
    {
        foreach (var c in SharedFile("vocab-identity-cases.json")["addSense"]!.AsArray())
        {
            using var dir = new TempFolder();
            var store = new VocabularyStore(dir.File("vocabulary.json"), null);
            var existing = c!["existing"]!.AsArray();
            foreach (var e in existing) Assert.NotNull(store.Add(FromCase(e!, At)));
            var outcome = store.AddSense(FromCase(c["draft"]!, At.AddDays(1)));
            var expected = (string)c["result"]! == "added" ? VocabularyAddResult.Added : VocabularyAddResult.Exists;
            Assert.True(expected == outcome.Result, (string)c["name"]!);
            Assert.Equal(existing.Count + (expected == VocabularyAddResult.Added ? 1 : 0), store.Count);
        }
    }

    // ---- reading and writing versions ---------------------------------------------------------------

    [Fact]
    public void A_version_1_file_is_read_with_empty_contexts_and_review_and_saved_as_version_2_after_a_copy()
    {
        using var dir = new TempFolder();
        var path = WriteFile(dir, V1);
        var original = File.ReadAllBytes(path);
        var store = new VocabularyStore(path, null);

        Assert.False(store.IsReadOnly);
        Assert.Equal(2, store.Count);
        Assert.All(store.Entries, e => { Assert.Empty(e.Contexts); Assert.Equal(new VocabularyReview(), e.Review); });
        Assert.Equal(original, File.ReadAllBytes(path)); // reading changes nothing
        Assert.Empty(Directory.GetFiles(dir.Path, "vocabulary.json.v1-*"));

        Assert.NotNull(store.Add(Word("tree")));

        var copy = Assert.Single(Directory.GetFiles(dir.Path, "vocabulary.json.v1-*"));
        Assert.Matches(@"vocabulary\.json\.v1-\d{14}$", copy);
        Assert.Equal(original, File.ReadAllBytes(copy));
        var root = JsonNode.Parse(File.ReadAllText(path))!.AsObject();
        Assert.Equal(2, (int)root["schemaVersion"]!);
        var first = root["entries"]!.AsArray()[0]!.AsObject();
        Assert.NotNull(first["contexts"]);
        Assert.Equal(0, (int)first["review"]!["right"]!);
        Assert.Equal("", (string)first["review"]!["lastAt"]!);

        // the next save is a version 2 file: no second copy
        Assert.True(store.Remove(store.Entries[0].Id));
        Assert.Single(Directory.GetFiles(dir.Path, "vocabulary.json.v1-*"));
        Assert.Equal(2, new VocabularyStore(path, null).Count);
    }

    [Fact]
    public void The_copy_gets_a_number_when_its_name_is_taken_and_never_overwrites_a_copy()
    {
        using var dir = new TempFolder();
        var path = WriteFile(dir, V1);
        var original = File.ReadAllBytes(path);
        Assert.NotNull(new VocabularyStore(path, null).Add(Word("one")));
        File.WriteAllBytes(path, original); // back to version 1: its first save copies it again
        Assert.NotNull(new VocabularyStore(path, null).Add(Word("two")));

        var copies = Directory.GetFiles(dir.Path, "vocabulary.json.v1-*");
        Assert.Equal(2, copies.Length);
        Assert.All(copies, c => Assert.Equal(original, File.ReadAllBytes(c)));
    }

    [Fact]
    public void When_the_copy_fails_nothing_is_saved_and_the_failure_is_returned()
    {
        using var dir = new TempFolder();
        var path = WriteFile(dir, V1);
        var original = File.ReadAllBytes(path);
        var log = new DiagnosticsLog();
        var store = new VocabularyStore(path, log) { CopyFile = (_, _) => throw new IOException("disk full") };
        var changed = 0;
        store.Changed += () => changed++;
        var first = store.Entries[0];

        Assert.Null(store.Add(Word("tree")));
        Assert.Equal(VocabularyToggleResult.SaveFailed, store.Toggle(Word("tree")));
        Assert.Equal(VocabularyAddResult.SaveFailed, store.AddWord(Word("tree")).Result);
        Assert.Equal(VocabularyAddResult.SaveFailed, store.AddSense(Word("key", meaning: "another")).Result);
        Assert.Equal(VocabularyContextResult.SaveFailed, store.AddContext("a1", Ctx()));
        Assert.Equal(VocabularyReviewResult.SaveFailed, store.RecordReview("a1", true));
        Assert.False(store.Remove("a1"));
        Assert.False(store.Clear());

        Assert.Equal(0, changed);
        Assert.Equal(original, File.ReadAllBytes(path));
        Assert.Equal(2, store.Count);
        Assert.Equal(first, store.Entries[0]);
        Assert.Equal([path], Directory.GetFiles(dir.Path)); // no copy, no temp file
        Assert.Contains(log.Snapshot(), e => e.Level == DiagnosticLevel.Warning && e.Message.Contains("copy", StringComparison.Ordinal));

        // when the copy works again the same change goes through
        store.CopyFile = (from, to) => File.Copy(from, to, overwrite: false);
        Assert.NotNull(store.Add(Word("tree")));
        Assert.Single(Directory.GetFiles(dir.Path, "vocabulary.json.v1-*"));
    }

    [Fact]
    public void An_empty_version_1_book_is_saved_as_version_2_without_a_copy()
    {
        using var dir = new TempFolder();
        var path = WriteFile(dir, """{ "schemaVersion": 1, "entries": [] }""");
        Assert.NotNull(new VocabularyStore(path, null).Add(Word("tree")));
        Assert.Empty(Directory.GetFiles(dir.Path, "vocabulary.json.v1-*"));
        Assert.Equal(2, (int)JsonNode.Parse(File.ReadAllText(path))!["schemaVersion"]!);
    }

    [Fact]
    public void A_file_without_a_version_is_version_1()
    {
        using var dir = new TempFolder();
        var path = WriteFile(dir, """{ "entries": [ { "id": "a1", "kind": "sentence", "text": "Hi", "addedAt": "2026-01-01T00:00:00+00:00" } ] }""");
        var store = new VocabularyStore(path, null);
        Assert.NotNull(store.Add(Word("tree")));
        Assert.Single(Directory.GetFiles(dir.Path, "vocabulary.json.v1-*"));
    }

    [Fact]
    public void Version_3_is_read_only_and_the_new_methods_refuse_to_change_it()
    {
        using var dir = new TempFolder();
        var path = WriteFile(dir, """
            { "schemaVersion": 3, "futureField": 1, "entries": [
              { "id": "aaa", "kind": "word", "text": "tree", "meaning": "a plant", "targetLanguage": "zh-Hans", "addedAt": "2026-11-01T00:00:00+00:00",
                "contexts": [ { "text": "A tree.", "start": 2, "end": 6, "evidence": [], "addedAt": "2026-11-01T00:00:00+00:00" } ] },
              { "id": "bad", "kind": "word", "text": "skipped", "contexts": "a shape from the future", "addedAt": "2026-11-01T00:00:00+00:00" }
            ] }
            """);
        var before = File.ReadAllBytes(path);
        var store = new VocabularyStore(path, null);

        Assert.True(store.IsReadOnly);
        Assert.Equal(VocabularyReadOnlyReason.NewerVersion, store.ReadOnlyReason);
        Assert.Equal(["aaa"], store.Entries.Select(e => e.Id).ToArray());
        Assert.Equal(VocabularyAddResult.ReadOnly, store.AddWord(Word("new")).Result);
        Assert.Equal(VocabularyAddResult.ReadOnly, store.AddSense(Word("tree", meaning: "x")).Result);
        Assert.Equal(VocabularyContextResult.ReadOnly, store.AddContext("aaa", Ctx()));
        Assert.Equal(VocabularyReviewResult.ReadOnly, store.RecordReview("aaa", true));
        Assert.Equal(VocabularyToggleResult.ReadOnly, store.Toggle(Word("new")));
        Assert.Equal(before, File.ReadAllBytes(path));
        Assert.Equal([path], Directory.GetFiles(dir.Path));
    }

    [Theory]
    [InlineData("\"contexts\": \"x\"")]
    [InlineData("\"contexts\": [ null ]")]
    [InlineData("\"contexts\": [ { \"text\": null, \"start\": 0, \"end\": 1, \"addedAt\": \"2026-01-01T00:00:00Z\" } ]")]
    [InlineData("\"contexts\": [ { \"text\": \"a\", \"start\": \"0\", \"end\": 1, \"addedAt\": \"2026-01-01T00:00:00Z\" } ]")]
    [InlineData("\"contexts\": [ { \"text\": \"a\", \"start\": 0.5, \"end\": 1, \"addedAt\": \"2026-01-01T00:00:00Z\" } ]")]
    [InlineData("\"contexts\": [ { \"text\": \"a\", \"start\": 0, \"end\": 1, \"evidence\": \"a\", \"addedAt\": \"2026-01-01T00:00:00Z\" } ]")]
    [InlineData("\"contexts\": [ { \"text\": \"a\", \"start\": 0, \"end\": 1, \"evidence\": [3], \"addedAt\": \"2026-01-01T00:00:00Z\" } ]")]
    [InlineData("\"contexts\": [ { \"text\": \"a\", \"start\": 0, \"end\": 1, \"evidence\": [] } ]")]
    [InlineData("\"contexts\": [ { \"text\": \"a\", \"start\": 0, \"end\": 1, \"evidence\": [], \"addedAt\": \"never\" } ]")]
    [InlineData("\"review\": \"x\"")]
    [InlineData("\"review\": { \"right\": -1, \"wrong\": 0, \"lastAt\": \"\" }")]
    [InlineData("\"review\": { \"right\": 1.5, \"wrong\": 0, \"lastAt\": \"\" }")]
    [InlineData("\"review\": { \"right\": 0 }")]
    [InlineData("\"review\": { \"right\": 0, \"wrong\": 0, \"lastAt\": \"never\" }")]
    [InlineData("\"review\": { \"right\": 0, \"wrong\": 0, \"lastAt\": 5 }")]
    public void A_version_2_entry_with_the_wrong_structure_makes_the_file_unreadable_and_it_is_set_aside(string field)
    {
        using var dir = new TempFolder();
        var json = "{ \"schemaVersion\": 2, \"entries\": [ { \"id\": \"a\", \"kind\": \"word\", \"text\": \"key\", \"addedAt\": \"2026-01-01T00:00:00+00:00\", " + field + " } ] }";
        var path = WriteFile(dir, json);
        var store = new VocabularyStore(path, null);
        Assert.Empty(store.Entries);
        Assert.False(File.Exists(path));
        Assert.Equal(json, File.ReadAllText(Assert.Single(Directory.GetFiles(dir.Path, "vocabulary.json.bad-*"))));
    }

    [Fact]
    public void Contexts_and_review_round_trip_and_an_index_outside_its_text_is_kept()
    {
        using var dir = new TempFolder();
        var path = WriteFile(dir, """
            { "schemaVersion": 2, "entries": [
              { "id": "a", "kind": "word", "text": "key", "addedAt": "2026-01-01T00:00:00+00:00",
                "contexts": [
                  { "text": "Press the Enter key.", "start": 15, "end": 18, "evidence": ["Press"], "addedAt": "2026-02-01T00:00:00Z" },
                  { "text": "short", "start": 40, "end": 99, "addedAt": "2026-02-02T00:00:00+00:00" } ],
                "review": { "right": 3, "wrong": 1, "lastAt": "2026-03-01T00:00:00Z" } },
              { "id": "b", "kind": "word", "text": "lock", "addedAt": "2026-01-02T00:00:00+00:00" }
            ] }
            """);
        var store = new VocabularyStore(path, null);
        var a = store.Entries.Single(e => e.Id == "a");
        Assert.Equal(2, a.Contexts.Count);
        Assert.Equal((15, 18), (a.Contexts[0].Start, a.Contexts[0].End));
        Assert.Equal(["Press"], a.Contexts[0].Evidence);
        Assert.Equal((40, 99), (a.Contexts[1].Start, a.Contexts[1].End));
        Assert.Empty(a.Contexts[1].Evidence);
        Assert.Equal(new VocabularyReview { Right = 3, Wrong = 1, LastAt = "2026-03-01T00:00:00.000Z" }, a.Review);
        Assert.Empty(store.Entries.Single(e => e.Id == "b").Contexts);

        Assert.Equal(VocabularyReviewResult.Recorded, store.RecordReview("b", false, At)); // any save writes everything back
        var again = new VocabularyStore(path, null);
        var a2 = again.Entries.Single(e => e.Id == "a");
        Assert.Equal(a.Contexts.Select(c => (c.Text, c.Start, c.End, c.AddedAt)).ToArray(), a2.Contexts.Select(c => (c.Text, c.Start, c.End, c.AddedAt)).ToArray());
        Assert.Equal(a.Review, a2.Review);
        Assert.Empty(Directory.GetFiles(dir.Path, "vocabulary.json.v1-*"));
    }

    [Fact]
    public void In_version_2_a_word_is_only_a_duplicate_by_id_and_a_sentence_is_still_one_by_item()
    {
        using var dir = new TempFolder();
        var path = WriteFile(dir, """
            { "schemaVersion": 2, "entries": [
              { "id": "a", "kind": "word", "text": "key", "meaning": "钥匙", "targetLanguage": "zh-Hans", "addedAt": "2026-01-01T00:00:00Z" },
              { "id": "b", "kind": "word", "text": "key", "meaning": "关键", "targetLanguage": "zh-Hans", "addedAt": "2026-01-02T00:00:00Z" },
              { "id": "a", "kind": "word", "text": "other", "targetLanguage": "zh-Hans", "addedAt": "2026-01-03T00:00:00Z" },
              { "id": "s1", "kind": "sentence", "text": "Hello", "targetLanguage": "zh-Hans", "addedAt": "2026-01-01T00:00:00Z" },
              { "id": "s2", "kind": "sentence", "text": " hello ", "targetLanguage": "zh-Hans", "addedAt": "2026-01-02T00:00:00Z" }
            ] }
            """);
        var store = new VocabularyStore(path, null);
        Assert.Equal(["a", "b", "s2"], store.Entries.Select(e => e.Id).ToArray()); // newest first (equal times keep the file order); the same id and the same sentence once

        // version 1 keeps its rules
        var v1 = WriteFile(dir, """
            { "schemaVersion": 1, "entries": [
              { "id": "a", "kind": "word", "text": "key", "targetLanguage": "zh-Hans", "addedAt": "2026-01-01T00:00:00Z" },
              { "id": "b", "kind": "word", "text": "Key", "targetLanguage": "zh-Hans", "addedAt": "2026-01-02T00:00:00Z" }
            ] }
            """, "v1.json");
        Assert.Equal(["b"], new VocabularyStore(v1, null).Entries.Select(e => e.Id).ToArray());
    }

    // ---- the same word -------------------------------------------------------------------------------

    [Fact]
    public void English_Gift_and_German_Gift_coexist_and_an_old_card_of_unknown_source_matches_a_new_one()
    {
        using var dir = new TempFolder();
        var store = new VocabularyStore(dir.File("vocabulary.json"), null);
        var en = store.AddWord(Word("Gift", "en"));
        var de = store.AddWord(Word("Gift", "de"));
        Assert.Equal(VocabularyAddResult.Added, en.Result);
        Assert.Equal(VocabularyAddResult.Added, de.Result);
        Assert.Equal(2, store.Count);
        var again = store.AddWord(Word("gift", "de-AT"));
        Assert.Equal(VocabularyAddResult.Exists, again.Result);
        Assert.Equal([de.Entry!.Id], again.Existing!.Select(e => e.Id).ToArray());

        var old = store.Add(Word("Tree", source: "", target: "中文"))!;
        var fresh = store.AddWord(Word("tree", "en", "zh-Hans"));
        Assert.Equal(VocabularyAddResult.Exists, fresh.Result);
        Assert.Equal([old.Id], fresh.Existing!.Select(e => e.Id).ToArray());
    }

    [Fact]
    public void Two_senses_of_one_word_are_separate_entries_that_are_removed_one_by_one()
    {
        using var dir = new TempFolder();
        var path = dir.File("vocabulary.json");
        var store = new VocabularyStore(path, null);
        var one = store.AddWord(Word("key", meaning: "钥匙")).Entry!;
        var two = store.AddSense(Word("key", meaning: "关键的", at: At.AddMinutes(1)), Ctx()).Entry!;
        Assert.NotEqual(one.Id, two.Id);
        Assert.Equal([two.Id, one.Id], store.Entries.Select(e => e.Id).ToArray());
        Assert.Single(two.Contexts);
        Assert.Equal(VocabularyAddResult.Exists, store.AddSense(Word("key", meaning: "  钥匙 ")).Result);
        Assert.Equal([one.Id], store.AddSense(Word("key", meaning: "钥匙")).Existing!.Select(e => e.Id).ToArray());

        var reloaded = new VocabularyStore(path, null);
        Assert.Equal([two.Id, one.Id], reloaded.Entries.Select(e => e.Id).ToArray()); // both survive the round trip
        Assert.Equal(2, reloaded.FindHeadword(VocabularyKind.Word, "KEY", "en", "zh-Hans").Count);

        Assert.True(reloaded.Remove(two.Id));
        Assert.Equal([one.Id], reloaded.Entries.Select(e => e.Id).ToArray());
        Assert.Single(reloaded.FindHeadword(VocabularyKind.Word, "key", "en", "zh-Hans"));
    }

    [Fact]
    public void FindHeadword_lists_newest_first()
    {
        using var dir = new TempFolder();
        var store = new VocabularyStore(dir.File("vocabulary.json"), null);
        var older = store.AddWord(Word("key", meaning: "a", at: At)).Entry!;
        var newer = store.AddSense(Word("key", meaning: "b", at: At.AddDays(1))).Entry!;
        store.AddWord(Word("lock"));
        Assert.Equal([newer.Id, older.Id], store.FindHeadword(VocabularyKind.Word, "key", "en", "zh-Hans").Select(e => e.Id).ToArray());
    }

    [Fact]
    public void The_transitional_word_toggle_removes_every_compatible_entry_or_adds()
    {
        using var dir = new TempFolder();
        var store = new VocabularyStore(dir.File("vocabulary.json"), null);
        store.AddWord(Word("key", meaning: "钥匙"));
        store.AddSense(Word("key", meaning: "关键的"));
        store.AddWord(Word("Gift", "de"));
        Assert.Equal(VocabularyToggleResult.Removed, store.Toggle(Word("KEY", source: "")));
        Assert.Equal(["Gift"], store.Entries.Select(e => e.Text).ToArray());
        Assert.Equal(VocabularyToggleResult.Added, store.Toggle(Word("Gift", "en"))); // not the German word
        Assert.Equal(2, store.Count);
    }

    [Fact]
    public void AddWord_with_a_blank_text_or_a_bad_context_is_invalid_and_changes_nothing()
    {
        using var dir = new TempFolder();
        var path = dir.File("vocabulary.json");
        var store = new VocabularyStore(path, null);
        Assert.Equal(VocabularyAddResult.Invalid, store.AddWord(Word("  ") with { Text = "  " }).Result);
        Assert.Equal(VocabularyAddResult.Invalid, store.AddWord(Word("key"), Ctx("abc", 2, 1)).Result);
        Assert.Equal(VocabularyAddResult.Invalid, store.AddSense(Word("key"), Ctx(new string('x', 601), 0, 1)).Result);
        Assert.Equal(0, store.Count);
        Assert.False(File.Exists(path));
    }

    // ---- contexts and review ---------------------------------------------------------------------------

    [Fact]
    public void AddContext_reports_added_exists_full_missing_and_invalid()
    {
        using var dir = new TempFolder();
        var path = dir.File("vocabulary.json");
        var store = new VocabularyStore(path, null);
        var id = store.AddWord(Word("key")).Entry!.Id;

        Assert.Equal(VocabularyContextResult.Added, store.AddContext(id, Ctx(), At));
        var saved = new VocabularyStore(path, null).Entries[0].Contexts.Single();
        Assert.Equal((29, 32, At), (saved.Start, saved.End, saved.AddedAt));
        Assert.Equal(["unlocked the door"], saved.Evidence);
        Assert.Equal(VocabularyContextResult.Exists, store.AddContext(id, Ctx("  she unlocked   the door with her KEY.", 29, 32)));
        Assert.Equal(VocabularyContextResult.Missing, store.AddContext("nope", Ctx()));
        Assert.Equal(VocabularyContextResult.Invalid, store.AddContext(id, Ctx("x", 2, 1)));
        Assert.Equal(VocabularyContextResult.Invalid, store.AddContext(id, Ctx("abc", 0, 1, "a", "b", "c", "d")));
        Assert.Equal(VocabularyContextResult.Invalid, store.AddContext(id, Ctx("abc", 0, 1, new string('b', 81))));
        for (var i = 1; i < VocabularyContext.MaxPerEntry; i++) Assert.Equal(VocabularyContextResult.Added, store.AddContext(id, Ctx("Another key " + i, 8, 11)));
        Assert.Equal(VocabularyContextResult.Full, store.AddContext(id, Ctx("The sixth key.", 10, 13)));
        Assert.Equal(VocabularyContextResult.Exists, store.AddContext(id, Ctx(), At)); // the same sentence is exists, not full
        Assert.Equal(5, store.Entries[0].Contexts.Count);

        var sentence = store.Add(VocabularyEntry.ForSentence("Hello", "你好", null, "zh-Hans"))!;
        Assert.Equal(VocabularyContextResult.Missing, store.AddContext(sentence.Id, Ctx())); // sentences have no sentences
    }

    [Fact]
    public void RecordReview_counts_answers_and_remembers_the_time_in_utc()
    {
        using var dir = new TempFolder();
        var path = dir.File("vocabulary.json");
        var store = new VocabularyStore(path, null);
        var a = store.AddWord(Word("key")).Entry!;
        var b = store.AddWord(Word("lock")).Entry!;
        var c = store.AddWord(Word("door")).Entry!;
        Assert.Equal(VocabularyReviewResult.Recorded, store.RecordReview(a.Id, true, new DateTimeOffset(2026, 12, 2, 18, 0, 0, TimeSpan.FromHours(8))));
        Assert.Equal(VocabularyReviewResult.Recorded, store.RecordReview(b.Id, true, At));
        Assert.Equal(VocabularyReviewResult.Recorded, store.RecordReview(b.Id, false, At.AddDays(1)));
        Assert.Equal(VocabularyReviewResult.Missing, store.RecordReview("nope", true));
        var reloaded = new VocabularyStore(path, null);
        Assert.Equal(new VocabularyReview { Right = 1, Wrong = 0, LastAt = "2026-12-02T10:00:00.000Z" }, reloaded.Entries.Single(e => e.Id == a.Id).Review);
        Assert.Equal(new VocabularyReview { Right = 1, Wrong = 1, LastAt = "2026-12-02T00:00:00.000Z" }, reloaded.Entries.Single(e => e.Id == b.Id).Review);
        Assert.Equal(new VocabularyReview(), reloaded.Entries.Single(e => e.Id == c.Id).Review);
    }

    // ---- the limit and the export -----------------------------------------------------------------------

    private static string BookOf(int count)
    {
        var entries = new JsonArray();
        for (var i = 0; i < count; i++)
            entries.Add(new JsonObject { ["id"] = "id" + i, ["kind"] = "word", ["text"] = "w" + i, ["targetLanguage"] = "zh-Hans", ["addedAt"] = "2026-01-01T00:00:00Z" });
        return new JsonObject { ["schemaVersion"] = 2, ["entries"] = entries }.ToJsonString();
    }

    [Fact]
    public void The_book_holds_at_most_5000_entries()
    {
        using var dir = new TempFolder();
        var path = WriteFile(dir, BookOf(VocabularyStore.MaxEntries));
        var before = File.ReadAllBytes(path);
        var store = new VocabularyStore(path, null);
        Assert.Equal(5000, store.Count);

        Assert.Equal(VocabularyAddResult.Full, store.AddWord(Word("brand new")).Result);
        Assert.Equal(VocabularyAddResult.Full, store.AddSense(Word("w1", meaning: "another")).Result);
        Assert.Equal(VocabularyAddResult.Exists, store.AddWord(Word("w1")).Result);
        Assert.Null(store.Add(Word("brand new")));
        Assert.Equal(VocabularyToggleResult.Full, store.Toggle(Word("brand new")));
        Assert.Equal(before, File.ReadAllBytes(path));

        Assert.Equal(VocabularyContextResult.Added, store.AddContext("id1", Ctx()));
        Assert.Equal(VocabularyReviewResult.Recorded, store.RecordReview("id1", true));
        Assert.True(store.Remove("id2"));
        Assert.Equal(VocabularyAddResult.Added, store.AddWord(Word("brand new")).Result);
        Assert.Equal(5000, store.Count);
    }

    [Fact]
    public void The_Anki_GUID_of_an_old_entry_does_not_change_when_the_book_becomes_version_2()
    {
        using var dir = new TempFolder();
        var path = WriteFile(dir, V1);
        var store = new VocabularyStore(path, null);
        var before = AnkiExport.ToText(store.Entries);
        Assert.Contains("\"bit-a1\"", before, StringComparison.Ordinal);

        store.AddSense(Word("key", meaning: "关键的"), Ctx());
        var reloaded = new VocabularyStore(path, null);
        var after = AnkiExport.ToText(reloaded.Entries.Where(e => e.Id is "a1" or "s1"));
        Assert.Equal(before, after);
        var sense = reloaded.Entries.First(e => e.Meaning == "关键的");
        Assert.Contains("\"bit-" + sense.Id + "\"", AnkiExport.ToText(reloaded.Entries), StringComparison.Ordinal);
    }
}
