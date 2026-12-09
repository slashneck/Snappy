using System.Diagnostics;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using Snappy.Core;
using Snappy.Studio;

namespace Snappy.Video;

public enum VideoEngineState { Stopped, Starting, Recording, Restarting, Failed }

/// <summary>Per-FFmpeg-run facts needed to turn buffered frames back into a playable clip.</summary>
public sealed class CaptureSession
{
    public required int Id { get; init; }
    public required string CodecKey { get; init; } // frames from different codecs/resolutions can't share one file
    public byte[]? PatPacket;
    public byte[]? PmtPacket;
    public long FrameDurationHns;

    // hostTime = pts + offset. Offset = minimum observed (arrival - pts): both clocks are QPC, so this converges
    // to the real delay between capture and pipe within a second and never drifts.
    private long _offsetHns = long.MaxValue;
    public long OffsetHns => Interlocked.Read(ref _offsetHns);

    public void Observe(long arrivalHns, long ptsHns)
    {
        long candidate = arrivalHns - ptsHns;
        long current;
        while (candidate < (current = Interlocked.Read(ref _offsetHns)))
            if (Interlocked.CompareExchange(ref _offsetHns, candidate, current) == current) break;
    }

    public long HostTimeHns(long pts90k) => OffsetHns + Pts90kToHns(pts90k);

    public static long Pts90kToHns(long pts90k) => pts90k * 1000 / 9;
}

/// <summary>
/// Runs FFmpeg for the replay: Windows Graphics Capture (or Desktop Duplication) grabs the screen on the GPU, the hardware
/// encoder compresses, and MPEG-TS comes back over a pipe into the RAM ring.
/// If FFmpeg exits, stalls or the display setup changes, it is restarted automatically and the buffer survives.
/// </summary>
public sealed class VideoEngine : IDisposable
{
    private readonly AppSettings _settings;
    private readonly long _bufferHns;
    private readonly Dictionary<int, CaptureSession> _sessions = new();
    private readonly object _sessionsGate = new();
    private readonly Thread _supervisor;
    private readonly ManualResetEventSlim _wake = new(false);
    private volatile bool _stop;
    private volatile bool _restartRequested;
    private Process? _proc;
    private long _lastDataHns;
    private int _sessionCounter;
    private readonly Queue<string> _stderrTail = new();
    private volatile StudioScene? _studio;
    private bool _runUsedStudio;
    private int _studioFailures;
    private volatile string _preferredEncoder;
    private List<FfmpegArgs.CaptureMode> _modes = new();
    private string _modesFor = "";
    private int _modeIndex, _modeFailures;
    // A slower way of recording is only kept for a while. Failures right after boot or on the lock screen say
    // nothing about the PC, so the best way is tried again later, waiting longer each time it fails.
    private static readonly long FirstRetryHns = Clock.SecondsToHns(5 * 60);
    private long _demotedAtHns, _retryAfterHns = FirstRetryHns;
    private int _workingIndex;
    private volatile bool _tryBest;
    private bool _retrying;
    private volatile bool _runGotFrames;
    private readonly ScreenNudge _nudge;

    public RingArena Ring { get; }
    /// <summary>Set when FFmpeg kept failing with the Studio layers. Capture then carries on without them.</summary>
    public string? StudioError { get; private set; }
    public volatile VideoEngineState State = VideoEngineState.Stopped;
    public string? LastError { get; private set; }
    public string EncoderName { get; private set; } = "";
    /// <summary>Set when the hardware encoder wouldn't start and recording fell back to the CPU encoder.</summary>
    public string? FallbackNote { get; private set; }
    public DisplayInfo? Display { get; private set; }

    public event Action? StateChanged;

    public VideoEngine(AppSettings settings, string encoder, StudioScene? studio = null)
    {
        _settings = settings;
        _studio = studio;
        _preferredEncoder = encoder;
        EncoderName = encoder;
        _bufferHns = Clock.SecondsToHns(settings.BufferSeconds + 3); // + slack so a clip can start on a keyframe
        // Size for the rate-control ceiling (maxrate = 1.25x) plus TS overhead, so the buffer is never short.
        long bytes = (long)(settings.BitrateMbps * 1.25 * 1_000_000 / 8 * (settings.BufferSeconds + 5) * 1.05) + (16 << 20);
        // Never let a huge replay setting starve the PC: at most half of physical RAM.
        long ramLimit = GC.GetGCMemoryInfo().TotalAvailableMemoryBytes / 2;
        if (ramLimit > 0 && bytes > ramLimit)
        {
            Log.Warn($"Replay buffer of {bytes >> 20} MB exceeds half the RAM; capping at {ramLimit >> 20} MB");
            bytes = ramLimit;
        }
        Ring = new RingArena(bytes);
        _nudge = new ScreenNudge(() => Interlocked.Read(ref _lastDataHns));
        _supervisor = new Thread(Supervise) { IsBackground = true, Name = "video-supervisor" };
    }

