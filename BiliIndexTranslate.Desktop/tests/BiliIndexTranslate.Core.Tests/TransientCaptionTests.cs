using BiliIndexTranslate.Core.Localization;
using Xunit;

namespace BiliIndexTranslate.Core.Tests;

public class TransientCaptionTests
{
    [Fact]
    public void Starts_empty_and_not_flashing()
    {
        var state = new TransientCaption();
        Assert.Equal(string.Empty, state.Current);
        Assert.False(state.IsFlashing);
    }

    [Fact]
    public void Flash_replaces_base_and_expire_restores_it()
    {
        var state = new TransientCaption();
        state.SetBase("cached · relay");

        var gen = state.Flash("Copied");
        Assert.True(state.IsFlashing);
        Assert.Equal("Copied", state.Current);

        Assert.True(state.Expire(gen));
        Assert.False(state.IsFlashing);
        Assert.Equal("cached · relay", state.Current);
        Assert.False(state.Expire(gen));
    }

    [Fact]
    public void Second_flash_invalidates_first_timer_and_still_restores_original_base()
    {
        var state = new TransientCaption();
        state.SetBase("direct");

        var first = state.Flash("First message");
        var second = state.Flash("Second message");

        // The first timer firing late must not clear the second message or wipe the base.
        Assert.False(state.Expire(first));
        Assert.True(state.IsFlashing);
        Assert.Equal("Second message", state.Current);

        Assert.True(state.Expire(second));
        Assert.False(state.IsFlashing);
        Assert.Equal("direct", state.Current);
    }

    [Fact]
    public void SetBase_during_flash_cancels_flash_and_ignores_stale_expiry()
    {
        var state = new TransientCaption();
        state.SetBase("old caption");

        var gen = state.Flash("Saved to vocabulary");
        Assert.Equal("new caption", state.SetBase("new caption"));
        Assert.False(state.IsFlashing);

        Assert.False(state.Expire(gen));
        Assert.Equal("new caption", state.Current);
    }

    [Fact]
    public void ClearFlash_restores_base_and_ignores_stale_expiry()
    {
        var state = new TransientCaption();
        state.SetBase("9B · direct");

        var gen = state.Flash("No Japanese voice is installed");
        Assert.True(state.ClearFlash());
        Assert.False(state.IsFlashing);
        Assert.Equal("9B · direct", state.Current);
        Assert.False(state.ClearFlash());

        Assert.False(state.Expire(gen));
        Assert.Equal("9B · direct", state.Current);
    }
}
