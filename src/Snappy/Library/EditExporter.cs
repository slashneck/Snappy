using System.Diagnostics;
using System.Globalization;
using Snappy.Core;
using Snappy.Platform;

namespace Snappy.Library;

public sealed record CropSpec(int X, int Y, int Width, int Height);

/// <summary>Muted range in seconds on the source clip's timeline.</summary>
public sealed record RangeSpec(double Start, double End);

public sealed record AudioLaneSpec(int Track, double Volume, bool Muted, List<RangeSpec>? Mutes);

/// <summary>
/// Screen: for a clip of every screen, which one to keep ("" or null the main one, "screen-2"..., "all" side by side).
/// Only: the result is just that one screen (with the clip's sound) and nothing else; replacing the clip with it sends
/// its other screens to the Recycle Bin along with the original.
/// </summary>
public sealed record EditSpec(double Start, double End, string Mode, bool Replace, CropSpec? Crop, List<AudioLaneSpec>? Audio, string? Screen = null, bool Only = false);

/// <summary>
/// Applies the editor's changes in one FFmpeg pass: trim, crop and per-track audio edits (volume, mute, muted
/// ranges). The mixed track is rebuilt from the edited desktop and mic tracks. Video is copied when nothing
/// requires re-encoding.
/// </summary>
public static class EditExporter
{
    public static async Task<string> ExportAsync(string input, EditSpec spec, string encoder, IProgress<double>? progress, CancellationToken ct)
    {
        var info = await ClipMedia.ProbeAsync(input);
        double start = Math.Clamp(spec.Start, 0, Math.Max(0, info.Duration - 0.2));
        double end = spec.End <= 0 ? info.Duration : Math.Clamp(spec.End, start + 0.2, info.Duration);
        double duration = end - start;

        string dir = Path.GetDirectoryName(input)!;
        string title = Path.GetFileNameWithoutExtension(input);

        // A clip of every screen: one of its other screens, or all of them side by side, becomes a new clip. Its picture
        // is made on the processor (the graphics card is busy recording), with the clip's own sound.
        var allScreens = ClipMeta.Read(input).Screens.Where(x => x.File != null).ToList();
        var picked = string.IsNullOrEmpty(spec.Screen) || allScreens.Count < 2 ? null
            : spec.Screen == "all" ? allScreens
            : allScreens.Where(x => x.File == spec.Screen && x.File != "").ToList();
        if (picked is { Count: 0 }) picked = null;
        bool only = spec.Only && allScreens.Count > 1 && spec.Screen != "all";
        if (picked != null && spec.Replace && !only) throw new InvalidOperationException("Another screen, or all of them, is saved as a new clip");
        string label = picked == null ? only ? allScreens.FirstOrDefault(x => x.File == "")?.Name ?? "one screen" : "edit" : picked.Count > 1 ? "all screens" : picked[0].Name;

        string output = spec.Replace
            ? Path.Combine(dir, $".{title}.editing.mp4")
            : LibraryService.UniquePath(dir, $"{title} ({label})", ".mp4");

        var crop = spec.Crop != null && (picked == null || picked.Count == 1) ? ClampCrop(spec.Crop, info) : null;
        // one other screen as it was recorded: its video is copied and gets the clip's sound, no need to make it again
        var other = picked is { Count: 1 } && picked[0].File != "" && crop == null && spec.Mode != "precise" ? picked[0] : null;
        double otherFrom = 0, otherLate = 0, soundLate = 0;
        if (other != null)
        {
            double want = start - other.Offset;
            if (want > 0)
            {
                // a copy begins on a keyframe: that's where the new clip starts, sound and all
                otherFrom = await ClipMedia.KeyframeAtOrBeforeAsync(ClipScreens.PathOf(input, other.File!), want);
                double begins = otherFrom + other.Offset;
                soundLate = Math.Max(0, -begins);
                start = Math.Max(0, begins);
                duration = end - start;
            }
            else otherLate = -want; // it began recording a moment after the clip does
        }
        bool encodeVideo = crop != null || spec.Mode == "precise" || (picked != null && other == null);
        if (picked != null) encoder = "libx264";
        if (!encodeVideo && other == null && start > 0)
        {
            // The copied picture starts on the keyframe before the cut. Audio and markers have to start there too,
            // otherwise edited audio begins up to a second after the picture and the clip opens in silence.
            start = await ClipMedia.KeyframeAtOrBeforeAsync(input, start);
            duration = end - start;
        }

        string F(double v) => v.ToString("0.###", CultureInfo.InvariantCulture);
        // A tiny step past the keyframe, so rounding can never land just before it and pull in the previous one.
        string seek = (start > 0 && !encodeVideo ? start + 0.0002 : start).ToString("0.######", CultureInfo.InvariantCulture);
        var args = new List<string> { "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-progress", "pipe:1", "-nostats" };
        if (soundLate > 0.001) { args.Add("-itsoffset"); args.Add(F(soundLate)); }
        args.AddRange(new[] { "-ss", seek, "-t", F(duration), "-i", input });

        var filters = new List<string>();
        string videoMap = "0:v:0";
        string videoIn = "[0:v]";
        if (other != null)
        {
            if (otherLate > 0.001) { args.Add("-itsoffset"); args.Add(F(otherLate)); }
            if (otherFrom > 0) { args.Add("-ss"); args.Add((otherFrom + 0.0002).ToString("0.######", CultureInfo.InvariantCulture)); }
            args.AddRange(new[] { "-t", F(Math.Max(0.2, end - other.Offset - otherFrom)), "-i", ClipScreens.PathOf(input, other.File!) });
            videoMap = "1:v:0";
        }
        else if (picked != null)
        {
            // each screen on the edit's clock: its own video from (start - its offset), waiting on its first picture if
            // it began later, holding its last one if it stopped sooner
            var placed = new List<(string Label, ClipScreen Screen)>();
            int next = 1;
            foreach (var x in picked)
            {
                string chain;
                if (x.File == "") chain = "[0:v]setpts=PTS-STARTPTS";
                else
                {
                    args.Add("-i"); args.Add(ClipScreens.PathOf(input, x.File!));
                    double from = start - x.Offset;
                    chain = $"[{next++}:v]trim=start={F(Math.Max(0, from))},setpts=PTS-STARTPTS";
                    if (from < -0.01) chain += $",tpad=start_mode=clone:start_duration={F(-from)}";
                }
                string l = $"scr{placed.Count}";
                filters.Add(chain + $",tpad=stop_mode=clone:stop_duration=2[{l}]");
                placed.Add((l, x));
            }
            if (placed.Count == 1)
            {
                videoIn = $"[{placed[0].Label}]";
                if (crop == null) { filters.Add($"{videoIn}format=yuv420p[vout]"); videoMap = "[vout]"; }
            }
            else
            {
                int Even(double v) => Math.Max(2, (int)Math.Round(v / 2) * 2);
                int fullW = placed.Max(p => p.Screen.X + p.Screen.W), fullH = placed.Max(p => p.Screen.Y + p.Screen.H);
                double k = Math.Min(1, Math.Min(8192.0 / fullW, 8192.0 / fullH));
                string last = "bg";
                filters.Add($"color=c=black:s={Even(fullW * k)}x{Even(fullH * k)}:r=60:d={F(duration)}[bg]");
                for (int i = 0; i < placed.Count; i++)
                {
                    var (l, x) = placed[i];
                    filters.Add($"[{l}]scale={Even(x.W * k)}:{Even(x.H * k)},setsar=1[{l}s]");
                    filters.Add($"[{last}][{l}s]overlay={Even(x.X * k)}:{Even(x.Y * k)}:eof_action=pass:shortest=0[all{i}]");
                    last = $"all{i}";
                }
                filters.Add($"[{last}]format=yuv420p[vout]");
                videoMap = "[vout]";
            }
        }
        if (crop != null)
        {
            filters.Add($"{videoIn}crop={crop.Width}:{crop.Height}:{crop.X}:{crop.Y}[vout]");
            videoMap = "[vout]";
        }

        var audio = BuildAudio(info, spec.Audio ?? new List<AudioLaneSpec>(), start, duration, filters, out bool audioEdited);
        if (filters.Count > 0) { args.Add("-filter_complex"); args.Add(string.Join(';', filters)); }

        args.Add("-map"); args.Add(videoMap);
        foreach (var (map, _) in audio) { args.Add("-map"); args.Add(map); }

        if (encodeVideo)
        {
            long sourceBitrate = Math.Max(4_000_000, (long)(new FileInfo(input).Length * 8 / Math.Max(1, info.Duration)));
            if (picked != null) args.AddRange(new[] { "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-t", F(duration) });
            else args.AddRange(VideoEncodeArgs(encoder, sourceBitrate));
        }
        else
        {
            args.AddRange(new[] { "-c:v", "copy", "-avoid_negative_ts", "make_zero" });
        }
        AddAudioArgs(args, audio, audioEdited);
        args.AddRange(new[] { "-map_metadata", "0", "-movflags", "+faststart", "-f", "mp4", output });

        Log.Info($"Exporting edit of {input}: {F(start)}..{F(end)} crop={crop != null} audioEdited={audioEdited} encodeVideo={encodeVideo}");
        await RunAsync(args, duration, output, progress, ct);

        ClipMeta.CopyTrimmed(input, output, start, end);
        if (!spec.Replace)
        {
            KeepDate(input, output);
            return output;
        }

        DateTime created = File.GetCreationTimeUtc(input), written = File.GetLastWriteTimeUtc(input);
        var screens = ClipMeta.Read(input).Screens;
        ShellOps.SendToRecycleBin(input);
        ClipMeta.RecycleWith(input);
        if (only) ClipScreens.RecycleWith(input); // the original goes as a whole, every screen of it
        File.Move(output, input);
        ClipMeta.MoveWith(output, input);
        File.SetCreationTimeUtc(input, created);
        File.SetLastWriteTimeUtc(input, written); // both dates, or a copied clip loses its real one
        // its other screens, cut to the same stretch so they stay in step with it
        if (!only) await ClipScreens.RetrimAsync(input, screens, start, duration, ct);
        File.SetLastWriteTimeUtc(input, written);
        return input;
    }

