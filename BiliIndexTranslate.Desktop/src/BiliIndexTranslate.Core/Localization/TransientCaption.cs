namespace BiliIndexTranslate.Core.Localization;

/// <summary>
/// Tracks a card's steady base caption alongside a temporary flash message.
/// Each state change bumps a generation counter so an older timer tick can never overwrite
/// a newer flash message or a base caption set by a later card state.
/// </summary>
public sealed class TransientCaption
{
    private string _baseText = string.Empty;
    private string? _flashText;
    private int _generation;

    /// <summary>The text currently shown: the active flash message, or the base caption.</summary>
    public string Current => _flashText ?? _baseText;

    /// <summary>True while a temporary flash message is replacing the base caption.</summary>
    public bool IsFlashing => _flashText is not null;

    /// <summary>Sets the steady base caption and cancels any flash in progress.</summary>
    public string SetBase(string? text)
    {
        _baseText = text ?? string.Empty;
        _flashText = null;
        _generation++;
        return _baseText;
    }

    /// <summary>
    /// Temporarily replaces the base caption with <paramref name="message"/> and returns the
    /// generation token that must match when its timer expires.
    /// </summary>
    public int Flash(string? message)
    {
        _flashText = message ?? string.Empty;
        return ++_generation;
    }

    /// <summary>
    /// Restores the base caption if <paramref name="generation"/> is still the active flash.
    /// Returns true when the displayed text reverted to the base caption.
    /// </summary>
    public bool Expire(int generation)
    {
        if (_flashText is null || generation != _generation) return false;
        _flashText = null;
        return true;
    }

    /// <summary>Cancels any active flash immediately and restores the base caption.</summary>
    public bool ClearFlash()
    {
        if (_flashText is null) return false;
        _flashText = null;
        _generation++;
        return true;
    }
}