    public void Start() => _supervisor.Start();

    /// <summary>Switches to another encoder, e.g. once the graphics card's works again. The replay buffer is kept.</summary>
    public void ChangeEncoder(string encoder)
    {
        _preferredEncoder = encoder;
        _modesFor = "";
        RequestRestart($"switching to {encoder}");
    }

    // Recording health. A frame that repeats the one before encodes to almost nothing, so a tiny frame between two
    // normal ones during motion is a repeat: the game or the capture didn't deliver a new picture in time.
    private int _sizeBefore, _sizeLast, _framesSeen, _repeatsSeen;
    private long _healthSince;

    /// <summary>Repeated frames out of all frames since the last report, for the log and the status.</summary>
    public (int Frames, int Repeats) LastHealth { get; private set; }

    private void CountFrame(int size)
    {
        int moving = (int)(_settings.BitrateMbps * 1_000_000 / 8.0 / Math.Max(1, _settings.Fps) * 0.35);
        int smaller = Math.Min(_sizeBefore, size);
        if (_sizeLast > 0 && smaller > moving && _sizeLast * 10 < smaller) _repeatsSeen++;
        _sizeBefore = _sizeLast;
        _sizeLast = size;
        _framesSeen++;
    }

    private void ReportHealth(long now)
    {
        if (_healthSince == 0) { _healthSince = now; return; }
        if (now - _healthSince < Clock.SecondsToHns(60)) return;
        LastHealth = (_framesSeen, _repeatsSeen);
        if (_framesSeen > 0)
        {
            string line = $"Recording health: {_framesSeen} frames in the last minute, {_repeatsSeen} repeated during motion";
            if (_repeatsSeen * 100 > _framesSeen) Log.Warn(line + $" ({_repeatsSeen * 100.0 / _framesSeen:0.#}%, clips will look choppy) with {EncoderName}");
            else Log.Info(line);
        }
        _framesSeen = _repeatsSeen = 0;
        _healthSince = now;
    }

    public void RequestRestart(string reason)
    {
        Log.Info($"Video restart requested: {reason}");
        _restartRequested = true;
        KillProcess();
        _wake.Set();
    }

    /// <summary>Records another screen from now on. The replay buffer is kept, so a clip can reach back across the switch.</summary>
    /// <summary>The screen this engine is set to record (as picked, "*" for the main one of all screens).</summary>
    public string DeviceName => Display?.DeviceName ?? _settings.MonitorDeviceName;

    public void SwitchDisplay(string deviceName)
    {
        _settings.MonitorDeviceName = deviceName;
        RequestRestart("switching screen");
    }

    /// <summary>Restarts FFmpeg with new Studio layers. The replay buffer is kept.</summary>
    public void SetStudio(StudioScene? scene)
    {
        _studio = scene;
        StudioError = null;
        _studioFailures = 0;
        RequestRestart("Studio layers changed");
    }

    public CaptureSession? GetSession(int id)
    {
        lock (_sessionsGate) return _sessions.GetValueOrDefault(id);
    }

    public void Dispose()
    {
        _stop = true;
        _wake.Set();
        KillProcess();
        if (_supervisor.IsAlive) _supervisor.Join(3000);
        _nudge.Dispose();
        SetState(VideoEngineState.Stopped);
    }

    private void SetState(VideoEngineState s)
    {
        if (State == s) return;
        State = s;
        try { StateChanged?.Invoke(); } catch (Exception ex) { Log.Error("StateChanged handler", ex); }
    }

