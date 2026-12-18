using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

internal sealed class SpotifyHost : Form
{
    private const string SpotifyDownloadUrl = "https://www.spotify.com/cz/download/windows/";
    private static readonly Color PureBlack = Color.Black;
    private static readonly Color Background = Color.FromArgb(14, 14, 17);
    private static readonly Color Surface = Color.FromArgb(29, 29, 34);

    private sealed class PrelaunchState
    {
        public string ResolvedExePath;
        public string PreparedExePath;
        public bool PrelaunchedByUs;
    }

    private readonly IntPtr parent;
    private readonly int header;
    private readonly bool integratedOverlay;
    private readonly string nativeSpotifyExe;
    private readonly NativePatchOptions patchOptions;
    private System.Threading.Tasks.Task<PrelaunchState> initialPrelaunchTask;
    private Button topBackBtn;
    private Button returnButton;
    private bool recoveryIconsLoaded;

    private sealed class NativeHostPanel : Panel
    {
        private const int WM_SETFOCUS = 0x0007;
        private const int WM_MOUSEACTIVATE = 0x0021;
        private const int WM_PARENTNOTIFY = 0x0210;
        private const int WM_LBUTTONDOWN = 0x0201;
        private const int WM_RBUTTONDOWN = 0x0204;
        private const int MA_ACTIVATE = 1;
        private const int WS_EX_CONTROLPARENT = 0x00010000;

        public Action<bool> OnRequestFocus;

