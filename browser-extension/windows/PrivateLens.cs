using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal static class PrivateLens
{
    private const uint ExcludeFromCapture = 0x11;
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 32768 };
    private static Stream output;

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetWindowDisplayAffinity(IntPtr window, uint affinity);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool GetWindowDisplayAffinity(IntPtr window, out uint affinity);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")]
    private static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongW")]
    private static extern int SetWindowLong(IntPtr window, int index, int value);
    [DllImport("ntdll.dll")]
    private static extern int RtlGetVersion(ref WindowsVersion version);
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct WindowsVersion
    {
        public int Size, Major, Minor, Build, Platform;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string ServicePack;
    }

    [STAThread]
    public static void Main()
    {
        output = Console.OpenStandardOutput();
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        var version = new WindowsVersion { Size = Marshal.SizeOf(typeof(WindowsVersion)) };
        if (RtlGetVersion(ref version) != 0 || version.Build < 19041)
        {
            Reply("error", "Private Lens requires Windows 10 version 2004 or later.");
            return;
        }
        using (var lens = new Lens("Client Lens", true)) using (var evidence = new Lens("View source"))
        {
            if (!lens.Protect(0.88) || !evidence.Protect(0.97))
            {
                Reply("error", "Windows could not exclude both Lens windows from capture.");
                return;
            }

            var area = Screen.FromPoint(Cursor.Position).WorkingArea;
            int width = Math.Min(368, area.Width - 40);
            lens.SetBounds(area.Right - width - 20, area.Bottom - 140, width, 116);
            var title = lens.AddLabel(lens.Content, "Waiting for a cue…", Lens.Heading, Lens.Ink);
            var cue = lens.AddLabel(lens.Content, "", Lens.Body, Lens.Muted);
            var view = lens.AddButton(lens.Content, "View source  ↗", null, true);
            view.AccessibleName = "View source";
            view.Hide();
            lens.CloseRequested = lens.Close;
            evidence.CloseRequested = evidence.Hide;

            Action positionEvidence = () =>
            {
                if (evidence.UserPositioned) return;
                var display = Screen.FromRectangle(lens.Bounds).WorkingArea;
                int height = Math.Min(340, display.Height - 30);
                int above = lens.Top - display.Top - 10;
                int below = display.Bottom - lens.Bottom - 10;
                bool useAbove = above >= height || above >= below;
                int available = useAbove ? above : below;
                height = Math.Min(height, Math.Max(110, available));
                int top = useAbove ? lens.Top - height - 10 : lens.Bottom + 10;
                int x = Math.Max(display.Left, Math.Min(lens.Left, display.Right - width));
                int y = Math.Max(display.Top, Math.Min(top, display.Bottom - height));
                evidence.SetBounds(x, y, width, height);
            };
            Action position = () =>
            {
                int height = Math.Min(Math.Min(270, area.Height - 24), 43 + lens.Content.PreferredSize.Height);
                if (lens.UserPositioned)
                {
                    lens.Height = height;
                    lens.ClampToDisplay();
                }
                else
                {
                    lens.SetBounds(area.Right - width - 20, area.Bottom - height - 24, width, height);
                }
                positionEvidence();
            };
            lens.DragFinished += positionEvidence;
            position();
            string currentLink = null;
            IList sources = null;
            Action showSources = () =>
            {
                if (evidence.Visible || String.IsNullOrEmpty(currentLink)) return;
                if (!evidence.ApplyProtection()) { lens.Close(); return; }
                evidence.Content.SuspendLayout();
                try
                {
                    evidence.ClearContent();
                    if (sources != null)
                    {
                        for (int i = 0; i < sources.Count && i < 4; i++)
                        {
                            var source = sources[i] as Dictionary<string, object>;
                            if (source == null) continue;
                            int index = i;
                            evidence.AddCitation(Text(source, "ownership", 40), Text(source, "point", 350),
                                Text(source, "quote", 500), Text(source, "name", 180), () => Reply("open", index));
                        }
                    }
                }
                finally { evidence.Content.ResumeLayout(true); }
                positionEvidence();
                evidence.Show();
            };
            view.Click += (sender, args) =>
            {
                if (evidence.Visible) evidence.Hide();
                else showSources();
            };
            evidence.FormClosing += (sender, args) =>
            {
                if (args.CloseReason == CloseReason.UserClosing) { args.Cancel = true; evidence.Hide(); }
            };

            lens.Shown += (sender, args) =>
            {
                if (!lens.ApplyProtection() || !evidence.ApplyProtection())
                {
                    Reply("error", "Windows could not verify capture exclusion.");
                    lens.Close();
                    return;
                }
                Reply("ready", new { cueOpacity = lens.Opacity, sourcesOpacity = evidence.Opacity });
                var reader = new Thread(() => ReadMessages(lens, message =>
                {
#if SMOKE_TEST
                    if (Text(message, "action", 32) == "showSources")
                    {
                        view.PerformClick();
                        Reply("sourceCheck", new {
                            visible = evidence.Visible,
                            cards = evidence.Content.Controls.Count,
                            answer = cue.Visible ? cue.Text : "",
                            pointer = lens.CheckPointerModes(cue, view)
                        });
                        return;
                    }
#endif
                    string link = Text(message, "link", 2048);
                    IList incoming = message.GetValueOrDefault("sources") as IList;
                    if (currentLink != link || SourcesKey(sources) != SourcesKey(incoming)) evidence.Hide();
                    sources = incoming;
                    currentLink = link;
                    string heading = Text(message, "title", 130);
                    title.Text = heading.Length == 0 ? "Waiting for a cue…" : heading;
                    string answer = Text(message, "text", 280);
                    // A cue tab opened before an update may still relay the citation without its answer.
                    if (answer.Length == 0 && link.Length > 0 && sources != null && sources.Count > 0)
                    {
                        var source = sources[0] as Dictionary<string, object>;
                        if (source != null)
                        {
                            answer = Text(source, "point", 280);
                            if (answer.Length == 0) answer = Text(source, "quote", 280);
                        }
                    }
                    cue.Text = heading.Length == 0 ? Text(message, "status", 100) : answer;
                    cue.Visible = cue.Text.Length > 0;
                    view.Visible = link.Length > 0;
                    position();
                })) { IsBackground = true };
                reader.Start();
            };
            Application.Run(lens);
        }
    }

    private static object GetValueOrDefault(this Dictionary<string, object> values, string key)
    {
        object value;
        return values.TryGetValue(key, out value) ? value : null;
    }

    // What the source cards show. A cue that keeps its link can still gain or change citations.
    private static string SourcesKey(IList sources)
    {
        var key = new StringBuilder();
        if (sources != null)
        {
            foreach (var item in sources)
            {
                var source = item as Dictionary<string, object>;
                if (source != null) key.Append(Text(source, "url", 2048)).Append('').Append(Text(source, "name", 180)).Append('').Append(Text(source, "quote", 500)).Append('');
            }
        }
        return key.ToString();
    }

    private static string Text(Dictionary<string, object> values, string key, int max)
    {
        var text = values.GetValueOrDefault(key) as string ?? "";
        return text.Length > max ? text.Substring(0, max) : text;
    }

    private static void ReadMessages(Form lens, Action<Dictionary<string, object>> show)
    {
        using (var reader = new BinaryReader(Console.OpenStandardInput(), Encoding.UTF8))
        {
            try
            {
                while (true)
                {
                    int length = reader.ReadInt32();
                    if (length < 1 || length > 32768) break;
                    byte[] bytes = reader.ReadBytes(length);
                    if (bytes.Length != length) break;
                    var message = Json.Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(bytes));
                    if (message == null) break;
                    lens.Invoke((Action)(() => show(message)));
                }
            }
            catch (IOException) { }
            catch (InvalidOperationException) { }
            catch (ArgumentException) { }
            finally
            {
                try { lens.BeginInvoke((Action)lens.Close); }
                catch (InvalidOperationException) { }
            }
        }
    }

    private static void Reply(string type, object value)
    {
        byte[] bytes = Encoding.UTF8.GetBytes(Json.Serialize(new { type = type, value = value }));
        byte[] length = BitConverter.GetBytes(bytes.Length);
        output.Write(length, 0, length.Length);
        output.Write(bytes, 0, bytes.Length);
        output.Flush();
    }

    private sealed class Lens : Form
    {
        private static readonly Color Surface = Color.FromArgb(240, 250, 244);
        private static readonly Color Header = Color.FromArgb(221, 242, 230);
        private static readonly Color Tile = Color.FromArgb(251, 255, 252);
        private static readonly Color Line = Color.FromArgb(173, 206, 189);
        private static readonly Color Mint = Color.FromArgb(178, 231, 202);
        private static readonly Color Accent = Color.FromArgb(29, 89, 67);
        public static readonly Color Ink = Color.FromArgb(21, 48, 39);
        public static readonly Color Muted = Color.FromArgb(66, 96, 83);
        public static readonly Font Heading = new Font("Segoe UI Semibold", 13);
        public static readonly Font Body = new Font("Segoe UI", 10);
        private static readonly Font ActionFont = new Font("Segoe UI Semibold", 9);
        public readonly FlowLayoutPanel Content;
        public Action CloseRequested;
        public event Action DragFinished;
        public bool UserPositioned { get; private set; }
        private readonly Panel header;
        private readonly System.Windows.Forms.Timer pointerTimer;
        private readonly Button pointerMode;
        private bool clickThrough;

        public Lens(string label, bool hasPointerToggle = false)
        {
            Text = "Cuelensa " + label;
            AccessibleName = label;
            ShowInTaskbar = false;
            TopMost = true;
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            BackColor = Surface;
            ForeColor = Ink;
            KeyPreview = true;
            Padding = new Padding(1);
            DoubleBuffered = true;

            Content = new FlowLayoutPanel {
                Dock = DockStyle.Fill, FlowDirection = FlowDirection.TopDown,
                WrapContents = false, AutoScroll = true, Padding = new Padding(15, 8, 15, 12)
            };
            header = new Panel { Dock = DockStyle.Top, Height = 42, BackColor = Header };
            header.Paint += (sender, args) =>
            {
                args.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
                using (var brush = new SolidBrush(Accent))
                    for (int row = 0; row < 3; row++)
                        for (int column = 0; column < 2; column++)
                            args.Graphics.FillEllipse(brush, 15 + column * 4, 16 + row * 4, 2, 2);
            };
            var heading = new Label {
                Text = label, AutoSize = true, Location = new Point(31, 12),
                ForeColor = Accent, Font = ActionFont
            };
            var close = CreateButton("×", () => { if (CloseRequested != null) CloseRequested(); }, false);
            close.Size = new Size(30, 28);
            close.Anchor = AnchorStyles.Top | AnchorStyles.Right;
            close.Location = new Point(header.ClientSize.Width - 41, 7);
            close.AccessibleName = "Close " + label;
            header.Controls.Add(heading);
            header.Controls.Add(close);
            EnableDragging(header);
            EnableDragging(heading);
            Controls.Add(Content);
            Controls.Add(header);
            if (hasPointerToggle)
            {
                clickThrough = true;
                pointerMode = CreateButton("Click-through: On", null, false);
                pointerMode.Size = new Size(124, 28);
                pointerMode.Anchor = AnchorStyles.Top | AnchorStyles.Right;
                pointerMode.Location = new Point(header.ClientSize.Width - 173, 7);
                pointerMode.Click += (sender, args) =>
                {
                    clickThrough = !clickThrough;
                    pointerMode.Text = clickThrough ? "Click-through: On" : "Click-through: Off";
                    UpdatePointerTransparency(Cursor.Position);
                };
                header.Controls.Add(pointerMode);
                Shown += (sender, args) =>
                {
                    if ((GetWindowLong(Handle, ExtendedStyle) & Layered) != 0) return;
                    clickThrough = false;
                    pointerMode.Text = "Click-through: Off";
                    pointerMode.Enabled = false;
                };
                pointerTimer = new System.Windows.Forms.Timer { Interval = 16 };
                pointerTimer.Tick += (sender, args) => UpdatePointerTransparency(Cursor.Position);
                VisibleChanged += (sender, args) => pointerTimer.Enabled = Visible;
                Disposed += (sender, args) => pointerTimer.Dispose();
            }
            KeyDown += (sender, args) =>
            {
                if (args.KeyCode == Keys.Escape && CloseRequested != null)
                {
                    args.Handled = true;
                    CloseRequested();
                }
            };
        }

        private void EnableDragging(Control grip)
        {
            grip.Cursor = Cursors.SizeAll;
            Point offset = Point.Empty;
            bool moving = false;
            grip.MouseDown += (sender, args) =>
            {
                if (args.Button != MouseButtons.Left) return;
                offset = new Point(Cursor.Position.X - Left, Cursor.Position.Y - Top);
                moving = true;
                grip.Capture = true;
            };
            grip.MouseMove += (sender, args) =>
            {
                if (!moving) return;
                Point destination = new Point(Cursor.Position.X - offset.X, Cursor.Position.Y - offset.Y);
                if (destination == Location) return;
                UserPositioned = true;
                Location = destination;
            };
            grip.MouseUp += (sender, args) =>
            {
                if (args.Button != MouseButtons.Left || !moving) return;
                grip.Capture = false;
            };
            grip.MouseCaptureChanged += (sender, args) =>
            {
                if (!moving || grip.Capture) return;
                moving = false;
                ClampToDisplay();
                if (DragFinished != null) DragFinished();
            };
        }

        public void ClampToDisplay()
        {
            var display = Screen.FromRectangle(Bounds).WorkingArea;
            Location = new Point(
                Math.Max(display.Left, Math.Min(Left, display.Right - Width)),
                Math.Max(display.Top, Math.Min(Top, display.Bottom - Height)));
        }

        private const int ExtendedStyle = -20;
        private const int Layered = 0x80000;
        private const int Transparent = 0x20;

#if SMOKE_TEST
        public object CheckPointerModes(Control answer, Control source)
        {
            if (!pointerMode.Enabled) return null;
            var body = answer.PointToScreen(new Point(2, 2));
            var button = source.PointToScreen(new Point(2, 2));
            Func<Point, bool> passes = point =>
            {
                UpdatePointerTransparency(point);
                return (GetWindowLong(Handle, ExtendedStyle) & Transparent) != 0;
            };
            bool on = passes(body);
            bool sourceOn = passes(button);
            pointerMode.PerformClick();
            bool off = passes(body);
            bool sourceOff = passes(button);
            pointerMode.PerformClick();
            return new { on, off, sourceOn, sourceOff, restored = passes(body) };
        }
#endif

        private void UpdatePointerTransparency(Point screenPoint)
        {
            if (!IsHandleCreated || !Visible) return;
            int style = GetWindowLong(Handle, ExtendedStyle);
            if ((style & Layered) == 0) return;
            // Only the cue's passive body passes clicks to other applications.
            // Keep the header, buttons, and any interaction that owns mouse capture active.
            bool passThrough = clickThrough && RectangleToScreen(ClientRectangle).Contains(screenPoint) &&
                !header.RectangleToScreen(header.ClientRectangle).Contains(screenPoint) &&
                !header.Capture;
            foreach (Control child in header.Controls)
                if (child.Capture) passThrough = false;
            foreach (Control child in Content.Controls)
                if (child is Button && child.Visible &&
                    (child.Capture || child.RectangleToScreen(child.ClientRectangle).Contains(screenPoint)))
                    passThrough = false;
            int next = passThrough ? style | Transparent : style & ~Transparent;
            if (style == next) return;
            SetWindowLong(Handle, ExtendedStyle, next);
            uint affinity;
            if (!GetWindowDisplayAffinity(Handle, out affinity) || affinity != ExcludeFromCapture)
                Close();
        }

        protected override bool ShowWithoutActivation { get { return true; } }

        protected override void OnSizeChanged(EventArgs args)
        {
            base.OnSizeChanged(args);
            if (Width < 24 || Height < 24) return;
            using (var path = RoundedPath(new Rectangle(0, 0, Width, Height), 18))
            {
                var old = Region;
                Region = new Region(path);
                if (old != null) old.Dispose();
            }
        }

        protected override void OnPaint(PaintEventArgs args)
        {
            base.OnPaint(args);
            if (Width < 24 || Height < 24) return;
            args.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            using (var path = RoundedPath(new Rectangle(1, 1, Width - 3, Height - 3), 17))
            using (var pen = new Pen(Line))
                args.Graphics.DrawPath(pen, path);
        }

        private static GraphicsPath RoundedPath(Rectangle bounds, int diameter)
        {
            var path = new GraphicsPath();
            path.AddArc(bounds.Left, bounds.Top, diameter, diameter, 180, 90);
            path.AddArc(bounds.Right - diameter, bounds.Top, diameter, diameter, 270, 90);
            path.AddArc(bounds.Right - diameter, bounds.Bottom - diameter, diameter, diameter, 0, 90);
            path.AddArc(bounds.Left, bounds.Bottom - diameter, diameter, diameter, 90, 90);
            path.CloseFigure();
            return path;
        }

        public bool Protect(double opacity)
        {
            Opacity = opacity;
            if (ApplyProtection()) return true;
            // Some Windows capture paths reject affinity on layered windows.
            Opacity = 1;
            return ApplyProtection();
        }

        public bool ApplyProtection()
        {
            uint actual;
            return SetWindowDisplayAffinity(Handle, ExcludeFromCapture) &&
                GetWindowDisplayAffinity(Handle, out actual) && actual == ExcludeFromCapture;
        }

        public Label AddLabel(FlowLayoutPanel parent, string text, Font font, Color color)
        {
            var label = new Label {
                Text = text, AutoSize = true, MaximumSize = new Size(Math.Max(100, Width - 76), 0),
                ForeColor = color, Font = font, UseMnemonic = false, Margin = new Padding(0, 0, 0, 6)
            };
            parent.Controls.Add(label);
            if (text.Length == 0) label.Hide();
            return label;
        }

        private sealed class LensButton : Button
        {
            private readonly bool primary;
            private bool hovered;

            public LensButton(string text, bool primary)
            {
                this.primary = primary;
                Text = text;
                Font = ActionFont;
                FlatStyle = FlatStyle.Flat;
                UseMnemonic = false;
                ForeColor = Ink;
                Cursor = Cursors.Hand;
                SetStyle(ControlStyles.OptimizedDoubleBuffer, true);
            }

            protected override void OnMouseEnter(EventArgs args)
            {
                base.OnMouseEnter(args);
                hovered = true;
                Invalidate();
            }

            protected override void OnMouseLeave(EventArgs args)
            {
                base.OnMouseLeave(args);
                hovered = false;
                Invalidate();
            }

            protected override void OnPaint(PaintEventArgs args)
            {
                if (Width < 12 || Height < 12) return;
                args.Graphics.Clear(Parent == null ? Surface : Parent.BackColor);
                args.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
                Color fill = primary ? (hovered ? Color.FromArgb(157, 222, 188) : Mint) :
                    (hovered ? Header : Tile);
                bool focus = Focused && ShowFocusCues;
                using (var path = RoundedPath(new Rectangle(1, 1, Width - 3, Height - 3), 14))
                using (var brush = new SolidBrush(fill))
                using (var pen = new Pen(focus ? Accent : Line, focus ? 2 : 1))
                {
                    args.Graphics.FillPath(brush, path);
                    args.Graphics.DrawPath(pen, path);
                }
                var bounds = Rectangle.Inflate(ClientRectangle, -6, -2);
                TextRenderer.DrawText(args.Graphics, Text, Font, bounds, Ink,
                    TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter |
                    TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix);
            }
        }

        private static Button CreateButton(string text, Action action, bool primary)
        {
            var button = new LensButton(text, primary);
            if (action != null) button.Click += (sender, args) => action();
            return button;
        }

        public Button AddButton(FlowLayoutPanel parent, string text, Action action, bool primary)
        {
            var button = CreateButton(text, action, primary);
            button.AutoSize = true;
            button.MinimumSize = new Size(100, 32);
            button.MaximumSize = new Size(Math.Max(100, Width - 76), 0);
            button.Padding = new Padding(8, 0, 8, 0);
            button.Margin = new Padding(0, 4, 0, 4);
            parent.Controls.Add(button);
            return button;
        }

        public void AddCitation(string ownership, string point, string quote, string name, Action open)
        {
            var card = new FlowLayoutPanel {
                AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink,
                MinimumSize = new Size(Math.Max(128, Width - 56), 0),
                FlowDirection = FlowDirection.TopDown, WrapContents = false,
                BackColor = Tile, Margin = new Padding(0, 0, 0, 8), Padding = new Padding(9, 8, 9, 5)
            };
            AddLabel(card, ownership, ActionFont, Accent);
            AddLabel(card, point, Body, Ink);
            AddLabel(card, quote, Body, Muted);
            AddButton(card, name.Length > 0 ? name + "  ↗" : "Open source  ↗", open, false);
            Content.Controls.Add(card);
        }

        public void ClearContent()
        {
            while (Content.Controls.Count > 0) Content.Controls[0].Dispose();
        }
    }
}
