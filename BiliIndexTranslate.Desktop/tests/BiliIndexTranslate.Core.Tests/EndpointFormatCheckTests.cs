using BiliIndexTranslate.Core.Settings;
using BiliIndexTranslate.Core.Translation;
using Xunit;

namespace BiliIndexTranslate.Core.Tests;

public class EndpointFormatCheckTests
{
    private const string Relay = "https://seep.eu.org/https://index-translate.bilibili.com/v1";

    private static EndpointCheck Check(ApiFormat format, string baseUrl, bool relay = false, string relayUrl = Relay)
        => EndpointFormatCheck.Check(format, baseUrl, relay, relayUrl);

    [Theory]
    [InlineData("https://api.example.com/v1/chat/completions")]
    [InlineData("https://api.example.com/v1")]
    [InlineData("https://api.example.com/v1/")]
    [InlineData("https://api.example.com/V2")]
    [InlineData("https://api.example.com/v1/chat/completions?token=x")]
    [InlineData("https://api.example.com/CHAT/COMPLETIONS/")]
    public void Deeplx_withAnOpenAiPath_isAHintNotABlock(string url)
    {
        var c = Check(ApiFormat.Deeplx, url);
        Assert.Equal(EndpointMismatchKind.DeeplxWithOpenAiPath, c.Kind);
        Assert.False(c.Blocking);
        Assert.Equal("Settings_MismatchOpenAiRoot", c.TextKey);
    }

    [Theory]
    [InlineData("http://localhost:1188/translate")]
    [InlineData("https://host/translate?token={apiKey}")]
    [InlineData("https://host/v1beta/translate")]
    [InlineData("https://host/api/v1/translate")]
    [InlineData("https://host")]
    [InlineData("")]
    [InlineData("not a url")]
    public void Deeplx_withATranslateAddress_hasNoMismatch(string url)
        => Assert.Equal(EndpointMismatchKind.None, Check(ApiFormat.Deeplx, url).Kind);

    [Theory]
    [InlineData("https://host/translate?token={apiKey}")]
    [InlineData("https://host/v1?key={{apiKey}}")]
    [InlineData("https://host/{APIKEY}/v1")]
    public void OpenAi_withApiKeyPlaceholder_blocks(string url)
    {
        var c = Check(ApiFormat.OpenAi, url);
        Assert.Equal(EndpointMismatchKind.OpenAiWithApiKeyPlaceholder, c.Kind);
        Assert.True(c.Blocking);
        Assert.Equal("Settings_MismatchApiKey", c.TextKey);
        // saving is refused for the same input, so the early note and the save agree
        Assert.False(EndpointResolver.TryResolve(ApiFormat.OpenAi, url, false, null, "k", out _, out _));
    }

    [Theory]
    [InlineData("http://localhost:1188/translate")]
    [InlineData("http://localhost:1188/translate/")]
    [InlineData("https://host/TRANSLATE?x=1")]
    public void OpenAi_withATranslatePath_saysItLooksLikeDeeplx(string url)
    {
        var c = Check(ApiFormat.OpenAi, url);
        Assert.Equal(EndpointMismatchKind.OpenAiWithDeeplxPath, c.Kind);
        Assert.False(c.Blocking);
        Assert.Equal("Settings_MismatchDeeplx", c.TextKey);
    }

    [Theory]
    [InlineData("https://index-translate.bilibili.com/v1")]
    [InlineData("https://api.example.com/v1/chat/completions")]
    [InlineData("https://host/translate/v1")]
    [InlineData("")]
    public void OpenAi_withARegularAddress_hasNoMismatch(string url)
    {
        var c = Check(ApiFormat.OpenAi, url);
        Assert.Equal(EndpointMismatchKind.None, c.Kind);
        Assert.Null(c.TextKey);
        Assert.False(c.Blocking);
    }

    [Theory]
    [InlineData("https://host/translate?token={apiKey}")]
    [InlineData("https://api.example.com/v1/chat/completions")]
    [InlineData("http://localhost:1188/translate")]
    public void Custom_isNeverChecked(string url)
        => Assert.Equal(EndpointCheck.Ok, Check(ApiFormat.Custom, url));

    [Fact]
    public void WithTheRelayOn_theRelayAddressIsChecked_notTheEndpoint()
    {
        // The endpoint is wrong for DeepLX, but the relay in use is fine.
        Assert.Equal(EndpointMismatchKind.None, Check(ApiFormat.Deeplx, "https://api.example.com/v1", relay: true, relayUrl: "https://relay.example/translate").Kind);
        // The endpoint is fine, the relay is not.
        Assert.Equal(EndpointMismatchKind.DeeplxWithOpenAiPath, Check(ApiFormat.Deeplx, "http://localhost:1188/translate", relay: true, relayUrl: "https://relay.example/v1/chat/completions").Kind);
        // OpenAI: a key placeholder only in the unused endpoint does not block; in the relay it does.
        Assert.Equal(EndpointMismatchKind.None, Check(ApiFormat.OpenAi, "https://host/translate?token={apiKey}", relay: true).Kind);
        Assert.Equal(EndpointMismatchKind.OpenAiWithApiKeyPlaceholder, Check(ApiFormat.OpenAi, "https://host/v1", relay: true, relayUrl: "https://relay/v1?k={apiKey}").Kind);
        // The default relay (a URL inside a URL) ends in /v1: fine for OpenAI, a hint for DeepLX.
        Assert.Equal(EndpointMismatchKind.None, Check(ApiFormat.OpenAi, AppSettings.DefaultBaseUrl, relay: true).Kind);
        Assert.Equal(EndpointMismatchKind.DeeplxWithOpenAiPath, Check(ApiFormat.Deeplx, "http://localhost:1188/translate", relay: true).Kind);
    }

    [Fact]
    public void ThePlaceholderFollowsTheFormat()
    {
        Assert.Equal("https://host/translate?token={apiKey}", EndpointFormatCheck.Placeholder(ApiFormat.Deeplx));
        Assert.Equal("https://api.example.com/translate", EndpointFormatCheck.Placeholder(ApiFormat.Custom));
        Assert.Equal(AppSettings.DefaultBaseUrl, EndpointFormatCheck.Placeholder(ApiFormat.OpenAi));
    }

    [Fact]
    public void OnlyTheOpenAiFormatUsesChatModels()
    {
        Assert.True(EndpointFormatCheck.UsesChatModels(ApiFormat.OpenAi));
        Assert.False(EndpointFormatCheck.UsesChatModels(ApiFormat.Deeplx));
        Assert.False(EndpointFormatCheck.UsesChatModels(ApiFormat.Custom));
    }

    [Fact]
    public void EveryMessageKeyExistsInBothTables()
    {
        foreach (var key in new[] { "Settings_MismatchOpenAiRoot", "Settings_MismatchApiKey", "Settings_MismatchDeeplx",
                     "Settings_RestoreDefaultEndpoint", "Settings_DefaultEndpointFilled", "Settings_SourceLanguage", "Settings_SourceAuto", "Settings_SourceHelp" })
        {
            Assert.True(Localization.UiText.English.ContainsKey(key), key);
            Assert.True(Localization.UiText.SimplifiedChinese.ContainsKey(key), key);
        }
        Assert.Contains("{apiKey}", Localization.UiText.Translate("zh-CN", "Settings_MismatchApiKey"), StringComparison.Ordinal);
        Assert.Contains("{apiKey}", Localization.UiText.Translate("en", "Settings_MismatchApiKey"), StringComparison.Ordinal);
    }
}
