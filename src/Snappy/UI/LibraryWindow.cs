using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Snappy.Audio;
using Snappy.Clips;
using Snappy.Core;
using Snappy.Library;
using Snappy.Input;
using Snappy.Platform;
using Snappy.Studio;
using Snappy.Video;

namespace Snappy.UI;

/// <summary>
/// The library window: a WebView2 page (wwwroot) talking to C# over a tiny JSON-RPC bridge.
/// Created on demand and fully disposed on close, so the Edge engine only uses memory while you're looking at it.
/// Locked down: only Snappy's own local pages load, every navigation elsewhere and every popup is blocked.
/// </summary>
public sealed class LibraryWindow : Form
{
    private const string AppHost = "app.snappy";
    private const string CacheHost = "cache.snappy";
    private const string MediaHost = "media.snappy";
    private const string LiveHost = "live.snappy";

    // The page may only ask to open these in the default browser.
    private static readonly string[] AllowedLinks =
    {
        "https://github.com/slashneck/Snappy", "https://ffmpeg.org/", "https://www.gyan.dev/ffmpeg/",
        "https://developer.microsoft.com/microsoft-edge/webview2", "https://github.com/dotnet/runtime", "https://opensource.org/license/",
        "https://www.gnu.org/licenses/",
        "https://www.nvidia.com/en-us/drivers/", "https://www.amd.com/en/support/download/drivers.html", // Snappy's driver tip
    };
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter() },
    };

    private readonly Recorder _recorder;
    private readonly UpdateService _updates;
    private readonly Action<AppSettings> _applySettings;
    private readonly WebView2 _web = new() { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.FromArgb(10, 10, 10) };
    private readonly LibraryService _library;
    private readonly System.Windows.Forms.Timer _statusTimer = new() { Interval = 1000 };
    private readonly CancellationTokenSource _closing = new();
    private readonly System.Windows.Forms.Timer _inputTimer = new() { Interval = 33 };
    private StudioPreview? _studioPreview;
    private CancellationTokenSource? _import;
    private CancellationTokenSource? _moveAll;
#if DEBUG
    private const bool IsDevBuild = true; // lets the page offer test shortcuts
#else
    private const bool IsDevBuild = false;
