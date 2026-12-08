import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import {
  app,
  dialog,
  net,
  shell,
  type BrowserWindow,
  type MessageBoxOptions,
  type MessageBoxReturnValue,
} from 'electron';

import * as config from '@/config';
import { APPLICATION_NAME, resolveLanguage } from '@/i18n';
import { getActiveAppMode } from '@/tempo-app-icon';
import {
  buildNsisUpdaterScript,
  buildPortableUpdaterScript,
  computeFileSha512,
  detectInstallKind,
  formatDownloadSize,
  formatReleaseNotes,
  isAllowedDownloadUrl,
  isNewerVersion,
  normalizeVersion,
  parseExpectedSha512,
  RELEASES_API_URL,
  RELEASES_PAGE_URL,
  selectReleaseAssets,
  verifyPeMagicHeader,
  type GitHubRelease,
  type GitHubReleaseAsset,
  type InstallKind,
} from '@/tempo-updater-core';
import { isTesting } from '@/utils/testing';

const STARTUP_CHECK_DELAY_MS = 5000;
const REQUEST_TIMEOUT_MS = 12_000;
const DOWNLOAD_TIMEOUT_MS = 15 * 60 * 1000;
const MIN_INSTALLER_BYTES = 1024 * 1024;
const STALE_TEMP_AGE_MS = 10 * 60 * 1000;

let activeOperation: 'checking' | 'downloading' | null = null;
let startupTimer: ReturnType<typeof setTimeout> | null = null;

interface UpdaterCopy {
  checkingTitle: string;
  alreadyChecking: string;
  alreadyDownloading: string;
  upToDateTitle: string;
  upToDateMessage: string;
  upToDateDetail: (version: string, installLabel: string) => string;
  noReleasesDetail: (version: string, installLabel: string) => string;
  availableTitle: string;
  availableMessage: (version: string) => string;
  currentVersionLine: (version: string) => string;
  newVersionLine: (version: string) => string;
  installTypeLine: (installLabel: string) => string;
  sizeLine: (size: string) => string;
  whatsNewHeading: string;
  unpackedHint: string;
  missingAssetHint: string;
  skipCheckbox: (version: string) => string;
  btnDownloadAndUpdate: string;
  btnOpenGitHub: string;
  btnLater: string;
  btnClose: string;
  btnInstallAndRestart: string;
  btnCancel: string;
  downloadingTag: (percent: number) => string;
  readyTitle: string;
  readyMessage: (version: string) => string;
  readyDetailPortable: string;
  readyDetailNsis: string;
  errorTitle: string;
  checkErrorMessage: string;
  downloadErrorMessage: string;
  installLabels: Record<InstallKind, string>;
}

