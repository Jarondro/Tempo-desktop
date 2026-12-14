import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

import ErrorHtmlAsset from '@assets/error.html?asset';
import {
  enhanceWebRequest,
  type BetterSession,
} from '@jellybrick/electron-better-web-request';
import { deepmerge } from 'deepmerge-ts';
import {
  BrowserWindow,
  app,
  screen,
  globalShortcut,
  session,
  dialog,
  ipcMain,
  protocol,
  type BrowserWindowConstructorOptions,
} from 'electron';
import is from 'electron-is';
import unhandled from 'electron-unhandled';
import { deepEqual } from 'fast-equals';
import { allPlugins, mainPlugins } from 'virtual:plugins';

import * as config from '@/config';
import {
  loadI18n,
  resolveLanguage,
  setLanguage,
  t,
} from '@/i18n';
import {
  forceLoadMainPlugin,
  forceUnloadMainPlugin,
  getAllLoadedMainPlugins,
  loadAllMainPlugins,
} from '@/loader/main';
import musicPlayerCss from '@/music-player.css?inline';
import { defaultAuthProxyConfig } from '@/plugins/auth-proxy-adapter/config';
import { defaultInAppMenuConfig } from '@/plugins/in-app-menu/constants';
import { fileExists, injectCSS, injectCSSAsFile } from '@/plugins/utils/main';
import { restart, setupAppControls } from '@/providers/app-controls';
import {
  APP_PROTOCOL,
  handleProtocol,
  setupProtocolHandler,
} from '@/providers/protocol-handler';
import { setupSongInfo } from '@/providers/song-info';
import {
  applyWindowIcon,
  getAppIconPath,
  refreshStartupWindowIcon,
  registerWindowsShortcut,
  setActiveAppMode,
  setWindowsAppUserModelId,
} from '@/tempo-app-icon';
import {
  applyMemorySwitches,
  preconnectYouTubeMusic,
  setupMemoryManagement,
} from '@/tempo-memory';
import { isMiniMode, setupMiniMode } from '@/tempo-mini-mode';
import { setupTempoSettings } from '@/tempo-settings-main';
import {
  getSpotifyBackdropUrl,
  setupSpotifyMode,
  shouldStartInSpotifyMode,
} from '@/tempo-spotify';
import tempoThemeCss from '@/tempo-theme.css?inline';
import { LoggerPrefix } from '@/utils';
import { isTesting } from '@/utils/testing';

import type { PluginConfig } from '@/types/plugins';

const perfEnabled = process.env.TEMPO_PERF_LOG === '1';
const perfStart = perfEnabled ? performance.now() : 0;
const logPerf = (phase: string) => {
  if (perfEnabled) {
    console.log(`[TempoPerf] ${phase}: ${Math.round(performance.now() - perfStart)} ms`);
  }
};

// Catch errors and log them
unhandled({
  logger: console.error,
  showDialog: false,
});

// Prevent window being garbage collected
let mainWindow: Electron.BrowserWindow | null;

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.exit();
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'http',
    privileges: {
      standard: true,
      bypassCSP: true,
      allowServiceWorkers: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
      codeCache: true,
    },
  },
  {
    scheme: 'https',
    privileges: {
      standard: true,
      bypassCSP: true,
      allowServiceWorkers: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
      codeCache: true,
    },
  },
  { scheme: 'mailto', privileges: { standard: true } },
]);

const enabledFeatures = ['OverlayScrollbar'];
if (is.linux()) {
  // Ozone platform hint: Required for Wayland support
  app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
  enabledFeatures.push('UseOzonePlatform', 'WaylandWindowDecorations');
}
app.commandLine.appendSwitch('enable-features', enabledFeatures.join(','));

// Disable Fluent Scrollbar (for OverlayScrollbar) and heavy unused Chromium features
const disabledFeatures = ['FluentScrollbar'];
applyMemorySwitches(disabledFeatures);
let disableHardwareAcceleration = config.get(
  'options.disableHardwareAcceleration',
);

