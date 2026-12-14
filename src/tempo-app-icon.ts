import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { app, shell, type BrowserWindow } from 'electron';
import is from 'electron-is';

import * as config from '@/config';
import { APPLICATION_NAME } from '@/i18n';
import { isTesting } from '@/utils/testing';

export const appIconChoices = [
  'auto',
  'tempo',
  'spotify',
  'youtube-music',
] as const;
export type AppIconChoice = (typeof appIconChoices)[number];
export type ActiveAppMode = 'youtube-music' | 'spotify';
export type ConcreteAppIcon = Exclude<AppIconChoice, 'auto'>;

const concreteAppIcons: readonly ConcreteAppIcon[] = [
  'tempo',
  'spotify',
  'youtube-music',
];
const baseWindowsAppId = 'local.tempo.desktop';

let currentAppMode: ActiveAppMode | null = null;
let aumidRegistrySynced = false;
const persistentIconCache = new Map<ConcreteAppIcon, string>();
const lastAppliedConcreteIcon = new WeakMap<BrowserWindow, ConcreteAppIcon>();
const taskbarRefreshState = new WeakMap<
  BrowserWindow,
  {
    gen: number;
    hidden: boolean;
    timers: ReturnType<typeof setTimeout>[];
  }
>();

function getWindowAppId(concrete: ConcreteAppIcon): string {
  if (concrete === 'youtube-music') return `${baseWindowsAppId}.ytm.v2`;
  if (concrete === 'spotify') return `${baseWindowsAppId}.spotify.v3`;
  return baseWindowsAppId;
}

function getAssetsDir() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar.unpacked', 'assets')
    : path.join(app.getAppPath(), 'assets');
}

function normalizeWinPath(targetPath: string): string {
  try {
    return fs.realpathSync.native(targetPath).toLowerCase();
  } catch {
    return path.resolve(targetPath).toLowerCase();
  }
}

let cachedTempRoots: Set<string> | null = null;
const tempPathCache = new Map<string, boolean>();

function getTempRoots(): Set<string> {
  if (!cachedTempRoots) {
    cachedTempRoots = new Set<string>([
      normalizeWinPath(os.tmpdir()),
      normalizeWinPath(app.getPath('temp')),
      normalizeWinPath(path.join(app.getPath('appData'), '..', 'Local', 'Temp')),
    ]);
  }
  return cachedTempRoots;
}

function isTemporaryPath(targetPath: string): boolean {
  const cached = tempPathCache.get(targetPath);
  if (cached !== undefined) return cached;
  const normalized = normalizeWinPath(targetPath);
  let result = false;
  for (const root of getTempRoots()) {
    const prefix = root.endsWith(path.sep) ? root : root + path.sep;
    if (normalized === root || normalized.startsWith(prefix)) {
      result = true;
      break;
    }
  }
  tempPathCache.set(targetPath, result);
  return result;
}

function getRelaunchExecutablePath(): string {
  const portableExe = process.env.PORTABLE_EXECUTABLE_FILE?.trim();
  if (portableExe && fs.existsSync(portableExe)) {
    return portableExe;
  }
  return process.execPath;
}

function getBundledAppIconPath(concrete: ConcreteAppIcon): string {
  const assets = getAssetsDir();
  return concrete === 'tempo'
    ? path.join(assets, 'generated', 'icons', 'win', 'icon.ico')
    : path.join(assets, 'app-icons', `${concrete}.ico`);
}

function ensurePersistentAppIconPath(concrete: ConcreteAppIcon): string {
  const cached = persistentIconCache.get(concrete);
  if (cached && fs.existsSync(cached)) {
    return cached;
  }

  const bundled = getBundledAppIconPath(concrete);
  if (!app.isPackaged) {
    return bundled;
  }

  // Keep a permanent copy of the .ico files in userData so Windows 11 Explorer
  // never loses the icon when Portable cleans up its %TEMP% extraction folder.
  try {
    const iconDir = path.join(app.getPath('userData'), 'app-icons');
    const versionTag = concrete === 'spotify' ? 'v3' : 'v2';
    const target = path.join(iconDir, `${concrete}-${versionTag}.ico`);
    const srcStat = fs.statSync(bundled);
    let needsCopy = true;
    try {
      const dstStat = fs.statSync(target);
      if (dstStat.size === srcStat.size && dstStat.mtimeMs >= srcStat.mtimeMs) {
        needsCopy = false;
      }
    } catch {
      // Destination file does not exist yet.
    }
    if (needsCopy) {
      fs.mkdirSync(iconDir, { recursive: true });
      fs.copyFileSync(bundled, target);
    }
    persistentIconCache.set(concrete, target);
    return target;
  } catch {
    return bundled;
  }
}

