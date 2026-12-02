using BiliIndexTranslate.Core.Ocr;
using BiliIndexTranslate.Core.Settings;
using BiliIndexTranslate.Core.Translation;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage.Streams;

namespace BiliIndexTranslate.App.Ocr;

internal enum OcrFailure
{
    None,
    /// <summary>The data URL could not be decoded into an image.</summary>
    InvalidImage,
    /// <summary>No OCR engine could be created: none of the profile languages has an OCR language pack.</summary>
    EngineUnavailable,
    /// <summary>The engine ran but found no text.</summary>
    NoText,
    /// <summary>Unexpected exception; <see cref="OcrOutcome.Detail"/> holds the exception type name only.</summary>
    Error,
}

/// <summary>
/// Recognized text or the reason there is none. The text itself never goes to a log. <see cref="EngineLanguage"/> is the
/// language tag of the engine that was used; <see cref="SourceLanguageMissing"/> is true when an explicit Source language
/// was set but no OCR language pack for it is installed, so the profile-language engine was used instead.
/// </summary>
internal sealed record OcrOutcome(string Text, OcrFailure Failure, string? Detail = null, string? EngineLanguage = null, bool SourceLanguageMissing = false)
{
    public bool IsSuccess => Failure == OcrFailure.None;
}

/// <summary>
/// Offline text recognition with the Windows.Media.Ocr engine. The screenshot stays in memory: PNG data URL,
/// decoded to a <see cref="SoftwareBitmap"/>, recognized, disposed. Nothing is written to disk or sent anywhere.
/// </summary>
internal static class WindowsOcr
{
    public static async Task<OcrOutcome> RecognizeAsync(string pngDataUrl, string? sourceLanguage, CancellationToken ct)
    {
        try
        {
            ct.ThrowIfCancellationRequested();
            var bytes = DecodeDataUrl(pngDataUrl);
            if (bytes is null) return new OcrOutcome(string.Empty, OcrFailure.InvalidImage, "data URL");

            var engine = CreateEngine(sourceLanguage, out var missing);
            if (engine is null) return new OcrOutcome(string.Empty, OcrFailure.EngineUnavailable, null, null, missing);
            var engineLanguage = engine.RecognizerLanguage?.LanguageTag;

            SoftwareBitmap bitmap;
            try
            {
                bitmap = await DecodeBitmapAsync(bytes, ct).ConfigureAwait(false);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                return new OcrOutcome(string.Empty, OcrFailure.InvalidImage, ex.GetType().Name);
            }

            using (bitmap)
            {
                ct.ThrowIfCancellationRequested();
                var result = await engine.RecognizeAsync(bitmap).AsTask(ct).ConfigureAwait(false);
                var text = OcrText.Join(result.Lines.Select(LineText));
                return text.Length == 0
                    ? new OcrOutcome(string.Empty, OcrFailure.NoText, null, engineLanguage, missing)
                    : new OcrOutcome(text, OcrFailure.None, null, engineLanguage, missing);
            }
        }
        catch (OperationCanceledException)
        {
            throw;
        }
        catch (Exception ex)
        {
            return new OcrOutcome(string.Empty, OcrFailure.Error, ex.GetType().Name);
        }
    }

    /// <summary>
    /// With an explicit Source language, the engine for that language if its OCR pack is installed; otherwise (or for "auto")
    /// the engine for the user's profile languages. <paramref name="missing"/> is true when a language was asked for and not found.
    /// </summary>
    private static OcrEngine? CreateEngine(string? sourceLanguage, out bool missing)
    {
        missing = false;
        if (!SourceLanguages.IsAuto(sourceLanguage))
        {
            try
            {
                var tags = OcrEngine.AvailableRecognizerLanguages.Select(l => l.LanguageTag).ToList();
                var tag = OcrLanguageChoice.Choose(tags, sourceLanguage);
                if (tag is not null)
                {
                    var language = new Windows.Globalization.Language(tag);
                    if (OcrEngine.IsLanguageSupported(language))
                    {
                        var chosen = OcrEngine.TryCreateFromLanguage(language);
                        if (chosen is not null) return chosen;
                    }
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                // A malformed tag or a platform error: fall back to the profile languages below.
            }
            missing = true;
        }
        return OcrEngine.TryCreateFromUserProfileLanguages();
    }

    /// <summary>
    /// For Chinese and Japanese the engine puts a space between recognized words, so a line is rebuilt from its
    /// words with the same CJK-aware joining used between lines.
    /// </summary>
    private static string LineText(OcrLine line)
    {
        if (line.Words.Count == 0) return line.Text;
        return OcrText.JoinWords(line.Words.Select(w => w.Text));
    }

    private static async Task<SoftwareBitmap> DecodeBitmapAsync(byte[] bytes, CancellationToken ct)
    {
        using var stream = new InMemoryRandomAccessStream();
        using (var writer = new DataWriter(stream))
        {
            writer.WriteBytes(bytes);
            await writer.StoreAsync().AsTask(ct).ConfigureAwait(false);
            writer.DetachStream();
        }
        stream.Seek(0);

        var decoder = await BitmapDecoder.CreateAsync(stream).AsTask(ct).ConfigureAwait(false);
        var maxDim = (double)OcrEngine.MaxImageDimension;
        double width = decoder.PixelWidth, height = decoder.PixelHeight;

        if (width <= maxDim && height <= maxDim)
        {
            return await decoder.GetSoftwareBitmapAsync(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Premultiplied)
                .AsTask(ct).ConfigureAwait(false);
        }

        // Larger than the engine accepts: shrink in proportion so the longer edge fits.
        var scale = maxDim / Math.Max(width, height);
        var transform = new BitmapTransform
        {
            ScaledWidth = (uint)Math.Max(1, Math.Floor(width * scale)),
            ScaledHeight = (uint)Math.Max(1, Math.Floor(height * scale)),
            InterpolationMode = BitmapInterpolationMode.Fant,
        };
        return await decoder.GetSoftwareBitmapAsync(
                BitmapPixelFormat.Bgra8,
                BitmapAlphaMode.Premultiplied,
                transform,
                ExifOrientationMode.IgnoreExifOrientation,
                ColorManagementMode.DoNotColorManage)
            .AsTask(ct).ConfigureAwait(false);
    }

    private static byte[]? DecodeDataUrl(string dataUrl)
    {
        if (string.IsNullOrEmpty(dataUrl)) return null;
        var comma = dataUrl.IndexOf(',');
        if (comma < 0 || !dataUrl.StartsWith("data:", StringComparison.OrdinalIgnoreCase)) return null;
        try { return Convert.FromBase64String(dataUrl[(comma + 1)..]); }
        catch (FormatException) { return null; }
    }
}