// Linux specific fixes
if (is.linux()) {
  // Stops chromium from launching its own MPRIS service
  if (await config.plugins.isEnabled('shortcuts')) {
    disabledFeatures.push('MediaSessionService');
  }

  // https://github.com/electron/electron/issues/15947
  if (await config.plugins.isEnabled('transparent-player')) {
    disableHardwareAcceleration = true;
    app.commandLine.appendSwitch('enable-transparent-visuals');
    app.commandLine.appendSwitch('enable-unsafe-swiftshader');
  }

  // Overrides WM_CLASS for X11 to correspond to icon filename
  app.setName(
    'com.github.th-ch.\u0079\u006f\u0075\u0074\u0075\u0062\u0065\u002d\u006d\u0075\u0073\u0069\u0063',
  );
  // for wayland
  app.commandLine.appendSwitch(
    'class',
    'com.github.th-ch.\u0079\u006f\u0075\u0074\u0075\u0062\u0065\u002d\u006d\u0075\u0073\u0069\u0063',
  );
}

if (disableHardwareAcceleration) {
  if (is.dev()) console.log('Disabling hardware acceleration');
  app.disableHardwareAcceleration();
}

// Apply disabled features
app.commandLine.appendSwitch('disable-features', disabledFeatures.join(','));

if (config.get('options.proxy')) {
  const authProxyEnabled = await config.plugins.isEnabled('auth-proxy-adapter');

  let proxyToUse = '';
  if (authProxyEnabled) {
    // Use proxy from Auth-Proxy-Adapter plugin
    const authProxyConfig = deepmerge(
      defaultAuthProxyConfig,
      config.get('plugins.auth-proxy-adapter') ?? {},
    ) as typeof defaultAuthProxyConfig;

    const { hostname, port } = authProxyConfig;
    proxyToUse = `socks5://${hostname}:${port}`;
  } else if (config.get('options.proxy')) {
    // Use global proxy settings
    proxyToUse = config.get('options.proxy');
  }
  console.log(LoggerPrefix, `Using proxy: ${proxyToUse}`);
  app.commandLine.appendSwitch('proxy-server', proxyToUse);
}

// Debug hotkeys (DevTools/reload) are loaded lazily after startup so startup stays lean.

function onClosed() {
  // Dereference the window
  // For multiple Windows store them in an array
  mainWindow = null;
}

ipcMain.handle('peard:get-main-plugin-names', async () =>
  Object.keys(await mainPlugins()),
);

const initHook = (win: BrowserWindow) => {
  // Lazily resolve plugin stubs on first config IPC/change so startup (especially Spotify mode)
  // never eagerly imports all YTM plugin chunks before window show / loadURL.
  let pluginStubsPromise: ReturnType<typeof allPlugins> | null = null;
  const getPluginStubs = () => {
    pluginStubsPromise ??= allPlugins();
    return pluginStubsPromise;
  };

  ipcMain.handle(
    'peard:get-config',
    async (_, id: string) => {
      const allPluginStubs = await getPluginStubs();
      return deepmerge(
        allPluginStubs[id]?.config ?? { enabled: false },
        config.get(`plugins.${id}`) ?? {},
      ) as PluginConfig;
    },
  );
  ipcMain.handle('peard:set-config', async (_, name: string, obj: object) => {
    const allPluginStubs = await getPluginStubs();
    const stub = allPluginStubs[name];
    if (!stub) return;
    config.setPartial(`plugins.${name}`, obj, stub.config);
  });

  config.watch((newValue, oldValue) => {
    getPluginStubs().then((allPluginStubs) => {
      const newPluginConfigList = (newValue?.plugins ?? {}) as Record<
        string,
        unknown
      >;
      const oldPluginConfigList = (oldValue?.plugins ?? {}) as Record<
        string,
        unknown
      >;

      Object.entries(newPluginConfigList).forEach(([id, newPluginConfig]) => {
        const stub = allPluginStubs[id];
        if (!stub) return;
        const isEqual = deepEqual(oldPluginConfigList[id], newPluginConfig);

        if (!isEqual) {
          const oldConfig = oldPluginConfigList[id] as PluginConfig;
          const pluginConfig = deepmerge(
            stub.config ?? { enabled: false },
            newPluginConfig ?? {},
          ) as PluginConfig;

          if (pluginConfig.enabled !== oldConfig?.enabled) {
            if (pluginConfig.enabled) {
              win.webContents.send('plugin:enable', id);
              ipcMain.emit('plugin:enable', id);
              forceLoadMainPlugin(id, win);
            } else {
              win.webContents.send('plugin:unload', id);
              ipcMain.emit('plugin:unload', id);
              forceUnloadMainPlugin(id, win);
            }

            if (stub.restartNeeded) {
              showNeedToRestartDialog(id);
            }
          }

          const mainPlugin = getAllLoadedMainPlugins()[id];
          if (mainPlugin) {
            if (pluginConfig.enabled && typeof mainPlugin.backend !== 'function') {
              mainPlugin.backend?.onConfigChange?.call(
                mainPlugin.backend,
                pluginConfig,
              );
            }
          }

          win.webContents.send('config-changed', id, pluginConfig);
        }
      });
    });
  });
};