    /// <summary>
    /// An edited copy keeps the date of the clip it came from, so cutting an old clip doesn't make it look new and it
    /// stays next to the original in the library.
    /// </summary>
    internal static void KeepDate(string source, string copy)
    {
        try
        {
            File.SetCreationTimeUtc(copy, File.GetCreationTimeUtc(source));
            File.SetLastWriteTimeUtc(copy, File.GetLastWriteTimeUtc(source));
        }
        catch (Exception ex)
        {
            Log.Warn($"Couldn't give {copy} the original's date: {ex.Message}");
        }
    }

    internal static void AddAudioArgs(List<string> args, List<(string Map, string Title)> audio, bool encode)
    {
        if (audio.Count == 0) return;
        args.AddRange(encode ? new[] { "-c:a", "aac", "-b:a", "192k" } : new[] { "-c:a", "copy" });
        for (int i = 0; i < audio.Count; i++)
        {
            if (audio[i].Title.Length > 0)
            {
                args.Add($"-metadata:s:a:{i}"); args.Add($"title={audio[i].Title}");
                args.Add($"-metadata:s:a:{i}"); args.Add($"handler_name={audio[i].Title}"); // MP4 keeps the track name here
            }
            args.Add($"-disposition:a:{i}"); args.Add(i == 0 ? "default" : "0");
        }
    }