    private void Supervise()
    {
        int backoffMs = 1000;
        while (!_stop)
        {
            _restartRequested = false;
            long started = Clock.NowHns();
            try
            {
                RunOnce();
            }
            catch (Exception ex)
            {
                LastError = ex.Message;
                Log.Error("Video capture run failed", ex);
            }
            if (_stop) break;

            bool healthy = Clock.NowHns() - started > Clock.SecondsToHns(30);
            // A run that recorded something only hit a hiccup (a game hogging the PC for a moment): come straight back,
            // every second spent waiting is missing from the replay.
            if (healthy || _restartRequested || _runGotFrames) backoffMs = 1000;
            if (_runUsedStudio && !healthy && !_restartRequested && ++_studioFailures >= 2)
            {
                StudioError = LastError ?? "FFmpeg could not start with the layers";
                Log.Warn($"Recording without Studio layers from now on: {StudioError}");
            }
            else if (healthy)
            {
                _studioFailures = 0;
            }
            if (!_runGotFrames && !_restartRequested && !_runUsedStudio && NextModeAfterFailure()) backoffMs = 1000;
            else if (_runGotFrames) _modeFailures = 0;
            SetState(_restartRequested ? VideoEngineState.Restarting : VideoEngineState.Failed);
            _wake.Reset();
            _wake.Wait(_restartRequested ? 300 : backoffMs);
            backoffMs = Math.Min(backoffMs * 2, 4_000);
        }
    }

    /// <summary>Two starts in a row without a single frame: try the next way of recording. True when it switched.</summary>
    private bool NextModeAfterFailure()
    {
        if (_retrying)
        {
            // The best way still doesn't work: straight back to the one that did, and wait longer next time.
            _retrying = false;
            _modeIndex = _workingIndex;
            _modeFailures = 0;
            _demotedAtHns = Clock.NowHns();
            _retryAfterHns = Math.Min(_retryAfterHns * 3, Clock.SecondsToHns(3 * 3600));
            Log.Info($"The faster way of recording still doesn't start, back to {_modes[_modeIndex].Label}");
            return true;
        }
        if (++_modeFailures < 2 || _modeIndex >= _modes.Count - 1) return false;
        _demotedAtHns = Clock.NowHns();
        var failed = _modes[_modeIndex];
        var next = _modes[++_modeIndex];
        _modeFailures = 0;
        Log.Warn($"Recording with {failed.Label} didn't start twice, switching to {next.Label}");
        if (next.Encoder == "libx264" && failed.Encoder != "libx264")
        {
            string card = failed.Encoder.EndsWith("_nvenc", StringComparison.Ordinal) ? "NVIDIA" : "AMD";
            FallbackNote = $"The {card} encoder didn't start on this PC, so Snappy records with the CPU encoder, which is heavier. " +
                           "Updating the graphics driver may fix this.";
        }
        return true;
    }

