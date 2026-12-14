import i18next from 'i18next';

import { loadI18n, resolveLanguage, setLanguage, t as i18t } from '@/i18n';
import {
  defaultTrustedTypePolicy,
  registerWindowDefaultTrustedTypePolicy,
} from '@/utils/trusted-types';

import {
  createContext,
  forceLoadRendererPlugin,
  forceUnloadRendererPlugin,
  getAllLoadedRendererPlugins,
  getLoadedRendererPlugin,
  loadAllRendererPlugins,
} from './loader/renderer';
import { startingPages } from './providers/extracted-data';
import { setupSongInfo } from './providers/song-info-front';
import { mountTempoAudioQuality } from './tempo-audio-quality';
import { mountTempoAvToggle } from './tempo-av-toggle';
import { mountTempoDynamicAccent } from './tempo-dynamic-accent';
import { mountTempoMiniModeUi } from './tempo-mini-mode-ui';
import { mountTempoPlayerBar } from './tempo-player-bar';
import { mountTempoPlayerTabs } from './tempo-player-tabs';
import { mountTempoPlayerTransition } from './tempo-player-transition';
import { mountTempoQueueReorder } from './tempo-queue-reorder';
import { mountTempoSettings } from './tempo-settings';
import { initTempoSidebarSlider } from './tempo-sidebar-slider';
import { mountTempoSongClick } from './tempo-song-click';

import type { MusicPlayer } from '@/types/music-player';
import type { MusicPlayerAppElement } from '@/types/music-player-app-element';
import type { QueueResponse } from '@/types/music-player-desktop-internal';
import type { PluginConfig } from '@/types/plugins';
import type { QueueElement } from '@/types/queue';
import type { SearchBoxElement } from '@/types/search-box-element';

let api: (Element & MusicPlayer) | null = null;
let isPluginLoaded = false;
let isApiLoaded = false;
let firstDataLoaded = false;
let audioPipelineRequested = false;
let ensureAudioPipeline: (() => void) | null = null;

// Track if any plugin actually listens for Web Audio so we avoid allocating
// an always-on AudioContext and extra AudioService buffers when unused.
const originalDocAddEventListener: (
  type: string,
  listener: EventListenerOrEventListenerObject,
  options?: boolean | AddEventListenerOptions,
) => void = document.addEventListener.bind(document);
document.addEventListener = function tempoAddEventListener(
  type: string,
  listener: EventListenerOrEventListenerObject | null,
  options?: boolean | AddEventListenerOptions,
) {
  if (!listener) return;
  if (type === 'peard:audio-can-play') {
    audioPipelineRequested = true;
    originalDocAddEventListener(type, listener, options);
    ensureAudioPipeline?.();
    return;
  }
  originalDocAddEventListener(type, listener, options);
} as typeof document.addEventListener;

registerWindowDefaultTrustedTypePolicy();

interface GuideEntryData {
  isPrimary?: boolean;
  icon?: {
    iconType?: string;
  };
  navigationEndpoint?: {
    browseEndpoint?: {
      browseId?: string;
    };
    urlEndpoint?: {
      url?: string;
    };
  };
  formattedTitle?: {
    runs?: Array<{ text?: string }>;
  };
  accessibility?: {
    accessibilityData?: {
      label?: string;
    };
  };
}

interface GuideEntryElement extends HTMLElement {
  data?: GuideEntryData;
}

const UPGRADE_STYLE_ID = 'tempo-remove-upgrade-style';
const UPGRADE_ENTRY_ATTR = 'data-tempo-upgrade-entry';
const ROOT_HIDE_UPGRADE_ATTR = 'data-tempo-hide-upgrade';

let upgradeObserver: MutationObserver | null = null;
let upgradeObserverNarrowed = false;
let upgradeRefreshFrame: number | null = null;