#endif
    private HotkeyListener? _snapHotkey;
    private string _lastInputState = "";
    private bool _ready;

    public LibraryWindow(Recorder recorder, Action<AppSettings> applySettings, Icon? icon, UpdateService updates)
    {
        _recorder = recorder;
        _updates = updates;
        _applySettings = applySettings;
        _library = new LibraryService(recorder.Settings.ClipsFolder, recorder.Settings.ExtraClipFolders);
        _projects = new ProjectStore(() => _library.Root);

        Text = !AppPaths.IsIsolatedTestRun ? "Snappy" : Environment.GetEnvironmentVariable("SNAPPY_DATA_DIR") is { Length: > 0 } ? "Automatic test, please ignore" : "Snappy Dev";
        if (icon != null) Icon = icon;
        // the page stops her animations while the window is minimized (closed, there is no page at all)
        Resize += (_, _) =>
        {
            bool minimized = WindowState == FormWindowState.Minimized;
            if (minimized == _minimized) return;
            _minimized = minimized;
            PostEvent("windowMinimized", minimized);
        };
        BackColor = Color.FromArgb(10, 10, 10);
        StartPosition = FormStartPosition.CenterScreen;
        MinimumSize = new Size(960, 640);
        Size = new Size(1360, 860);
        Controls.Add(_web);

        _library.Changed += () => PostEvent("libraryChanged", null);
        _recorder.ClipStarted += OnClipStarted;
        _recorder.ClipSaved += OnClipSaved;
        _recorder.ScreenshotSaved += OnScreenshotSaved;
        _recorder.MomentMarked += OnMomentMarked;
        _updates.Changed += OnUpdateChanged;
        _statusTimer.Tick += (_, _) => PostEvent("status", _recorder.GetStatus());
        _inputTimer.Tick += (_, _) => PushInputState();
        Load += async (_, _) => await InitAsync();
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        int on = 1;
        DwmSetWindowAttribute(Handle, 20 /* DWMWA_USE_IMMERSIVE_DARK_MODE */, ref on, sizeof(int));
        int caption = 0x000A0A0A; // COLORREF (BGR) of the app background
        DwmSetWindowAttribute(Handle, 35 /* DWMWA_CAPTION_COLOR */, ref caption, sizeof(int));
    }

    private async Task InitAsync()
    {
        try
        {
            string args = "--disable-background-networking --disable-component-update --disable-domain-reliability " +
                          "--disable-sync --no-pings --autoplay-policy=no-user-gesture-required " +
                          "--disable-features=msSmartScreenProtection,Translate,SpareRendererForSitePerProcess";
#if DEBUG
            // Development only: lets automated UI tests drive the page. Never compiled into Release builds.
            if (Environment.GetEnvironmentVariable("SNAPPY_CDP_PORT") is { Length: > 0 } cdpPort)
                args += $" --remote-debugging-address=127.0.0.1 --remote-debugging-port={cdpPort}";
#endif
            var options = new CoreWebView2EnvironmentOptions(args);
            var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(AppPaths.LocalDataDir, "webview"), options);
            await _web.EnsureCoreWebView2Async(env);
            var core = _web.CoreWebView2;

            var s = core.Settings;
            s.AreDefaultContextMenusEnabled = false;
            s.AreBrowserAcceleratorKeysEnabled = false;
            s.IsZoomControlEnabled = false;
            s.IsStatusBarEnabled = false;
            s.IsPasswordAutosaveEnabled = false;
            s.IsGeneralAutofillEnabled = false;
            s.IsSwipeNavigationEnabled = false;
            s.IsReputationCheckingRequired = false;
#if DEBUG
            s.AreDevToolsEnabled = true;
#else
            s.AreDevToolsEnabled = false;
#endif

            core.SetVirtualHostNameToFolderMapping(AppHost, AppPaths.WebRoot, CoreWebView2HostResourceAccessKind.DenyCors);
            MapLibraryHosts();
            core.SetVirtualHostNameToFolderMapping(MediaHost, StudioSetup.MediaDir, CoreWebView2HostResourceAccessKind.Allow);
            core.AddWebResourceRequestedFilter($"https://{LiveHost}/*", CoreWebView2WebResourceContext.Image);
            core.WebResourceRequested += OnLiveResource;
            _ = Task.Run(ClipMedia.PruneCache);

            core.NavigationStarting += (_, e) =>
            {
                if (!e.Uri.StartsWith($"https://{AppHost}/", StringComparison.OrdinalIgnoreCase)) e.Cancel = true;
            };
            core.NewWindowRequested += (_, e) => e.Handled = true;
            core.ContainsFullScreenElementChanged += (_, _) => SetFullscreen(core.ContainsFullScreenElement);
            core.WebMessageReceived += OnWebMessage;
            core.Navigate($"https://{AppHost}/index.html");
            _ready = true;
            _statusTimer.Start();
        }
        catch (Exception ex)
        {
            Log.Error("Library window failed to start", ex);
            MessageBox.Show(this, $"The library window couldn't start:\n{ex.Message}\n\nThe recorder keeps running in the tray.",
                "Snappy", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            Close();
        }
    }

    private void MapLibraryHosts()
    {
        var core = _web.CoreWebView2;
        core.ClearVirtualHostNameToFolderMapping(LibraryService.VideoHost);
        core.ClearVirtualHostNameToFolderMapping(LibraryService.ThumbHost);
        core.ClearVirtualHostNameToFolderMapping(CacheHost);
        core.SetVirtualHostNameToFolderMapping(LibraryService.VideoHost, _library.Root, CoreWebView2HostResourceAccessKind.Allow);
        core.SetVirtualHostNameToFolderMapping(LibraryService.ThumbHost, _library.Thumbnails.Directory, CoreWebView2HostResourceAccessKind.Allow);
        core.SetVirtualHostNameToFolderMapping(CacheHost, ClipMedia.CacheDir, CoreWebView2HostResourceAccessKind.Allow);
        MapExtraHosts();
    }

    private string _mappedExtras = "";
    private DesktopSnappy? _escape; // Snappy out on the desktop, during the event where she climbs out of the window
    private DesktopCanvas? _canvas;  // what she leaves on the desktop meanwhile
    private string? _letter;          // the letter she opened in Notepad, removed again afterwards
    private DesktopWindows.Cleared? _cleared; // the windows she cleared off the desktop
    private DesktopProgram? _deskProgram;      // the Program, out on the desktop with her

    /// <summary>Shows a real Windows notification from Snappy (the tray icon's), for her to send you a few.</summary>
    public Action<string, string>? Notify { get; set; }
    private Point? _windowHome;      // where this window was before she started shoving it around
    private System.Windows.Forms.Timer? _windowSlide;
    private readonly List<int> _mappedIndexes = new();

    /// <summary>Lets the page load videos from the extra clip folders that are connected right now.</summary>
    private void MapExtraHosts()
    {
        var core = _web.CoreWebView2;
        var extras = _library.ConnectedExtras();
        string key = string.Join('|', extras.Select(e => $"{e.Index}={e.Path}"));
        if (core == null || key == _mappedExtras) return;
        foreach (int old in _mappedIndexes)
            try { core.ClearVirtualHostNameToFolderMapping(LibraryService.HostFor(old)); } catch (ArgumentException) { }
        _mappedIndexes.Clear();
        foreach (var (index, path) in extras)
        {
            try
            {
                core.SetVirtualHostNameToFolderMapping(LibraryService.HostFor(index), path, CoreWebView2HostResourceAccessKind.Allow);
                _mappedIndexes.Add(index);
            }
            catch (Exception ex) { Log.Warn($"Couldn't make {path} reachable for the player: {ex.Message}"); }
        }
        _mappedExtras = key;
    }

    private void OnScreenshotSaved(string path) =>
        PostEvent("screenshotSaved", new { name = Path.GetFileName(path), folder = Path.GetFileName(Path.GetDirectoryName(path)) });

    private void OnMomentMarked() => PostEvent("momentMarked", null);

    private void OnUpdateChanged() => PostEvent("updateChanged", _updates.Status);

    private void OnClipStarted(string app) => PostEvent("clipSaving", new { app });

    private void OnClipSaved(Clips.ClipResult r) => PostEvent("clipSaved", new
    {
        r.Success,
        r.Error,
        r.AppName,
        r.DurationSeconds,
        id = r.FilePath != null && r.FilePath.StartsWith(_library.Root, StringComparison.OrdinalIgnoreCase) ? _library.RelativeId(r.FilePath) : null,
    });

    /// <summary>Tells the page something happened elsewhere, e.g. the golden pop-up showed up over a game.</summary>
    public void Announce(string name, object? data = null) => PostEvent(name, data);

    private DesktopCanvas Canvas() => _canvas ??= new DesktopCanvas(Screen.FromControl(this).WorkingArea);

    /// <summary>Slides this window to a spot on the screen, smoothly.</summary>
    private void SlideWindow(Point to, int ms, bool carry = false)
    {
        _windowSlide?.Dispose();
        if (WindowState == FormWindowState.Minimized) return;
        var from = Location;
        var clock = Stopwatch.StartNew();
        _windowSlide = new System.Windows.Forms.Timer { Interval = 15 };
        _windowSlide.Tick += (_, _) =>
        {
            double t = Math.Clamp(clock.ElapsedMilliseconds / (double)Math.Max(1, ms), 0, 1), e = t < 0.5 ? 2 * t * t : 1 - Math.Pow(-2 * t + 2, 2) / 2;
            var was = Location;
            Location = new Point((int)Math.Round(from.X + (to.X - from.X) * e), (int)Math.Round(from.Y + (to.Y - from.Y) * e));
            // she's pushing it, so she moves exactly as much as it does
            if (carry) _escape?.Nudge(Location.X - was.X, Location.Y - was.Y);
            if (t >= 1) { _windowSlide?.Stop(); }
        };
        _windowSlide.Start();
    }

    /// <summary>A point in the page (CSS pixels from the top left of the page, also outside it) on the screen.</summary>
    private PointF PageToScreen(double x, double y)
    {
        var origin = PageOrigin();
        double k = DeviceDpi / 96.0;
        return new PointF((float)(origin.X + x * k), (float)(origin.Y + y * k));
    }

    // Where the page's top left is on the screen. Minimized, Windows parks the window far off screen, so the last spot
    // it really had is used instead (Snappy out on the desktop stays put when you minimize her window).
    private Point _lastOrigin;
    private Point PageOrigin()
    {
        if (WindowState != FormWindowState.Minimized) _lastOrigin = _web.PointToScreen(Point.Empty);
        return _lastOrigin;
    }

    private void PostEvent(string name, object? data)
    {
        if (!_ready || IsDisposed) return;
        string payload = JsonSerializer.Serialize(new { @event = name, data }, Json);
        try
        {
            if (InvokeRequired) BeginInvoke(() => { if (!IsDisposed) _web.CoreWebView2?.PostWebMessageAsJson(payload); });
            else _web.CoreWebView2?.PostWebMessageAsJson(payload);
        }
        catch (ObjectDisposedException) { }
        catch (InvalidOperationException) { }
    }

    private async void OnWebMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        JsonNode? msg;
        try { msg = JsonNode.Parse(e.WebMessageAsJson); }
        catch { return; }
        var id = msg?["id"]?.GetValue<int>() ?? 0;
        string method = msg?["method"]?.GetValue<string>() ?? "";
        var p = msg?["params"] as JsonObject ?? new JsonObject();

        object? result = null;
        string? error = null;
        try
        {
            result = await Dispatch(method, p);
        }
        catch (Exception ex)
        {
            error = ex.Message;
            Log.Warn($"UI call {method} failed: {ex.Message}");
        }
        if (IsDisposed) return;
        _web.CoreWebView2?.PostWebMessageAsJson(JsonSerializer.Serialize(new { id, result, error }, Json));
    }

    private async Task<object?> Dispatch(string method, JsonObject p)
    {
        string Str(string key) => p[key]?.GetValue<string>() ?? "";
        double Num(string key) => p[key]?.GetValue<double>() ?? 0;
        bool Bool(string key) => p[key]?.GetValue<bool>() ?? false;

        switch (method)
        {
            case "app.init":
                return new
                {
                    library = await Task.Run(_library.Scan),
                    settings = _recorder.Settings,
                    status = _recorder.GetStatus(),
                    version = Application.ProductVersion.Split('+')[0],
                    update = _updates.Status,
                    userName = Environment.UserName, // Snappy signs her joke agreement with it; it never leaves the page
                    dev = IsDevBuild,
                };
            case "library.scan":
            {
                var lib = await Task.Run(_library.Scan);
                MapExtraHosts(); // a stick may have been plugged in since the last look
                return lib;
            }
            case "clip.moveToLocation":
            {
                var ids = p["ids"]!.AsArray().Select(x => x!.GetValue<string>()).ToList();
                int target = (int)Num("location");
                var (moved, error) = await Task.Run(() => _library.MoveToLocation(ids, target));
                return new { moved, error };
            }
            case "library.moveAll":
            {
                if (_moveAll != null) throw new InvalidOperationException("Clips are already being moved.");
                int target = (int)Num("location");
                var clips = _library.MainClips();
                long bytes = clips.Sum(c => c.Size);
                var extra = _library.ConnectedExtras().FirstOrDefault(e => e.Index == target);
                if (extra.Path == null) throw new InvalidOperationException("That folder isn't connected.");
                long free = LibraryService.FreeOn(extra.Path);
                if (bytes > free - (256L << 20))
                    throw new InvalidOperationException($"That needs {bytes / 1073741824.0:0.#} GB, but only {free / 1073741824.0:0.#} GB is free there.");
                _moveAll = CancellationTokenSource.CreateLinkedTokenSource(_closing.Token);
                var token = _moveAll.Token;
                _ = Task.Run(() =>
                {
                    int moved = 0;
                    string? error = null;
                    long done = 0, lastPost = 0;
                    foreach (var (id, size) in clips)
                    {
                        if (token.IsCancellationRequested) break;
                        var (n, err) = _library.MoveToLocation(new[] { id }, target);
                        moved += n;
                        done += size;
                        if (err != null) { error = err; break; }
                        if (Environment.TickCount64 - lastPost > 300)
                        {
                            lastPost = Environment.TickCount64;
                            PostEvent("moveAllProgress", new { moved, total = clips.Count, done, bytes });
                        }
                    }
                    _moveAll = null;
                    PostEvent("moveAllDone", new { moved, total = clips.Count, error, cancelled = token.IsCancellationRequested });
                });
                return new { total = clips.Count, bytes };
            }
            case "library.moveAllCancel":
                _moveAll?.Cancel();
                return true;
            case "settings.addClipFolder":
            {
                using var dlg = new FolderBrowserDialog { UseDescriptionForTitle = true, Description = "Pick a folder with clips, for example on a USB stick" };
                return dlg.ShowDialog(this) == DialogResult.OK ? dlg.SelectedPath : null;
            }

            case "clip.move":
                return _library.MoveClip(Str("id"), Str("folder"));
            case "clip.moveMany":
                return p["ids"]!.AsArray().Select(n => _library.MoveClip(n!.GetValue<string>(), Str("folder"))).ToList();
            case "clip.rename":
                return _library.RenameClip(Str("id"), Str("title"));
            case "clip.delete":
                await Task.Run(() => _library.DeleteClips(p["ids"]!.AsArray().Select(n => n!.GetValue<string>()).ToList()));
                return true;
            case "clip.copy":
                ShellOps.CopyFileToClipboard(_library.ResolvePath(Str("id")));
                return true;
            case "clip.reveal":
                ShellOps.ShowInExplorer(_library.ResolvePath(Str("id")));
                return true;
            case "clip.trim":
            {
                string clipId = Str("id");
                string path = _library.ResolvePath(clipId);
                var progress = new Progress<double>(v => PostEvent("trimProgress", new { id = clipId, progress = v }));
                string output = await ClipTrimmer.TrimAsync(path, Num("start"), Num("end"),
                    Str("mode") == "precise" ? TrimMode.Precise : TrimMode.Fast, Bool("replace"),
                    _recorder.Encoder, progress, _closing.Token);
                return _library.RelativeId(output);
            }

            case "clip.info":
                return await ClipMedia.ProbeAsync(_library.ResolvePath(Str("id")));
            case "clip.waveform":
            {
                string path = _library.ResolvePath(Str("id"));
                var info = await ClipMedia.ProbeAsync(path);
                return await ClipMedia.WaveformAsync(path, (int)Num("track"), info.Duration);
            }
            case "clip.previewAudio":
                return $"https://{CacheHost}/{await ClipMedia.PreviewAudioAsync(_library.ResolvePath(Str("id")), (int)Num("track"))}";
            case "clip.export":
                return await ExportClipAsync(Str("id"), p["spec"]);
            case "clip.favorite":
                _library.SetFavorite(Str("id"), Bool("favorite"));
                return true;
            case "clip.screenshot":
            {
                string path = _library.ResolvePath(Str("id"));
                string dir = Path.GetDirectoryName(path)!;
                string sub = string.Equals(dir, _library.Root, StringComparison.OrdinalIgnoreCase) ? "" : Path.GetFileName(dir);
                return await Screenshots.CaptureFrameAsync(path, Num("time"), _recorder.Settings.ScreenshotsFolder, sub);
            }
            case "clip.shrink":
            {
                var spec = p["spec"].Deserialize<EditSpec>(Json) ?? throw new InvalidOperationException("Invalid edit");
                string clipId = Str("id");
                string path = _library.ResolvePath(clipId);
                var progress = new Progress<double>(v => PostEvent("exportProgress", new { id = clipId, progress = v }));
                double targetMb = Num("targetMb");
                string output = await Task.Run(async () =>
                {
                    if (string.IsNullOrEmpty(spec.Screen)) return await ShrinkExporter.ExportAsync(path, spec, targetMb, _recorder.Encoder, progress, _closing.Token);
                    // another screen of it, or all of them: that picture first, then the small copy of it
                    string picture = await EditExporter.ExportAsync(path, spec with { Replace = false }, _recorder.Encoder, null, _closing.Token);
                    try { return await ShrinkExporter.ExportAsync(picture, new EditSpec(0, 0, "fast", false, null, null), targetMb, _recorder.Encoder, progress, _closing.Token); }
                    finally { try { File.Delete(picture); } catch { } }
                });
                ShellOps.CopyFileToClipboard(output);
                return _library.RelativeId(output);
            }
            case "clips.montage":
            {
                var paths = p["ids"]!.AsArray().Select(n => _library.ResolvePath(n!.GetValue<string>())).ToList();
                var progress = new Progress<double>(v => PostEvent("exportProgress", new { id = "montage", progress = v }));
                string output = await Task.Run(() => MontageBuilder.BuildAsync(paths, Bool("crossfade"), Path.Combine(_library.Root, "Montages"),
                    _recorder.Encoder, progress, _closing.Token));
                return _library.RelativeId(output);
            }
            case "screenshots.open":
                Directory.CreateDirectory(_recorder.Settings.ScreenshotsFolder);
                ShellOps.ShowInExplorer(_recorder.Settings.ScreenshotsFolder);
                return true;
            case "wallpapers.saveAs":
            {
                // one of the show's stills (only ever the app's own pictures), wherever the person picks
                string dir = Path.GetFullPath(Path.Combine(AppPaths.WebRoot, "media", "wallpapers")) + Path.DirectorySeparatorChar;
                string from = Path.GetFullPath(Path.Combine(dir, Path.GetFileName(Str("file"))));
                if (!from.StartsWith(dir, StringComparison.OrdinalIgnoreCase) || !File.Exists(from)) return false;
                using var dlg = new SaveFileDialog
                {
                    Title = "Save the picture", FileName = "Snappy - " + Path.GetFileName(from), Filter = "JPEG picture|*.jpg",
                    InitialDirectory = Environment.GetFolderPath(Environment.SpecialFolder.MyPictures), OverwritePrompt = true,
                };
                if (dlg.ShowDialog(this) != DialogResult.OK) return false;
                await Task.Run(() => File.Copy(from, dlg.FileName, true));
                return true;
            }
            case "storage.usage":
                return await Task.Run(() => StorageLimiter.FolderSize(_library.Root));
#if DEBUG
            case "dev.switchScreen":
                // the switch-screen hotkey, pressed from the dev tools
                await Task.Run(() => _recorder.SwitchScreen());
                return _recorder.Settings.MonitorDeviceName;
            case "dev.notes":
                // the notes left in the dev tool, where they can be read without opening the app
                await File.WriteAllTextAsync(Path.Combine(AppPaths.DataDir, "dev-notes.json"), Str("text"));
                return true;
            case "dev.popup":
            {
                // plays the corner pop-up right away, as if a clip were being saved from a game
                bool golden = Bool("shiny");
                var popup = new MascotOverlay { Shiny = golden };
                popup.ShowSaving("Valorant");
                await Task.Delay(1600);
                popup.ShowResult(true, golden ? "A shiny Snappy!" : "Got it!", "1:30 of Valorant");
                _ = Task.Delay(7000).ContinueWith(_ => BeginInvoke(popup.Dispose));
                return true;
            }
#endif
            case "mascot.shiny":
            {
                // the golden pop-up once more, from the achievements
                var popup = new MascotOverlay { Shiny = true, Still = !_recorder.Settings.MascotAnimations };
                popup.ShowSaving("Snappy");
                await Task.Delay(1400);
                popup.ShowResult(true, "A shiny Snappy!", "One clip in five hundred");
                _ = Task.Delay(7000).ContinueWith(_ => BeginInvoke(popup.Dispose));
                return true;
            }
            case "overlay.outfitKey":
                return OverlayOutfit.Key;
            case "overlay.outfit":
            {
                // the page has drawn the clip pop-up again in her outfit (or sends none, to take it off)
                var sheets = p["sheets"] is JsonObject o ? o.ToDictionary(kv => kv.Key, kv => kv.Value?.GetValue<string>() ?? "") : null;
                OverlayOutfit.Set(Str("key"), (long)Num("until"), Str("voice"), p["style"]?.ToJsonString(), sheets);
                return true;
            }
            case "sound.blip":
                SnappySounds.Blip(Num("pitch"), Num("volume"));
                return true;
            case "sound.pblip":
                SnappySounds.ProgramBlip(Num("pitch"), Num("volume"));
                return true;
            case "sound.play":
                SnappySounds.Tune(Str("name"), Num("volume"));
                return true;
            case "sound.snap":
                SnappySounds.Snap((int)(Num("volume") * 100));
                return true;
            case "sound.cblip":
                SnappySounds.ClaudeBlip(Num("pitch"), Num("volume"));
                return true;
            case "sound.hush":
                SnappySounds.Hush();
                return true;
            case "sound.trackHas":
                return File.Exists(TrackPath(Str("key")));
            case "sound.track":
            {
                // music the page composed for one of her shows, kept for the sound player
                string pcm = Str("pcm");
                if (pcm.Length > 24_000_000) return false;
                string path = TrackPath(Str("key"));
                Directory.CreateDirectory(SnappySounds.TrackDir);
                await File.WriteAllBytesAsync(path, Convert.FromBase64String(pcm));
                return true;
            }
            case "sound.trackFile":
            {
                // music a show ships already rendered (a file under wwwroot/media), decoded for the sound player; much
                // quicker than the page composing it, and the page can't read files itself
                string media = Path.GetFullPath(Path.Combine(AppPaths.WebRoot, "media")) + Path.DirectorySeparatorChar;
                string file = Path.GetFullPath(Path.Combine(AppPaths.WebRoot, Str("file").Replace('/', Path.DirectorySeparatorChar)));
                if (!file.StartsWith(media, StringComparison.OrdinalIgnoreCase) || !File.Exists(file)) return false;
                string path = TrackPath(Str("key"));
                Directory.CreateDirectory(SnappySounds.TrackDir);
                var psi = ClipMedia.NewFfmpeg(new[]
                {
                    "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i", file, "-f", "s16le", "-ac", "1", "-ar", "48000", path + ".part",
                });
                using (var proc = Process.Start(psi)!)
                {
                    proc.StandardInput.Close();
                    await proc.StandardError.ReadToEndAsync();
                    await proc.WaitForExitAsync();
                    if (proc.ExitCode != 0 || !File.Exists(path + ".part")) return false;
                }
                File.Move(path + ".part", path, true);
                return true;
            }
            case "sound.playTrack":
            {
                string path = TrackPath(Str("key"));
                if (File.Exists(path)) SnappySounds.Track(path, Num("volume"));
                return File.Exists(path);
            }
            case "gag.confine":
                ConfineCursor(Bool("on"));
                return true;
            case "escape.room":
            {
                // how much desktop there is around this window, in the page's own pixels
                double k = DeviceDpi / 96.0;
                var origin = PageOrigin();
                var work = Screen.FromPoint(origin).WorkingArea;
                return new
                {
                    normal = WindowState != FormWindowState.Maximized,
                    right = (work.Right - (origin.X + _web.Width)) / k,
                    left = (origin.X - work.Left) / k,
                    floor = (work.Bottom - origin.Y) / k,
                    top = (Bounds.Top - origin.Y) / k,
                    // the whole work area, in the same page pixels
                    area = new { x = (work.Left - origin.X) / k, y = (work.Top - origin.Y) / k, w = work.Width / k, h = work.Height / k },
                };
            }
            case "escape.show":
                if (_escape == null)
                {
                    _escape = new DesktopSnappy();
                    _escape.Reacted += what => PostEvent("escape", new { what });
                }
                _escape.Appear(PageToScreen(Num("x"), Num("y")), (int)Math.Round(Num("size") * DeviceDpi / 96.0), Str("bubble") == "right");
                return true;
            case "escape.go":
                _escape?.GoTo(PageToScreen(Num("x"), Num("y")), (int)Num("ms"), (int)Num("hops"), Bool("fall"));
                return true;
            case "escape.say":
                _escape?.Say(Str("text"));
                return true;
            case "escape.face":
                _escape?.Face(p["face"] is null ? null : Str("face"));
                return true;
            case "escape.grab":
                if (_escape != null) _escape.Grabbable = Bool("on");
                return true;
            case "escape.cursor":
                _escape?.StealCursor(Bool("on"));
                return true;
            case "escape.window":
            {
                // she shoves this window: it slides by so much (page pixels), and she goes along with it
                double k = DeviceDpi / 96.0;
                int dx = (int)Math.Round(Num("dx") * k), dy = (int)Math.Round(Num("dy") * k), ms = (int)Num("ms");
                _windowHome ??= Location;
                var work = Screen.FromControl(this).WorkingArea;
                var to = new Point(Math.Clamp(Location.X + dx, work.Left - Width / 2, work.Right - Width / 2), Math.Clamp(Location.Y + dy, work.Top, work.Bottom - 80));
                SlideWindow(to, ms, Bool("carry"));
                return true;
            }
            case "escape.windowBack":
                if (_windowHome is { } home) SlideWindow(home, (int)Num("ms"));
                _windowHome = null;
                return true;
            case "desk.add":
                Canvas().Add(Str("id"), Str("kind"), Str("text"), (float)Num("fx"), (float)Num("fy"));
                _escape?.Raise();
                return true;
            case "desk.photo":
                Canvas().Photo(Str("id"), (float)Num("fx"), (float)Num("fy"));
                _escape?.Raise();
                return true;
            case "desk.confetti":
                Canvas().Confetti((int)Num("ms"));
                _escape?.Raise();
                return true;
            case "desk.shatter":
                Canvas().Shatter(PageToScreen(Num("x"), Num("y")), Num("side") < 0 ? -1 : 1);
                _escape?.Raise();
                return true;
            case "desk.beam":
                if (Bool("on"))
                {
                    // from the Program's eye when it's out on the desktop, otherwise from a spot in the page
                    var from = Str("from") == "program" && _deskProgram != null ? _deskProgram.Eye : PageToScreen(Num("x"), Num("y"));
                    Canvas().Beam(from, () => _escape?.Feet ?? PointF.Empty, Bool("weak"));
                }
                else _canvas?.Remove("beam");
                _escape?.Raise();
                return true;
            case "escape.launch":
            {
                double k = DeviceDpi / 96.0;
                _escape?.Launch((float)(Num("vx") * k), (float)(Num("vy") * k));
                return true;
            }
            case "escape.ledges":
            {
                // the tops of your windows she could stand on, in page pixels
                double k = DeviceDpi / 96.0;
                var origin = PageOrigin();
                var work = Screen.FromPoint(origin).WorkingArea;
                return DesktopWindows.Ledges(work, (int)(Num("min") * k))
                    .Select(l => new { left = (l.Left - origin.X) / k, right = (l.Right - origin.X) / k, y = (l.Y - origin.Y) / k }).ToList();
            }
            case "escape.letter":
            {
                // a letter in Notepad: a text file of hers in the temp folder, deleted again when she's back
                string dir = Path.Combine(Path.GetTempPath(), "Snappy");
                Directory.CreateDirectory(dir);
                _letter = Path.Combine(dir, "A letter from Snappy.txt");
                File.WriteAllText(_letter, Str("text"));
                Process.Start(new ProcessStartInfo("notepad.exe", $"\"{_letter}\"") { UseShellExecute = false });
                return true;
            }
            case "escape.clear":
                _cleared ??= DesktopWindows.ClearDesktop(Screen.FromPoint(PageOrigin()).WorkingArea);
                return _cleared.Count;
            case "escape.unclear":
                if (_cleared != null) DesktopWindows.Restore(_cleared);
                _cleared = null;
                // the story goes on in here, in front of everything that came back
                Activate();
                return true;
            case "escape.windowAway":
            {
                // this window slides down and right off the bottom of the screen (still open, so the story goes on in it)
                _windowHome ??= Location;
                var screen = Screen.FromControl(this).Bounds;
                SlideWindow(new Point(Location.X, screen.Bottom + 20), (int)Num("ms"));
                return true;
            }
            case "deskprog.show":
                _deskProgram ??= new DesktopProgram(Screen.FromPoint(PageOrigin()).WorkingArea);
                _deskProgram.Appear();
                _escape?.Raise();
                return true;
            case "deskprog.say":
                _deskProgram?.Say(Str("text"), Bool("alert"));
                return true;
            case "deskprog.timer":
                _deskProgram?.Countdown(Str("text"));
                return true;
            case "deskprog.hide":
                _deskProgram?.Vanish();
                return true;
            case "escape.notify":
                Notify?.Invoke(Str("title"), Str("text"));
                return true;
            case "escape.cleanup":
                // everything she did out there, undone
                if (_letter != null) { try { File.Delete(_letter); } catch (IOException) { } catch (UnauthorizedAccessException) { } _letter = null; }
                if (_cleared != null) DesktopWindows.Restore(_cleared);
                _cleared = null;
                _deskProgram?.Vanish();
                _canvas?.Remove(null);
                return true;
            case "desk.remove":
                _canvas?.Remove(p["id"] is null ? null : Str("id"));
                return true;
            case "escape.hide":
                _escape?.Vanish();
                return true;
            case "app.openLink":
            {
                string url = Str("url");
                if (!AllowedLinks.Any(prefix => url.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)))
                    throw new InvalidOperationException("That link isn't allowed");
                Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
                return true;
            }

            case "studio.get":
            {
                var display = _recorder.Video?.Display ?? Displays.Resolve(_recorder.Settings.MonitorDeviceName);
                var (width, height) = display == null ? (1920, 1080) : FfmpegArgs.OutputSize(_recorder.Settings, display);
                return new
                {
                    setup = _recorder.Studio,
                    liveSceneId = _recorder.LiveScene?.Id,
                    width,
                    height,
                    display = display?.Label ?? "",
                    error = _recorder.Video?.StudioError,
                    presets = InputPresets.BuiltIn.Select(pr => new { id = pr.Id, name = pr.Name, keys = pr.Keys.Select(k => (int)k) }),
                };
            }
            case "studio.open":
                _studioPreview ??= new StudioPreview();
                StartSnapHotkey();
                _lastInputState = "";
                _inputTimer.Start();
                return new { hotkey = _recorder.Settings.StudioSnapHotkey.ToString(), hasSnapshot = _studioPreview.Snapshot != null };
            case "studio.snap":
                return TakeStudioSnapshot();
            case "studio.close":
                CloseStudioPreview();
                return true;
            case "studio.preview":
                _studioPreview?.Update(StudioScene.FromJson(JsonParam(p, "scene")));
                return true;
            case "studio.apply":
                _recorder.ApplyStudio(StudioSetup.FromJson(JsonParam(p, "setup")));
                return new { liveSceneId = _recorder.LiveScene?.Id };
            case "studio.apps":
                return await Task.Run(() => ForegroundApp.RunningApps().Select(a => new { exe = a.Exe, name = a.Name }).ToList());
            case "studio.pickApp":
            {
                using var dlg = new OpenFileDialog { Title = "Pick a game or program", Filter = "Programs|*.exe" };
                if (dlg.ShowDialog(this) != DialogResult.OK) return null;
                return new { exe = Path.GetFileNameWithoutExtension(dlg.FileName), name = ForegroundApp.NameForExe(dlg.FileName) };
            }
            case "studio.overlayAspect":
            {
                var layer = System.Text.Json.JsonSerializer.Deserialize<StudioLayer>(JsonParam(p, "layer"), Json) ?? new StudioLayer();
                return InputOverlayRenderer.AspectFor(layer);
            }
            case "studio.cameras":
                return await WebcamDevices.ListAsync();
            case "studio.cameraStatus":
                return WebcamHub.Get(Str("device"))?.LastError;
            case "studio.pickMedia":
            {
                using var dlg = new OpenFileDialog { Title = "Add an image or GIF", Filter = "Images and GIFs|*.png;*.jpg;*.jpeg;*.bmp;*.gif" };
                if (dlg.ShowDialog(this) != DialogResult.OK) return null;
                string source = dlg.FileName;
                var (file, width, height) = await Task.Run(() => StudioSetup.ImportMedia(source));
                return new
                {
                    file,
                    width,
                    height,
                    type = file.EndsWith(".gif", StringComparison.OrdinalIgnoreCase) ? "gif" : "image",
                    name = Path.GetFileNameWithoutExtension(source),
                };
            }

            case "update.check":
                await _updates.CheckAsync(download: true);
                return _updates.Status;
            case "update.install":
                _updates.Install();
                return true;

            case "folder.create":
                return _library.CreateFolder(Str("name"));
            case "folder.rename":
                return _library.RenameFolder(Str("oldName"), Str("newName"));
            case "folder.delete":
                await Task.Run(() => _library.DeleteFolder(Str("name")));
                return true;
            case "folder.reveal":
                ShellOps.ShowInExplorer(Str("name").Length == 0 ? _library.Root : _library.ResolvePath(Str("name")));
                return true;

            case "recorder.save":
            {
                int seconds = p["seconds"] is null ? _recorder.Settings.BufferSeconds : (int)Num("seconds");
                return await _recorder.SaveClipAsync(seconds);
            }
            case "recorder.pause":
                _recorder.SetPaused(Bool("paused"));
                return _recorder.GetStatus();

            case "settings.options":
                return new
                {
                    displays = Displays.Enumerate(),
                    microphones = AudioSource.ListDevices(capture: true),
                    outputs = AudioSource.ListDevices(capture: false),
                    encoders = new[] { "h264_nvenc", "hevc_nvenc", "av1_nvenc", "h264_amf", "hevc_amf", "h264_qsv", "hevc_qsv", "libx264" }
                        .Select(enc => new { id = enc, available = FfmpegArgs.Probe(enc) }).ToList(),
                    autostart = Autostart.IsEnabled(),
                    programAudio = ProcessLoopback.Supported,
                    totalMemoryBytes = GC.GetGCMemoryInfo().TotalAvailableMemoryBytes,
                    minClipSeconds = AppSettings.MinClipSeconds,
                    maxClipSeconds = AppSettings.MaxClipSeconds,
                };
            case "settings.advice":
                return await Task.Run(() => PerformanceAdvisor.For(_recorder.Settings, _recorder.Encoder, _recorder.LiveScene));
            case "audio.levels":
                return new
                {
                    // After the volume sliders, so the bars show what ends up in the clip.
                    desktop = _recorder.DesktopAudio is { State: AudioSourceState.Active } d
                        ? Math.Min(1f, d.RecentPeak() * _recorder.Settings.DesktopVolumePercent / 100f) : -1,
                    mic = _recorder.MicAudio is { State: AudioSourceState.Active } m
                        ? Math.Min(1f, m.RecentPeak() * _recorder.Settings.MicVolumePercent / 100f) : -1,
                };
            case "settings.save":
            {
                var updated = p["settings"].Deserialize<AppSettings>(Json) ?? throw new InvalidOperationException("Invalid settings");
                updated.Sanitize();
                // set by the pop-up while this window may have had older settings
                updated.ShinySeen |= _recorder.Settings.ShinySeen;
                bool rootChanged = !string.Equals(Path.GetFullPath(updated.ClipsFolder), _library.Root, StringComparison.OrdinalIgnoreCase)
                                   || !updated.ExtraClipFolders.SequenceEqual(_recorder.Settings.ExtraClipFolders, StringComparer.OrdinalIgnoreCase);
                _applySettings(updated);
                if (rootChanged)
                {
                    _library.SetRoots(updated.ClipsFolder, updated.ExtraClipFolders);
                    _mappedExtras = "";
                    MapLibraryHosts();
                }
                return _recorder.Settings;
            }
            case "import.pickFolder":
            {
                using var dlg = new FolderBrowserDialog
                {
                    InitialDirectory = Environment.GetFolderPath(Environment.SpecialFolder.MyVideos),
                    UseDescriptionForTitle = true,
                    Description = "Pick the folder another app saved its clips in (NVIDIA, Medal, Xbox Game Bar, OBS...)",
                };
                return dlg.ShowDialog(this) == DialogResult.OK ? dlg.SelectedPath : null;
            }
            case "import.scan":
            {
                string folder = Str("folder");
                if (!Directory.Exists(folder)) throw new InvalidOperationException("That folder doesn't exist anymore.");
                if (string.Equals(Path.GetFullPath(folder).TrimEnd('\\'), Path.GetFullPath(_library.Root).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("That's Snappy's own clips folder.");
                return await Task.Run(() => ClipImporter.Scan(folder, _library.Root));
            }
            case "import.start":
            {
                if (_import != null) throw new InvalidOperationException("An import is already running.");
                string folder = Str("folder"), source = Str("source").Trim();
                bool move = Bool("move");
                if (source.Length == 0 || source.Length > 40) source = "Other app";
                _import = CancellationTokenSource.CreateLinkedTokenSource(_closing.Token);
                var token = _import.Token;
                long lastPost = 0;
                var progress = new Progress<ImportProgress>(pr =>
                {
                    long now = Environment.TickCount64;
                    if (now - lastPost < 150 && pr.Done < pr.Total) return;
                    lastPost = now;
                    PostEvent("importProgress", pr);
                });
                _ = Task.Run(async () =>
                {
                    ImportResult result;
                    try { result = await ClipImporter.RunAsync(folder, _library.Root, source, move, progress, token); }
                    catch (Exception ex) { Log.Error("Import failed", ex); result = new ImportResult(0, 0, 0, false, ex.Message); }
                    _import = null;
                    PostEvent("importDone", result);
                });
                return true;
            }
            case "import.cancel":
                _import?.Cancel();
                return true;
            case "settings.pickFolder":
            {
                using var dlg = new FolderBrowserDialog { InitialDirectory = _recorder.Settings.ClipsFolder, UseDescriptionForTitle = true, Description = "Where should Snappy save clips?" };
                return dlg.ShowDialog(this) == DialogResult.OK ? dlg.SelectedPath : null;
            }
            // ----- the editor's projects
            case "project.list":
                return await Task.Run(() => _projects.List());
            case "project.create":
                return await Task.Run(() => _projects.Create(Str("name")));
            case "project.load":
                return await Task.Run(() => _projects.Load(Str("id")));
            case "project.save":
                await Task.Run(() => _projects.Save(Str("id"), Str("json")));
                return true;
            case "project.rename":
                return await Task.Run(() => _projects.Rename(Str("id"), Str("name")));
            case "project.delete":
                await Task.Run(() => _projects.Delete(Str("id")));
                return true;
            case "project.reveal":
                ShellOps.ShowInExplorer(Path.Combine(_projects.Root, Path.GetFileName(Str("id"))));
                return true;
            case "project.import":
            {
                // copies, never moves: the person's own files stay where they were
                using var dlg = new OpenFileDialog
                {
                    Title = "Add videos, pictures, GIFs or music", Multiselect = true,
                    Filter = "Videos, pictures, GIFs and music|*.mp4;*.mov;*.mkv;*.webm;*.avi;*.m4v;*.png;*.jpg;*.jpeg;*.bmp;*.webp;*.gif;*.mp3;*.wav;*.ogg;*.m4a;*.flac;*.aac;*.opus",
                };
                if (dlg.ShowDialog(this) != DialogResult.OK) return Array.Empty<ProjectMedia>();
                return await _projects.ImportAsync(Str("id"), dlg.FileNames);
            }
            case "project.madeWith":
                return await _projects.AddMadeWithAsync(Str("id"), Str("name"), Convert.FromBase64String(Str("data")));
            case "project.export":
            {
                // the clips the project uses are found by their library id; imported media in the project's folder
                string id = Str("id");
                var project = JsonNode.Parse(Str("json")) ?? throw new InvalidOperationException("Invalid project");
                string? PathOf(JsonNode m)
                {
                    string src = (string?)m["src"] ?? "";
                    if (src.StartsWith("file:", StringComparison.Ordinal)) { string f = _projects.MediaPath(id, src[5..]); return File.Exists(f) ? f : null; }
                    if (src.StartsWith("clip:", StringComparison.Ordinal)) { try { string f = _library.ResolvePath(src[5..]); return File.Exists(f) ? f : null; } catch { return null; } }
                    return null;
                }
                string folder = Directory.CreateDirectory(Path.Combine(_library.Root, "Videos")).FullName;
                string name = string.Concat(((string?)project["name"] ?? "Video").Where(c => !Path.GetInvalidFileNameChars().Contains(c)));
                string outPath = Path.Combine(folder, $"{name} {DateTime.Now:yyyy-MM-dd HH-mm-ss}.mp4");
                _projectExport?.Cancel();
                _projectExport = new CancellationTokenSource();
                var token = CancellationTokenSource.CreateLinkedTokenSource(_projectExport.Token, _closing.Token).Token;
                var progress = new Progress<double>(v => PostEvent("projectExportProgress", new { progress = v }));
                try
                {
                    string done = await Task.Run(() => ProjectExporter.ExportAsync(project, PathOf, (int)Num("size"), Str("quality"), _recorder.Encoder, outPath, progress, token));
                    return _library.RelativeId(done);
                }
                catch (OperationCanceledException) { throw new InvalidOperationException("Canceled"); }
            }
            case "project.exportCancel":
                _projectExport?.Cancel();
                return true;
            case "app.openLog":
                ShellOps.ShowInExplorer(Log.FilePath);
                return true;
            default:
                throw new InvalidOperationException($"Unknown method {method}");
        }
    }

    private async Task<string> ExportClipAsync(string id, JsonNode? specNode)
    {
        var spec = specNode.Deserialize<EditSpec>(Json) ?? throw new InvalidOperationException("Invalid edit");
        string path = _library.ResolvePath(id);
        var progress = new Progress<double>(v => PostEvent("exportProgress", new { id, progress = v }));
        string output = await Task.Run(() => EditExporter.ExportAsync(path, spec, _recorder.Encoder, progress, _closing.Token));
        return _library.RelativeId(output);
    }

    private CancellationTokenSource? _projectExport;
    private readonly ProjectStore _projects;

    private bool _fullscreen;
    private FormWindowState _restoreState;
    private bool _minimized;
    private Rectangle _restoreBounds;

    /// <summary>Player fullscreen covers the whole monitor (including the taskbar), not just the window.</summary>
    private void SetFullscreen(bool on)
    {
        if (on == _fullscreen) return;
        _fullscreen = on;
        if (on)
        {
            _restoreState = WindowState;
            if (WindowState != FormWindowState.Normal) WindowState = FormWindowState.Normal;
            _restoreBounds = Bounds;
            FormBorderStyle = FormBorderStyle.None;
            Bounds = Screen.FromControl(this).Bounds;
        }
        else
        {
            FormBorderStyle = FormBorderStyle.Sizable;
            Bounds = _restoreBounds;
            WindowState = _restoreState;
        }
    }

    private bool _asleep;

    /// <summary>
    /// A minimized window has nothing to show. The page already stops drawing on its own then, and Snappy stops
    /// feeding it status and input updates until it comes back, so nothing runs for it while you play.
    /// </summary>
    protected override void OnSizeChanged(EventArgs e)
    {
        base.OnSizeChanged(e);
        if (!_ready) return;
        bool minimized = WindowState == FormWindowState.Minimized;
        if (minimized == _asleep) return;
        _asleep = minimized;
        if (minimized)
        {
            _statusTimer.Stop();
            _inputTimer.Stop();
        }
        else
        {
            _statusTimer.Start();
            if (_studioPreview != null) _inputTimer.Start();
            PostEvent("status", _recorder.GetStatus());
        }
    }

    // During her mouse-stealing joke the pointer stays inside this window, so it can't show up outside while it's
    // hidden. Let go when the joke ends, when the window loses focus or closes, and after 40 seconds no matter what.
    private System.Windows.Forms.Timer? _confineLimit;

    private void ConfineCursor(bool on)
    {
        _confineLimit?.Dispose();
        _confineLimit = null;
        if (!on || ActiveForm != this || WindowState == FormWindowState.Minimized)
        {
            ClipCursor(IntPtr.Zero);
            return;
        }
        var r = RectangleToScreen(ClientRectangle);
        var rect = new RECT { Left = r.Left, Top = r.Top, Right = r.Right, Bottom = r.Bottom };
        ClipCursor(ref rect);
        _confineLimit = new System.Windows.Forms.Timer { Interval = 40_000 };
        _confineLimit.Tick += (_, _) => ConfineCursor(false);
        _confineLimit.Start();
    }

    [StructLayout(LayoutKind.Sequential)] private struct RECT { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] private static extern bool ClipCursor(ref RECT rect);
    [DllImport("user32.dll")] private static extern bool ClipCursor(IntPtr rect);

    // Snappy only talks while her window is in front.
    protected override void OnActivated(EventArgs e)
    {
        base.OnActivated(e);
        PostEvent("windowFocus", true);
    }

    protected override void OnDeactivate(EventArgs e)
    {
        base.OnDeactivate(e);
        if (_confineLimit != null) ConfineCursor(false);
        PostEvent("windowFocus", false);
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        if (_confineLimit != null) ConfineCursor(false);
        _escape?.Dispose();
        _canvas?.Dispose();
        if (_cleared != null) DesktopWindows.Restore(_cleared);
        _deskProgram?.Dispose();
        _windowSlide?.Dispose();
        _closing.Cancel();
        _statusTimer.Stop();
        CloseStudioPreview();
        _recorder.ClipStarted -= OnClipStarted;
        _recorder.ClipSaved -= OnClipSaved;
        _recorder.ScreenshotSaved -= OnScreenshotSaved;
        _recorder.MomentMarked -= OnMomentMarked;
        _updates.Changed -= OnUpdateChanged;
        _library.Dispose();
        _web.Dispose();
        base.OnFormClosed(e);
    }

    private static int Int(string? value) => int.TryParse(value, out int n) ? n : 0;

    // a composed piece's file, named only with letters, digits and dashes
    private static string TrackPath(string key) =>
        Path.Combine(SnappySounds.TrackDir, new string(key.Where(ch => char.IsAsciiLetterOrDigit(ch) || ch == '-').Take(64).ToArray()) + ".pcm");

    private static string JsonParam(JsonObject p, string key) =>
        p[key]?.ToJsonString() ?? throw new InvalidOperationException($"Missing {key}");

    /// <summary>The snap hotkey only exists while Studio is open, so it can't get in the way during a game.</summary>
    private void StartSnapHotkey()
    {
        _snapHotkey?.Dispose();
        _snapHotkey = null;
        var hotkey = _recorder.Settings.StudioSnapHotkey;
        if (!hotkey.IsSet) return;
        _snapHotkey = new HotkeyListener();
        _snapHotkey.SetHotkeys(hotkey);
        _snapHotkey.Pressed += _ =>
        {
            try
            {
                if (!IsDisposed) BeginInvoke(() => TakeStudioSnapshot());
            }
            catch (ObjectDisposedException) { }
            catch (InvalidOperationException) { }
        };
    }

    private bool TakeStudioSnapshot()
    {
        var display = _recorder.Video?.Display ?? Displays.Resolve(_recorder.Settings.MonitorDeviceName);
        if (_studioPreview == null) return false;
        // Snappy steps out of the picture for just this one frame, so the snapshot shows the game behind it. The rest
        // of the time the window stays visible to screen shares and screenshots like any other window.
        bool hidden = IsHandleCreated && SetWindowDisplayAffinity(Handle, WDA_EXCLUDEFROMCAPTURE);
        bool taken;
        try
        {
            if (hidden)
            {
                DwmFlush(); // the next composed frame leaves the window out
                DwmFlush(); // and this one is on screen
            }
            taken = _studioPreview.TakeSnapshot(display);
        }
        finally
        {
            if (hidden) SetWindowDisplayAffinity(Handle, 0);
        }
        if (taken) PostEvent("studioSnapshot", null);
        return taken;
    }

    private void CloseStudioPreview()
    {
        _inputTimer.Stop();
        _snapHotkey?.Dispose();
        _snapHotkey = null;
        if (_studioPreview == null) return;
        _studioPreview.Dispose();
        _studioPreview = null;
        StudioPreview.ForgetLater(TimeSpan.FromMinutes(10));
        try { _recorder.Studio.CleanMedia(); }
        catch (Exception ex) { Log.Warn($"Studio media cleanup failed: {ex.Message}"); }
    }

    /// <summary>Serves the live monitor picture and camera frames to the Studio page.</summary>
    private void OnLiveResource(object? sender, CoreWebView2WebResourceRequestedEventArgs e)
    {
        var uri = new Uri(e.Request.Uri);
        byte[]? bytes = null;
        if (_studioPreview != null)
        {
            if (uri.AbsolutePath == "/screen.jpg")
                bytes = _studioPreview.Snapshot;
            else if (uri.AbsolutePath == "/camera.jpg" && System.Web.HttpUtility.ParseQueryString(uri.Query)["device"] is { } device)
                bytes = StudioPreview.CameraJpeg(device);
            else if (uri.AbsolutePath == "/overlay.png")
            {
                var query = System.Web.HttpUtility.ParseQueryString(uri.Query);
                if (query["layer"] is { } layerId)
                    bytes = _studioPreview.OverlayPng(layerId, Int(query["w"]), Int(query["h"]));
            }
        }
        var env = _web.CoreWebView2.Environment;
        string type = uri.AbsolutePath.EndsWith(".png", StringComparison.Ordinal) ? "image/png" : "image/jpeg";
        e.Response = bytes == null
            ? env.CreateWebResourceResponse(null, 404, "Not Found", "Cache-Control: no-store")
            : env.CreateWebResourceResponse(new MemoryStream(bytes), 200, "OK", $"Content-Type: {type}\r\nCache-Control: no-store");
    }

    private void PushInputState()
    {
        var st = _studioPreview?.LiveInput();
        if (st == null) return;
        string key = $"{string.Join(',', st.Keys.Order())}|{string.Join(',', st.Buttons.Order())}|{st.Wheel}|{st.Vx}|{st.Vy}";
        if (key == _lastInputState) return;
        _lastInputState = key;
        PostEvent("inputState", new { keys = st.Keys.Order(), buttons = st.Buttons.Order(), wheel = st.Wheel, vx = st.Vx, vy = st.Vy });
    }

    private const uint WDA_EXCLUDEFROMCAPTURE = 0x11;

    [DllImport("user32.dll")]
    private static extern bool SetWindowDisplayAffinity(IntPtr hwnd, uint affinity);

    [DllImport("dwmapi.dll")]
    private static extern int DwmFlush();

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
}