    /// <summary>Runs FFmpeg with -progress on stdout. Deletes the output if anything goes wrong.</summary>
    internal static async Task RunAsync(List<string> args, double duration, string output, IProgress<double>? progress, CancellationToken ct)
    {
        var psi = ClipMedia.NewFfmpeg(args);
        psi.RedirectStandardOutput = true;
        using var proc = Process.Start(psi)!;
        try { proc.PriorityClass = ProcessPriorityClass.BelowNormal; } catch { }
        proc.StandardInput.Close();
        Task<string> stderr = proc.StandardError.ReadToEndAsync();

        try
        {
            string? line;
            while ((line = await proc.StandardOutput.ReadLineAsync(ct)) != null)
            {
                if (line.StartsWith("out_time_us=", StringComparison.Ordinal) && long.TryParse(line.AsSpan(12), out long us))
                    progress?.Report(Math.Clamp(us / 1_000_000.0 / Math.Max(0.1, duration), 0, 0.99));
            }
            await proc.WaitForExitAsync(ct);
        }
        catch
        {
            try { proc.Kill(true); } catch { }
            TryDelete(output);
            throw;
        }

        string err = (await stderr).Trim();
        if (proc.ExitCode != 0)
        {
            TryDelete(output);
            throw new InvalidOperationException($"FFmpeg failed: {err}");
        }
        progress?.Report(1);
    }

