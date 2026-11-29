using System.Runtime.CompilerServices;
using System.Text.Json.Nodes;
using FlaUI.Core.AutomationElements;
using FlaUI.Core.Tools;
using Xunit;
using Xunit.Abstractions;

namespace BiliIndexTranslate.App.UiTests;

/// <summary>
/// The app's own windows (Settings, Welcome), opened and closed through their buttons. The windows are found with Win32
/// (visible top-level windows of the app process, by title) and read with <c>Automation.FromHandle</c>, like the card.
/// English UI (see <see cref="UiSession"/>), so titles and button names are the English <c>UiText</c> strings.
/// </summary>
public class WindowTests
{
    private const string SettingsTitle = "Settings";             // UiText Settings_Title: "Bili Index Translate — Settings"
    private const string StartReadingButton = "Start reading";   // UiText Welcome_Start (no AutomationId in WelcomeWindow.xaml)
    private static readonly TimeSpan WindowTimeout = TimeSpan.FromSeconds(10);

    private readonly ITestOutputHelper _output;

    public WindowTests(ITestOutputHelper output) => _output = output;

    [Fact]
    public void Open_settings_from_the_error_card_and_cancel_leaves_the_settings_file_unchanged()
    {
        using var ui = new UiSession(Name(), failWithStatus: 412);
        ui.Guard(() =>
        {
            var file = Path.Combine(ui.DataDir, "settings.json");

            ui.SelectAll();
            var error = ui.WaitForError();
            _output.WriteLine("step 1: error card shown: " + error);

            var before = File.ReadAllBytes(file);
            _output.WriteLine($"step 2: settings.json read before ({before.Length} bytes)");

            var open = ui.FindInApp("OpenSettingsButton") ?? throw new InvalidOperationException("OpenSettingsButton not found on the error card");
            open.AsButton().Invoke();
            _output.WriteLine("step 3: invoked 'Open settings'");

            var settings = WaitForWindow(ui, h => Win32.Title(h).Contains(SettingsTitle, StringComparison.Ordinal));
            _output.WriteLine("step 4: Settings window found, title '" + Win32.Title(settings) + "'");

            var cancel = ui.Automation.FromHandle(settings).FindFirstDescendant(ui.Automation.ConditionFactory.ByAutomationId("CancelButton"))
                         ?? throw new InvalidOperationException("CancelButton not found in the Settings window");
            cancel.AsButton().Invoke();
            _output.WriteLine("step 5: invoked Cancel");

            Assert.True(WaitForGone(ui, settings), "Settings window still open after Cancel");
            _output.WriteLine("step 6: Settings window is gone");

            var after = File.ReadAllBytes(file);
            Assert.True(before.AsSpan().SequenceEqual(after), $"settings.json changed ({before.Length} -> {after.Length} bytes)");
            _output.WriteLine("step 7: settings.json is byte for byte the same");
        });
    }

    /// <summary>
    /// Chinese UI, endpoint on a local port nobody listens on: "Save and test" shows the refusal in Chinese, names the
    /// endpoint as the target, and the long status text neither pushes a button out of the window nor overlaps "Cancel".
    /// </summary>
    [Fact]
    public void Chinese_settings_test_of_a_refused_endpoint_shows_a_localized_error_and_keeps_the_buttons_whole()
    {
        var deadPort = UnusedLocalPort();
        using var ui = new UiSession(Name(), customizeSettings: s =>
        {
            s.UiLanguage = "zh-CN";
            s.BaseUrl = $"http://127.0.0.1:{deadPort}/v1"; // http is accepted for a local address
            s.UseRelay = false;
        });
        ui.Guard(() =>
        {
            // The translation fails (nothing listens on the port), which shows the error card with "Open settings".
            ui.SelectAll();
            var error = ui.WaitForError();
            _output.WriteLine("step 1: error card shown: " + error);

            var open = ui.FindInApp("OpenSettingsButton") ?? throw new InvalidOperationException("OpenSettingsButton not found on the error card");
            open.AsButton().Invoke();
            var settings = WaitForWindow(ui, h => HasAutomationId(ui, h, "SaveTestButton"));
            _output.WriteLine("step 2: Settings window found, title '" + Win32.Title(settings) + "'");

            var window = ui.Automation.FromHandle(settings);
            var cf = ui.Automation.ConditionFactory;
            window.FindFirstDescendant(cf.ByAutomationId("SaveTestButton"))!.AsButton().Invoke();
            _output.WriteLine("step 3: invoked Save and test");

            string status = string.Empty;
            var shown = Retry.WhileFalse(
                () => (status = window.FindFirstDescendant(cf.ByAutomationId("StatusText"))?.Name ?? string.Empty).Contains("连接被拒绝", StringComparison.Ordinal),
                TimeSpan.FromSeconds(25), TimeSpan.FromMilliseconds(200));
            Assert.True(shown.Success, "the status text never showed the Chinese refusal; last text: '" + status + "'");
            _output.WriteLine("step 4: status text: " + status);
            Assert.Contains("接口地址", status);
            Assert.Contains("127.0.0.1:" + deadPort, status);
            Assert.DoesNotContain("Connection", status, StringComparison.Ordinal);

            var statusRect = window.FindFirstDescendant(cf.ByAutomationId("StatusText"))!.BoundingRectangle;
            var cancelRect = window.FindFirstDescendant(cf.ByAutomationId("CancelButton"))!.BoundingRectangle;
            var saveRect = window.FindFirstDescendant(cf.ByAutomationId("SaveButton"))!.BoundingRectangle;
            var saveTestRect = window.FindFirstDescendant(cf.ByAutomationId("SaveTestButton"))!.BoundingRectangle;
            var windowRect = window.BoundingRectangle;
            _output.WriteLine($"step 5: window {windowRect}, status {statusRect}, cancel {cancelRect}, save {saveRect}, save and test {saveTestRect}");

            Assert.False(statusRect.IntersectsWith(cancelRect), $"the status text {statusRect} overlaps the Cancel button {cancelRect}");
            Assert.False(statusRect.IntersectsWith(saveRect), $"the status text {statusRect} overlaps the Save button {saveRect}");
            Assert.False(statusRect.IntersectsWith(saveTestRect), $"the status text {statusRect} overlaps the Save and test button {saveTestRect}");
            Assert.True(windowRect.Contains(cancelRect), $"the Cancel button {cancelRect} is not inside the window {windowRect}");
            Assert.True(windowRect.Contains(saveRect), $"the Save button {saveRect} is not inside the window {windowRect}");
            Assert.True(windowRect.Contains(saveTestRect), $"the Save and test button {saveTestRect} is not inside the window {windowRect}");
            _output.WriteLine("step 6: status text overlaps no button, all three buttons are inside the window");
        });
    }