function ensureRemoveUpgradeStyle() {
  if (document.getElementById(UPGRADE_STYLE_ID)) return;

  const style = document.createElement('style');
  style.id = UPGRADE_STYLE_ID;
  style.textContent = `
    :root[${ROOT_HIDE_UPGRADE_ATTR}] ytmusic-guide-section-renderer ytmusic-guide-entry-renderer[${UPGRADE_ENTRY_ATTR}="true"],
    :root[${ROOT_HIDE_UPGRADE_ATTR}] ytmusic-mini-guide-renderer ytmusic-mini-guide-entry-renderer[${UPGRADE_ENTRY_ATTR}="true"],
    :root[${ROOT_HIDE_UPGRADE_ATTR}] ytmusic-guide-section-renderer ytmusic-guide-entry-renderer:has(a[href*="SPunlimited"], a[href*="music_premium"], a[href*="paid_memberships"]),
    :root[${ROOT_HIDE_UPGRADE_ATTR}] ytmusic-mini-guide-renderer ytmusic-mini-guide-entry-renderer:has(a[href*="SPunlimited"], a[href*="music_premium"], a[href*="paid_memberships"]),
    :root[${ROOT_HIDE_UPGRADE_ATTR}] ytmusic-guide-section-renderer ytmusic-guide-entry-renderer:has(yt-icon[icon*="youtube_music_monochrome" i]),
    :root[${ROOT_HIDE_UPGRADE_ATTR}] ytmusic-mini-guide-renderer ytmusic-mini-guide-entry-renderer:has(yt-icon[icon*="youtube_music_monochrome" i]) {
      display: none !important;
    }
  `;
  document.head.appendChild(style);
}

function getLegacyUpgradeIconPrefix(): string | null {
  const upgradeBtnIcon = document.querySelector<SVGGElement>(
    'iron-iconset-svg[name="yt-sys-icons"] #\u0079\u006f\u0075\u0074\u0075\u0062\u0065_music_monochrome',
  );
  const pathData = upgradeBtnIcon?.firstElementChild?.getAttribute('d');
  return pathData && pathData.length >= 15 ? pathData.substring(0, 15) : null;
}

