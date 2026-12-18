import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { app, dialog, shell, type BrowserWindow } from 'electron';

import * as config from '@/config';
import { syncWindowIconForMode } from '@/tempo-app-icon';
import { preconnectYouTubeMusic, reclaimAppMemory } from '@/tempo-memory';

const SPOTIFY_DOWNLOAD_URL = 'https://www.spotify.com/cz/download/windows/';

export interface SpotifyUiState {
  nativeAvailable: boolean;
  status: 'loading' | 'updating' | 'ready' | 'missing' | 'store' | 'error';
}

const spotifyBackdrop = `
  :root[data-tempo-spotify] body { background: #000000 !important; }
  :root[data-tempo-spotify] ytmusic-app { opacity: 0 !important; }
`;

let activeNativeRestarter: (() => void) | null = null;
let menuRefresher: (() => void) | null = null;

export function setSpotifyMenuRefresher(refresher: (() => void) | null) {
  menuRefresher = refresher;
}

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

export function getSpotifyNativeUiEnabled(): boolean {
  return config.get('options.spotifyNativeUi') ?? true;
}

export function getSpotifyAdBlockEnabled(): boolean {
  return config.get('options.spotifyAdBlock') ?? true;
}

export function getSpotifyHideUpgradeEnabled(): boolean {
  return config.get('options.spotifyHideUpgrade') ?? true;
}

export function getSpotifyAdBlockSyncRev(): number {
  const rev = config.get('options.spotifyAdBlockSyncRev');
  return typeof rev === 'number' && Number.isFinite(rev) ? rev : 0;
}

function buildSyncNativeUiArgs(nativeExe: string): string[] {
  return [
    '--sync-native-ui',
    nativeExe,
    getSpotifyNativeUiEnabled() ? '1' : '0',
    getSpotifyAdBlockEnabled() ? '1' : '0',
    getSpotifyHideUpgradeEnabled() ? '1' : '0',
    String(getSpotifyAdBlockSyncRev()),
  ];
}

function syncNativeSpotifyConfig() {
  menuRefresher?.();
  if (activeNativeRestarter) {
    activeNativeRestarter();
    return;
  }
  const nativeExe = findNativeSpotifyPath();
  if (nativeExe) {
    const hostExe = path.join(getAssetsDir(), 'spotify-host', 'SpotifyHost.exe');
    if (existsSync(hostExe)) {
      spawn(hostExe, buildSyncNativeUiArgs(nativeExe), {
        windowsHide: true,
      }).unref();
    }
  }
}

export function setSpotifyNativeUiEnabled(enabled: boolean) {
  config.set('options.spotifyNativeUi', enabled);
  syncNativeSpotifyConfig();
}

export function setSpotifyAdBlockEnabled(enabled: boolean) {
  config.set('options.spotifyAdBlock', enabled);
  config.set('options.spotifyAdBlockSyncRev', getSpotifyAdBlockSyncRev() + 1);
  syncNativeSpotifyConfig();
}

export function setSpotifyHideUpgradeEnabled(enabled: boolean) {
  config.set('options.spotifyHideUpgrade', enabled);
  config.set('options.spotifyAdBlockSyncRev', getSpotifyAdBlockSyncRev() + 1);
  syncNativeSpotifyConfig();
}

function getAssetsDir() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar.unpacked', 'assets')
    : path.join(app.getAppPath(), 'assets');
}

export function isSpotifyModeSupported() {
  return process.platform === 'win32' && process.arch === 'x64';
}

export function shouldStartInSpotifyMode() {
  return (
    isSpotifyModeSupported() && config.get('options.lastMode') === 'spotify'
  );
}

export function getSpotifyBackdropUrl(useInlineMenu: boolean) {
  const fileUrl = pathToFileURL(
    path.join(getAssetsDir(), 'spotify-backdrop.html'),
  );
  if (useInlineMenu) {
    fileUrl.searchParams.set('titlebar', '1');
  }
  return fileUrl.toString();
}

