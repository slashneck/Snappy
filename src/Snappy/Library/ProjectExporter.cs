using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Text.Json.Nodes;
using Snappy.Core;
using Snappy.Video;

namespace Snappy.Library;

/// <summary>
/// Makes the editor's video: every item on the timeline cut, sped up or slowed, fitted to the picture and given its
/// effects, joined with its transitions (FFmpeg's xfade), the text burned in as animated subtitles (libass), and the
/// music laid under it with fades and, where asked, ducked under the clips' own sound. One FFmpeg run.
/// </summary>
public static class ProjectExporter
{
    private static readonly CultureInfo Inv = CultureInfo.InvariantCulture;
    private static string N(double v) => v.ToString("0.###", Inv);

    // the editor's transitions, as FFmpeg's xfade calls them
    private static readonly Dictionary<string, string> Xfade = new()
    {
        ["fade"] = "fade", ["black"] = "fadeblack", ["white"] = "fadewhite", ["slide"] = "slideleft", ["zoom"] = "zoomin", ["whip"] = "smoothleft",
    };

    public static async Task<string> ExportAsync(JsonNode project, Func<JsonNode, string?> pathOf, int shortSide, string quality, string encoder,
        string outPath, IProgress<double>? progress, CancellationToken ct)
    {
        int pw = (int?)project["width"] ?? 1920, ph = (int?)project["height"] ?? 1080, fps = (int?)project["fps"] ?? 60;
        int Even(double v) => Math.Max(2, (int)Math.Round(v / 2) * 2);
        int W = pw >= ph ? Even(shortSide * (double)pw / ph) : Even(shortSide), H = pw >= ph ? Even(shortSide) : Even(shortSide * (double)ph / pw);
        var media = (project["media"] as JsonArray ?? new()).Where(m => m != null).ToDictionary(m => (string)m!["id"]!, m => m!);
        var video = (project["video"] as JsonArray ?? new()).Where(v => v != null && media.ContainsKey((string)v!["media"]!)).Select(v => v!).ToList();
        if (video.Count == 0) throw new InvalidOperationException("There's nothing on the timeline");

        string dir = Path.Combine(Path.GetTempPath(), "Snappy", "export-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            var args = new List<string> { "-hide_banner", "-loglevel", "error", "-nostdin", "-protocol_whitelist", "file,pipe", "-y" };
            var chains = new List<string>();
            int input = 0;
            double Dur(JsonNode v) => Math.Max(0.1, ((double)v["out"]! - (double)v["in"]!) / ((double?)v["speed"] ?? 1));

            // ----- where each clip sits. Two that touch can have a transition: the first one plays on (into the source
            // past its end, or holding its last frame) under the next one's first moments, so nothing moves in time.
            var starts = new List<double>();
            {
                double t = 0;
                foreach (var v in video) { double s0 = (double?)v["start"] ?? t; starts.Add(s0); t = s0 + Dur(v); }
            }
            var order = Enumerable.Range(0, video.Count).OrderBy(i => starts[i]).ToList();
            video = order.Select(i => video[i]).ToList();
            starts = order.Select(i => starts[i]).ToList();
            var durs = video.Select(Dur).ToList();
            var ovs = new double[video.Count];
            for (int i = 1; i < video.Count; i++)
            {
                string type = (string?)video[i]["tr"]?["type"] ?? "cut";
                bool touching = Math.Abs(starts[i] - (starts[i - 1] + durs[i - 1])) < 0.02;
                ovs[i] = touching && type != "cut" ? Math.Max(0.1, Math.Min((double?)video[i]["tr"]?["d"] ?? 0.5, durs[i] / 2)) : 0;
            }

            // ----- every video item: its own input, cut at the input (fast), then fitted and given its effects
            var vLabels = new List<string>();
            var aLabels = new List<string>();
            for (int n = 0; n < video.Count; n++)
            {
                var v = video[n];
                var m = media[(string)v["media"]!];
                string kind = (string?)m["kind"] ?? "video";
                string path = pathOf(m) ?? throw new InvalidOperationException($"\"{m["name"]}\" can't be found any more");
                double ext = n + 1 < video.Count ? ovs[n + 1] : 0;
                double speed = (double?)v["speed"] ?? 1, d = durs[n], from = (double)v["in"]!, len = (double)v["out"]! - from;
                if (kind == "image") args.AddRange(new[] { "-loop", "1", "-framerate", fps.ToString(Inv), "-t", N(d + ext), "-i", path });
                else if (kind == "gif") args.AddRange(new[] { "-ignore_loop", "0", "-t", N(d + ext), "-i", path });
                else args.AddRange(new[] { "-ss", N(from), "-t", N(len + ext * speed), "-i", path });
                int k = input++;
                var c = new StringBuilder($"[{k}:v]setpts=PTS-STARTPTS");
                if (kind == "video" && Math.Abs(speed - 1) > 0.001) c.Append($",setpts=PTS/{N(speed)}");
                if (v["crop"] is JsonObject crop)
                    c.Append($",crop={(int)crop["w"]!}:{(int)crop["h"]!}:{(int)crop["x"]!}:{(int)crop["y"]!}");
                c.Append($",scale={W}:{H}:force_original_aspect_ratio=decrease,pad={W}:{H}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps={fps}");
                int frames = (int)Math.Ceiling(d * fps);
                foreach (var fx in (v["fx"] as JsonArray ?? new()).Select(x => (string?)x))
                {
                    c.Append(fx switch
                    {
                        "bw" => ",hue=s=0",
                        "vintage" => ",colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131,vignette=PI/4",
                        "vivid" => ",eq=saturation=1.5:contrast=1.08",
                        "mirror" => ",hflip",
                        "zoom" => $",zoompan=z='1+0.15*on/{frames}':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=1:s={W}x{H}:fps={fps}",
                        "punch" => $",zoompan=z='1+0.25*exp(-on/{N(fps * 0.25)})':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=1:s={W}x{H}:fps={fps}",
                        "shake" => $",crop=iw*0.94:ih*0.94:iw*0.03+iw*0.025*sin(t*37):ih*0.03+ih*0.025*cos(t*29),scale={W}:{H}",
                        _ => "",
                    });
                }
                // the source may end before the transition does: its last frame holds
                if (ext > 0) c.Append($",tpad=stop_mode=clone:stop_duration={N(ext)}");
                c.Append($",trim=duration={N(d + ext)},format=yuv420p,settb=1/{fps}[v{k}]");
                chains.Add(c.ToString());
                vLabels.Add($"[v{k}]");

                // its sound: the clip's first track (the mix), or silence for pictures, GIFs and muted clips
                bool sound = kind == "video" && !((bool?)v["muted"] ?? false) && (await ClipMedia.ProbeAsync(path)).AudioTracks.Count > 0;
                if (sound)
                {
                    var a = new StringBuilder($"[{k}:a:0]asetpts=PTS-STARTPTS");
                    // atempo goes 0.5 to 2 per step
                    for (double s1 = speed; Math.Abs(s1 - 1) > 0.001;)
                    {
                        double step = Math.Clamp(s1, 0.5, 2);
                        a.Append($",atempo={N(step)}");
                        s1 /= step;
                    }
                    a.Append($",volume={N((double?)v["volume"] ?? 1)},aformat=sample_rates=48000:channel_layouts=stereo,apad,atrim=duration={N(d + ext)}[a{k}]");
                    chains.Add(a.ToString());
                }
                else chains.Add($"anullsrc=r=48000:cl=stereo,atrim=duration={N(d + ext)}[a{k}]");
                aLabels.Add($"[a{k}]");
            }

            // ----- the second track can run past the end of the main one
            var over = (project["over"] as JsonArray ?? new()).Where(x => x != null && media.ContainsKey((string)x!["media"]!)).Select(x => x!).ToList();
            double end = Math.Max(starts[^1] + durs[^1], over.Select(o => ((double?)o["start"] ?? 0) + Dur(o)).DefaultIfEmpty(0).Max());

            // ----- joined in time: black and silence in the gaps, a plain join at a cut, a crossfade of its kind
            // where a transition is (over the first one's extra moments)
            string? accV = null, accA = null;
            double total = 0;
            int g = 0;
            void Append(string pv, string pa)
            {
                if (accV == null) { accV = pv; accA = pa; return; }
                string nv = $"[jv{g}]", na = $"[ja{g}]";
                g++;
                chains.Add($"{accV}{pv}concat=n=2:v=1:a=0,settb=1/{fps}{nv}");
                chains.Add($"{accA}{pa}concat=n=2:v=0:a=1{na}");
                accV = nv; accA = na;
            }
            void Gap(double len)
            {
                if (len < 0.5 / fps) return;
                chains.Add($"color=c=black:s={W}x{H}:r={fps}:d={N(len)},format=yuv420p,settb=1/{fps}[gv{g}]");
                chains.Add($"anullsrc=r=48000:cl=stereo,atrim=duration={N(len)}[ga{g}]");
                string pv = $"[gv{g}]", pa = $"[ga{g}]";
                g++;
                Append(pv, pa);
                total += len;
            }
            for (int n = 0; n < video.Count; n++)
            {
                if (ovs[n] == 0) Gap(starts[n] - total);
                string type = (string?)video[n]["tr"]?["type"] ?? "cut";
                if (ovs[n] > 0)
                {
                    string nv = $"[jv{g}]", na = $"[ja{g}]";
                    g++;
                    chains.Add($"{accV}{vLabels[n]}xfade=transition={Xfade.GetValueOrDefault(type, "fade")}:duration={N(ovs[n])}:offset={N(total)}{nv}");
                    chains.Add($"{accA}{aLabels[n]}acrossfade=d={N(ovs[n])}{na}");
                    accV = nv; accA = na;
                }
                else Append(vLabels[n], aLabels[n]);
                total += durs[n];
            }
            Gap(end - total);
            total = Math.Max(total, end);

            // ----- the second video track, over the first: full picture or a box in a corner, with its own sound
            var overSound = new List<string>();
            foreach (var o in over)
            {
                var m = media[(string)o["media"]!];
                string kind = (string?)m["kind"] ?? "video";
                string path = pathOf(m) ?? throw new InvalidOperationException($"\"{m["name"]}\" can't be found any more");
                double speed = (double?)o["speed"] ?? 1, d = Dur(o), from = (double)o["in"]!, len = (double)o["out"]! - from, start = (double?)o["start"] ?? 0;
                if (start >= total) continue;
                if (kind == "image") args.AddRange(new[] { "-loop", "1", "-framerate", fps.ToString(Inv), "-t", N(d), "-i", path });
                else if (kind == "gif") args.AddRange(new[] { "-ignore_loop", "0", "-t", N(d), "-i", path });
                else args.AddRange(new[] { "-ss", N(from), "-t", N(len), "-i", path });
                int k = input++;
                string place = (string?)o["place"] ?? "br";
                double size = place == "full" ? 1 : Math.Clamp((double?)o["size"] ?? 0.35, 0.1, 1);
                int bw = Even(W * size), bh = Even(H * size);
                double bx = place == "full" ? 0 : place.EndsWith('l') ? W * 0.04 : place.EndsWith('r') ? W * 0.96 - bw : (W - bw) / 2.0;
                double by = place == "full" ? 0 : place.StartsWith('t') ? H * 0.04 : place.StartsWith('b') ? H * 0.96 - bh : (H - bh) / 2.0;
                var c = new StringBuilder($"[{k}:v]setpts=PTS-STARTPTS");
                if (kind == "video" && Math.Abs(speed - 1) > 0.001) c.Append($",setpts=PTS/{N(speed)}");
                c.Append($",scale={bw}:{bh}:force_original_aspect_ratio=decrease,setsar=1,fps={fps},trim=duration={N(d)},setpts=PTS+{N(start)}/TB[o{k}]");
                chains.Add(c.ToString());
                chains.Add($"{accV}[o{k}]overlay=x='{N(bx)}+({bw}-w)/2':y='{N(by)}+({bh}-h)/2':eof_action=pass,settb=1/{fps}[vo{k}]");
                accV = $"[vo{k}]";
                if (kind == "video" && !((bool?)o["muted"] ?? false) && (await ClipMedia.ProbeAsync(path)).AudioTracks.Count > 0)
                {
                    var a = new StringBuilder($"[{k}:a:0]asetpts=PTS-STARTPTS");
                    for (double sp = speed; Math.Abs(sp - 1) > 0.001;)
                    {
                        double step = Math.Clamp(sp, 0.5, 2);
                        a.Append($",atempo={N(step)}");
                        sp /= step;
                    }
                    int ms = (int)Math.Round(start * 1000);
                    a.Append($",volume={N((double?)o["volume"] ?? 1)},aformat=sample_rates=48000:channel_layouts=stereo,atrim=duration={N(d)}");
                    if (ms > 0) a.Append($",adelay={ms}|{ms}");
                    a.Append($"[oa{k}]");
                    chains.Add(a.ToString());
                    overSound.Add($"[oa{k}]");
                }
            }
            if (overSound.Count > 0)
            {
                chains.Add($"{accA}{string.Concat(overSound)}amix=inputs={overSound.Count + 1}:normalize=0:duration=first[aover]");
                accA = "[aover]";
            }

            // ----- text, burned in
            var texts = (project["text"] as JsonArray ?? new()).Where(x => x != null).Select(x => x!).ToList();
            if (texts.Count > 0)
            {
                File.WriteAllText(Path.Combine(dir, "text.ass"), Ass(texts, W, H), new UTF8Encoding(false));
                chains.Add($"{accV}ass=text.ass[vt]");
                accV = "[vt]";
            }

            // ----- music under it all
            var music = (project["music"] as JsonArray ?? new()).Where(x => x != null && media.ContainsKey((string)x!["media"]!)).Select(x => x!).ToList();
            if (music.Count > 0)
            {
                var mLabels = new List<string>();
                bool duck = false;
                foreach (var a in music)
                {
                    var m = media[(string)a["media"]!];
                    string path = pathOf(m) ?? throw new InvalidOperationException($"\"{m["name"]}\" can't be found any more");
                    double from = (double)a["in"]!, len = (double)a["out"]! - from, start = (double)a["start"]!;
                    double fi = (double?)a["fadeIn"] ?? 0, fo = (double?)a["fadeOut"] ?? 0;
                    args.AddRange(new[] { "-ss", N(from), "-t", N(len), "-i", path });
                    int k = input++;
                    var c = new StringBuilder($"[{k}:a:0]asetpts=PTS-STARTPTS,volume={N((double?)a["volume"] ?? 0.6)},aformat=sample_rates=48000:channel_layouts=stereo");
                    if (fi > 0) c.Append($",afade=t=in:d={N(fi)}");
                    if (fo > 0) c.Append($",afade=t=out:st={N(Math.Max(0, len - fo))}:d={N(fo)}");
                    int ms = (int)Math.Round(start * 1000);
                    if (ms > 0) c.Append($",adelay={ms}|{ms}");
                    c.Append($"[m{k}]");
                    chains.Add(c.ToString());
                    mLabels.Add($"[m{k}]");
                    duck |= (bool?)a["duck"] ?? true;
                }
                string mix = "[music]";
                chains.Add(mLabels.Count == 1 ? $"{mLabels[0]}anull{mix}" : $"{string.Concat(mLabels)}amix=inputs={mLabels.Count}:normalize=0:duration=longest{mix}");
                if (duck)
                {
                    // quieter whenever the clips themselves are loud
                    chains.Add($"{accA}asplit=2[main][key]");
                    chains.Add($"{mix}[key]sidechaincompress=threshold=0.04:ratio=6:attack=30:release=500[ducked]");
                    chains.Add("[main][ducked]amix=inputs=2:normalize=0:duration=first,alimiter=limit=0.97[aout]");
                }
                else chains.Add($"{accA}{mix}amix=inputs=2:normalize=0:duration=first,alimiter=limit=0.97[aout]");
                accA = "[aout]";
            }

            args.Add("-filter_complex"); args.Add(string.Join(';', chains));
            args.Add("-map"); args.Add(accV);
            args.Add("-map"); args.Add(accA);
            args.Add("-t"); args.Add(N(total));
            // graphics card encoders stop at 4096 pixels: a bigger picture goes to the processor's
            string enc = W > 4096 || H > 4096 ? "libx264" : encoder;
            long bitrate = (long)(W * (double)H * fps * (quality == "best" ? 0.16 : quality == "good" ? 0.06 : 0.1));
            if (enc == "libx264") args.AddRange(new[] { "-c:v", "libx264", "-preset", "medium", "-crf", quality == "best" ? "17" : quality == "good" ? "23" : "20", "-pix_fmt", "yuv420p" });
            else args.AddRange(EditExporter.VideoEncodeArgs(enc, bitrate));
            args.AddRange(new[] { "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", "-progress", "pipe:1", "-nostats", outPath });

            var psi = new ProcessStartInfo(AppPaths.FfmpegExe)
            {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true, RedirectStandardOutput = true, RedirectStandardInput = true,
                WorkingDirectory = dir,
            };
            foreach (string a in args) psi.ArgumentList.Add(a);
            Log.Info($"Exporting a project: {W}x{H} at {fps} fps, {video.Count} items, {N(total)} s");
            using var proc = Process.Start(psi) ?? throw new InvalidOperationException("Could not start ffmpeg");
            ChildProcessJob.Attach(proc);
            proc.StandardInput.Close();
            using var reg = ct.Register(() => { try { proc.Kill(true); } catch { } });
            var errTask = proc.StandardError.ReadToEndAsync();
            string? line;
            while ((line = await proc.StandardOutput.ReadLineAsync()) != null)
            {
                if (line.StartsWith("out_time_us=", StringComparison.Ordinal) && long.TryParse(line.AsSpan(12), out long us))
                    progress?.Report(Math.Clamp(us / 1e6 / total, 0, 1));
            }
            await proc.WaitForExitAsync();
            string err = await errTask;
            ct.ThrowIfCancellationRequested();
            if (proc.ExitCode != 0)
            {
                Log.Warn($"Project export failed: {err.Trim()}");
                throw new InvalidOperationException("FFmpeg couldn't make the video (the details are in the log)");
            }
            progress?.Report(1);
            return outPath;
        }
        catch
        {
            try { File.Delete(outPath); } catch { }
            throw;
        }
        finally
        {
            try { Directory.Delete(dir, true); } catch { }
        }
    }