    private void RunOnce()
    {
        SetState(VideoEngineState.Starting);
        Display = Displays.ResolveFor(_settings)
                  ?? throw new InvalidOperationException("No monitor found to capture");
        string modesFor = $"{Display.AdapterIndex}|{Display.VendorId}";
        if (modesFor != _modesFor)
        {
            _modes = FfmpegArgs.CaptureModes(_preferredEncoder, Display);
            _modesFor = modesFor;
            _modeIndex = 0;
            _modeFailures = 0;
            FallbackNote = null;
        }
        if (_tryBest)
        {
            _tryBest = false;
            _retrying = true;
            _workingIndex = _modeIndex;
            _modeIndex = 0;
            _modeFailures = 0;
        }
        var mode = _modes[_modeIndex];
        EncoderName = mode.Encoder;
        _runGotFrames = false;

        int sessionId = Interlocked.Increment(ref _sessionCounter);
        StudioPipeline? studio = null;
        if (_studio is { IsActive: true } scene && StudioError == null)
        {
            var (outW, outH) = FfmpegArgs.OutputSize(_settings, Display);
            studio = StudioPipeline.TryCreate(scene, outW, outH, _settings.Fps, sessionId, out string? studioError);
            if (studioError != null) StudioError = studioError;
        }
        using var studioScope = studio;
        _runUsedStudio = studio != null;

        var session = new CaptureSession
        {
            Id = sessionId,
            // Frames that reach the encoder another way may be encoded slightly differently, so they never share a file.
            CodecKey = $"{mode.Encoder}|{(FfmpegArgs.FramesStayOnGpu(_settings, Display, mode, studio != null) ? "gpu" : "memory")}|{Display.Width}x{Display.Height}|{_settings.OutputHeight}|{_settings.Fps}",
            FrameDurationHns = Clock.HnsPerSecond / _settings.Fps,
        };
        lock (_sessionsGate) _sessions[session.Id] = session;

        // FFmpeg writes into a pipe with room for a few seconds of video. The default pipe holds 4 KB, so FFmpeg had to
        // wait for Snappy every few kilobytes, and while it waited Windows dropped the screen frames arriving meanwhile.
        string pipeName = $"snappy-video-{Environment.ProcessId}-{sessionId}";
        using var pipe = new NamedPipeServerStream(pipeName, PipeDirection.In, 1, PipeTransmissionMode.Byte,
            PipeOptions.None, 8 << 20, 0);
        string arguments = FfmpegArgs.BuildCapture(_settings, Display, mode, studio, @"\\.\pipe\" + pipeName);
#if DEBUG
        // Development only: SNAPPY_BREAK_CAPTURE=n makes the first n ways of recording fail, to test the fallback.
        // SNAPPY_BREAK_SECONDS=s only breaks them during the first s seconds, like a PC that just booted.
        bool stillBroken = !double.TryParse(Environment.GetEnvironmentVariable("SNAPPY_BREAK_SECONDS"), out double breakFor)
                           || (DateTime.Now - Process.GetCurrentProcess().StartTime).TotalSeconds < breakFor;
        if (double.TryParse(Environment.GetEnvironmentVariable("SNAPPY_RETRY_SECONDS"), out double retry)) _retryAfterHns = Math.Min(_retryAfterHns, Clock.SecondsToHns(retry));
        if (int.TryParse(Environment.GetEnvironmentVariable("SNAPPY_BREAK_CAPTURE"), out int broken) && _modeIndex < broken && stillBroken)
            arguments = arguments.Replace("-c:v ", "-c:v broken_");
#endif
        var psi = new ProcessStartInfo(AppPaths.FfmpegExe, arguments)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardError = true,
            RedirectStandardInput = true,
        };
        Log.Info($"Starting capture session {session.Id}: {Display.Label} on {Display.AdapterName}, {mode.Label}, {_settings.Fps} fps, {_settings.BitrateMbps} Mbps");
        Log.Info($"ffmpeg {psi.Arguments}");

        using var proc = Process.Start(psi) ?? throw new InvalidOperationException("Could not start ffmpeg");
        _proc = proc;
        ChildProcessJob.Attach(proc);
        // Above normal only while FFmpeg just passes textures along. When it copies frames or encodes on the CPU it
        // does real work, and above normal would take that time straight from the game.
        // Below normal was tried for the processor encoder and made things far worse: under a busy game it fell so far
        // behind that clips turned into slideshows, while the game didn't gain a single frame. Normal keeps both smooth.
        var priority = FfmpegArgs.FramesStayOnGpu(_settings, Display, mode, studio != null) ? ProcessPriorityClass.AboveNormal
            : ProcessPriorityClass.Normal;
        try { proc.PriorityClass = priority; } catch { }
        GpuPriority.Raise(proc);

        lock (_stderrTail) _stderrTail.Clear();
        proc.ErrorDataReceived += (_, e) =>
        {
            if (string.IsNullOrWhiteSpace(e.Data)) return;
            lock (_stderrTail)
            {
                _stderrTail.Enqueue(e.Data);
                while (_stderrTail.Count > 30) _stderrTail.Dequeue();
            }
        };
        proc.BeginErrorReadLine();

        var demux = new TsDemuxer((packets, pts90k, key, arrival) =>
        {
            _runGotFrames = true;
            session.Observe(arrival, CaptureSession.Pts90kToHns(pts90k));
            long host = session.HostTimeHns(pts90k);
            Ring.Append(packets, host, session.FrameDurationHns, key ? RingArena.FlagKeyframe : 0, session.Id, pts90k);
            if (!key) CountFrame(packets.Length);
        });

        Interlocked.Exchange(ref _lastDataHns, Clock.NowHns());
        using var watchdog = new System.Threading.Timer(_ => Watchdog(proc), null, 1000, 1000);
        _nudge.Display = Display;
#if DEBUG
        if (Environment.GetEnvironmentVariable("SNAPPY_NO_NUDGE") == "1") _nudge.Display = null;
#endif
        // Reading promptly keeps FFmpeg from ever waiting on a full pipe, which would hold up the next frame.
        Thread.CurrentThread.Priority = ThreadPriority.AboveNormal;

        var connecting = pipe.WaitForConnectionAsync();
        while (true)
        {
            // FFmpeg dying while it connects closes the pipe under us; that's handled below like any failed start.
            try { if (connecting.Wait(100)) break; }
            catch (AggregateException) { break; }
            if (proc.HasExited || _stop || _restartRequested) break;
        }
        if (!pipe.IsConnected)
        {
            try { if (!proc.HasExited) proc.Kill(true); } catch { }
            proc.WaitForExit(2000);
            _nudge.Display = null;
            Thread.CurrentThread.Priority = ThreadPriority.Normal;
            _proc = null;
            string why;
            lock (_stderrTail) why = string.Join(" | ", _stderrTail);
            if (!_stop && !_restartRequested)
            {
                LastError = why.Length > 0 ? why : $"ffmpeg exited with code {(proc.HasExited ? proc.ExitCode : -1)}";
                Log.Warn($"Capture session {session.Id} ended before sending video: {LastError}");
            }
            return;
        }

        var stdout = pipe;
        var buf = new byte[1 << 16];
        long nextEvict = 0;
        int n;
        while ((n = ReadSome(stdout, buf)) > 0)
        {
            long now = Clock.NowHns();
            Interlocked.Exchange(ref _lastDataHns, now);
            demux.Feed(buf.AsSpan(0, n), now);
            session.PatPacket ??= demux.PatPacket;
            session.PmtPacket ??= demux.PmtPacket;
            if (State != VideoEngineState.Recording && Ring.Count > 0)
            {
                SetState(VideoEngineState.Recording);
                if (_modeIndex == 0)
                {
                    if (_retrying) Log.Info("Recording the faster way again");
                    _retrying = false;
                    _retryAfterHns = FirstRetryHns;
                    FallbackNote = null;
                }
            }
            if (now > nextEvict)
            {
                ReportHealth(now);
                if (_modeIndex > 0 && !_tryBest && now - _demotedAtHns > _retryAfterHns)
                {
                    _tryBest = true;
                    RequestRestart($"trying {_modes[0].Label} again");
                }
                Ring.EvictOlderThan(now - _bufferHns);
                PruneSessions();
                nextEvict = now + Clock.HnsPerSecond;
            }
        }

        _nudge.Display = null;
        Thread.CurrentThread.Priority = ThreadPriority.Normal;
        proc.WaitForExit(2000);
        _proc = null;
        string tail;
        lock (_stderrTail) tail = string.Join(" | ", _stderrTail);
        if (!_stop && !_restartRequested)
        {
            LastError = tail.Length > 0 ? tail : $"ffmpeg exited with code {(proc.HasExited ? proc.ExitCode : -1)}";
            Log.Warn($"Capture session {session.Id} ended: {LastError}");
        }
    }

