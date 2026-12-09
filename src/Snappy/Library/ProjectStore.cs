using System.Text.Json;
using System.Text.Json.Nodes;
using Snappy.Core;
using Snappy.Platform;

namespace Snappy.Library;

/// <summary>A media file in a project, as the editor needs to know it.</summary>
public sealed record ProjectMedia(string File, string Kind, string Name, double Duration, int Width, int Height, bool HasAudio);

/// <summary>A project in the list: its folder name (the id), its name and when it was last changed.</summary>
public sealed record ProjectEntry(string Id, string Name, DateTime Modified, double Duration, int Items);

/// <summary>
/// The editor's projects. Each one is a folder in "Snappy Projects" inside the clips folder: project.json, and a media
/// folder with whatever was imported into it (own videos, pictures, GIFs, music), so a project can be moved or backed
/// up as one folder. The library leaves this folder alone: nothing in it ever shows up as a clip.
/// </summary>
public sealed class ProjectStore
{
    public const string FolderName = "Snappy Projects";
    private const string FileName = "project.json";
    private static readonly string[] VideoExt = { ".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v" };
    private static readonly string[] ImageExt = { ".png", ".jpg", ".jpeg", ".bmp", ".webp" };
    private static readonly string[] AudioExt = { ".mp3", ".wav", ".ogg", ".m4a", ".flac", ".aac", ".opus" };

    private readonly Func<string> _clipsRoot;

    public ProjectStore(Func<string> clipsRoot) => _clipsRoot = clipsRoot;

    public string Root => Path.Combine(_clipsRoot(), FolderName);

    public static bool IsMedia(string path)
    {
        string ext = Path.GetExtension(path).ToLowerInvariant();
        return VideoExt.Contains(ext) || ImageExt.Contains(ext) || ext == ".gif" || AudioExt.Contains(ext);
    }

    private string Dir(string id)
    {
        // a project id is a folder name in Root and nothing else
        string name = Path.GetFileName(id);
        if (string.IsNullOrWhiteSpace(name) || name != id) throw new InvalidOperationException("Invalid project");
        return Path.Combine(Root, name);
    }

    public List<ProjectEntry> List()
    {
        var list = new List<ProjectEntry>();
        if (!Directory.Exists(Root)) return list;
        foreach (var dir in new DirectoryInfo(Root).EnumerateDirectories())
        {
            string file = Path.Combine(dir.FullName, FileName);
            if (!File.Exists(file)) continue;
            try
            {
                var node = JsonNode.Parse(File.ReadAllText(file));
                var items = node?["video"] as JsonArray;
                double duration = items?.Sum(i => ((double?)i?["out"] ?? 0) - ((double?)i?["in"] ?? 0)) ?? 0;
                list.Add(new ProjectEntry(dir.Name, (string?)node?["name"] ?? dir.Name, File.GetLastWriteTime(file), Math.Round(duration, 1), items?.Count ?? 0));
            }
            catch (Exception ex)
            {
                Log.Warn($"Couldn't read the project {dir.Name}: {ex.Message}");
            }
        }
        return list.OrderByDescending(p => p.Modified).ToList();
    }

    public string Create(string name)
    {
        Directory.CreateDirectory(Root);
        string clean = new string(name.Where(c => !Path.GetInvalidFileNameChars().Contains(c)).ToArray()).Trim();
        if (clean.Length == 0) clean = "My video";
        string id = clean;
        for (int n = 2; Directory.Exists(Path.Combine(Root, id)); n++) id = $"{clean} {n}";
        Directory.CreateDirectory(Path.Combine(Root, id, "media"));
        var project = new JsonObject
        {
            ["version"] = 1, ["name"] = id, ["width"] = 1920, ["height"] = 1080, ["fps"] = 60,
            ["media"] = new JsonArray(), ["video"] = new JsonArray(), ["text"] = new JsonArray(), ["music"] = new JsonArray(),
        };
        File.WriteAllText(Path.Combine(Root, id, FileName), project.ToJsonString(new JsonSerializerOptions { WriteIndented = true }));
        return id;
    }

    public string Load(string id) => File.ReadAllText(Path.Combine(Dir(id), FileName));

