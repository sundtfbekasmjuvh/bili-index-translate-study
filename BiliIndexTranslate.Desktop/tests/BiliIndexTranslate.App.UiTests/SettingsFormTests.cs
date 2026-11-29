using System.Runtime.CompilerServices;
using System.Text.Json.Nodes;
using FlaUI.Core.AutomationElements;
using FlaUI.Core.Tools;
using Xunit;
using Xunit.Abstractions;

namespace BiliIndexTranslate.App.UiTests;

/// <summary>
/// The Settings window's form: the source language list, the API format rules (greyed controls, the mismatch note) and
/// "Restore default endpoint". The window is opened like in <see cref="WindowTests"/> (the error card's "Open settings"
/// button) and read with <c>Automation.FromHandle</c>. English UI (see <see cref="UiSession"/>), so item names are the
/// English <c>UiText</c> strings.
/// </summary>
public class SettingsFormTests
{
    private const string AutoDetect = "Auto-detect";                       // UiText Settings_SourceAuto
    private const string OpenAiFormat = "OpenAI-compatible (/chat/completions)"; // UiText Settings_FormatOpenAi
    private const string DeeplxFormat = "DeepLX-compatible (/translate)";  // UiText Settings_FormatDeeplx
    private const string DefaultBaseUrl = "https://index-translate.bilibili.com/v1"; // AppSettings.DefaultBaseUrl
    private static readonly TimeSpan WindowTimeout = TimeSpan.FromSeconds(10);

    private readonly ITestOutputHelper _output;

    public SettingsFormTests(ITestOutputHelper output) => _output = output;

    [Fact]
    public void Source_language_starts_as_auto_detect_and_saving_japanese_writes_ja_to_the_settings_file()
    {
        using var ui = new UiSession(Name(), failWithStatus: 412);
        ui.Guard(() =>
        {
            var file = Path.Combine(ui.DataDir, "settings.json");
            var window = OpenSettings(ui);
            _output.WriteLine("step 1: Settings window open");

            var source = Find(ui, window, "SourceLanguageBox").AsComboBox();
            Assert.Equal(AutoDetect, source.SelectedItem?.Name);
            _output.WriteLine("step 2: source language shows '" + source.SelectedItem?.Name + "'");

            source.Select("Japanese");
            Assert.Equal("Japanese", source.SelectedItem?.Name);
            _output.WriteLine("step 3: selected Japanese");

            Find(ui, window, "SaveButton").AsButton().Invoke();
            var saved = Retry.WhileFalse(() => ReadString(file, "sourceLanguage") == "ja", TimeSpan.FromSeconds(10), TimeSpan.FromMilliseconds(200));
            Assert.True(saved.Success, "settings.json sourceLanguage is '" + ReadString(file, "sourceLanguage") + "', not 'ja', within 10 s");
            _output.WriteLine("step 4: settings.json has sourceLanguage = ja");
        });
    }

    [Fact]
    public void A_source_language_outside_the_list_is_shown_as_it_is_and_saved_unchanged()
    {
        using var ui = new UiSession(Name(), failWithStatus: 412, customizeSettings: s => s.SourceLanguage = "uk");
        ui.Guard(() =>
        {
            var file = Path.Combine(ui.DataDir, "settings.json");
            var window = OpenSettings(ui);

            var source = Find(ui, window, "SourceLanguageBox").AsComboBox();
            Assert.Equal("uk", source.SelectedItem?.Name);
            _output.WriteLine("step 1: the unlisted value 'uk' is the selected item");

            Find(ui, window, "SaveButton").AsButton().Invoke();
            Assert.True(WaitForGone(ui, window), "Settings window still open after Save");
            Assert.Equal("uk", ReadString(file, "sourceLanguage"));
            _output.WriteLine("step 2: settings.json still has sourceLanguage = uk");
        });
    }

