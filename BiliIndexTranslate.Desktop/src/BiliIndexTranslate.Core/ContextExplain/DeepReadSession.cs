using System.Text.RegularExpressions;
using BiliIndexTranslate.Core.Translation;

namespace BiliIndexTranslate.Core.ContextExplain;

/// <summary>A clickable word token inside the user's selected paragraph with exact UTF-16 offsets.</summary>
public sealed record DeepReadToken(int Index, string Text, int Start, int End);

public enum DeepReadStage
{
    Closed,
    PickingTarget,
    PreviewReady,
    InvalidTarget,
    Explaining,
    Explained,
    Failed,
}

/// <summary>
/// Pure, UI-independent state machine for the PopupWindow deep-read panel (R1 Batch 03).
/// Guarantees: opening deep-read and picking words/phrases are 100% local (zero network calls);
/// sending requires explicit confirmation; switching targets or closing deep-read drops stale results
/// without disturbing the main translation.
/// </summary>
public sealed partial class DeepReadController
{
    [GeneratedRegex(@"[^\s]+")]
    private static partial Regex NonSpaceTokenRegex();

    private readonly Action? _cancelUpstream;
    private long _nextRequestId;
    private int? _anchorTokenIndex;

    public DeepReadController(Action? cancelUpstream = null)
    {
        _cancelUpstream = cancelUpstream;
    }

    public DeepReadStage Stage { get; private set; } = DeepReadStage.Closed;
    public long SelectionId { get; private set; }
    public string Paragraph { get; private set; } = string.Empty;
    public IReadOnlyList<DeepReadToken> Tokens { get; private set; } = [];
    public ContextTargetSpan? PendingSpan { get; private set; }
    public ContextSelectionFailureReason ValidationFailure { get; private set; }
    public string? ValidationDetail { get; private set; }
    public ContextExplainResult? Result { get; private set; }
    public TranslationError? LastError { get; private set; }
    public int? ActiveEvidenceIndex { get; private set; }
    public long ActiveRequestId { get; private set; }

    public bool IsOpen => Stage != DeepReadStage.Closed;

    /// <summary>Tokenizes a paragraph into clickable non-whitespace runs with trimmed punctuation bounds.</summary>
    public static IReadOnlyList<DeepReadToken> Tokenize(string? paragraph)
    {
        if (string.IsNullOrWhiteSpace(paragraph)) return [];
        var list = new List<DeepReadToken>();
        foreach (Match m in NonSpaceTokenRegex().Matches(paragraph))
        {
            var start = m.Index;
            var end = m.Index + m.Length;
            while (start < end && IsEdgePunctuation(paragraph[start])) start++;
            while (end > start && IsEdgePunctuation(paragraph[end - 1])) end--;
            if (end <= start)
            {
                start = m.Index;
                end = m.Index + m.Length;
            }
            list.Add(new DeepReadToken(list.Count, paragraph[start..end], start, end));
        }
        return list;
    }

    /// <summary>Opens deep-read locally for the current selection. Never performs a network request.</summary>
    public void Open(long selectionId, string paragraph)
    {
        _cancelUpstream?.Invoke();
        SelectionId = selectionId;
        Paragraph = paragraph ?? string.Empty;
        Tokens = Tokenize(Paragraph);
        _anchorTokenIndex = null;
        PendingSpan = null;
        ValidationFailure = ContextSelectionFailureReason.None;
        ValidationDetail = null;
        Result = null;
        LastError = null;
        ActiveEvidenceIndex = null;
        ActiveRequestId = 0;
        Stage = DeepReadStage.PickingTarget;
    }

    /// <summary>
    /// Selects a word token locally. Clicking a single token picks that word; passing <paramref name="extendRange"/>
    /// (or clicking a second token in the same sentence while already holding an anchor) selects the continuous phrase
    /// spanning both tokens (e.g., clicking "put" then extending to "off" yields "put off" at [9, 16)).
    /// </summary>
    public ContextExtractionResult SelectToken(int tokenIndex, bool extendRange = false)
    {
        if (!IsOpen || tokenIndex < 0 || tokenIndex >= Tokens.Count)
            return ContextExtractionResult.Fail(ContextSelectionFailureReason.OutOfBounds, "Token index out of range.");

        int startOffset;
        int endOffset;
        if (extendRange && _anchorTokenIndex is { } anchor && anchor >= 0 && anchor < Tokens.Count)
        {
            var lo = Math.Min(anchor, tokenIndex);
            var hi = Math.Max(anchor, tokenIndex);
            startOffset = Tokens[lo].Start;
            endOffset = Tokens[hi].End;
        }
        else
        {
            _anchorTokenIndex = tokenIndex;
            startOffset = Tokens[tokenIndex].Start;
            endOffset = Tokens[tokenIndex].End;
        }

        return PickSpan(startOffset, endOffset);
    }