const showNeedToRestartDialog = async (id: string) => {
  const plugin = (await allPlugins())[id];

  const dialogOptions: Electron.MessageBoxOptions = {
    type: 'info',
    buttons: [
      t('main.dialog.need-to-restart.buttons.restart-now'),
      t('main.dialog.need-to-restart.buttons.later'),
    ],
    title: t('main.dialog.need-to-restart.title'),
    message: t('main.dialog.need-to-restart.message', {
      pluginName: plugin?.name?.() ?? id,
    }),
    detail: t('main.dialog.need-to-restart.detail', {
      pluginName: plugin?.name?.() ?? id,
    }),
    defaultId: 0,
    cancelId: 1,
  };

  let dialogPromise: Promise<Electron.MessageBoxReturnValue>;
  if (mainWindow) {
    dialogPromise = dialog.showMessageBox(mainWindow, dialogOptions);
  } else {
    dialogPromise = dialog.showMessageBox(dialogOptions);
  }

  dialogPromise.then((dialogOutput) => {
    switch (dialogOutput.response) {
      case 0: {
        restart();
        break;
      }

      // Ignore
      default: {
        break;
      }
    }
  });
};

const themeInitializedWindows = new WeakSet<BrowserWindow>();

function initTheme(win: BrowserWindow) {
  if (themeInitializedWindows.has(win)) return;
  themeInitializedWindows.add(win);

  injectCSS(win.webContents, musicPlayerCss);
  injectCSS(win.webContents, tempoThemeCss);
  // Load user CSS
  const themes: string[] = config.get('options.themes');
  if (Array.isArray(themes)) {
    for (const cssFile of themes) {
      fileExists(
        cssFile,
        () => {
          injectCSSAsFile(win.webContents, cssFile);
        },
        () => {
          console.warn(
            LoggerPrefix,
            t('main.console.theme.css-file-not-found', { cssFile }),
          );
        },
      );
    }
  }

  win.webContents.once('did-finish-load', () => {
    if (is.dev()) {
      console.debug(LoggerPrefix, t('main.console.did-finish-load.dev-tools'));
      win.webContents.openDevTools();
    }
  });
}

let mainPluginsLoadedPromise: Promise<void> | null = null;
const ensureMainPluginsLoaded = (win: BrowserWindow) => {
  initTheme(win);
  if (!mainPluginsLoadedPromise) {
    mainPluginsLoadedPromise = loadAllMainPlugins(win).catch((err) => {
      mainPluginsLoadedPromise = null;
      console.error(err);
    });
  }
  return mainPluginsLoadedPromise;
};

let i18nReadyPromise: Promise<void> = Promise.resolve();

let menuInitPromise: Promise<void> | null = null;
const ensureMenuReady = (win: BrowserWindow) => {
  if (!menuInitPromise) {
    menuInitPromise = i18nReadyPromise
      .then(() => import('@/menu'))
      .then(({ refreshMenu }) => refreshMenu(win))
      .catch((err) => {
        menuInitPromise = null;
        console.error(err);
      });
  }
  return menuInitPromise;
};

let trayRefreshFn: (() => void) | null = null;
const ensureTrayIfEnabled = (win: BrowserWindow) => {
  if (!config.get('options.tray')) return;
  i18nReadyPromise
    .then(() => import('@/tray'))
    .then(({ setUpTray, refreshTrayIcon }) => {
      trayRefreshFn = refreshTrayIcon;
      if (!win.isDestroyed()) {
        setUpTray(app, win);
      }
    })
    .catch(console.error);
};