function registerWindowsAppUserModelIds(fastStartupCheck = false) {
  if (process.platform !== 'win32' || is.dev() || isTesting()) return;
  if (aumidRegistrySynced) return;

  const iconDir = path.join(app.getPath('userData'), 'app-icons');
  const markerPath = path.join(iconDir, '.aumid-registry.json');

  // On warm launches where AUMIDs are already registered, defer full icon stat/sync
  // verification to registerWindowsShortcut() off the critical startup path.
  if (fastStartupCheck && fs.existsSync(markerPath)) {
    return;
  }

  aumidRegistrySynced = true;

  const entries: Record<string, { displayName: string; iconUri: string }> = {};
  for (const concrete of concreteAppIcons) {
    const iconPath = ensurePersistentAppIconPath(concrete);
    if (!fs.existsSync(iconPath)) continue;
    entries[getWindowAppId(concrete)] = {
      displayName:
        concrete === 'spotify'
          ? `${APPLICATION_NAME} · Spotify`
          : concrete === 'youtube-music'
            ? `${APPLICATION_NAME} · YouTube Music`
            : APPLICATION_NAME,
      iconUri: iconPath,
    };
  }

  const serialized = JSON.stringify(entries);
  try {
    if (
      fs.existsSync(markerPath) &&
      fs.readFileSync(markerPath, 'utf8') === serialized
    ) {
      return;
    }
  } catch {
    // Re-register below.
  }

  // Register per-service AUMIDs under HKCU so Windows 11 Taskbar.View.dll
  // always resolves valid icons and never falls back to a blank page icon.
  const commands: string[][] = [];
  for (const [aumid, info] of Object.entries(entries)) {
    const key = `HKCU\\Software\\Classes\\AppUserModelId\\${aumid}`;
    commands.push(
      ['add', key, '/v', 'DisplayName', '/t', 'REG_SZ', '/d', info.displayName, '/f'],
      ['add', key, '/v', 'IconUri', '/t', 'REG_SZ', '/d', info.iconUri, '/f'],
      ['add', key, '/v', 'IconBackgroundColor', '/t', 'REG_SZ', '/d', '0', '/f'],
    );
  }

  let pending = commands.length;
  let failed = false;
  if (pending === 0) return;

  for (const args of commands) {
    execFile('reg.exe', args, { windowsHide: true }, (err) => {
      if (err) failed = true;
      pending -= 1;
      if (pending === 0 && !failed) {
        try {
          fs.mkdirSync(iconDir, { recursive: true });
          fs.writeFileSync(markerPath, serialized, 'utf8');
        } catch {
          // Non-fatal cache write failure.
        }
      }
    });
  }
}

export function getActiveAppMode(): ActiveAppMode {
  if (currentAppMode) return currentAppMode;
  return config.get('options.lastMode') === 'spotify'
    ? 'spotify'
    : 'youtube-music';
}

export function setActiveAppMode(mode: ActiveAppMode) {
  currentAppMode = mode;
}

export function getAppIconChoice(): AppIconChoice {
  const choice = config.get('options.appIcon');
  return appIconChoices.includes(choice) ? choice : 'auto';
}

export function resolveAppIcon(
  choice: AppIconChoice = getAppIconChoice(),
  mode: ActiveAppMode = getActiveAppMode(),
): ConcreteAppIcon {
  if (choice === 'auto') {
    return mode === 'spotify' ? 'spotify' : 'youtube-music';
  }
  return choice;
}

export function getAppIconPath(
  choice: AppIconChoice = getAppIconChoice(),
  mode: ActiveAppMode = getActiveAppMode(),
) {
  if (process.platform !== 'win32') {
    return path.join(getAssetsDir(), 'icon.png');
  }
  const concrete = resolveAppIcon(choice, mode);
  return ensurePersistentAppIconPath(concrete);
}

export function getAppIconMenuPreviewPath(choice: AppIconChoice) {
  if (choice === 'auto') {
    return path.join(getAssetsDir(), 'app-icons', 'auto.png');
  }
  return getAppIconPath(choice);
}

export function registerWindowsShortcut(
  choice: AppIconChoice = getAppIconChoice(),
  mode: ActiveAppMode = getActiveAppMode(),
) {
  if (process.platform !== 'win32') return;
  if (is.dev() || isTesting()) return;

  registerWindowsAppUserModelIds();

  const appData = app.getPath('appData');
  const shortcutPath = path.join(
    appData,
    'Microsoft',
    'Windows',
    'Start Menu',
    'Programs',
    `${APPLICATION_NAME}.lnk`,
  );

  const target = getRelaunchExecutablePath();
  if (isTemporaryPath(target)) {
    // Never write a shortcut pointing into %TEMP% (and clean up a dead one).
    try {
      const existing = shell.readShortcutLink(shortcutPath);
      if (
        existing.target &&
        isTemporaryPath(existing.target) &&
        !fs.existsSync(existing.target)
      ) {
        fs.unlinkSync(shortcutPath);
      }
    } catch {
      // Ignore if shortcut does not exist or cannot be removed.
    }
    return;
  }

  // Keep the Start Menu shortcut on the Tempo badge in 'auto' mode so its
  // base AppUserModelID ('local.tempo.desktop') never hijacks or caches over
  // the live per-service taskbar icons (.youtube-music / .spotify).
  const shortcutConcrete = resolveAppIcon(
    choice === 'auto' ? 'tempo' : choice,
    mode,
  );
  const shortcutAppId = getWindowAppId(shortcutConcrete);
  const icon = getAppIconPath(shortcutConcrete, mode);
  const normalizedTarget = normalizeWinPath(target);
  const normalizedIcon = normalizeWinPath(icon);
  try {
    const shortcut = shell.readShortcutLink(shortcutPath);
    if (
      shortcut.target &&
      normalizeWinPath(shortcut.target) === normalizedTarget &&
      shortcut.appUserModelId === shortcutAppId
    ) {
      const currentIcon = shortcut.icon ? normalizeWinPath(shortcut.icon) : '';
      if (currentIcon !== normalizedIcon || shortcut.iconIndex !== 0) {
        shell.writeShortcutLink(shortcutPath, 'update', {
          target,
          icon,
          iconIndex: 0,
        });
      }
      return;
    }
  } catch {
    // The shortcut does not exist yet.
  }
  shell.writeShortcutLink(shortcutPath, {
    target,
    cwd: path.dirname(target),
    description: APPLICATION_NAME,
    appUserModelId: shortcutAppId,
    icon,
    iconIndex: 0,
  });
}

