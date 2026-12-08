import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

import { app, session, type BrowserWindow } from 'electron';

const PERIODIC_TRIM_MS = 3 * 60 * 1000;
const HIDDEN_TRIM_DELAY_MS = 2500;
const STARTUP_SETTLE_TRIM_DELAY_MS = 8500;
const MIN_WORKING_SET_TRIM_GAP_MS = 5000;

let lastWorkingSetTrimAt = 0;
let workingSetTrimInFlight = false;

/**
 * Apply safe Chromium & V8 command-line switches before app ready to keep memory
 * compact without starving the compositor tile budget or breaking GPU rendering.
 */
export function applyMemorySwitches(disabledFeatures: string[]) {
  // Music players do not need WebGL/3D pipelines; keep standard GPU rasterization
  // and Chromium's default GPU tile memory policy so scrolling and artwork never glitch.
  // IMPORTANT: Do NOT set process-per-site or renderer-process-limit in Electron —
  // forcing BrowserWindow to share a process with music.youtube.com's Service Worker
  // breaks Electron's preload binding.startupData initialization.
  app.commandLine.appendSwitch('disable-webgl');
  app.commandLine.appendSwitch('disable-webgl2');
  app.commandLine.appendSwitch('disable-3d-apis');

  // Bound memory-mapped HTTP & media stream cache growth during long sessions
  // while keeping generous room for album thumbnails and V8 disk code caches.
  app.commandLine.appendSwitch('disk-cache-size', String(64 * 1024 * 1024));
  app.commandLine.appendSwitch('media-cache-size', String(32 * 1024 * 1024));

  // Keep V8 old-space compact (still >6x YouTube Music's active JS heap) while
  // exposing explicit GC for post-startup and hidden/minimized reclamation.
  app.commandLine.appendSwitch(
    'js-flags',
    '--max-old-space-size=256 --expose-gc',
  );

  // Disable unused Chrome background services and telemetry overhead.
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('disable-component-update');
  app.commandLine.appendSwitch('disable-default-apps');
  app.commandLine.appendSwitch('disable-sync');
  app.commandLine.appendSwitch('disable-translate');
  app.commandLine.appendSwitch('no-pings');

  // Disable BackForwardCache (holds full old pages in RAM), SkiaGraphite (heavy
  // D3D12/Dawn GPU heap on Windows), WebGPU, and unused Chrome features.
  disabledFeatures.push(
    'BackForwardCache',
    'Prerender2',
    'SpeculativeServiceWorkerWarmUp',
    'BrowsingTopics',
    'InterestFeedV2',
    'PrivacySandboxAdsAPIsOverride',
    'MediaRouter',
    'Translate',
    'OptimizationHints',
    'AutofillServerCommunication',
    'SkiaGraphite',
    'WebGPU',
  );
}

function triggerGlobalGc() {
  const maybeGc = (globalThis as { gc?: () => void }).gc;
  if (typeof maybeGc === 'function') {
    try {
      maybeGc();
    } catch {
      // Ignore if GC is unavailable.
    }
  }
}

function resolveSpotifyHostHelper(): string | null {
  if (process.platform !== 'win32') return null;
  const assetsDir = app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar.unpacked', 'assets')
    : path.join(app.getAppPath(), 'assets');
  const hostExe = path.join(assetsDir, 'spotify-host', 'SpotifyHost.exe');
  return existsSync(hostExe) ? hostExe : null;
}

/**
 * Ask Windows Virtual Memory Manager (via EmptyWorkingSet) to move cold one-time
 * startup/idle pages of Tempo's Electron processes to the in-RAM Standby List.
 * Active audio service threads are skipped so playback never experiences jitter.
 */
export function trimElectronWorkingSet(options?: { skipAudioService?: boolean }) {
  if (process.platform !== 'win32' || workingSetTrimInFlight) return;
  const now = Date.now();
  if (now - lastWorkingSetTrimAt < MIN_WORKING_SET_TRIM_GAP_MS) return;

  const hostExe = resolveSpotifyHostHelper();
  if (!hostExe) return;

  const skipAudio = options?.skipAudioService !== false;
  const pids: number[] = [];
  for (const metric of app.getAppMetrics()) {
    if (
      skipAudio &&
      (metric.serviceName === 'audio.mojom.AudioService' ||
        metric.name === 'Audio Service')
    ) {
      continue;
    }
    if (typeof metric.pid === 'number' && metric.pid > 0) {
      pids.push(metric.pid);
    }
  }
  if (pids.length === 0) return;

  lastWorkingSetTrimAt = now;
  workingSetTrimInFlight = true;
  try {
    const child = spawn(hostExe, ['--trim-pids', pids.join(',')], {
      windowsHide: true,
      stdio: 'ignore',
    });
    const clearFlag = () => {
      workingSetTrimInFlight = false;
    };
    child.once('exit', clearFlag);
    child.once('error', clearFlag);
    child.unref();
  } catch {
    workingSetTrimInFlight = false;
  }
}