function isUpgradeGuideEntry(
  entry: GuideEntryElement,
  legacyIconPrefix: string | null,
): boolean {
  const data = entry.data;
  const browseId = data?.navigationEndpoint?.browseEndpoint?.browseId ?? '';
  if (/^(?:SPunlimited|FEmusic_unlimited|FEunlimited)\b/i.test(browseId)) {
    return true;
  }

  const endpointUrl =
    data?.navigationEndpoint?.urlEndpoint?.url ??
    entry.querySelector<HTMLAnchorElement>('a')?.getAttribute('href') ??
    '';
  if (
    /\/(?:music_premium|paid_memberships)(?:$|[/?#])|\bSPunlimited\b/i.test(
      endpointUrl,
    )
  ) {
    return true;
  }

  const iconType = data?.icon?.iconType ?? '';
  const iconAttr = entry.querySelector('yt-icon')?.getAttribute('icon') ?? '';
  if (
    /(?:youtube_music_monochrome|monochrome_music|music_premium)/i.test(
      iconType,
    ) ||
    /(?:youtube_music_monochrome|monochrome_music|music_premium)/i.test(
      iconAttr,
    )
  ) {
    return true;
  }

  if (
    legacyIconPrefix &&
    entry.querySelector('yt-icon path')?.getAttribute('d')?.startsWith(
      legacyIconPrefix,
    )
  ) {
    return true;
  }

  const isPrimary =
    Boolean(data?.isPrimary) ||
    entry.hasAttribute('is-primary') ||
    entry.tagName.toLowerCase() === 'ytmusic-mini-guide-entry-renderer';
  const isStandardPrimaryBrowse =
    browseId === startingPages.Home ||
    browseId === startingPages.Explore ||
    browseId === startingPages.Library;

  if (isPrimary && !isStandardPrimaryBrowse && !browseId.startsWith('VL')) {
    const label = (
      data?.formattedTitle?.runs?.map((part) => part.text ?? '').join('') ||
      data?.accessibility?.accessibilityData?.label ||
      entry.textContent ||
      ''
    ).trim();
    if (
      /^(?:upgrade|upgradovat|přejít na placenou verzi|získat music premium|music premium|youtube music premium)$/i.test(
        label,
      )
    ) {
      return true;
    }
  }

  return false;
}

function refreshSidebarSlider() {
  const win = window as unknown as Record<string, unknown>;
  if (typeof win.__tempoSidebarSliderRefresh === 'function') {
    (win.__tempoSidebarSliderRefresh as () => void)();
  }
}

function syncUpgradeEntries() {
  const legacyPrefix = getLegacyUpgradeIconPrefix();
  const entries = document.querySelectorAll<GuideEntryElement>(
    'ytmusic-guide-section-renderer ytmusic-guide-entry-renderer, ytmusic-mini-guide-renderer ytmusic-mini-guide-entry-renderer',
  );
  let changed = false;

  for (const entry of entries) {
    const shouldHide = isUpgradeGuideEntry(entry, legacyPrefix);
    const hasAttr = entry.getAttribute(UPGRADE_ENTRY_ATTR) === 'true';
    if (shouldHide && !hasAttr) {
      entry.setAttribute(UPGRADE_ENTRY_ATTR, 'true');
      changed = true;
    } else if (!shouldHide && entry.hasAttribute(UPGRADE_ENTRY_ATTR)) {
      entry.removeAttribute(UPGRADE_ENTRY_ATTR);
      changed = true;
    }
  }

  if (changed) {
    refreshSidebarSlider();
  }
}

function applyRemoveUpgradeButton(enabled: boolean) {
  ensureRemoveUpgradeStyle();
  const wasEnabled = document.documentElement.hasAttribute(
    ROOT_HIDE_UPGRADE_ATTR,
  );
  document.documentElement.toggleAttribute(ROOT_HIDE_UPGRADE_ATTR, enabled);

  if (!enabled) {
    upgradeObserver?.disconnect();
    upgradeObserver = null;
    upgradeObserverNarrowed = false;
    if (upgradeRefreshFrame !== null) {
      cancelAnimationFrame(upgradeRefreshFrame);
      upgradeRefreshFrame = null;
    }
    if (wasEnabled) {
      refreshSidebarSlider();
    }
    return;
  }

  const syncObserverTargets = () => {
    if (!upgradeObserver || upgradeObserverNarrowed) return;
    const guide = document.querySelector('ytmusic-guide-renderer');
    const miniGuide = document.querySelector('ytmusic-mini-guide-renderer');
    if (guide && guide.isConnected) {
      upgradeObserver.disconnect();
      upgradeObserver.observe(guide, { childList: true, subtree: true });
      if (miniGuide && miniGuide.isConnected) {
        upgradeObserver.observe(miniGuide, { childList: true, subtree: true });
      }
      upgradeObserverNarrowed = true;
    }
  };

  syncUpgradeEntries();
  if (!wasEnabled) {
    refreshSidebarSlider();
  }

  if (!upgradeObserver) {
    const target =
      document.querySelector('ytmusic-app-layout') ??
      document.body ??
      document.documentElement;
    if (target) {
      upgradeObserver = new MutationObserver(() => {
        if (upgradeRefreshFrame !== null || document.hidden) return;
        upgradeRefreshFrame = requestAnimationFrame(() => {
          upgradeRefreshFrame = null;
          syncUpgradeEntries();
          syncObserverTargets();
        });
      });
      upgradeObserver.observe(target, { childList: true, subtree: true });
      syncObserverTargets();
    }
  }
}

async function listenForApiLoad() {
  if (!isApiLoaded) {
    api = document.querySelector('#movie_player');
    if (api) {
      await onApiLoaded();

      return;
    }
  }
}

async function onApiLoaded() {
  // Workaround for macOS traffic lights
  {
    let osType = 'Unknown';
    if (window.electronIs.osx()) {
      osType = 'Macintosh';
    } else if (window.electronIs.windows()) {
      osType = 'Windows';
    } else if (window.electronIs.linux()) {
      osType = 'Linux';
    }
    document.documentElement.setAttribute('data-os', osType);
  }

  // Workaround for #2459
  document
    .querySelector('button.video-button.ytmusic-av-toggle')
    ?.addEventListener('click', () =>
      window.dispatchEvent(new Event('resize')),
    );

  window.ipcRenderer.on('peard:previous-video', () => {
    document
      .querySelector<HTMLElement>(
        '.previous-button.ytmusic-player-bar, ytmusic-app-layout > ytmusic-miniplayer .ytmusicPlayerControlsPreviousButton button',
      )
      ?.click();
  });
  window.ipcRenderer.on('peard:next-video', () => {
    document
      .querySelector<HTMLElement>(
        '.next-button.ytmusic-player-bar, ytmusic-app-layout > ytmusic-miniplayer .ytmusicPlayerControlsNextButton button',
      )
      ?.click();
  });
  window.ipcRenderer.on('peard:play', (_) => {
    api?.playVideo();
  });
  window.ipcRenderer.on('peard:pause', (_) => {
    api?.pauseVideo();
  });
  window.ipcRenderer.on('peard:toggle-play', (_) => {
    if (api?.getPlayerState() === 2) api?.playVideo();
    else api?.pauseVideo();
  });
  window.ipcRenderer.on('peard:seek-to', (_, t: number) => api!.seekTo(t));
  window.ipcRenderer.on('peard:seek-by', (_, t: number) => api!.seekBy(t));
  window.ipcRenderer.on('peard:shuffle', () => {
    const classicBar = document.querySelector<
      HTMLElement & { queue?: { shuffle: () => void } }
    >('ytmusic-player-bar');
    if (classicBar?.queue?.shuffle) {
      classicBar.queue.shuffle();
      return;
    }
    document
      .querySelector<HTMLElement>(
        'ytmusic-app-layout > ytmusic-miniplayer .ytmusicPlayerControlsShuffleButton button',
      )
      ?.click();
  });

  const isShuffled = () => {
    const classicBar = document.querySelector<HTMLElement>('ytmusic-player-bar');
    if (classicBar) {
      return classicBar.hasAttribute('shuffle-on');
    }
    return (
      document
        .querySelector<HTMLElement>(
          'ytmusic-app-layout > ytmusic-miniplayer .ytmusicPlayerControlsShuffleButton button',
        )
        ?.getAttribute('aria-pressed') === 'true'
    );
  };

  window.ipcRenderer.on('peard:get-shuffle', () => {
    window.ipcRenderer.send('peard:get-shuffle-response', isShuffled());
  });

  window.ipcRenderer.on(
    'peard:update-like',
    (_, status: 'LIKE' | 'DISLIKE' = 'LIKE') => {
      document
        .querySelector<
          HTMLElement & { updateLikeStatus: (status: string) => void }
        >('#like-button-renderer')
        ?.updateLikeStatus(status);
    },
  );
  window.ipcRenderer.on('peard:switch-repeat', (_, repeat = 1) => {
    const classicBar = document.querySelector<
      HTMLElement & { onRepeatButtonClick?: () => void }
    >('ytmusic-player-bar');
    const repeatButton = document.querySelector<HTMLElement>(
      'ytmusic-app-layout > ytmusic-miniplayer .ytmusicPlayerControlsRepeatButton button',
    );
    for (let i = 0; i < repeat; i++) {
      if (classicBar?.onRepeatButtonClick) {
        classicBar.onRepeatButtonClick();
      } else {
        repeatButton?.click();
      }
    }
  });
  window.ipcRenderer.on('peard:update-volume', (_, volume: number) => {
    const classicBar = document.querySelector<
      HTMLElement & { updateVolume?: (volume: number) => void }
    >('ytmusic-player-bar');
    if (classicBar?.updateVolume) {
      classicBar.updateVolume(volume);
      return;
    }
    const miniSlider = document.querySelector<HTMLInputElement>(
      'ytmusic-app-layout > ytmusic-miniplayer .ytMusicMiniPlayerVolumeWrapper input#slider',
    );
    if (miniSlider) {
      miniSlider.value = String(volume);
      miniSlider.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      miniSlider.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    }
  });

  const isFullscreen = () =>
    document
      .querySelector<HTMLElement>('ytmusic-player-bar')
      ?.hasAttribute('player-fullscreened') ||
    document
      .querySelector<HTMLElement>('ytmusic-app-layout')
      ?.hasAttribute('player-fullscreened') ||
    false;

  const clickFullscreenButton = (isFullscreenValue: boolean) => {
    const fullscreen = isFullscreen();
    if (isFullscreenValue === fullscreen) {
      return;
    }

    if (fullscreen) {
      document.querySelector<HTMLElement>('.exit-fullscreen-button')?.click();
    } else {
      document.querySelector<HTMLElement>('.fullscreen-button')?.click();
    }
  };

  window.ipcRenderer.on('peard:get-fullscreen', () => {
    window.ipcRenderer.send('peard:set-fullscreen', isFullscreen());
  });

  window.ipcRenderer.on(
    'peard:click-fullscreen-button',
    (_, fullscreen: boolean | undefined) => {
      clickFullscreenButton(fullscreen ?? false);
    },
  );

  window.ipcRenderer.on('peard:toggle-mute', (_) => {
    const classicBar = document.querySelector<
      HTMLElement & { onVolumeClick?: () => void }
    >('ytmusic-player-bar');
    if (classicBar?.onVolumeClick) {
      classicBar.onVolumeClick();
      return;
    }
    document
      .querySelector<HTMLElement>(
        'ytmusic-app-layout > ytmusic-miniplayer .ytMusicMiniPlayerMuteButton button',
      )
      ?.click();
  });

  window.ipcRenderer.on('peard:get-queue', () => {
    const queue = document.querySelector<QueueElement>('#queue');
    window.ipcRenderer.send('peard:get-queue-response', {
      items: queue?.queue.getItems(),
      autoPlaying: queue?.queue.autoPlaying,
      continuation: queue?.queue.continuation,
    } satisfies QueueResponse);
  });

  window.ipcRenderer.on(
    'peard:add-to-queue',
    (_, videoId: string, queueInsertPosition: string) => {
      const queue = document.querySelector<QueueElement>('#queue');
      const app = document.querySelector<MusicPlayerAppElement>('ytmusic-app');
      if (!app) return;

      const store = queue?.queue.store.store;
      if (!store) return;

      app.networkManager
        .fetch('/music/get_queue', {
          queueContextParams: store.getState().queue.queueContextParams,
          queueInsertPosition,
          videoIds: [videoId],
        })
        .then((result) => {
          if (
            result &&
            typeof result === 'object' &&
            'queueDatas' in result &&
            Array.isArray(result.queueDatas)
          ) {
            const queueItems = store.getState().queue.items;
            const queueItemsLength = queueItems.length ?? 0;
            queue?.dispatch({
              type: 'ADD_ITEMS',
              payload: {
                nextQueueItemId: store.getState().queue.nextQueueItemId,
                index:
                  queueInsertPosition === 'INSERT_AFTER_CURRENT_VIDEO'
                    ? queueItems.findIndex(
                        (it) =>
                          (
                            it.playlistPanelVideoRenderer ||
                            it.playlistPanelVideoWrapperRenderer
                              ?.primaryRenderer.playlistPanelVideoRenderer
                          )?.selected,
                      ) + 1 || queueItemsLength
                    : queueItemsLength,
                items: result.queueDatas
                  .map((it) =>
                    typeof it === 'object' && it && 'content' in it
                      ? it.content
                      : null,
                  )
                  .filter(Boolean),
                shuffleEnabled: false,
                shouldAssignIds: true,
              },
            });
          }
        });
    },
  );
  window.ipcRenderer.on(
    'peard:move-in-queue',
    (_, fromIndex: number, toIndex: number) => {
      const queue = document.querySelector<QueueElement>('#queue');
      queue?.dispatch({
        type: 'MOVE_ITEM',
        payload: {
          fromIndex,
          toIndex,
        },
      });
    },
  );
  window.ipcRenderer.on('peard:remove-from-queue', (_, index: number) => {
    const queue = document.querySelector<QueueElement>('#queue');
    queue?.dispatch({
      type: 'REMOVE_ITEM',
      payload: index,
    });
  });
  window.ipcRenderer.on('peard:set-queue-index', (_, index: number) => {
    const queue = document.querySelector<QueueElement>('#queue');
    queue?.dispatch({
      type: 'SET_INDEX',
      payload: index,
    });
  });
  window.ipcRenderer.on('peard:clear-queue', () => {
    const queue = document.querySelector<QueueElement>('#queue');
    queue?.queue.store.store.dispatch({
      type: 'SET_PLAYER_PAGE_INFO',
      payload: { open: false },
    });
    queue?.dispatch({
      type: 'CLEAR',
    });
  });

  window.ipcRenderer.on(
    'peard:search',
    async (_, query: string, params?: string, continuation?: string) => {
      const app = document.querySelector<MusicPlayerAppElement>('ytmusic-app');
      const searchBox =
        document.querySelector<SearchBoxElement>('ytmusic-search-box');

      if (!app || !searchBox) return;

      const result = await app.networkManager.fetch<
        unknown,
        {
          query: string;
          params?: string;
          continuation?: string;
          suggestStats?: unknown;
        }
      >('/search', {
        query,
        params,
        continuation,
        suggestStats: searchBox.getSearchboxStats(),
      });

      window.ipcRenderer.send('peard:search-results', result);
    },
  );

  const video = document.querySelector('video')!;
  let audioContext: AudioContext | null = null;
  let audioSource: MediaElementAudioSourceNode | null = null;
  let audioListenersBound = false;

  const audioCanPlayEventDispatcher = () => {
    if (!audioContext || !audioSource) return;
    document.dispatchEvent(
      new CustomEvent('peard:audio-can-play', {
        detail: {
          audioContext,
          audioSource,
        },
      }),
    );
  };

  const loadstartListener = () => {
    // Emit "audioCanPlay" for each video
    video.addEventListener('canplaythrough', audioCanPlayEventDispatcher, {
      once: true,
    });
  };

  ensureAudioPipeline = () => {
    if (!audioContext) {
      audioContext = new AudioContext();
      audioSource = audioContext.createMediaElementSource(video);
      audioSource.connect(audioContext.destination);
    }
    if (!audioListenersBound) {
      audioListenersBound = true;
      video.addEventListener('loadstart', loadstartListener, { passive: true });
    }
    if (video.readyState === 4 /* HAVE_ENOUGH_DATA (loaded) */) {
      audioCanPlayEventDispatcher();
    }
  };

  for (const [id, plugin] of Object.entries(getAllLoadedRendererPlugins())) {
    if (typeof plugin.renderer !== 'function') {
      await plugin.renderer?.onPlayerApiReady?.call(
        plugin.renderer,
        api!,
        createContext(id),
      );
    }
  }

  if (firstDataLoaded) {
    document.dispatchEvent(
      new CustomEvent('videodatachange', { detail: { name: 'dataloaded' } }),
    );
  }

  if (audioPipelineRequested) {
    ensureAudioPipeline();
  }

  window.ipcRenderer.send('peard:player-api-loaded');

  // Navigate to "Starting page"
  const startingPage: string = window.mainConfig.get('options.startingPage');
  if (startingPage && startingPages[startingPage]) {
    document
      .querySelector<MusicPlayerAppElement>('ytmusic-app')
      ?.navigate(startingPages[startingPage]);
  }

  // Remove upgrade button
  applyRemoveUpgradeButton(
    Boolean(window.mainConfig.get('options.removeUpgradeButton')),
  );

  // Hide / Force show like buttons
  const likeButtonsOptions: string = window.mainConfig.get(
    'options.likeButtons',
  );
  if (likeButtonsOptions) {
    const style = document.createElement('style');
    style.textContent = `
      ytmusic-player-bar[is-mweb-player-bar-modernization-enabled] .middle-controls-buttons.ytmusic-player-bar, #like-button-renderer {
        display: ${
          likeButtonsOptions === 'hide' ? 'none' : 'inherit'
        } !important;
      }
      ytmusic-miniplayer .ytMusicMiniPlayerActionBar {
        display: ${
          likeButtonsOptions === 'hide' ? 'none' : 'flex'
        } !important;
      }
      ytmusic-player-bar[is-mweb-player-bar-modernization-enabled] .middle-controls.ytmusic-player-bar {
        justify-content: ${
          likeButtonsOptions === 'hide' ? 'flex-start' : 'space-between'
        } !important;
      }`;

    document.head.appendChild(style);
  }

  // Swap like button order
  if (window.mainConfig.get('options.swapLikeButtonsOrder')) {
    const style = document.createElement('style');
    style.textContent = `
      #like-button-renderer,
      .ytSegmentedLikeDislikeButtonViewModelSegmentedButtonsWrapper {
        display: inline-flex;
        flex-direction: row-reverse;
      }`;

    document.head.appendChild(style);
  }
}

const definePearTransElements = () => {
  customElements.define(
    'pear-trans',
    class extends HTMLElement {
      connectedCallback() {
        const key = this.getAttribute('key');
        if (key) {
          const targetHtml = i18t(key);
          (this.innerHTML as string | TrustedHTML) = defaultTrustedTypePolicy
            ? defaultTrustedTypePolicy.createHTML(targetHtml)
            : targetHtml;
        }
      }
    },
  );
};

// Start loading i18n immediately in parallel with HTML parsing/DOMContentLoaded.
const i18nReady = loadI18n().then(() =>
  setLanguage(resolveLanguage(window.mainConfig.get('options.language'))),
);

const preload = async () => {
  await i18nReady;
  window.i18n = {
    t: i18t.bind(i18next),
  };
  definePearTransElements();
  if (document.body?.dataset?.os) {
    document.body.dataset.os = navigator.userAgent;
  }
  initTempoSidebarSlider();
  if (location.origin === 'https://music.youtube.com') {
    // Mount first-paint critical modules immediately; defer interactive secondary UI
    // to the next idle slice so YouTube Music paints Home cards faster.
    mountTempoDynamicAccent();
    mountTempoPlayerBar();
    mountTempoSongClick();

    const mountDeferredUi = () => {
      mountTempoSettings();
      mountTempoAvToggle();
      mountTempoAudioQuality();
      mountTempoMiniModeUi();
      mountTempoPlayerTabs();
      mountTempoPlayerTransition();
      mountTempoQueueReorder();
    };
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(mountDeferredUi, { timeout: 220 });
    } else {
      window.setTimeout(mountDeferredUi, 90);
    }
  }
};