export function setWindowsAppUserModelId() {
  if (process.platform !== 'win32') return;
  // Ensure per-service AUMIDs are registered under HKCU before window creation
  // on first launch, while skipping redundant stat/sync on warm starts.
  // Never mutate process AUMID at runtime; per-window changes go through setAppDetails.
  registerWindowsAppUserModelIds(true);
  const initialConcrete = resolveAppIcon();
  app.setAppUserModelId(getWindowAppId(initialConcrete));
}

export function initializeAppIcon() {
  if (process.platform !== 'win32') return;
  setWindowsAppUserModelId();
  registerWindowsShortcut();
}

function getRefreshState(win: BrowserWindow) {
  let state = taskbarRefreshState.get(win);
  if (!state) {
    state = { gen: 0, hidden: false, timers: [] };
    taskbarRefreshState.set(win, state);
  }
  return state;
}

function clearRefreshTimers(state: {
  timers: ReturnType<typeof setTimeout>[];
}) {
  for (const timer of state.timers) {
    clearTimeout(timer);
  }
  state.timers.length = 0;
}

export function applyWindowIcon(
  win: BrowserWindow,
  choice: AppIconChoice = getAppIconChoice(),
  mode: ActiveAppMode = getActiveAppMode(),
) {
  if (process.platform !== 'win32' || win.isDestroyed()) return;

  const concrete = resolveAppIcon(choice, mode);
  const icon = getAppIconPath(concrete, mode);
  if (!fs.existsSync(icon)) return;

  const previous = lastAppliedConcreteIcon.get(win);
  const appId = getWindowAppId(concrete);
  const relaunchExe = getRelaunchExecutablePath();
  const safeRelaunch = !isTemporaryPath(relaunchExe);
  const needsLiveTaskbarRefresh =
    previous !== undefined && previous !== concrete && win.isVisible();

  const state = getRefreshState(win);
  clearRefreshTimers(state);
  const gen = ++state.gen;

  const applyDetailsAndIcon = () => {
    if (win.isDestroyed()) return;
    win.setIcon(icon);
    win.setAppDetails({
      appId,
      appIconPath: icon,
      appIconIndex: 0,
      ...(safeRelaunch
        ? {
            relaunchCommand: `"${relaunchExe}"`,
            relaunchDisplayName: APPLICATION_NAME,
          }
        : {}),
    });
  };

  if (needsLiveTaskbarRefresh && !state.hidden) {
    // Briefly detach via ITaskbarList::DeleteTab while switching to the new
    // registered per-service AUMID + persistent .ico, then re-add with a
    // generous 160 ms settle window + 420 ms idempotent safety net so Windows 11
    // Explorer always repaints the full taskbar button and never loses it.
    state.hidden = true;
    win.setSkipTaskbar(true);
  }

  applyDetailsAndIcon();
  lastAppliedConcreteIcon.set(win, concrete);

  if (needsLiveTaskbarRefresh || state.hidden) {
    const restore = () => {
      if (win.isDestroyed() || state.gen !== gen) return;
      state.hidden = false;
      win.setSkipTaskbar(false);
      win.setIcon(icon);
    };
    state.timers.push(setTimeout(restore, 160));
    state.timers.push(setTimeout(restore, 420));
  }
}

export function refreshStartupWindowIcon(win: BrowserWindow) {
  if (process.platform !== 'win32' || win.isDestroyed()) return;

  // Re-confirm WM_SETICON once Explorer finishes mapping the initial button
  // (applyWindowIcon already applied the immediate icon before win.show()).
  setTimeout(() => {
    if (win.isDestroyed()) return;
    const latestIcon = getAppIconPath(resolveAppIcon());
    if (fs.existsSync(latestIcon)) {
      win.setIcon(latestIcon);
    }
  }, 150);
}

export function syncWindowIconForMode(
  win: BrowserWindow,
  mode: ActiveAppMode,
) {
  setActiveAppMode(mode);
  if (getAppIconChoice() === 'auto') {
    applyWindowIcon(win, 'auto', mode);
  }
}
