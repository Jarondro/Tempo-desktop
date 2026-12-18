using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;

internal sealed class NativePatchOptions
{
    public bool EnableEnhancements;
    public bool AdBlockEnabled;
    public bool HideUpgradeEnabled;
    public string SyncRev;

    public NativePatchOptions(bool enableEnhancements, bool adBlockEnabled, bool hideUpgradeEnabled, string syncRev)
    {
        EnableEnhancements = enableEnhancements;
        AdBlockEnabled = adBlockEnabled;
        HideUpgradeEnabled = hideUpgradeEnabled;
        SyncRev = SanitizeRev(syncRev);
    }

    private static string SanitizeRev(string raw)
    {
        if (string.IsNullOrEmpty(raw)) return "0";
        var sb = new StringBuilder(raw.Length);
        foreach (var ch in raw)
        {
            if (ch >= '0' && ch <= '9') sb.Append(ch);
        }
        return sb.Length > 0 ? sb.ToString() : "0";
    }
}

/// <summary>
/// Builds and maintains a 100% independent private Spotify runtime inside
/// %LOCALAPPDATA%\Tempo Desktop\spotify-runtime\ using standalone File.Copy
/// (NO NTFS hardlinks, so installed %APPDATA%\Spotify files are never locked
/// and Spotify's own installer/auto-updater never hits Error 24).
/// Also cleans Tempo's private cache Update folder so the isolated runtime
/// never spawns Spotify Installer popups while running inside Tempo.
/// </summary>
internal static class NativeSpotifyPatcher
{
    private const string ScriptEntryName = "tempo-native-ui.js";
    private const string MetaEntryName = "tempo-native-meta.txt";
    private const string SourceStampFileName = ".tempo-source-stamp";
    private const string UiStampFileName = ".tempo-ui-stamp";
    private const string ScriptTag = "<script defer=\"defer\" src=\"/tempo-native-ui.js\"></script>";
    private const string PatchSchemaVersion = "v4-copy-isolated";
    private static readonly Encoding Utf8NoBom = new UTF8Encoding(false);

