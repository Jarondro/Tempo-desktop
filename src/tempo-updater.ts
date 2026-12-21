import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  app,
  BrowserWindow,
  net,
  screen,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from 'electron';

import { options as preferences, save } from './config';
import { assetsDir } from './tempo-spotify';
import {
  buildNsisUpdaterScript,
  buildPortableUpdaterScript,
  computeFileSha512,
  detectInstallKind,
  formatDownloadSize,
  formatEta,
  formatReleaseNotes,
  formatSpeed,
  GITHUB_OWNER,
  GITHUB_REPO,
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
  type ReleaseAssetSelection,
} from './tempo-updater-core';

const APPLICATION_NAME = 'Tempo Desktop';
const STARTUP_CHECK_DELAY_MS = 5000;
const REQUEST_TIMEOUT_MS = 12_000;
const DOWNLOAD_TIMEOUT_MS = 15 * 60 * 1000;
const MIN_INSTALLER_BYTES = 1024 * 1024;
const STALE_TEMP_AGE_MS = 10 * 60 * 1000;
const UPDATER_WIDTH = 500;
const UPDATER_HEIGHT = 568;

type UpdaterPhase =
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'ready'
  | 'installing'
  | 'error';

type StepState = 'pending' | 'active' | 'done' | 'error';

interface LogEntry {
  time: string;
  text: string;
  tone?: 'info' | 'ok' | 'warn' | 'err';
}

interface UpdaterViewState {
  phase: UpdaterPhase;
  lang: 'cs' | 'en';
  headline: string;
  subtitle: string;
  currentVersion: string;
  latestVersion: string;
  installLabel: string;
  sizeText: string;
  canAutoInstall: boolean;
  percent: number;
  progressText: string;
  downloadedText: string;
  speedText: string;
  etaText: string;
  hintText: string;
  errorDetail: string;
  releaseNotes: string;
  skipLabel: string;
  steps: {
    check: StepState;
    download: StepState;
    verify: StepState;
    install: StepState;
  };
  logs: LogEntry[];
  labels: Record<string, string>;
}

interface UpdaterCopy {
  windowTitle: string;
  minimize: string;
  close: string;
  stepCheck: string;
  stepDownload: string;
  stepVerify: string;
  stepInstall: string;
  teleDownloaded: string;
  teleSpeed: string;
  teleEta: string;
  whatsNew: string;
  activityLog: string;
  btnCancel: string;
  btnClose: string;
  btnLater: string;
  btnGitHub: string;
  btnDownloadGitHub: string;
  btnDownload: string;
  btnBackground: string;
  btnCancelDownload: string;
  btnVerifying: string;
  btnInstall: string;
  btnInstalling: string;
  btnRecheck: string;
  btnRetry: string;
  checkingHeadline: string;
  checkingSub: string;
  checkingProgress: string;
  upToDateHeadline: string;
  upToDateSub: (version: string, installLabel: string) => string;
  noReleasesSub: (version: string, installLabel: string) => string;
  availableHeadline: (version: string) => string;
  availableSub: string;
  unpackedHint: string;
  missingAssetHint: string;
  skipLabel: (version: string) => string;
  downloadingHeadline: (version: string) => string;
  downloadingSub: (fileName: string) => string;
  downloadingProgress: (fileName: string) => string;
  downloadingTag: (percent: number) => string;
  verifyingHeadline: string;
  verifyingSub: string;
  verifyingPeProgress: string;
  verifyingHashProgress: (metaName: string) => string;
  readyHeadline: (version: string) => string;
  readySubPortable: string;
  readySubNsis: string;
  readyProgress: string;
  installingHeadline: string;
  installingSubPortable: string;
  installingSubNsis: string;
  installingProgress: string;
  errorCheckHeadline: string;
  errorCheckSub: string;
  errorDownloadHeadline: string;
  errorDownloadSub: string;
  installLabels: Record<InstallKind, string>;
  logConnectApi: (repo: string) => string;
  logNoRelease: string;
  logUpToDate: (latest: string, current: string) => string;
  logFoundRelease: (version: string, file: string, size: string) => string;
  logFoundReleaseNoAsset: (version: string) => string;
  logDownloadStart: (file: string) => string;
  logDownloadDone: (size: string) => string;
  logDownloadCancelled: string;
  logVerifyPe: string;
  logVerifyPeOk: string;
  logVerifyHash: (meta: string) => string;
  logVerifyHashOk: (meta: string) => string;
  logVerifyNoHash: string;
  logReady: string;
  logLaunchHelper: string;
  logError: (msg: string) => string;
}