function getUpdaterCopy(): { lang: 'cs' | 'en'; copy: UpdaterCopy } {
  const lang = resolveLanguage(config.get('options.language'));
  if (lang === 'cs') {
    return {
      lang,
      copy: {
        checkingTitle: 'Aktualizace',
        alreadyChecking: 'Kontrola aktualizací již probíhá.',
        alreadyDownloading: 'Aktualizace se právě stahuje na pozadí.',
        upToDateTitle: 'Aktualizace',
        upToDateMessage: `${APPLICATION_NAME} je aktuální`,
        upToDateDetail: (version, installLabel) =>
          `Používáš nejnovější verzi ${version} (${installLabel}).`,
        noReleasesDetail: (version, installLabel) =>
          `Používáš verzi ${version} (${installLabel}). Na GitHubu zatím není vydána žádná novější verze.`,
        availableTitle: 'Dostupná aktualizace',
        availableMessage: (version) =>
          `Je dostupná nová verze ${APPLICATION_NAME} ${version}`,
        currentVersionLine: (version) => `Aktuální verze: ${version}`,
        newVersionLine: (version) => `Nová verze: ${version}`,
        installTypeLine: (installLabel) => `Typ instalace: ${installLabel}`,
        sizeLine: (size) => `Velikost ke stažení: ${size}`,
        whatsNewHeading: 'Co je nového:',
        unpackedHint:
          'Používáš rozbalenou verzi aplikace — novou verzi si můžeš stáhnout přímo z GitHub Releases.',
        missingAssetHint:
          'V tomto vydání na GitHubu nebyl nalezen odpovídající balíček pro automatickou aktualizaci. Otevři stránku vydání a stáhni si ho ručně.',
        skipCheckbox: (version) => `Přeskočit verzi ${version}`,
        btnDownloadAndUpdate: 'Stáhnout a aktualizovat',
        btnOpenGitHub: 'Zobrazit na GitHubu',
        btnLater: 'Později',
        btnClose: 'Zavřít',
        btnInstallAndRestart: 'Aktualizovat a restartovat',
        btnCancel: 'Zrušit',
        downloadingTag: (percent) => `Stahování aktualizace ${percent} %`,
        readyTitle: 'Aktualizace je připravena',
        readyMessage: (version) => `Verze ${version} byla stažena a ověřena`,
        readyDetailPortable:
          'Aplikace se nyní zavře, automaticky nahradí stávající portable soubor novou verzí a znovu se spustí.',
        readyDetailNsis:
          'Aplikace se nyní zavře, automaticky nainstaluje novou verzi a znovu se spustí.',
        errorTitle: 'Chyba aktualizace',
        checkErrorMessage: 'Nepodařilo se zkontrolovat aktualizace',
        downloadErrorMessage: 'Nepodařilo se stáhnout nebo ověřit aktualizaci',
        installLabels: {
          portable: 'Portable',
          nsis: 'Nainstalovaná verze (Setup)',
          unpacked: 'Rozbalená verze',
        },
      },
    };
  }

  return {
    lang,
    copy: {
      checkingTitle: 'Updates',
      alreadyChecking: 'An update check is already in progress.',
      alreadyDownloading: 'An update is currently downloading.',
      upToDateTitle: 'Updates',
      upToDateMessage: `${APPLICATION_NAME} is up to date`,
      upToDateDetail: (version, installLabel) =>
        `You are using the latest version ${version} (${installLabel}).`,
      noReleasesDetail: (version, installLabel) =>
        `You are using version ${version} (${installLabel}). No newer release has been published on GitHub yet.`,
      availableTitle: 'Update Available',
      availableMessage: (version) =>
        `A new version of ${APPLICATION_NAME} (${version}) is available`,
      currentVersionLine: (version) => `Current version: ${version}`,
      newVersionLine: (version) => `New version: ${version}`,
      installTypeLine: (installLabel) => `Installation type: ${installLabel}`,
      sizeLine: (size) => `Download size: ${size}`,
      whatsNewHeading: 'Release notes:',
      unpackedHint:
        'You are running an unpacked build — download the latest release directly from GitHub Releases.',
      missingAssetHint:
        'No matching Windows package was found in this GitHub release for automatic updating. Please download it manually from GitHub.',
      skipCheckbox: (version) => `Skip version ${version}`,
      btnDownloadAndUpdate: 'Download and Update',
      btnOpenGitHub: 'View on GitHub',
      btnLater: 'Later',
      btnClose: 'Close',
      btnInstallAndRestart: 'Update and Restart',
      btnCancel: 'Cancel',
      downloadingTag: (percent) => `Downloading update ${percent}%`,
      readyTitle: 'Update Ready',
      readyMessage: (version) => `Version ${version} has been downloaded and verified`,
      readyDetailPortable:
        'Tempo Desktop will now close, automatically replace the portable executable with the new version, and relaunch.',
      readyDetailNsis:
        'Tempo Desktop will now close, automatically install the new version, and relaunch.',
      errorTitle: 'Update Error',
      checkErrorMessage: 'Could not check for updates',
      downloadErrorMessage: 'Could not download or verify the update',
      installLabels: {
        portable: 'Portable',
        nsis: 'Installed (Setup)',
        unpacked: 'Unpacked build',
      },
    },
  };
}

function getUpdaterTempRoot(): string {
  return path.join(app.getPath('temp'), 'tempo-updater');
}

