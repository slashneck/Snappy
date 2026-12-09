using System.Diagnostics;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Runtime.InteropServices;
using Snappy.Core;
using Snappy.Video;

namespace Snappy.UI;

/// <summary>
/// Shows which screen Snappy records now, after the hotkey switched it: white viewfinder brackets snap onto the
/// screen's four corners like a camera finding its shot, blink once, and fade, with a little pill at the top that has
/// her face and "Screen 2 of 3" (or "All screens", on every one of them). Five small click-through windows rather than one covering the screen, so it costs a
/// game nothing, and all of them are left out of screen capture, so it never lands in a clip.
/// </summary>
internal sealed class ScreenFlash : IDisposable
{
    private const int TotalMs = 1500, SnapMs = 240, FadeMs = 320;
    private readonly List<Piece> _pieces = new();
    private readonly System.Windows.Forms.Timer _timer = new() { Interval = 15 };
    private readonly Stopwatch _clock = Stopwatch.StartNew();
    private readonly Bitmap? _face;
    private readonly string _label;
    private readonly float _s;

    public ScreenFlash(DisplayInfo screen, string label)
    {
        _s = Math.Max(0.75f, screen.Height / 1080f);
        _label = label;
        try
        {
            // her happy face, the first frame of the clip pop-up's happy strip
            using var sheet = AppAssets.LoadBitmap("overlay-happy.png");
            var info = AppAssets.OverlayStrips()["happy"];
            _face = sheet.Clone(new Rectangle(0, 0, info.Size, info.Size), sheet.PixelFormat);
        }
        catch { _face = null; }

        int arm = (int)(84 * _s), inset = (int)(22 * _s), pad = (int)(48 * _s);
        int size = arm + pad;
        var r = new Rectangle(screen.X, screen.Y, screen.Width, screen.Height);
        // the four corners: where each window sits and which way its bracket opens
        foreach (var (x, y, cx, cy) in new[]
                 {
                     (r.Left + inset, r.Top + inset, 1, 1), (r.Right - inset - size, r.Top + inset, -1, 1),
                     (r.Left + inset, r.Bottom - inset - size, 1, -1), (r.Right - inset - size, r.Bottom - inset - size, -1, -1),
                 })
            _pieces.Add(new Piece(new Rectangle(x, y, size, size), g => Corner(g, size, arm, cx, cy)));
        int pillW = (int)(250 * _s), pillH = (int)(64 * _s);
        _pieces.Add(new Piece(new Rectangle(r.Left + (r.Width - pillW) / 2, r.Top + (int)(34 * _s), pillW, pillH), Pill));
        _timer.Tick += (_, _) => Tick();
    }

    public event Action? Finished;

    public void Show()
    {
        foreach (var p in _pieces) p.ShowFlash();
        _clock.Restart();
        Tick();
        _timer.Start();
    }

    // 0..1 how far the brackets have snapped in (a little overshoot), and how opaque everything is right now
    private (double Snap, double Alpha) State()
    {
        double t = _clock.ElapsedMilliseconds;
        double k = Math.Min(1, t / SnapMs);
        double snap = 1 + 2.2 * Math.Pow(k - 1, 3) + 1.2 * Math.Pow(k - 1, 2);
        double alpha = Math.Min(1, t / 90);
        // one blink, like a shutter
        if (t > SnapMs + 120 && t < SnapMs + 200) alpha *= 0.25;
        if (t > TotalMs - FadeMs) alpha *= Math.Max(0, (TotalMs - t) / FadeMs);
        return (snap, alpha);
    }

    private void Tick()
    {
        if (_clock.ElapsedMilliseconds >= TotalMs)
        {
            _timer.Stop();
            Finished?.Invoke();
            return;
        }
        foreach (var p in _pieces) p.Render();
    }

    private void Corner(Graphics g, int size, int arm, int cx, int cy)
    {
        var (snap, alpha) = State();
        // starts a little further out and snaps into the corner
        float off = (float)((1 - snap) * 40 * _s);
        float ox = cx > 0 ? off : size - off, oy = cy > 0 ? off : size - off;
        float thick = 7 * _s;
        using var path = new GraphicsPath();
        path.AddLine(ox + cx * arm, oy, ox, oy);
        path.AddLine(ox, oy, ox, oy + cy * arm);
        int a = (int)(255 * alpha);
        using (var shadow = new Pen(Color.FromArgb(a * 90 / 255, 0, 0, 0), thick + 5 * _s) { LineJoin = LineJoin.Round, StartCap = LineCap.Round, EndCap = LineCap.Round })
            g.DrawPath(shadow, path);
        using var pen = new Pen(Color.FromArgb(a, 255, 255, 255), thick) { LineJoin = LineJoin.Round, StartCap = LineCap.Round, EndCap = LineCap.Round };
        g.DrawPath(pen, path);
    }

