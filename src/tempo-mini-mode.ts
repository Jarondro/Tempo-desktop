import { type BrowserWindow, screen } from 'electron';
import is from 'electron-is';

import * as config from '@/config';

const MINI_WIDTH = 408;
const MINI_HEIGHT = 148;
const MINI_MARGIN = 20;
const NORMAL_MIN_WIDTH = 325;
const NORMAL_MIN_HEIGHT = 425;

let activeMiniMode = false;
let savedNormalBounds: Electron.Rectangle | null = null;
let savedMaximized = false;
let lastMiniPosition: { x: number; y: number } | null = null;
let inlineMenuEnabled = false;

export function isMiniMode(): boolean {
  return activeMiniMode;
}

function getTargetMiniBounds(win: BrowserWindow): Electron.Rectangle {
  const displays = screen.getAllDisplays();
  if (lastMiniPosition) {
    const insideAny = displays.some(({ workArea }) => {
      const cx = lastMiniPosition!.x + (MINI_WIDTH / 2);
      const cy = lastMiniPosition!.y + (MINI_HEIGHT / 2);
      return (
        cx >= workArea.x &&
        cx <= workArea.x + workArea.width &&
        cy >= workArea.y &&
        cy <= workArea.y + workArea.height
      );
    });
    if (insideAny) {
      return {
        x: lastMiniPosition.x,
        y: lastMiniPosition.y,
        width: MINI_WIDTH,
        height: MINI_HEIGHT,
      };
    }
  }

  const display = screen.getDisplayMatching(win.getBounds());
  const { workArea } = display;
  return {
    x: Math.round(workArea.x + workArea.width - MINI_WIDTH - MINI_MARGIN),
    y: Math.round(workArea.y + workArea.height - MINI_HEIGHT - MINI_MARGIN),
    width: MINI_WIDTH,
    height: MINI_HEIGHT,
  };
}

function applyOverlayHeight(win: BrowserWindow, baseHeight: number) {
  if (!inlineMenuEnabled || !is.windows() || win.isDestroyed()) return;
  try {
    win.setTitleBarOverlay({
      color: '#00000000',
      symbolColor: '#ffffff',
      height: Math.max(24, Math.floor(baseHeight * win.webContents.getZoomFactor())),
    });
  } catch {
    // Ignore if titleBarOverlay is unavailable on this platform/config.
  }
}

export function setMiniMode(win: BrowserWindow, enabled: boolean): boolean {
  if (win.isDestroyed()) return false;
  if (enabled === activeMiniMode) return activeMiniMode;

  if (enabled) {
    // Only allow mini-mode on YouTube Music (not on the Spotify backdrop page).
    if (!win.webContents.getURL().startsWith('https://music.youtube.com')) {
      return false;
    }

    savedMaximized = win.isMaximized();
    savedNormalBounds = win.getNormalBounds();

    activeMiniMode = true;
    if (win.isFullScreen()) {
      win.setFullScreen(false);
    }
    if (savedMaximized) {
      win.unmaximize();
    }

    win.setMinimumSize(MINI_WIDTH, MINI_HEIGHT);
    win.setMaximizable(false);
    win.setResizable(false);
    win.setBounds(getTargetMiniBounds(win));
    win.setAlwaysOnTop(true, 'floating');
    applyOverlayHeight(win, 28);
    win.webContents.send('tempo:mini-mode-changed', true);
    return true;
  }

  // Remember where the user dragged the compact mini-player before restoring.
  const [miniX, miniY] = win.getPosition();
  lastMiniPosition = { x: miniX, y: miniY };

  activeMiniMode = false;
  win.setResizable(true);
  win.setMaximizable(true);
  win.setMinimumSize(NORMAL_MIN_WIDTH, NORMAL_MIN_HEIGHT);
  win.setAlwaysOnTop(Boolean(config.get('options.alwaysOnTop')));

  if (savedNormalBounds) {
    win.setBounds(savedNormalBounds);
  }
  if (savedMaximized) {
    win.maximize();
  }
  applyOverlayHeight(win, 32);
  win.webContents.send('tempo:mini-mode-changed', false);
  return false;
}

export function toggleMiniMode(win: BrowserWindow): boolean {
  return setMiniMode(win, !activeMiniMode);
}

export function setupMiniMode(win: BrowserWindow, useInlineMenu: boolean) {
  inlineMenuEnabled = useInlineMenu;
  activeMiniMode = false;
  savedNormalBounds = null;
  savedMaximized = false;

  const { webContents } = win;
  const isAllowed = (event: Electron.IpcMainInvokeEvent) => {
    const frame = event.senderFrame;
    return (
      Boolean(frame) &&
      !frame!.parent &&
      URL.parse(frame!.url)?.origin === 'https://music.youtube.com'
    );
  };

  webContents.ipc.handle('tempo:get-mini-mode', (event) =>
    isAllowed(event) ? activeMiniMode : false,
  );
  webContents.ipc.handle('tempo:toggle-mini-mode', (event) =>
    isAllowed(event) ? toggleMiniMode(win) : activeMiniMode,
  );
  webContents.ipc.handle('tempo:set-mini-mode', (event, enabled: boolean) =>
    isAllowed(event) ? setMiniMode(win, Boolean(enabled)) : activeMiniMode,
  );

  win.once('closed', () => {
    activeMiniMode = false;
  });
}