    /// <summary>Selects an explicit UTF-16 [startOffset, endOffset) range inside <see cref="Paragraph"/> locally.</summary>
    public ContextExtractionResult PickSpan(int startOffset, int endOffset)
    {
        if (!IsOpen)
            return ContextExtractionResult.Fail(ContextSelectionFailureReason.EmptySelection, "Deep-read is closed.");

        // Changing target cancels any in-flight explanation for the previous target.
        if (Stage == DeepReadStage.Explaining)
            _cancelUpstream?.Invoke();

        ActiveRequestId = 0;
        Result = null;
        LastError = null;
        ActiveEvidenceIndex = null;

        var extracted = ContextSentenceExtractor.ExtractFromParagraph(Paragraph, startOffset, endOffset);
        if (extracted.IsValid && extracted.Span is not null)
        {
            PendingSpan = extracted.Span;
            ValidationFailure = ContextSelectionFailureReason.None;
            ValidationDetail = null;
            Stage = DeepReadStage.PreviewReady;
        }
        else
        {
            PendingSpan = null;
            ValidationFailure = extracted.FailureReason;
            ValidationDetail = extracted.Detail;
            Stage = DeepReadStage.InvalidTarget;
        }

        return extracted;
    }

    /// <summary>Explicit user confirmation to send ONLY <see cref="PendingSpan"/> to the upstream model.</summary>
    public async Task<ContextExplainResult?> ConfirmExplainAsync(
        Func<long, long, ContextTargetSpan, ContextExplainRequest> buildRequest,
        Func<ContextExplainRequest, CancellationToken, Task<ContextExplainResult?>> execute,
        CancellationToken ct = default)
    {
        if (ct.IsCancellationRequested || PendingSpan is null || Stage is not (DeepReadStage.PreviewReady or DeepReadStage.Failed))
            return null;

        var selectionId = SelectionId;
        var span = PendingSpan;
        var requestId = ++_nextRequestId;
        ActiveRequestId = requestId;
        LastError = null;
        Result = null;
        ActiveEvidenceIndex = null;
        Stage = DeepReadStage.Explaining;

        bool StillCurrent() => Stage == DeepReadStage.Explaining && SelectionId == selectionId && ActiveRequestId == requestId;
        try
        {
            // The factory supplies service settings, never the scope of consent. This panel has
            // no glossary opt-in. Do not let a settings change expand the previewed payload.
            var request = buildRequest(selectionId, requestId, span) with
            {
                SelectionId = selectionId,
                RequestId = requestId,
                Span = span,
                GlossaryText = null,
                IncludeGlossary = false,
            };
            if (!StillCurrent() || ct.IsCancellationRequested)
                return null;

            // Resume on the owning UI context so Close/SelectToken cannot interleave with publication.
            var result = await execute(request, ct).ConfigureAwait(true);
            if (!StillCurrent() || ct.IsCancellationRequested || result is null
                || result.SelectionId != selectionId || result.RequestId != requestId || result.Span != span)
                return null;

            Result = result;
            ActiveEvidenceIndex = result.Answer.Evidence.Count > 0 ? 0 : null;
            Stage = DeepReadStage.Explained;
            return result;
        }
        catch (OperationCanceledException)
        {
            return null;
        }
        catch (TranslationException ex)
        {
            if (StillCurrent() && !ct.IsCancellationRequested && ex.Error.Kind != TranslationErrorKind.Cancelled)
            {
                LastError = ex.Error;
                Stage = DeepReadStage.Failed;
            }
            return null;
        }
        finally
        {
            // A declined, cancelled or unusable reply must not strand Send in the busy state.
            // Never reset a replacement preview/request and never retry without another click.
            if (StillCurrent())
                Stage = DeepReadStage.PreviewReady;
        }
    }

    public void ToggleEvidenceHighlight(int index)
    {
        if (Result is null || index < 0 || index >= Result.Answer.Evidence.Count) return;
        ActiveEvidenceIndex = ActiveEvidenceIndex == index ? null : index;
    }

    /// <summary>Closes deep-read and cancels any in-flight request without affecting the main translation.</summary>
    public void Close()
    {
        _cancelUpstream?.Invoke();
        Stage = DeepReadStage.Closed;
        Paragraph = string.Empty;
        Tokens = [];
        _anchorTokenIndex = null;
        PendingSpan = null;
        ValidationFailure = ContextSelectionFailureReason.None;
        ValidationDetail = null;
        Result = null;
        LastError = null;
        ActiveEvidenceIndex = null;
        ActiveRequestId = 0;
    }

    private static bool IsEdgePunctuation(char c)
        => c is '.' or ',' or ';' or ':' or '!' or '?' or '"' or '\'' or '“' or '”' or '‘' or '’' or '(' or ')' or '[' or ']' or '—' or '–' or '。' or '，' or '！' or '？' or '；' or '：';
}
