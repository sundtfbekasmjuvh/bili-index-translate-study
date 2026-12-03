using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace BiliIndexTranslate.Core.Vocabulary;

public enum VocabularyBackupFailure
{
    /// <summary>The text is not JSON.</summary>
    NotJson,

    /// <summary>Another format, or no readable version numbers or entries list.</summary>
    NotBackup,

    /// <summary>The file's format version or schema version is newer than this program knows; it is not read.</summary>
    TooNew,

    /// <summary>The file is larger than <see cref="VocabularyBackup.MaxFileBytes"/>.</summary>
    TooBig,
}

/// <param name="Invalid">How many entries of the file could not be read; they are skipped (an import is the user's own action, and skipping loses no saved data).</param>
public sealed record VocabularyBackupContent(int FormatVersion, int SchemaVersion, string ExportedAt, string ExportedBy, IReadOnlyList<VocabularyEntry> Entries, int Invalid);

public sealed record VocabularyBackupReadResult(VocabularyBackupContent? Content, VocabularyBackupFailure? Failure)
{
    public bool Ok => Content is not null;
}

/// <summary>How the entries of a backup file are sorted by <see cref="VocabularyBackup.PlanImport"/>.</summary>
public sealed record VocabularyImportCounts(int Same, int Kept, int Duplicate, int New, int OverCapacity, int Invalid);

/// <param name="Entries">The whole book after the import, newest first.</param>
/// <param name="Changed">False when nothing would be written.</param>
public sealed record VocabularyImportPlan(VocabularyImportCounts Counts, IReadOnlyList<VocabularyEntry> Entries, bool Changed);

/// <summary>
/// The vocabulary backup file, the same on both sides (the extension's vocab.js: makeBackup, readBackup, planImport; the shared sample
/// tests/shared/vocab-backup-sample.json is run against both): <c>{ format, formatVersion, schemaVersion, exportedAt, exportedBy, entries }</c>
/// with the entries as they are stored. Only the vocabulary entries are in it: no settings, no API key, no glossary. An import only adds: it
/// never deletes an entry and never changes what a saved entry says (it only adds sentences the entry does not have yet).
/// </summary>
public static class VocabularyBackup
{
    public const string Format = "bili-index-translate/vocabulary-backup";
    public const int FormatVersion = 1;

    /// <summary>The largest backup file that is read.</summary>
    public const int MaxFileBytes = 20 * 1024 * 1024;

    private static readonly UTF8Encoding Utf8NoBom = new(false);

    // ---- export ----------------------------------------------------------------------------------

    /// <summary>The backup file's text for these entries (in the order given).</summary>
    public static string Make(IEnumerable<VocabularyEntry> entries, string exportedBy, DateTimeOffset exportedAt)
    {
        ArgumentNullException.ThrowIfNull(entries);
        var model = new BackupModel
        {
            Format = Format,
            FormatVersion = FormatVersion,
            SchemaVersion = VocabularyStore.CurrentSchemaVersion,
            ExportedAt = VocabularyStore.FormatTime(exportedAt),
            ExportedBy = exportedBy ?? string.Empty,
            Entries = entries.ToArray(),
        };
        return JsonSerializer.Serialize(model, VocabularyStore.SerializerOptions);
    }

    /// <summary>Writes <c>&lt;target&gt;.tmp</c> and moves it over the target; the temporary file is deleted when anything fails.</summary>
    public static void WriteFile(string target, IEnumerable<VocabularyEntry> entries, string exportedBy, DateTimeOffset exportedAt)
    {
        var text = Make(entries, exportedBy, exportedAt);
        var tmp = target + ".tmp";
        try
        {
            using (var fs = new FileStream(tmp, FileMode.Create, FileAccess.Write, FileShare.None))
            {
                var bytes = Utf8NoBom.GetBytes(text);
                fs.Write(bytes, 0, bytes.Length);
                fs.Flush(flushToDisk: true);
            }
            File.Move(tmp, target, overwrite: true);
        }
        catch (Exception)
        {
            try { File.Delete(tmp); } catch (Exception) { /* best effort */ }
            throw;
        }
    }

    // ---- reading ---------------------------------------------------------------------------------

    /// <summary>Reads a backup file from disk (<see cref="VocabularyBackupFailure.TooBig"/> above 20 MB, without reading it). I/O errors are thrown.</summary>
    public static VocabularyBackupReadResult ReadFile(string path)
    {
        if (new FileInfo(path).Length > MaxFileBytes) return new(null, VocabularyBackupFailure.TooBig);
        return Read(File.ReadAllText(path, Encoding.UTF8));
    }