function cleanupOldUpdaterTempFiles(): void {
  const root = getUpdaterTempRoot();
  if (!fs.existsSync(root)) return;

  const now = Date.now();
  try {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (entry.name.toLowerCase() === 'update.log') continue;
      const fullPath = path.join(root, entry.name);
      try {
        const stat = fs.statSync(fullPath);
        if (now - stat.mtimeMs < STALE_TEMP_AGE_MS) continue;
        fs.rmSync(fullPath, { recursive: true, force: true });
      } catch {
        // Ignore files still in use or already deleted.
      }
    }
  } catch {
    // Ignore cleanup errors.
  }
}

function canWriteDirectory(dirPath: string): boolean {
  const probePath = path.join(
    dirPath,
    `.tempo-update-write-test-${process.pid}-${Date.now()}`,
  );
  try {
    fs.writeFileSync(probePath, 'ok');
    fs.unlinkSync(probePath);
    return true;
  } catch {
    return false;
  }
}

function isProtectedWindowsDirectory(dirPath: string): boolean {
  const normalized = path.resolve(dirPath).toLowerCase();
  const protectedRoots = [
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
    process.env.ProgramW6432,
  ]
    .filter((item): item is string => Boolean(item && item.trim()))
    .map((item) => path.resolve(item).toLowerCase());

  return protectedRoots.some(
    (root) => normalized === root || normalized.startsWith(`${root}\\`),
  );
}

async function waitForWindowVisibleIfNeeded(
  win: BrowserWindow,
  silent: boolean,
): Promise<boolean> {
  if (win.isDestroyed()) return false;
  if (!silent || win.isVisible()) return true;

  return await new Promise<boolean>((resolve) => {
    const onShow = () => {
      cleanup();
      resolve(!win.isDestroyed());
    };
    const onClosed = () => {
      cleanup();
      resolve(false);
    };
    const cleanup = () => {
      win.off('show', onShow);
      win.off('closed', onClosed);
    };
    win.once('show', onShow);
    win.once('closed', onClosed);
  });
}

async function showMessageBoxSafe(
  win: BrowserWindow,
  options: MessageBoxOptions,
): Promise<MessageBoxReturnValue> {
  // When SpotifyHost.exe is overlaying the Electron window, an unparented
  // system dialog guarantees the prompt appears cleanly above Spotify.
  if (
    win.isDestroyed() ||
    !win.isVisible() ||
    getActiveAppMode() === 'spotify'
  ) {
    return await dialog.showMessageBox(options);
  }
  return await dialog.showMessageBox(win, options);
}

function getRequestHeaders(): Record<string, string> {
  return {
    'Accept': 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': `Tempo-Desktop/${app.getVersion()}`,
  };
}

function isGitHubReleaseAsset(value: unknown): value is GitHubReleaseAsset {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.name === 'string' &&
    typeof candidate.browser_download_url === 'string' &&
    typeof candidate.size === 'number'
  );
}

function parseGitHubRelease(raw: unknown): GitHubRelease | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Record<string, unknown>;
  if (
    typeof candidate.tag_name !== 'string' ||
    typeof candidate.html_url !== 'string'
  ) {
    return null;
  }
  const assets = Array.isArray(candidate.assets)
    ? candidate.assets.filter(isGitHubReleaseAsset)
    : [];

  return {
    tag_name: candidate.tag_name,
    name: typeof candidate.name === 'string' ? candidate.name : null,
    body: typeof candidate.body === 'string' ? candidate.body : null,
    html_url: candidate.html_url,
    draft: Boolean(candidate.draft),
    prerelease: Boolean(candidate.prerelease),
    assets,
  };
}

async function fetchLatestRelease(): Promise<
  { status: 'ok'; release: GitHubRelease } | { status: 'no-release' }
