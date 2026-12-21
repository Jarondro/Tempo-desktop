import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

const defaults = {
  tray: false, appVisible: true, alwaysOnTop: false, startAtLogin: false,
  disableHardwareAcceleration: false, appIcon: 'auto', language: '',
  autoCheckUpdates: true, skippedUpdateVersion: '', customWindowTitle: '',
  spotifyNativeUi: true, spotifyAdBlock: true, spotifyHideUpgrade: true,
  spotifyAdBlockSyncRev: 0,
};

export const options = { ...defaults };
export const layout = {
  size: { width: 1100, height: 550 },
  position: undefined as Electron.Point | undefined,
  maximized: false,
  integrated: true,
};

const directory = app.getPath('userData');
const file = path.join(directory, 'spotify-desktop.json');

// Import only supported settings. Leave the existing profile and its data intact.
try {
  const saved = JSON.parse(fs.readFileSync(fs.existsSync(file) ? file : path.join(directory, 'config.json'), 'utf8').replace(/^\uFEFF/, ''));
  for (const key of Object.keys(defaults) as (keyof typeof defaults)[]) {
    const value = saved.options?.[key];
    if (typeof value === typeof defaults[key]) Object.assign(options, { [key]: value });
  }
  if (!['auto', 'tempo', 'spotify'].includes(options.appIcon)) options.appIcon = 'auto';
  const size = saved['window-size'];
  const pos = saved['window-position'];
  if (Number.isInteger(size?.width) && Number.isInteger(size?.height) && size.width > 0 && size.height > 0)
    layout.size = { width: size.width, height: size.height };
  if (Number.isInteger(pos?.x) && Number.isInteger(pos?.y) && (pos.x !== -1 || pos.y !== -1))
    layout.position = { x: pos.x, y: pos.y };
  layout.maximized = saved['window-maximized'] === true;
  layout.integrated = (saved.integrated ?? saved.plugins?.['in-app-menu']?.enabled) !== false;
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('Tempo settings:', error);
}

export function save() {
  const data = {
    options, integrated: layout.integrated, 'window-size': layout.size,
    'window-position': layout.position, 'window-maximized': layout.maximized,
  };
  try {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2));
    fs.renameSync(file + '.tmp', file);
  } catch (error) {
    console.error('Tempo settings:', error);
  }
}