function createMainWindow(autoLoad = true) {
  const windowSize = config.get('window-size');
  const windowMaximized = config.get('window-maximized');
  const windowPosition: Electron.Point = config.get('window-position');
  const storedInAppMenu = config.get('plugins.in-app-menu') as
    | { enabled?: boolean }
    | undefined;
  const useInlineMenu = Boolean(
    storedInAppMenu?.enabled ?? defaultInAppMenuConfig.enabled,
  );

  const startingInSpotify = shouldStartInSpotifyMode();
  const defaultTitleBarOverlayOptions: Electron.TitleBarOverlay = {
    color: '#00000000',
    symbolColor: startingInSpotify ? '#e4e4e7' : '#ffffff',
    height: startingInSpotify ? 64 : 68,
  };

  const decorations: Partial<BrowserWindowConstructorOptions> = {
    frame: !is.macOS() && !useInlineMenu,
    titleBarOverlay: defaultTitleBarOverlayOptions,
    titleBarStyle: useInlineMenu
      ? 'hidden'
      : is.macOS()
        ? 'hiddenInset'
        : 'default',
    autoHideMenuBar: false,
  };

  // Note: on linux, for some weird reason, having these extra properties with 'frame: false' does not work
  if (is.linux() && useInlineMenu) {
    delete decorations.titleBarOverlay;
    delete decorations.titleBarStyle;
  }

  setActiveAppMode(shouldStartInSpotifyMode() ? 'spotify' : 'youtube-music');

  const electronWindowSettings: Electron.BrowserWindowConstructorOptions = {
    icon: getAppIconPath(),
    width: windowSize.width,
    height: windowSize.height,
    minWidth: 325,
    minHeight: 425,
    backgroundColor: '#131315',
    show: false,
    webPreferences: {
      contextIsolation: true,
      backgroundThrottling: true,
      spellcheck: false,
      preload: path.join(__dirname, '..', 'preload', 'preload.cjs'),
      ...(isTesting()
        ? undefined
        : {
            // Sandbox is only enabled in tests for now
            // See https://www.electronjs.org/docs/latest/tutorial/sandbox#preload-scripts
            sandbox: false,
          }),
    },
    ...decorations,
  };

  const win = new BrowserWindow(electronWindowSettings);
  logPerf('window-created');
  applyWindowIcon(win);

  initHook(win);
  setupMemoryManagement(win, { startingInSpotify });
  setupMiniMode(win, useInlineMenu);
  setupTempoSettings(win, () => ensureMenuReady(win));
  setupSpotifyMode(
    win,
    useInlineMenu,
    () => ensureMainPluginsLoaded(win),
    () => trayRefreshFn?.(),
  );
  if (!startingInSpotify) {
    initTheme(win);
  }

  if (windowPosition) {
    const { x: windowX, y: windowY } = windowPosition;
    const winSize = win.getSize();
    const display = screen.getDisplayNearestPoint(windowPosition);
    const primaryDisplay = screen.getPrimaryDisplay();

    const scaleFactor = is.windows()
      ? primaryDisplay.scaleFactor / display.scaleFactor
      : 1;
    const scaledWidth = Math.floor(windowSize.width * scaleFactor);
    const scaledHeight = Math.floor(windowSize.height * scaleFactor);

    const scaledX = windowX;
    const scaledY = windowY;

    if (
      scaledX + (scaledWidth / 2) < display.bounds.x - 8 || // Left
      scaledX + (scaledWidth / 2) > display.bounds.x + display.bounds.width || // Right
      scaledY < display.bounds.y - 8 || // Top
      scaledY + (scaledHeight / 2) > display.bounds.y + display.bounds.height // Bottom
    ) {
      // Window is offscreen
      if (is.dev()) {
        console.warn(
          LoggerPrefix,
          t('main.console.window.tried-to-render-offscreen', {
            windowSize: String(winSize),
            displaySize: JSON.stringify(display.bounds),
            position: JSON.stringify(windowPosition),
          }),
        );
      }
    } else {
      win.setSize(scaledWidth, scaledHeight);
      win.setPosition(scaledX, scaledY);
    }
  }

  win.setAlwaysOnTop(Boolean(config.get('options.alwaysOnTop')));

  const urlToLoad = shouldStartInSpotifyMode()
    ? getSpotifyBackdropUrl(useInlineMenu)
    : config.get('options.resumeOnStart')
      ? config.get('url')
      : config.defaultConfig.url;
  win.on('closed', onClosed);

  win.on('move', () => {
    if (win.isMaximized() || isMiniMode()) {
      return;
    }

    const [x, y] = win.getPosition();
    lateSave('window-position', { x, y });
  });

  let winWasMaximized: boolean;

  win.on('resize', () => {
    if (isMiniMode()) {
      return;
    }

    const [width, height] = win.getSize();
    const isMaximized = win.isMaximized();

    if (winWasMaximized !== isMaximized) {
      winWasMaximized = isMaximized;
      config.set('window-maximized', isMaximized);
    }

    if (isMaximized) {
      return;
    }

    lateSave('window-size', {
      width,
      height,
    });
  });

  const savedTimeouts: Record<string, NodeJS.Timeout | undefined> = {};

  function lateSave(
    key: string,
    value: unknown,
    fn: (key: string, value: unknown) => void = config.set,
  ) {
    if (savedTimeouts[key]) {
      clearTimeout(savedTimeouts[key]);
    }

    savedTimeouts[key] = setTimeout(() => {
      fn(key, value);
      savedTimeouts[key] = undefined;
    }, 600);
  }

  app.on('render-process-gone', (_event, _webContents, details) => {
    showUnresponsiveDialog(win, details);
  });

  removeContentSecurityPolicy();

  if (perfEnabled) {
    win.webContents.once('dom-ready', () => logPerf('dom-ready'));
    win.webContents.once('did-finish-load', () => logPerf('did-finish-load'));
    ipcMain.once('peard:player-api-loaded', () => logPerf('player-api-loaded'));
  }

  win.webContents.on('dom-ready', () => {
    if (useInlineMenu && is.windows()) {
      const currentUrl = win.webContents.getURL();
      const onSpotifyBackdrop = currentUrl.includes('spotify-backdrop.html');
      const onYouTubeMusic = currentUrl.startsWith('https://music.youtube.com');
      const baseHeight = onSpotifyBackdrop ? 64 : onYouTubeMusic ? 68 : 32;
      win.setTitleBarOverlay({
        color: '#00000000',
        symbolColor: onSpotifyBackdrop ? '#e4e4e7' : '#ffffff',
        height: onSpotifyBackdrop
          ? 64
          : Math.max(32, Math.floor(baseHeight * win.webContents.getZoomFactor())),
      });
    }
  });
  win.webContents.on('will-redirect', (event) => {
    const url = URL.parse(event.url);

    // Workarounds for regions where YTM is restricted
    if (
      url &&
      url.hostname.endsWith('\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com') &&
      url.pathname === '/premium'
    ) {
      event.preventDefault();

      win.webContents.loadURL(
        'https://accounts.google.com/ServiceLogin?ltmpl=music&service=\u0079\u006f\u0075\u0074\u0075\u0062\u0065&continue=https%3A%2F%2Fwww.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com%2Fsignin%3Faction_handle_signin%3Dtrue%26next%3Dhttps%253A%252F%252Fmusic.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com%252F',
      );
    }
  });

  // Start fetching the page BEFORE maximize()/show() so network & renderer initialization
  // overlap with Windows DWM window mapping and cold GPU process startup.
  if (autoLoad) {
    win.webContents.loadURL(urlToLoad);
    logPerf('loadURL-started');
  }

  if (config.get('options.appVisible')) {
    if (windowMaximized) {
      win.maximize();
    }
    win.show();
    refreshStartupWindowIcon(win);
    logPerf('window-shown');
  }

  return { win, urlToLoad };
}