> {
  const response = await net.fetch(RELEASES_API_URL, {
    headers: getRequestHeaders(),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (response.status === 404) {
    return { status: 'no-release' };
  }

  if (!response.ok) {
    throw new Error(`GitHub API HTTP ${response.status}`);
  }

  const json: unknown = await response.json();
  const release = parseGitHubRelease(json);
  if (!release || release.draft) {
    return { status: 'no-release' };
  }

  return { status: 'ok', release };
}

async function fetchTextAsset(asset: GitHubReleaseAsset): Promise<string | null> {
  if (!isAllowedDownloadUrl(asset.browser_download_url)) return null;
  try {
    const response = await net.fetch(asset.browser_download_url, {
      headers: {
        'User-Agent': `Tempo-Desktop/${app.getVersion()}`,
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    return await response.text();
  } catch {
    return null;
  }
}

async function downloadAndVerifyAsset(
  win: BrowserWindow,
  asset: GitHubReleaseAsset,
  installKind: InstallKind,
  latestYmlAsset: GitHubReleaseAsset | null,
  checksumAsset: GitHubReleaseAsset | null,
  copy: UpdaterCopy,
): Promise<{ runDir: string; downloadedExe: string }> {
  if (!isAllowedDownloadUrl(asset.browser_download_url)) {
    throw new Error('Blocked download URL outside GitHub release hosts.');
  }

  const tempRoot = getUpdaterTempRoot();
  const runDir = path.join(tempRoot, `run-${Date.now()}`);
  fs.mkdirSync(runDir, { recursive: true });

  const safeFileName = path.basename(asset.name).replace(/[<>:"/\\|?*]/g, '_');
  const partPath = path.join(runDir, `${safeFileName}.part`);
  const finalPath = path.join(runDir, safeFileName);

  const originalTitle = !win.isDestroyed() ? win.getTitle() : '';
  let lastProgressTag = '';

  const updateProgressUi = (ratio: number) => {
    if (win.isDestroyed()) return;
    const clamped = Math.max(0.02, Math.min(1, ratio));
    win.setProgressBar(clamped);
    const percent = Math.min(99, Math.max(1, Math.round(clamped * 100)));
    const tag = copy.downloadingTag(percent);
    if (tag !== lastProgressTag && originalTitle) {
      lastProgressTag = tag;
      win.setTitle(`${originalTitle} — ${tag}`);
    }
  };

  try {
    if (!win.isDestroyed()) {
      win.setProgressBar(0.02);
    }

    const response = await net.fetch(asset.browser_download_url, {
      headers: {
        'User-Agent': `Tempo-Desktop/${app.getVersion()}`,
      },
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });

    if (!response.ok || !response.body) {
      throw new Error(`Download failed with HTTP ${response.status}`);
    }

    const headerLength = Number(response.headers.get('content-length') ?? 0);
    const totalBytes =
      Number.isFinite(headerLength) && headerLength > 0
        ? headerLength
        : asset.size;

    const writer = fs.createWriteStream(partPath);
    const reader = response.body.getReader();
    let downloadedBytes = 0;
    let lastUiUpdateMs = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;

        downloadedBytes += value.byteLength;
        if (!writer.write(value)) {
          await new Promise<void>((resolve, reject) => {
            writer.once('drain', resolve);
            writer.once('error', reject);
          });
        }

        const now = Date.now();
        if (totalBytes > 0 && now - lastUiUpdateMs >= 180) {
          lastUiUpdateMs = now;
          updateProgressUi(downloadedBytes / totalBytes);
        }
      }

      await new Promise<void>((resolve, reject) => {
        writer.once('error', reject);
        writer.end(() => resolve());
      });
    } catch (error) {
      writer.destroy();
      try {
        await reader.cancel();
      } catch {
        // Ignore reader cancel errors.
      }
      throw error;
    }

    if (downloadedBytes < MIN_INSTALLER_BYTES) {
      throw new Error(
        `Downloaded file is unexpectedly small (${downloadedBytes} bytes).`,
      );
    }

    if (asset.size > 0 && downloadedBytes !== asset.size) {
      throw new Error(
        `Downloaded file size mismatch (expected ${asset.size}, got ${downloadedBytes}).`,
      );
    }

    if (!verifyPeMagicHeader(partPath)) {
      throw new Error('Downloaded file is not a valid Windows executable.');
    }

    // Verify SHA-512 against latest.yml (NSIS) or attached checksum metadata if available.
    const metadataCandidates: GitHubReleaseAsset[] = [];
    if (installKind === 'nsis' && latestYmlAsset) {
      metadataCandidates.push(latestYmlAsset);
    }
    if (checksumAsset) {
      metadataCandidates.push(checksumAsset);
    }

    for (const metaAsset of metadataCandidates) {
      const metaText = await fetchTextAsset(metaAsset);
      if (!metaText) continue;
      const expected = parseExpectedSha512(metaText, asset.name);
      if (!expected) continue;

      const actual = await computeFileSha512(partPath, expected.encoding);
      const matches =
        expected.encoding === 'hex'
          ? actual.toLowerCase() === expected.digest.toLowerCase()
          : actual === expected.digest;
      if (!matches) {
        throw new Error(
          `SHA-512 verification failed against ${metaAsset.name}.`,
        );
      }
      break;
    }

    fs.renameSync(partPath, finalPath);
    return { runDir, downloadedExe: finalPath };
  } catch (error) {
    try {
      fs.rmSync(runDir, { recursive: true, force: true });
    } catch {
      // Ignore temp cleanup failure.
    }
    throw error;
  } finally {
    if (!win.isDestroyed()) {
      win.setProgressBar(-1);
      if (
        originalTitle &&
        lastProgressTag &&
        win.getTitle() === `${originalTitle} — ${lastProgressTag}`
      ) {
        win.setTitle(originalTitle);
      }
    }
  }
}

function launchUpdateHelperAndQuit(
  installKind: 'portable' | 'nsis',
  runDir: string,
  downloadedExe: string,
): void {
  const logPath = path.join(getUpdaterTempRoot(), 'update.log');
  const jobPath = path.join(runDir, 'update-job.json');

  let scriptName: string;
  let scriptContent: string;
  let jobPayload: Record<string, unknown>;

  if (installKind === 'portable') {
    const targetExe = process.env.PORTABLE_EXECUTABLE_FILE?.trim();
    if (!targetExe) {
      throw new Error('PORTABLE_EXECUTABLE_FILE is not defined.');
    }
    const targetDir = path.dirname(targetExe);
    const elevate =
      isProtectedWindowsDirectory(targetDir) || !canWriteDirectory(targetDir);

    scriptName = 'apply-portable-update.ps1';
    scriptContent = buildPortableUpdaterScript();
    jobPayload = {
      kind: 'portable',
      pid: process.pid,
      targetExe,
      downloadedExe,
      elevate,
      logPath,
      skipLaunch: false,
    };
  } else {
    const appExe = process.execPath;
    const installDir = path.dirname(appExe);
    const elevate =
      isProtectedWindowsDirectory(installDir) ||
      !canWriteDirectory(installDir);

    scriptName = 'apply-nsis-update.ps1';
    scriptContent = buildNsisUpdaterScript();
    jobPayload = {
      kind: 'nsis',
      pid: process.pid,
      appExe,
      installDir,
      downloadedExe,
      elevate,
      logPath,
      skipLaunch: false,
    };
  }

  const scriptPath = path.join(runDir, scriptName);
  fs.writeFileSync(jobPath, JSON.stringify(jobPayload, null, 2), 'utf8');
  fs.writeFileSync(scriptPath, scriptContent, 'ascii');

  // Spawn Windows PowerShell via `cmd.exe /d /c start "" /b` with `cwd: runDir`:
  // 1) Spawning `powershell.exe` directly with Node's `detached: true` sets
  //    DETACHED_PROCESS (no console host), causing PowerShell 5.1 to abort
  //    silently before executing line 1.
  // 2) Setting `cwd: runDir` uses Win32 UTF-16LE lpCurrentDirectory so the
  //    `-File .\\<scriptName>` argument stays pure ASCII (immune to Unicode,
  //    spaces, `&`, `[` in user paths) AND never holds a handle inside Portable's
  //    temporary extraction directory.
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const cmdExe = path.join(systemRoot, 'System32', 'cmd.exe');
  const psExe = path.join(
    systemRoot,
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );

  const child = spawn(
    cmdExe,
    [
      '/d',
      '/c',
      'start',
      '""',
      '/b',
      psExe,
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-WindowStyle',
      'Hidden',
      '-File',
      `.\\${scriptName}`,
    ],
    {
      cwd: runDir,
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    },
  );
  child.on('error', (error) => {
    console.error('Tempo Updater helper spawn failed:', error);
  });
  child.unref();

  app.quit();
}

export function getAutoCheckUpdatesEnabled(): boolean {
  return config.get('options.autoCheckUpdates') !== false;
}

export function setAutoCheckUpdatesEnabled(enabled: boolean): void {
  config.set('options.autoCheckUpdates', enabled);
}

export function getCurrentInstallKind(): InstallKind {
  return detectInstallKind({
    platform: process.platform,
    isPackaged: app.isPackaged,
    portableFile: process.env.PORTABLE_EXECUTABLE_FILE,
    execPath: process.execPath,
  });
}

export async function checkForUpdates(
  win: BrowserWindow,
  options: { silent: boolean },
): Promise<void> {
  const { silent } = options;
  const { lang, copy } = getUpdaterCopy();

  if (activeOperation !== null) {
    if (!silent) {
      await showMessageBoxSafe(win, {
        type: 'info',
        title: copy.checkingTitle,
        message:
          activeOperation === 'downloading'
            ? copy.alreadyDownloading
            : copy.alreadyChecking,
        buttons: [copy.btnClose],
      });
    }
    return;
  }

  activeOperation = 'checking';
  let result: Awaited<ReturnType<typeof fetchLatestRelease>>;
  try {
    result = await fetchLatestRelease();
  } catch (error) {
    activeOperation = null;
    if (!silent) {
      const errorDetail =
        error instanceof Error ? error.message : String(error);
      const response = await showMessageBoxSafe(win, {
        type: 'warning',
        title: copy.errorTitle,
        message: copy.checkErrorMessage,
        detail: errorDetail,
        buttons: [copy.btnOpenGitHub, copy.btnClose],
        defaultId: 1,
        cancelId: 1,
      });
      if (response.response === 0) {
        shell.openExternal(RELEASES_PAGE_URL).catch(console.error);
      }
    }
    return;
  }

  activeOperation = null;

  const currentVersion = normalizeVersion(app.getVersion()) ?? app.getVersion();
  const installKind = getCurrentInstallKind();
  const installLabel = copy.installLabels[installKind];

  if (result.status === 'no-release') {
    if (!silent) {
      await showMessageBoxSafe(win, {
        type: 'info',
        title: copy.upToDateTitle,
        message: copy.upToDateMessage,
        detail: copy.noReleasesDetail(currentVersion, installLabel),
        buttons: [copy.btnClose],
      });
    }
    return;
  }

  const { release } = result;
  const latestVersion =
    normalizeVersion(release.tag_name) ?? normalizeVersion(release.name);

  if (!latestVersion || !isNewerVersion(latestVersion, currentVersion)) {
    if (!silent) {
      await showMessageBoxSafe(win, {
        type: 'info',
        title: copy.upToDateTitle,
        message: copy.upToDateMessage,
        detail: copy.upToDateDetail(currentVersion, installLabel),
        buttons: [copy.btnClose],
      });
    }
    return;
  }

  const skippedVersion = config.get('options.skippedUpdateVersion');
  if (silent && skippedVersion && skippedVersion === latestVersion) {
    return;
  }

  const visible = await waitForWindowVisibleIfNeeded(win, silent);
  if (!visible) return;

  const selection = selectReleaseAssets(release.assets, installKind);
  const canAutoInstall =
    (installKind === 'portable' || installKind === 'nsis') &&
    selection.asset !== null;

  const detailLines: string[] = [
    copy.currentVersionLine(currentVersion),
    copy.newVersionLine(latestVersion),
    copy.installTypeLine(installLabel),
  ];

  if (canAutoInstall && selection.asset && selection.asset.size > 0) {
    detailLines.push(
      copy.sizeLine(formatDownloadSize(selection.asset.size, lang)),
    );
  }

  if (installKind === 'unpacked') {
    detailLines.push('', copy.unpackedHint);
  } else if (!selection.asset) {
    detailLines.push('', copy.missingAssetHint);
  }

  const notes = formatReleaseNotes(release.body);
  if (notes) {
    detailLines.push('', copy.whatsNewHeading, notes);
  }

  const releaseUrl = isAllowedDownloadUrl(release.html_url)
    ? release.html_url
    : RELEASES_PAGE_URL;

  if (!canAutoInstall || !selection.asset) {
    const promptResult = await showMessageBoxSafe(win, {
      type: 'info',
      title: copy.availableTitle,
      message: copy.availableMessage(latestVersion),
      detail: detailLines.join('\n'),
      buttons: [copy.btnOpenGitHub, copy.btnLater],
      defaultId: 0,
      cancelId: 1,
      checkboxLabel: copy.skipCheckbox(latestVersion),
      checkboxChecked: false,
    });

    if (promptResult.checkboxChecked && promptResult.response === 1) {
      config.set('options.skippedUpdateVersion', latestVersion);
    } else if (promptResult.response === 0) {
      shell.openExternal(releaseUrl).catch(console.error);
    }
    return;
  }

  const promptResult = await showMessageBoxSafe(win, {
    type: 'info',
    title: copy.availableTitle,
    message: copy.availableMessage(latestVersion),
    detail: detailLines.join('\n'),
    buttons: [copy.btnDownloadAndUpdate, copy.btnOpenGitHub, copy.btnLater],
    defaultId: 0,
    cancelId: 2,
    checkboxLabel: copy.skipCheckbox(latestVersion),
    checkboxChecked: false,
  });

  if (promptResult.response === 1) {
    shell.openExternal(releaseUrl).catch(console.error);
    return;
  }

  if (promptResult.response !== 0) {
    if (promptResult.checkboxChecked) {
      config.set('options.skippedUpdateVersion', latestVersion);
    }
    return;
  }

  // Clear skipped marker when the user actively accepts the update.
  if (skippedVersion === latestVersion) {
    config.set('options.skippedUpdateVersion', '');
  }

  activeOperation = 'downloading';
  let downloaded: { runDir: string; downloadedExe: string };
  try {
    downloaded = await downloadAndVerifyAsset(
      win,
      selection.asset,
      installKind,
      selection.latestYmlAsset,
      selection.checksumAsset,
      copy,
    );
  } catch (error) {
    activeOperation = null;
    const errorDetail = error instanceof Error ? error.message : String(error);
    const errResponse = await showMessageBoxSafe(win, {
      type: 'error',
      title: copy.errorTitle,
      message: copy.downloadErrorMessage,
      detail: errorDetail,
      buttons: [copy.btnOpenGitHub, copy.btnClose],
      defaultId: 1,
      cancelId: 1,
    });
    if (errResponse.response === 0) {
      shell.openExternal(releaseUrl).catch(console.error);
    }
    return;
  }
  activeOperation = null;

  const confirmResult = await showMessageBoxSafe(win, {
    type: 'question',
    title: copy.readyTitle,
    message: copy.readyMessage(latestVersion),
    detail:
      installKind === 'portable'
        ? copy.readyDetailPortable
        : copy.readyDetailNsis,
    buttons: [copy.btnInstallAndRestart, copy.btnCancel],
    defaultId: 0,
    cancelId: 1,
  });

  if (confirmResult.response !== 0) {
    try {
      fs.rmSync(downloaded.runDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors.
    }
    return;
  }

  try {
    launchUpdateHelperAndQuit(
      installKind,
      downloaded.runDir,
      downloaded.downloadedExe,
    );
  } catch (error) {
    const errorDetail = error instanceof Error ? error.message : String(error);
    await showMessageBoxSafe(win, {
      type: 'error',
      title: copy.errorTitle,
      message: copy.downloadErrorMessage,
      detail: errorDetail,
      buttons: [copy.btnClose],
    });
  }
}

export function setupAutoUpdater(win: BrowserWindow): void {
  if (process.platform !== 'win32' || isTesting()) {
    return;
  }

  cleanupOldUpdaterTempFiles();

  if (!app.isPackaged || !getAutoCheckUpdatesEnabled()) {
    return;
  }

  if (startupTimer) {
    clearTimeout(startupTimer);
  }

  startupTimer = setTimeout(() => {
    startupTimer = null;
    if (win.isDestroyed()) return;
    checkForUpdates(win, { silent: true }).catch((error) => {
      console.error('Tempo Updater:', error);
    });
  }, STARTUP_CHECK_DELAY_MS);

  win.once('closed', () => {
    if (startupTimer) {
      clearTimeout(startupTimer);
      startupTimer = null;
    }
  });
}
