import path from 'node:path';
import { app, BrowserWindow, Menu, screen, Tray, type MenuItemConstructorOptions } from 'electron';

import { layout, options, save } from './config';
import { applyMemorySwitches, setupMemoryManagement } from './tempo-memory';
import { assetsDir, setupSpotify } from './tempo-spotify';

const disabled = ['FluentScrollbar'];
applyMemorySwitches(disabled);
app.commandLine.appendSwitch('enable-features', 'OverlayScrollbar');
app.commandLine.appendSwitch('disable-features', disabled.join(','));
if (options.disableHardwareAcceleration) app.disableHardwareAcceleration();

let main: BrowserWindow | undefined;
let tray: Tray | undefined;
let quitting = false;

function show() {
  if (!main || main.isDestroyed()) return;
  if (main.isMinimized()) main.restore();
  main.show();
  main.focus();
}

function createWindow() {
  const tempoIcon = options.appIcon === 'tempo';
  const icon = tempoIcon ? path.join(assetsDir, 'generated/icons/win/icon.ico') : path.join(assetsDir, 'app-icons/spotify.ico');
  const appId = tempoIcon ? 'local.tempo.desktop' : 'local.tempo.desktop.spotify.v3';
  app.setAppUserModelId(appId);
  const position = layout.position;
  const display = position ? screen.getDisplayNearestPoint(position) : screen.getPrimaryDisplay();
  const bounds = display.workArea;
  const width = Math.min(layout.size.width, bounds.width);
  const height = Math.min(layout.size.height, bounds.height);
  const visible = position && position.x + width / 2 >= bounds.x &&
    position.x + width / 2 < bounds.x + bounds.width && position.y >= bounds.y - 8 &&
    position.y < bounds.y + bounds.height - 48;

  const win = new BrowserWindow({
    title: options.customWindowTitle || 'Tempo Desktop · Spotify',
    icon, width, height, minWidth: 325, minHeight: 425,
    ...(visible ? position : {}),
    show: false, backgroundColor: '#070709', alwaysOnTop: options.alwaysOnTop,
    frame: !layout.integrated,
    ...(layout.integrated ? {
      titleBarStyle: 'hidden' as const,
      titleBarOverlay: { color: '#00000000', symbolColor: '#e4e4e7', height: 64 },
    } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, sandbox: true, nodeIntegration: false,
      spellcheck: false, backgroundThrottling: true, partition: 'tempo-spotify',
    },
  });
  main = win;
  win.setAppDetails({ appId, appIconPath: icon, appIconIndex: 0 });
  win.on('page-title-updated', event => event.preventDefault());
  setupMemoryManagement(win);
  const player = setupSpotify(win, {
    onCheckTempoUpdate: (lang) => {
      void import('./tempo-updater.js')
        .then(m => m.checkForUpdates(win, { silent: false, langOverride: lang }))
        .catch(console.error);
    },
  });

  function refreshMenu() {
    function setting(key: 'spotifyNativeUi' | 'spotifyAdBlock' | 'spotifyHideUpgrade', label: string, enabled = true): MenuItemConstructorOptions {
      return {
        label, type: 'checkbox', checked: options[key], enabled,
        click(item) {
          options[key] = item.checked;
          if (key !== 'spotifyNativeUi') options.spotifyAdBlockSyncRev++;
          save();
          refreshMenu();
          player.restart();
        },
      };
    }
    const items: MenuItemConstructorOptions[] = [
      { label: 'Zobrazit Tempo', click: show },
      { type: 'separator' },
      setting('spotifyNativeUi', 'Vylepšené rozhraní Spotify'),
      setting('spotifyAdBlock', 'Blokovat reklamy', options.spotifyNativeUi),
      setting('spotifyHideUpgrade', 'Skrýt nabídku Premium', options.spotifyNativeUi && options.spotifyAdBlock),
      { label: 'Znovu spustit Spotify', click: player.restart },
      { type: 'separator' },
      { label: 'Vždy navrchu', type: 'checkbox', checked: options.alwaysOnTop, click(item) {
        win.setAlwaysOnTop(options.alwaysOnTop = item.checked);
        save();
      } },
      { label: 'Zkontrolovat aktualizace Tempa', click: () => {
        void import('./tempo-updater.js').then(m => m.checkForUpdates(win, { silent: false })).catch(console.error);
      } },
      { type: 'separator' },
      { label: 'Ukončit Tempo', click: () => app.quit() },
    ];
    tray?.setContextMenu(Menu.buildFromTemplate(items));
    if (!layout.integrated) win.setMenu(Menu.buildFromTemplate([{ label: 'Tempo', submenu: items }]));
  }

  if (options.tray) {
    tray = new Tray(icon);
    tray.setToolTip('Tempo Desktop · Spotify');
    tray.on('click', show);
  }
  if (tray || !layout.integrated) refreshMenu();

  function saveGeometry() {
    if (win.isMinimized() || win.isFullScreen()) return;
    layout.maximized = win.isMaximized();
    const { x, y, width, height } = win.getNormalBounds();
    layout.position = { x, y };
    layout.size = { width, height };
  }
  win.on('close', event => {
    saveGeometry();
    save();
    if (tray && !quitting) {
      event.preventDefault();
      win.hide();
    }
  });
  win.once('closed', () => {
    tray?.destroy();
    tray = undefined;
    main = undefined;
  });
  if (layout.maximized) win.maximize();
  if (options.appVisible || !tray) win.show();
  else win.hide();

  void import('./tempo-updater.js').then(m => {
    if (!win.isDestroyed()) m.setupAutoUpdater(win);
  }).catch(console.error);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('before-quit', () => { quitting = true; });
  app.on('second-instance', show);
  app.on('activate', show);
  app.on('window-all-closed', () => app.quit());
  void app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    createWindow();
  });
}