        protected override CreateParams CreateParams
        {
            get
            {
                var cp = base.CreateParams;
                cp.ExStyle |= WS_EX_CONTROLPARENT;
                return cp;
            }
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_MOUSEACTIVATE)
            {
                var handler = OnRequestFocus;
                if (handler != null) handler(true);
                m.Result = new IntPtr(MA_ACTIVATE);
                return;
            }
            if (m.Msg == WM_SETFOCUS)
            {
                var handler = OnRequestFocus;
                if (handler != null) handler(false);
                return;
            }
            if (m.Msg == WM_PARENTNOTIFY)
            {
                int childMsg = m.WParam.ToInt32() & 0xFFFF;
                if (childMsg == WM_LBUTTONDOWN || childMsg == WM_RBUTTONDOWN)
                {
                    var handler = OnRequestFocus;
                    if (handler != null) handler(true);
                }
            }
            base.WndProc(ref m);
        }
    }

    private enum EdgeGuardRole
    {
        Top,
        Left,
        Right,
        Bottom,
    }

    /// <summary>
    /// Thin invisible (WS_EX_LAYERED, alpha=1) child strip placed strictly above embedded Spotify's
    /// outer 5-6 DIP frame border so Spotify's Chrome_WidgetWin_1 never returns HTTOP/HTLEFT/HTRIGHT/
    /// HTBOTTOM and never initiates its own SC_SIZE tug-of-war inside Tempo Desktop.
    /// </summary>
    private sealed class EdgeGuardStrip : Control
    {
        private const int CS_DBLCLKS = 0x0008;
        private const int WS_CLIPSIBLINGS = 0x04000000;
        private const int WS_EX_LAYERED = 0x00080000;
        private const uint LWA_ALPHA = 0x0002;
        private const int WM_NCHITTEST = 0x0084;
        private const int WM_SETCURSOR = 0x0020;
        private const int WM_MOUSEACTIVATE = 0x0021;
        private const int WM_LBUTTONDOWN = 0x0201;
        private const int WM_MOUSEMOVE = 0x0200;
        private const int WM_LBUTTONUP = 0x0202;
        private const int WM_LBUTTONDBLCLK = 0x0203;
        private const int WM_CAPTURECHANGED = 0x0215;
        private const int HTCLIENT = 1;
        private const int MA_ACTIVATE = 1;

        public readonly EdgeGuardRole Role;
        public Func<bool> IsParentZoomed;
        public Func<double> GetScale;
        public Action OnStartCaptionDrag;
        public Action OnCaptionDoubleClick;
        public Action<int> OnStartParentResize;
        public Action OnClickFocusSpotify;

        private bool dragArmed;
        private bool layeredReady;
        private PointStruct pressScreenPt;

        public bool IsDragArmed { get { return dragArmed; } }
        public bool IsLayeredReady { get { return layeredReady; } }

        public EdgeGuardStrip(EdgeGuardRole role)
        {
            Role = role;
            BackColor = Color.Black;
            TabStop = false;
            SetStyle(ControlStyles.Selectable, false);
        }

        protected override CreateParams CreateParams
        {
            get
            {
                var cp = base.CreateParams;
                cp.ClassStyle |= CS_DBLCLKS;
                cp.Style |= WS_CLIPSIBLINGS;
                cp.ExStyle |= WS_EX_LAYERED;
                return cp;
            }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            layeredReady = SetLayeredWindowAttributes(Handle, 0, 1, LWA_ALPHA);
            if (!layeredReady)
            {
                Visible = false;
            }
        }

        protected override void OnPaintBackground(PaintEventArgs e)
        {
            e.Graphics.Clear(Color.Black);
        }

        private int ResolveResizeDirection(Point clientPt)
        {
            if (OnStartParentResize == null) return 0;
            if (IsParentZoomed != null && IsParentZoomed()) return 0;
            double scale = GetScale != null ? GetScale() : 1.0;
            int cornerPx = Math.Max(14, (int)Math.Ceiling(16.0 * scale));
            switch (Role)
            {
                case EdgeGuardRole.Top:
                {
                    int resizeBand = Math.Max(3, (int)Math.Ceiling(3.0 * scale));
                    if (clientPt.Y >= resizeBand) return 0;
                    if (clientPt.X < cornerPx) return WMSZ_TOPLEFT;
                    return WMSZ_TOP;
                }
                case EdgeGuardRole.Left:
                    return WMSZ_LEFT;
                case EdgeGuardRole.Right:
                    return WMSZ_RIGHT;
                case EdgeGuardRole.Bottom:
                    if (clientPt.X < cornerPx) return WMSZ_BOTTOMLEFT;
                    if (clientPt.X >= Width - cornerPx) return WMSZ_BOTTOMRIGHT;
                    return WMSZ_BOTTOM;
                default:
                    return 0;
            }
        }

        private Cursor CursorForDirection(int dir)
        {
            switch (dir)
            {
                case WMSZ_TOP:
                case WMSZ_BOTTOM:
                    return Cursors.SizeNS;
                case WMSZ_LEFT:
                case WMSZ_RIGHT:
                    return Cursors.SizeWE;
                case WMSZ_TOPLEFT:
                case WMSZ_BOTTOMRIGHT:
                    return Cursors.SizeNWSE;
                case WMSZ_TOPRIGHT:
                case WMSZ_BOTTOMLEFT:
                    return Cursors.SizeNESW;
                default:
                    return Cursors.Default;
            }
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_NCHITTEST)
            {
                m.Result = new IntPtr(HTCLIENT);
                return;
            }

            if (m.Msg == WM_SETCURSOR)
            {
                PointStruct screenPt;
                Cursor target = Cursors.Default;
                if (GetCursorPos(out screenPt))
                {
                    Point local = PointToClient(new Point(screenPt.X, screenPt.Y));
                    target = CursorForDirection(ResolveResizeDirection(local));
                }
                Cursor.Current = target;
                m.Result = new IntPtr(1);
                return;
            }

            if (m.Msg == WM_MOUSEACTIVATE)
            {
                m.Result = new IntPtr(MA_ACTIVATE);
                return;
            }

            if (m.Msg == WM_LBUTTONDBLCLK)
            {
                dragArmed = false;
                ReleaseCapture();
                if (Role == EdgeGuardRole.Top)
                {
                    var dbl = OnCaptionDoubleClick;
                    if (dbl != null) dbl();
                }
                m.Result = IntPtr.Zero;
                return;
            }

            if (m.Msg == WM_LBUTTONDOWN)
            {
                int lx = (short)(m.LParam.ToInt64() & 0xFFFF);
                int ly = (short)((m.LParam.ToInt64() >> 16) & 0xFFFF);
                int resizeDir = ResolveResizeDirection(new Point(lx, ly));
                if (resizeDir != 0)
                {
                    dragArmed = false;
                    var onResize = OnStartParentResize;
                    if (onResize != null) onResize(resizeDir);
                    m.Result = IntPtr.Zero;
                    return;
                }

                if (Role == EdgeGuardRole.Top)
                {
                    if (GetCursorPos(out pressScreenPt))
                    {
                        dragArmed = true;
                        SetCapture(Handle);
                    }
                }
                else
                {
                    var onFocus = OnClickFocusSpotify;
                    if (onFocus != null) onFocus();
                }
                m.Result = IntPtr.Zero;
                return;
            }

            if (m.Msg == WM_MOUSEMOVE)
            {
                if (dragArmed)
                {
                    if (!IsPrimaryMouseButtonDown())
                    {
                        dragArmed = false;
                        ReleaseCapture();
                    }
                    else
                    {
                        PointStruct cur;
                        if (GetCursorPos(out cur) &&
                            (Math.Abs(cur.X - pressScreenPt.X) >= 4 || Math.Abs(cur.Y - pressScreenPt.Y) >= 4))
                        {
                            dragArmed = false;
                            ReleaseCapture();
                            var onDrag = OnStartCaptionDrag;
                            if (onDrag != null) onDrag();
                        }
                    }
                }
                m.Result = IntPtr.Zero;
                return;
            }

            if (m.Msg == WM_LBUTTONUP)
            {
                bool wasArmed = dragArmed;
                dragArmed = false;
                if (GetCapture() == Handle) ReleaseCapture();
                if (wasArmed)
                {
                    var onFocus = OnClickFocusSpotify;
                    if (onFocus != null) onFocus();
                }
                m.Result = IntPtr.Zero;
                return;
            }

            if (m.Msg == WM_CAPTURECHANGED)
            {
                dragArmed = false;
            }

            base.WndProc(ref m);
        }
    }

    private readonly NativeHostPanel nativeHost = new NativeHostPanel();
    private readonly EdgeGuardStrip topEdgeGuard = new EdgeGuardStrip(EdgeGuardRole.Top);
    private readonly EdgeGuardStrip leftEdgeGuard = new EdgeGuardStrip(EdgeGuardRole.Left);
    private readonly EdgeGuardStrip rightEdgeGuard = new EdgeGuardStrip(EdgeGuardRole.Right);
    private readonly EdgeGuardStrip bottomEdgeGuard = new EdgeGuardStrip(EdgeGuardRole.Bottom);
    private readonly Panel fallbackTopBar = new Panel();
    private readonly LinkLabel status = new LinkLabel();
    private readonly ToolTip tips = new ToolTip();
    private readonly FlowLayoutPanel recovery = new FlowLayoutPanel();
    private readonly System.Windows.Forms.Timer follow = new System.Windows.Forms.Timer();
    private readonly System.Windows.Forms.Timer dragVerifyTimer = new System.Windows.Forms.Timer();
    private readonly System.Windows.Forms.Timer manualDragTimer = new System.Windows.Forms.Timer();
    private readonly NativeSpotifyController nativeController = new NativeSpotifyController();

    private Button retryButton;
    private Button downloadButton;
    private bool initialized;
    private bool initializing;
    private bool updatingSpotify;
    private bool closingHost;
    private bool wasVisible;
    private bool wasForeground;
    private bool wasMouseDown;
    private bool manualDragActive;
    private int manualDragOffsetX;
    private int manualDragOffsetY;
    private PointStruct manualDragStartPt;
    private PointStruct manualDragLastPt;
    private bool manualDragLeftTopZone;
    private TcpListener dragBridgeListener;
    private volatile bool dragBridgeRunning;
    private long suppressFocusUntilMs;
    private int focusRetryTicks;
    private long lastAutoFocusMs;
    private long attachedAtMs = -1;
    private bool initialSpotifyTrimDone;
    private long lastVisibleColdTrimMs = -1;
    private long hiddenSinceMs = -1;
    private long lastHiddenTrimMs = -1;
    private int trimBusy;
    private readonly Stopwatch focusClock = Stopwatch.StartNew();

    private const int DragBridgePort = 47921;

    [StructLayout(LayoutKind.Sequential)]
    private struct Rect { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    private struct PointStruct { public int X, Y; }

    [StructLayout(LayoutKind.Sequential)]
    private struct GuiThreadInfo
    {
        public int cbSize;
        public uint flags;
        public IntPtr hwndActive;
        public IntPtr hwndFocus;
        public IntPtr hwndCapture;
        public IntPtr hwndMenuOwner;
        public IntPtr hwndMoveSize;
        public IntPtr hwndCaret;
        public Rect rcCaret;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct WindowPlacement
    {
        public int length;
        public int flags;
        public int showCmd;
        public PointStruct ptMinPosition;
        public PointStruct ptMaxPosition;
        public Rect rcNormalPosition;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MonitorInfo
    {
        public int cbSize;
        public Rect rcMonitor;
        public Rect rcWork;
        public uint dwFlags;
    }

    [DllImport("user32.dll")]
    private static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")]
    private static extern bool IsZoomed(IntPtr window);
    [DllImport("user32.dll")]
    private static extern bool GetWindowPlacement(IntPtr window, ref WindowPlacement placement);
    [DllImport("user32.dll")]
    private static extern bool SetWindowPlacement(IntPtr window, ref WindowPlacement placement);
    [DllImport("user32.dll")]
    private static extern IntPtr MonitorFromWindow(IntPtr window, uint flags);
    [DllImport("user32.dll")]
    private static extern IntPtr MonitorFromPoint(PointStruct pt, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    private static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
    [DllImport("user32.dll")]
    private static extern bool GetGUIThreadInfo(uint threadId, ref GuiThreadInfo info);
    [DllImport("user32.dll")]
    private static extern bool PostMessage(IntPtr window, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")]
    private static extern IntPtr SendMessageTimeout(IntPtr window, uint msg, IntPtr wParam, IntPtr lParam, uint fuFlags, uint uTimeout, out IntPtr lpdwResult);
    [DllImport("user32.dll")]
    private static extern int SetWindowRgn(IntPtr window, IntPtr hRgn, bool bRedraw);
    [DllImport("gdi32.dll")]
    private static extern IntPtr CreateRectRgn(int left, int top, int right, int bottom);
    [DllImport("gdi32.dll")]
    private static extern int CombineRgn(IntPtr dest, IntPtr src1, IntPtr src2, int mode);
    [DllImport("gdi32.dll")]
    private static extern bool DeleteObject(IntPtr obj);
    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")]
    private static extern IntPtr WindowFromPoint(PointStruct pt);
    [DllImport("user32.dll")]
    private static extern IntPtr GetAncestor(IntPtr window, uint gaFlags);
    [DllImport("user32.dll")]
    private static extern bool IsChild(IntPtr parent, IntPtr window);
    [DllImport("user32.dll")]
    private static extern IntPtr GetTopWindow(IntPtr window);
    [DllImport("user32.dll")]
    private static extern bool GetClientRect(IntPtr window, out Rect bounds);
    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr window, out Rect bounds);
    [DllImport("user32.dll")]
    private static extern bool GetCursorPos(out PointStruct pt);
    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int vKey);
    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int nIndex);
    [DllImport("user32.dll")]
    private static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr window, IntPtr order, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetLayeredWindowAttributes(IntPtr hwnd, uint crKey, byte bAlpha, uint dwFlags);
    [DllImport("user32.dll")]
    private static extern IntPtr SetCapture(IntPtr hWnd);
    [DllImport("user32.dll")]
    private static extern IntPtr GetCapture();
    [DllImport("user32.dll")]
    private static extern bool ReleaseCapture();
    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr window, int nCmdShow);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SetParent(IntPtr child, IntPtr parent);
    [DllImport("user32.dll")]
    private static extern IntPtr GetParent(IntPtr window);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")]
    private static extern IntPtr GetWindowLongPtr(IntPtr window, int index);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")]
    private static extern IntPtr SetWindowLongPtr(IntPtr window, int index, IntPtr value);

    private const int SW_HIDE = 0;
    private const int SW_SHOWNORMAL = 1;
    private const int SW_SHOWMAXIMIZED = 3;
    private const int SW_SHOWNA = 8;
    private const int SW_RESTORE = 9;
    private const uint MONITOR_DEFAULTTOPRIMARY = 1;
    private const uint MONITOR_DEFAULTTONEAREST = 2;
    private const uint GA_ROOT = 2;
    private const uint SWP_NOSIZE = 0x0001;
    private const uint SWP_NOZORDER = 0x0004;
    private const uint SWP_NOACTIVATE = 0x0010;
    private const uint SWP_SHOWWINDOW = 0x0040;
    private const uint SMTO_ABORTIFHUNG = 0x0002;
    private const uint WM_NULL = 0x0000;
    private const int VK_LBUTTON = 0x01;
    private const int VK_RBUTTON = 0x02;
    private const int SM_SWAPBUTTON = 23;
    private const int WM_SETFOCUS = 0x0007;
    private const int WM_MOUSEACTIVATE = 0x0021;
    private const uint WM_SYSCOMMAND = 0x0112;
    private const int SC_SIZE = 0xF000;
    private const int SC_MOVE = 0xF010;
    private const int SC_MAXIMIZE = 0xF030;
    private const int SC_RESTORE = 0xF120;
    private const int WMSZ_LEFT = 1;
    private const int WMSZ_RIGHT = 2;
    private const int WMSZ_TOP = 3;
    private const int WMSZ_TOPLEFT = 4;
    private const int WMSZ_TOPRIGHT = 5;
    private const int WMSZ_BOTTOM = 6;
    private const int WMSZ_BOTTOMLEFT = 7;
    private const int WMSZ_BOTTOMRIGHT = 8;
    private const int HTCAPTION = 2;
    private const int RGN_DIFF = 4;
    private const int MA_ACTIVATE = 1;
    private const long WS_EX_CONTROLPARENT = 0x00010000L;

    [STAThread]
    private static void Main(string[] args)
    {
        if (args.Length >= 2 && string.Equals(args[0], "--trim-pids", StringComparison.Ordinal))
        {
            NativeSpotifyController.TrimProcessIds(args[1]);
            return;
        }

        if (args.Length >= 2 && string.Equals(args[0], "--sync-native-ui", StringComparison.Ordinal))
        {
            var exe = NativeSpotifyController.FindSpotifyExecutable(args[1]);
            bool enable = args.Length >= 3 && string.Equals(args[2], "1", StringComparison.Ordinal);
            bool adBlock = args.Length < 4 || !string.Equals(args[3], "0", StringComparison.Ordinal);
            bool hideUpgrade = args.Length < 5 || !string.Equals(args[4], "0", StringComparison.Ordinal);
            string syncRev = args.Length >= 6 ? args[5] : "0";
            NativeSpotifyPatcher.PrepareIsolatedRuntime(exe, new NativePatchOptions(enable, adBlock, hideUpgrade, syncRev));
            return;
        }

        long hwnd;
        int header;
        if (args.Length < 2 || !long.TryParse(args[0], out hwnd) || !int.TryParse(args[1], out header))
            return;

        string nativeExe = args.Length >= 3 ? args[2] : null;
        bool enhanceNative = args.Length < 4 || !string.Equals(args[3], "0", StringComparison.Ordinal);
        bool enableAdBlock = args.Length < 5 || !string.Equals(args[4], "0", StringComparison.Ordinal);
        bool enableHideUpgrade = args.Length < 6 || !string.Equals(args[5], "0", StringComparison.Ordinal);
        string adBlockSyncRev = args.Length >= 7 ? args[6] : "0";
        bool integratedOverlay = args.Length >= 8 && string.Equals(args[7], "1", StringComparison.Ordinal);
        var patchOpts = new NativePatchOptions(enhanceNative, enableAdBlock, enableHideUpgrade, adBlockSyncRev);

        // Kick off isolated runtime verification + Spotify.exe launch immediately on a background
        // thread BEFORE WinForms visual-styles/form initialization so CEF boots in parallel!
        var prelaunchTask = System.Threading.Tasks.Task.Run(() =>
        {
            var resolved = NativeSpotifyController.FindSpotifyExecutable(nativeExe);
            if (string.IsNullOrEmpty(resolved))
                return new PrelaunchState();

            var prepared = NativeSpotifyPatcher.PrepareIsolatedRuntime(resolved, patchOpts);
            if (string.IsNullOrEmpty(prepared))
                prepared = resolved;

            bool launched = NativeSpotifyController.PrelaunchSpotifyIfNeeded(prepared);
            return new PrelaunchState
            {
                ResolvedExePath = resolved,
                PreparedExePath = prepared,
                PrelaunchedByUs = launched,
            };
        });

        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using (var window = new SpotifyHost(new IntPtr(hwnd), header, integratedOverlay, nativeExe, patchOpts, prelaunchTask))
        {
            if (!window.Attach())
            {
                Console.Error.WriteLine("Could not attach Spotify to the Tempo window: " + Marshal.GetLastWin32Error());
                Environment.ExitCode = 1;
                return;
            }
            var watchdog = new Thread(() =>
            {
                try
                {
                    string command;
                    while ((command = Console.ReadLine()) != null)
                    {
                        if (command == "focus")
                        {
                            window.BeginInvoke(new Action(() => window.UpdateActivation(restoreFocus: true)));
                        }
                        else if (command == "trim")
                        {
                            window.QueueBackgroundMemoryTrim(includeAllSpotify: true, includeColdSpotify: true);
                        }
                        else if (command == "close")
                        {
                            window.BeginInvoke(new Action(window.Close));
                            return;
                        }
                    }
                    window.BeginInvoke(new Action(window.Close));
                }
                catch (InvalidOperationException) { }
            });
            watchdog.IsBackground = true;
            watchdog.Start();
            Application.Run(window);
        }
    }

    private static void EmitEvent(string line)
    {
        try
        {
            Console.Out.WriteLine(line);
            Console.Out.Flush();
        }
        catch { }
    }

    private bool Attach()
    {
        var handle = Handle;
        const int styleIndex = -16;
        const int exStyleIndex = -20;
        var style = GetWindowLongPtr(handle, styleIndex).ToInt64();
        SetWindowLongPtr(handle, styleIndex, new IntPtr((style & ~0x80000000L) | 0x46000000L));
        var exStyle = GetWindowLongPtr(handle, exStyleIndex).ToInt64();
        SetWindowLongPtr(handle, exStyleIndex, new IntPtr(exStyle | WS_EX_CONTROLPARENT));
        SetParent(handle, parent);
        return GetParent(handle) == parent;
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == WM_MOUSEACTIVATE && initialized && nativeController.IsAttached)
        {
            nativeController.FocusSpotify(forceActivate: true);
            m.Result = new IntPtr(MA_ACTIVATE);
            return;
        }
        if (m.Msg == WM_SETFOCUS && initialized && nativeController.IsAttached)
        {
            nativeController.FocusSpotify(forceActivate: false);
            return;
        }
        base.WndProc(ref m);
    }

    private SpotifyHost(
        IntPtr parent,
        int header,
        bool integratedOverlay,
        string nativeExePath,
        NativePatchOptions options,
        System.Threading.Tasks.Task<PrelaunchState> prelaunchTask)
    {
        this.parent = parent;
        this.header = header;
        this.integratedOverlay = integratedOverlay;
        nativeSpotifyExe = nativeExePath;
        patchOptions = options ?? new NativePatchOptions(true, true, true, "0");
        initialPrelaunchTask = prelaunchTask;

        AutoScaleMode = AutoScaleMode.None;
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        BackColor = PureBlack;
        ForeColor = Color.White;
        Font = new Font("Segoe UI", 10);
        Text = "Tempo Desktop · Spotify";
        Size = new Size(1100, 720);

        // Fallback top strip ONLY when Tempo runs with classic Windows titlebar (header == 0) AND native UI is off
        fallbackTopBar.Dock = DockStyle.Top;
        fallbackTopBar.Height = 36;
        fallbackTopBar.BackColor = PureBlack;
        fallbackTopBar.Padding = new Padding(8, 5, 8, 5);
        fallbackTopBar.Visible = false;

        topBackBtn = CreateCompactBarButton("YouTube Music", () =>
        {
            EmitEvent("return:ytm");
            Close();
        });
        topBackBtn.Dock = DockStyle.Left;
        tips.SetToolTip(topBackBtn, "Zpět do YouTube Music");
        fallbackTopBar.Controls.Add(topBackBtn);

        // Recovery bar shown only during fallback/error (icons decoded lazily on demand)
        returnButton = TextButton("YouTube Music", () =>
        {
            EmitEvent("return:ytm");
            Close();
        });
        tips.SetToolTip(returnButton, "Zpět do YouTube Music");
        returnButton.TextImageRelation = TextImageRelation.ImageBeforeText;

        retryButton = TextButton("Znovu zkusit", async () => await StartNativePlayer());
        downloadButton = TextButton("Stáhnout přímo ze Spotify", () => OpenExternal(SpotifyDownloadUrl));
        downloadButton.Visible = false;

        recovery.Dock = DockStyle.Bottom;
        recovery.Height = 46;
        recovery.Padding = new Padding(10, 7, 10, 7);
        recovery.BackColor = Background;
        recovery.Controls.Add(returnButton);
        recovery.Controls.Add(retryButton);
        recovery.Controls.Add(downloadButton);

        nativeHost.Dock = DockStyle.Fill;
        nativeHost.BackColor = PureBlack;
        nativeHost.Visible = false;
        nativeHost.OnRequestFocus = (forceActivate) =>
        {
            if (initialized && nativeController.IsAttached)
            {
                nativeController.FocusSpotify(forceActivate);
            }
        };
        nativeHost.Resize += (sender, args) =>
        {
            if (nativeController.IsAttached)
            {
                nativeController.SyncLayout(nativeHost, CurrentDpi(), force: false);
                UpdateEdgeGuards();
            }
        };

        status.Dock = DockStyle.Fill;
        status.TextAlign = ContentAlignment.MiddleCenter;
        status.ForeColor = Color.FromArgb(228, 230, 234);
        status.LinkColor = Color.FromArgb(30, 215, 96);
        status.ActiveLinkColor = Color.FromArgb(110, 240, 156);
        status.VisitedLinkColor = Color.FromArgb(30, 215, 96);
        status.LinkBehavior = LinkBehavior.HoverUnderline;
        status.LinkClicked += (sender, args) => OpenExternal(SpotifyDownloadUrl);

        Controls.Add(nativeHost);
        Controls.Add(status);
        Controls.Add(fallbackTopBar);
        Controls.Add(recovery);
        ConfigureEdgeGuards();

        follow.Interval = 50;
        follow.Tick += (sender, args) => UpdateActivation();
        dragVerifyTimer.Interval = 65;
        dragVerifyTimer.Tick += (sender, args) => OnVerifyNativeDrag();
        manualDragTimer.Interval = 8;
        manualDragTimer.Tick += (sender, args) => OnManualDragTick();
        Load += async (sender, args) =>
        {
            ShowWindow(Handle, SW_HIDE);
            FitParent();
            StartDragBridge();
            if (parent != IntPtr.Zero) follow.Start();
            await StartNativePlayer();
        };
        FormClosing += (sender, args) =>
        {
            closingHost = true;
            StopManualParentDrag(snapIfAtTop: false);
            StopDragBridge();
            follow.Stop();
            nativeController.Shutdown();
        };
        FormClosed += (sender, args) =>
        {
            closingHost = true;
            StopManualParentDrag(snapIfAtTop: false);
            StopDragBridge();
            follow.Dispose();
            dragVerifyTimer.Dispose();
            manualDragTimer.Dispose();
            tips.Dispose();
            nativeController.Dispose();
        };
    }

    private void EnsureRecoveryIconsLoaded()
    {
        if (recoveryIconsLoaded) return;
        recoveryIconsLoaded = true;
        if (topBackBtn != null) AttachYoutubeIcon(topBackBtn, 16);
        if (returnButton != null) AttachYoutubeIcon(returnButton, 20);
    }

    private void AttachYoutubeIcon(Button button, int size)
    {
        try
        {
            using (var image = Image.FromFile(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "youtube.png")))
                button.Image = new Bitmap(image, size, size);
        }
        catch { }
    }

    private Button CreateCompactBarButton(string text, Action action)
    {
        var button = new Button();
        button.Text = " " + text;
        button.AutoSize = true;
        button.FlatStyle = FlatStyle.Flat;
        button.FlatAppearance.BorderSize = 0;
        button.FlatAppearance.MouseOverBackColor = Color.FromArgb(36, 36, 42);
        button.BackColor = Color.FromArgb(20, 20, 24);
        button.ForeColor = Color.FromArgb(236, 236, 240);
        button.Font = new Font("Segoe UI", 9f, FontStyle.Regular);
        button.Padding = new Padding(8, 0, 10, 0);
        button.TextImageRelation = TextImageRelation.ImageBeforeText;
        button.Cursor = Cursors.Hand;
        button.Click += (sender, args) => action();
        return button;
    }

    private Button TextButton(string text, Action action)
    {
        var button = new Button();
        button.Text = text;
        button.AutoSize = true;
        button.FlatStyle = FlatStyle.Flat;
        button.FlatAppearance.BorderSize = 0;
        button.BackColor = Surface;
        button.ForeColor = Color.White;
        button.Padding = new Padding(8, 2, 8, 2);
        button.Cursor = Cursors.Hand;
        button.Click += (sender, args) => action();
        return button;
    }

    private uint CurrentDpi()
    {
        if (parent != IntPtr.Zero && IsWindow(parent))
        {
            var dpi = GetDpiForWindow(parent);
            if (dpi > 0) return dpi;
        }
        return lastDpi > 0 ? lastDpi : 96u;
    }

    private Rect lastBounds;
    private uint lastDpi;
    private bool lastZoomed;

    private static IntPtr MakeLParam(int x, int y)
    {
        return new IntPtr(((y & 0xFFFF) << 16) | (x & 0xFFFF));
    }

    private bool IsPointInOverlayCutout(PointStruct pt, Rect hostBounds, uint dpi)
    {
        if (!integratedOverlay || header != 0) return false;
        double scale = Math.Max(1.0, dpi / 96.0);
        int cutW = (int)Math.Ceiling(142.0 * scale);
        int cutH = (int)Math.Ceiling(64.0 * scale);
        return pt.X >= hostBounds.Right - cutW && pt.Y < hostBounds.Top + cutH;
    }

    private void ConfigureEdgeGuards()
    {
        bool overlayCaption = integratedOverlay && header == 0;
        var guards = new[] { topEdgeGuard, leftEdgeGuard, rightEdgeGuard, bottomEdgeGuard };
        foreach (var g in guards)
        {
            g.Visible = false;
            g.IsParentZoomed = () => parent != IntPtr.Zero && IsWindow(parent) && IsZoomed(parent);
            g.GetScale = () => Math.Max(1.0, CurrentDpi() / 96.0);
            g.OnStartCaptionDrag = overlayCaption ? (Action)HandleCaptionDrag : null;
            g.OnCaptionDoubleClick = overlayCaption ? (Action)HandleCaptionDoubleClick : null;
            g.OnStartParentResize = overlayCaption ? (Action<int>)HandleParentEdgeResize : null;
            g.OnClickFocusSpotify = () =>
            {
                if (initialized && nativeController.IsAttached)
                {
                    nativeController.FocusSpotify(forceActivate: true);
                }
            };
            // Parent guards to SpotifyHost (strictly above nativeHost in Z-order) so embedded
            // spotifyHwnd inside nativeHost can NEVER rise above them on click/focus.
            Controls.Add(g);
            Controls.SetChildIndex(g, 0);
        }
    }

    private bool IsAnyEdgeGuardActive()
    {
        return topEdgeGuard.IsDragArmed ||
               leftEdgeGuard.IsDragArmed ||
               rightEdgeGuard.IsDragArmed ||
               bottomEdgeGuard.IsDragArmed;
    }

    private void UpdateEdgeGuards()
    {
        if (closingHost || IsDisposed || !IsHandleCreated || !nativeHost.IsHandleCreated) return;
        if (!initialized || !nativeController.IsAttached || !nativeHost.Visible)
        {
            topEdgeGuard.Visible = false;
            leftEdgeGuard.Visible = false;
            rightEdgeGuard.Visible = false;
            bottomEdgeGuard.Visible = false;
            return;
        }

        int ox = nativeHost.Left;
        int oy = nativeHost.Top;
        int w = Math.Max(1, nativeHost.ClientSize.Width);
        int h = Math.Max(1, nativeHost.ClientSize.Height);
        double scale = Math.Max(1.0, CurrentDpi() / 96.0);

        int topPx = Math.Max(6, (int)Math.Ceiling(6.0 * scale));
        int sidePx = Math.Max(5, (int)Math.Ceiling(5.0 * scale));
        int cutW = (integratedOverlay && header == 0)
            ? Math.Min((int)Math.Ceiling(142.0 * scale), Math.Max(1, w / 3))
            : 0;
        int cutH = (integratedOverlay && header == 0)
            ? Math.Min((int)Math.Ceiling(64.0 * scale), Math.Max(1, h / 4))
            : 0;

        int topW = Math.Max(1, w - cutW);
        int leftH = Math.Max(1, h - topPx - sidePx);
        int rightTop = cutH > 0 ? cutH : topPx;
        int rightH = Math.Max(1, h - rightTop - sidePx);

        PlaceEdgeGuard(topEdgeGuard, ox, oy, topW, topPx);
        PlaceEdgeGuard(leftEdgeGuard, ox, oy + topPx, sidePx, leftH);
        PlaceEdgeGuard(rightEdgeGuard, ox + Math.Max(0, w - sidePx), oy + rightTop, sidePx, rightH);
        PlaceEdgeGuard(bottomEdgeGuard, ox, oy + Math.Max(0, h - sidePx), w, sidePx);
    }

    private static void PlaceEdgeGuard(EdgeGuardStrip guard, int x, int y, int w, int h)
    {
        if (w <= 0 || h <= 0)
        {
            guard.Visible = false;
            return;
        }
        guard.Bounds = new Rectangle(x, y, w, h);
        if (!guard.Visible) guard.Visible = true;
        if (guard.IsHandleCreated)
        {
            if (!guard.IsLayeredReady)
            {
                guard.Visible = false;
                return;
            }
            SetWindowPos(guard.Handle, IntPtr.Zero, x, y, w, h, SWP_NOACTIVATE | SWP_SHOWWINDOW);
        }
    }

    private void HandleParentEdgeResize(int wmsz)
    {
        if (closingHost || IsDisposed || !initialized) return;
        if (parent == IntPtr.Zero || !IsWindow(parent) || IsZoomed(parent)) return;
        if (!IsPrimaryMouseButtonDown()) return;

        PointStruct pt;
        if (!GetCursorPos(out pt)) return;
        if (!EnsureParentForegroundForCaptionAction(pt)) return;

        StopManualParentDrag(snapIfAtTop: false);
        focusRetryTicks = 0;
        suppressFocusUntilMs = focusClock.ElapsedMilliseconds + 600;

        nativeController.ReleaseCaptureForParentDrag(parent);
        PostMessage(parent, WM_SYSCOMMAND, new IntPtr(SC_SIZE | wmsz), MakeLParam(pt.X, pt.Y));
    }

    private bool IsCursorInsideNativeHost(out PointStruct pt, out Rect bounds)
    {
        pt = new PointStruct();
        bounds = new Rect();
        if (!nativeHost.Visible || !nativeHost.IsHandleCreated) return false;
        if (!GetCursorPos(out pt) || !GetWindowRect(nativeHost.Handle, out bounds)) return false;
        if (pt.X < bounds.Left || pt.X >= bounds.Right || pt.Y < bounds.Top || pt.Y >= bounds.Bottom)
            return false;
        if (IsPointInOverlayCutout(pt, bounds, CurrentDpi()))
            return false;
        return true;
    }

    private bool IsParentInMoveSize()
    {
        if (parent == IntPtr.Zero || !IsWindow(parent)) return false;
        uint pid;
        uint tid = GetWindowThreadProcessId(parent, out pid);
        if (tid == 0) return false;
        var gti = new GuiThreadInfo();
        gti.cbSize = Marshal.SizeOf(typeof(GuiThreadInfo));
        return GetGUIThreadInfo(tid, ref gti) && gti.hwndMoveSize != IntPtr.Zero;
    }

    private void StartDragBridge()
    {
        if (dragBridgeRunning) return;
        try
        {
            var listener = new TcpListener(IPAddress.Loopback, DragBridgePort);
            listener.Start();
            dragBridgeListener = listener;
            dragBridgeRunning = true;

            var thread = new Thread(() => RunDragBridgeLoop(listener));
            thread.IsBackground = true;
            thread.Name = "TempoDragBridge";
            thread.Start();
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("Tempo drag bridge warning: " + ex.Message);
        }
    }

    private void StopDragBridge()
    {
        dragBridgeRunning = false;
        var listener = Interlocked.Exchange(ref dragBridgeListener, null);
        if (listener != null)
        {
            try { listener.Stop(); } catch { }
        }
    }

    private void RunDragBridgeLoop(TcpListener listener)
    {
        const string okResponse =
            "HTTP/1.1 204 No Content\r\n" +
            "Access-Control-Allow-Origin: https://xpui.app.spotify.com\r\n" +
            "Access-Control-Allow-Methods: POST, OPTIONS\r\n" +
            "Access-Control-Allow-Private-Network: true\r\n" +
            "Connection: close\r\n\r\n";
        byte[] okBytes = Encoding.ASCII.GetBytes(okResponse);

        while (dragBridgeRunning)
        {
            TcpClient client = null;
            try
            {
                client = listener.AcceptTcpClient();
            }
            catch
            {
                if (!dragBridgeRunning) break;
                continue;
            }

            try
            {
                using (client)
                {
                    client.ReceiveTimeout = 400;
                    client.SendTimeout = 400;
                    var stream = client.GetStream();
                    byte[] buf = new byte[4096];
                    int totalRead = 0;
                    while (totalRead < buf.Length)
                    {
                        int n = stream.Read(buf, totalRead, buf.Length - totalRead);
                        if (n <= 0) break;
                        totalRead += n;
                        string partial = Encoding.ASCII.GetString(buf, 0, totalRead);
                        if (partial.IndexOf("\r\n\r\n", StringComparison.Ordinal) >= 0) break;
                    }
                    if (totalRead > 0)
                    {
                        string req = Encoding.ASCII.GetString(buf, 0, totalRead);
                        bool validOrigin =
                            req.IndexOf("xpui.app.spotify.com", StringComparison.OrdinalIgnoreCase) >= 0;
                        if (validOrigin)
                        {
                            if (req.StartsWith("POST /drag", StringComparison.Ordinal))
                            {
                                try
                                {
                                    if (!closingHost && !IsDisposed && IsHandleCreated)
                                        BeginInvoke(new Action(HandleCaptionDrag));
                                }
                                catch { }
                            }
                            else if (req.StartsWith("POST /dblclick", StringComparison.Ordinal))
                            {
                                try
                                {
                                    if (!closingHost && !IsDisposed && IsHandleCreated)
                                        BeginInvoke(new Action(HandleCaptionDoubleClick));
                                }
                                catch { }
                            }
                            else if (req.StartsWith("POST /update", StringComparison.Ordinal))
                            {
                                try
                                {
                                    if (!closingHost && !IsDisposed && IsHandleCreated)
                                        BeginInvoke(new Action(HandleSpotifyUpdate));
                                }
                                catch { }
                            }
                        }
                    }
                    stream.Write(okBytes, 0, okBytes.Length);
                    stream.Flush();
                }
            }
            catch { }
        }
    }

    private static bool IsPrimaryMouseButtonDown()
    {
        int vk = GetSystemMetrics(SM_SWAPBUTTON) != 0 ? VK_RBUTTON : VK_LBUTTON;
        return (GetAsyncKeyState(vk) & 0x8000) != 0;
    }

    private bool IsCursorInCaptionStrip(out PointStruct pt, double maxHeightDip)
    {
        pt = new PointStruct();
        Rect bounds;
        if (!nativeHost.Visible || !nativeHost.IsHandleCreated) return false;
        if (!GetCursorPos(out pt) || !GetWindowRect(nativeHost.Handle, out bounds)) return false;
        if (pt.X < bounds.Left || pt.X >= bounds.Right || pt.Y >= bounds.Bottom) return false;

        bool zoomed = IsZoomed(parent);
        uint dpi = CurrentDpi();
        double scale = Math.Max(1.0, dpi / 96.0);
        int topEdge = bounds.Top - (int)Math.Ceiling(12.0 * scale);
        if (pt.Y < topEdge) return false;
        if (IsPointInOverlayCutout(pt, bounds, dpi)) return false;
        int captionBarH = (int)Math.Ceiling(maxHeightDip * scale);
        return pt.Y < bounds.Top + captionBarH;
    }

    private void FlushParentMessageQueue(uint timeoutMs = 80)
    {
        if (parent == IntPtr.Zero || !IsWindow(parent)) return;
        IntPtr ignored;
        SendMessageTimeout(parent, WM_NULL, IntPtr.Zero, IntPtr.Zero, SMTO_ABORTIFHUNG, timeoutMs, out ignored);
    }

    private bool EnsureParentForegroundForCaptionAction(PointStruct pt)
    {
        if (parent == IntPtr.Zero || !IsWindow(parent)) return false;
        if (GetForegroundWindow() == parent) return true;

        IntPtr hitWnd = WindowFromPoint(pt);
        if (hitWnd == IntPtr.Zero) return false;
        IntPtr root = GetAncestor(hitWnd, GA_ROOT);
        if (root != parent && hitWnd != parent && !IsChild(parent, hitWnd)) return false;

        SetForegroundWindow(parent);
        return true;
    }

    private void RestoreMaximizedParentUnderCursor(PointStruct pt)
    {
        Rect hostRect;
        if (!GetWindowRect(nativeHost.Handle, out hostRect)) return;

        double scale = Math.Max(1.0, CurrentDpi() / 96.0);
        int hostW = Math.Max(1, hostRect.Right - hostRect.Left);
        int capH = (int)Math.Ceiling(64.0 * scale);
        double ratioX = Math.Max(0.08, Math.Min(0.92, (double)(pt.X - hostRect.Left) / hostW));
        int minOffY = (int)Math.Ceiling(14.0 * scale);
        int maxOffY = Math.Max(minOffY, capH - (int)Math.Ceiling(12.0 * scale));
        int offsetY = Math.Max(minOffY, Math.Min(maxOffY, pt.Y - hostRect.Top));

        var mi = new MonitorInfo();
        mi.cbSize = Marshal.SizeOf(typeof(MonitorInfo));
        IntPtr hMon = MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST);
        if (hMon == IntPtr.Zero) hMon = MonitorFromWindow(parent, MONITOR_DEFAULTTONEAREST);
        bool hasMonitor = hMon != IntPtr.Zero && GetMonitorInfo(hMon, ref mi);
        int workW = hasMonitor ? Math.Max(640, mi.rcWork.Right - mi.rcWork.Left) : hostW;
        int workH = hasMonitor ? Math.Max(480, mi.rcWork.Bottom - mi.rcWork.Top) : Math.Max(480, hostRect.Bottom - hostRect.Top);
        int workTop = hasMonitor ? mi.rcWork.Top : hostRect.Top;

        // Per MSDN, WINDOWPLACEMENT.rcNormalPosition is always in workspace coordinates
        // offset by the PRIMARY monitor's work-area origin.
        int primaryWorkOffX = 0;
        int primaryWorkOffY = 0;
        var primaryMi = new MonitorInfo();
        primaryMi.cbSize = Marshal.SizeOf(typeof(MonitorInfo));
        IntPtr hPrimary = MonitorFromPoint(new PointStruct { X = 0, Y = 0 }, MONITOR_DEFAULTTOPRIMARY);
        if (hPrimary != IntPtr.Zero && GetMonitorInfo(hPrimary, ref primaryMi))
        {
            primaryWorkOffX = primaryMi.rcWork.Left - primaryMi.rcMonitor.Left;
            primaryWorkOffY = primaryMi.rcWork.Top - primaryMi.rcMonitor.Top;
        }

        int targetW = Math.Max(640, (int)Math.Round(workW * 0.82));
        int targetH = Math.Max(480, (int)Math.Round(workH * 0.84));
        var wp = new WindowPlacement();
        wp.length = Marshal.SizeOf(typeof(WindowPlacement));
        if (GetWindowPlacement(parent, ref wp))
        {
            int rw = wp.rcNormalPosition.Right - wp.rcNormalPosition.Left;
            int rh = wp.rcNormalPosition.Bottom - wp.rcNormalPosition.Top;
            if (rw >= 480 && rh >= 360 && !(rw >= workW && rh >= workH))
            {
                targetW = rw;
                targetH = rh;
            }

            int targetLeft = pt.X - (int)Math.Round(targetW * ratioX);
            int targetTop = Math.Max(workTop, pt.Y - offsetY);
            wp.flags = 0;
            wp.rcNormalPosition.Left = targetLeft - primaryWorkOffX;
            wp.rcNormalPosition.Top = targetTop - primaryWorkOffY;
            wp.rcNormalPosition.Right = wp.rcNormalPosition.Left + targetW;
            wp.rcNormalPosition.Bottom = wp.rcNormalPosition.Top + targetH;
            wp.showCmd = SW_SHOWNORMAL;
            SetWindowPlacement(parent, ref wp);
        }
        else
        {
            ShowWindow(parent, SW_RESTORE);
        }

        FlushParentMessageQueue(80);
        if (IsZoomed(parent))
        {
            ShowWindow(parent, SW_RESTORE);
            FlushParentMessageQueue(80);
        }

        // Re-read current cursor so the restored window lands directly under the live pointer.
        PointStruct livePt;
        if (GetCursorPos(out livePt)) pt = livePt;

        Rect afterRect;
        if (GetWindowRect(parent, out afterRect))
        {
            int actualW = Math.Max(480, afterRect.Right - afterRect.Left);
            int actualH = Math.Max(360, afterRect.Bottom - afterRect.Top);
            int exactLeft = pt.X - (int)Math.Round(actualW * ratioX);
            int exactTop = Math.Max(workTop, pt.Y - offsetY);
            if (Math.Abs(afterRect.Left - exactLeft) > 2 || Math.Abs(afterRect.Top - exactTop) > 2)
            {
                SetWindowPos(parent, IntPtr.Zero, exactLeft, exactTop, actualW, actualH, SWP_NOZORDER | SWP_NOACTIVATE);
                FlushParentMessageQueue(40);
            }
        }

        // Immediately sync SpotifyHost & embedded Spotify to the restored size before starting drag.
        FitParent(raise: true);
    }

    private void StartManualParentDrag()
    {
        if (closingHost || IsDisposed || parent == IntPtr.Zero || !IsWindow(parent)) return;
        if (!IsPrimaryMouseButtonDown()) return;

        PointStruct pt;
        Rect winRect;
        if (!GetCursorPos(out pt) || !GetWindowRect(parent, out winRect)) return;

        int w = Math.Max(325, winRect.Right - winRect.Left);
        double scale = Math.Max(1.0, CurrentDpi() / 96.0);
        int capH = (int)Math.Ceiling(64.0 * scale);
        int marginX = Math.Min(32, w / 4);
        manualDragOffsetX = Math.Max(marginX, Math.Min(w - marginX, pt.X - winRect.Left));
        manualDragOffsetY = Math.Max(8, Math.Min(Math.Max(16, capH), pt.Y - winRect.Top));
        manualDragStartPt = pt;
        manualDragLastPt = pt;

        var mi = new MonitorInfo();
        mi.cbSize = Marshal.SizeOf(typeof(MonitorInfo));
        IntPtr hMon = MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST);
        int monTop = (hMon != IntPtr.Zero && GetMonitorInfo(hMon, ref mi)) ? mi.rcWork.Top : 0;
        manualDragLeftTopZone = pt.Y > monTop + 14;

        manualDragActive = true;
        suppressFocusUntilMs = focusClock.ElapsedMilliseconds + 600;
        manualDragTimer.Start();
    }

    private void StopManualParentDrag(bool snapIfAtTop)
    {
        dragVerifyTimer.Stop();
        manualDragTimer.Stop();
        if (!manualDragActive) return;
        manualDragActive = false;

        if (snapIfAtTop && !closingHost && !IsDisposed && parent != IntPtr.Zero && IsWindow(parent))
        {
            PointStruct pt;
            if (GetCursorPos(out pt))
            {
                var mi = new MonitorInfo();
                mi.cbSize = Marshal.SizeOf(typeof(MonitorInfo));
                IntPtr hMon = MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST);
                if (hMon != IntPtr.Zero && GetMonitorInfo(hMon, ref mi))
                {
                    bool movedEnough =
                        manualDragLeftTopZone ||
                        Math.Abs(pt.X - manualDragStartPt.X) >= 40 ||
                        Math.Abs(pt.Y - manualDragStartPt.Y) >= 24;
                    if (movedEnough && pt.Y <= mi.rcWork.Top + 3)
                    {
                        ShowWindow(parent, SW_SHOWMAXIMIZED);
                        FlushParentMessageQueue(60);
                    }
                }
            }
            FitParent(raise: true);
        }
    }

    private void OnVerifyNativeDrag()
    {
        dragVerifyTimer.Stop();
        if (closingHost || IsDisposed || manualDragActive) return;
        if (parent == IntPtr.Zero || !IsWindow(parent)) return;
        if (!IsPrimaryMouseButtonDown()) return;
        if (IsParentInMoveSize()) return;

        // Windows dropped cross-process WM_SYSCOMMAND(SC_MOVE) (common right after unmaximizing
        // a frameless Electron window). Seamlessly take over at 120Hz so dragging never stalls.
        if (IsZoomed(parent))
        {
            PointStruct pt;
            if (GetCursorPos(out pt)) RestoreMaximizedParentUnderCursor(pt);
            if (!IsPrimaryMouseButtonDown()) return;
        }
        StartManualParentDrag();
    }

    private void OnManualDragTick()
    {
        if (!manualDragActive || closingHost || IsDisposed || parent == IntPtr.Zero || !IsWindow(parent))
        {
            StopManualParentDrag(snapIfAtTop: false);
            return;
        }
        if (IsParentInMoveSize())
        {
            // Native Windows SC_MOVE modal loop entered; yield immediately so we never fight it.
            StopManualParentDrag(snapIfAtTop: false);
            return;
        }
        if (!IsPrimaryMouseButtonDown())
        {
            StopManualParentDrag(snapIfAtTop: true);
            return;
        }

        suppressFocusUntilMs = focusClock.ElapsedMilliseconds + 400;
        PointStruct pt;
        if (!GetCursorPos(out pt)) return;
        if (pt.X == manualDragLastPt.X && pt.Y == manualDragLastPt.Y) return;

        manualDragLastPt = pt;
        var mi = new MonitorInfo();
        mi.cbSize = Marshal.SizeOf(typeof(MonitorInfo));
        IntPtr hMon = MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST);
        if (hMon != IntPtr.Zero && GetMonitorInfo(hMon, ref mi))
        {
            if (pt.Y > mi.rcWork.Top + 14) manualDragLeftTopZone = true;
        }

        int newX = pt.X - manualDragOffsetX;
        int newY = pt.Y - manualDragOffsetY;
        SetWindowPos(parent, IntPtr.Zero, newX, newY, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
    }

    private void HandleCaptionDrag()
    {
        if (closingHost || IsDisposed || !initialized || updatingSpotify || !integratedOverlay || header != 0) return;
        if (parent == IntPtr.Zero || !IsWindow(parent)) return;
        if (!IsPrimaryMouseButtonDown()) return;

        // Allow generous vertical tolerance (320 dip) in case user yanked quickly downward from the 64px top bar.
        PointStruct pt;
        if (!IsCursorInCaptionStrip(out pt, 320.0)) return;
        if (!EnsureParentForegroundForCaptionAction(pt)) return;

        StopManualParentDrag(snapIfAtTop: false);
        focusRetryTicks = 0;
        suppressFocusUntilMs = focusClock.ElapsedMilliseconds + 600;

        // Release Spotify's input capture BEFORE unmaximizing so CEF doesn't fight the size transition.
        nativeController.CancelInputCapture();

        bool wasZoomed = IsZoomed(parent);
        if (wasZoomed)
        {
            RestoreMaximizedParentUnderCursor(pt);
            if (!IsPrimaryMouseButtonDown()) return;
            GetCursorPos(out pt);
        }

        nativeController.ReleaseCaptureForParentDrag(parent);
        if (wasZoomed)
        {
            FlushParentMessageQueue(40);
            if (!IsPrimaryMouseButtonDown()) return;
            GetCursorPos(out pt);
        }

        PostMessage(parent, WM_SYSCOMMAND, new IntPtr(SC_MOVE | HTCAPTION), MakeLParam(pt.X, pt.Y));
        dragVerifyTimer.Stop();
        dragVerifyTimer.Start();
    }

    private void HandleCaptionDoubleClick()
    {
        if (closingHost || IsDisposed || !initialized || updatingSpotify || !integratedOverlay || header != 0) return;
        if (parent == IntPtr.Zero || !IsWindow(parent)) return;

        PointStruct pt;
        if (!IsCursorInCaptionStrip(out pt, 72.0)) return;
        if (!EnsureParentForegroundForCaptionAction(pt)) return;

        StopManualParentDrag(snapIfAtTop: false);
        focusRetryTicks = 0;
        suppressFocusUntilMs = focusClock.ElapsedMilliseconds + 250;
        nativeController.CancelInputCapture();
        IntPtr cmd = new IntPtr(IsZoomed(parent) ? SC_RESTORE : SC_MAXIMIZE);
        PostMessage(parent, WM_SYSCOMMAND, cmd, IntPtr.Zero);
    }

    private static bool IsAnySpotifyInstallerRunning()
    {
        foreach (var proc in Process.GetProcesses())
        {
            try
            {
                var name = proc.ProcessName;
                if (name.StartsWith("spotify_installer", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(name, "SpotifySetup", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(name, "SpotifyMigrator", StringComparison.OrdinalIgnoreCase))
                {
                    if (!proc.HasExited) return true;
                }
            }
            catch { }
            finally { proc.Dispose(); }
        }
        return false;
    }

    private static void CloseStraySpotifyProcesses(int waitMs)
    {
        var sw = Stopwatch.StartNew();
        while (sw.ElapsedMilliseconds < waitMs)
        {
            var procs = Process.GetProcessesByName("Spotify");
            int count = procs.Length;
            foreach (var p in procs)
            {
                try { if (!p.HasExited) p.Kill(); }
                catch { }
                finally { p.Dispose(); }
            }
            if (count == 0) return;
            Thread.Sleep(50);
        }
    }

    private async void HandleSpotifyUpdate()
    {
        if (closingHost || IsDisposed || updatingSpotify || initializing) return;

        string pendingInstaller = NativeSpotifyPatcher.FindPendingUpdateInstaller();
        if (string.IsNullOrEmpty(pendingInstaller) || !File.Exists(pendingInstaller))
        {
            // No cached offline installer found — open official download page so the user can update safely.
            OpenExternal(SpotifyDownloadUrl);
            return;
        }

        updatingSpotify = true;
        initialized = false;
        StopManualParentDrag(snapIfAtTop: false);
        focusRetryTicks = 0;

        topEdgeGuard.Visible = false;
        leftEdgeGuard.Visible = false;
        rightEdgeGuard.Visible = false;
        bottomEdgeGuard.Visible = false;
        nativeHost.Visible = false;
        ShowWindow(Handle, SW_HIDE);
        EmitEvent("native:updating");

        string tempDir = Path.Combine(Path.GetTempPath(), "tempo-spotify-updater-" + Guid.NewGuid().ToString("N"));
        string stagedInstaller = Path.Combine(tempDir, Path.GetFileName(pendingInstaller));
        string logFile = Path.Combine(tempDir, "installer.log");
        string installedExe = NativeSpotifyController.FindSpotifyExecutable(nativeSpotifyExe);
        string installedDir = !string.IsNullOrEmpty(installedExe) ? Path.GetDirectoryName(installedExe) : null;

        try
        {
            await System.Threading.Tasks.Task.Run(() =>
            {
                Directory.CreateDirectory(tempDir);
                File.Copy(pendingInstaller, stagedInstaller, overwrite: true);

                // Cleanly close embedded Spotify and ensure zero Spotify.exe processes hold locks
                // so the official installer never hits Error 24 or "Spotify is running." prompts.
                nativeController.Shutdown();
                CloseStraySpotifyProcesses(2500);

                // Clear cached Update folders before installing so Spotify won't re-show the stale banner.
                NativeSpotifyPatcher.ClearPendingUpdateCaches();

                var psi = new ProcessStartInfo(stagedInstaller)
                {
                    Arguments = "/silent /skip-app-launch /log-file=\"" + logFile + "\"",
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    WorkingDirectory = tempDir,
                };

                using (var instProc = Process.Start(psi))
                {
                    if (instProc != null)
                    {
                        instProc.WaitForExit(120000);
                    }
                }

                // Wait for any detached child installer / Spotify_new.exe swap to settle.
                var settleSw = Stopwatch.StartNew();
                while (settleSw.ElapsedMilliseconds < 25000)
                {
                    bool childRunning = IsAnySpotifyInstallerRunning();
                    bool swapPending = !string.IsNullOrEmpty(installedDir) &&
                        File.Exists(Path.Combine(installedDir, "Spotify_new.exe"));
                    if (!childRunning && !swapPending) break;
                    Thread.Sleep(200);
                }

                // If the installer launched standalone Spotify despite /skip-app-launch, close it cleanly
                // so Tempo Desktop embeds the freshly updated runtime seamlessly.
                Thread.Sleep(450);
                CloseStraySpotifyProcesses(2000);
                NativeSpotifyPatcher.ClearPendingUpdateCaches();
            });
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("Spotify in-app update error: " + ex.Message);
        }
        finally
        {
            try
            {
                if (Directory.Exists(tempDir)) Directory.Delete(tempDir, recursive: true);
            }
            catch { }
            updatingSpotify = false;
        }

        if (closingHost || IsDisposed) return;

        // Re-sync isolated runtime from the freshly updated %APPDATA%\Spotify and re-embed cleanly.
        await StartNativePlayer();
    }

    private void UpdateActivation(bool restoreFocus = false)
    {
        if (closingHost || IsDisposed) return;
        if (!IsWindow(parent)) { Close(); return; }
        if (updatingSpotify) return;

        var visible = IsWindowVisible(parent) && !IsIconic(parent);
        var restored = visible && !wasVisible;
        var foreground = visible && GetForegroundWindow() == parent;
        var activated = foreground && (!wasForeground || restored || restoreFocus);
        var deactivated = !foreground && wasForeground;
        wasVisible = visible;
        wasForeground = foreground;

        if (!visible)
        {
            focusRetryTicks = 0;
            wasMouseDown = false;
            if (deactivated && initialized && nativeController.IsAttached)
            {
                nativeController.NotifyWindowActive(false);
            }
            long nowHiddenMs = focusClock.ElapsedMilliseconds;
            if (hiddenSinceMs < 0)
            {
                hiddenSinceMs = nowHiddenMs;
                lastHiddenTrimMs = -1;
            }
            else if (initialized && nowHiddenMs - hiddenSinceMs >= 3000)
            {
                if (lastHiddenTrimMs < 0 || nowHiddenMs - lastHiddenTrimMs >= 180000)
                {
                    lastHiddenTrimMs = nowHiddenMs;
                    QueueBackgroundMemoryTrim(includeAllSpotify: true, includeColdSpotify: true);
                }
            }
            if (follow.Interval != 250) follow.Interval = 250;
            return;
        }

        hiddenSinceMs = -1;
        lastHiddenTrimMs = -1;
        if (follow.Interval != 50) follow.Interval = 50;

        if (manualDragActive) return;

        bool parentInMoveSize = IsParentInMoveSize();

        // Keep SpotifyHost hidden behind Electron's HTML backdrop until native Spotify attaches.
        if (initialized)
        {
            FitParent(!parentInMoveSize && (restored || GetTopWindow(parent) != Handle));
        }

        if (initialized)
        {
            if (!nativeController.CheckHealth(nativeHost, CurrentDpi()))
            {
                // Spotify exited cleanly (e.g. via Tempo's in-app YouTube Music button calling LifecycleAPI.shutdown)
                // -> return immediately to YouTube Music!
                initialized = false;
                EmitEvent("return:ytm");
                Close();
                return;
            }
            nativeHost.Visible = true;

            long nowVisibleMs = focusClock.ElapsedMilliseconds;
            if (!initialSpotifyTrimDone && attachedAtMs >= 0 && nowVisibleMs - attachedAtMs >= 8500)
            {
                initialSpotifyTrimDone = true;
                lastVisibleColdTrimMs = nowVisibleMs;
                // Trim the WinForms host plus cold Spotify browser/utility startup pages while keeping
                // active renderer & GPU compositor pages hot in RAM (zero scroll page-fault stalls).
                QueueBackgroundMemoryTrim(includeAllSpotify: false, includeColdSpotify: true);
            }
            else if (initialSpotifyTrimDone && lastVisibleColdTrimMs >= 0 && nowVisibleMs - lastVisibleColdTrimMs >= 240000)
            {
                lastVisibleColdTrimMs = nowVisibleMs;
                QueueBackgroundMemoryTrim(includeAllSpotify: false, includeColdSpotify: true);
            }

            if (deactivated)
            {
                focusRetryTicks = 0;
                wasMouseDown = false;
                nativeController.NotifyWindowActive(false);
                return;
            }

            if (!foreground) return;

            PointStruct cursorPt;
            Rect hostRect;
            bool cursorInside = IsCursorInsideNativeHost(out cursorPt, out hostRect);
            double scaleNow = Math.Max(1.0, CurrentDpi() / 96.0);
            int captionBarH = (int)Math.Ceiling(64.0 * scaleNow);
            int sideGuardPx = Math.Max(6, (int)Math.Ceiling(6.0 * scaleNow));
            bool cursorInTopOrEdge =
                !cursorInside ||
                cursorPt.Y < hostRect.Top + captionBarH ||
                cursorPt.X < hostRect.Left + sideGuardPx ||
                cursorPt.X >= hostRect.Right - sideGuardPx ||
                cursorPt.Y >= hostRect.Bottom - sideGuardPx;
            bool mouseDownNow = IsPrimaryMouseButtonDown();
            bool mouseJustPressed = mouseDownNow && !wasMouseDown;
            wasMouseDown = mouseDownNow;

            // Never steal focus back to Spotify while user is dragging/resizing Tempo or holding down in top bar/edges.
            if (manualDragActive ||
                parentInMoveSize ||
                IsAnyEdgeGuardActive() ||
                focusClock.ElapsedMilliseconds < suppressFocusUntilMs ||
                (mouseDownNow && cursorInTopOrEdge))
            {
                return;
            }

            bool clickedInsideSpotify = mouseJustPressed && cursorInside;

            if (activated || clickedInsideSpotify)
            {
                focusRetryTicks = activated ? 6 : 3;
                nativeController.FocusSpotify(forceActivate: true);
                lastAutoFocusMs = focusClock.ElapsedMilliseconds;
                return;
            }

            if (focusRetryTicks > 0)
            {
                focusRetryTicks--;
                if (!nativeController.HasKeyboardFocus())
                {
                    nativeController.FocusSpotify(forceActivate: true);
                    lastAutoFocusMs = focusClock.ElapsedMilliseconds;
                }
                return;
            }

            // If Electron's backdrop window reclaimed Win32 keyboard focus while Tempo is foreground,
            // smoothly hand focus back to Spotify so typing into search/inputs always works.
            if (!nativeController.HasKeyboardFocus() && focusClock.ElapsedMilliseconds - lastAutoFocusMs >= 180)
            {
                nativeController.FocusSpotify(forceActivate: true);
                lastAutoFocusMs = focusClock.ElapsedMilliseconds;
            }
        }
    }

    private void ApplyHostCutoutRegion(int width, int height, uint dpi, bool zoomed)
    {
        if (!integratedOverlay || header != 0)
        {
            SetWindowRgn(Handle, IntPtr.Zero, true);
            return;
        }

        // Expose Electron's native titleBarOverlay (- [] X) inside Spotify's top-right 142x64
        // caption slot. EdgeGuardStrip handles top/side borders invisibly with zero black top seam.
        double scale = Math.Max(1.0, dpi / 96.0);
        int cutW = Math.Min((int)Math.Ceiling(142.0 * scale), Math.Max(1, width / 3));
        int cutH = Math.Min((int)Math.Ceiling(64.0 * scale), Math.Max(1, height / 4));

        IntPtr fullRgn = CreateRectRgn(0, 0, width, height);
        IntPtr cutRgn = CreateRectRgn(Math.Max(0, width - cutW), 0, width, cutH);
        IntPtr resultRgn = CreateRectRgn(0, 0, 0, 0);
        CombineRgn(resultRgn, fullRgn, cutRgn, RGN_DIFF);
        DeleteObject(fullRgn);
        DeleteObject(cutRgn);

        if (SetWindowRgn(Handle, resultRgn, true) == 0)
        {
            DeleteObject(resultRgn);
        }
    }

    private void FitParent(bool raise = false)
    {
        if (parent == IntPtr.Zero) return;
        Rect size;
        if (!IsWindow(parent) || !GetClientRect(parent, out size)) { Close(); return; }
        var dpi = GetDpiForWindow(parent);
        var zoomed = IsZoomed(parent);
        if (!raise && dpi == lastDpi && zoomed == lastZoomed && size.Right == lastBounds.Right && size.Bottom == lastBounds.Bottom) return;
        var inset = header * (int)dpi / 96;
        int w = Math.Max(1, size.Right);
        int h = Math.Max(1, size.Bottom - inset);
        const uint noActivate = 0x0010;
        if (SetWindowPos(Handle, IntPtr.Zero, 0, inset, w, h, noActivate))
        {
            ApplyHostCutoutRegion(w, h, dpi, zoomed);
            lastBounds = size;
            lastDpi = dpi;
            lastZoomed = zoomed;
            if (nativeController.IsAttached)
            {
                nativeController.SyncLayout(nativeHost, dpi, force: raise);
                UpdateEdgeGuards();
            }
        }
    }

    private async System.Threading.Tasks.Task StartNativePlayer()
    {
        if (initializing || closingHost) return;
        initializing = true;

        var prelaunch = initialPrelaunchTask;
        initialPrelaunchTask = null;

        PrelaunchState prelaunchState = null;
        if (prelaunch != null)
        {
            try
            {
                prelaunchState = await prelaunch;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("Native Spotify prelaunch wait warning: " + ex.Message);
            }
        }

        if (closingHost || IsDisposed)
        {
            if (prelaunchState != null && prelaunchState.PrelaunchedByUs)
            {
                nativeController.Shutdown();
            }
            return;
        }

        var exePath = prelaunchState != null && !string.IsNullOrEmpty(prelaunchState.ResolvedExePath)
            ? prelaunchState.ResolvedExePath
            : NativeSpotifyController.FindSpotifyExecutable(nativeSpotifyExe);
        if (string.IsNullOrEmpty(exePath))
        {
            initializing = false;
            ShowWindow(Handle, SW_HIDE);
            EnsureRecoveryIconsLoaded();
            downloadButton.Visible = true;
            bool hasStoreVersion = NativeSpotifyController.IsMicrosoftStoreSpotifyInstalled();
            if (hasStoreVersion)
            {
                ShowStatus(
                    "V počítači byla nalezena verze Spotify z Microsoft Storu, která v Tempu nefunguje.\n\n" +
                    "Odinstaluj prosím verzi z Microsoft Storu a nainstaluj Spotify odsud:\n" +
                    SpotifyDownloadUrl + "\n\n" +
                    "Nestahuj z Microsoft Storu — na stránce klikni na tlačítko „Stáhnout přímo ze Spotify“.\n" +
                    "Po dokončení instalace klikni dole na „Znovu zkusit“.",
                    linkUrl: SpotifyDownloadUrl);
                EmitEvent("native:store");
            }
            else
            {
                ShowStatus(
                    "Nativní aplikace Spotify nebyla v počítači nalezena.\n\n" +
                    "Pro fungování Spotify v Tempu si ji prosím nainstaluj odsud:\n" +
                    SpotifyDownloadUrl + "\n\n" +
                    "Nestahuj z Microsoft Storu — na stránce klikni na tlačítko „Stáhnout přímo ze Spotify“.\n" +
                    "Po dokončení instalace klikni dole na „Znovu zkusit“.",
                    linkUrl: SpotifyDownloadUrl);
                EmitEvent("native:missing");
            }
            return;
        }

        downloadButton.Visible = false;
        fallbackTopBar.Visible = !patchOptions.EnableEnhancements;
        if (fallbackTopBar.Visible) EnsureRecoveryIconsLoaded();
        nativeHost.Visible = false;

        try
        {
            string launchExePath = prelaunchState != null ? prelaunchState.PreparedExePath : null;
            bool alreadyPrelaunched = prelaunchState != null && prelaunchState.PrelaunchedByUs;
            if (string.IsNullOrEmpty(launchExePath))
            {
                launchExePath = exePath;
                await System.Threading.Tasks.Task.Run(() =>
                {
                    launchExePath = NativeSpotifyPatcher.PrepareIsolatedRuntime(exePath, patchOptions);
                });
                if (string.IsNullOrEmpty(launchExePath)) launchExePath = exePath;
            }

            if (closingHost || IsDisposed) return;

            var attached = await nativeController.StartAndAttachAsync(
                launchExePath,
                nativeHost,
                CurrentDpi(),
                () => closingHost || IsDisposed,
                alreadyPrelaunched: alreadyPrelaunched);

            if (closingHost || IsDisposed) return;

            if (attached)
            {
                initialized = true;
                attachedAtMs = focusClock.ElapsedMilliseconds;
                initialSpotifyTrimDone = false;
                lastVisibleColdTrimMs = -1;
                status.Visible = false;
                recovery.Visible = false;
                nativeHost.Visible = true;
                PerformLayout();
                ShowWindow(Handle, SW_SHOWNA);
                FitParent(raise: true);
                if (GetForegroundWindow() == parent)
                {
                    wasForeground = true;
                    focusRetryTicks = 6;
                    nativeController.FocusSpotify(forceActivate: true);
                }
                EmitEvent("native:ready");
                QueueBackgroundMemoryTrim(includeAllSpotify: false, includeColdSpotify: false);
                return;
            }

            ShowWindow(Handle, SW_HIDE);
            ShowStatus("Nativní aplikaci Spotify se nepodařilo připojit. Zkus to prosím znovu.");
            EmitEvent("native:error");
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("Native Spotify error: " + ex.Message);
            if (!closingHost && !IsDisposed)
            {
                ShowWindow(Handle, SW_HIDE);
                ShowStatus("Nativní aplikaci Spotify se nepodařilo spustit.");
                EmitEvent("native:error");
            }
        }
        finally
        {
            initializing = false;
        }
    }

    private void QueueBackgroundMemoryTrim(bool includeAllSpotify, bool includeColdSpotify)
    {
        if (closingHost) return;
        if (Interlocked.CompareExchange(ref trimBusy, 1, 0) != 0) return;
        IntPtr spHwnd = nativeController.WindowHandle;
        ThreadPool.QueueUserWorkItem(_ =>
        {
            try
            {
                if (closingHost) return;
                if (includeAllSpotify)
                {
                    NativeSpotifyController.TrimSpotifyProcesses();
                }
                else if (includeColdSpotify)
                {
                    NativeSpotifyController.TrimSpotifyColdProcesses(spHwnd);
                }
                NativeSpotifyController.TrimHostMemory();
            }
            catch { }
            finally
            {
                Interlocked.Exchange(ref trimBusy, 0);
            }
        });
    }

    private void ShowStatus(string text, string linkUrl = null)
    {
        EnsureRecoveryIconsLoaded();
        status.Links.Clear();
        status.Text = text;
        if (!string.IsNullOrEmpty(linkUrl))
        {
            int idx = text.IndexOf(linkUrl, StringComparison.Ordinal);
            if (idx >= 0)
            {
                status.Links.Add(idx, linkUrl.Length, linkUrl);
            }
        }
        status.BackColor = PureBlack;
        status.Visible = true;
        status.BringToFront();
        recovery.Visible = true;
    }

    private static void OpenExternal(string url)
    {
        try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
        catch (System.ComponentModel.Win32Exception ex) { Console.Error.WriteLine(ex.Message); }
    }
}