function getUpdaterCopy(langOverride?: 'cs' | 'en'): { lang: 'cs' | 'en'; copy: UpdaterCopy } {
  const lang: 'cs' | 'en' =
    langOverride ?? ((preferences.language || app.getLocale()).startsWith('cs') ? 'cs' : 'en');
  if (lang === 'cs') {
    return {
      lang,
      copy: {
        windowTitle: `${APPLICATION_NAME} · Aktualizace`,
        minimize: 'Minimalizovat',
        close: 'Zavřít',
        stepCheck: 'Kontrola',
        stepDownload: 'Stažení',
        stepVerify: 'Ověření',
        stepInstall: 'Instalace',
        teleDownloaded: 'Staženo',
        teleSpeed: 'Rychlost',
        teleEta: 'Zbývá',
        whatsNew: 'Co je nového',
        activityLog: 'Průběh',
        btnCancel: 'Zrušit',
        btnClose: 'Zavřít',
        btnLater: 'Později',
        btnGitHub: 'GitHub ↗',
        btnDownloadGitHub: 'Stáhnout z GitHubu ↗',
        btnDownload: 'Stáhnout a aktualizovat',
        btnBackground: 'Skrýt na pozadí',
        btnCancelDownload: 'Zrušit stahování',
        btnVerifying: 'Ověřuji integritu…',
        btnInstall: 'Aktualizovat a restartovat',
        btnInstalling: 'Spouštím instalaci…',
        btnRecheck: 'Zkontrolovat znovu',
        btnRetry: 'Zkusit znovu',
        checkingHeadline: 'Kontroluji aktualizace…',
        checkingSub: 'Připojuji se k GitHub Releases a zjišťuji nejnovější verzi.',
        checkingProgress: 'Dotaz na GitHub Releases API…',
        upToDateHeadline: `${APPLICATION_NAME} je aktuální`,
        upToDateSub: (version, installLabel) =>
          `Používáš nejnovější vydání v${version} (${installLabel}).`,
        noReleasesSub: (version, installLabel) =>
          `Používáš verzi v${version} (${installLabel}). Na GitHubu zatím není zveřejněná žádná novější verze.`,
        availableHeadline: (version) => `Je dostupná nová verze v${version}`,
        availableSub: 'Aktualizaci můžeš stáhnout a nainstalovat jedním kliknutím přímo odtud.',
        unpackedHint:
          'Používáš rozbalenou verzi aplikace — automatické přepsání funguje u instalátoru (Setup) a Portable verze. Novou verzi si můžeš stáhnout na GitHubu.',
        missingAssetHint:
          'V tomto vydání na GitHubu nebyl nalezen odpovídající balíček pro tento typ instalace. Otevři GitHub Releases a stáhni ho ručně.',
        skipLabel: (version) => `Přeskočit verzi v${version}`,
        downloadingHeadline: (version) => `Stahuji verzi v${version}…`,
        downloadingSub: (fileName) => `Stahování balíčku ${fileName} ze serverů GitHub.`,
        downloadingProgress: (fileName) => `Stahuji ${fileName}…`,
        downloadingTag: (percent) => `Stahování aktualizace ${percent} %`,
        verifyingHeadline: 'Ověřuji bezpečnost balíčku…',
        verifyingSub: 'Kontroluji velikost, hlavičku spustitelného souboru a kontrolní součet SHA-512.',
        verifyingPeProgress: 'Kontrola velikosti a Windows PE hlavičky…',
        verifyingHashProgress: (metaName) => `Počítám a ověřuji SHA-512 proti ${metaName}…`,
        readyHeadline: (version) => `Verze v${version} je připravena`,
        readySubPortable:
          'Balíček byl stažen a ověřen. Po kliknutí se Tempo zavře, automaticky vymění portable soubor a znovu se spustí.',
        readySubNsis:
          'Balíček byl stažen a ověřen. Po kliknutí se Tempo zavře, tiše nainstaluje novou verzi a znovu se spustí.',
        readyProgress: 'Ověření dokončeno — připraveno k instalaci',
        installingHeadline: 'Instaluji aktualizaci…',
        installingSubPortable:
          'Zavírám Tempo Desktop, nahrazuji portable soubor novou verzí a za chvíli aplikaci znovu spustím.',
        installingSubNsis:
          'Zavírám Tempo Desktop, spouštím tichou instalaci nové verze a za chvíli aplikaci znovu spustím.',
        installingProgress: 'Předávám řízení instalačnímu pomocníkovi…',
        errorCheckHeadline: 'Kontrola aktualizací selhala',
        errorCheckSub: 'Nepodařilo se spojit s GitHub Releases. Zkontroluj připojení nebo zkus kontrolu znovu.',
        errorDownloadHeadline: 'Aktualizaci se nepodařilo dokončit',
        errorDownloadSub: 'Během stahování nebo ověřování balíčku došlo k chybě.',
        installLabels: {
          portable: 'Portable',
          nsis: 'Instalace (Setup)',
          unpacked: 'Rozbalená verze',
        },
        logConnectApi: (repo) => `Připojuji se k api.github.com/repos/${repo}/releases/latest…`,
        logNoRelease: 'Na GitHubu zatím nebylo nalezeno zveřejněné vydání.',
        logUpToDate: (latest, current) => `Nejnovější vydání na GitHubu je v${latest} (aktuální v${current}).`,
        logFoundRelease: (version, file, size) =>
          `Nalezena verze v${version} — balíček ${file}${size ? ` (${size})` : ''}.`,
        logFoundReleaseNoAsset: (version) =>
          `Nalezena verze v${version} (bez automatického balíčku pro tento režim).`,
        logDownloadStart: (file) => `Zahajuji stahování ${file}…`,
        logDownloadDone: (size) => `Stahování dokončeno (${size}).`,
        logDownloadCancelled: 'Stahování bylo zrušeno uživatelem.',
        logVerifyPe: 'Kontroluji velikost souboru a Windows PE hlavičku…',
        logVerifyPeOk: 'Velikost i Windows PE hlavička jsou v pořádku.',
        logVerifyHash: (meta) => `Ověřuji SHA-512 kontrolní součet podle ${meta}…`,
        logVerifyHashOk: (meta) => `SHA-512 ověřeno proti ${meta} — integrita v pořádku.`,
        logVerifyNoHash: 'Vydání neobsahuje SHA-512 soubor — základní kontrola prošla.',
        logReady: 'Aktualizace je připravena k instalaci a restartu.',
        logLaunchHelper: 'Spouštím instalační pomocník a ukončuji Tempo Desktop…',
        logError: (msg) => `Chyba: ${msg}`,
      },
    };
  }

  return {
    lang,
    copy: {
      windowTitle: `${APPLICATION_NAME} · Updates`,
      minimize: 'Minimize',
      close: 'Close',
      stepCheck: 'Check',
      stepDownload: 'Download',
      stepVerify: 'Verify',
      stepInstall: 'Install',
      teleDownloaded: 'Downloaded',
      teleSpeed: 'Speed',
      teleEta: 'Remaining',
      whatsNew: "What's new",
      activityLog: 'Activity',
      btnCancel: 'Cancel',
      btnClose: 'Close',
      btnLater: 'Later',
      btnGitHub: 'GitHub ↗',
      btnDownloadGitHub: 'Download on GitHub ↗',
      btnDownload: 'Download & Update',
      btnBackground: 'Hide to background',
      btnCancelDownload: 'Cancel download',
      btnVerifying: 'Verifying…',
      btnInstall: 'Update & Restart',
      btnInstalling: 'Installing…',
      btnRecheck: 'Check again',
      btnRetry: 'Try again',
      checkingHeadline: 'Checking for updates…',
      checkingSub: 'Connecting to GitHub Releases to check for the latest build.',
      checkingProgress: 'Querying GitHub Releases API…',
      upToDateHeadline: `${APPLICATION_NAME} is up to date`,
      upToDateSub: (version, installLabel) =>
        `You are running the latest version v${version} (${installLabel}).`,
      noReleasesSub: (version, installLabel) =>
        `You are running version v${version} (${installLabel}). No newer release is published on GitHub yet.`,
      availableHeadline: (version) => `Version v${version} is available`,
      availableSub: 'You can download, verify, and install the update right from here.',
      unpackedHint:
        'You are running an unpacked build — automatic updates work with the Setup installer and Portable builds. Download the new version from GitHub.',
      missingAssetHint:
        'No matching Windows package was found in this GitHub release. Open GitHub Releases to download it manually.',
      skipLabel: (version) => `Skip version v${version}`,
      downloadingHeadline: (version) => `Downloading v${version}…`,
      downloadingSub: (fileName) => `Downloading ${fileName} from GitHub Releases.`,
      downloadingProgress: (fileName) => `Downloading ${fileName}…`,
      downloadingTag: (percent) => `Downloading update ${percent}%`,
      verifyingHeadline: 'Verifying package integrity…',
      verifyingSub: 'Checking file size, Windows executable header, and SHA-512 digest.',
      verifyingPeProgress: 'Checking file size and Windows PE header…',
      verifyingHashProgress: (metaName) => `Verifying SHA-512 digest against ${metaName}…`,
      readyHeadline: (version) => `Version v${version} is ready`,
      readySubPortable:
        'Package downloaded and verified. Tempo will close, swap the portable executable, and relaunch automatically.',
      readySubNsis:
        'Package downloaded and verified. Tempo will close, install the update silently, and relaunch automatically.',
      readyProgress: 'Verification passed — ready to install',
      installingHeadline: 'Installing update…',
      installingSubPortable:
        'Closing Tempo Desktop, replacing the portable executable, and relaunching shortly.',
      installingSubNsis:
        'Closing Tempo Desktop, running the silent installer, and relaunching shortly.',
      installingProgress: 'Handing off to the update helper…',
      errorCheckHeadline: 'Update check failed',
      errorCheckSub: 'Could not reach GitHub Releases. Check your connection or try again.',
      errorDownloadHeadline: 'Update could not be completed',
      errorDownloadSub: 'An error occurred while downloading or verifying the package.',
      installLabels: {
        portable: 'Portable',
        nsis: 'Installed (Setup)',
        unpacked: 'Unpacked build',
      },
      logConnectApi: (repo) => `Connecting to api.github.com/repos/${repo}/releases/latest…`,
      logNoRelease: 'No published release found on GitHub yet.',
      logUpToDate: (latest, current) => `Latest GitHub release is v${latest} (current v${current}).`,
      logFoundRelease: (version, file, size) =>
        `Found v${version} — package ${file}${size ? ` (${size})` : ''}.`,
      logFoundReleaseNoAsset: (version) =>
        `Found v${version} (no auto-update package for this install type).`,
      logDownloadStart: (file) => `Starting download of ${file}…`,
      logDownloadDone: (size) => `Download finished (${size}).`,
      logDownloadCancelled: 'Download cancelled by user.',
      logVerifyPe: 'Checking file size and Windows PE header…',
      logVerifyPeOk: 'File size and Windows PE header passed.',
      logVerifyHash: (meta) => `Verifying SHA-512 checksum against ${meta}…`,
      logVerifyHashOk: (meta) => `SHA-512 verified against ${meta} — package intact.`,
      logVerifyNoHash: 'Release has no SHA-512 manifest — basic validation passed.',
      logReady: 'Update verified and ready to install.',
      logLaunchHelper: 'Launching update helper and quitting Tempo Desktop…',
      logError: (msg) => `Error: ${msg}`,
    },
  };
}

