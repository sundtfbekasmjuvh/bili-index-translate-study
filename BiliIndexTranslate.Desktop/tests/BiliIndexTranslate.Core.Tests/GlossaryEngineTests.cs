using System.Text.Json;
using BiliIndexTranslate.Core.Translation;
using Xunit;

namespace BiliIndexTranslate.Core.Tests;

/// <summary>
/// Whole-word glossary matching. The cases are the shared file tests/shared/glossary-cases.json, which the extension's
/// tests/extension/glossary.test.js runs too: both sides must give the same hits for the same text.
/// </summary>
public class GlossaryEngineTests
{
    private sealed record Case(string Name, string Glossary, string Text, string[] Hits);

    private static List<Case> LoadCases()
    {
        var path = Path.Combine(AppContext.BaseDirectory, "shared", "glossary-cases.json");
        using var stream = File.OpenRead(path);
        using var doc = JsonDocument.Parse(stream);
        return doc.RootElement.EnumerateArray()
            .Select(e => new Case(
                e.GetProperty("name").GetString()!,
                e.GetProperty("glossary").GetString()!,
                e.GetProperty("text").GetString()!,
                e.GetProperty("hits").EnumerateArray().Select(h => h.GetString()!).ToArray()))
            .ToList();
    }

    public static IEnumerable<object[]> SharedCases() => LoadCases().Select(c => new object[] { c.Name, c.Glossary, c.Text, c.Hits });

    [Theory]
    [MemberData(nameof(SharedCases))]
    public void SharedCase_HasTheExpectedHits(string name, string glossary, string text, string[] hits)
    {
        Assert.False(string.IsNullOrEmpty(name));
        Assert.Equal(hits, GlossaryEngine.MatchHits(glossary, text).Select(h => h.Source).ToArray());
    }

    [Fact]
    public void SharedCaseFile_IsWellFormed()
    {
        var cases = LoadCases();
        Assert.True(cases.Count >= 30);
        Assert.Equal(cases.Count, cases.Select(c => c.Name).Distinct().Count());
    }

    [Fact]
    public void Parse_RemovesStarsFromSourceAndLockedTarget_KeepsPairTarget_IgnoresEmptySources()
    {
        var entries = GlossaryEngine.Parse("*ware => 件*\nconfig*\n* => x\n*fig*");
        Assert.Equal(
            new[] { new GlossaryEntry("config", "config"), new GlossaryEntry("ware", "件*"), new GlossaryEntry("fig", "fig") },
            entries.ToArray());
    }

    [Fact]
    public void Parse_AcceptsAllSeparators_AndSortsLongestFirstKeepingFileOrder()
    {
        var entries = GlossaryEngine.Parse("# c\n// c\n\nab => 1\ncd -> 2\nef → 3\ngh\t4\nij = 5\nlongest one => 6\nkl");
        Assert.Equal(
            new[] { "longest one", "ab", "cd", "ef", "gh", "ij", "kl" },
            entries.Select(e => e.Source).ToArray());
        Assert.Equal("kl", entries[^1].Target);
    }

    [Fact]
    public void MatchHits_HonoursMaxHits_AndSignatureUsesTheSourceWithoutStars()
    {
        Assert.Equal(2, GlossaryEngine.MatchHits("aa\nbb\ncc", "aa bb cc", 2).Count);
        var hits = GlossaryEngine.MatchHits("config* => 配置", "configuration");
        Assert.Equal("config->配置", GlossaryEngine.Signature(hits));
        Assert.Equal(string.Empty, GlossaryEngine.Signature(Array.Empty<GlossaryEntry>()));
    }

    [Fact]
    public void MatchHits_EmptyInputs_GiveNoHits()
    {
        Assert.Empty(GlossaryEngine.MatchHits(null, "key"));
        Assert.Empty(GlossaryEngine.MatchHits("key => 钥匙", null));
        Assert.Empty(GlossaryEngine.MatchHits("key => 钥匙", "   "));
    }

    [Fact]
    public void Preview_DescribesTheHitsInBothLanguages()
    {
        var glossary = "Enter key => 回车键\nkey => 钥匙\nFlash-Attention";
        Assert.Equal("2 hits: Enter key → 回车键; key → 钥匙", GlossaryPreview.Describe(glossary, "Press the Enter key, then find your key.", "en"));
        Assert.Equal("命中 2 条：Enter key → 回车键；key → 钥匙", GlossaryPreview.Describe(glossary, "Press the Enter key, then find your key.", "zh-CN"));
        Assert.Equal("1 hit: Flash-Attention", GlossaryPreview.Describe(glossary, "uses flash-attention", "en"));
        Assert.Equal("No rule hit.", GlossaryPreview.Describe(glossary, "Use the keyboard.", "en"));
        Assert.Equal("没有命中", GlossaryPreview.Describe(glossary, "Use the keyboard.", "zh-CN"));
        Assert.Equal(string.Empty, GlossaryPreview.Describe(glossary, "  ", "en"));
    }
}