    /// <summary>A pipe that breaks because FFmpeg was stopped simply ends the read.</summary>
    private static int ReadSome(Stream s, byte[] buffer)
    {
        try { return s.Read(buffer, 0, buffer.Length); }
        catch (IOException) { return 0; }
        catch (ObjectDisposedException) { return 0; }
    }

    private void Watchdog(Process proc)
    {
        long silentFor = Clock.NowHns() - Interlocked.Read(ref _lastDataHns);
        // A still screen is kept moving by the nudge, so six silent seconds mean FFmpeg itself is stuck.
        if (silentFor > Clock.SecondsToHns(6) && !proc.HasExited)
        {
            Log.Warn("Capture stalled (no frames for 6s), restarting ffmpeg");
            try { proc.Kill(true); } catch { }
        }
    }

    private void PruneSessions()
    {
        // Session ids only grow, so everything older than the oldest buffered frame's session is gone.
        int oldest = Ring.OldestSession ?? _sessionCounter;
        lock (_sessionsGate)
            foreach (int id in _sessions.Keys.Where(id => id < oldest && id != _sessionCounter).ToList())
                _sessions.Remove(id);
    }

    private void KillProcess()
    {
        var p = _proc;
        if (p == null) return;
        try { if (!p.HasExited) p.Kill(true); } catch { }
    }
}

/// <summary>Kernel job object: if Snappy dies for any reason, Windows kills its FFmpeg child immediately.</summary>
internal static class ChildProcessJob
{
    private static readonly Lazy<IntPtr> Job = new(CreateJob);

    public static void Attach(Process p)
    {
        try { AssignProcessToJobObject(Job.Value, p.Handle); } catch { }
    }

    private static IntPtr CreateJob()
    {
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        info.BasicLimitInformation.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        int len = Marshal.SizeOf(info);
        IntPtr ptr = Marshal.AllocHGlobal(len);
        Marshal.StructureToPtr(info, ptr, false);
        SetInformationJobObject(job, 9 /* JobObjectExtendedLimitInformation */, ptr, (uint)len);
        Marshal.FreeHGlobal(ptr);
        return job;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IO_COUNTERS { public ulong a, b, c, d, e, f; }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr CreateJobObject(IntPtr a, string? name);
    [DllImport("kernel32.dll")] private static extern bool SetInformationJobObject(IntPtr job, int cls, IntPtr info, uint len);
    [DllImport("kernel32.dll")] private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
}