function formatLogTime(): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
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

function getRequestHeaders(): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json',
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

async function fetchLatestRelease(
  signal?: AbortSignal,
): Promise<{ status: 'ok'; release: GitHubRelease } | { status: 'no-release' }> {
  const timeoutSignal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const response = await net.fetch(RELEASES_API_URL, {
    headers: getRequestHeaders(),
    signal: combined,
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

// Live updater session state
let mainWindowRef: BrowserWindow | null = null;
let updaterWin: BrowserWindow | null = null;
let startupTimer: ReturnType<typeof setTimeout> | null = null;
let activeOperation: 'checking' | 'downloading' | 'verifying' | 'installing' | null = null;
let activeAbort: AbortController | null = null;
let activeLangOverride: 'cs' | 'en' | undefined;
let activeRelease: GitHubRelease | null = null;
let activeLatestVersion = '';
let activeInstallKind: InstallKind = 'unpacked';
let activeSelection: ReleaseAssetSelection | null = null;
let activeDownloaded: { runDir: string; downloadedExe: string } | null = null;
let activeReleaseUrl = RELEASES_PAGE_URL;
let activityLogs: LogEntry[] = [];
let viewState: UpdaterViewState | null = null;

function buildStaticLabels(copy: UpdaterCopy): Record<string, string> {
  return {
    windowTitle: copy.windowTitle,
    minimize: copy.minimize,
    close: copy.close,
    stepCheck: copy.stepCheck,
    stepDownload: copy.stepDownload,
    stepVerify: copy.stepVerify,
    stepInstall: copy.stepInstall,
    teleDownloaded: copy.teleDownloaded,
    teleSpeed: copy.teleSpeed,
    teleEta: copy.teleEta,
    whatsNew: copy.whatsNew,
    activityLog: copy.activityLog,
    btnCancel: copy.btnCancel,
    btnClose: copy.btnClose,
    btnLater: copy.btnLater,
    btnGitHub: copy.btnGitHub,
    btnDownloadGitHub: copy.btnDownloadGitHub,
    btnDownload: copy.btnDownload,
    btnBackground: copy.btnBackground,
    btnCancelDownload: copy.btnCancelDownload,
    btnVerifying: copy.btnVerifying,
    btnInstall: copy.btnInstall,
    btnInstalling: copy.btnInstalling,
    btnRecheck: copy.btnRecheck,
    btnRetry: copy.btnRetry,
  };
}

function pushLog(text: string, tone: LogEntry['tone'] = 'info'): void {
  activityLogs = [...activityLogs.slice(-24), { time: formatLogTime(), text, tone }];
  if (viewState) {
    viewState = { ...viewState, logs: activityLogs };
    broadcastState();
  }
}

function setState(patch: Partial<UpdaterViewState>): void {
  const { lang, copy } = getUpdaterCopy(activeLangOverride);
  const currentVersion = normalizeVersion(app.getVersion()) ?? app.getVersion();
  const base: UpdaterViewState = viewState ?? {
    phase: 'checking',
    lang,
    headline: copy.checkingHeadline,
    subtitle: copy.checkingSub,
    currentVersion,
    latestVersion: '',
    installLabel: copy.installLabels[activeInstallKind],
    sizeText: '',
    canAutoInstall: false,
    percent: 0,
    progressText: copy.checkingProgress,
    downloadedText: '—',
    speedText: '—',
    etaText: '—',
    hintText: '',
    errorDetail: '',
    releaseNotes: '',
    skipLabel: '',
    steps: { check: 'active', download: 'pending', verify: 'pending', install: 'pending' },
    logs: activityLogs,
    labels: buildStaticLabels(copy),
  };
  viewState = {
    ...base,
    ...patch,
    lang,
    labels: buildStaticLabels(copy),
    logs: activityLogs,
  };
  broadcastState();
}

function broadcastState(): void {
  if (!viewState || !updaterWin || updaterWin.isDestroyed()) return;
  try {
    updaterWin.webContents.send('tempo:updater-state', viewState);
  } catch {
    // Ignore transient send failures during close.
  }
}

function cleanupPendingDownload(): void {
  const dl = activeDownloaded;
  activeDownloaded = null;
  if (!dl) return;
  try {
    fs.rmSync(dl.runDir, { recursive: true, force: true });
  } catch {
    // Ignore cleanup errors.
  }
}

function resolveUpdaterBounds(parentWin: BrowserWindow | null): { x: number; y: number } | undefined {
  try {
    if (parentWin && !parentWin.isDestroyed()) {
      const parentBounds = parentWin.getBounds();
      const work = screen.getDisplayMatching(parentBounds).workArea;
      const x = Math.round(parentBounds.x + (parentBounds.width - UPDATER_WIDTH) / 2);
      const y = Math.round(parentBounds.y + (parentBounds.height - UPDATER_HEIGHT) / 2);
      return {
        x: Math.max(work.x + 12, Math.min(x, work.x + work.width - UPDATER_WIDTH - 12)),
        y: Math.max(work.y + 12, Math.min(y, work.y + work.height - UPDATER_HEIGHT - 12)),
      };
    }
  } catch {
    // Fall back to default center.
  }
  return undefined;
}

function openOrFocusUpdaterWindow(parentWin: BrowserWindow | null): BrowserWindow {
  if (updaterWin && !updaterWin.isDestroyed()) {
    if (updaterWin.isMinimized()) updaterWin.restore();
    updaterWin.show();
    updaterWin.focus();
    broadcastState();
    return updaterWin;
  }

  const pos = resolveUpdaterBounds(parentWin);
  const tempoIcon = preferences.appIcon === 'tempo';
  const icon = tempoIcon
    ? path.join(assetsDir, 'generated/icons/win/icon.ico')
    : path.join(assetsDir, 'app-icons/spotify.ico');
  const htmlPath = path.join(assetsDir, 'tempo-updater.html');
  const pageUrl = pathToFileURL(htmlPath).toString();

  const child = new BrowserWindow({
    title: getUpdaterCopy(activeLangOverride).copy.windowTitle,
    icon,
    width: UPDATER_WIDTH,
    height: UPDATER_HEIGHT,
    ...(pos ?? { center: true }),
    parent: parentWin && !parentWin.isDestroyed() ? parentWin : undefined,
    modal: false,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: true,
    fullscreenable: false,
    show: false,
    backgroundColor: '#0b0c10',
    webPreferences: {
      preload: path.join(__dirname, 'updater-preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  updaterWin = child;
  const wc = child.webContents;
  const isAllowedSender = (ev: IpcMainEvent | IpcMainInvokeEvent) =>
    ev.senderFrame === wc.mainFrame && ev.senderFrame?.url === pageUrl;

  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (ev) => ev.preventDefault());

  wc.ipc.handle('tempo:updater-get-state', (ev) => (isAllowedSender(ev) ? viewState : null));
  wc.ipc.on('tempo:updater-action', (ev, action: unknown, payload: unknown) => {
    if (!isAllowedSender(ev) || typeof action !== 'string') return;
    handleUpdaterUiAction(action, payload);
  });

  child.once('ready-to-show', () => {
    if (!child.isDestroyed()) {
      child.show();
      child.focus();
      broadcastState();
    }
  });

  wc.on('dom-ready', () => {
    broadcastState();
  });

  child.on('closed', () => {
    if (updaterWin === child) {
      updaterWin = null;
    }
    if (activeOperation === 'checking') {
      activeAbort?.abort();
    }
    if (activeOperation === null && activeDownloaded) {
      cleanupPendingDownload();
    }
  });

  void child.loadURL(pageUrl).catch(console.error);
  return child;
}

function closeUpdaterWindow(): void {
  if (updaterWin && !updaterWin.isDestroyed()) {
    updaterWin.close();
  }
}

function showAvailableState(cancelledMsg?: string): void {
  const { lang, copy } = getUpdaterCopy(activeLangOverride);
  const currentVersion = normalizeVersion(app.getVersion()) ?? app.getVersion();
  const asset = activeSelection?.asset ?? null;
  const canAutoInstall =
    (activeInstallKind === 'portable' || activeInstallKind === 'nsis') && asset !== null;
  const sizeText = asset && asset.size > 0 ? formatDownloadSize(asset.size, lang) : '';
  let hintText = cancelledMsg || '';
  if (!hintText) {
    if (activeInstallKind === 'unpacked') hintText = copy.unpackedHint;
    else if (!asset) hintText = copy.missingAssetHint;
  }

  setState({
    phase: 'available',
    headline: copy.availableHeadline(activeLatestVersion),
    subtitle: copy.availableSub,
    currentVersion,
    latestVersion: activeLatestVersion,
    installLabel: copy.installLabels[activeInstallKind],
    sizeText,
    canAutoInstall,
    percent: 0,
    progressText: '',
    downloadedText: '—',
    speedText: '—',
    etaText: '—',
    hintText,
    errorDetail: '',
    releaseNotes: formatReleaseNotes(activeRelease?.body, 1400),
    skipLabel: copy.skipLabel(activeLatestVersion),
    steps: { check: 'done', download: 'pending', verify: 'pending', install: 'pending' },
  });
}

async function startDownloadFlow(): Promise<void> {
  if (activeOperation !== null) return;
  const win = mainWindowRef;
  const asset = activeSelection?.asset ?? null;
  if (!asset || (activeInstallKind !== 'portable' && activeInstallKind !== 'nsis')) {
    shell.openExternal(activeReleaseUrl).catch(console.error);
    return;
  }

  if (!isAllowedDownloadUrl(asset.browser_download_url)) {
    const { copy } = getUpdaterCopy(activeLangOverride);
    const msg = 'Blocked download URL outside GitHub release hosts.';
    pushLog(copy.logError(msg), 'err');
    setState({
      phase: 'error',
      headline: copy.errorDownloadHeadline,
      subtitle: copy.errorDownloadSub,
      errorDetail: msg,
      steps: { check: 'done', download: 'error', verify: 'pending', install: 'pending' },
    });
    return;
  }

  cleanupPendingDownload();
  if (activeLatestVersion && preferences.skippedUpdateVersion === activeLatestVersion) {
    preferences.skippedUpdateVersion = '';
    save();
  }

  const { lang, copy } = getUpdaterCopy(activeLangOverride);
  activeOperation = 'downloading';
  const abort = new AbortController();
  activeAbort = abort;

  const tempRoot = getUpdaterTempRoot();
  const runDir = path.join(tempRoot, `run-${Date.now()}`);
  fs.mkdirSync(runDir, { recursive: true });

  const safeFileName = path.basename(asset.name).replace(/[<>:"/\\|?*]/g, '_');
  const partPath = path.join(runDir, `${safeFileName}.part`);
  const finalPath = path.join(runDir, safeFileName);
  const totalLabelInit = asset.size > 0 ? formatDownloadSize(asset.size, lang) : '';

  pushLog(copy.logDownloadStart(asset.name), 'info');
  setState({
    phase: 'downloading',
    headline: copy.downloadingHeadline(activeLatestVersion),
    subtitle: copy.downloadingSub(asset.name),
    percent: 1,
    progressText: copy.downloadingProgress(asset.name),
    downloadedText: totalLabelInit ? `0 MB / ${totalLabelInit}` : '0 MB',
    speedText: '—',
    etaText: '—',
    hintText: '',
    errorDetail: '',
    steps: { check: 'done', download: 'active', verify: 'pending', install: 'pending' },
  });

  const setTaskbarProgress = (ratio: number) => {
    if (win && !win.isDestroyed()) win.setProgressBar(ratio);
    if (updaterWin && !updaterWin.isDestroyed()) updaterWin.setProgressBar(ratio);
  };

  try {
    setTaskbarProgress(0.02);

    const timeoutSignal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
    const response = await net.fetch(asset.browser_download_url, {
      headers: {
        'User-Agent': `Tempo-Desktop/${app.getVersion()}`,
      },
      signal: AbortSignal.any([abort.signal, timeoutSignal]),
    });

    if (!response.ok || !response.body) {
      throw new Error(`Download failed with HTTP ${response.status}`);
    }

    const headerLength = Number(response.headers.get('content-length') ?? 0);
    const totalBytes =
      Number.isFinite(headerLength) && headerLength > 0 ? headerLength : asset.size;

    const writer = fs.createWriteStream(partPath);
    const reader = response.body.getReader();
    let downloadedBytes = 0;
    let lastSampleMs = Date.now();
    let lastSampleBytes = 0;
    let emaSpeed = 0;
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
        if (now - lastUiUpdateMs >= 120) {
          const dtSec = Math.max(0.05, (now - lastSampleMs) / 1000);
          const instantSpeed = (downloadedBytes - lastSampleBytes) / dtSec;
          emaSpeed = emaSpeed > 0 ? emaSpeed * 0.65 + instantSpeed * 0.35 : instantSpeed;
          lastSampleMs = now;
          lastSampleBytes = downloadedBytes;
          lastUiUpdateMs = now;

          const ratio = totalBytes > 0 ? Math.max(0.01, Math.min(1, downloadedBytes / totalBytes)) : 0.05;
          const pct = Math.min(99, Math.max(1, Math.round(ratio * 100)));
          const dlText = totalBytes > 0
            ? `${formatDownloadSize(downloadedBytes, lang)} / ${formatDownloadSize(totalBytes, lang)}`
            : formatDownloadSize(downloadedBytes, lang);
          const remainingBytes = Math.max(0, totalBytes - downloadedBytes);
          const etaSec = emaSpeed > 0 && totalBytes > 0 ? remainingBytes / emaSpeed : 0;

          setTaskbarProgress(ratio);
          setState({
            percent: pct,
            downloadedText: dlText,
            speedText: formatSpeed(emaSpeed, lang),
            etaText: formatEta(etaSec, lang),
          });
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

    const doneSizeText = formatDownloadSize(downloadedBytes, lang);
    pushLog(copy.logDownloadDone(doneSizeText), 'ok');

    // Phase 3: Verification (size, PE header, SHA-512)
    activeOperation = 'verifying';
    setTaskbarProgress(2); // indeterminate pulse on Windows taskbar
    pushLog(copy.logVerifyPe, 'info');
    setState({
      phase: 'verifying',
      headline: copy.verifyingHeadline,
      subtitle: copy.verifyingSub,
      percent: 100,
      progressText: copy.verifyingPeProgress,
      downloadedText: doneSizeText,
      speedText: formatSpeed(emaSpeed, lang),
      etaText: '0 s',
      steps: { check: 'done', download: 'done', verify: 'active', install: 'pending' },
    });

    if (downloadedBytes < MIN_INSTALLER_BYTES) {
      throw new Error(`Downloaded file is unexpectedly small (${downloadedBytes} bytes).`);
    }
    if (asset.size > 0 && downloadedBytes !== asset.size) {
      throw new Error(`Downloaded file size mismatch (expected ${asset.size}, got ${downloadedBytes}).`);
    }
    if (!verifyPeMagicHeader(partPath)) {
      throw new Error('Downloaded file is not a valid Windows executable.');
    }
    pushLog(copy.logVerifyPeOk, 'ok');

    const metadataCandidates: GitHubReleaseAsset[] = [];
    if (activeInstallKind === 'nsis' && activeSelection?.latestYmlAsset) {
      metadataCandidates.push(activeSelection.latestYmlAsset);
    }
    if (activeSelection?.checksumAsset) {
      metadataCandidates.push(activeSelection.checksumAsset);
    }

    let verifiedByMeta = false;
    for (const metaAsset of metadataCandidates) {
      setState({ progressText: copy.verifyingHashProgress(metaAsset.name) });
      pushLog(copy.logVerifyHash(metaAsset.name), 'info');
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
        throw new Error(`SHA-512 verification failed against ${metaAsset.name}.`);
      }
      verifiedByMeta = true;
      pushLog(copy.logVerifyHashOk(metaAsset.name), 'ok');
      break;
    }

    if (!verifiedByMeta) {
      pushLog(copy.logVerifyNoHash, 'warn');
    }

    fs.renameSync(partPath, finalPath);
    activeDownloaded = { runDir, downloadedExe: finalPath };
    activeOperation = null;
    activeAbort = null;
    setTaskbarProgress(-1);

    pushLog(copy.logReady, 'ok');
    setState({
      phase: 'ready',
      headline: copy.readyHeadline(activeLatestVersion),
      subtitle:
        activeInstallKind === 'portable' ? copy.readySubPortable : copy.readySubNsis,
      percent: 100,
      progressText: copy.readyProgress,
      downloadedText: doneSizeText,
      etaText: '—',
      steps: { check: 'done', download: 'done', verify: 'done', install: 'active' },
    });

    // Bring window to front if user hid it to background during download
    openOrFocusUpdaterWindow(mainWindowRef);
  } catch (error) {
    try {
      fs.rmSync(runDir, { recursive: true, force: true });
    } catch {
      // Ignore temp cleanup failure.
    }
    const wasVerify = activeOperation === 'verifying';
    activeOperation = null;
    activeAbort = null;
    setTaskbarProgress(-1);

    if (abort.signal.aborted) {
      pushLog(copy.logDownloadCancelled, 'warn');
      showAvailableState(copy.logDownloadCancelled);
      return;
    }

    const detail = error instanceof Error ? error.message : String(error);
    pushLog(copy.logError(detail), 'err');
    setState({
      phase: 'error',
      headline: copy.errorDownloadHeadline,
      subtitle: copy.errorDownloadSub,
      errorDetail: detail,
      steps: {
        check: 'done',
        download: wasVerify ? 'done' : 'error',
        verify: wasVerify ? 'error' : 'pending',
        install: 'pending',
      },
    });
    openOrFocusUpdaterWindow(mainWindowRef);
  }
}

function startInstallFlow(): void {
  if (activeOperation !== null) return;
  if (!activeDownloaded || (activeInstallKind !== 'portable' && activeInstallKind !== 'nsis')) {
    return;
  }
  const { copy } = getUpdaterCopy(activeLangOverride);
  const downloaded = activeDownloaded;
  activeDownloaded = null;
  activeOperation = 'installing';

  pushLog(copy.logLaunchHelper, 'info');
  setState({
    phase: 'installing',
    headline: copy.installingHeadline,
    subtitle:
      activeInstallKind === 'portable'
        ? copy.installingSubPortable
        : copy.installingSubNsis,
    percent: 100,
    progressText: copy.installingProgress,
    steps: { check: 'done', download: 'done', verify: 'done', install: 'active' },
  });

  // Brief pause so the user clearly sees the final handoff state before quitting.
  setTimeout(() => {
    try {
      launchUpdateHelperAndQuit(
        activeInstallKind as 'portable' | 'nsis',
        downloaded.runDir,
        downloaded.downloadedExe,
      );
    } catch (error) {
      activeOperation = null;
      const detail = error instanceof Error ? error.message : String(error);
      pushLog(copy.logError(detail), 'err');
      setState({
        phase: 'error',
        headline: copy.errorDownloadHeadline,
        subtitle: copy.errorDownloadSub,
        errorDetail: detail,
        steps: { check: 'done', download: 'done', verify: 'done', install: 'error' },
      });
    }
  }, 450);
}

function handleUpdaterUiAction(action: string, payload: unknown): void {
  switch (action) {
    case 'minimize':
      if (updaterWin && !updaterWin.isDestroyed()) updaterWin.minimize();
      break;
    case 'close':
      if (activeOperation === 'checking') {
        activeAbort?.abort();
      }
      if (activeOperation === 'downloading') {
        if (updaterWin && !updaterWin.isDestroyed()) updaterWin.minimize();
        return;
      }
      if (activeOperation === 'verifying' || activeOperation === 'installing') return;
      cleanupPendingDownload();
      closeUpdaterWindow();
      break;
    case 'dismiss': {
      const skip =
        typeof payload === 'object' &&
        payload !== null &&
        (payload as { skip?: boolean }).skip === true;
      if (skip && activeLatestVersion) {
        preferences.skippedUpdateVersion = activeLatestVersion;
        save();
      }
      cleanupPendingDownload();
      closeUpdaterWindow();
      break;
    }
    case 'open-github':
      shell.openExternal(activeReleaseUrl).catch(console.error);
      break;
    case 'start-download':
      void startDownloadFlow();
      break;
    case 'cancel-download':
      if (activeOperation === 'downloading') {
        activeAbort?.abort();
      }
      break;
    case 'install-now':
      startInstallFlow();
      break;
    case 'recheck':
      if (mainWindowRef && !mainWindowRef.isDestroyed()) {
        void checkForUpdates(mainWindowRef, { silent: false, langOverride: activeLangOverride });
      }
      break;
  }
}

export function getAutoCheckUpdatesEnabled(): boolean {
  return preferences.autoCheckUpdates !== false;
}

export function setAutoCheckUpdatesEnabled(enabled: boolean): void {
  preferences.autoCheckUpdates = enabled;
  save();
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
  options: { silent: boolean; langOverride?: 'cs' | 'en' },
): Promise<void> {
  const { silent, langOverride } = options;
  mainWindowRef = win;
  if (langOverride) activeLangOverride = langOverride;
  const { lang, copy } = getUpdaterCopy(activeLangOverride);

  if (activeOperation !== null) {
    if (!silent) {
      openOrFocusUpdaterWindow(win);
    }
    return;
  }

  activeOperation = 'checking';
  activeInstallKind = getCurrentInstallKind();
  const currentVersion = normalizeVersion(app.getVersion()) ?? app.getVersion();
  const installLabel = copy.installLabels[activeInstallKind];
  const abort = new AbortController();
  activeAbort = abort;

  activityLogs = [];
  activeRelease = null;
  activeLatestVersion = '';
  activeSelection = null;
  activeReleaseUrl = RELEASES_PAGE_URL;
  cleanupPendingDownload();

  setState({
    phase: 'checking',
    headline: copy.checkingHeadline,
    subtitle: copy.checkingSub,
    currentVersion,
    latestVersion: '',
    installLabel,
    sizeText: '',
    canAutoInstall: false,
    percent: 0,
    progressText: copy.checkingProgress,
    downloadedText: '—',
    speedText: '—',
    etaText: '—',
    hintText: '',
    errorDetail: '',
    releaseNotes: '',
    skipLabel: '',
    steps: { check: 'active', download: 'pending', verify: 'pending', install: 'pending' },
  });
  pushLog(copy.logConnectApi(`${GITHUB_OWNER}/${GITHUB_REPO}`), 'info');

  if (!silent) {
    openOrFocusUpdaterWindow(win);
  }

  let result: Awaited<ReturnType<typeof fetchLatestRelease>>;
  try {
    result = await fetchLatestRelease(abort.signal);
  } catch (error) {
    activeOperation = null;
    activeAbort = null;
    if (abort.signal.aborted) return;

    const detail = error instanceof Error ? error.message : String(error);
    pushLog(copy.logError(detail), 'err');
    setState({
      phase: 'error',
      headline: copy.errorCheckHeadline,
      subtitle: copy.errorCheckSub,
      errorDetail: detail,
      steps: { check: 'error', download: 'pending', verify: 'pending', install: 'pending' },
    });
    return;
  }

  activeOperation = null;
  activeAbort = null;

  if (result.status === 'no-release') {
    pushLog(copy.logNoRelease, 'info');
    setState({
      phase: 'up-to-date',
      headline: copy.upToDateHeadline,
      subtitle: copy.noReleasesSub(currentVersion, installLabel),
      steps: { check: 'done', download: 'pending', verify: 'pending', install: 'pending' },
    });
    return;
  }

  const { release } = result;
  const latestVersion =
    normalizeVersion(release.tag_name) ?? normalizeVersion(release.name);

  if (!latestVersion || !isNewerVersion(latestVersion, currentVersion)) {
    pushLog(copy.logUpToDate(latestVersion || currentVersion, currentVersion), 'ok');
    setState({
      phase: 'up-to-date',
      headline: copy.upToDateHeadline,
      subtitle: copy.upToDateSub(currentVersion, installLabel),
      steps: { check: 'done', download: 'pending', verify: 'pending', install: 'pending' },
    });
    return;
  }

  const skippedVersion = preferences.skippedUpdateVersion;
  if (silent && skippedVersion && skippedVersion === latestVersion) {
    return;
  }

  const visible = await waitForWindowVisibleIfNeeded(win, silent);
  if (!visible) return;

  activeRelease = release;
  activeLatestVersion = latestVersion;
  activeSelection = selectReleaseAssets(release.assets, activeInstallKind);
  activeReleaseUrl = isAllowedDownloadUrl(release.html_url)
    ? release.html_url
    : RELEASES_PAGE_URL;

  const matchedAsset = activeSelection.asset;
  if (matchedAsset) {
    const sizeStr = matchedAsset.size > 0 ? formatDownloadSize(matchedAsset.size, lang) : '';
    pushLog(copy.logFoundRelease(latestVersion, matchedAsset.name, sizeStr), 'ok');
  } else {
    pushLog(copy.logFoundReleaseNoAsset(latestVersion), 'warn');
  }

  showAvailableState();
  openOrFocusUpdaterWindow(win);
}

export function setupAutoUpdater(win: BrowserWindow): void {
  mainWindowRef = win;
  if (process.platform !== 'win32') {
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
    if (updaterWin && !updaterWin.isDestroyed()) {
      updaterWin.destroy();
      updaterWin = null;
    }
  });
}