const main = async () => {
  await loadAllRendererPlugins();
  isPluginLoaded = true;

  window.ipcRenderer.on('plugin:unload', async (_event, id: string) => {
    await forceUnloadRendererPlugin(id);
  });
  window.ipcRenderer.on('plugin:enable', async (_event, id: string) => {
    await forceLoadRendererPlugin(id);
    if (api) {
      const plugin = getLoadedRendererPlugin(id);
      if (plugin && typeof plugin.renderer !== 'function') {
        await plugin.renderer?.onPlayerApiReady?.call(
          plugin.renderer,
          api,
          createContext(id),
        );
      }
    }
  });

  window.ipcRenderer.on(
    'config-changed',
    (_event, id: string, newConfig: PluginConfig) => {
      const plugin = getAllLoadedRendererPlugins()[id];
      if (plugin && typeof plugin.renderer !== 'function') {
        plugin.renderer?.onConfigChange?.call(plugin.renderer, newConfig);
      }
    },
  );
  window.ipcRenderer.on(
    'tempo:remove-upgrade-button',
    (_event, enabled: boolean) => {
      applyRemoveUpgradeButton(Boolean(enabled));
    },
  );

  // Wait for complete load of the api
  await listenForApiLoad();

  // Blocks the "Are You Still There?" popup by setting the last active time to Date.now every 15min
  setInterval(() => (window._lact = Date.now()), 900_000);

  // Setup back to front logger
  if (window.electronIs.dev()) {
    window.ipcRenderer.on('log', (_event, log: string) => {
      console.log(JSON.parse(log));
    });
  }
};

const initObserver = async () => {
  // check document.documentElement is ready
  await new Promise<void>((resolve) => {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => resolve(), {
        once: true,
      });
    } else {
      resolve();
    }
  });

  const observer = new MutationObserver(() => {
    const playerApi = document.querySelector<Element & MusicPlayer>(
      '#movie_player',
    );
    if (playerApi) {
      observer.disconnect();

      // Inject song-info provider
      setupSongInfo(playerApi);
      const dataLoadedListener = (name: string) => {
        if (!firstDataLoaded && name === 'dataloaded') {
          firstDataLoaded = true;
          playerApi.removeEventListener('videodatachange', dataLoadedListener);
        }
      };
      playerApi.addEventListener('videodatachange', dataLoadedListener);

      if (isPluginLoaded && !isApiLoaded) {
        api = playerApi;
        isApiLoaded = true;

        onApiLoaded();
      }
    }
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
};

initObserver().then(preload).then(main);