app.once('browser-window-created', (_event, win) => {
  if (config.get('options.overrideUserAgent')) {
    // User agents are from https://developers.whatismybrowser.com/useragents/explore/
    const originalUserAgent = win.webContents.userAgent;
    const userAgents = {
      mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.6723.152 Safari/537.36',
      windows:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.6723.152 Safari/537.36',
      linux:
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.6723.152 Safari/537.36',
    };

    const updatedUserAgent = is.macOS()
      ? userAgents.mac
      : is.windows()
        ? userAgents.windows
        : userAgents.linux;

    win.webContents.userAgent = updatedUserAgent;
    app.userAgentFallback = updatedUserAgent;

    win.webContents.session.webRequest.onBeforeSendHeaders((details, cb) => {
      // This will only happen if login failed, and "retry" was pressed
      if (
        win.webContents.getURL().startsWith('https://accounts.google.com') &&
        details.url.startsWith('https://accounts.google.com')
      ) {
        details.requestHeaders['User-Agent'] = originalUserAgent;
      }

      cb({ requestHeaders: details.requestHeaders });
    });
  }

  setupSongInfo(win);
  setupAppControls();

  win.webContents.on(
    'did-fail-load',
    (
      _event,
      errorCode,
      errorDescription,
      validatedURL,
      isMainFrame,
      frameProcessId,
      frameRoutingId,
    ) => {
      const log = JSON.stringify(
        {
          error: 'did-fail-load',
          errorCode,
          errorDescription,
          validatedURL,
          isMainFrame,
          frameProcessId,
          frameRoutingId,
        },
        null,
        '\t',
      );
      if (is.dev()) {
        console.log(log);
      }

      if (
        errorCode !== -3 &&
        // Workaround for #2435
        !URL.parse(validatedURL)?.hostname?.includes('doubleclick.net')
      ) {
        // -3 is a false positive
        win.webContents.send('log', log);
        win.webContents.loadFile(ErrorHtmlAsset);
      }
    },
  );

  win.webContents.on('will-prevent-unload', (event) => {
    event.preventDefault();
  });

  const customWindowTitle = config.get('options.customWindowTitle');

  if (customWindowTitle) {
    win.on('page-title-updated', (event) => {
      event.preventDefault();
      win.setTitle(customWindowTitle);
    });
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }

  // Unregister all shortcuts.
  globalShortcut.unregisterAll();
});