function installSpotifyButtons(icon: string) {
  let observedGuide: Element | null = null;
  let observer: MutationObserver | null = null;

  const rebindObserver = () => {
    if (!observer || !document.body) return;
    const guide = document.querySelector('ytmusic-guide-renderer');
    if (guide && guide.isConnected) {
      if (observedGuide !== guide) {
        observer.disconnect();
        observer.observe(guide, { childList: true, subtree: true });
        observedGuide = guide;
      }
    } else if (observedGuide !== document.body) {
      observer.disconnect();
      observer.observe(document.body, { childList: true, subtree: true });
      observedGuide = document.body;
    }
  };

  const addButtons = () => {
    for (const section of document.querySelectorAll(
      'ytmusic-guide-section-renderer[is-primary]',
    )) {
      if (section.querySelector(':scope > .tempo-spotify-button')) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'tempo-spotify-button';
      button.title = 'Spotify';
      const image = document.createElement('img');
      image.src = icon;
      image.alt = '';
      const label = document.createElement('span');
      label.textContent = 'Spotify';
      button.append(image, label);
      button.addEventListener('click', () => {
        window.ipcRenderer.send('tempo:show-spotify');
      });
      section.append(button);
    }
    rebindObserver();
  };
  let frame = 0;
  const scheduleAddButtons = () => {
    if (frame || document.hidden) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      addButtons();
    });
  };
  observer = new MutationObserver(scheduleAddButtons);
  addButtons();
  rebindObserver();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) scheduleAddButtons();
  });
}

