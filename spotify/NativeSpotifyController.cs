using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

internal sealed class NativeSpotifyController : IDisposable
{
    [StructLayout(LayoutKind.Sequential)]
    private struct RECT { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    private struct GUITHREADINFO
    {
        public int cbSize;
        public uint flags;
        public IntPtr hwndActive;
        public IntPtr hwndFocus;
        public IntPtr hwndCapture;
        public IntPtr hwndMenuOwner;
        public IntPtr hwndMoveSize;
        public IntPtr hwndCaret;
        public RECT rcCaret;
    }

    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")]
    private static extern bool EnumChildWindows(IntPtr hWndParent, EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")]
    private static extern bool IsWindow(IntPtr hWnd);
    [DllImport("user32.dll")]
    private static extern bool IsChild(IntPtr hWndParent, IntPtr hWnd);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SetParent(IntPtr hWndChild, IntPtr hWndNewParent);
    [DllImport("user32.dll")]
    private static extern IntPtr GetParent(IntPtr hWnd);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SetFocus(IntPtr hWnd);
    [DllImport("user32.dll")]
    private static extern bool GetGUIThreadInfo(uint idThread, ref GUITHREADINFO lpgui);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")]
    private static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")]
    private static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr dwNewLong);
    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
    [DllImport("user32.dll")]
    private static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")]
    private static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam, uint fuFlags, uint uTimeout, out IntPtr lpdwResult);
    [DllImport("user32.dll")]
    private static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("user32.dll")]
    private static extern bool ReleaseCapture();
    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")]
    private static extern int SetWindowRgn(IntPtr hWnd, IntPtr hRgn, bool bRedraw);
    [DllImport("gdi32.dll")]
    private static extern IntPtr CreateRectRgn(int nLeftRect, int nTopRect, int nRightRect, int nBottomRect);
    [DllImport("gdi32.dll")]
    private static extern int CombineRgn(IntPtr hrgnDest, IntPtr hrgnSrc1, IntPtr hrgnSrc2, int fnCombineMode);
    [DllImport("gdi32.dll")]
    private static extern bool DeleteObject(IntPtr hObject);
    [StructLayout(LayoutKind.Sequential)]
    private struct UNICODE_STRING
    {
        public ushort Length;
        public ushort MaximumLength;
        public IntPtr Buffer;
    }

    [DllImport("psapi.dll", SetLastError = true)]
    private static extern bool EmptyWorkingSet(IntPtr hProcess);
    [DllImport("ntdll.dll")]
    private static extern int NtQueryInformationProcess(
        IntPtr processHandle,
        int processInformationClass,
        IntPtr processInformation,
        int processInformationLength,
        out int returnLength);

    // Balanced Chromium/CEF performance & memory flags for Spotify Desktop (libcef.dll).
    // IMPORTANT: Never pass --disable-features here because Spotify.exe internally passes
    // its own --disable-features=...,BackForwardCache,...,KillOnInvalidNavigationHeaders,...
    // and overriding --disable-features on the CLI re-enables KillOnInvalidNavigationHeaders,
    // which blocks https://xpui.app.spotify.com/index.html from loading.
    private const string SpotifyMemoryArgs =
        "--disable-webgl --disable-webgl2 " +
        "--enable-smooth-scrolling " +
        "--disk-cache-size=83886080 --media-cache-size=25165824 " +
        "--no-pings " +
        "--js-flags=\"--max-old-space-size=256 --expose-gc --memory-saver-mode\"";

    private const int GWL_STYLE = -16;
    private const int GWL_EXSTYLE = -20;
    private const long WS_CHILD = 0x40000000L;
    private const long WS_POPUP = 0x80000000L;
    private const long WS_CAPTION = 0x00C00000L;
    private const long WS_THICKFRAME = 0x00040000L;
    private const long WS_MINIMIZEBOX = 0x00020000L;
    private const long WS_MAXIMIZEBOX = 0x00010000L;
    private const long WS_SYSMENU = 0x00080000L;
    private const long WS_BORDER = 0x00800000L;
    private const long WS_DLGFRAME = 0x00400000L;
    private const long WS_CLIPCHILDREN = 0x02000000L;
    private const long WS_CLIPSIBLINGS = 0x04000000L;
    private const long WS_TABSTOP = 0x00010000L;
    private const long StripStyleMask =
        WS_POPUP | WS_CAPTION | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_SYSMENU | WS_BORDER | WS_DLGFRAME;

    private const long WS_EX_APPWINDOW = 0x00040000L;
    private const long WS_EX_WINDOWEDGE = 0x00000100L;
    private const long WS_EX_CLIENTEDGE = 0x00000200L;
    private const long WS_EX_CONTROLPARENT = 0x00010000L;
    private const long StripExStyleMask = WS_EX_APPWINDOW | WS_EX_WINDOWEDGE | WS_EX_CLIENTEDGE;

    private const uint SWP_NOZORDER = 0x0004;
    private const uint SWP_NOACTIVATE = 0x0010;
    private const uint SWP_FRAMECHANGED = 0x0020;
    private const uint SWP_SHOWWINDOW = 0x0040;
    private const int SW_RESTORE = 9;
    private const uint WM_ACTIVATE = 0x0006;
    private const uint WM_SETFOCUS = 0x0007;
    private const uint WM_CLOSE = 0x0010;
    private const uint WM_ACTIVATEAPP = 0x001C;
    private const uint WM_CANCELMODE = 0x001F;
    private const uint WM_NCHITTEST = 0x0084;
    private const uint WM_NCACTIVATE = 0x0086;
    private const uint SMTO_ABORTIFHUNG = 0x0002;
    private const int WA_INACTIVE = 0;
    private const int WA_ACTIVE = 1;
    private const int RGN_DIFF = 4;

    private IntPtr spotifyHwnd = IntPtr.Zero;
    private IntPtr hostHandle = IntPtr.Zero;
    private int lastWidth;
    private int lastHeight;
    private uint lastDpi;
    private int shutdownDone;
    private bool startedByUs;
    private bool lastNotifiedActive;

    public bool IsAttached
    {
        get { return spotifyHwnd != IntPtr.Zero && IsWindow(spotifyHwnd); }
    }

    public IntPtr WindowHandle
    {
        get { return spotifyHwnd; }
    }

    public static string FindSpotifyExecutable(string preferredPath)
    {
        if (!string.IsNullOrWhiteSpace(preferredPath) && File.Exists(preferredPath))
            return preferredPath;

        var candidates = new[]
        {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Spotify", "Spotify.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Spotify", "Spotify.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Spotify", "Spotify.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Spotify", "Spotify.exe"),
        };

        foreach (var path in candidates)
        {
            if (!string.IsNullOrEmpty(path) && File.Exists(path))
                return path;
        }
        return null;
    }

    public static bool IsMicrosoftStoreSpotifyInstalled()
    {
        try
        {
            var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (string.IsNullOrEmpty(localAppData)) return false;

            var aliasPath = Path.Combine(localAppData, "Microsoft", "WindowsApps", "Spotify.exe");
            if (File.Exists(aliasPath)) return true;

            var packagesDir = Path.Combine(localAppData, "Packages");
            if (Directory.Exists(packagesDir))
            {
                var matches = Directory.GetDirectories(packagesDir, "SpotifyAB.SpotifyMusic_*");
                if (matches != null && matches.Length > 0) return true;
            }
        }
        catch { }
        return false;
    }

    private static IntPtr FindMainSpotifyWindow(bool requireVisible)
    {
        var pids = new HashSet<uint>();
        foreach (var proc in Process.GetProcessesByName("Spotify"))
        {
            try { pids.Add((uint)proc.Id); }
            catch { }
            finally { proc.Dispose(); }
        }
        if (pids.Count == 0) return IntPtr.Zero;

        IntPtr found = IntPtr.Zero;
        EnumWindows((hWnd, lParam) =>
        {
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            if (!pids.Contains(pid)) return true;
            if (requireVisible && !IsWindowVisible(hWnd)) return true;

            var cls = new StringBuilder(64);
            GetClassName(hWnd, cls, cls.Capacity);
            var className = cls.ToString();
            if (className != "Chrome_WidgetWin_1" && className != "Chrome_WidgetWin_0") return true;

            RECT rect;
            if (!GetWindowRect(hWnd, out rect)) return true;
            int w = rect.Right - rect.Left;
            int h = rect.Bottom - rect.Top;

            if (!requireVisible)
            {
                var title = new StringBuilder(128);
                GetWindowText(hWnd, title, title.Capacity);
                if (title.Length == 0) return true;
            }
            if (w < 300 || h < 200) return true;

            found = hWnd;
            return false;
        }, IntPtr.Zero);

        return found;
    }

    private static void StopConflictingSpotifyInstances(string desiredExecutablePath)
    {
        if (string.IsNullOrEmpty(desiredExecutablePath)) return;
        string fullDesired;
        try { fullDesired = Path.GetFullPath(desiredExecutablePath); }
        catch { fullDesired = desiredExecutablePath; }

        bool hasDifferentInstance = false;
        foreach (var proc in Process.GetProcessesByName("Spotify"))
        {
            try
            {
                if (!proc.HasExited)
                {
                    var mod = proc.MainModule;
                    if (mod != null && !string.Equals(mod.FileName, fullDesired, StringComparison.OrdinalIgnoreCase))
                    {
                        hasDifferentInstance = true;
                    }
                }
            }
            catch { }
            finally { proc.Dispose(); }
        }

        if (!hasDifferentInstance) return;

        IntPtr existingHwnd = FindMainSpotifyWindow(requireVisible: false);
        if (existingHwnd != IntPtr.Zero && IsWindow(existingHwnd))
        {
            try { PostMessage(existingHwnd, WM_CLOSE, IntPtr.Zero, IntPtr.Zero); }
            catch { }
        }

        var sw = Stopwatch.StartNew();
        while (sw.ElapsedMilliseconds < 700)
        {
            var procs = Process.GetProcessesByName("Spotify");
            int count = procs.Length;
            foreach (var p in procs) p.Dispose();
            if (count == 0) return;
            Thread.Sleep(35);
        }

        foreach (var proc in Process.GetProcessesByName("Spotify"))
        {
            try { if (!proc.HasExited) proc.Kill(); }
            catch { }
            finally { proc.Dispose(); }
        }

        var waitSw = Stopwatch.StartNew();
        while (waitSw.ElapsedMilliseconds < 400)
        {
            var procs = Process.GetProcessesByName("Spotify");
            int count = procs.Length;
            foreach (var p in procs) p.Dispose();
            if (count == 0) break;
            Thread.Sleep(35);
        }
    }

    /// <summary>
    /// Pre-launches the prepared isolated Spotify.exe right at SpotifyHost startup
    /// in parallel with WinForms initialization and window attachment.
    /// Returns true if this call spawned a new Spotify process.
    /// </summary>
    public static bool PrelaunchSpotifyIfNeeded(string executablePath)
    {
        if (string.IsNullOrEmpty(executablePath) || !File.Exists(executablePath))
            return false;

        StopConflictingSpotifyInstances(executablePath);

        var existing = Process.GetProcessesByName("Spotify");
        int count = existing.Length;
        foreach (var p in existing) p.Dispose();
        if (count > 0) return false;

        try
        {
            string cacheDir = NativeSpotifyPatcher.GetIsolatedCacheDirectory();
            string launchArgs = "--cache-path=\"" + cacheDir + "\" " + SpotifyMemoryArgs;
            Process.Start(new ProcessStartInfo(executablePath)
            {
                Arguments = launchArgs,
                UseShellExecute = false,
                WorkingDirectory = Path.GetDirectoryName(executablePath) ?? string.Empty,
            });
            return true;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("Native Spotify prelaunch failed: " + ex.Message);
            return false;
        }
    }

    public async Task<bool> StartAndAttachAsync(
        string executablePath,
        Control hostControl,
        uint initialDpi,
        Func<bool> isCancelled,
        bool alreadyPrelaunched = false)
    {
        if (string.IsNullOrEmpty(executablePath) || !File.Exists(executablePath))
            return false;

        Interlocked.Exchange(ref shutdownDone, 0);
        hostHandle = hostControl.Handle;

        if (!alreadyPrelaunched)
        {
            StopConflictingSpotifyInstances(executablePath);
        }

        IntPtr hwnd = FindMainSpotifyWindow(requireVisible: true);
        if (hwnd == IntPtr.Zero)
        {
            if (alreadyPrelaunched)
            {
                startedByUs = true;
            }
            else
            {
                try
                {
                    string cacheDir = NativeSpotifyPatcher.GetIsolatedCacheDirectory();
                    string launchArgs = "--cache-path=\"" + cacheDir + "\" " + SpotifyMemoryArgs;
                    Process.Start(new ProcessStartInfo(executablePath)
                    {
                        Arguments = launchArgs,
                        UseShellExecute = false,
                        WorkingDirectory = Path.GetDirectoryName(executablePath) ?? string.Empty,
                    });
                    startedByUs = true;
                }
                catch (Exception ex)
                {
                    Console.Error.WriteLine("Native Spotify launch failed: " + ex.Message);
                    return false;
                }
            }

            var sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < 18000)
            {
                if (isCancelled()) return false;
                hwnd = FindMainSpotifyWindow(requireVisible: true);
                if (hwnd != IntPtr.Zero) break;
                await Task.Delay(5);
            }

            if (hwnd == IntPtr.Zero && !isCancelled())
            {
                hwnd = FindMainSpotifyWindow(requireVisible: false);
            }
        }

        if (hwnd == IntPtr.Zero || isCancelled() || !IsWindow(hwnd))
            return false;

        if (!AttachWindow(hwnd, hostControl, initialDpi))
            return false;

        spotifyHwnd = hwnd;
        return true;
    }

    private bool AttachWindow(IntPtr hwnd, Control hostControl, uint dpi)
    {
        long origStyle = GetWindowLongPtr(hwnd, GWL_STYLE).ToInt64();
        long origExStyle = GetWindowLongPtr(hwnd, GWL_EXSTYLE).ToInt64();

        ShowWindow(hwnd, SW_RESTORE);

        long childStyle = (origStyle & ~StripStyleMask) | WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS | WS_TABSTOP;
        long childExStyle = (origExStyle & ~StripExStyleMask) | WS_EX_CONTROLPARENT;

        SetWindowLongPtr(hwnd, GWL_STYLE, new IntPtr(childStyle));
        SetWindowLongPtr(hwnd, GWL_EXSTYLE, new IntPtr(childExStyle));

        SetParent(hwnd, hostControl.Handle);
        if (GetParent(hwnd) != hostControl.Handle)
        {
            Console.Error.WriteLine("SetParent failed for native Spotify: " + Marshal.GetLastWin32Error());
            SetWindowLongPtr(hwnd, GWL_STYLE, new IntPtr(origStyle));
            SetWindowLongPtr(hwnd, GWL_EXSTYLE, new IntPtr(origExStyle));
            return false;
        }

        spotifyHwnd = hwnd;
        lastNotifiedActive = false;
        lastWidth = 0;
        lastHeight = 0;
        lastDpi = 0;
        SyncLayout(hostControl, dpi, force: true);
        return true;
    }

    private IntPtr ResolveFocusTarget()
    {
        if (spotifyHwnd == IntPtr.Zero || !IsWindow(spotifyHwnd)) return IntPtr.Zero;

        IntPtr widget0 = IntPtr.Zero;
        IntPtr cefBrowser = IntPtr.Zero;
        EnumChildWindows(spotifyHwnd, (h, l) =>
        {
            if (!IsWindowVisible(h)) return true;
            var cls = new StringBuilder(64);
            GetClassName(h, cls, cls.Capacity);
            var name = cls.ToString();
            if (name == "Chrome_WidgetWin_0")
            {
                widget0 = h;
                return false;
            }
            if (cefBrowser == IntPtr.Zero && name == "CefBrowserWindow")
            {
                cefBrowser = h;
            }
            return true;
        }, IntPtr.Zero);

        if (widget0 != IntPtr.Zero) return widget0;
        if (cefBrowser != IntPtr.Zero) return cefBrowser;
        return spotifyHwnd;
    }

    public bool HasKeyboardFocus()
    {
        if (spotifyHwnd == IntPtr.Zero || !IsWindow(spotifyHwnd)) return false;
        uint pid;
        uint tid = GetWindowThreadProcessId(spotifyHwnd, out pid);
        if (tid == 0) return false;

        var gti = new GUITHREADINFO();
        gti.cbSize = Marshal.SizeOf(typeof(GUITHREADINFO));
        if (!GetGUIThreadInfo(tid, ref gti) || gti.hwndFocus == IntPtr.Zero)
            return false;

        return gti.hwndFocus == spotifyHwnd || IsChild(spotifyHwnd, gti.hwndFocus);
    }

    public void NotifyWindowActive(bool active)
    {
        if (spotifyHwnd == IntPtr.Zero || !IsWindow(spotifyHwnd)) return;
        lastNotifiedActive = active;

        IntPtr target = ResolveFocusTarget();
        IntPtr wParamBool = active ? new IntPtr(1) : IntPtr.Zero;
        IntPtr wParamAct = active ? new IntPtr(WA_ACTIVE) : new IntPtr(WA_INACTIVE);

        if (active)
        {
            PostMessage(spotifyHwnd, WM_ACTIVATEAPP, wParamBool, IntPtr.Zero);
            PostMessage(spotifyHwnd, WM_NCACTIVATE, wParamBool, IntPtr.Zero);
            PostMessage(spotifyHwnd, WM_ACTIVATE, wParamAct, IntPtr.Zero);
            if (target != IntPtr.Zero && target != spotifyHwnd)
            {
                PostMessage(target, WM_NCACTIVATE, wParamBool, IntPtr.Zero);
                PostMessage(target, WM_ACTIVATE, wParamAct, IntPtr.Zero);
            }
        }
        else
        {
            if (target != IntPtr.Zero && target != spotifyHwnd)
            {
                PostMessage(target, WM_ACTIVATE, wParamAct, IntPtr.Zero);
                PostMessage(target, WM_NCACTIVATE, wParamBool, IntPtr.Zero);
            }
            PostMessage(spotifyHwnd, WM_ACTIVATE, wParamAct, IntPtr.Zero);
            PostMessage(spotifyHwnd, WM_NCACTIVATE, wParamBool, IntPtr.Zero);
            PostMessage(spotifyHwnd, WM_ACTIVATEAPP, wParamBool, IntPtr.Zero);
        }
    }

    public void FocusSpotify(bool forceActivate)
    {
        if (spotifyHwnd == IntPtr.Zero || !IsWindow(spotifyHwnd)) return;

        bool alreadyFocused = HasKeyboardFocus();
        if (alreadyFocused && lastNotifiedActive)
        {
            // Spotify already owns both active state and keyboard focus; do not disrupt typing or popups.
            return;
        }

        if (forceActivate || !lastNotifiedActive || !alreadyFocused)
        {
            NotifyWindowActive(true);
        }

        if (!alreadyFocused)
        {
            IntPtr target = ResolveFocusTarget();
            if (target == IntPtr.Zero) target = spotifyHwnd;

            IntPtr prev = SetFocus(target);
            if (prev == IntPtr.Zero && target != spotifyHwnd)
            {
                SetFocus(spotifyHwnd);
            }
            if (!HasKeyboardFocus())
            {
                PostMessage(target, WM_SETFOCUS, IntPtr.Zero, IntPtr.Zero);
            }
        }
    }

    public bool IsSpotifyInMoveSize()
    {
        if (spotifyHwnd == IntPtr.Zero || !IsWindow(spotifyHwnd)) return false;
        uint pid;
        uint tid = GetWindowThreadProcessId(spotifyHwnd, out pid);
        if (tid == 0) return false;
        var gti = new GUITHREADINFO();
        gti.cbSize = Marshal.SizeOf(typeof(GUITHREADINFO));
        return GetGUIThreadInfo(tid, ref gti) && gti.hwndMoveSize != IntPtr.Zero;
    }

    public bool CheckHealth(Control hostControl, uint dpi)
    {
        if (spotifyHwnd == IntPtr.Zero) return false;
        if (!IsWindow(spotifyHwnd))
        {
            spotifyHwnd = IntPtr.Zero;
            return false;
        }

        // Never allow embedded Spotify's child HWND to remain in its own modal SC_MOVE / SC_SIZE loop.
        if (IsSpotifyInMoveSize())
        {
            CancelInputCapture();
            SyncLayout(hostControl, dpi, force: true);
            return true;
        }

        // Guard against Spotify re-applying top-level chrome styles after internal updates.
        long currentStyle = GetWindowLongPtr(spotifyHwnd, GWL_STYLE).ToInt64();
        if ((currentStyle & WS_CHILD) == 0 || (currentStyle & (WS_CAPTION | WS_POPUP | WS_THICKFRAME)) != 0)
        {
            long fixedStyle = (currentStyle & ~StripStyleMask) | WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS | WS_TABSTOP;
            SetWindowLongPtr(spotifyHwnd, GWL_STYLE, new IntPtr(fixedStyle));
            if (GetParent(spotifyHwnd) != hostControl.Handle)
            {
                SetParent(spotifyHwnd, hostControl.Handle);
            }
            SyncLayout(hostControl, dpi, force: true);
            if (lastNotifiedActive)
            {
                FocusSpotify(forceActivate: true);
            }
        }
        else
        {
            SyncLayout(hostControl, dpi, force: false);
        }

        return true;
    }

    public void SyncLayout(Control hostControl, uint dpi, bool force)
    {
        if (spotifyHwnd == IntPtr.Zero || !IsWindow(spotifyHwnd)) return;
        int w = Math.Max(1, hostControl.ClientSize.Width);
        int h = Math.Max(1, hostControl.ClientSize.Height);
        if (dpi == 0) dpi = 96;

        // Always verify embedded Spotify stays welded flush at (0, 0, w, h) inside hostControl.
        bool drifted = false;
        RECT spRect;
        RECT hostRect;
        if (GetWindowRect(spotifyHwnd, out spRect) && GetWindowRect(hostControl.Handle, out hostRect))
        {
            drifted =
                spRect.Left != hostRect.Left ||
                spRect.Top != hostRect.Top ||
                (spRect.Right - spRect.Left) != w ||
                (spRect.Bottom - spRect.Top) != h;
        }

        if (!force && !drifted && w == lastWidth && h == lastHeight && dpi == lastDpi)
            return;

        uint flags = SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW | ((force || drifted) ? SWP_FRAMECHANGED : 0u);
        SetWindowPos(spotifyHwnd, IntPtr.Zero, 0, 0, w, h, flags);
        ApplyCaptionCutoutRegion(spotifyHwnd, w, h, dpi, redraw: force || drifted);

        lastWidth = w;
        lastHeight = h;
        lastDpi = dpi;
    }

    public int HitTestScreenPoint(int screenX, int screenY)
    {
        if (spotifyHwnd == IntPtr.Zero || !IsWindow(spotifyHwnd)) return 0;
        IntPtr lParam = new IntPtr(((screenY & 0xFFFF) << 16) | (screenX & 0xFFFF));
        IntPtr result;
        if (SendMessageTimeout(spotifyHwnd, WM_NCHITTEST, IntPtr.Zero, lParam, SMTO_ABORTIFHUNG, 60, out result) == IntPtr.Zero)
            return 0;
        return unchecked((int)result.ToInt64());
    }

    public void CancelInputCapture()
    {
        uint ourTid = GetCurrentThreadId();
        if (spotifyHwnd != IntPtr.Zero && IsWindow(spotifyHwnd))
        {
            uint spPid;
            uint spTid = GetWindowThreadProcessId(spotifyHwnd, out spPid);
            if (spTid != 0 && spTid != ourTid)
            {
                if (AttachThreadInput(ourTid, spTid, true))
                {
                    try { ReleaseCapture(); }
                    finally { AttachThreadInput(ourTid, spTid, false); }
                }
            }
            IntPtr ignored;
            SendMessageTimeout(spotifyHwnd, WM_CANCELMODE, IntPtr.Zero, IntPtr.Zero, SMTO_ABORTIFHUNG, 40, out ignored);
            IntPtr target = ResolveFocusTarget();
            if (target != IntPtr.Zero && target != spotifyHwnd)
            {
                uint targetPid;
                uint targetTid = GetWindowThreadProcessId(target, out targetPid);
                if (targetTid != 0 && targetTid != ourTid && targetTid != spTid)
                {
                    if (AttachThreadInput(ourTid, targetTid, true))
                    {
                        try { ReleaseCapture(); }
                        finally { AttachThreadInput(ourTid, targetTid, false); }
                    }
                }
                SendMessageTimeout(target, WM_CANCELMODE, IntPtr.Zero, IntPtr.Zero, SMTO_ABORTIFHUNG, 40, out ignored);
            }
        }
        ReleaseCapture();
    }

    public void ReleaseCaptureForParentDrag(IntPtr parentHwnd)
    {
        CancelInputCapture();
        if (parentHwnd == IntPtr.Zero || !IsWindow(parentHwnd)) return;

        uint ourTid = GetCurrentThreadId();
        uint parentPid;
        uint parentTid = GetWindowThreadProcessId(parentHwnd, out parentPid);
        if (parentTid != 0 && parentTid != ourTid)
        {
            if (AttachThreadInput(ourTid, parentTid, true))
            {
                try
                {
                    ReleaseCapture();
                    SetFocus(parentHwnd);
                }
                finally { AttachThreadInput(ourTid, parentTid, false); }
            }
        }
    }

    private static void ApplyCaptionCutoutRegion(IntPtr hwnd, int width, int height, uint dpi, bool redraw = false)
    {
        // Mask Spotify Desktop's own duplicate top-right window controls (- [] X)
        // so only Tempo Desktop's single native window frame controls remain active.
        double scale = Math.Max(1.0, dpi / 96.0);
        int maskW = Math.Min((int)Math.Ceiling(142.0 * scale), Math.Max(1, width / 3));
        int maskH = Math.Min((int)Math.Ceiling(64.0 * scale), Math.Max(1, height / 4));

        IntPtr fullRgn = CreateRectRgn(0, 0, width, height);
        IntPtr cutRgn = CreateRectRgn(Math.Max(0, width - maskW), 0, width, maskH);
        IntPtr resultRgn = CreateRectRgn(0, 0, 0, 0);
        CombineRgn(resultRgn, fullRgn, cutRgn, RGN_DIFF);
        DeleteObject(fullRgn);
        DeleteObject(cutRgn);

        // Windows owns resultRgn once SetWindowRgn succeeds; free only on failure.
        if (SetWindowRgn(hwnd, resultRgn, redraw) == 0)
        {
            DeleteObject(resultRgn);
        }
    }

    public void Shutdown()
    {
        if (Interlocked.Exchange(ref shutdownDone, 1) != 0) return;

        IntPtr hwnd = spotifyHwnd;
        spotifyHwnd = IntPtr.Zero;

        bool hadSpotify = startedByUs || hwnd != IntPtr.Zero;
        if (hwnd != IntPtr.Zero && IsWindow(hwnd))
        {
            try
            {
                SetWindowRgn(hwnd, IntPtr.Zero, false);
                PostMessage(hwnd, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
            }
            catch { }
        }

        if (!hadSpotify) return;

        // Allow Spotify a short window to flush prefs and playback state cleanly.
        // If Spotify's "Close button minimizes to tray" hides the window instead of exiting,
        // stop waiting early once the Spotify window is hidden.
        var sw = Stopwatch.StartNew();
        long hiddenSinceMs = -1;
        while (sw.ElapsedMilliseconds < 1400)
        {
            var procs = Process.GetProcessesByName("Spotify");
            int count = procs.Length;
            foreach (var p in procs) p.Dispose();
            if (count == 0) return;

            if (hwnd != IntPtr.Zero && (!IsWindow(hwnd) || !IsWindowVisible(hwnd)))
            {
                if (hiddenSinceMs < 0) hiddenSinceMs = sw.ElapsedMilliseconds;
                else if (sw.ElapsedMilliseconds - hiddenSinceMs >= 260) break;
            }
            Thread.Sleep(40);
        }

        // Spotify's "Close button minimizes to tray" setting may keep processes resident after WM_CLOSE;
        // release the remaining Spotify processes on shutdown.
        foreach (var proc in Process.GetProcessesByName("Spotify"))
        {
            try
            {
                if (!proc.HasExited) proc.Kill();
            }
            catch { }
            finally { proc.Dispose(); }
        }

        var waitKill = Stopwatch.StartNew();
        while (waitKill.ElapsedMilliseconds < 500)
        {
            var procs = Process.GetProcessesByName("Spotify");
            int count = procs.Length;
            foreach (var p in procs) p.Dispose();
            if (count == 0) break;
            Thread.Sleep(40);
        }
    }

    public static void TrimHostMemory()
    {
        try
        {
            GC.Collect();
            GC.WaitForPendingFinalizers();
            GC.Collect();
            using (var self = Process.GetCurrentProcess())
            {
                EmptyWorkingSet(self.Handle);
            }
        }
        catch { }
    }

    private static string TryGetProcessCommandLine(IntPtr processHandle)
    {
        const int ProcessCommandLineInformation = 60;
        int needed = 0;
        NtQueryInformationProcess(processHandle, ProcessCommandLineInformation, IntPtr.Zero, 0, out needed);
        if (needed <= 0 || needed > 65536) return null;

        IntPtr buf = Marshal.AllocHGlobal(needed);
        try
        {
            if (NtQueryInformationProcess(processHandle, ProcessCommandLineInformation, buf, needed, out needed) != 0)
                return null;
            var us = (UNICODE_STRING)Marshal.PtrToStructure(buf, typeof(UNICODE_STRING));
            if (us.Buffer == IntPtr.Zero || us.Length == 0) return string.Empty;
            return Marshal.PtrToStringUni(us.Buffer, us.Length / 2);
        }
        catch
        {
            return null;
        }
        finally
        {
            Marshal.FreeHGlobal(buf);
        }
    }

    /// <summary>
    /// Trim cold startup/idle pages ONLY from Spotify's browser &amp; helper utility processes
    /// (CdmServiceBroker, NetworkService, StorageService, DataDecoder, crashpad) while keeping
    /// the active renderer, GPU compositor, and audio service hot in RAM for zero-stutter scrolling.
    /// </summary>
    public static void TrimSpotifyColdProcesses(IntPtr mainSpotifyHwnd)
    {
        uint mainBrowserPid = 0;
        if (mainSpotifyHwnd != IntPtr.Zero && IsWindow(mainSpotifyHwnd))
        {
            GetWindowThreadProcessId(mainSpotifyHwnd, out mainBrowserPid);
        }

        foreach (var proc in Process.GetProcessesByName("Spotify"))
        {
            try
            {
                if (!IsTempoSpotifyProcess(proc)) continue;
                IntPtr h = proc.Handle;
                string cmd = TryGetProcessCommandLine(h);
                if (cmd != null)
                {
                    if (cmd.IndexOf("--type=renderer", StringComparison.OrdinalIgnoreCase) >= 0 ||
                        cmd.IndexOf("--type=gpu-process", StringComparison.OrdinalIgnoreCase) >= 0 ||
                        cmd.IndexOf("AudioService", StringComparison.OrdinalIgnoreCase) >= 0)
                    {
                        continue;
                    }
                    EmptyWorkingSet(h);
                }
                else if (mainBrowserPid != 0 && (uint)proc.Id == mainBrowserPid)
                {
                    EmptyWorkingSet(h);
                }
            }
            catch { }
            finally { proc.Dispose(); }
        }
    }

    // Memory management applies only to Tempo's own Spotify runtime.
    private static bool IsTempoSpotifyProcess(Process proc)
    {
        if (proc.HasExited) return false;
        string expected = Path.Combine(NativeSpotifyPatcher.GetIsolatedRuntimeDirectory(), "Spotify.exe");
        return string.Equals(proc.MainModule.FileName, expected, StringComparison.OrdinalIgnoreCase);
    }

    public static void TrimSpotifyProcesses()
    {
        foreach (var proc in Process.GetProcessesByName("Spotify"))
        {
            try
            {
                if (IsTempoSpotifyProcess(proc))
                {
                    EmptyWorkingSet(proc.Handle);
                }
            }
            catch { }
            finally { proc.Dispose(); }
        }
    }

    public static void TrimProcessIds(string csvPids)
    {
        if (string.IsNullOrWhiteSpace(csvPids)) return;
        var parts = csvPids.Split(new[] { ',' }, StringSplitOptions.RemoveEmptyEntries);
        foreach (var part in parts)
        {
            int pid;
            if (!int.TryParse(part.Trim(), out pid) || pid <= 0) continue;
            try
            {
                using (var proc = Process.GetProcessById(pid))
                {
                    if (!proc.HasExited)
                    {
                        EmptyWorkingSet(proc.Handle);
                    }
                }
            }
            catch { }
        }
    }

    public void Dispose()
    {
        Shutdown();
    }
}