app.on('activate', () => {
  // On OS X it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  if (mainWindow === null) {
    mainWindow = createMainWindow(true).win;
  } else if (!mainWindow.isVisible()) {
    mainWindow.show();
  }
});

let cachedRendererScriptPath: string | null = null;
let cachedRendererScriptUrl: string | null = null;
let cachedRendererScriptContent: string | null = null;

function resolveRendererScript() {
  if (!cachedRendererScriptPath || !cachedRendererScriptUrl) {
    const rendererPath = path.join(__dirname, '..', 'renderer');
    const html = fs.readFileSync(path.join(rendererPath, 'index.html'), 'utf-8');
    const match = html.match(/<script[^>]+src=["']([^"']+)["']/i);
    if (!match?.[1]) {
      throw new Error('Could not locate renderer script in index.html');
    }
    cachedRendererScriptPath = path.join(rendererPath, match[1]);
    cachedRendererScriptUrl = url.pathToFileURL(cachedRendererScriptPath).toString();
  }
  if (!cachedRendererScriptContent) {
    cachedRendererScriptContent =
      fs.readFileSync(cachedRendererScriptPath, 'utf-8') + ';0';
  }
  return [cachedRendererScriptUrl, cachedRendererScriptContent] as const;
}

function prewarmRendererScript() {
  if (cachedRendererScriptContent || (is.dev() && process.env.ELECTRON_RENDERER_URL)) {
    return;
  }
  const rendererPath = path.join(__dirname, '..', 'renderer');
  fs.promises
    .readFile(path.join(rendererPath, 'index.html'), 'utf-8')
    .then((html) => {
      const match = html.match(/<script[^>]+src=["']([^"']+)["']/i);
      if (!match?.[1]) return;
      const scriptPath = path.join(rendererPath, match[1]);
      cachedRendererScriptPath = scriptPath;
      cachedRendererScriptUrl = url.pathToFileURL(scriptPath).toString();
      return fs.promises.readFile(scriptPath, 'utf-8').then((src) => {
        cachedRendererScriptContent ??= src + ';0';
      });
    })
    .catch(() => {});
}