    /// <summary>
    /// Reads a backup file's text. Ok with the entries that could be read (<see cref="VocabularyBackupContent.Invalid"/> counts the others), or
    /// a failure: not JSON, not a backup of this format, or newer than this program (format version above 1 or schema version above 2).
    /// A version 1 file is fine. Each entry is read with the rule a stored entry is read with.
    /// </summary>
    public static VocabularyBackupReadResult Read(string json)
    {
        JsonNode? root;
        try
        {
            var text = json.Length > 0 && json[0] == '﻿' ? json[1..] : json;
            root = JsonNode.Parse(text);
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException or FormatException)
        {
            return new(null, VocabularyBackupFailure.NotJson);
        }
        return Read(root);
    }

    public static VocabularyBackupReadResult Read(JsonNode? root)
    {
        if (root is not JsonObject doc || !(doc["format"] is JsonValue f && f.TryGetValue<string>(out var format) && format == Format))
            return new(null, VocabularyBackupFailure.NotBackup);
        if (!TryVersion(doc["formatVersion"], out var formatVersion) || !TryVersion(doc["schemaVersion"], out var schemaVersion))
            return new(null, VocabularyBackupFailure.NotBackup);
        if (formatVersion > FormatVersion || schemaVersion > VocabularyStore.CurrentSchemaVersion) return new(null, VocabularyBackupFailure.TooNew);
        if (doc["entries"] is not JsonArray array) return new(null, VocabularyBackupFailure.NotBackup);

        var entries = new List<VocabularyEntry>();
        var invalid = 0;
        foreach (var node in array)
        {
            var entry = VocabularyStore.ReadEntryNode(node, withV2: schemaVersion >= 2);
            if (entry is not null && !string.IsNullOrWhiteSpace(entry.Text)) entries.Add(entry);
            else invalid++;
        }
        return new(new VocabularyBackupContent(formatVersion, schemaVersion, StringOf(doc["exportedAt"]), StringOf(doc["exportedBy"]), entries, invalid), null);
    }

    private static bool TryVersion(JsonNode? node, out int version)
    {
        version = 0;
        // By the number's own text: a value built in code (not parsed) has no 64-bit form to ask for.
        if (node is not JsonValue v || v.GetValueKind() != JsonValueKind.Number) return false;
        if (!long.TryParse(v.ToJsonString(), System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out var n) || n < 1 || n > int.MaxValue) return false;
        version = (int)n;
        return true;
    }

    private static string StringOf(JsonNode? node) => node is JsonValue v && v.TryGetValue<string>(out var s) ? s ?? string.Empty : string.Empty;

    // ---- import plan -----------------------------------------------------------------------------