    /// <summary>The text items as an ASS subtitle file, with the editor's positions, sizes, colours and pop-ins.</summary>
    private static string Ass(List<JsonNode> texts, int w, int h)
    {
        string Col(string? hex)
        {
            hex = (hex ?? "#ffffff").TrimStart('#');
            if (hex.Length != 6) hex = "ffffff";
            return $"&H00{hex[4..6]}{hex[2..4]}{hex[0..2]}".ToUpperInvariant();
        }
        string Time(double s) { var t = TimeSpan.FromSeconds(Math.Max(0, s)); return $"{(int)t.TotalHours}:{t.Minutes:00}:{t.Seconds:00}.{t.Milliseconds / 10:00}"; }
        var sb = new StringBuilder();
        sb.AppendLine("[Script Info]").AppendLine("ScriptType: v4.00+").AppendLine($"PlayResX: {w}").AppendLine($"PlayResY: {h}").AppendLine("WrapStyle: 0").AppendLine();
        sb.AppendLine("[V4+ Styles]");
        sb.AppendLine("Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding");
        sb.AppendLine($"Style: display,Segoe UI Black,40,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,{N(h / 270.0)},{N(h / 540.0)},5,{w / 16},{w / 16},{h / 14},1");
        sb.AppendLine($"Style: impact,Impact,40,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,{N(h / 220.0)},0,5,{w / 16},{w / 16},{h / 18},1");
        sb.AppendLine($"Style: body,Segoe UI Semibold,40,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,1,0,0,0,100,100,0,0,1,{N(h / 300.0)},{N(h / 540.0)},5,{w / 16},{w / 16},{h / 12},1");
        sb.AppendLine().AppendLine("[Events]").AppendLine("Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text");
        foreach (var x in texts)
        {
            double start = (double?)x["start"] ?? 0, d = (double?)x["dur"] ?? 3;
            string pos = (string?)x["pos"] ?? "center", font = (string?)x["font"] ?? "display", anim = (string?)x["anim"] ?? "none";
            int an = pos == "top" ? 8 : pos == "bottom" ? 2 : 5;
            int size = (int)Math.Round(((double?)x["size"] ?? 8) / 100 * h);
            int cx = w / 2, cy = pos == "top" ? h * 6 / 100 : pos == "bottom" ? h * 92 / 100 : h / 2;
            var tags = new StringBuilder($"{{\\an{an}\\fs{size}\\1c{Col((string?)x["color"])}");
            switch (anim)
            {
                case "fade": tags.Append("\\fad(300,250)"); break;
                case "pop": tags.Append("\\fscx40\\fscy40\\t(0,220,\\fscx112\\fscy112)\\t(220,350,\\fscx100\\fscy100)\\fad(0,200)"); break;
                case "bounce": tags.Append($"\\move({cx},{cy - h / 8},{cx},{cy},0,300)\\t(300,420,\\fscx108\\fscy92)\\t(420,560,\\fscx100\\fscy100)\\fad(0,200)"); break;
                case "slide": tags.Append($"\\move({cx},{cy + h / 12},{cx},{cy},0,350)\\fad(300,250)"); break;
            }
            if (anim is not ("bounce" or "slide")) tags.Append($"\\pos({cx},{cy})");
            tags.Append('}');
            string text = ((string?)x["text"] ?? "").Replace("\r", "").Replace("\n", "\\N").Replace("{", "(").Replace("}", ")");
            if (font == "impact") text = text.ToUpperInvariant();
            sb.AppendLine($"Dialogue: 0,{Time(start)},{Time(start + d)},{font},,0,0,0,,{tags}{text}");
        }
        return sb.ToString();
    }
}
