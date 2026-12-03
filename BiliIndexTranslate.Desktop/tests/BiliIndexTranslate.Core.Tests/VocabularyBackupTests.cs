using System.Text.Json.Nodes;
using BiliIndexTranslate.Core.Diagnostics;
using BiliIndexTranslate.Core.Vocabulary;
using Xunit;

namespace BiliIndexTranslate.Core.Tests;

/// <summary>
/// The vocabulary backup file (VocabularyBackup: Make, Read, PlanImport) and VocabularyStore.Import. The same cases as the extension's
/// tests/extension/vocab-backup.test.js; the sample tests/shared/vocab-backup-sample.json is the file both run.
/// </summary>
public class VocabularyBackupTests
{
    private static readonly DateTimeOffset At = new(2026, 12, 1, 0, 0, 0, TimeSpan.Zero);

    private static string SampleText()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !File.Exists(Path.Combine(dir.FullName, "tests", "shared", "vocab-backup-sample.json"))) dir = dir.Parent;
        Assert.NotNull(dir);
        return File.ReadAllText(Path.Combine(dir!.FullName, "tests", "shared", "vocab-backup-sample.json"));
    }

    private static VocabularyEntry Word(string id, string text, string meaning = "", string source = "en", string target = "中文", DateTimeOffset? at = null, VocabularyContext[]? contexts = null)
        => new()
        {
            Id = id,
            Kind = VocabularyKind.Word,
            Text = text,
            Meaning = meaning.Length > 0 ? meaning : "m-" + text,
            SourceLanguage = source,
            TargetLanguage = target,
            AddedAt = at ?? At,
            Contexts = contexts ?? [],
        };

    private static VocabularyEntry Sentence(string id, string text, string target = "中文", DateTimeOffset? at = null)
        => new() { Id = id, Kind = VocabularyKind.Sentence, Text = text, Translation = "译:" + text, SourceLanguage = "en", TargetLanguage = target, AddedAt = at ?? At };

    private static VocabularyContext Ctx(string text, string word = "key", DateTimeOffset? at = null)
    {
        var start = text.IndexOf(word, StringComparison.Ordinal);
        return new VocabularyContext { Text = text, Start = start, End = start + word.Length, Evidence = [], AddedAt = at ?? At };
    }

    // Entries hold lists, so records are not equal by value: compare what they write to a backup file.
    private static string Canon(IEnumerable<VocabularyEntry> entries) => VocabularyBackup.Make(entries, "canon", At);

    private static VocabularyBackupContent ReadOk(string json)
    {
        var read = VocabularyBackup.Read(json);
        Assert.True(read.Ok, read.Failure?.ToString());
        return read.Content!;
    }

    private static JsonObject BackupNode(params VocabularyEntry[] entries)
        => JsonNode.Parse(VocabularyBackup.Make(entries, "desktop 1.0", At))!.AsObject();

    // ---- Make ------------------------------------------------------------------------------------

    [Fact]
    public void Make_writes_the_format_header_and_the_entries_as_stored_and_nothing_else()
    {
        var entries = new[]
        {
            Word("w1", "key", at: At, contexts: [Ctx("Press the key.")]) with { Review = new VocabularyReview { Right = 1, Wrong = 2, LastAt = "2026-12-01T00:00:00.000Z" } },
            Sentence("s1", "Hello"),
        };
        var root = JsonNode.Parse(VocabularyBackup.Make(entries, "desktop 1.2.3", new DateTimeOffset(2026, 12, 3, 0, 0, 0, TimeSpan.Zero)))!.AsObject();
        Assert.Equal(["format", "formatVersion", "schemaVersion", "exportedAt", "exportedBy", "entries"], root.Select(kv => kv.Key).ToArray());
        Assert.Equal("bili-index-translate/vocabulary-backup", (string)root["format"]!);
        Assert.Equal(1, (int)root["formatVersion"]!);
        Assert.Equal(2, (int)root["schemaVersion"]!);
        Assert.Equal("2026-12-03T00:00:00.000Z", (string)root["exportedAt"]!);
        Assert.Equal("desktop 1.2.3", (string)root["exportedBy"]!);
        var first = root["entries"]!.AsArray()[0]!.AsObject();
        Assert.Equal("word", (string)first["kind"]!);
        Assert.Equal(1, (int)first["review"]!["right"]!);
        Assert.Equal("Press the key.", (string)first["contexts"]!.AsArray()[0]!["text"]!);
        var text = root.ToJsonString();
        foreach (var forbidden in new[] { "apiKey", "glossary", "settings", "token" }) Assert.DoesNotContain(forbidden, text, StringComparison.Ordinal);
    }

    // ---- Read ------------------------------------------------------------------------------------

    [Fact]
    public void Read_refuses_text_that_is_not_json_or_not_this_format_or_has_no_versions_or_entries()
    {
        Assert.Equal(VocabularyBackupFailure.NotJson, VocabularyBackup.Read("not json").Failure);
        Assert.Equal(VocabularyBackupFailure.NotJson, VocabularyBackup.Read("").Failure);
        foreach (var raw in new[] { "null", "5", "[]", """{"format":"other","formatVersion":1,"schemaVersion":2,"entries":[]}""", """{"formatVersion":1,"schemaVersion":2,"entries":[]}""", """{"schemaVersion":2,"entries":[]}""" })
            Assert.Equal(VocabularyBackupFailure.NotBackup, VocabularyBackup.Read(raw).Failure);
        var good = BackupNode(Word("w1", "key"));
        foreach (var (name, value) in new (string, JsonNode?)[] { ("formatVersion", "1"), ("formatVersion", 0), ("schemaVersion", 1.5), ("schemaVersion", null), ("entries", new JsonObject()) })
        {
            var copy = JsonNode.Parse(good.ToJsonString())!.AsObject();
            copy[name] = value;
            Assert.Equal(VocabularyBackupFailure.NotBackup, VocabularyBackup.Read(copy).Failure);
        }
        var noEntries = JsonNode.Parse(good.ToJsonString())!.AsObject();
        noEntries.Remove("entries");
        Assert.Equal(VocabularyBackupFailure.NotBackup, VocabularyBackup.Read(noEntries).Failure);
    }

    [Fact]
    public void Read_refuses_a_newer_format_or_schema_version_and_reads_a_version_1_file()
    {
        var good = BackupNode(Word("w1", "key"));
        foreach (var (name, value) in new[] { ("formatVersion", 2), ("schemaVersion", 3) })
        {
            var copy = JsonNode.Parse(good.ToJsonString())!.AsObject();
            copy[name] = value;
            Assert.Equal(VocabularyBackupFailure.TooNew, VocabularyBackup.Read(copy).Failure);
        }
        var future = JsonNode.Parse(good.ToJsonString())!.AsObject();
        future["formatVersion"] = 9;
        future["schemaVersion"] = 9;
        future["entries"] = "a structure from the future";
        Assert.Equal(VocabularyBackupFailure.TooNew, VocabularyBackup.Read(future).Failure);

        var v1 = ReadOk("""
            { "format": "bili-index-translate/vocabulary-backup", "formatVersion": 1, "schemaVersion": 1, "exportedAt": "2026-12-01T00:00:00.000Z", "exportedBy": "extension 1.0",
              "entries": [
                { "id": "old-1", "kind": "word", "text": "key", "meaning": "钥匙", "sourceLanguage": "en", "targetLanguage": "中文", "addedAt": "2026-12-01T00:00:00.000Z", "contexts": "version 1 does not read this", "review": 7 },
                { "id": "old-2", "kind": "sentence", "text": "Hi", "translation": "嗨", "targetLanguage": "中文", "addedAt": "2026-12-01T00:00:00.000Z" }
              ] }
            """);
        Assert.Equal(1, v1.SchemaVersion);
        Assert.Equal(0, v1.Invalid);
        Assert.Equal(2, v1.Entries.Count);
        Assert.Empty(v1.Entries[0].Contexts);
        Assert.Equal(new VocabularyReview(), v1.Entries[0].Review);
        Assert.Equal("钥匙", v1.Entries[0].Meaning);
        Assert.Equal("extension 1.0", v1.ExportedBy);
    }

    [Fact]
    public void Read_skips_unreadable_entries_and_counts_them_and_accepts_a_byte_order_mark()
    {
        var file = BackupNode(Word("w1", "key"));
        var entries = file["entries"]!.AsArray();
        JsonNode Fresh(string id, string text) => JsonNode.Parse(BackupNode(Word(id, text))["entries"]!.AsArray()[0]!.ToJsonString())!;
        var bad = new List<JsonNode?>
        {
            null, 5, "x", new JsonArray(),
            JsonNode.Parse("""{ "id": "", "kind": "word", "text": "a", "addedAt": "2026-12-01T00:00:00.000Z" }"""),
            JsonNode.Parse("""{ "id": "x", "kind": "phrase", "text": "a", "addedAt": "2026-12-01T00:00:00.000Z" }"""),
            JsonNode.Parse("""{ "id": "y", "kind": "word", "text": 1, "addedAt": "2026-12-01T00:00:00.000Z" }"""),
            JsonNode.Parse("""{ "id": "z", "kind": "word", "text": "a", "addedAt": "nope" }"""),
            JsonNode.Parse("""{ "id": "t", "kind": "word", "text": "   ", "addedAt": "2026-12-01T00:00:00.000Z" }"""),
        };
        var badContext = Fresh("q", "q"); badContext["contexts"] = JsonNode.Parse("""[{ "text": "x" }]"""); bad.Add(badContext);
        var badReview = Fresh("r", "r"); badReview["review"] = JsonNode.Parse("""{ "right": -1, "wrong": 0, "lastAt": "" }"""); bad.Add(badReview);
        var badField = Fresh("p", "p"); badField["meaning"] = 5; bad.Add(badField);
        foreach (var b in bad) entries.Add(b);
        var sentence = JsonNode.Parse(BackupNode(Sentence("s1", "Hello"))["entries"]!.AsArray()[0]!.ToJsonString())!;
        sentence["addedAt"] = "2026-12-01T09:00:00+09:00";
        entries.Add(sentence);

        var content = ReadOk("﻿" + file.ToJsonString());
        Assert.Equal(["w1", "s1"], content.Entries.Select(e => e.Id).ToArray());
        Assert.Equal(bad.Count, content.Invalid);
        Assert.Equal(At, content.Entries[1].AddedAt);
    }

    [Fact]
    public void ReadFile_refuses_a_file_over_20_MB_without_reading_it()
    {
        using var dir = new TempFolder();
        Directory.CreateDirectory(dir.Path);
        var path = dir.File("big.json");
        using (var fs = new FileStream(path, FileMode.Create)) fs.SetLength(VocabularyBackup.MaxFileBytes + 1);
        Assert.Equal(VocabularyBackupFailure.TooBig, VocabularyBackup.ReadFile(path).Failure);
        File.WriteAllText(path, VocabularyBackup.Make([Word("w1", "key")], "desktop", At));
        Assert.True(VocabularyBackup.ReadFile(path).Ok);
    }

    // ---- PlanImport ------------------------------------------------------------------------------

    private static void AssertCounts(VocabularyImportPlan plan, int same, int kept, int duplicate, int added, int over, int invalid)
        => Assert.Equal(new VocabularyImportCounts(same, kept, duplicate, added, over, invalid), plan.Counts);

    [Fact]
    public void PlanImport_sorts_every_entry_and_never_changes_what_is_saved()
    {
        var existing = new[]
        {
            Word("w-same", "same", at: At),
            Word("w-kept", "kept", "本地的释义", at: At.AddDays(-1)),
            Word("w-dup", "dup", "same meaning", at: At.AddDays(-2)),
            Sentence("s-dup", "A sentence.", at: At.AddDays(-3)),
        };
        var incoming = new[]
        {
            existing[0],
            existing[1] with { Meaning = "文件里的释义", Nuance = "文件里的语感" },
            Word("w-other-id", "DUP", " Same   MEANING "),
            Sentence("s-other-id", "  a   sentence. ", "zh-Hans"),
            Word("w-new", "brand new"),
            Word("w-sense", "dup", "another meaning"),
        };
        var plan = VocabularyBackup.PlanImport(existing, incoming, 3);
        AssertCounts(plan, same: 1, kept: 1, duplicate: 2, added: 2, over: 0, invalid: 3);
        Assert.True(plan.Changed);
        Assert.Equal(["s-dup", "w-dup", "w-kept", "w-new", "w-same", "w-sense"], plan.Entries.Select(e => e.Id).Order(StringComparer.Ordinal).ToArray());
        Assert.Equal("本地的释义", plan.Entries.Single(e => e.Id == "w-kept").Meaning);
        Assert.Equal("", plan.Entries.Single(e => e.Id == "w-kept").Nuance);
        Assert.Equal(4, existing.Length);
    }

    [Fact]
    public void PlanImport_counts_entries_without_id_or_text_as_invalid()
    {
        var plan = VocabularyBackup.PlanImport([], [Word("", "a"), Word("x", " "), Word("ok", "ok")]);
        AssertCounts(plan, 0, 0, 0, 1, 0, 2);
        Assert.Equal(["ok"], plan.Entries.Select(e => e.Id).ToArray());
    }

    [Fact]
    public void PlanImport_matches_headwords_by_compatible_source_and_same_target_language_across_spellings()
    {
        var existing = new[] { Word("g-en", "Gift", "礼物", "en") };
        var plan = VocabularyBackup.PlanImport(existing,
        [
            Word("g-de", "Gift", "礼物", "de"), // another source language: another word
            Word("g-unknown", "gift", "礼物", ""), // unknown source: compatible, a duplicate
            Word("g-zh", "gift", "礼物", "en-US", "zh-Hans"), // 中文 and zh-Hans are one target language
            Word("g-ja", "gift", "礼物", "en", "ja"), // another target language
        ]);
        AssertCounts(plan, 0, 0, 2, 2, 0, 0);
        Assert.Equal(["g-de", "g-en", "g-ja"], plan.Entries.Select(e => e.Id).Order(StringComparer.Ordinal).ToArray());
    }

    [Fact]
    public void PlanImport_unions_sentences_in_order_without_repeats_up_to_5_and_keeps_review_and_other_fields()
    {
        var at = (int n) => new DateTimeOffset(2026, 12, n, 0, 0, 0, TimeSpan.Zero);
        var have = Word("w1", "key", at: At, contexts: [Ctx("Sentence one key.", at: at(1)), Ctx("Sentence two key.", at: at(2))])
            with { Review = new VocabularyReview { Right = 5, Wrong = 1, LastAt = "2026-12-03T00:00:00.000Z" } };
        var file = Word("w1", "key", at: At, contexts:
        [
            Ctx("  SENTENCE   ONE key. ", at: at(5)),
            Ctx("Sentence three key.", at: at(5)),
            Ctx("Sentence four key.", at: at(5)),
            Ctx("Sentence five key.", at: at(5)),
            Ctx("Sentence six key.", at: at(5)),
        ]) with { Review = new VocabularyReview { Right = 0, Wrong = 9, LastAt = "2026-12-09T00:00:00.000Z" }, Meaning = "文件里的释义不同" };
        var plan = VocabularyBackup.PlanImport([have], [file]);
        AssertCounts(plan, 0, 1, 0, 0, 0, 0);
        Assert.True(plan.Changed);
        var e = Assert.Single(plan.Entries);
        Assert.Equal(["Sentence one key.", "Sentence two key.", "Sentence three key.", "Sentence four key.", "Sentence five key."], e.Contexts.Select(c => c.Text).ToArray());
        Assert.Equal(have.Contexts.Select(c => (c.Text, c.AddedAt)).ToArray(), e.Contexts.Take(2).Select(c => (c.Text, c.AddedAt)).ToArray());
        Assert.Equal(at(5), e.Contexts[2].AddedAt);
        Assert.Equal(have.Review, e.Review);
        Assert.Equal(have.Meaning, e.Meaning);
        Assert.Equal(2, have.Contexts.Count);

        var dup = Word("w-other", "KEY", have.Meaning, contexts: [Ctx("Another key sentence.")]);
        var plan2 = VocabularyBackup.PlanImport([have], [dup]);
        AssertCounts(plan2, 0, 0, 1, 0, 0, 0);
        Assert.Equal("w1", Assert.Single(plan2.Entries).Id);
        Assert.Equal(3, plan2.Entries[0].Contexts.Count);
    }

    [Fact]
    public void PlanImport_dedupes_and_caps_the_sentences_of_a_new_entry_and_leaves_sentence_entries_alone()
    {
        var many = Enumerable.Range(0, 7).Select(i => Ctx("Key sentence number " + (i % 6) + ".", "Key")).ToArray();
        var plan = VocabularyBackup.PlanImport([], [Word("w1", "key", contexts: many)]);
        Assert.Equal(Enumerable.Range(0, 5).Select(i => "Key sentence number " + i + ".").ToArray(), plan.Entries[0].Contexts.Select(c => c.Text).ToArray());
        var s = Sentence("s1", "Hello") with { Contexts = [Ctx("Hello", "Hello")] };
        var plan2 = VocabularyBackup.PlanImport([s with { Contexts = [] }], [s]);
        Assert.Equal(1, plan2.Counts.Same);
        Assert.False(plan2.Changed);
    }

    [Fact]
    public void PlanImport_stops_at_5000_entries_and_adds_nothing_to_a_full_book()
    {
        var existing = Enumerable.Range(0, 4998).Select(i => Word("e" + i, "w" + i)).ToList();
        var plan = VocabularyBackup.PlanImport(existing, [Word("n1", "x1"), Word("n2", "x2"), Word("n3", "x3"), existing[0]]);
        AssertCounts(plan, 1, 0, 0, 2, 1, 0);
        Assert.Equal(5000, plan.Entries.Count);
        Assert.Contains(plan.Entries, e => e.Id == "n2");
        Assert.DoesNotContain(plan.Entries, e => e.Id == "n3");
        var full = VocabularyBackup.PlanImport(plan.Entries, [Word("n4", "x4")]);
        Assert.Equal(1, full.Counts.OverCapacity);
        Assert.False(full.Changed);
        Assert.Equal(5000, full.Entries.Count);
    }

    [Fact]
    public void PlanImport_puts_new_entries_where_their_time_says_after_saved_ones_of_the_same_time()
    {
        var existing = new[] { Word("a", "a", at: At.AddDays(2)), Word("c", "c", at: At) };
        var plan = VocabularyBackup.PlanImport(existing, [Word("b", "b", at: At.AddDays(1)), Word("c2", "c2", at: At), Word("z", "z", at: At.AddDays(-30))]);
        Assert.Equal(["a", "b", "c", "c2", "z"], plan.Entries.Select(e => e.Id).ToArray());
    }

    // ---- the shared sample ---------------------------------------------------------------------------------

    [Fact]
    public void Shared_sample_reads_imports_into_an_empty_book_as_all_new_and_importing_again_changes_nothing()
    {
        var content = ReadOk(SampleText());
        Assert.Equal(10, content.Entries.Count);
        Assert.Equal(0, content.Invalid);
        Assert.Equal("extension 1.11.0", content.ExportedBy);
        var first = VocabularyBackup.PlanImport([], content.Entries, content.Invalid);
        AssertCounts(first, 0, 0, 0, 10, 0, 0);
        Assert.Equal(JsonNode.Parse(SampleText())!["entries"]!.AsArray().Select(n => (string)n!["id"]!).ToArray(), first.Entries.Select(e => e.Id).ToArray());
        var second = VocabularyBackup.PlanImport(first.Entries, content.Entries, 0);
        Assert.False(second.Changed);
        AssertCounts(second, 10, 0, 0, 0, 0, 0);
        Assert.Equal(Canon(first.Entries), Canon(second.Entries));
        Assert.Contains(content.Entries, e => e.Contexts.Any(c => c.Evidence.Count > 0));
        Assert.Contains(content.Entries, e => e.Kind == VocabularyKind.Word && e.SourceLanguage.Length == 0);
        var richer = first.Entries.Select(e => e.Id == "b3-word-key-1" ? e with { Contexts = [.. e.Contexts, Ctx("A third key sentence.")], Review = new VocabularyReview { Right = 9 } } : e).ToList();
        var third = VocabularyBackup.PlanImport(richer, content.Entries, 0);
        Assert.False(third.Changed);
        Assert.Equal(Canon(richer), Canon(third.Entries));
    }

    [Fact]
    public void Shared_sample_survives_Make_then_Read_and_a_saved_book_reads_back()
    {
        var content = ReadOk(SampleText());
        var again = ReadOk(VocabularyBackup.Make(content.Entries, "extension 1.11.0", new DateTimeOffset(2026, 12, 3, 0, 0, 0, TimeSpan.Zero)));
        Assert.Equal(0, again.Invalid);
        Assert.Equal(Canon(content.Entries), Canon(again.Entries));

        using var dir = new TempFolder();
        Directory.CreateDirectory(dir.Path);
        var store = new VocabularyStore(dir.File("vocabulary.json"), null);
        Assert.Equal(VocabularyImportResult.Imported, store.Import(content).Result);
        var reloaded = new VocabularyStore(dir.File("vocabulary.json"), null);
        Assert.Equal(Canon(content.Entries), Canon(reloaded.Entries));
    }

    [Fact]
    public void Shared_sample_the_extensions_Chinese_and_the_desktops_zh_Hans_are_one_target_language()
    {
        var content = ReadOk(SampleText());
        var key1 = content.Entries.Single(e => e.Id == "b3-word-key-1");
        var key2 = content.Entries.Single(e => e.Id == "b3-word-key-2");
        Assert.Equal("中文", key1.TargetLanguage);
        Assert.Equal("zh-Hans", key2.TargetLanguage);
        Assert.Equal(VocabularyLanguages.Key(key1.TargetLanguage), VocabularyLanguages.Key(key2.TargetLanguage));
        var plan = VocabularyBackup.PlanImport(content.Entries, [key1 with { Id = "desktop-key", TargetLanguage = "zh-Hans", Contexts = [] }]);
        Assert.Equal(1, plan.Counts.Duplicate);
        Assert.False(plan.Changed);
    }

    // ---- VocabularyStore.Import ----------------------------------------------------------------------------

    private static VocabularyBackupContent Backup(params VocabularyEntry[] entries)
        => ReadOk(VocabularyBackup.Make(entries, "desktop 1.0", At));

    [Fact]
    public void Store_Import_adds_saves_keeps_ids_and_a_second_import_writes_nothing()
    {
        using var dir = new TempFolder();
        Directory.CreateDirectory(dir.Path);
        var path = dir.File("vocabulary.json");
        var store = new VocabularyStore(path, null);
        var changed = 0;
        store.Changed += () => changed++;
        var backup = ReadOk(SampleText());

        var outcome = store.Import(backup);
        Assert.Equal(VocabularyImportResult.Imported, outcome.Result);
        AssertCounts(outcome.Plan!, 0, 0, 0, 10, 0, 0);
        Assert.Equal(10, store.Count);
        Assert.Equal(1, changed);
        Assert.Equal(10, new VocabularyStore(path, null).Count);
        Assert.Equal(backup.Entries.Select(e => e.Id).ToArray(), store.Entries.Select(e => e.Id).ToArray());
        Assert.Contains("\"bit-b3-word-key-1\"", AnkiExport.ToText([store.Entries.Single(e => e.Id == "b3-word-key-1")]));

        var before = File.ReadAllBytes(path);
        var stamp = File.GetLastWriteTimeUtc(path);
        var again = store.Import(backup);
        Assert.Equal(VocabularyImportResult.Unchanged, again.Result);
        AssertCounts(again.Plan!, 10, 0, 0, 0, 0, 0);
        Assert.Equal(1, changed);
        Assert.Equal(before, File.ReadAllBytes(path));
        Assert.Equal(stamp, File.GetLastWriteTimeUtc(path));
    }

    [Fact]
    public void Store_Import_plans_again_inside_the_lock_against_what_is_saved_now()
    {
        using var dir = new TempFolder();
        Directory.CreateDirectory(dir.Path);
        var store = new VocabularyStore(dir.File("vocabulary.json"), null);
        var backup = Backup(Word("id-0", "alpha"), Word("id-1", "beta"));
        // The preview was made on an empty book (two new); then another change adds "alpha".
        var preview = store.PreviewImport(backup)!;
        AssertCounts(preview, 0, 0, 0, 2, 0, 0);
        Assert.NotNull(store.AddWord(Word("saved-alpha", "alpha", "m-alpha", "en", "中文", At.AddDays(1))).Entry);

        var outcome = store.Import(backup);
        AssertCounts(outcome.Plan!, 0, 0, 1, 1, 0, 0);
        Assert.Equal(["alpha", "beta"], store.Entries.Select(e => e.Text).Order(StringComparer.Ordinal).ToArray());
        Assert.DoesNotContain(store.Entries, e => e.Id == "id-0");

        var saved = store.Entries.Single(e => e.Text == "beta");
        var changedFile = Backup(saved with { Meaning = "文件里改过的释义", Contexts = [Ctx("Beta sentence.", "Beta")] });
        var kept = store.Import(changedFile);
        Assert.Equal(1, kept.Plan!.Counts.Kept);
        Assert.Equal(VocabularyImportResult.Imported, kept.Result);
        var after = store.Entries.Single(e => e.Id == saved.Id);
        Assert.Equal(saved.Meaning, after.Meaning);
        Assert.Equal(["Beta sentence."], after.Contexts.Select(c => c.Text).ToArray());
    }

    [Fact]
    public void Store_Import_puts_the_entries_back_when_the_file_cannot_be_written()
    {
        using var dir = new TempFolder();
        Directory.CreateDirectory(dir.Path);
        var path = dir.File("vocabulary.json");
        var store = new VocabularyStore(path, null);
        Assert.NotNull(store.Add(Sentence("s1", "Keep me")));
        var before = store.Entries;
        var fileBefore = File.ReadAllBytes(path);
        Directory.CreateDirectory(path + ".tmp"); // the save cannot create its temporary file
        var changed = 0;
        store.Changed += () => changed++;

        var outcome = store.Import(Backup(Word("n1", "fresh")));
        Assert.Equal(VocabularyImportResult.SaveFailed, outcome.Result);
        Assert.Equal(Canon(before), Canon(store.Entries));
        Assert.Equal(fileBefore, File.ReadAllBytes(path));
        Assert.Equal(0, changed);

        Directory.Delete(path + ".tmp");
        Assert.Equal(VocabularyImportResult.Imported, store.Import(Backup(Word("n1", "fresh"))).Result);
        Assert.Equal(2, store.Count);
    }

    [Fact]
    public void Store_Import_is_refused_by_a_read_only_book_and_removes_nothing_from_a_normal_one()
    {
        using var dir = new TempFolder();
        Directory.CreateDirectory(dir.Path);
        var path = dir.File("vocabulary.json");
        File.WriteAllText(path, """{ "schemaVersion": 3, "entries": [ { "id": "f1", "kind": "word", "text": "future", "addedAt": "2026-12-01T00:00:00+00:00" } ] }""");
        var bytes = File.ReadAllBytes(path);
        var newer = new VocabularyStore(path, null);
        var refused = newer.Import(Backup(Word("n1", "fresh")));
        Assert.Equal(VocabularyImportResult.ReadOnly, refused.Result);
        Assert.Null(refused.Plan);
        Assert.Null(newer.PreviewImport(Backup(Word("n1", "fresh"))));
        Assert.Equal(bytes, File.ReadAllBytes(path));

        using var dir2 = new TempFolder();
        Directory.CreateDirectory(dir2.Path);
        var store = new VocabularyStore(dir2.File("vocabulary.json"), null);
        Assert.NotNull(store.Add(Sentence("s1", "Keep me")));
        var before = JsonNode.Parse(File.ReadAllText(dir2.File("vocabulary.json")))!.ToJsonString();
        Assert.Equal(VocabularyImportResult.Unchanged, store.Import(Backup()).Result);
        Assert.Equal(before, JsonNode.Parse(File.ReadAllText(dir2.File("vocabulary.json")))!.ToJsonString());
        Assert.Equal(VocabularyImportResult.Imported, store.Import(Backup(Word("o1", "other"))).Result);
        Assert.Contains(store.Entries, e => e.Text == "Keep me");
        Assert.Equal(2, store.Count);
    }

    [Fact]
    public void Store_Import_into_a_version_1_book_keeps_the_copy_as_any_first_save_does_and_nothing_changed_keeps_version_1()
    {
        const string V1 = """{ "schemaVersion": 1, "entries": [ { "id": "a1", "kind": "word", "text": "key", "meaning": "钥匙", "sourceLanguage": "en", "targetLanguage": "zh-Hans", "addedAt": "2026-01-01T00:00:00+00:00" } ] }""";
        using var dir = new TempFolder();
        Directory.CreateDirectory(dir.Path);
        var path = dir.File("vocabulary.json");
        File.WriteAllText(path, V1);
        var store = new VocabularyStore(path, null);

        Assert.Equal(VocabularyImportResult.Unchanged, store.Import(Backup(store.Entries.ToArray())).Result);
        Assert.Equal(V1, File.ReadAllText(path));
        Assert.Empty(Directory.GetFiles(dir.Path, "vocabulary.json.v1-*"));

        Assert.Equal(VocabularyImportResult.Imported, store.Import(Backup(Word("n1", "fresh"))).Result);
        Assert.Single(Directory.GetFiles(dir.Path, "vocabulary.json.v1-*"));
        Assert.Equal(2, (int)JsonNode.Parse(File.ReadAllText(path))!["schemaVersion"]!);

        // when the copy cannot be made nothing is saved and the entries are put back
        File.WriteAllText(path, V1);
        var failing = new VocabularyStore(path, null) { CopyFile = (_, _) => throw new IOException("disk full") };
        Assert.Equal(VocabularyImportResult.SaveFailed, failing.Import(Backup(Word("n2", "other"))).Result);
        Assert.Equal(1, failing.Count);
        Assert.Equal(V1, File.ReadAllText(path));
    }

    [Fact]
    public void WriteFile_writes_utf8_without_a_byte_order_mark_and_reads_back()
    {
        using var dir = new TempFolder();
        Directory.CreateDirectory(dir.Path);
        var path = dir.File("backup.json");
        var entries = new[] { Word("w1", "钥匙 key", "钥匙"), Sentence("s1", "Hello") };
        VocabularyBackup.WriteFile(path, entries, "desktop 1.0", At);
        var bytes = File.ReadAllBytes(path);
        Assert.NotEqual(new byte[] { 0xEF, 0xBB, 0xBF }, bytes.Take(3).ToArray());
        Assert.False(File.Exists(path + ".tmp"));
        var read = VocabularyBackup.ReadFile(path);
        Assert.True(read.Ok);
        Assert.Equal(Canon(entries), Canon(read.Content!.Entries));
    }
}
