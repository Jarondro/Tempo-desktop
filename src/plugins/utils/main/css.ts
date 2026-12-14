import fs from 'node:fs';

type Unregister = () => void;

let isLoaded = false;
const setupWebContents = new WeakSet<Electron.WebContents>();

const cssToInject = new Map<
  string,
  ((unregister: Unregister) => void) | undefined
>();
const cssToInjectFile = new Map<
  string,
  ((unregister: Unregister) => void) | undefined
>();

const ensureSetup = (webContents: Electron.WebContents) => {
  if (!setupWebContents.has(webContents)) {
    setupWebContents.add(webContents);
    setupCssInjection(webContents);
  }
};

export const injectCSS = async (
  webContents: Electron.WebContents,
  css: string,
): Promise<Unregister> => {
  ensureSetup(webContents);
  if (isLoaded) {
    cssToInject.set(css, undefined);
    const key = await webContents.insertCSS(css);
    return async () => {
      cssToInject.delete(css);
      await webContents.removeInsertedCSS(key);
    };
  }

  return new Promise((resolve) => {
    cssToInject.set(css, resolve);
  });
};

export const injectCSSAsFile = async (
  webContents: Electron.WebContents,
  filepath: string,
): Promise<Unregister> => {
  ensureSetup(webContents);
  if (isLoaded) {
    cssToInjectFile.set(filepath, undefined);
    const key = await webContents.insertCSS(fs.readFileSync(filepath, 'utf-8'));
    return async () => {
      cssToInjectFile.delete(filepath);
      await webContents.removeInsertedCSS(key);
    };
  }

  return new Promise((resolve) => {
    cssToInjectFile.set(filepath, resolve);
  });
};

const setupCssInjection = (webContents: Electron.WebContents) => {
  // Inject queued CSS on dom-ready (instead of waiting for did-finish-load)
  // so YouTube Music paints styled immediately without a late full-document recalc.
  webContents.on('dom-ready', () => {
    const currentUrl = webContents.getURL();
    if (
      currentUrl.startsWith('file:') &&
      currentUrl.includes('spotify-backdrop.html')
    ) {
      return;
    }

    isLoaded = true;

    cssToInject.forEach(async (callback, css) => {
      const key = await webContents.insertCSS(css);
      const remove = async () => {
        cssToInject.delete(css);
        await webContents.removeInsertedCSS(key);
      };

      if (callback) {
        cssToInject.set(css, undefined);
        callback(remove);
      }
    });

    cssToInjectFile.forEach(async (callback, filepath) => {
      const key = await webContents.insertCSS(
        fs.readFileSync(filepath, 'utf-8'),
      );
      const remove = async () => {
        cssToInjectFile.delete(filepath);
        await webContents.removeInsertedCSS(key);
      };

      if (callback) {
        cssToInjectFile.set(filepath, undefined);
        callback(remove);
      }
    });
  });
};
