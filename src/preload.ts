import { contextBridge, ipcRenderer, webFrame, type IpcRendererEvent } from 'electron';

const runRendererGcOnly = () => {
  // Trigger V8 GC in both isolated preload world and main page world when --expose-gc is enabled.
  const maybeGc = (globalThis as { gc?: () => void }).gc;
  if (typeof maybeGc === 'function') {
    try {
      maybeGc();
    } catch {
      // Ignore if GC is unavailable.
    }
  }
  webFrame
    .executeJavaScript('if (typeof window.gc === "function") window.gc(); void 0')
    .catch(() => {});
};

const runRendererMemoryTrim = () => {
  webFrame.clearCache();
  runRendererGcOnly();
};

ipcRenderer.on('tempo:clear-renderer-cache', () => {
  runRendererMemoryTrim();
});

ipcRenderer.on('tempo:gc-only', () => {
  runRendererGcOnly();
});

contextBridge.exposeInMainWorld('tempoSpotifyControls', {
  openDownload: () => ipcRenderer.send('tempo:spotify-open-download'),
  retry: () => ipcRenderer.send('tempo:spotify-retry'),
  getState: () => ipcRenderer.invoke('tempo:spotify-get-state'),
  onState: (listener: (state: unknown) => void) => {
    const wrapped = (_event: IpcRendererEvent, state: unknown) =>
      listener(state);
    ipcRenderer.on('tempo:spotify-state', wrapped);
    return () => ipcRenderer.off('tempo:spotify-state', wrapped);
  },
});
