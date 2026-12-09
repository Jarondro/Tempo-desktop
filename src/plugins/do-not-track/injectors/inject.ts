/*
 * Source: https://addons.mozilla.org/en-US/firefox/addon/adblock-for-youtube/
 * https://robwu.nl/crxviewer/?crx=https%3A%2F%2Faddons.mozilla.org%2Fen-US%2Ffirefox%2Faddon%2Fadblock-for-youtube%2F
 *
 * Parts of this code is derived from set-constant.js:
 * https://github.com/gorhill/uBlock/blob/5de0ce975753b7565759ac40983d31978d1f84ca/assets/resources/scriptlets.js#L704
 */

import type { ContextBridge } from 'electron';

interface PrunableResponse {
  playerAds?: unknown;
  adPlacements?: unknown;
  adSlots?: unknown;
  playerResponse?: PrunableResponse;
  ytInitialPlayerResponse?: PrunableResponse;
  [key: string]: unknown;
}

interface MainWorldWindow extends Window {
  __tempoAdblockActive?: boolean;
  __tempoAdblockInstalled?: boolean;
  _pruner?: (o: unknown) => unknown;
  ytInitialPlayerResponse?: unknown;
  playerResponse?: unknown;
}

let injected = false;

export const isInjected = (): boolean => injected;

export const inject = (_contextBridge?: ContextBridge): void => {
  injected = true;
};

function installInMainWorld() {
  const win = window as unknown as MainWorldWindow;
  win.__tempoAdblockActive = true;
  if (win.__tempoAdblockInstalled) return;
  win.__tempoAdblockInstalled = true;

  // Run ad-field pruning directly in-place inside the page's main world.
  // Exposing a pruner across Electron's contextBridge forces two synchronous
  // structured-clone copies of every multi-megabyte JSON.parse / response.json
  // payload on artist, album, and browse pages.
  function prune<T>(value: T): T {
    if (
      !win.__tempoAdblockActive ||
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value)
    ) {
      return value;
    }

    const obj = value as PrunableResponse;
    if (
      'playerAds' in obj ||
      'adPlacements' in obj ||
      'adSlots' in obj
    ) {
      if (!Object.isFrozen(obj)) {
        delete obj.playerAds;
        delete obj.adPlacements;
        delete obj.adSlots;
      }
    }

    const pr = obj.playerResponse;
    if (pr && typeof pr === 'object' && !Object.isFrozen(pr)) {
      if ('playerAds' in pr) delete pr.playerAds;
      if ('adPlacements' in pr) delete pr.adPlacements;
      if ('adSlots' in pr) delete pr.adSlots;
    }

    const initPr = obj.ytInitialPlayerResponse;
    if (initPr && typeof initPr === 'object' && !Object.isFrozen(initPr)) {
      if ('playerAds' in initPr) delete initPr.playerAds;
      if ('adPlacements' in initPr) delete initPr.adPlacements;
      if ('adSlots' in initPr) delete initPr.adSlots;
    }

    return value;
  }

  JSON.parse = new Proxy(JSON.parse, {
    apply(target, thisArg, argArray) {
      return prune(Reflect.apply(target, thisArg, argArray) as unknown);
    },
  });

  const originalResponseJson = Reflect.get(Response.prototype, 'json') as
    | (() => Promise<unknown>)
    | undefined;
  if (typeof originalResponseJson === 'function') {
    Response.prototype.json = new Proxy(originalResponseJson, {
      apply(target, thisArg, argArray) {
        return (Reflect.apply(target, thisArg, argArray) as Promise<unknown>).then(
          prune,
        );
      },
    });
  }

  if (win.ytInitialPlayerResponse && win.__tempoAdblockActive) {
    prune(win.ytInitialPlayerResponse);
  }
  if (win.playerResponse && win.__tempoAdblockActive) {
    prune(win.playerResponse);
  }

  type PropertyOwner = Record<string, unknown>;
  interface TrapHandler {
    v: unknown;
    init(value: unknown): boolean;
    getter(): unknown;
    setter(value: unknown): void;
  }

  const chains = [
    'playerResponse.adPlacements',
    'playerResponse.playerAds',
    'playerResponse.adSlots',
    'ytInitialPlayerResponse.playerAds',
    'ytInitialPlayerResponse.adPlacements',
    'ytInitialPlayerResponse.adSlots',
  ];

  const trapProp = (
    owner: PropertyOwner,
    prop: string,
    configurable: boolean,
    handler: TrapHandler,
  ) => {
    if (!handler.init(owner[prop])) return;

    const odesc = Object.getOwnPropertyDescriptor(owner, prop);
    let previousGetter: (() => unknown) | undefined;
    let previousSetter: ((value: unknown) => void) | undefined;
    if (odesc instanceof Object) {
      if (odesc.configurable === false) return;
      if (odesc.get instanceof Function) {
        // oxlint-disable-next-line typescript/unbound-method
        previousGetter = odesc.get;
      }
      if (odesc.set instanceof Function) {
        // oxlint-disable-next-line typescript/unbound-method
        previousSetter = odesc.set;
      }
    }

    Object.defineProperty(owner, prop, {
      configurable,
      get() {
        if (previousGetter !== undefined) previousGetter();
        return handler.getter();
      },
      set(a: unknown) {
        if (previousSetter !== undefined) previousSetter(a);
        handler.setter(a);
      },
    });
  };

  const trapChain = (owner: PropertyOwner, chain: string) => {
    const pos = chain.indexOf('.');
    if (pos === -1) {
      trapProp(owner, chain, false, {
        v: undefined,
        getter() {
          return win.__tempoAdblockActive ? undefined : this.v;
        },
        setter(a) {
          this.v = a;
        },
        init(v) {
          this.v = v;
          return true;
        },
      });
      return;
    }

    const prop = chain.slice(0, pos);
    const v = owner[prop];
    const remainingChain = chain.slice(pos + 1);
    if (v instanceof Object || (typeof v === 'object' && v !== null)) {
      trapChain(v as PropertyOwner, remainingChain);
      return;
    }

    trapProp(owner, prop, true, {
      v: undefined,
      getter() {
        return this.v;
      },
      setter(a) {
        this.v = a;
        if (a instanceof Object) {
          trapChain(a as PropertyOwner, remainingChain);
        }
      },
      init(initialValue) {
        this.v = initialValue;
        return true;
      },
    });
  };

  for (const chain of chains) {
    trapChain(window as unknown as PropertyOwner, chain);
  }
}

export const buildMainWorldScript = (): string =>
  `(${installInMainWorld.toString()})(); 0`;