    /// <summary>
    /// Snappy clips carry [Desktop + Mic, Desktop, Mic]. Edits apply to the desktop and mic tracks and the first
    /// track is mixed again from them. Any other layout gets each track edited on its own.
    /// </summary>
    private static List<(string Map, string Title)> BuildAudio(ClipMediaInfo info, List<AudioLaneSpec> lanes, double start, double duration,
        List<string> filters, out bool edited)
    {
        var result = new List<(string, string)>();
        edited = lanes.Any(IsEdited);
        if (!edited)
        {
            foreach (var t in info.AudioTracks) result.Add(($"0:a:{t.Index}", t.Title));
            return result;
        }

        AudioLaneSpec LaneFor(int track) => lanes.FirstOrDefault(l => l.Track == track) ?? new AudioLaneSpec(track, 1, false, null);

        var programs = ProgramTracks(info);
        if (programs.Count > 1)
        {
            // The programs (and the mic) are the whole sound, so the first track is mixed again from them.
            var mixIn = new List<string>();
            foreach (var t in programs)
            {
                filters.Add($"[0:a:{t.Index}]{LaneFilter(LaneFor(t.Index), start, duration)},asplit=2[ap{t.Index}m][ap{t.Index}s]");
                mixIn.Add($"[ap{t.Index}m]");
                result.Add(($"[ap{t.Index}s]", t.Title));
            }
            filters.Add($"{string.Concat(mixIn)}amix=inputs={mixIn.Count}:normalize=0:duration=longest," +
                        "alimiter=limit=0.97:latency=1[amix]");
            result.Insert(0, ("[amix]", "Mix"));
            return result;
        }

        var (desktop, mic) = FindDesktopAndMic(info);
        if (desktop != null && mic != null)
        {
            filters.Add($"[0:a:{desktop.Index}]{LaneFilter(LaneFor(desktop.Index), start, duration)},asplit=2[ad1][ad2]");
            filters.Add($"[0:a:{mic.Index}]{LaneFilter(LaneFor(mic.Index), start, duration)},aformat=channel_layouts=stereo,asplit=2[am1][am2]");
            filters.Add("[ad1][am1]amix=inputs=2:normalize=0:duration=longest,alimiter=limit=0.97:latency=1[amix]");
            result.Add(("[amix]", "Desktop + Mic"));
            result.Add(("[ad2]", "Desktop"));
            result.Add(("[am2]", "Mic"));
            return result;
        }

        foreach (var t in info.AudioTracks)
        {
            filters.Add($"[0:a:{t.Index}]{LaneFilter(LaneFor(t.Index), start, duration)}[a{t.Index}]");
            result.Add(($"[a{t.Index}]", t.Title));
        }
        return result;
    }

    /// <summary>
    /// A single track with the editor's audio changes applied, for copies where only the first track matters
    /// (players and Discord only play that one). Returns what to map, or null when the clip has no sound.
    /// </summary>
    internal static string? BuildMix(ClipMediaInfo info, List<AudioLaneSpec> lanes, double start, double duration, List<string> filters)
    {
        if (info.AudioTracks.Count == 0) return null;
        if (!lanes.Any(IsEdited)) return "0:a:0";
        AudioLaneSpec LaneFor(int track) => lanes.FirstOrDefault(l => l.Track == track) ?? new AudioLaneSpec(track, 1, false, null);

        var sources = ProgramTracks(info);
        if (sources.Count <= 1)
        {
            var (desktop, mic) = FindDesktopAndMic(info);
            sources = desktop != null && mic != null ? new List<AudioTrackInfo> { desktop, mic } : new List<AudioTrackInfo> { info.AudioTracks[0] };
        }
        if (sources.Count == 1)
        {
            filters.Add($"[0:a:{sources[0].Index}]{LaneFilter(LaneFor(sources[0].Index), start, duration)}[mix]");
            return "[mix]";
        }
        var inputs = new List<string>();
        foreach (var t in sources)
        {
            filters.Add($"[0:a:{t.Index}]{LaneFilter(LaneFor(t.Index), start, duration)},aformat=channel_layouts=stereo[s{t.Index}]");
            inputs.Add($"[s{t.Index}]");
        }
        filters.Add($"{string.Concat(inputs)}amix=inputs={inputs.Count}:normalize=0:duration=longest,alimiter=limit=0.97:latency=1[mix]");
        return "[mix]";
    }

    /// <summary>The per-program tracks of a clip that was split by program, with the mic if there is one.</summary>
    internal static List<AudioTrackInfo> ProgramTracks(ClipMediaInfo info)
    {
        bool IsMix(AudioTrackInfo t) => t.Title.Contains('+') || t.Title.Equals("Mix", StringComparison.OrdinalIgnoreCase);
        var programs = info.AudioTracks
            .Where(t => t.Title.Length > 0 && !IsMix(t)
                        && !t.Title.Equals("Desktop", StringComparison.OrdinalIgnoreCase)
                        && !t.Title.Equals("Mic", StringComparison.OrdinalIgnoreCase))
            .ToList();
        if (programs.Count == 0) return programs;
        var mic = info.AudioTracks.FirstOrDefault(t => t.Title.Equals("Mic", StringComparison.OrdinalIgnoreCase));
        if (mic != null) programs.Add(mic);
        return programs;
    }

