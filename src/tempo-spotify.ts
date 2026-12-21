import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';
import { app, shell, type BrowserWindow } from 'electron';

import { layout, options } from './config';
import { reclaimAppMemory } from './tempo-memory';

const SPOTIFY_DOWNLOAD_URL = 'https://www.spotify.com/cz/download/windows/';
export const assetsDir = app.isPackaged
  ? path.join(process.resourcesPath, 'app.asar.unpacked', 'assets')
  : path.join(app.getAppPath(), 'assets');

type Status = 'loading' | 'updating' | 'ready' | 'missing' | 'store' | 'error' | 'stopped';

export function findNativeSpotifyPath(): string | null {
  if (process.platform !== 'win32') return null;
  const candidates = [
    process.env.APPDATA
      ? path.join(process.env.APPDATA, 'Spotify', 'Spotify.exe')
      : '',
    process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'Spotify', 'Spotify.exe')
      : '',
    process.env.ProgramFiles
      ? path.join(process.env.ProgramFiles, 'Spotify', 'Spotify.exe')
      : '',
    process.env['ProgramFiles(x86)']
      ? path.join(process.env['ProgramFiles(x86)'], 'Spotify', 'Spotify.exe')
      : '',
  ];
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function isMicrosoftStoreSpotifyInstalled(): boolean {
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA) return false;
  try {
    const aliasPath = path.join(
      process.env.LOCALAPPDATA,
      'Microsoft',
      'WindowsApps',
      'Spotify.exe',
    );
    if (existsSync(aliasPath)) return true;

    const packagesDir = path.join(process.env.LOCALAPPDATA, 'Packages');
    if (existsSync(packagesDir)) {
      const entries = readdirSync(packagesDir);
      if (entries.some((name) => name.startsWith('SpotifyAB.SpotifyMusic_'))) {
        return true;
      }
    }
  } catch {
    // Ignore filesystem errors.
  }
  return false;
}


export interface SpotifyHostCallbacks {
  onCheckTempoUpdate?: (lang?: 'cs' | 'en') => void;
}

export function setupSpotify(win: BrowserWindow, callbacks?: SpotifyHostCallbacks) {
  const contents = win.webContents;
  const url = pathToFileURL(path.join(assetsDir, 'spotify-backdrop.html'));
  if (layout.integrated) url.searchParams.set('titlebar', '1');
  const backdrop = url.toString();
  const hostExe = path.join(assetsDir, 'spotify-host', 'SpotifyHost.exe');

  let status: Status = 'loading';
  let host: ChildProcessWithoutNullStreams | undefined;
  let closing = false;
  let restarting = false;
  let trimTimer: NodeJS.Timeout | undefined;

  function update(next: Status) {
    if (closing || contents.isDestroyed()) return;
    status = next;
    clearTimeout(trimTimer);
    if (contents.getURL() === backdrop) contents.send('tempo:spotify-state', { status });
    if (next === 'ready') {
      trimTimer = setTimeout(() => {
        if (!closing) reclaimAppMemory(win, { clearBlinkCache: true, trimWorkingSet: true });
      }, 4500);
    }
  }

  function stopHost() {
    if (host?.stdin.writable) host.stdin.end('close\n');
  }

  function start() {
    if (host || closing || win.isDestroyed()) return;
    const exe = findNativeSpotifyPath();
    if (!exe) return update(isMicrosoftStoreSpotifyInstalled() ? 'store' : 'missing');
    if (!existsSync(hostExe)) return update('error');
    update('loading');
    const handle = win.getNativeWindowHandle().readBigUInt64LE().toString();
    const flags = [options.spotifyNativeUi, options.spotifyAdBlock, options.spotifyHideUpgrade];
    const args = [
      handle, '0', exe, ...flags.map(value => value ? '1' : '0'),
      String(options.spotifyAdBlockSyncRev), layout.integrated ? '1' : '0',
    ];
    const child = spawn(hostExe, args, { windowsHide: true });
    host = child;
    createInterface({ input: child.stdout }).on('line', line => {
      if (host !== child || closing || restarting) return;
      switch (line.trim()) {
        case 'native:ready': update('ready'); break;
        case 'native:updating': update('updating'); break;
        case 'native:store': update('store'); break;
        case 'native:missing': update('missing'); break;
        case 'native:error': update('error'); break;
        case 'tempo:check-update': callbacks?.onCheckTempoUpdate?.(); break;
        case 'tempo:check-update:cs': callbacks?.onCheckTempoUpdate?.('cs'); break;
        case 'tempo:check-update:en': callbacks?.onCheckTempoUpdate?.('en'); break;
      }
    });
    child.stdin.on('error', () => {}); // The native window can close before the pipe.
    child.stderr.on('data', chunk => console.error('Tempo Spotify:', chunk.toString().trim()));
    child.once('error', error => console.error('SpotifyHost:', error));
    child.once('close', code => {
      if (host !== child) return;
      host = undefined;
      if (closing) return;
      if (restarting) {
        restarting = false;
        start();
      } else if (status !== 'missing' && status !== 'store') {
        update(code === 0 && status === 'ready' ? 'stopped' : 'error');
      }
    });
  }

  function restart() {
    if (closing || restarting || status === 'updating') return;
    if (!host) return start();
    restarting = true;
    update('loading');
    stopHost();
  }

  function shutdown() {
    closing = true;
    clearTimeout(trimTimer);
    stopHost();
  }

  function syncFocus() {
    if (!closing && host?.stdin.writable) host.stdin.write('focus\n');
  }
  for (const event of ['show', 'hide', 'minimize', 'restore', 'focus']) {
    (win as NodeJS.EventEmitter).on(event, syncFocus);
  }
  contents.on('focus', syncFocus);
  app.once('before-quit', shutdown);
  win.once('closed', () => {
    app.off('before-quit', shutdown);
    shutdown();
  });

  // Only the local, top-level startup page may control the player.
  const allowed = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
    event.senderFrame === contents.mainFrame && event.senderFrame?.url === backdrop;
  contents.ipc.handle('tempo:spotify-get-state', event => allowed(event) ? { status } : null);
  contents.ipc.on('tempo:spotify-open-download', event => {
    if (allowed(event)) shell.openExternal(SPOTIFY_DOWNLOAD_URL).catch(console.error);
  });
  contents.ipc.on('tempo:spotify-retry', event => {
    if (allowed(event) && status !== 'ready' && status !== 'loading') restart();
  });
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', event => event.preventDefault());
  contents.on('dom-ready', () => {
    contents.send('tempo:spotify-state', { status });
    reclaimAppMemory(win, { clearBlinkCache: true });
  });

  start();
  void win.loadURL(backdrop).catch(console.error);
  return { restart };
}
