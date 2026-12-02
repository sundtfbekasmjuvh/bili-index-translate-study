namespace BiliIndexTranslate.Core.Settings;

/// <summary>One choice of the Source language setting: the two-letter code that is stored, its English name (used in prompts) and its Chinese name.</summary>
public sealed record SourceLanguage(string Code, string EnglishName, string ChineseName)
{
    /// <summary>The label of the choice in the Settings window: English only in the English interface, Chinese and English in the Chinese one.</summary>
    public string Label(bool chinese) => chinese ? $"{ChineseName}  ·  {EnglishName}" : EnglishName;
}

/// <summary>
/// The languages the Settings window offers as the source language, besides "auto". The codes are two letters
/// because DeepL's <c>source_lang</c> only accepts those ("ja" becomes "JA", while "ja-JP" would become an invalid "JA-JP"),
/// and <c>SpeechLanguage</c> maps each of them to a voice. A value in settings.json that is not listed here stays as it is.
/// </summary>
public static class SourceLanguages
{
    public const string Auto = "auto";

    public static readonly IReadOnlyList<SourceLanguage> All =
    [
        new("en", "English", "英语"),
        new("ja", "Japanese", "日语"),
        new("ko", "Korean", "韩语"),
        new("zh", "Chinese", "中文"),
        new("es", "Spanish", "西班牙语"),
        new("fr", "French", "法语"),
        new("de", "German", "德语"),
        new("it", "Italian", "意大利语"),
        new("pt", "Portuguese", "葡萄牙语"),
        new("ru", "Russian", "俄语"),
    ];

    public static bool IsAuto(string? value) => string.IsNullOrWhiteSpace(value) || value.Trim().Equals(Auto, StringComparison.OrdinalIgnoreCase);

    /// <summary>The listed language with exactly this code (case-sensitive, so "JA" is kept as typed), or null.</summary>
    public static SourceLanguage? Find(string? code) => All.FirstOrDefault(l => string.Equals(l.Code, code, StringComparison.Ordinal));

    /// <summary>How Chinese prompts name the source language: the Chinese name when the value is a listed code, otherwise the value as it is.</summary>
    public static string ChinesePromptName(string value)
    {
        var trimmed = value.Trim();
        return All.FirstOrDefault(l => l.Code.Equals(trimmed, StringComparison.OrdinalIgnoreCase))?.ChineseName ?? trimmed;
    }

    /// <summary>How the prompts name the source language: the English name when the value is a listed code, otherwise the value as it is.</summary>
    public static string PromptName(string value)
    {
        var trimmed = value.Trim();
        return All.FirstOrDefault(l => l.Code.Equals(trimmed, StringComparison.OrdinalIgnoreCase))?.EnglishName ?? trimmed;
    }
}