    [Fact]
    public void Welcome_window_opens_on_first_run_and_start_reading_saves_onboarding_completed()
    {
        using var ui = new UiSession(Name(), onboardingCompleted: false);
        ui.Guard(() =>
        {
            var file = Path.Combine(ui.DataDir, "settings.json");
            Assert.False(ReadOnboardingCompleted(file), "the session should have written onboardingCompleted = false");

            var welcome = WaitForWindow(ui, h => HasButton(ui, h, StartReadingButton));
            _output.WriteLine("step 1: Welcome window found (window with a '" + StartReadingButton + "' button), title '" + Win32.Title(welcome) + "'");

            var start = ui.Automation.FromHandle(welcome).FindFirstDescendant(ui.Automation.ConditionFactory.ByName(StartReadingButton))
                        ?? throw new InvalidOperationException("'" + StartReadingButton + "' button not found");
            start.AsButton().Invoke();
            _output.WriteLine("step 2: invoked '" + StartReadingButton + "'");

            Assert.True(WaitForGone(ui, welcome), "Welcome window still open after Start reading");
            _output.WriteLine("step 3: Welcome window is gone");

            var saved = Retry.WhileFalse(() => ReadOnboardingCompleted(file), TimeSpan.FromSeconds(5), TimeSpan.FromMilliseconds(100));
            Assert.True(saved.Success, "settings.json does not have onboardingCompleted = true within 5 s");
            _output.WriteLine("step 4: settings.json has onboardingCompleted = true");
        });
    }

    // ---- helpers ------------------------------------------------------------------------------

    private static IntPtr WaitForWindow(UiSession ui, Func<IntPtr, bool> match)
    {
        var found = IntPtr.Zero;
        var result = Retry.WhileFalse(() =>
        {
            foreach (var h in Win32.TopLevelWindows(ui.AppProcess.Id, visibleOnly: true))
            {
                if (!Safe(() => match(h))) continue;
                found = h;
                return true;
            }
            return false;
        }, WindowTimeout, TimeSpan.FromMilliseconds(200));
        if (!result.Success) throw new TimeoutException($"no matching app window within {WindowTimeout.TotalSeconds:F0} s; visible app windows: "
            + string.Join(" | ", Win32.TopLevelWindows(ui.AppProcess.Id, visibleOnly: true).Select(Win32.Title)));
        return found;
    }

    private static bool WaitForGone(UiSession ui, IntPtr hwnd)
        => Retry.WhileTrue(() => Win32.TopLevelWindows(ui.AppProcess.Id, visibleOnly: true).Contains(hwnd), WindowTimeout, TimeSpan.FromMilliseconds(100)).Success;

    private static bool HasAutomationId(UiSession ui, IntPtr hwnd, string id)
        => ui.Automation.FromHandle(hwnd).FindFirstDescendant(ui.Automation.ConditionFactory.ByAutomationId(id)) is not null;

    /// <summary>A loopback port that nothing listens on (found by binding and releasing it).</summary>
    private static int UnusedLocalPort()
    {
        var listener = new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback, 0);
        listener.Start();
        try { return ((System.Net.IPEndPoint)listener.LocalEndpoint).Port; }
        finally { listener.Stop(); }
    }

    private static bool HasButton(UiSession ui, IntPtr hwnd, string name)
        => ui.Automation.FromHandle(hwnd).FindFirstDescendant(ui.Automation.ConditionFactory.ByName(name)) is not null;

    private static bool Safe(Func<bool> f)
    {
        try { return f(); }
        catch (Exception) { return false; } // the window can vanish while it is read
    }

    /// <summary>Reads only the one property (the file also holds the encrypted key); false when the file is unreadable at that moment.</summary>
    private static bool ReadOnboardingCompleted(string file)
    {
        try
        {
            var node = JsonNode.Parse(File.ReadAllText(file))!.AsObject();
            foreach (var kv in node)
                if (string.Equals(kv.Key, "onboardingCompleted", StringComparison.OrdinalIgnoreCase))
                    return kv.Value?.GetValue<bool>() ?? false;
            return false;
        }
        catch (Exception) { return false; }
    }

    private static string Name([CallerMemberName] string name = "") => name;
}