    [Fact]
    public void Deeplx_greys_the_model_boxes_and_warns_about_an_openai_address_and_restore_default_fills_the_form_back_in()
    {
        using var ui = new UiSession(Name(), failWithStatus: 412);
        ui.Guard(() =>
        {
            var window = OpenSettings(ui);
            var format = Find(ui, window, "ApiFormatBox").AsComboBox();
            var endpoint = Find(ui, window, "EndpointBox");
            Assert.True(Find(ui, window, "ModelBox").IsEnabled, "the model box should be enabled with the OpenAI-compatible format");
            Assert.Null(FindOrNull(ui, window, "EndpointMismatchText"));
            _output.WriteLine("step 1: OpenAI-compatible format: model box enabled, no mismatch note");

            format.Select(DeeplxFormat);
            UiWait.WaitUntil(() => !Find(ui, window, "ModelBox").IsEnabled, "the model box greyed out");
            Assert.False(Find(ui, window, "VisionModelBox").IsEnabled, "the vision model box should be greyed out");
            Assert.False(Find(ui, window, "GlossaryBox").IsEnabled, "the glossary box should be greyed out");
            _output.WriteLine("step 2: DeepLX format: model, vision model and glossary boxes are greyed out");

            SetText(endpoint, "https://api.example.com/v1/chat/completions");
            var note = UiWait.WaitFor(() => FindOrNull(ui, window, "EndpointMismatchText"), "the mismatch note under the endpoint");
            _output.WriteLine("step 3: mismatch note: " + note.Name);
            Assert.Contains("OpenAI-compatible root", note.Name, StringComparison.Ordinal);

            // The note belongs to the DeepLX format: the same address is fine for OpenAI.
            format.Select(OpenAiFormat);
            UiWait.WaitUntil(() => FindOrNull(ui, window, "EndpointMismatchText") is null, "the note gone under the OpenAI-compatible format");
            format.Select(DeeplxFormat);
            UiWait.WaitFor(() => FindOrNull(ui, window, "EndpointMismatchText"), "the note back under DeepLX");

            Find(ui, window, "RestoreDefaultButton").AsButton().Invoke();
            UiWait.WaitUntil(() => TextOf(Find(ui, window, "EndpointBox")) == DefaultBaseUrl, "the endpoint box showing the default address");
            Assert.Equal(OpenAiFormat, format.SelectedItem?.Name);
            Assert.True(Find(ui, window, "ModelBox").IsEnabled, "the model box should be enabled again");
            Assert.Null(FindOrNull(ui, window, "EndpointMismatchText"));
            var status = Find(ui, window, "StatusText").Name;
            Assert.Contains("Default endpoint filled in", status, StringComparison.Ordinal);
            _output.WriteLine("step 4: restored: endpoint '" + DefaultBaseUrl + "', format '" + format.SelectedItem?.Name + "', status '" + status + "'");
        });
    }

    // ---- helpers ------------------------------------------------------------------------------

    /// <summary>Selects everything and fails the translation, then opens Settings from the error card.</summary>
    private static IntPtr OpenSettings(UiSession ui)
    {
        ui.SelectAll();
        ui.WaitForError();
        var open = ui.FindInApp("OpenSettingsButton") ?? throw new InvalidOperationException("OpenSettingsButton not found on the error card");
        open.AsButton().Invoke();
        return WaitForWindow(ui, h => HasAutomationId(ui, h, "SaveTestButton"));
    }

    private static AutomationElement Find(UiSession ui, IntPtr hwnd, string id)
        => ui.Automation.FromHandle(hwnd).FindFirstDescendant(ui.Automation.ConditionFactory.ByAutomationId(id))
           ?? throw new InvalidOperationException(id + " not found in the Settings window");

    private static AutomationElement? FindOrNull(UiSession ui, IntPtr hwnd, string id)
        => ui.Automation.FromHandle(hwnd).FindFirstDescendant(ui.Automation.ConditionFactory.ByAutomationId(id));

    private static void SetText(AutomationElement box, string text) => box.Patterns.Value.Pattern.SetValue(text);

    private static string TextOf(AutomationElement box) => box.Patterns.Value.Pattern.Value.Value;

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

    private static bool Safe(Func<bool> f)
    {
        try { return f(); }
        catch (Exception) { return false; } // the window can vanish while it is read
    }

    /// <summary>One top-level string property of settings.json (names compared without case); null when absent or the file is unreadable at that moment.</summary>
    private static string? ReadString(string file, string name)
    {
        try
        {
            var node = JsonNode.Parse(File.ReadAllText(file))!.AsObject();
            foreach (var kv in node)
                if (string.Equals(kv.Key, name, StringComparison.OrdinalIgnoreCase))
                    return kv.Value?.GetValue<string>();
            return null;
        }
        catch (Exception) { return null; }
    }

    private static string Name([CallerMemberName] string name = "") => name;
}