    private static readonly HashSet<string> ExcludedRootFiles = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "prefs",
        "ad-device-state",
        "debug.log",
        "uninstall.exe",
        "SpotifyLauncher.exe",
        "save-to-spotify.exe",
        "spotify_cli.exe",
    };

    private static readonly HashSet<string> ExcludedRootDirs = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "Apps",
        "Users",
        "Browser",
        "Data",
        "Storage",
    };

    public static string GetIsolatedRuntimeDirectory()
    {
        var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        return Path.Combine(localAppData, "Tempo Desktop", "spotify-runtime");
    }

    public static string GetIsolatedCacheDirectory()
    {
        var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        return Path.Combine(localAppData, "Tempo Desktop", "spotify-cache");
    }

    /// <summary>
    /// Ensures the user's installed native Spotify folder is 100% clean and untouched,
    /// prepares Tempo's private independent runtime copy and cache directory, and returns
    /// the isolated Spotify.exe path to launch.
    /// </summary>
    public static string PrepareIsolatedRuntime(string installedSpotifyExePath, NativePatchOptions options)
    {
        if (string.IsNullOrWhiteSpace(installedSpotifyExePath) || !File.Exists(installedSpotifyExePath))
            return installedSpotifyExePath;

        EnsureInstalledSpotifyClean(installedSpotifyExePath);
        PrepareIsolatedCacheDirectory();

        try
        {
            var installedDir = Path.GetDirectoryName(installedSpotifyExePath);
            if (string.IsNullOrEmpty(installedDir)) return installedSpotifyExePath;

            var installedAppsDir = Path.Combine(installedDir, "Apps");
            var installedSpaPath = Path.Combine(installedAppsDir, "xpui.spa");
            if (!File.Exists(installedSpaPath)) return installedSpotifyExePath;

            var runtimeDir = GetIsolatedRuntimeDirectory();
            var runtimeExePath = Path.Combine(runtimeDir, "Spotify.exe");
            var runtimeAppsDir = Path.Combine(runtimeDir, "Apps");
            var runtimeSpaPath = Path.Combine(runtimeAppsDir, "xpui.spa");
            var stampPath = Path.Combine(runtimeDir, SourceStampFileName);
            var uiStampPath = Path.Combine(runtimeDir, UiStampFileName);

            var sourceStamp = PatchSchemaVersion + "|" + ComputeSourceStamp(installedDir, installedSpotifyExePath, installedSpaPath);
            string existingStamp = File.Exists(stampPath) ? File.ReadAllText(stampPath, Utf8NoBom).Trim() : string.Empty;

            bool needsRuntimeSync =
                !File.Exists(runtimeExePath) ||
                !Directory.Exists(runtimeAppsDir) ||
                !string.Equals(existingStamp, sourceStamp, StringComparison.Ordinal);

            if (needsRuntimeSync)
            {
                if (IsExecutableRunning(runtimeExePath))
                {
                    return runtimeExePath;
                }
                SyncRuntimeCopy(installedDir, runtimeDir);
                File.WriteAllText(stampPath, sourceStamp, Utf8NoBom);
                try { if (File.Exists(uiStampPath)) File.Delete(uiStampPath); } catch { }
            }

            bool enhance = options != null && options.EnableEnhancements;
            if (!enhance)
            {
                string existingHash;
                bool needsCleanSpa = !File.Exists(runtimeSpaPath) || TryReadInstalledHash(runtimeSpaPath, out existingHash) || needsRuntimeSync;
                if (needsCleanSpa && !IsExecutableRunning(runtimeExePath))
                {
                    CopyStandaloneFile(installedSpaPath, runtimeSpaPath);
                    try { if (File.Exists(uiStampPath)) File.Delete(uiStampPath); } catch { }
                }
                return File.Exists(runtimeExePath) ? runtimeExePath : installedSpotifyExePath;
            }

            var scriptSourcePath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "spotify-native-ui.js");
            if (!File.Exists(scriptSourcePath)) return runtimeExePath;

            // Fast O(1) warm-start check: skip reading/hashing script + opening 15 MB xpui.spa ZIP
            // when neither Spotify source files nor Tempo UI script/options changed.
            var scriptInfo = new FileInfo(scriptSourcePath);
            var iconPath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "youtube.png");
            string iconStamp = File.Exists(iconPath)
                ? new FileInfo(iconPath).Length + ":" + new FileInfo(iconPath).LastWriteTimeUtc.Ticks
                : "0:0";
            var fastUiStamp =
                sourceStamp + "|" +
                scriptInfo.Length + ":" + scriptInfo.LastWriteTimeUtc.Ticks + "|" +
                iconStamp + "|" +
                (options.AdBlockEnabled ? "1" : "0") + "|" +
                (options.HideUpgradeEnabled ? "1" : "0") + "|" +
                (options.SyncRev ?? "0");

            if (!needsRuntimeSync && File.Exists(runtimeSpaPath) && File.Exists(uiStampPath))
            {
                string cachedUiStamp = File.ReadAllText(uiStampPath, Utf8NoBom).Trim();
                if (string.Equals(cachedUiStamp, fastUiStamp, StringComparison.Ordinal))
                {
                    return runtimeExePath;
                }
            }

            var scriptContent = BuildInjectedScript(scriptSourcePath, options);
            var desiredHash = ComputeSha256(sourceStamp + "\n" + scriptContent);

            string installedRuntimeHash;
            if (File.Exists(runtimeSpaPath) &&
                TryReadInstalledHash(runtimeSpaPath, out installedRuntimeHash) &&
                string.Equals(installedRuntimeHash, desiredHash, StringComparison.Ordinal))
            {
                try { File.WriteAllText(uiStampPath, fastUiStamp, Utf8NoBom); } catch { }
                return runtimeExePath;
            }

            if (IsExecutableRunning(runtimeExePath))
            {
                return runtimeExePath;
            }

            BuildPatchedSpa(installedSpaPath, runtimeSpaPath, scriptContent, desiredHash);
            try { File.WriteAllText(uiStampPath, fastUiStamp, Utf8NoBom); } catch { }
            return File.Exists(runtimeExePath) && File.Exists(runtimeSpaPath)
                ? runtimeExePath
                : installedSpotifyExePath;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("Isolated Spotify runtime setup failed: " + ex.Message);
            return installedSpotifyExePath;
        }
    }

    public static void PrepareIsolatedCacheDirectory()
    {
        try
        {
            var cacheDir = GetIsolatedCacheDirectory();
            Directory.CreateDirectory(cacheDir);

            // Prevent Tempo's isolated runtime from ever auto-launching Spotify Installer
            // on startup (which would otherwise fail with Error 24 inside Tempo's private runtime).
            // In-session updates triggered by the user are handled cleanly by SpotifyHost.
            var privateUpdateDir = Path.Combine(cacheDir, "Update");
            if (Directory.Exists(privateUpdateDir))
            {
                try { Directory.Delete(privateUpdateDir, recursive: true); } catch { }
            }
        }
        catch { }
    }

    public static string FindPendingUpdateInstaller()
    {
        var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        var candidateDirs = new[]
        {
            Path.Combine(GetIsolatedCacheDirectory(), "Update"),
            string.IsNullOrEmpty(localAppData) ? null : Path.Combine(localAppData, "Spotify", "Update"),
        };

        string bestPath = null;
        DateTime bestTime = DateTime.MinValue;

        foreach (var dir in candidateDirs)
        {
            if (string.IsNullOrEmpty(dir) || !Directory.Exists(dir)) continue;
            try
            {
                var files = Directory.GetFiles(dir, "spotify_installer-*.exe");
                foreach (var file in files)
                {
                    try
                    {
                        var info = new FileInfo(file);
                        // Require a complete offline installer payload (> 5 MB)
                        if (!info.Exists || info.Length < 5L * 1024L * 1024L) continue;
                        if (info.LastWriteTimeUtc > bestTime)
                        {
                            bestTime = info.LastWriteTimeUtc;
                            bestPath = info.FullName;
                        }
                    }
                    catch { }
                }
            }
            catch { }
        }

        return bestPath;
    }

    public static void ClearPendingUpdateCaches()
    {
        var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        var dirs = new[]
        {
            Path.Combine(GetIsolatedCacheDirectory(), "Update"),
            string.IsNullOrEmpty(localAppData) ? null : Path.Combine(localAppData, "Spotify", "Update"),
        };
        foreach (var dir in dirs)
        {
            if (string.IsNullOrEmpty(dir) || !Directory.Exists(dir)) continue;
            try { Directory.Delete(dir, recursive: true); } catch { }
        }
    }

    public static void EnsureInstalledSpotifyClean(string installedSpotifyExePath)
    {
        try
        {
            if (string.IsNullOrWhiteSpace(installedSpotifyExePath)) return;
            var installedDir = Path.GetDirectoryName(installedSpotifyExePath);
            if (string.IsNullOrEmpty(installedDir)) return;

            var appsDir = Path.Combine(installedDir, "Apps");
            if (!Directory.Exists(appsDir)) return;

            var spaPath = Path.Combine(appsDir, "xpui.spa");
            var backupPath = Path.Combine(appsDir, "xpui.spa.tempo-backup");
            var tmpPath = Path.Combine(appsDir, "xpui.spa.tempo-tmp");

            try { if (File.Exists(tmpPath)) File.Delete(tmpPath); } catch { }

            if (!File.Exists(backupPath)) return;
            if (IsExecutableRunning(installedSpotifyExePath)) return;

            string hash;
            if (!File.Exists(spaPath) || TryReadInstalledHash(spaPath, out hash))
            {
                File.Copy(backupPath, spaPath, overwrite: true);
            }
            File.Delete(backupPath);
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("Installed Spotify cleanup warning: " + ex.Message);
        }
    }

    private static bool IsExecutableRunning(string targetExePath)
    {
        if (string.IsNullOrEmpty(targetExePath)) return false;
        string fullTarget;
        try { fullTarget = Path.GetFullPath(targetExePath); }
        catch { fullTarget = targetExePath; }

        bool found = false;
        foreach (var proc in Process.GetProcessesByName("Spotify"))
        {
            try
            {
                if (!proc.HasExited)
                {
                    var mod = proc.MainModule;
                    if (mod != null && string.Equals(mod.FileName, fullTarget, StringComparison.OrdinalIgnoreCase))
                    {
                        found = true;
                    }
                }
            }
            catch { }
            finally { proc.Dispose(); }
        }
        return found;
    }

    private static string ComputeSourceStamp(string installedDir, string exePath, string spaPath)
    {
        var sb = new StringBuilder(160);
        AppendFileStamp(sb, exePath);
        AppendFileStamp(sb, Path.Combine(installedDir, "libcef.dll"));
        AppendFileStamp(sb, Path.Combine(installedDir, "Spotify.dll"));
        AppendFileStamp(sb, spaPath);
        return sb.ToString();
    }

    private static void AppendFileStamp(StringBuilder sb, string filePath)
    {
        if (!File.Exists(filePath)) return;
        var info = new FileInfo(filePath);
        sb.Append(info.Name).Append(':')
          .Append(info.Length).Append(':')
          .Append(info.LastWriteTimeUtc.Ticks).Append(';');
    }

    private static void SyncRuntimeCopy(string installedDir, string runtimeDir)
    {
        Directory.CreateDirectory(runtimeDir);

        var expectedRootFiles = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        expectedRootFiles.Add(SourceStampFileName);

        foreach (var srcFile in Directory.GetFiles(installedDir))
        {
            var name = Path.GetFileName(srcFile);
            if (string.IsNullOrEmpty(name) || ExcludedRootFiles.Contains(name)) continue;
            if (name.IndexOf(".tempo-", StringComparison.OrdinalIgnoreCase) >= 0) continue;

            expectedRootFiles.Add(name);
            CopyStandaloneFile(srcFile, Path.Combine(runtimeDir, name));
        }

        foreach (var existingFile in Directory.GetFiles(runtimeDir))
        {
            var name = Path.GetFileName(existingFile);
            if (!expectedRootFiles.Contains(name))
            {
                try { File.Delete(existingFile); } catch { }
            }
        }

        foreach (var srcSubDir in Directory.GetDirectories(installedDir))
        {
            var dirName = Path.GetFileName(srcSubDir);
            if (string.IsNullOrEmpty(dirName) || ExcludedRootDirs.Contains(dirName)) continue;
            SyncDirectoryFiles(srcSubDir, Path.Combine(runtimeDir, dirName), excludeSpa: false);
        }

        var srcAppsDir = Path.Combine(installedDir, "Apps");
        var dstAppsDir = Path.Combine(runtimeDir, "Apps");
        if (Directory.Exists(srcAppsDir))
        {
            SyncDirectoryFiles(srcAppsDir, dstAppsDir, excludeSpa: true);
        }
    }

    private static void SyncDirectoryFiles(string srcDir, string dstDir, bool excludeSpa)
    {
        Directory.CreateDirectory(dstDir);
        var expected = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (excludeSpa) expected.Add("xpui.spa");

        foreach (var srcFile in Directory.GetFiles(srcDir))
        {
            var name = Path.GetFileName(srcFile);
            if (string.IsNullOrEmpty(name)) continue;
            if (name.IndexOf(".tempo-", StringComparison.OrdinalIgnoreCase) >= 0) continue;
            if (excludeSpa && string.Equals(name, "xpui.spa", StringComparison.OrdinalIgnoreCase)) continue;

            expected.Add(name);
            CopyStandaloneFile(srcFile, Path.Combine(dstDir, name));
        }

        foreach (var existing in Directory.GetFiles(dstDir))
        {
            var name = Path.GetFileName(existing);
            if (!expected.Contains(name))
            {
                try { File.Delete(existing); } catch { }
            }
        }

        foreach (var srcSub in Directory.GetDirectories(srcDir))
        {
            var subName = Path.GetFileName(srcSub);
            if (!string.IsNullOrEmpty(subName))
            {
                SyncDirectoryFiles(srcSub, Path.Combine(dstDir, subName), excludeSpa: false);
            }
        }
    }

    /// <summary>
    /// Always deletes any pre-existing file (breaks any legacy hardlinks) before copying
    /// so the destination file has its own independent NTFS inode and never locks %APPDATA%\Spotify.
    /// </summary>
    private static void CopyStandaloneFile(string srcPath, string dstPath)
    {
        try
        {
            if (File.Exists(dstPath))
            {
                File.Delete(dstPath);
            }
        }
        catch { }

        File.Copy(srcPath, dstPath, overwrite: true);
    }

    private static string BuildInjectedScript(string scriptSourcePath, NativePatchOptions options)
    {
        var scriptContent = File.ReadAllText(scriptSourcePath, Utf8NoBom);
        var youtubeIconPath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "youtube.png");
        if (File.Exists(youtubeIconPath))
        {
            var iconBase64 = Convert.ToBase64String(File.ReadAllBytes(youtubeIconPath));
            scriptContent = scriptContent.Replace("__TEMPO_YOUTUBE_ICON__", iconBase64);
        }
        return scriptContent
            .Replace("__TEMPO_ADBLOCK_DEFAULT__", options.AdBlockEnabled ? "true" : "false")
            .Replace("__TEMPO_HIDE_UPGRADE_DEFAULT__", options.HideUpgradeEnabled ? "true" : "false")
            .Replace("__TEMPO_ADBLOCK_SYNC_REV__", options.SyncRev ?? "0");
    }

    private static void BuildPatchedSpa(string cleanSourceSpaPath, string targetRuntimeSpaPath, string scriptContent, string desiredHash)
    {
        var targetDir = Path.GetDirectoryName(targetRuntimeSpaPath);
        if (!string.IsNullOrEmpty(targetDir)) Directory.CreateDirectory(targetDir);

        var tmpPath = targetRuntimeSpaPath + ".tempo-tmp";
        if (File.Exists(tmpPath)) File.Delete(tmpPath);
        File.Copy(cleanSourceSpaPath, tmpPath, overwrite: true);

        try
        {
            using (var archive = ZipFile.Open(tmpPath, ZipArchiveMode.Update))
            {
                var indexEntry = archive.GetEntry("index.html");
                if (indexEntry == null) return;

                string html;
                using (var sr = new StreamReader(indexEntry.Open(), Utf8NoBom))
                {
                    html = sr.ReadToEnd();
                }

                if (html.IndexOf(ScriptTag, StringComparison.Ordinal) < 0)
                {
                    int bodyStart = html.IndexOf("<body", StringComparison.OrdinalIgnoreCase);
                    int insertIdx = -1;
                    if (bodyStart >= 0)
                    {
                        insertIdx = html.IndexOf("<script", bodyStart, StringComparison.OrdinalIgnoreCase);
                    }
                    if (insertIdx < 0)
                    {
                        insertIdx = html.LastIndexOf("</body>", StringComparison.OrdinalIgnoreCase);
                    }
                    if (insertIdx >= 0)
                    {
                        html = html.Insert(insertIdx, ScriptTag);
                    }
                    else
                    {
                        html += ScriptTag;
                    }
                }

                indexEntry.Delete();
                WriteEntry(archive, "index.html", html);
                ReplaceEntry(archive, ScriptEntryName, scriptContent);
                ReplaceEntry(archive, MetaEntryName, desiredHash);
            }

            using (var verify = ZipFile.OpenRead(tmpPath))
            {
                if (verify.GetEntry("index.html") == null || verify.GetEntry(ScriptEntryName) == null)
                    return;
            }

            if (File.Exists(targetRuntimeSpaPath))
            {
                File.Delete(targetRuntimeSpaPath);
            }
            File.Move(tmpPath, targetRuntimeSpaPath);
        }
        finally
        {
            try { if (File.Exists(tmpPath)) File.Delete(tmpPath); } catch { }
        }
    }

    private static bool TryReadInstalledHash(string spaPath, out string hash)
    {
        hash = null;
        try
        {
            using (var archive = ZipFile.OpenRead(spaPath))
            {
                var meta = archive.GetEntry(MetaEntryName);
                if (meta == null) return false;
                using (var sr = new StreamReader(meta.Open(), Utf8NoBom))
                {
                    hash = sr.ReadToEnd().Trim();
                }
                return true;
            }
        }
        catch
        {
            return false;
        }
    }

    private static void ReplaceEntry(ZipArchive archive, string name, string content)
    {
        var existing = archive.GetEntry(name);
        if (existing != null) existing.Delete();
        WriteEntry(archive, name, content);
    }

    private static void WriteEntry(ZipArchive archive, string name, string content)
    {
        var entry = archive.CreateEntry(name, CompressionLevel.Fastest);
        using (var sw = new StreamWriter(entry.Open(), Utf8NoBom))
        {
            sw.Write(content);
        }
    }

    private static string ComputeSha256(string content)
    {
        using (var sha = SHA256.Create())
        {
            var bytes = sha.ComputeHash(Utf8NoBom.GetBytes(content));
            var sb = new StringBuilder(bytes.Length * 2);
            foreach (var b in bytes) sb.Append(b.ToString("x2"));
            return sb.ToString();
        }
    }
}
