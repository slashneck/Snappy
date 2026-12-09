using System.Buffers;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using Snappy.Audio;
using Snappy.Core;
using Snappy.Library;
using Snappy.Video;

namespace Snappy.Clips;

public sealed record ClipResult(bool Success, string? FilePath, double DurationSeconds, string AppName, string? Error);

/// <summary>
/// Turns the RAM buffers into an .mp4: cuts video at a keyframe, cuts every audio track to the exact same
/// QPC time range, then lets FFmpeg remux (video is copied bit-for-bit, audio encoded to AAC).
/// This is the only moment Snappy writes to disk.
/// </summary>
public static class ClipWriter
{
    /// <summary>A program track this quiet made no sound worth its own track.</summary>
    private const int QuietTrack = 200; // out of 32767

    /// <summary>A finished wav on disk, plus how it should show up in the clip.</summary>
    private sealed record Track(string Path, string Title, int VolumePercent, bool InMix, bool Mono);

    public static async Task<ClipResult> SaveAsync(VideoEngine video, AudioSource? desktop, AudioSource? mic,
        IReadOnlyList<ProcessAudioSource>? programs, AppSettings settings, int seconds, string appName,
        IReadOnlyList<long>? markers = null, IReadOnlyList<VideoEngine>? otherScreens = null, CancellationToken ct = default)
    {
        string tempDir = Path.Combine(Path.GetTempPath(), "Snappy", Guid.NewGuid().ToString("N"));
        try
        {
            Directory.CreateDirectory(tempDir);
            long endHns = Clock.NowHns();
            long wantedStart = endHns - Clock.SecondsToHns(seconds);

            string tsPath = Path.Combine(tempDir, "video.ts");
            var runs = WriteVideo(video, wantedStart, tempDir);
            if (runs.Count == 0) return new ClipResult(false, null, 0, appName, "Nothing has been recorded yet");
            (long StartHns, long EndHns)? cut = (runs[0].StartHns, runs[^1].EndHns);
            if (runs.Count == 1) tsPath = runs[0].Path;
            else
            {
                tsPath = Path.Combine(tempDir, "joined.mp4");
                string? joinError = await JoinAsync(runs, video.EncoderName, settings, tsPath, ct);
                if (joinError != null) return new ClipResult(false, null, 0, appName, joinError);
            }
            // every screen: the others' video for the same seconds, all of them laid out like the desktop is
            List<ClipScreen>? screens = null;
            if (otherScreens is { Count: > 0 } && video.Display != null)
            {
                var composed = await ComposeScreensAsync(video, tsPath, cut.Value, otherScreens, settings, tempDir, ct);
                if (composed != null) (tsPath, screens) = composed.Value;
            }

            bool byProgram = settings.SeparateAudioTracks && settings.SplitAudioByProgram && programs is { Count: > 0 };
            var tracks = new List<Track>();
            if (desktop != null)
            {
                string p = Path.Combine(tempDir, "desktop.wav");
                WriteWav(desktop, cut.Value.StartHns, cut.Value.EndHns, p);
                tracks.Add(new Track(p, "Desktop", settings.DesktopVolumePercent, true, false));
            }
            if (byProgram)
            {
                // Programs carry the desktop sound between them, so they only join the mix when there is no desktop track.
                var taken = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "Desktop", "Mic", "Mix" };
                int index = 0;
                foreach (var program in programs!)
                {
                    string p = Path.Combine(tempDir, $"program{index++}.wav");
                    if (WriteWav(program, cut.Value.StartHns, cut.Value.EndHns, p) < QuietTrack)
                    {
                        TryDelete(p); // it was running but stayed quiet through these seconds
                        continue;
                    }
                    string title = program.Name;
                    for (int n = 2; !taken.Add(title); n++) title = $"{program.Name} {n}";
                    tracks.Add(new Track(p, title, settings.DesktopVolumePercent, desktop == null, false));
                }
            }
            if (mic != null)
            {
                string p = Path.Combine(tempDir, "mic.wav");
                WriteWav(mic, cut.Value.StartHns, cut.Value.EndHns, p);
                tracks.Add(new Track(p, "Mic", settings.MicVolumePercent, true, mic.Channels == 1));
            }

            string folder = Path.Combine(settings.ClipsFolder, appName);
            Directory.CreateDirectory(folder);
            string finalPath = UniquePath(folder, $"{appName} {DateTime.Now:yyyy-MM-dd HH-mm-ss}", ".mp4");
            string partPath = finalPath + ".part";

            string? error = await MuxAsync(tsPath, tracks, settings.SeparateAudioTracks, video.EncoderName, partPath, ct);
            if (error != null)
            {
                TryDelete(partPath);
                return new ClipResult(false, null, 0, appName, error);
            }
            File.Move(partPath, finalPath);
            var meta = new ClipMetaData { Screens = screens ?? new List<ClipScreen>() };
            if (markers is { Count: > 0 })
            {
                meta.Markers = markers.Where(m => m >= cut.Value.StartHns && m <= cut.Value.EndHns)
                    .Select(m => Math.Round(Clock.HnsToSeconds(m - cut.Value.StartHns), 2))
                    .ToList();
            }
            if (!meta.IsEmpty) ClipMeta.Write(finalPath, meta);
            double dur = Clock.HnsToSeconds(cut.Value.EndHns - cut.Value.StartHns);
            Log.Info($"Saved clip {finalPath} ({dur:F1}s)");
            return new ClipResult(true, finalPath, dur, appName, null);
        }
        catch (Exception ex)
        {
            Log.Error("Saving clip failed", ex);
            return new ClipResult(false, null, 0, appName, ex.Message);
        }
        finally
        {
            try { Directory.Delete(tempDir, recursive: true); } catch { }
        }
    }

    /// <summary>A stretch of the clip from one kind of recording, written to its own file.</summary>
    private sealed record VideoRun(string Path, long StartHns, long EndHns);

    /// <summary>
    /// Writes the clip's video from the RAM buffer. Usually that's one run of frames, copied as they are. When the
    /// recorded screen was switched (another size, another graphics card) the frames before and after can't share one
    /// file, so each run gets its own and they're joined afterwards. Never more than a few: older ones are left out.
    /// </summary>
    private static List<VideoRun> WriteVideo(VideoEngine video, long wantedStartHns, string dir)
    {
        var runs = new List<VideoRun>();
        var entries = video.Ring.Snapshot();
        if (entries.Length == 0) return runs;
        int end = entries.Length - 1;
        while (end >= 0 && runs.Count < 4)
        {
            // walk back from here while sessions stay format-compatible
            var latest = video.GetSession(entries[end].Session);
            if (latest == null) break;
            int first = end;
            while (first > 0)
            {
                var s = video.GetSession(entries[first - 1].Session);
                if (s == null || s.CodecKey != latest.CodecKey) break;
                first--;
            }
            var run = WriteRun(video, entries, first, end, wantedStartHns, Path.Combine(dir, $"video{runs.Count}.ts"));
            if (run == null) break;
            runs.Insert(0, run);
            // this run already reaches back far enough, or there's nothing older
            if (run.StartHns <= wantedStartHns || first == 0) break;
            end = first - 1;
        }
        return runs;
    }

    private static VideoRun? WriteRun(VideoEngine video, RingArena.Entry[] entries, int first, int last, long wantedStartHns, string path)
    {
        // Start at the last keyframe at/before the requested start (so the clip is never shorter than asked).
        int start = -1;
        for (int i = first; i <= last; i++)
        {
            if ((entries[i].Flags & RingArena.FlagKeyframe) == 0) continue;
            long t = video.GetSession(entries[i].Session)!.HostTimeHns(entries[i].Aux);
            if (t <= wantedStartHns || start < 0) start = i;
            if (t > wantedStartHns) break;
        }
        if (start < 0) return null;

        using var fs = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.None, 1 << 20);
        byte[] buf = ArrayPool<byte>.Shared.Rent(1 << 20);
        try
        {
            long clipStart = 0, clipEnd = 0, lastPts = long.MinValue;
            int continuity = 0, currentSession = -1;
            long delta90k = 0;
            bool wroteAny = false, needKeyframe = true;

            for (int i = start; i <= last; i++)
            {
                var e = entries[i];
                var session = video.GetSession(e.Session);
                if (session == null) continue;
                if (needKeyframe && (e.Flags & RingArena.FlagKeyframe) == 0) continue;

                if (buf.Length < e.Length)
                {
                    ArrayPool<byte>.Shared.Return(buf);
                    buf = ArrayPool<byte>.Shared.Rent(e.Length);
                }
                if (!video.Ring.TryRead(e, buf))
                {
                    needKeyframe = true; // overwritten under us (only possible at the very oldest frames)
                    continue;
                }

                long host = session.HostTimeHns(e.Aux);
                if (!wroteAny)
                {
                    clipStart = host;
                    fs.Write(session.PatPacket ?? throw new InvalidOperationException("Stream headers missing"));
                    fs.Write(session.PmtPacket ?? throw new InvalidOperationException("Stream headers missing"));
                }
                if (e.Session != currentSession)
                {
                    // One constant shift per session: timeline = 1 s + (host time - clip start).
                    currentSession = e.Session;
                    delta90k = 90_000 + (session.OffsetHns - clipStart) * 9 / 1000;
                }

                long newPts = e.Aux + delta90k;
                if (newPts <= lastPts) continue; // overlap at a session boundary
                lastPts = newPts;

                TsDemuxer.RetimeAccessUnit(buf.AsSpan(0, e.Length), delta90k, ref continuity);
                fs.Write(buf, 0, e.Length);
                wroteAny = true;
                needKeyframe = false;
                clipEnd = host + e.DurationHns;
            }
            return wroteAny ? new VideoRun(path, clipStart, clipEnd) : null;
        }
        finally
        {
            ArrayPool<byte>.Shared.Return(buf);
        }
    }

    /// <summary>
    /// Lays audio chunks onto the clip timeline by their QPC timestamps. Gaps (e.g. loopback delivers nothing while
    /// the PC is silent) become silence; tiny jitter is ignored so the waveform stays continuous.
    /// Returns the loudest sample it wrote, which tells a program track apart from a silent one.
    /// </summary>
    private static int WriteWav(IAudioTrackSource src, long startHns, long endHns, string path)
    {
        int rate = AudioSource.SampleRate, ch = src.Channels, block = src.BlockAlign;
        long totalFrames = (endHns - startHns) * rate / Clock.HnsPerSecond;
        int tolerance = rate / 100; // 10 ms

        using var fs = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.None, 1 << 18);
        using (var w = new BinaryWriter(fs, Encoding.ASCII, leaveOpen: true))
        {
            long dataBytes = totalFrames * block;
            w.Write("RIFF"u8); w.Write((uint)(36 + dataBytes)); w.Write("WAVE"u8);
            w.Write("fmt "u8); w.Write(16); w.Write((short)1); w.Write((short)ch); w.Write(rate);
            w.Write(rate * block); w.Write((short)block); w.Write((short)16);
            w.Write("data"u8); w.Write((uint)dataBytes);
        }

        var entries = src.Ring.Snapshot(startHns - Clock.SecondsToHns(1));
        byte[] chunk = new byte[1 << 16];
        byte[] zeros = new byte[1 << 16];
        long written = 0;
        int peak = 0;

        void Silence(long frames)
        {
            long bytes = Math.Min(frames, totalFrames - written) * block;
            while (bytes > 0)
            {
                int n = (int)Math.Min(bytes, zeros.Length);
                fs.Write(zeros, 0, n);
                bytes -= n;
            }
            written = Math.Min(totalFrames, written + frames);
        }

        foreach (var e in entries)
        {
            if (written >= totalFrames) break;
            if (e.Length > chunk.Length) chunk = new byte[e.Length];
            if (!src.Ring.TryRead(e, chunk)) continue;

            long frames = e.Length / block;
            long at = (e.TimeHns - startHns) * rate / Clock.HnsPerSecond;
            long skip = 0;
            long diff = at - written;
            if (diff > tolerance) Silence(diff);
            else if (diff < -tolerance) skip = -diff; // overlaps what we already wrote

            if (skip >= frames) continue;
            long take = Math.Min(frames - skip, totalFrames - written);
            if (take <= 0) break;
            var span = chunk.AsSpan((int)(skip * block), (int)(take * block));
            foreach (short sample in MemoryMarshal.Cast<byte, short>(span))
            {
                int level = Math.Abs((int)sample);
                if (level > peak) peak = level;
            }
            fs.Write(span);
            written += take;
        }
        if (written < totalFrames) Silence(totalFrames - written);
        return peak;
    }

    /// <summary>
    /// Builds the audio layout: track 1 is always the mix a player will use, and with separate tracks switched on
    /// every source (desktop, each program, mic) follows as its own track to edit later.
    /// </summary>
    private static async Task<string?> JoinAsync(List<VideoRun> runs, string encoder, AppSettings settings, string outPath, CancellationToken ct)
    {
        var size = await ProbeSizeAsync(runs[^1].Path, ct);
        if (size == null) return "Couldn't read the recording";
        var (w, h) = size.Value;
        var psi = new ProcessStartInfo(AppPaths.FfmpegExe) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true, RedirectStandardInput = true };
        var a = psi.ArgumentList;
        foreach (var s in new[] { "-hide_banner", "-loglevel", "error", "-nostdin", "-protocol_whitelist", "file,pipe", "-y" }) a.Add(s);
        foreach (var r in runs) { a.Add("-i"); a.Add(r.Path); }
        string Sec(long hns) => Clock.HnsToSeconds(hns).ToString("0.###", CultureInfo.InvariantCulture);
        var parts = new List<string>();
        for (int i = 0; i < runs.Count; i++)
        {
            string chain = $"[{i}:v]scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps={settings.Fps}";
            if (i < runs.Count - 1 && runs[i + 1].StartHns > runs[i].EndHns) chain += $",tpad=stop_mode=clone:stop_duration={Sec(runs[i + 1].StartHns - runs[i].EndHns)}";
            parts.Add(chain + $"[p{i}]");
        }
        a.Add("-filter_complex");
        a.Add(string.Join(';', parts) + ";" + string.Concat(Enumerable.Range(0, runs.Count).Select(i => $"[p{i}]")) + $"concat=n={runs.Count}:v=1:a=0,format=yuv420p[v]");
        a.Add("-map"); a.Add("[v]");
        foreach (var s in Library.EditExporter.VideoEncodeArgs(encoder, (long)(settings.BitrateMbps * 1_000_000))) a.Add(s);
        a.Add(outPath);
        using var proc = Process.Start(psi)!;
        proc.StandardInput.Close();
        string err = await proc.StandardError.ReadToEndAsync(ct);
        await proc.WaitForExitAsync(ct);
        if (proc.ExitCode == 0) return null;
        Log.Warn($"Joining a clip across a screen switch failed: {err.Trim()}");
        return "Couldn't join the clip across the screen switch";
    }

    /// <summary>
    /// A clip of every screen: each screen's video for the clip's seconds, placed where that screen is on the desktop
    /// (scaled down together only if the whole thing is wider than an encoder can take), into one picture. Returns
    /// that picture's file and where each screen ended up in it, or null to keep only the main screen.
    /// </summary>
    private static async Task<(string Path, List<ClipScreen> Screens)?> ComposeScreensAsync(VideoEngine main, string mainPath,
        (long StartHns, long EndHns) cut, IReadOnlyList<VideoEngine> others, AppSettings settings, string dir, CancellationToken ct)
    {
        var inputs = new List<(string Path, DisplayInfo Display, long StartHns)> { (mainPath, main.Display!, cut.StartHns) };
        for (int i = 0; i < others.Count; i++)
        {
            var other = others[i];
            if (other.Display == null) continue;
            string own = Directory.CreateDirectory(Path.Combine(dir, $"screen{i}")).FullName;
            var runs = WriteVideo(other, cut.StartHns, own);
            if (runs.Count == 0) continue;
            string file = runs[0].Path;
            if (runs.Count > 1)
            {
                file = Path.Combine(dir, $"screen{i}-joined.mp4");
                if (await JoinAsync(runs, other.EncoderName, settings, file, ct) != null) continue;
            }
            inputs.Add((file, other.Display, runs[0].StartHns));
        }
        if (inputs.Count < 2) return null;

        // the desktop's layout, scaled down together only as far as needed to fit an encoder
        int left = inputs.Min(x => x.Display.X), top = inputs.Min(x => x.Display.Y);
        int right = inputs.Max(x => x.Display.X + x.Display.Width), bottom = inputs.Max(x => x.Display.Y + x.Display.Height);
        int fullW = right - left, fullH = bottom - top;
        // Always H.264: Snappy's player (and most others) can't show HEVC. Graphics card encoders stop at 4096 pixels,
        // so a wider picture is encoded by the processor instead, up to 8192.
        string encoder = main.EncoderName;
        int limit = 8192;
        if (fullW > 4096 || fullH > 4096) encoder = "libx264";
        double f = Math.Min(1, Math.Min(limit / (double)fullW, limit / (double)fullH));
        int Even(double v) => Math.Max(2, (int)Math.Round(v / 2) * 2);
        int outW = Even(fullW * f), outH = Even(fullH * f);

        var screens = new List<ClipScreen>();
        var psi = new ProcessStartInfo(AppPaths.FfmpegExe) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true, RedirectStandardInput = true };
        var a = psi.ArgumentList;
        foreach (var s in new[] { "-hide_banner", "-loglevel", "error", "-nostdin", "-protocol_whitelist", "file,pipe", "-y" }) a.Add(s);
        // decoded on the graphics card where it can, which is most of the time this takes
        foreach (var x in inputs) { a.Add("-hwaccel"); a.Add("auto"); a.Add("-i"); a.Add(x.Path); }
        string Sec(double v) => v.ToString("0.###", CultureInfo.InvariantCulture);
        double length = Clock.HnsToSeconds(cut.EndHns - cut.StartHns);
        var chains = new List<string> { $"color=c=black:s={outW}x{outH}:r={settings.Fps}:d={Sec(length)}[bg]" };
        string last = "bg";
        for (int i = 0; i < inputs.Count; i++)
        {
            var (_, d, start) = inputs[i];
            int x = (int)Math.Round((d.X - left) * f / 2) * 2, y = (int)Math.Round((d.Y - top) * f / 2) * 2, w = Even(d.Width * f), h = Even(d.Height * f);
            if (x + w > outW) x = outW - w;
            if (y + h > outH) y = outH - h;
            screens.Add(new ClipScreen { Name = d.DeviceName.Replace(@"\\.\DISPLAY", "Screen "), X = x, Y = y, W = w, H = h, Primary = d.IsPrimary });
            // each screen on the clip's own clock: one that started recording later waits on its first picture
            double late = Clock.HnsToSeconds(start - cut.StartHns);
            string chain = $"[{i}:v]scale={w}:{h},setsar=1,fps={settings.Fps}";
            if (late > 0.01) chain += $",tpad=start_mode=clone:start_duration={Sec(late)}";
            else if (late < -0.01) chain += $",trim=start={Sec(-late)},setpts=PTS-STARTPTS";
            chains.Add(chain + $",tpad=stop_mode=clone:stop_duration=2[s{i}]");
            chains.Add($"[{last}][s{i}]overlay={x}:{y}:eof_action=pass:shortest=0[c{i}]");
            last = $"c{i}";
        }
        chains.Add($"[{last}]format=yuv420p[v]");
        a.Add("-filter_complex"); a.Add(string.Join(';', chains));
        a.Add("-map"); a.Add("[v]");
        a.Add("-t"); a.Add(Sec(length));
        // as many bits for the whole picture as the screens would get together
        long bitrate = (long)(settings.BitrateMbps * 1_000_000 * Math.Max(1, (double)outW * outH / (main.Display!.Width * (double)main.Display.Height)));
        if (encoder == "libx264") foreach (var s in new[] { "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p" }) a.Add(s);
        else foreach (var s in Library.EditExporter.VideoEncodeArgs(encoder, bitrate)) a.Add(s);
        string outPath = Path.Combine(dir, "screens.mp4");
        a.Add(outPath);
        using var proc = Process.Start(psi)!;
        proc.StandardInput.Close();
        string err = await proc.StandardError.ReadToEndAsync(ct);
        await proc.WaitForExitAsync(ct);
        if (proc.ExitCode != 0)
        {
            Log.Warn($"Putting the screens together failed, keeping the main screen only: {err.Trim()}");
            return null;
        }
        return (outPath, screens);
    }

    private static async Task<(int W, int H)?> ProbeSizeAsync(string path, CancellationToken ct)
    {
        var psi = new ProcessStartInfo(AppPaths.FfmpegExe) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true, RedirectStandardInput = true };
        foreach (var s in new[] { "-hide_banner", "-nostdin", "-i", path }) psi.ArgumentList.Add(s);
        using var proc = Process.Start(psi)!;
        proc.StandardInput.Close();
        string info = await proc.StandardError.ReadToEndAsync(ct);
        await proc.WaitForExitAsync(ct);
        var m = System.Text.RegularExpressions.Regex.Match(info, @"Video:.*?, (\d{2,5})x(\d{2,5})");
        return m.Success ? (int.Parse(m.Groups[1].Value), int.Parse(m.Groups[2].Value)) : null;
    }

    private static async Task<string?> MuxAsync(string tsPath, List<Track> tracks,
        bool separateTracks, string encoder, string outPath, CancellationToken ct)
    {
        var psi = new ProcessStartInfo(AppPaths.FfmpegExe)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardError = true,
            RedirectStandardInput = true,
        };
        var a = psi.ArgumentList;
        foreach (var s in new[] { "-hide_banner", "-loglevel", "error", "-nostdin", "-protocol_whitelist", "file,pipe", "-y", "-i", tsPath })
            a.Add(s);

        string Vol(int percent) => (percent / 100.0).ToString("0.###", CultureInfo.InvariantCulture);
        int mixCount = tracks.Count(t => t.InMix);
        var filters = new List<string>();
        var mixLabels = new List<string>();
        var ownLabels = new List<(string Label, string Title)>();

        int input = 0;
        foreach (var t in tracks)
        {
            bool feedsMix = t.InMix && mixCount >= 2;
            bool ownTrack = separateTracks || (t.InMix && mixCount < 2);
            if (!feedsMix && !ownTrack) continue;

            a.Add("-i");
            a.Add(t.Path);
            string tag = $"a{++input}";
            string chain = $"[{input}:a]volume={Vol(t.VolumePercent)}";
            // The same voice on both sides, at full level (aformat's upmix would take 3 dB off), and never clipped when
            // the mic is turned up.
            if (t.Mono) chain += ",pan=stereo|c0=c0|c1=c0";
            if (t.Mono && t.VolumePercent > 100) chain += ",alimiter=limit=0.97:latency=1";
            if (feedsMix && ownTrack)
            {
                filters.Add($"{chain},asplit=2[{tag}m][{tag}s]");
                mixLabels.Add($"[{tag}m]");
                ownLabels.Add(($"[{tag}s]", t.Title));
            }
            else
            {
                filters.Add($"{chain}[{tag}]");
                if (feedsMix) mixLabels.Add($"[{tag}]");
                else ownLabels.Add(($"[{tag}]", t.Title));
            }
        }

        var labels = new List<(string Label, string Title)>();
        if (mixLabels.Count >= 2)
        {
            filters.Add($"{string.Concat(mixLabels)}amix=inputs={mixLabels.Count}:normalize=0:duration=longest," +
                        "alimiter=limit=0.97:latency=1[mix]");
            bool classic = mixCount == 2 && tracks.Any(t => t.Title == "Desktop") && tracks.Any(t => t.Title == "Mic");
            labels.Add(("[mix]", classic ? "Desktop + Mic" : "Mix"));
        }
        labels.AddRange(ownLabels);
        if (filters.Count > 0) { a.Add("-filter_complex"); a.Add(string.Join(';', filters)); }

        a.Add("-map"); a.Add("0:v");
        foreach (var l in labels) { a.Add("-map"); a.Add(l.Label); }
        a.Add("-c:v"); a.Add("copy");
        if (encoder.StartsWith("hevc", StringComparison.Ordinal)) { a.Add("-tag:v"); a.Add("hvc1"); }
        if (labels.Count > 0) { a.Add("-c:a"); a.Add("aac"); a.Add("-b:a"); a.Add("192k"); }
        for (int i = 0; i < labels.Count; i++)
        {
            a.Add($"-metadata:s:a:{i}"); a.Add($"title={labels[i].Title}");
            a.Add($"-metadata:s:a:{i}"); a.Add($"handler_name={labels[i].Title}"); // MP4 only keeps the track name here
            a.Add($"-disposition:a:{i}"); a.Add(i == 0 ? "default" : "0");
        }
        a.Add("-movflags"); a.Add("+faststart");
        a.Add("-f"); a.Add("mp4");
        a.Add(outPath);

        using var proc = Process.Start(psi)!;
        try { proc.PriorityClass = ProcessPriorityClass.BelowNormal; } catch { } // never compete with the game
        Task<string> stderr = proc.StandardError.ReadToEndAsync(ct);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromMinutes(3));
        try
        {
            await proc.WaitForExitAsync(timeout.Token);
        }
        catch (OperationCanceledException)
        {
            try { proc.Kill(true); } catch { }
            return "Saving took too long and was cancelled";
        }
        string err = (await stderr).Trim();
        return proc.ExitCode == 0 ? null : $"FFmpeg mux failed ({proc.ExitCode}): {err}";
    }

    private static string UniquePath(string folder, string baseName, string ext)
    {
        string p = Path.Combine(folder, baseName + ext);
        for (int i = 2; File.Exists(p); i++) p = Path.Combine(folder, $"{baseName} ({i}){ext}");
        return p;
    }

    private static void TryDelete(string path)
    {
        try { File.Delete(path); } catch { }
    }
}
