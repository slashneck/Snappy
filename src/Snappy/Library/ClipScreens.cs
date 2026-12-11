using System.Globalization;
using System.Text.RegularExpressions;
using Snappy.Core;
using Snappy.Platform;

namespace Snappy.Library;

/// <summary>
/// A clip of every screen is one video per screen: the clip file itself is the main screen (with all the sound), and
/// every other screen is a hidden file next to it, "&lt;clip&gt;.screen-2.mp4". The clip's metadata says where each
/// screen sits on the desktop and how far its video is from the clip's own clock. The files belong to the clip:
/// they're moved, renamed, recycled and trimmed together with it.
/// </summary>
public static class ClipScreens
{
    private static readonly Regex FileName = new(@"\.screen-\d+\.mp4$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    /// <summary>One of the hidden screen files, which the library never lists as a clip of its own.</summary>
    public static bool IsScreenFile(string fileName) => FileName.IsMatch(fileName);

    /// <summary>Where a screen of this clip lives ("screen-2" -> "&lt;clip&gt;.screen-2.mp4").</summary>
    public static string PathOf(string clip, string file) =>
        Path.Combine(Path.GetDirectoryName(clip)!, $"{Path.GetFileNameWithoutExtension(clip)}.{file}.mp4");

    /// <summary>The screen files on disk for this clip, with the name the metadata knows them by.</summary>
    public static List<(string Path, string File)> Of(string clip)
    {
        var list = new List<(string, string)>();
        string? dir = Path.GetDirectoryName(clip);
        if (dir == null || !Directory.Exists(dir)) return list;
        string prefix = Path.GetFileNameWithoutExtension(clip) + ".";
        foreach (var f in new DirectoryInfo(dir).EnumerateFiles(prefix + "screen-*.mp4"))
        {
            string rest = f.Name[prefix.Length..^4];
            if (Regex.IsMatch(rest, @"^screen-\d+$")) list.Add((f.FullName, rest));
        }
        return list;
    }

    public static long SizeOf(string clip) => Of(clip).Sum(s => { try { return new FileInfo(s.Path).Length; } catch { return 0L; } });

    /// <summary>After the clip moved or was renamed: its screens follow, under its new name.</summary>
    public static void MoveWith(string from, string to)
    {
        foreach (var (path, file) in Of(from))
        {
            string dest = PathOf(to, file);
            try
            {
                File.SetAttributes(path, FileAttributes.Normal);
                File.Move(path, dest, overwrite: true);
                File.SetAttributes(dest, FileAttributes.Hidden);
            }
            catch (Exception ex)
            {
                Log.Warn($"Couldn't move the screen {path} along with its clip: {ex.Message}");
            }
        }
    }

    public static void RecycleWith(string clip)
    {
        foreach (var (path, _) in Of(clip))
        {
            try { ShellOps.SendToRecycleBin(path); }
            catch (Exception ex) { Log.Warn($"Couldn't recycle the screen {path}: {ex.Message}"); }
        }
    }

    /// <summary>Hides a finished screen file and gives it its place next to the clip.</summary>
    public static void Place(string file, string clip, string name)
    {
        string dest = PathOf(clip, name);
        File.Move(file, dest, overwrite: true);
        File.SetAttributes(dest, FileAttributes.Hidden);
    }

    /// <summary>
    /// The clip was just cut in place to [mainStart, mainStart + duration] of its old timeline: every screen is cut to
    /// the same stretch (copied, no re-encoding, so each one starts on a keyframe of its own) and its offset updated.
    /// The old screens go to the Recycle Bin like the old clip did, so the whole thing can still be restored.
    /// </summary>
    public static async Task RetrimAsync(string clip, List<ClipScreen> before, double mainStart, double duration, CancellationToken ct)
    {
        if (!before.Any(s => !string.IsNullOrEmpty(s.File))) return;
        var after = new List<ClipScreen>();
        foreach (var s in before)
        {
            if (string.IsNullOrEmpty(s.File)) { after.Add(Copy(s, 0)); continue; }
            string path = PathOf(clip, s.File);
            if (!File.Exists(path)) continue;
            try
            {
                // its own time for the new start, and the keyframe a copy has to begin on
                double want = mainStart - s.Offset;
                double from = want > 0 ? await ClipMedia.KeyframeAtOrBeforeAsync(path, want) : 0;
                double length = mainStart + duration - s.Offset - from;
                if (length < 0.2) { ShellOps.SendToRecycleBin(path); continue; }
                string tmp = Path.Combine(Path.GetDirectoryName(clip)!, $".{Path.GetFileNameWithoutExtension(clip)}.{s.File}.cutting.mp4");
                string F(double v) => v.ToString("0.######", CultureInfo.InvariantCulture);
                var args = new List<string> { "-hide_banner", "-loglevel", "error", "-nostdin", "-y" };
                if (from > 0) { args.Add("-ss"); args.Add(F(from + 0.0002)); }
                args.AddRange(new[] { "-i", path, "-t", F(length), "-map", "0:v:0", "-c", "copy", "-avoid_negative_ts", "make_zero",
                    "-movflags", "+faststart", "-f", "mp4", tmp });
                await EditExporter.RunAsync(args, length, tmp, null, ct);
                ShellOps.SendToRecycleBin(path);
                Place(tmp, clip, s.File);
                after.Add(Copy(s, Math.Round(from + s.Offset - mainStart, 3)));
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                Log.Warn($"Couldn't cut the screen {path} along with its clip: {ex.Message}");
            }
        }
        ClipMeta.Update(clip, m => m.Screens = after.Count > 1 ? after : new List<ClipScreen>());
    }

    private static ClipScreen Copy(ClipScreen s, double offset) => new()
    {
        Name = s.Name, X = s.X, Y = s.Y, W = s.W, H = s.H, Primary = s.Primary, File = s.File, Offset = offset,
    };
}