app.whenReady().then(async () => {
  logPerf('app-ready');
  const startingInSpotify = shouldStartInSpotifyMode();
  setActiveAppMode(startingInSpotify ? 'spotify' : 'youtube-music');
  setWindowsAppUserModelId();

  // Warm DNS + TCP + TLS sockets to YouTube Music & gstatic immediately before window creation,
  // and asynchronously pre-read the renderer bundle into RAM while Chromium fetches the page.
  if (!startingInSpotify) {
    preconnectYouTubeMusic();
    prewarmRendererScript();
  }

  const configuredLanguage = config.get('options.language');
  const activeLanguage = resolveLanguage(configuredLanguage || 'en');
  if (configuredLanguage !== activeLanguage) {
    config.set('options.language', activeLanguage);
  }

  // Load i18n in parallel while the window is created and starts fetching YouTube Music.
  const i18nReady = loadI18n().then(async () => {
    await setLanguage(activeLanguage);
    console.log(LoggerPrefix, t('main.console.i18n.loaded'));
  });
  i18nReadyPromise = i18nReady;

  if (config.get('options.autoResetAppCache')) {
    // Clear cache after 20s
    const clearCacheTimeout = setTimeout(() => {
      if (is.dev()) {
        console.log(
          LoggerPrefix,
          t('main.console.when-ready.clearing-cache-after-20s'),
        );
      }

      session.defaultSession.clearCache();
      clearTimeout(clearCacheTimeout);
    }, 20_000);
  }

  ipcMain.on('get-renderer-script', (event) => {
    // Inject index.html file as string using insertAdjacentHTML
    // In dev mode, get string from process.env.VITE_DEV_SERVER_URL, else use fs.readFileSync
    if (is.dev() && process.env.ELECTRON_RENDERER_URL) {
      // HACK: to make vite work with electron renderer (supports hot reload)
      event.returnValue = [
        null,
        `
        console.log('${LoggerPrefix}', 'Loading vite from dev server');
        (async () => {
          await new Promise((resolve) => {
            if (document.readyState === 'loading') {
              console.log('${LoggerPrefix}', 'Waiting for DOM to load');
              document.addEventListener('DOMContentLoaded', () => resolve(), { once: true });
            } else {
              resolve();
            }
          });
          const viteScript = document.createElement('script');
          viteScript.type = 'module';
          viteScript.src = '${process.env.ELECTRON_RENDERER_URL}/@vite/client';
          const rendererScript = document.createElement('script');
          rendererScript.type = 'module';
          rendererScript.src = '${process.env.ELECTRON_RENDERER_URL}/renderer.ts';
          document.body.appendChild(viteScript);
          document.body.appendChild(rendererScript);
        })();
        0
      `,
      ];
    } else {
      event.returnValue = [...resolveRendererScript()];
    }
  });

  // Only block loadURL on main plugins when network-level WithBlocklists adblocker is explicitly
  // enabled (default is InPlayer, which attaches in preload). Otherwise start fetching the URL
  // inside createMainWindow() BEFORE show() so network + renderer overlap with DWM show!
  const storedDoNotTrack = config.get('plugins.do-not-track') as
    | { enabled?: boolean; blocker?: string }
    | undefined;
  const needsBlockingAdblockBeforeLoad =
    !startingInSpotify &&
    storedDoNotTrack?.enabled !== false &&
    storedDoNotTrack?.blocker === 'With blocklists';

  const { win, urlToLoad } = createMainWindow(!needsBlockingAdblockBeforeLoad);
  mainWindow = win;
  setupProtocolHandler(mainWindow);

  if (needsBlockingAdblockBeforeLoad) {
    await i18nReady;
    await ensureMainPluginsLoaded(mainWindow);
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.loadURL(urlToLoad);
      logPerf('loadURL-started');
    }
  } else {
    i18nReady
      .then(() => {
        if (!startingInSpotify && mainWindow && !mainWindow.isDestroyed()) {
          return ensureMainPluginsLoaded(mainWindow);
        }
        return undefined;
      })
      .catch(console.error);
  }

  if (!mainWindow.isDestroyed()) {
    ensureTrayIfEnabled(mainWindow);
  }

  // Defer non-critical menu/debug/shortcut/login-item/updater work off the critical startup path.
  setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      ensureMenuReady(mainWindow);
    }
  }, 450);

  setTimeout(() => {
    import('electron-debug')
      .then(({ default: electronDebug }) => {
        electronDebug({ showDevTools: false });
      })
      .catch(() => {});
  }, 600);

  setTimeout(() => {
    registerWindowsShortcut();
    if (!isTesting()) {
      app.setLoginItemSettings({
        openAtLogin: config.get('options.startAtLogin'),
      });
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      import('@/tempo-updater')
        .then(({ setupAutoUpdater }) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            setupAutoUpdater(mainWindow);
          }
        })
        .catch(console.error);
    }
  }, 1500);

  app.on('second-instance', (_, commandLine) => {
    const uri = `${APP_PROTOCOL}://`;
    const protocolArgv = commandLine.find((arg) => arg.startsWith(uri));
    if (protocolArgv) {
      const lastIndex = protocolArgv.endsWith('/') ? -1 : undefined;
      const command = protocolArgv.slice(uri.length, lastIndex);
      if (is.dev()) {
        console.debug(
          LoggerPrefix,
          t('main.console.second-instance.receive-command', { command }),
        );
      }

      const splited = decodeURIComponent(command).split(' ');

      handleProtocol(splited.shift()!, ...splited);
      return;
    }

    if (!mainWindow) {
      return;
    }

    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }

    if (!mainWindow.isVisible()) {
      mainWindow.show();
    }

    mainWindow.focus();
  });

  // Optimized for Mac OS X
  if (is.macOS() && !config.get('options.appVisible')) {
    app.dock?.hide();
  }

  let forceQuit = false;
  app.on('before-quit', () => {
    forceQuit = true;
  });

  if (is.macOS() || config.get('options.tray')) {
    mainWindow.on('close', (event) => {
      // Hide the window instead of quitting (quit is available in tray options)
      if (!forceQuit) {
        event.preventDefault();
        mainWindow!.hide();
      }
    });
  }
});