    /// <summary>
    /// What importing <paramref name="incoming"/> (the readable entries of a backup) into <paramref name="existing"/> would do, without doing
    /// it. Every incoming entry is one of: same (the same id and content), kept (the same id, different content: the saved one stays),
    /// duplicate (another id, but the same sentence, or the same headword with the same meaning), new (added with its own id, so the Anki
    /// GUID stays), overCapacity (would be new but the book has 5000 entries) or invalid (<paramref name="invalid"/> counts those the reader
    /// skipped, plus any entry here without id or text). For same, kept and duplicate the saved entry gets the sentences it does not have
    /// yet (a word only, up to 5, the saved ones first); its review counts and every other field stay.
    /// </summary>
    public static VocabularyImportPlan PlanImport(IReadOnlyList<VocabularyEntry> existing, IEnumerable<VocabularyEntry> incoming, int invalid = 0)
    {
        ArgumentNullException.ThrowIfNull(existing);
        ArgumentNullException.ThrowIfNull(incoming);
        int same = 0, kept = 0, duplicate = 0, added = 0, overCapacity = 0;
        invalid = Math.Max(0, invalid);

        var merged = new List<VocabularyEntry>(existing);
        var byId = new Dictionary<string, int>(StringComparer.Ordinal);
        var byHead = new Dictionary<string, List<int>>(StringComparer.Ordinal);
        void Register(VocabularyEntry e, int index)
        {
            byId[e.Id] = index;
            if (!byHead.TryGetValue(HeadwordKey(e), out var list)) byHead[HeadwordKey(e)] = list = [];
            list.Add(index);
        }
        for (var i = 0; i < merged.Count; i++) Register(merged[i], i);

        // The saved entry an incoming one duplicates: the newest of the matching ones (the first when the times are equal).
        int? FindDuplicate(VocabularyEntry e)
        {
            if (!byHead.TryGetValue(HeadwordKey(e), out var candidates)) return null;
            int? best = null;
            foreach (var i in candidates)
            {
                var c = merged[i];
                if (e.Kind == VocabularyKind.Word && !(VocabularyLanguages.SourcesCompatible(c.SourceLanguage, e.SourceLanguage) && SameMeaning(c.Meaning, e.Meaning))) continue;
                if (best is null || c.AddedAt.ToUnixTimeMilliseconds() > merged[best.Value].AddedAt.ToUnixTimeMilliseconds()) best = i;
            }
            return best;
        }

        var changed = false;
        var addedAny = false;
        foreach (var e in incoming)
        {
            if (e is null || string.IsNullOrWhiteSpace(e.Id) || string.IsNullOrWhiteSpace(e.Text))
            {
                invalid++;
                continue;
            }
            int index;
            string? bucket = null;
            if (byId.TryGetValue(e.Id, out index)) bucket = SameContent(merged[index], e) ? "same" : "kept";
            else if (FindDuplicate(e) is { } found)
            {
                index = found;
                bucket = "duplicate";
            }
            if (bucket is not null)
            {
                if (bucket == "same") same++;
                else if (bucket == "kept") kept++;
                else duplicate++;
                var target = merged[index];
                if (target.Kind == VocabularyKind.Word && e.Kind == VocabularyKind.Word)
                {
                    var have = target.Contexts ?? [];
                    var contexts = UnionContexts(have, e.Contexts ?? []);
                    if (contexts.Count != have.Count)
                    {
                        merged[index] = target with { Contexts = contexts };
                        changed = true;
                    }
                }
                continue;
            }
            if (merged.Count >= VocabularyStore.MaxEntries)
            {
                overCapacity++;
                continue;
            }
            var entry = e with
            {
                Collocations = (e.Collocations ?? []).ToArray(),
                Contexts = UnionContexts([], e.Contexts ?? []),
                Review = e.Review ?? new VocabularyReview(),
            };
            merged.Add(entry);
            Register(entry, merged.Count - 1);
            added++;
            changed = true;
            addedAny = true;
        }

        // Stable: saved entries keep their order, new ones go where their time puts them (after saved ones of the same time).
        IReadOnlyList<VocabularyEntry> result = addedAny ? merged.OrderByDescending(e => e.AddedAt.ToUnixTimeMilliseconds()).ToList() : merged;
        return new VocabularyImportPlan(new VocabularyImportCounts(same, kept, duplicate, added, overCapacity, invalid), result, changed);
    }

    private static string HeadwordKey(VocabularyEntry e)
        => string.Concat(e.Kind == VocabularyKind.Word ? "W" : "S", "\u0001", VocabularyEntry.NormalizeText(e.Text).ToUpperInvariant(), "\u0001", VocabularyLanguages.Key(e.TargetLanguage));

    private static bool SameMeaning(string? a, string? b)
        => string.Equals(VocabularyEntry.NormalizeText(a), VocabularyEntry.NormalizeText(b), StringComparison.OrdinalIgnoreCase);

    // What an entry says, apart from its sentences and review counts (those are merged, never compared).
    private static bool SameContent(VocabularyEntry a, VocabularyEntry b)
        => a.Kind == b.Kind
           && a.Text == b.Text && a.Translation == b.Translation && a.Reading == b.Reading && a.PartOfSpeech == b.PartOfSpeech
           && a.Register == b.Register && a.Meaning == b.Meaning && a.Nuance == b.Nuance && a.MemoryAid == b.MemoryAid
           && a.ExampleSource == b.ExampleSource && a.ExampleTarget == b.ExampleTarget
           && a.SourceLanguage == b.SourceLanguage && a.TargetLanguage == b.TargetLanguage
           && a.AddedAt.ToUnixTimeMilliseconds() == b.AddedAt.ToUnixTimeMilliseconds()
           && (a.Collocations ?? []).SequenceEqual(b.Collocations ?? [], StringComparer.Ordinal);

    // The sentences of `have` plus those of `add` it does not have yet (case and white space do not matter), up to 5, existing ones first.
    private static List<VocabularyContext> UnionContexts(IReadOnlyList<VocabularyContext> have, IReadOnlyList<VocabularyContext> add)
    {
        var result = new List<VocabularyContext>(have);
        foreach (var c in add)
        {
            if (result.Count >= VocabularyContext.MaxPerEntry) break;
            if (!result.Any(x => x.IsSameSentenceAs(c))) result.Add(c with { Evidence = (c.Evidence ?? []).ToArray() });
        }
        return result;
    }

    private sealed class BackupModel
    {
        public string Format { get; init; } = string.Empty;
        public int FormatVersion { get; init; }
        public int SchemaVersion { get; init; }
        public string ExportedAt { get; init; } = string.Empty;
        public string ExportedBy { get; init; } = string.Empty;
        public IReadOnlyList<VocabularyEntry> Entries { get; init; } = [];
    }
}
