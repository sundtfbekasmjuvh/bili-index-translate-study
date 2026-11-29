using BiliIndexTranslate.Core.Settings;
using BiliIndexTranslate.Core.Speech;
using BiliIndexTranslate.Core.Translation;
using Xunit;

namespace BiliIndexTranslate.Core.Tests;

public class SourceLanguageTests
{
    [Fact]
    public void EveryListedCodeIsTwoLowercaseLetters_BecauseDeeplOnlyAcceptsThose()
    {
        Assert.NotEmpty(SourceLanguages.All);
        foreach (var lang in SourceLanguages.All)
        {
            Assert.Matches("^[a-z]{2}$", lang.Code);
            Assert.Equal(lang.Code.ToUpperInvariant(), DeeplxProtocol.SourceLangCode(lang.Code));
        }
    }

    [Fact]
    public void ListHasTheTenLanguagesWithoutDuplicates()
    {
        Assert.Equal(["en", "ja", "ko", "zh", "es", "fr", "de", "it", "pt", "ru"], SourceLanguages.All.Select(l => l.Code).ToArray());
        Assert.Equal(SourceLanguages.All.Count, SourceLanguages.All.Select(l => l.Code).Distinct().Count());
    }

    [Fact]
    public void SpeechLanguageKnowsEveryListedCode()
    {
        foreach (var lang in SourceLanguages.All)
        {
            var tag = SpeechLanguage.Guess("12345", lang.Code); // digits show no language, so only the setting can decide
            Assert.StartsWith(lang.Code, tag, StringComparison.Ordinal);
        }
        Assert.Equal("ja-JP", SpeechLanguage.Guess("12345", "ja"));
    }

    [Fact]
    public void EveryLanguageHasBothNames()
    {
        foreach (var lang in SourceLanguages.All)
        {
            Assert.False(string.IsNullOrWhiteSpace(lang.EnglishName));
            Assert.False(string.IsNullOrWhiteSpace(lang.ChineseName));
            Assert.Equal(lang.EnglishName, lang.Label(chinese: false));
            Assert.Contains(lang.ChineseName, lang.Label(chinese: true), StringComparison.Ordinal);
        }
    }

    [Theory]
    [InlineData("ja", "Japanese")]
    [InlineData("JA", "Japanese")]
    [InlineData(" es ", "Spanish")]
    [InlineData("zh", "Chinese")]
    public void PromptUsesTheEnglishNameOfAListedCode(string setting, string name)
    {
        Assert.Equal(name, SourceLanguages.PromptName(setting));
        Assert.Contains($"from {name} into Simplified Chinese", PromptBuilder.SystemPrompt("Simplified Chinese", setting), StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("uk")]
    [InlineData("ja-JP")]
    [InlineData("Klingon")]
    public void PromptKeepsAValueThatIsNotListed(string setting)
    {
        Assert.Equal(setting, SourceLanguages.PromptName(setting));
        Assert.Contains($"from {setting} into", PromptBuilder.SystemPrompt("English", setting), StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("auto")]
    [InlineData("AUTO")]
    [InlineData("")]
    public void AutoStillAsksToDetect(string setting)
    {
        Assert.Contains("detect it automatically", PromptBuilder.SystemPrompt("English", setting), StringComparison.Ordinal);
        Assert.True(SourceLanguages.IsAuto(setting));
    }

    [Fact]
    public void StudyPromptNamesTheLanguageToo()
    {
        Assert.Contains("(Japanese)", Study.StudyPromptBuilder.SystemPrompt("English", "ja"), StringComparison.Ordinal);
        Assert.Contains("(uk)", Study.StudyPromptBuilder.SystemPrompt("English", "uk"), StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("uk")]
    [InlineData("ja-JP")]
    [InlineData("JA")]
    [InlineData("pt-BR")]
    public void ValuesOutsideTheListSurviveNormalizeAndAreNotFound(string value)
    {
        var s = new AppSettings { SourceLanguage = value }.Normalize();
        Assert.Equal(value, s.SourceLanguage);
        Assert.Null(SourceLanguages.Find(value)); // the Settings window then shows the value as an extra item; matching is exact, so "JA" stays as typed
    }

    [Fact]
    public void BlankBecomesAuto_AndListedCodesAreFound()
    {
        Assert.Equal("auto", new AppSettings { SourceLanguage = "  " }.Normalize().SourceLanguage);
        Assert.Equal("Japanese", SourceLanguages.Find("ja")!.EnglishName);
    }
}