    /// <summary>Saves through a temporary file, so a crash mid-save never leaves half a project.</summary>
    public void Save(string id, string json)
    {
        JsonNode.Parse(json); // only ever valid JSON on disk
        string file = Path.Combine(Dir(id), FileName);
        File.WriteAllText(file + ".part", json);
        File.Move(file + ".part", file, true);
    }

    public string Rename(string id, string name)
    {
        string clean = new string(name.Where(c => !Path.GetInvalidFileNameChars().Contains(c)).ToArray()).Trim();
        if (clean.Length == 0 || clean == id) return id;
        string target = clean;
        for (int n = 2; Directory.Exists(Path.Combine(Root, target)); n++) target = $"{clean} {n}";
        Directory.Move(Dir(id), Path.Combine(Root, target));
        var node = JsonNode.Parse(Load(target))!;
        node["name"] = target;
        Save(target, node.ToJsonString(new JsonSerializerOptions { WriteIndented = true }));
        return target;
    }

    /// <summary>To the Recycle Bin, media and all.</summary>
    public void Delete(string id) => ShellOps.SendToRecycleBin(Dir(id));

    /// <summary>Copies files into the project's media folder (never moves them) and says what each one is.</summary>
    public async Task<List<ProjectMedia>> ImportAsync(string id, IEnumerable<string> files)
    {
        string media = Directory.CreateDirectory(Path.Combine(Dir(id), "media")).FullName;
        var result = new List<ProjectMedia>();
        foreach (string source in files.Where(IsMedia))
        {
            string name = Path.GetFileName(source);
            string target = Path.Combine(media, name);
            for (int n = 2; File.Exists(target); n++)
                target = Path.Combine(media, $"{Path.GetFileNameWithoutExtension(name)} {n}{Path.GetExtension(name)}");
            await Task.Run(() => File.Copy(source, target));
            result.Add(await DescribeAsync(target));
        }
        return result;
    }

    public static async Task<ProjectMedia> DescribeAsync(string path)
    {
        string ext = Path.GetExtension(path).ToLowerInvariant();
        string kind = ext == ".gif" ? "gif" : ImageExt.Contains(ext) ? "image" : AudioExt.Contains(ext) ? "audio" : "video";
        var info = await ClipMedia.ProbeAsync(path);
        return new ProjectMedia(Path.GetFileName(path), kind, Path.GetFileNameWithoutExtension(path),
            kind == "image" ? 0 : Math.Round(info.Duration, 3), info.Width, info.Height, info.AudioTracks.Count > 0);
    }

    /// <summary>
    /// The "Made with Snappy" intro or outro: drawn and recorded by the editor's page as WebM, turned into an MP4 in the
    /// project's media (so the preview can seek in it and the export reads it like any other video). Made once per size.
    /// </summary>
    public async Task<ProjectMedia> AddMadeWithAsync(string id, string name, byte[] webm)
    {
        string clean = new string(name.Where(c => !Path.GetInvalidFileNameChars().Contains(c)).ToArray()).Trim();
        if (clean.Length == 0) clean = "Made with Snappy";
        string media = Directory.CreateDirectory(Path.Combine(Dir(id), "media")).FullName;
        string target = Path.Combine(media, clean + ".mp4");
        if (File.Exists(target)) return await DescribeAsync(target);
        string temp = Path.Combine(Path.GetTempPath(), $"snappy-made-{Guid.NewGuid():N}.webm");
        try
        {
            await File.WriteAllBytesAsync(temp, webm);
            var args = new List<string>
            {
                "-hide_banner", "-y", "-i", temp, "-map_metadata", "-1",
                "-c:v", "libx264", "-preset", "medium", "-crf", "16", "-pix_fmt", "yuv420p", "-r", "60",
                "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-movflags", "+faststart",
                "-progress", "pipe:1", "-nostats", target,
            };
            await EditExporter.RunAsync(args, 3, target, null, CancellationToken.None);
        }
        finally
        {
            try { File.Delete(temp); } catch { }
        }
        return await DescribeAsync(target);
    }

    /// <summary>A file in a project's media folder, by its name only.</summary>
    public string MediaPath(string id, string file) => Path.Combine(Dir(id), "media", Path.GetFileName(file));
}