export interface ReclaimMemoryOptions {
  clearBlinkCache?: boolean;
  trimWorkingSet?: boolean;
}

function isSpotifyBackdropUrl(url: string): boolean {
  return url.startsWith('file:') && url.includes('spotify-backdrop.html');
}

/**
 * Trigger safe, non-destructive memory reclamation for V8 heap, DNS cache,
 * optional Blink decoded cache (only when hidden or on the Spotify backdrop),
 * and optional Windows working-set cold-page trim.
 */
export function reclaimAppMemory(
  win: BrowserWindow,
  options?: ReclaimMemoryOptions,
) {
  if (win.isDestroyed() || win.webContents.isDestroyed()) return;

  const windowHidden = win.isMinimized() || !win.isVisible();
  const onBackdrop = isSpotifyBackdropUrl(win.webContents.getURL());
  const shouldClearBlink =
    options?.clearBlinkCache ?? (windowHidden || onBackdrop);
  const shouldTrimWorkingSet = options?.trimWorkingSet ?? windowHidden;

  try {
    win.webContents.send(
      shouldClearBlink ? 'tempo:clear-renderer-cache' : 'tempo:gc-only',
    );
  } catch {
    // Ignore transient teardown races.
  }

  session.defaultSession.clearHostResolverCache().catch(() => {});
  triggerGlobalGc();

  if (shouldTrimWorkingSet) {
    setTimeout(() => {
      trimElectronWorkingSet({ skipAudioService: true });
    }, 180);
  }
}

export function setupMemoryManagement(win: BrowserWindow) {
  let hiddenTimer: ReturnType<typeof setTimeout> | null = null;
  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  let initialSettleDone = false;

  const clearHiddenTimer = () => {
    if (hiddenTimer) {
      clearTimeout(hiddenTimer);
      hiddenTimer = null;
    }
  };

  const clearSettleTimer = () => {
    if (settleTimer) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
  };

  const scheduleHiddenTrim = () => {
    clearHiddenTimer();
    hiddenTimer = setTimeout(() => {
      hiddenTimer = null;
      if (!win.isDestroyed() && (win.isMinimized() || !win.isVisible())) {
        reclaimAppMemory(win, {
          clearBlinkCache: true,
          trimWorkingSet: true,
        });
      }
    }, HIDDEN_TRIM_DELAY_MS);
  };

  const onMinimizeOrHide = () => scheduleHiddenTrim();
  const onShowOrRestore = () => clearHiddenTimer();

  win.on('minimize', onMinimizeOrHide);
  win.on('hide', onMinimizeOrHide);
  win.on('restore', onShowOrRestore);
  win.on('show', onShowOrRestore);

  // Once the initial YouTube Music load finishes and cold startup allocations settle,
  // run a single V8 GC + cold working-set trim WITHOUT purging Blink's decoded image cache.
  win.webContents.on('did-finish-load', () => {
    if (initialSettleDone || win.isDestroyed()) return;
    if (isSpotifyBackdropUrl(win.webContents.getURL())) return;
    initialSettleDone = true;
    clearSettleTimer();
    settleTimer = setTimeout(() => {
      settleTimer = null;
      if (!win.isDestroyed()) {
        const isHidden = win.isMinimized() || !win.isVisible();
        reclaimAppMemory(win, {
          clearBlinkCache: isHidden,
          trimWorkingSet: true,
        });
      }
    }, STARTUP_SETTLE_TRIM_DELAY_MS);
  });

  const periodicTimer = setInterval(() => {
    // Never purge Blink decoded image caches while the user is actively viewing the window.
    if (!win.isDestroyed() && (win.isMinimized() || !win.isVisible())) {
      reclaimAppMemory(win, {
        clearBlinkCache: true,
        trimWorkingSet: true,
      });
    }
  }, PERIODIC_TRIM_MS);

  win.once('closed', () => {
    clearHiddenTimer();
    clearSettleTimer();
    clearInterval(periodicTimer);
  });
}
