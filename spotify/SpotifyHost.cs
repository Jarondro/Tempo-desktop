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

    private readonly IntPtr parent;
    private readonly int header;
    private readonly bool integratedOverlay;
    private readonly string nativeSpotifyExe;
    private readonly NativePatchOptions patchOptions;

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

    private readonly NativeHostPanel nativeHost = new NativeHostPanel();
    private readonly Panel fallbackTopBar = new Panel();
    private readonly LinkLabel status = new LinkLabel();
    private readonly ToolTip tips = new ToolTip();
    private readonly FlowLayoutPanel recovery = new FlowLayoutPanel();
    private readonly System.Windows.Forms.Timer follow = new System.Windows.Forms.Timer();
    private readonly NativeSpotifyController nativeController = new NativeSpotifyController();

    private Button retryButton;
    private Button downloadButton;
    private bool initialized;
    private bool initializing;
    private bool closingHost;
    private bool wasVisible;
    private bool wasForeground;
    private bool wasMouseDown;
    private TcpListener dragBridgeListener;
    private volatile bool dragBridgeRunning;
    private long suppressFocusUntilMs;
    private int focusRetryTicks;
    private long lastAutoFocusMs;
    private long attachedAtMs = -1;
    private bool initialSpotifyTrimDone;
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
    private static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
    [DllImport("user32.dll")]
    private static extern bool GetGUIThreadInfo(uint threadId, ref GuiThreadInfo info);
    [DllImport("user32.dll")]
    private static extern bool PostMessage(IntPtr window, uint msg, IntPtr wParam, IntPtr lParam);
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
    private const int SW_SHOWNA = 8;
    private const uint MONITOR_DEFAULTTONEAREST = 2;
    private const uint SWP_NOZORDER = 0x0004;
    private const uint SWP_NOACTIVATE = 0x0010;
    private const int VK_LBUTTON = 0x01;
    private const int VK_RBUTTON = 0x02;
    private const int SM_SWAPBUTTON = 23;
    private const int WM_SETFOCUS = 0x0007;
    private const int WM_MOUSEACTIVATE = 0x0021;
    private const uint WM_SYSCOMMAND = 0x0112;
    private const int SC_MOVE = 0xF010;
    private const int SC_MAXIMIZE = 0xF030;
    private const int SC_RESTORE = 0xF120;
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

        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using (var window = new SpotifyHost(new IntPtr(hwnd), header, integratedOverlay, nativeExe, patchOpts))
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
                            window.QueueBackgroundMemoryTrim(includeSpotify: true);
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

    private SpotifyHost(IntPtr parent, int header, bool integratedOverlay, string nativeExePath, NativePatchOptions options)
    {
        this.parent = parent;
        this.header = header;
        this.integratedOverlay = integratedOverlay;
        nativeSpotifyExe = NativeSpotifyController.FindSpotifyExecutable(nativeExePath);
        patchOptions = options ?? new NativePatchOptions(true, true, true, "0");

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

        var topBackBtn = CreateCompactBarButton("YouTube Music", () =>
        {
            EmitEvent("return:ytm");
            Close();
        });
        AttachYoutubeIcon(topBackBtn, 16);
        topBackBtn.Dock = DockStyle.Left;
        tips.SetToolTip(topBackBtn, "Zpět do YouTube Music");
        fallbackTopBar.Controls.Add(topBackBtn);

        // Recovery bar shown during loading or when Spotify is missing
        var returnButton = TextButton("YouTube Music", () =>
        {
            EmitEvent("return:ytm");
            Close();
        });
        tips.SetToolTip(returnButton, "Zpět do YouTube Music");
        AttachYoutubeIcon(returnButton, 20);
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

        follow.Interval = 50;
        follow.Tick += (sender, args) => UpdateActivation();
        Load += async (sender, args) =>
        {
            ShowWindow(Handle, SW_HIDE);
            FitParent();
            if (integratedOverlay && header == 0) StartDragBridge();
            if (parent != IntPtr.Zero) follow.Start();
            await StartNativePlayer();
        };
        FormClosing += (sender, args) =>
        {
            closingHost = true;
            StopDragBridge();
            follow.Stop();
            nativeController.Shutdown();
        };
        FormClosed += (sender, args) =>
        {
            closingHost = true;
            StopDragBridge();
            follow.Dispose();
            tips.Dispose();
            nativeController.Dispose();
        };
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
        int topGap = IsZoomed(parent) ? 0 : Math.Max(3, (int)Math.Ceiling(4.0 * scale));
        if (pt.Y < hostBounds.Top + topGap) return true;
        return pt.X >= hostBounds.Right - cutW && pt.Y < hostBounds.Top + cutH;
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
                    byte[] buf = new byte[1024];
                    int read = stream.Read(buf, 0, buf.Length);
                    if (read > 0)
                    {
                        string req = Encoding.ASCII.GetString(buf, 0, read);
                        bool validOrigin =
                            req.IndexOf("xpui.app.spotify.com", StringComparison.OrdinalIgnoreCase) >= 0;
                        if (validOrigin)
                        {
                            if (req.StartsWith("POST /drag ", StringComparison.Ordinal))
                            {
                                try
                                {
                                    if (!closingHost && !IsDisposed && IsHandleCreated)
                                        BeginInvoke(new Action(HandleCaptionDrag));
                                }
                                catch { }
                            }
                            else if (req.StartsWith("POST /dblclick ", StringComparison.Ordinal))
                            {
                                try
                                {
                                    if (!closingHost && !IsDisposed && IsHandleCreated)
                                        BeginInvoke(new Action(HandleCaptionDoubleClick));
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
        int topEdge = zoomed ? Math.Min(bounds.Top, bounds.Top - 8) : bounds.Top;
        if (pt.Y < topEdge) return false;
        if (!zoomed && IsPointInOverlayCutout(pt, bounds, dpi)) return false;
        if (zoomed)
        {
            int cutW = (int)Math.Ceiling(142.0 * scale);
            int cutH = (int)Math.Ceiling(64.0 * scale);
            if (pt.X >= bounds.Right - cutW && pt.Y < bounds.Top + cutH) return false;
        }
        int captionBarH = (int)Math.Ceiling(maxHeightDip * scale);
        return pt.Y < bounds.Top + captionBarH;
    }

    private void RestoreMaximizedParentUnderCursor(PointStruct pt)
    {
        Rect hostRect;
        if (!GetWindowRect(nativeHost.Handle, out hostRect)) return;

        double scale = Math.Max(1.0, CurrentDpi() / 96.0);
        int hostW = Math.Max(1, hostRect.Right - hostRect.Left);
        int capH = (int)Math.Ceiling(64.0 * scale);
        double ratioX = Math.Max(0.08, Math.Min(0.92, (double)(pt.X - hostRect.Left) / hostW));
        int minOffY = (int)Math.Ceiling(12.0 * scale);
        int maxOffY = Math.Max(minOffY, capH - (int)Math.Ceiling(10.0 * scale));
        int offsetY = Math.Max(minOffY, Math.Min(maxOffY, pt.Y - hostRect.Top));

        var mi = new MonitorInfo();
        mi.cbSize = Marshal.SizeOf(typeof(MonitorInfo));
        IntPtr hMon = MonitorFromWindow(parent, MONITOR_DEFAULTTONEAREST);
        bool hasMonitor = hMon != IntPtr.Zero && GetMonitorInfo(hMon, ref mi);
        int workW = hasMonitor ? Math.Max(640, mi.rcWork.Right - mi.rcWork.Left) : hostW;
        int workH = hasMonitor ? Math.Max(480, mi.rcWork.Bottom - mi.rcWork.Top) : Math.Max(480, hostRect.Bottom - hostRect.Top);
        int workTop = hasMonitor ? mi.rcWork.Top : hostRect.Top;
        int workOffX = hasMonitor ? (mi.rcWork.Left - mi.rcMonitor.Left) : 0;
        int workOffY = hasMonitor ? (mi.rcWork.Top - mi.rcMonitor.Top) : 0;

        var wp = new WindowPlacement();
        wp.length = Marshal.SizeOf(typeof(WindowPlacement));
        if (GetWindowPlacement(parent, ref wp))
        {
            int rw = wp.rcNormalPosition.Right - wp.rcNormalPosition.Left;
            int rh = wp.rcNormalPosition.Bottom - wp.rcNormalPosition.Top;
            if (rw < 480 || rh < 360 || (rw >= workW && rh >= workH))
            {
                rw = Math.Max(640, (int)Math.Round(workW * 0.82));
                rh = Math.Max(480, (int)Math.Round(workH * 0.84));
            }

            int targetLeft = pt.X - (int)Math.Round(rw * ratioX);
            int targetTop = Math.Max(workTop, pt.Y - offsetY);
            wp.flags = 0;
            wp.rcNormalPosition.Left = targetLeft - workOffX;
            wp.rcNormalPosition.Top = targetTop - workOffY;
            wp.rcNormalPosition.Right = wp.rcNormalPosition.Left + rw;
            wp.rcNormalPosition.Bottom = wp.rcNormalPosition.Top + rh;
            wp.showCmd = SW_SHOWNORMAL;
            SetWindowPlacement(parent, ref wp);
        }
        else
        {
            ShowWindow(parent, SW_SHOWNORMAL);
        }

        // Fine-tune exact screen coordinates in case DWM frame/mixed-DPI adjusted the restored rect.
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
            }
        }

        // Immediately sync SpotifyHost & embedded Spotify to the restored size before starting drag.
        FitParent(raise: true);
    }

    private void HandleCaptionDrag()
    {
        if (closingHost || IsDisposed || !initialized || !integratedOverlay || header != 0) return;
        if (parent == IntPtr.Zero || !IsWindow(parent) || GetForegroundWindow() != parent) return;
        if (!IsPrimaryMouseButtonDown()) return;

        // Allow generous vertical tolerance (180 dip) in case user yanked quickly downward from the 64px top bar.
        PointStruct pt;
        if (!IsCursorInCaptionStrip(out pt, 180.0)) return;

        focusRetryTicks = 0;
        suppressFocusUntilMs = focusClock.ElapsedMilliseconds + 500;

        if (IsZoomed(parent))
        {
            RestoreMaximizedParentUnderCursor(pt);
            if (!IsPrimaryMouseButtonDown()) return;
            GetCursorPos(out pt);
        }

        nativeController.ReleaseCaptureForParentDrag(parent);
        PostMessage(parent, WM_SYSCOMMAND, new IntPtr(SC_MOVE | HTCAPTION), MakeLParam(pt.X, pt.Y));
    }

    private void HandleCaptionDoubleClick()
    {
        if (closingHost || IsDisposed || !initialized || !integratedOverlay || header != 0) return;
        if (parent == IntPtr.Zero || !IsWindow(parent) || GetForegroundWindow() != parent) return;

        PointStruct pt;
        if (!IsCursorInCaptionStrip(out pt, 72.0)) return;

        focusRetryTicks = 0;
        suppressFocusUntilMs = focusClock.ElapsedMilliseconds + 250;
        nativeController.CancelInputCapture();
        IntPtr cmd = new IntPtr(IsZoomed(parent) ? SC_RESTORE : SC_MAXIMIZE);
        PostMessage(parent, WM_SYSCOMMAND, cmd, IntPtr.Zero);
    }

    private void UpdateActivation(bool restoreFocus = false)
    {
        if (closingHost || IsDisposed) return;
        if (!IsWindow(parent)) { Close(); return; }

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
                    QueueBackgroundMemoryTrim(includeSpotify: true);
                }
            }
            if (follow.Interval != 250) follow.Interval = 250;
            return;
        }

        hiddenSinceMs = -1;
        lastHiddenTrimMs = -1;
        if (follow.Interval != 50) follow.Interval = 50;

        // Keep SpotifyHost hidden behind Electron's HTML backdrop until native Spotify attaches.
        if (initialized)
        {
            FitParent(restored || GetTopWindow(parent) != Handle);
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

            if (!initialSpotifyTrimDone && attachedAtMs >= 0 && focusClock.ElapsedMilliseconds - attachedAtMs >= 8500)
            {
                initialSpotifyTrimDone = true;
                QueueBackgroundMemoryTrim(includeSpotify: true);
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
            bool cursorInTopOrEdge = !cursorInside || cursorPt.Y < hostRect.Top + captionBarH;
            bool mouseDownNow = IsPrimaryMouseButtonDown();
            bool mouseJustPressed = mouseDownNow && !wasMouseDown;
            wasMouseDown = mouseDownNow;

            // Never steal focus back to Spotify while user is dragging/resizing Tempo or holding down in top bar/cutout.
            if (IsParentInMoveSize() ||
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
        // caption slot, plus a thin 4px top resize edge when unmaximized.
        double scale = Math.Max(1.0, dpi / 96.0);
        int topGap = zoomed ? 0 : Math.Max(3, (int)Math.Ceiling(4.0 * scale));
        int cutW = Math.Min((int)Math.Ceiling(142.0 * scale), Math.Max(1, width / 3));
        int cutH = Math.Min((int)Math.Ceiling(64.0 * scale), Math.Max(1, height / 4));

        IntPtr fullRgn = CreateRectRgn(0, topGap, width, height);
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
            }
        }
    }

    private async System.Threading.Tasks.Task StartNativePlayer()
    {
        if (initializing || closingHost) return;
        initializing = true;

        var exePath = NativeSpotifyController.FindSpotifyExecutable(nativeSpotifyExe);
        if (string.IsNullOrEmpty(exePath))
        {
            initializing = false;
            ShowWindow(Handle, SW_HIDE);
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
        nativeHost.Visible = false;
        ShowStatus("Spouštím nativní aplikaci Spotify…");

        try
        {
            string launchExePath = exePath;
            await System.Threading.Tasks.Task.Run(() =>
            {
                launchExePath = NativeSpotifyPatcher.PrepareIsolatedRuntime(exePath, patchOptions);
            });
            if (string.IsNullOrEmpty(launchExePath)) launchExePath = exePath;

            if (closingHost || IsDisposed) return;

            var attached = await nativeController.StartAndAttachAsync(
                launchExePath,
                nativeHost,
                CurrentDpi(),
                () => closingHost || IsDisposed);

            if (closingHost || IsDisposed) return;

            if (attached)
            {
                initialized = true;
                attachedAtMs = focusClock.ElapsedMilliseconds;
                initialSpotifyTrimDone = false;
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
                QueueBackgroundMemoryTrim(includeSpotify: false);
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

    private void QueueBackgroundMemoryTrim(bool includeSpotify)
    {
        if (closingHost) return;
        if (Interlocked.CompareExchange(ref trimBusy, 1, 0) != 0) return;
        ThreadPool.QueueUserWorkItem(_ =>
        {
            try
            {
                if (closingHost) return;
                if (includeSpotify)
                {
                    NativeSpotifyController.TrimSpotifyProcesses();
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
