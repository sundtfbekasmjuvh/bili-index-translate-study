using BiliIndexTranslate.Core.Ocr;
using BiliIndexTranslate.Core.Study;
using BiliIndexTranslate.Core.Translation;
using Xunit;

namespace BiliIndexTranslate.Core.Tests;

/// <summary>The Source language setting in the study card's Chinese prompt, the cloud image prompt, the image cache key and the OCR language choice.</summary>
public class SourceLanguageCompletionTests
{
    [Theory]
    [InlineData("ja", "输入的原文是日语。")]
    [InlineData("JA", "输入的原文是日语。")]
    [InlineData("ko", "输入的原文是韩语。")]
    [InlineData("uk", "输入的原文是uk。")]
    public void ChineseStudyPromptNamesAnExplicitSourceLanguage(string setting, string line)
    {
        var prompt = StudyPromptBuilder.SystemPrompt("Simplified Chinese", setting, "zh-Hans");
        Assert.Contains(line, prompt, StringComparison.Ordinal);
        Assert.StartsWith("你是一位精通多语种词汇学与语法的语言私教。\n" + line + "\n", prompt, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("auto")]
    [InlineData("AUTO")]
    [InlineData("")]
    [InlineData(null)]
    public void ChineseStudyPromptIsUnchangedForAuto(string? setting)
    {
        var prompt = StudyPromptBuilder.SystemPrompt("Simplified Chinese", setting!, "zh-Hans");
        Assert.DoesNotContain("输入的原文是", prompt, StringComparison.Ordinal);
        Assert.StartsWith("你是一位精通多语种词汇学与语法的语言私教。\n严格语言规则", prompt, StringComparison.Ordinal);
    }

    [Fact]
    public void NonChineseStudyPromptStaysAsItWas()
    {
        var prompt = StudyPromptBuilder.SystemPrompt("English", "ja");
        Assert.Contains("its source language (Japanese)", prompt, StringComparison.Ordinal);
        Assert.DoesNotContain("输入的原文是", prompt, StringComparison.Ordinal);
        Assert.Contains("its original source language", StudyPromptBuilder.SystemPrompt("English", "auto"), StringComparison.Ordinal);
    }

    [Fact]
    public void IndexVisionPromptUsesTheChineseNameOfTheSourceLanguage()
    {
        var prompt = VisionPromptBuilder.BuildPromptText("Simplified Chinese", isIndex: true, sourceLanguage: "ja");
        Assert.Contains("图片中的原文是日语。", prompt, StringComparison.Ordinal);
        Assert.Contains("uk", VisionPromptBuilder.BuildPromptText("Simplified Chinese", true, sourceLanguage: "uk"), StringComparison.Ordinal);
    }

    [Fact]
    public void GenericVisionPromptUsesTheEnglishNameOfTheSourceLanguage()
    {
        var prompt = VisionPromptBuilder.BuildPromptText("Simplified Chinese", isIndex: false, sourceLanguage: "ja");
        Assert.Contains("The text in the image is Japanese.", prompt, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void VisionPromptIsUnchangedForAutoOrNoSetting(bool isIndex)
    {
        var plain = VisionPromptBuilder.BuildPromptText("Simplified Chinese", isIndex);
        Assert.Equal(plain, VisionPromptBuilder.BuildPromptText("Simplified Chinese", isIndex, null, "auto"));
        Assert.Equal(plain, VisionPromptBuilder.BuildPromptText("Simplified Chinese", isIndex, null, ""));
        Assert.DoesNotContain("原文是", plain, StringComparison.Ordinal);
        Assert.DoesNotContain("in the image is", plain, StringComparison.Ordinal);
    }

    [Fact]
    public void VisionRequestJsonCarriesTheSourceLanguage()
    {
        var json = VisionPromptBuilder.BuildRequestJson("Index-Translate-35B-A3B", "data:image/png;base64,AAAA", "Simplified Chinese",
            baseUrl: "https://index-translate.bilibili.com/v1", sourceLanguage: "ja");
        Assert.Contains("图片中的原文是日语。", json, StringComparison.Ordinal);
    }

    [Fact]
    public void ImageRequestDefaultsToAuto()
    {
        var req = new ImageTranslationRequest("data:image/png;base64,AAAA", "zh-Hans", "Simplified Chinese", "m", "https://h.test/v1", false, "", "k");
        Assert.Equal("auto", req.SourceLanguage);
    }

    [Fact]
    public async Task ImageCacheKeyChangesWithTheSourceLanguage()
    {
        var transport = new FakeVisionSseTransport { Chunks = ["""{"choices":[{"delta":{"content":"〖译文〗你好〖原文〗hello"}}]}"""] };
        var service = new VisionTranslationService(transport);
        var auto = RetryTestData.Image();

        await service.TranslateImageAsync(auto, CancellationToken.None);
        Assert.True((await service.TranslateImageAsync(auto, CancellationToken.None)).IsCached);
        Assert.Equal(1, transport.Calls);

        var ja = auto with { SourceLanguage = "ja" };
        Assert.False((await service.TranslateImageAsync(ja, CancellationToken.None)).IsCached);
        Assert.Equal(2, transport.Calls);
        Assert.Contains("日语", transport.LastBody, StringComparison.Ordinal);

        var ko = auto with { SourceLanguage = "ko" };
        Assert.False((await service.TranslateImageAsync(ko, CancellationToken.None)).IsCached);
        Assert.Equal(3, transport.Calls);

        // "auto" in any spelling is the same entry as the default
        Assert.True((await service.TranslateImageAsync(auto with { SourceLanguage = "AUTO" }, CancellationToken.None)).IsCached);
        Assert.Equal(3, transport.Calls);
    }

    private static readonly string[] Installed = ["en-US", "zh-Hans-CN", "ja", "ko"];

    [Theory]
    [InlineData("ja", "ja")]
    [InlineData("JA", "ja")]
    [InlineData("ko", "ko")]
    [InlineData("en", "en-US")]
    [InlineData("zh", "zh-Hans-CN")]
    [InlineData("zh-Hans-CN", "zh-Hans-CN")]
    [InlineData("fr", null)]
    [InlineData("auto", null)]
    [InlineData("AUTO", null)]
    [InlineData("", null)]
    [InlineData(null, null)]
    public void OcrLanguageIsChosenFromTheInstalledOnes(string? setting, string? expected)
        => Assert.Equal(expected, OcrLanguageChoice.Choose(Installed, setting));

    [Fact]
    public void OcrLanguageMatchesThePrimaryLanguageAndPrefersTheSimplifiedAndUsVariants()
    {
        Assert.Equal("ja-JP", OcrLanguageChoice.Choose(["en-GB", "ja-JP"], "ja"));
        Assert.Equal("zh-Hans", OcrLanguageChoice.Choose(["zh-Hant", "zh-Hans"], "zh"));
        Assert.Equal("zh-Hans-CN", OcrLanguageChoice.Choose(["zh-Hant-TW", "zh-Hans-CN", "zh-Hans"], "zh"));
        Assert.Equal("zh-Hant", OcrLanguageChoice.Choose(["zh-Hant", "ja"], "zh"));
        Assert.Equal("en-US", OcrLanguageChoice.Choose(["en-GB", "en-US"], "en"));
        Assert.Equal("en-GB", OcrLanguageChoice.Choose(["en-GB", "ja"], "en"));
        Assert.Equal("en-GB", OcrLanguageChoice.Choose(["en-US", "en-GB"], "en-GB"));
    }

    [Fact]
    public void OcrLanguageIsNullWhenNothingIsInstalled()
    {
        Assert.Null(OcrLanguageChoice.Choose([], "ja"));
        Assert.Null(OcrLanguageChoice.Choose(null, "ja"));
        Assert.Null(OcrLanguageChoice.Choose(["en-US"], "ja"));
    }
}