function showUnresponsiveDialog(
  win: BrowserWindow,
  details: Electron.RenderProcessGoneDetails,
) {
  if (details) {
    console.error(
      LoggerPrefix,
      t('main.console.unresponsive.details', {
        error: JSON.stringify(details, null, '\t'),
      }),
    );
  }

  dialog
    .showMessageBox(win, {
      type: 'error',
      title: t('main.dialog.unresponsive.title'),
      message: t('main.dialog.unresponsive.message'),
      detail: t('main.dialog.unresponsive.detail'),
      buttons: [
        t('main.dialog.unresponsive.buttons.wait'),
        t('main.dialog.unresponsive.buttons.relaunch'),
        t('main.dialog.unresponsive.buttons.quit'),
      ],
      cancelId: 0,
    })
    .then((result) => {
      switch (result.response) {
        case 1: {
          restart();
          break;
        }

        case 2: {
          app.quit();
          break;
        }
      }
    });
}

function removeContentSecurityPolicy(
  betterSession: BetterSession = session.defaultSession as BetterSession,
) {
  // Allows defining multiple "onHeadersReceived" listeners
  // by enhancing the session.
  // Some plugins (e.g. adblocker) also define a "onHeadersReceived" listener
  enhanceWebRequest(betterSession);

  // Custom listener to tweak the content security policy
  betterSession.webRequest.onHeadersReceived((details, callback) => {
    details.responseHeaders ??= {};

    // prettier-ignore
    if (details.url.startsWith('https://')) {
      // Remove the content security policy
      delete details.responseHeaders['content-security-policy-report-only'];
      delete details.responseHeaders['Content-Security-Policy-Report-Only'];
      delete details.responseHeaders['content-security-policy'];
      delete details.responseHeaders['Content-Security-Policy'];

      if (
        !details.responseHeaders['access-control-allow-origin'] &&
        !details.responseHeaders['Access-Control-Allow-Origin']
      ) {
        details.responseHeaders['access-control-allow-origin'] = ['https://music.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com'];
      }
    }

    callback({ cancel: false, responseHeaders: details.responseHeaders });
  });

  // When multiple listeners are defined, apply them all
  betterSession.webRequest.setResolver(
    'onHeadersReceived',
    async (listeners) => {
      return listeners.reduce(
        async (accumulator, listener) => {
          const acc = await accumulator;
          if (acc.cancel) {
            return acc;
          }

          const result = await listener.apply();
          return { ...acc, ...result };
        },
        Promise.resolve({ cancel: false }),
      );
    },
  );
}