export function setupSpotifyMode(
  win: BrowserWindow,
  useInlineMenu: boolean,
  onEnsureYtmReady?: () => Promise<void>,
  onRefreshTrayIcon?: () => void,
) {
  if (!isSpotifyModeSupported()) return;

  const hostDir = path.join(getAssetsDir(), 'spotify-host');
  let cachedIcon: string | null | undefined;
  const getSpotifyIconDataUrl = (): string | null => {
    if (cachedIcon !== undefined) return cachedIcon;
    try {
      cachedIcon =
        'data:image/png;base64,' +
        readFileSync(path.join(hostDir, 'spotify.png')).toString('base64');
    } catch {
      cachedIcon = null;
    }
    return cachedIcon;
  };

  const contents = win.webContents;
  const musicOrigin = 'https://music.youtube.com';
  const isMusic = (url: string) => URL.parse(url)?.origin === musicOrigin;
  const isBackdrop = (url: string) => {
    const parsed = URL.parse(url);
    return (
      parsed?.protocol === 'file:' &&
      parsed.pathname.endsWith('/spotify-backdrop.html')
    );
  };
  const hidesOnClose = Boolean(config.get('options.tray'));
  const backdropUrl = getSpotifyBackdropUrl(useInlineMenu);
  let lastMusicUrl = config.get('options.resumeOnStart')
    ? config.get('url')
    : config.defaultConfig.url;
  let spotify: ChildProcessWithoutNullStreams | undefined;
  let inSpotifyMode = false;
  let restartPending = false;
  let previousMute = false;
  let isClosing = false;
  let postReadyElectronTrimTimer: ReturnType<typeof setTimeout> | null = null;

  const clearPostReadyElectronTrim = () => {
    if (postReadyElectronTrimTimer) {
      clearTimeout(postReadyElectronTrimTimer);
      postReadyElectronTrimTimer = null;
    }
  };

  const schedulePostReadyElectronTrim = () => {
    clearPostReadyElectronTrim();
    postReadyElectronTrimTimer = setTimeout(() => {
      postReadyElectronTrimTimer = null;
      if (
        inSpotifyMode &&
        !win.isDestroyed() &&
        !contents.isDestroyed() &&
        isBackdrop(contents.getURL())
      ) {
        reclaimAppMemory(win, { clearBlinkCache: true, trimWorkingSet: true });
      }
    }, 4500);
  };

  const computeMissingStatus = (): 'store' | 'missing' =>
    isMicrosoftStoreSpotifyInstalled() ? 'store' : 'missing';

  const initialNativeAvailable = Boolean(findNativeSpotifyPath());
  let currentState: SpotifyUiState = {
    nativeAvailable: initialNativeAvailable,
    status: initialNativeAvailable ? 'loading' : computeMissingStatus(),
  };

  const broadcastState = () => {
    if (win.isDestroyed() || contents.isDestroyed()) return;
    contents.send('tempo:spotify-state', currentState);
  };

  const updateState = (patch: Partial<SpotifyUiState>) => {
    currentState = { ...currentState, ...patch };
    broadcastState();
  };

  const applyTitleBarOverlayForMode = (mode: 'spotify' | 'youtube-music') => {
    if (!useInlineMenu || process.platform !== 'win32' || win.isDestroyed()) {
      return;
    }
    try {
      const height =
        mode === 'spotify'
          ? 64
          : Math.max(32, Math.floor(68 * contents.getZoomFactor()));
      win.setTitleBarOverlay({
        color: '#00000000',
        symbolColor: mode === 'spotify' ? '#e4e4e7' : '#ffffff',
        height,
      });
    } catch {
      // Ignore if titleBarOverlay is unavailable on this window/platform.
    }
  };

  const closeCurrentHost = () => {
    if (!spotify) return;
    try {
      if (spotify.stdin.writable) {
        spotify.stdin.write('close\n');
        spotify.stdin.end();
      }
    } catch {
      // Ignore if host already exited.
    }
  };

  const syncSpotifyWindow = () => {
    if (spotify?.stdin.writable) spotify.stdin.write('focus\n');
  };
  const showSpotifyBackdrop = (visible: boolean) =>
    contents
      .executeJavaScript(
        `document.documentElement.toggleAttribute('data-tempo-spotify', ${visible}); void 0`,
      )
      .catch(() => {});
  const pauseYouTubeVideo = () =>
    contents
      .executeJavaScript(
        "document.querySelector('ytmusic-player video')?.pause(); void 0",
      )
      .catch(() => {});
  const markClosingOnQuit = () => {
    isClosing = true;
    closeCurrentHost();
  };
  app.on('before-quit', markClosingOnQuit);
  win.on('close', () => {
    // Only preserve Spotify mode on genuine close/quit, not tray-hide.
    if (!hidesOnClose) isClosing = true;
  });
  for (const event of [
    'show',
    'hide',
    'minimize',
    'restore',
    'focus',
  ] as const) {
    (win as NodeJS.EventEmitter).on(event, syncSpotifyWindow);
  }
  contents.on('focus', () => {
    if (spotify) syncSpotifyWindow();
  });

  contents.on('dom-ready', () => {
    const currentUrl = contents.getURL();
    if (isMusic(currentUrl)) {
      lastMusicUrl = currentUrl;
      contents
        .insertCSS(spotifyBackdrop, { cssOrigin: 'user' })
        .then(() => showSpotifyBackdrop(Boolean(spotify)))
        .catch(console.error);
      const icon = getSpotifyIconDataUrl();
      if (icon) {
        contents
          .executeJavaScript(
            `(${installSpotifyButtons.toString()})(${JSON.stringify(icon)})`,
          )
          .catch(console.error);
      }
      if (spotify) {
        pauseYouTubeVideo();
      }
    } else if (inSpotifyMode && isBackdrop(currentUrl)) {
      broadcastState();
      reclaimAppMemory(win, { clearBlinkCache: true, trimWorkingSet: false });
      setTimeout(() => {
        if (
          inSpotifyMode &&
          !win.isDestroyed() &&
          !contents.isDestroyed() &&
          isBackdrop(contents.getURL())
        ) {
          reclaimAppMemory(win, { clearBlinkCache: true, trimWorkingSet: true });
        }
      }, 1200);
    }
  });
  contents.on('media-started-playing', () => {
    if (inSpotifyMode) {
      pauseYouTubeVideo();
    }
  });

  const exitToYouTubeMusic = (failed: boolean) => {
    inSpotifyMode = false;
    restartPending = false;
    clearPostReadyElectronTrim();

    if (isClosing || win.isDestroyed() || contents.isDestroyed()) return;
    config.set('options.lastMode', 'youtube-music');
    syncWindowIconForMode(win, 'youtube-music');
    onRefreshTrayIcon?.();
    applyTitleBarOverlayForMode('youtube-music');
    if (!config.get('options.customWindowTitle')) {
      win.setTitle('YouTube Music');
    }
    contents.setAudioMuted(previousMute);

    const targetUrl =
      lastMusicUrl && isMusic(lastMusicUrl)
        ? lastMusicUrl
        : config.defaultConfig.url;
    if (!isMusic(contents.getURL())) {
      preconnectYouTubeMusic();
      const readyPromise = onEnsureYtmReady ? onEnsureYtmReady() : Promise.resolve();
      readyPromise
        .catch(console.error)
        .finally(() => {
          if (!isClosing && !win.isDestroyed() && !contents.isDestroyed() && !inSpotifyMode) {
            contents.loadURL(targetUrl).catch(console.error);
          }
        });
    } else {
      showSpotifyBackdrop(false);
    }

    if (failed) {
      dialog
        .showMessageBox(win, {
          type: 'error',
          message: 'Režim Spotify se nepodařilo spustit.',
          buttons: ['OK'],
        })
        .catch(console.error);
    } else if (win.isFocused()) {
      contents.focus();
    }
  };

  const startSpotify = (isInitialStartup = false) => {
    if (spotify || win.isDestroyed() || contents.isDestroyed()) return;

    const currentUrl = contents.getURL();
    if (isMusic(currentUrl)) {
      lastMusicUrl = currentUrl;
    }

    const nativeExe = findNativeSpotifyPath();
    inSpotifyMode = true;

    if (!isInitialStartup) {
      if (config.get('options.lastMode') !== 'spotify') {
        config.set('options.lastMode', 'spotify');
      }
      syncWindowIconForMode(win, 'spotify');
      onRefreshTrayIcon?.();
      applyTitleBarOverlayForMode('spotify');
    }
    if (!config.get('options.customWindowTitle')) {
      win.setTitle('Tempo Desktop · Spotify');
    }

    if (isMusic(currentUrl)) {
      previousMute = contents.isAudioMuted();
      contents.setAudioMuted(true);
      pauseYouTubeVideo();
      reclaimAppMemory(win, { clearBlinkCache: true, trimWorkingSet: false });
      contents.loadURL(backdropUrl).catch(console.error);
    } else if (!isBackdrop(currentUrl)) {
      previousMute = contents.isAudioMuted();
      contents.setAudioMuted(true);
    }

    // If classic Spotify is not installed (or only Microsoft Store Spotify is present),
    // render the clean HTML guidance card in spotify-backdrop.html without spawning SpotifyHost.
    if (!nativeExe) {
      updateState({
        nativeAvailable: false,
        status: computeMissingStatus(),
      });
      return;
    }

    updateState({
      nativeAvailable: true,
      status: 'loading',
    });

    const handle = win.getNativeWindowHandle().readBigUInt64LE().toString();
    // Integrate Tempo's window controls directly into Spotify's 64px top nav bar
    // (header = 0, integratedOverlay = 1) so no separate black strip sits above Spotify.
    const header = 0;
    const integratedOverlay = useInlineMenu ? '1' : '0';

    const hostArgs = [
      handle,
      String(header),
      nativeExe,
      getSpotifyNativeUiEnabled() ? '1' : '0',
      getSpotifyAdBlockEnabled() ? '1' : '0',
      getSpotifyHideUpgradeEnabled() ? '1' : '0',
      String(getSpotifyAdBlockSyncRev()),
      integratedOverlay,
    ];

    const child = spawn(path.join(hostDir, 'SpotifyHost.exe'), hostArgs, {
      windowsHide: true,
    });
    spotify = child;

    let stdoutBuffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (spotify !== child) return;
      stdoutBuffer += chunk;
      let newlineIdx = stdoutBuffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = stdoutBuffer.slice(0, newlineIdx).trim();
        stdoutBuffer = stdoutBuffer.slice(newlineIdx + 1);
        if (line === 'native:ready') {
          updateState({ nativeAvailable: true, status: 'ready' });
          schedulePostReadyElectronTrim();
        } else if (line === 'native:updating') {
          updateState({ nativeAvailable: true, status: 'updating' });
        } else if (line === 'native:store') {
          updateState({ nativeAvailable: false, status: 'store' });
        } else if (line === 'native:missing') {
          updateState({ nativeAvailable: false, status: 'missing' });
        } else if (line === 'native:error') {
          updateState({ status: 'error' });
        }
        newlineIdx = stdoutBuffer.indexOf('\n');
      }
    });

    child.stdin.on('error', () => {});
    child.stderr.on('data', (chunk: Buffer) =>
      console.error('Tempo Spotify:', chunk.toString().trim()),
    );

    const cleanup = (failed: boolean) => {
      if (spotify !== child) return;
      spotify = undefined;

      if (restartPending && !isClosing && !win.isDestroyed()) {
        restartPending = false;
        startSpotify();
        return;
      }
      restartPending = false;
      exitToYouTubeMusic(failed);
    };
    child.once('error', (error) => {
      console.error('Tempo Spotify:', error);
      cleanup(true);
    });
    child.once('exit', (code) => cleanup(code !== 0));
  };

  activeNativeRestarter = () => {
    if (!spotify) {
      const nativeExe = findNativeSpotifyPath();
      const hostExe = path.join(hostDir, 'SpotifyHost.exe');
      if (nativeExe && existsSync(hostExe)) {
        spawn(hostExe, buildSyncNativeUiArgs(nativeExe), {
          windowsHide: true,
        }).unref();
      }
      return;
    }
    restartPending = true;
    updateState({ status: 'loading' });
    closeCurrentHost();
  };

  contents.ipc.handle('tempo:spotify-get-state', (event) => {
    if (!event.senderFrame || !isBackdrop(event.senderFrame.url)) return null;
    const nativeAvailable = Boolean(findNativeSpotifyPath());
    if (!nativeAvailable && !spotify) {
      currentState = {
        nativeAvailable: false,
        status: computeMissingStatus(),
      };
    } else {
      currentState = {
        ...currentState,
        nativeAvailable,
      };
    }
    return currentState;
  });

  contents.ipc.on('tempo:spotify-open-download', (event) => {
    if (!event.senderFrame || !isBackdrop(event.senderFrame.url)) return;
    shell.openExternal(SPOTIFY_DOWNLOAD_URL).catch(console.error);
  });

  contents.ipc.on('tempo:spotify-retry', (event) => {
    if (!event.senderFrame || !isBackdrop(event.senderFrame.url)) return;
    if (spotify) {
      restartPending = true;
      updateState({ status: 'loading' });
      closeCurrentHost();
      return;
    }
    startSpotify();
  });

  contents.ipc.on('tempo:spotify-return-ytm', (event) => {
    if (!event.senderFrame || !isBackdrop(event.senderFrame.url)) return;
    restartPending = false;
    if (spotify) {
      closeCurrentHost();
    } else {
      exitToYouTubeMusic(false);
    }
  });

  contents.ipc.on('tempo:show-spotify', (event) => {
    if (
      inSpotifyMode ||
      spotify ||
      !event.senderFrame ||
      event.senderFrame.parent ||
      !isMusic(event.senderFrame.url)
    )
      return;
    startSpotify();
  });

  win.once('closed', () => {
    isClosing = true;
    clearPostReadyElectronTrim();
    activeNativeRestarter = null;
    app.off('before-quit', markClosingOnQuit);
    closeCurrentHost();
  });

  if (shouldStartInSpotifyMode()) {
    startSpotify(true);
  }
}
