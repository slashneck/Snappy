using System.Diagnostics;
using Microsoft.Win32;
using Snappy.Core;
using Snappy.UI;

namespace Snappy.Platform;

/// <summary>
/// The per-user install the setup creates: the "Installed apps" entry and uninstalling.
/// Uninstalling removes the program only. Clips, screenshots, settings and Studio scenes stay on the PC.
/// </summary>
public static class Installation
{
    private const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Snappy";

    public static void RefreshUninstallEntry(string installDir)
    {
        if (AppPaths.IsIsolatedTestRun) return; // test runs never touch the real "Installed apps" list
        try
        {
            string exe = Path.Combine(installDir, "Snappy.exe");
            long kb = new DirectoryInfo(installDir).EnumerateFiles("*", SearchOption.AllDirectories).Sum(f => f.Length) / 1024;
            using var key = Registry.CurrentUser.CreateSubKey(UninstallKey);
            key.SetValue("DisplayName", "Snappy");
            key.SetValue("DisplayVersion", Updater.Current.ToString());
            key.SetValue("Publisher", "Snappy");
            key.SetValue("DisplayIcon", exe);
            key.SetValue("InstallLocation", installDir);
            key.SetValue("UninstallString", $"\"{exe}\" --uninstall");
            key.SetValue("URLInfoAbout", Updater.RepoUrl);
            key.SetValue("NoModify", 1, RegistryValueKind.DWord);
            key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
            key.SetValue("EstimatedSize", (int)Math.Min(int.MaxValue, kb), RegistryValueKind.DWord);
        }
        catch (Exception ex)
        {
            Log.Warn($"Couldn't update the uninstall entry: {ex.Message}");
        }
    }

    public static int Uninstall()
    {
        string installDir = AppContext.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar);
        if (!File.Exists(Path.Combine(installDir, Updater.ManifestName)))
        {
            DarkDialog.Ask("Nothing to uninstall", "This copy of Snappy wasn't installed by the setup, so you can simply delete its folder.", "OK", null);
            return 1;
        }
        var settings = AppSettings.Load();
        if (!DarkDialog.Ask("Uninstall Snappy?",
                "Snappy is removed from this PC. Your clips, screenshots, settings and Studio scenes stay where they are.",
                "Uninstall"))
            return 1;

        StopOtherInstances(installDir);
        try { Autostart.Apply(false); } catch { }
        if (!AppPaths.IsIsolatedTestRun) // test runs never touch the real shortcuts and "Installed apps" list
        {
            foreach (string shortcut in new[]
                     {
                         Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Snappy.lnk"),
                         Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "Snappy.lnk"),
                     })
            {
                try { File.Delete(shortcut); } catch { }
            }
            try { Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, throwOnMissingSubKey: false); } catch { }
        }

        // Caches only (thumbnails, previews, the WebView profile). Settings live in the roaming folder and stay.
        try { Directory.Delete(AppPaths.LocalDataDir, recursive: true); } catch { }

        DarkDialog.Ask("Snappy is uninstalled", $"Your clips are still in {settings.ClipsFolder}.", "OK", null);

        DeleteAfterExit(installDir);
        return 0;
    }

    /// <summary>
    /// A short-lived script waits until this program has ended, then removes its files and itself. Folders only go when they are empty.
    /// Nothing is deleted before that: loaded libraries are locked, and .NET may still need one it hasn't loaded yet.
    /// </summary>
    private static void DeleteAfterExit(string installDir)
    {
        var files = Updater.ReadManifest(installDir).Append(Updater.ManifestName).Select(rel => Path.Combine(installDir, rel)).ToList();
        var folders = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { installDir };
        foreach (string file in files)
            for (string dir = Path.GetDirectoryName(file)!; dir.Length > installDir.Length; dir = Path.GetDirectoryName(dir)!) folders.Add(dir);

        static string Quote(string path) => "\"" + path.Replace("%", "%%") + "\"";
        var lines = new List<string> { "@echo off", "chcp 65001 >nul", "cd /d \"%TEMP%\"", "set tries=0", ":again", "if %tries% geq 20 goto folders", "set /a tries+=1", "ping 127.0.0.1 -n 2 >nul" };
        lines.AddRange(files.Select(f => $"del /f /q {Quote(f)} 2>nul"));
        lines.AddRange(files.Select(f => $"if exist {Quote(f)} goto again"));
        lines.Add(":folders");
        lines.AddRange(folders.OrderByDescending(d => d.Length).Select(d => $"rd {Quote(d)} 2>nul"));
        lines.Add("(goto) 2>nul & del \"%~f0\"");
        string script = Path.Combine(Path.GetTempPath(), $"snappy-uninstall-{Environment.ProcessId}.cmd");
        File.WriteAllText(script, string.Join("\r\n", lines) + "\r\n", new System.Text.UTF8Encoding(false));
        Process.Start(new ProcessStartInfo("cmd.exe", $"/d /s /c \"\"{script}\"\"") { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Path.GetTempPath() });
    }

    private static void StopOtherInstances(string installDir)
    {
        foreach (var proc in Process.GetProcessesByName("Snappy"))
        {
            using (proc)
            {
                try
                {
                    if (proc.Id == Environment.ProcessId) continue;
                    string? path = proc.MainModule?.FileName;
                    if (path == null || !path.StartsWith(installDir, StringComparison.OrdinalIgnoreCase)) continue;
                    proc.Kill(entireProcessTree: true);
                    proc.WaitForExit(5000);
                }
                catch { }
            }
        }
    }
}