    internal static (AudioTrackInfo? Desktop, AudioTrackInfo? Mic) FindDesktopAndMic(ClipMediaInfo info)
    {
        var desktop = info.AudioTracks.FirstOrDefault(t => t.Title.Equals("Desktop", StringComparison.OrdinalIgnoreCase));
        var mic = info.AudioTracks.FirstOrDefault(t => t.Title.Equals("Mic", StringComparison.OrdinalIgnoreCase));
        if ((desktop == null || mic == null) && info.AudioTracks.Count == 3 && info.AudioTracks.All(t => t.Title.Length == 0))
        {
            // Older clips were saved without track names, but the layout is always [mix, desktop, mic].
            desktop = info.AudioTracks[1];
            mic = info.AudioTracks[2];
        }
        return (desktop, mic);
    }

    private static bool IsEdited(AudioLaneSpec l) => l.Muted || Math.Abs(l.Volume - 1) > 0.001 || (l.Mutes?.Count ?? 0) > 0;

    private static string LaneFilter(AudioLaneSpec lane, double start, double duration)
    {
        string F(double v) => v.ToString("0.###", CultureInfo.InvariantCulture);
        var parts = new List<string> { $"volume={F(lane.Muted ? 0 : Math.Clamp(lane.Volume, 0, 4))}" };
        var ranges = (lane.Mutes ?? new List<RangeSpec>())
            .Select(m => (A: Math.Max(0, m.Start - start), B: Math.Min(duration, m.End - start)))
            .Where(r => r.B > r.A)
            .Select(r => $"between(t,{F(r.A)},{F(r.B)})")
            .ToList();
        if (ranges.Count > 0) parts.Add($"volume=enable='{string.Join('+', ranges)}':volume=0");
        return string.Join(',', parts);
    }

    private static CropSpec? ClampCrop(CropSpec c, ClipMediaInfo info)
    {
        if (info.Width <= 0 || info.Height <= 0) return null;
        int x = Math.Clamp(c.X, 0, info.Width - 32), y = Math.Clamp(c.Y, 0, info.Height - 32);
        int w = Math.Clamp(c.Width, 32, info.Width - x), h = Math.Clamp(c.Height, 32, info.Height - y);
        w -= w % 2;
        h -= h % 2;
        if (x == 0 && y == 0 && w >= info.Width - 1 && h >= info.Height - 1) return null;
        return new CropSpec(x, y, w, h);
    }

    internal static string[] VideoEncodeArgs(string encoder, long bitrate, bool fixedBitrate = false)
    {
        string rate = bitrate.ToString(CultureInfo.InvariantCulture);
        string maxrate = (fixedBitrate ? bitrate * 11 / 10 : bitrate * 3 / 2).ToString(CultureInfo.InvariantCulture);
        string bufsize = (bitrate * 2).ToString(CultureInfo.InvariantCulture);
        var args = encoder switch
        {
            "h264_nvenc" or "hevc_nvenc" or "av1_nvenc" => fixedBitrate
                ? new List<string> { "-c:v", encoder, "-preset", "p6", "-rc", "vbr", "-multipass", "fullres", "-b:v", rate, "-maxrate", maxrate, "-bufsize", bufsize, "-pix_fmt", "yuv420p" }
                : new List<string> { "-c:v", encoder, "-preset", "p5", "-rc", "vbr", "-cq", "19", "-b:v", "0", "-maxrate", maxrate, "-bufsize", maxrate, "-pix_fmt", "yuv420p" },
            "h264_amf" or "hevc_amf" => new List<string> { "-c:v", encoder, "-quality", "quality", "-rc", "vbr_peak", "-b:v", rate, "-maxrate", maxrate },
            "h264_qsv" or "hevc_qsv" => new List<string> { "-c:v", encoder, "-preset", "medium", "-b:v", rate, "-maxrate", maxrate, "-bufsize", bufsize, "-pix_fmt", "nv12" },
            _ => fixedBitrate
                ? new List<string> { "-c:v", "libx264", "-preset", "medium", "-b:v", rate, "-maxrate", maxrate, "-bufsize", bufsize, "-pix_fmt", "yuv420p" }
                : new List<string> { "-c:v", "libx264", "-preset", "medium", "-crf", "19", "-pix_fmt", "yuv420p" },
        };
        if (encoder.StartsWith("hevc", StringComparison.Ordinal)) args.AddRange(new[] { "-tag:v", "hvc1" });
        return args.ToArray();
    }

    internal static void TryDelete(string path)
    {
        try { File.Delete(path); } catch { }
    }
}