    private void Pill(Graphics g)
    {
        var (snap, alpha) = State();
        int a = (int)(255 * alpha);
        var box = g.VisibleClipBounds;
        float drop = (float)((1 - snap) * -18 * _s);
        var r = new RectangleF(2, 2 + drop, box.Width - 4, box.Height - 4);
        using (var path = Round(r, r.Height / 2))
        using (var fill = new SolidBrush(Color.FromArgb(a * 235 / 255, 244, 244, 244)))
        using (var edge = new Pen(Color.FromArgb(a * 60 / 255, 0, 0, 0), 1.5f * _s))
        {
            g.FillPath(fill, path);
            g.DrawPath(edge, path);
        }
        float faceSize = r.Height * 0.86f;
        if (_face != null)
        {
            using var attrs = new System.Drawing.Imaging.ImageAttributes();
            attrs.SetColorMatrix(new System.Drawing.Imaging.ColorMatrix { Matrix33 = alpha > 0 ? (float)alpha : 0 });
            g.DrawImage(_face, Rectangle.Round(new RectangleF(r.X + 8 * _s, r.Y + (r.Height - faceSize) / 2, faceSize, faceSize)),
                0, 0, _face.Width, _face.Height, GraphicsUnit.Pixel, attrs);
        }
        using var font = new Font("Segoe UI Semibold", 15f * _s, GraphicsUnit.Pixel);
        using var ink = new SolidBrush(Color.FromArgb(a, 10, 10, 10));
        var fmt = new StringFormat { LineAlignment = StringAlignment.Center };
        g.DrawString(_label, font, ink, new RectangleF(r.X + faceSize + 14 * _s, r.Y, r.Width - faceSize - 18 * _s, r.Height), fmt);
    }

    private static GraphicsPath Round(RectangleF r, float radius)
    {
        var p = new GraphicsPath();
        float d = radius * 2;
        p.AddArc(r.X, r.Y, d, d, 180, 90);
        p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
        p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
        p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
        p.CloseFigure();
        return p;
    }

    public void Dispose()
    {
        _timer.Dispose();
        foreach (var p in _pieces) p.Dispose();
        _face?.Dispose();
    }

    /// <summary>One little click-through window, drawn by its owner every frame.</summary>
    private sealed class Piece : Form
    {
        private readonly Rectangle _area;
        private readonly Action<Graphics> _draw;

        public Piece(Rectangle area, Action<Graphics> draw)
        {
            _area = area;
            _draw = draw;
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            Bounds = area;
        }

        protected override bool ShowWithoutActivation => true;

        protected override CreateParams CreateParams
        {
            get
            {
                var cp = base.CreateParams;
                cp.ExStyle |= 0x80000 /* LAYERED */ | 0x20 /* TRANSPARENT */ | 0x80 /* TOOLWINDOW */ | 0x8000000 /* NOACTIVATE */ | 0x8 /* TOPMOST */;
                return cp;
            }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            // WDA_EXCLUDEFROMCAPTURE: invisible to screen capture, so it never lands in a clip
            if (!SetWindowDisplayAffinity(Handle, 0x11)) Log.Warn("Screen flash could not be excluded from capture");
        }

        public void ShowFlash()
        {
            CreateHandle();
            ShowWindow(Handle, 4 /* SW_SHOWNOACTIVATE */);
        }

        public void Render()
        {
            using var bmp = new Bitmap(_area.Width, _area.Height, System.Drawing.Imaging.PixelFormat.Format32bppPArgb);
            using (var g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.SetClip(new Rectangle(0, 0, _area.Width, _area.Height));
                _draw(g);
            }
            IntPtr screenDc = GetDC(IntPtr.Zero);
            IntPtr memDc = CreateCompatibleDC(screenDc);
            IntPtr hBitmap = bmp.GetHbitmap(Color.FromArgb(0));
            IntPtr old = SelectObject(memDc, hBitmap);
            try
            {
                var size = new SIZE { cx = bmp.Width, cy = bmp.Height };
                var src = new POINT();
                var dst = new POINT { x = _area.X, y = _area.Y };
                var blend = new BLENDFUNCTION { BlendOp = 0, BlendFlags = 0, SourceConstantAlpha = 255, AlphaFormat = 1 };
                UpdateLayeredWindow(Handle, screenDc, ref dst, ref size, memDc, ref src, 0, ref blend, 2 /* ULW_ALPHA */);
            }
            finally
            {
                SelectObject(memDc, old);
                DeleteObject(hBitmap);
                DeleteDC(memDc);
                ReleaseDC(IntPtr.Zero, screenDc);
            }
        }

        [StructLayout(LayoutKind.Sequential)] private struct POINT { public int x, y; }
        [StructLayout(LayoutKind.Sequential)] private struct SIZE { public int cx, cy; }
        [StructLayout(LayoutKind.Sequential, Pack = 1)] private struct BLENDFUNCTION { public byte BlendOp, BlendFlags, SourceConstantAlpha, AlphaFormat; }

        [DllImport("user32.dll")] private static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr hdcDst, ref POINT pptDst, ref SIZE psize, IntPtr hdcSrc, ref POINT pprSrc, int crKey, ref BLENDFUNCTION pblend, int dwFlags);
        [DllImport("user32.dll")] private static extern bool SetWindowDisplayAffinity(IntPtr hwnd, uint affinity);
        [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hwnd, int cmd);
        [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr hwnd);
        [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr hwnd, IntPtr hdc);
        [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleDC(IntPtr hdc);
        [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr hdc);
        [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr hdc, IntPtr obj);
        [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr obj);
    }
}
