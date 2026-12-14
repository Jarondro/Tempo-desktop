import {
  contextBridge,
  ipcRenderer,
  type IpcRendererEvent,
  webFrame,
} from 'electron';
import is from 'electron-is';

import { loadI18n, resolveLanguage, setLanguage } from '@/i18n';

import * as config from './config';
import {
  forceLoadPreloadPlugin,
  forceUnloadPreloadPlugin,
  loadAllPreloadPlugins,
} from './loader/preload';

const isBackdropPage =
  typeof location !== 'undefined' &&
  location.protocol === 'file:' &&
  location.pathname.endsWith('spotify-backdrop.html');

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

contextBridge.exposeInMainWorld('tempoMemory', {
  clearCache: () => {
    runRendererMemoryTrim();
  },
});

if (isBackdropPage) {
  contextBridge.exposeInMainWorld('tempoSpotifyControls', {
    returnToYouTubeMusic: () => ipcRenderer.send('tempo:spotify-return-ytm'),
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
}

if (!isBackdropPage) {
  // @ts-expect-error dummy
  globalThis.customElements = { define() {} };

  new MutationObserver((mutations, observer) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        const elem = node as HTMLElement;
        if (elem.tagName !== 'SCRIPT') continue;

        const script = elem as HTMLScriptElement;
        if (
          !script.getAttribute('src')?.endsWith('custom-elements-es5-adapter.js')
        )
          continue;

        script.remove();

        observer.disconnect();
        return;
      }
    }
  }).observe(document, { subtree: true, childList: true });

  // Activate preload plugins (e.g. in-player adblocker) immediately in parallel with i18n.
  loadAllPreloadPlugins().catch(console.error);
  loadI18n()
    .then(() => setLanguage(resolveLanguage(config.get('options.language'))))
    .catch(console.error);

  ipcRenderer.on('plugin:unload', async (_, id: string) => {
    await forceUnloadPreloadPlugin(id);
  });
  ipcRenderer.on('plugin:enable', async (_, id: string) => {
    await forceLoadPreloadPlugin(id);
  });

  contextBridge.exposeInMainWorld('mainConfig', config);
  contextBridge.exposeInMainWorld('electronIs', is);
  contextBridge.exposeInMainWorld('ipcRenderer', {
    on: (
      channel: string,
      listener: (event: IpcRendererEvent, ...args: unknown[]) => void,
    ) => ipcRenderer.on(channel, listener),
    off: (channel: string, listener: (...args: unknown[]) => void) =>
      ipcRenderer.off(channel, listener),
    once: (
      channel: string,
      listener: (event: IpcRendererEvent, ...args: unknown[]) => void,
    ) => ipcRenderer.once(channel, listener),
    send: (channel: string, ...args: unknown[]) =>
      ipcRenderer.send(channel, ...args),
    removeListener: (channel: string, listener: (...args: unknown[]) => void) =>
      ipcRenderer.removeListener(channel, listener),
    removeAllListeners: (channel: string) =>
      ipcRenderer.removeAllListeners(channel),
    invoke: async (channel: string, ...args: unknown[]): Promise<unknown> =>
      ipcRenderer.invoke(channel, ...args),
    sendSync: (channel: string, ...args: unknown[]): unknown =>
      ipcRenderer.sendSync(channel, ...args),
    sendToHost: (channel: string, ...args: unknown[]) =>
      ipcRenderer.sendToHost(channel, ...args),
  });
  contextBridge.exposeInMainWorld('reload', () =>
    ipcRenderer.send('peard:reload'),
  );
  contextBridge.exposeInMainWorld(
    'ELECTRON_RENDERER_URL',
    process.env.ELECTRON_RENDERER_URL,
  );

  const [path, script] = ipcRenderer.sendSync('get-renderer-script') as [
    string | null,
    string,
  ];
  let blocked = true;
  if (path) {
    webFrame.executeJavaScriptInIsolatedWorld(
      0,
      [
        {
          code: script,
          url: path,
        },
      ],
      true,
      () => (blocked = false),
    );
  } else {
    webFrame.executeJavaScript(script, true, () => (blocked = false));
  }

  // HACK: Wait for the script to be executed
  while (blocked);
}
