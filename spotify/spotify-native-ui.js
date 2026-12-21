(() => {
  if (window.__tempoNativeSpotifyUiInstalled) return;
  window.__tempoNativeSpotifyUiInstalled = true;

  // Let Chromium prioritize visible covers and defer offscreen requests.
  const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)');
  const scriptBootAt = typeof performance !== 'undefined' ? performance.now() : Date.now();

  // Spotify creates card images off-DOM. A subtree observer runs after Chromium
  // has already queued the request. Supply the hint at card creation instead.
  // Limit this to new, tagged card artwork. Preserve explicit priorities,
  // hero art, player thumbnails and all image URLs.
  (function enableLazyCardArt() {
    if (!('loading' in HTMLImageElement.prototype)) return;
    const nativeSet = HTMLImageElement.prototype.setAttribute;
    const setCardAttribute = function (name, value) {
      const result = nativeSet.apply(this, arguments);
      if (name === 'data-testid' && value === 'card-image' &&
          this.ownerDocument === document && !this.isConnected &&
          !this.hasAttribute('loading') && this.fetchPriority !== 'high') {
        this.loading = 'lazy';
        if (this.decoding === 'auto') this.decoding = 'async';
      }
      return result;
    };
    try {
      Object.defineProperty(HTMLImageElement.prototype, 'setAttribute', {
        configurable: true, writable: true, value: setCardAttribute,
      });
    } catch { /* Native image loading remains available. */ }
  })();

  // Pre-warm DNS/TLS/QUIC connections to Spotify's Pathfinder API and artwork CDNs
  // so artist, album, playlist, and search pages load immediately without cold handshakes.
  (function injectSpotifyPreconnectHints() {
    try {
      const head = document.head || document.documentElement;
      if (!head || document.getElementById('tempo-sp-preconnect')) return;
      const origins = [
        'https://api-partner.spotify.com',
        'https://i.scdn.co',
        'https://image-cdn-ak.spotifycdn.com',
        'https://image-cdn-fa.spotifycdn.com',
        'https://spclient.wg.spotify.com',
      ];
      for (let i = 0; i < origins.length; i++) {
        const link = document.createElement('link');
        if (i === 0) link.id = 'tempo-sp-preconnect';
        link.rel = 'preconnect';
        link.href = origins[i];
        link.crossOrigin = 'anonymous';
        head.appendChild(link);
      }
    } catch {}
  })();

  /* =========================================================================
     Persistent Local Preferences (Native Spotify Tempo Enhancements)
     ========================================================================= */
  function parseInjectedBool(val, fallback) {
    if (val === true || val === 'true' || val === '1') return true;
    if (val === false || val === 'false' || val === '0') return false;
    return fallback;
  }

  const INJECTED_ADBLOCK_DEFAULT = parseInjectedBool('__TEMPO_ADBLOCK_DEFAULT__', true);
  const INJECTED_HIDE_UPGRADE_DEFAULT = parseInjectedBool('__TEMPO_HIDE_UPGRADE_DEFAULT__', true);
  const INJECTED_ADBLOCK_SYNC_REV = '__TEMPO_ADBLOCK_SYNC_REV__';
  const INJECTED_TEMPO_VERSION = '__TEMPO_VERSION__';
  const TEMPO_VERSION = /^[\d.]+(?:-[\w.]+)?$/.test(INJECTED_TEMPO_VERSION)
    ? INJECTED_TEMPO_VERSION
    : '0.0.8';

  const STORAGE_KEYS = {
    animEnabled: 'tempo-native-anim-enabled',
    qualityPillEnabled: 'tempo-native-quality-pill',
    qualityDefaultApplied: 'tempo-native-quality-default-auto-v1',
    adBlockEnabled: 'tempo-native-adblock-enabled',
    hideUpgradeEnabled: 'tempo-native-hide-upgrade',
    audioAdGuardEnabled: 'tempo-native-ad-audio-guard',
    adBlockSyncRev: 'tempo-native-adblock-sync-rev',
    language: 'tempo-native-lang',
  };

  function readBool(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      if (v === '1' || v === 'true') return true;
      if (v === '0' || v === 'false') return false;
    } catch {}
    return fallback;
  }

  function writeBool(key, value) {
    try {
      localStorage.setItem(key, value ? '1' : '0');
    } catch {}
  }

  function detectDeviceLang() {
    try {
      const candidates = [];
      if (Array.isArray(navigator.languages)) candidates.push(...navigator.languages);
      if (navigator.language) candidates.push(navigator.language);
      const intlLocale = Intl?.DateTimeFormat?.()?.resolvedOptions?.()?.locale;
      if (intlLocale) candidates.push(intlLocale);
      for (let i = 0; i < candidates.length; i++) {
        const loc = String(candidates[i] || '').trim().toLowerCase();
        if (!loc) continue;
        return loc.startsWith('cs') ? 'cs' : 'en';
      }
    } catch {}
    return 'en';
  }

  function readLangPref() {
    try {
      const v = localStorage.getItem(STORAGE_KEYS.language);
      if (v === 'auto' || v === 'cs' || v === 'en') return v;
    } catch {}
    return 'auto';
  }

  function syncInjectedAdBlockPrefs() {
    try {
      if (!/^\d+$/.test(INJECTED_ADBLOCK_SYNC_REV)) return;
      const storedRev = localStorage.getItem(STORAGE_KEYS.adBlockSyncRev);
      if (storedRev !== INJECTED_ADBLOCK_SYNC_REV) {
        if (storedRev !== null || INJECTED_ADBLOCK_SYNC_REV !== '0') {
          writeBool(STORAGE_KEYS.adBlockEnabled, INJECTED_ADBLOCK_DEFAULT);
          writeBool(STORAGE_KEYS.hideUpgradeEnabled, INJECTED_HIDE_UPGRADE_DEFAULT);
        }
        localStorage.setItem(STORAGE_KEYS.adBlockSyncRev, INJECTED_ADBLOCK_SYNC_REV);
      }
    } catch {}
  }
  syncInjectedAdBlockPrefs();

  const prefs = {
    animEnabled: readBool(STORAGE_KEYS.animEnabled, true),
    qualityPillEnabled: readBool(STORAGE_KEYS.qualityPillEnabled, true),
    adBlockEnabled: readBool(STORAGE_KEYS.adBlockEnabled, INJECTED_ADBLOCK_DEFAULT),
    hideUpgradeEnabled: readBool(STORAGE_KEYS.hideUpgradeEnabled, INJECTED_HIDE_UPGRADE_DEFAULT),
    audioAdGuardEnabled: readBool(STORAGE_KEYS.audioAdGuardEnabled, true),
    language: readLangPref(),
  };

  function getActiveLang() {
    return prefs.language === 'cs' || prefs.language === 'en' ? prefs.language : detectDeviceLang();
  }

  const TEMPO_I18N = {
    cs: {
      settingsTitle: 'Nastavení Tempa',
      settingsTipAdBlock: 'Nastavení Tempa · Blokování reklam aktivní',
      close: 'Zavřít',
      adCardLabel: 'Blokování reklam',
      adBlockTitle: 'Blokování reklam ve Spotify',
      adBlockSub: 'Blokuje audio a video reklamy, bannery, sponzorované prvky a sledovací požadavky',
      hideUpgradeTitle: 'Skrýt tlačítka a výzvy k Premium',
      hideUpgradeSub: 'Odstraní tlačítko „Prozkoumat Premium“ a reklamní výzvy k upgradu',
      audioGuardTitle: 'Ztlumit a přeskočit případnou audio reklamu',
      audioGuardSub: 'Záchranná pojistka: pokud se reklama přesto spustí, okamžitě ji ztlumí a zkusí přeskočit',
      adStatusActive: 'Aktivní',
      adStatusOff: 'Vypnuto',
      adStatusOffNote: 'Vypnuto · Spotify běží bez zásahu do reklam',
      adSlots: 'Sloty',
      adEngineOff: 'Ad Engine vypnut',
      adCleared: 'Vyčištěno reklam',
      adBlockedReqs: 'Zablokováno požadavků',
      adAudioGuard: 'Audio pojistka',
      uiCardLabel: 'Vzhled a kvalita',
      animTitle: 'Moderní spodní lišta a dynamický ambient',
      animSub: 'Živý ambient podle obalu alba, čistý moderní přehrávač, jemné animace a kolečko hlasitosti',
      colorLabel: 'Barvy rozhraní',
      colorAlbum: 'Podle alba',
      colorClassic: 'Klasické',
      colorCustom: 'Vlastní',
      colorCustomAria: 'Vlastní barva',
      langLabel: 'Jazyk',
      langAutoPrefix: 'Podle zařízení',
      langNameCs: 'Čeština',
      langNameEn: 'English',
      qPillTitle: 'Kapsle kvality zvuku u přehrávače',
      qPillSub: 'Rychlé přepínání 320 kbps / Lossless přímo ve spodní liště',
      reloadPlayer: 'Obnovit přehrávač',
      checkUpdates: 'Ověřit aktualizace',
      versionFooter: 'Tempo Desktop',
      qAria: 'Kvalita zvuku Spotify',
      qHeading: 'Kvalita zvuku',
      qAutoLabel: 'Automaticky',
      qAutoDesc: 'Výchozí · přizpůsobí se rychlosti připojení',
      qAutoShort: 'Podle připojení',
      qLosslessDesc: 'Bezztrátový FLAC · až 24-bit / 44,1 kHz',
      qVeryHighLabel: 'Velmi vysoká',
      qVeryHighDesc: 'Nejvyšší komprimovaná kvalita · ~320 kbps Ogg',
      qHighLabel: 'Vysoká',
      qHighDesc: 'Kvalitní poslech · ~160 kbps Ogg',
      qMediumLabel: 'Normální',
      qMediumDesc: 'Vyvážená kvalita · ~96 kbps Ogg',
      qLowLabel: 'Nízká',
      qLowDesc: 'Úspora dat · ~24 kbps',
      qTipCached: 'Nastaveno: {sel} · Tato skladba hraje z cache ({live})',
      qTipLive: 'Kvalita zvuku: {live} · Nastaveno: {sel}',
      qTipFallback: 'Kvalita zvuku Spotify: {sel}',
      qTelCached: 'Hraje z cache: {live} · Nové skladby: {sel} ({badge})',
      qTelLive: 'Aktivní tok: {live}',
      qTelTrackMax: ' · Skladba až {max}',
      qTelSelected: 'Zvolená kvalita: {sel} ({desc})',
      qTelConnecting: 'Připojuji se k nastavení Spotify…',
      qNoteLossless: 'Spotify · až FLAC 24 bit / 44,1 kHz',
      qNotePremium: 'Spotify Premium · až 320 kbps Ogg',
      qNoteFree: 'Spotify Free · až 160 kbps Ogg',
      npBackTitle: 'Zobrazit kartu Tempo',
      npContextTitle: 'Otevřít zdroj přehrávání',
      npNowPlaying: 'Právě hraje',
      npNativeTitle: 'Otevřít původní panel Spotify',
      npCloseAria: 'Zavřít panel',
      npPipTitle: 'Minipřehrávač',
      npPipAria: 'Otevřít v minipřehrávači',
      npFullTitle: 'Celá obrazovka',
      npFullAria: 'Zobrazení na celou obrazovku',
      npCinemaTitle: 'Režim kina',
      npCinemaAria: 'Rozbalit zobrazení Právě hraje',
      npSwitchToVideo: 'Přepnout na video',
      npSwitchToAudio: 'Přepnout na zvuk',
      npSaveLiked: 'Uložit do Oblíbených skladeb',
      npSavedLiked: 'Uloženo v knihovně',
      npLyricsTitle: 'Náhled textu',
      npLyricsExpand: 'Otevřít celý text skladby',
      npVideosTitle: 'Související videoklipy',
      npVideosPrev: 'Předchozí videoklipy',
      npVideosNext: 'Další videoklipy',
      npAboutTag: 'O umělci',
      npVerified: 'Ověřený umělec',
      npCreditsTitle: 'Informace o tvůrcích',
      npShowAll: 'Zobrazit vše',
      npNextTitle: 'Další ve frontě',
      npOpenQueue: 'Otevřít frontu',
    },
    en: {
      settingsTitle: 'Tempo Settings',
      settingsTipAdBlock: 'Tempo Settings · Ad Blocker active',
      close: 'Close',
      adCardLabel: 'Ad Blocker',
      adBlockTitle: 'Block Spotify ads',
      adBlockSub: 'Blocks audio & video ads, banners, sponsored elements, and ad tracking requests',
      hideUpgradeTitle: 'Hide Premium buttons & prompts',
      hideUpgradeSub: 'Removes the "Explore Premium" button and upgrade banners',
      audioGuardTitle: 'Mute & skip fallback audio ads',
      audioGuardSub: 'Safety net: if an audio ad still plays, immediately mutes and skips it',
      adStatusActive: 'Active',
      adStatusOff: 'Off',
      adStatusOffNote: 'Off · Spotify runs without ad blocking',
      adSlots: 'Slots',
      adEngineOff: 'Ad Engine disabled',
      adCleared: 'Cleared ads',
      adBlockedReqs: 'Blocked requests',
      adAudioGuard: 'Audio guard',
      uiCardLabel: 'Appearance & Quality',
      animTitle: 'Modern bottom bar & dynamic ambient',
      animSub: 'Live album-art ambient glow, clean modern player, smooth animations, and scroll volume',
      colorLabel: 'Interface colors',
      colorAlbum: 'Album art',
      colorClassic: 'Classic',
      colorCustom: 'Custom',
      colorCustomAria: 'Custom color',
      langLabel: 'Language',
      langAutoPrefix: 'Device language',
      langNameCs: 'Čeština',
      langNameEn: 'English',
      qPillTitle: 'Audio quality pill in player bar',
      qPillSub: 'Quick 320 kbps / Lossless switcher right in the bottom bar',
      reloadPlayer: 'Reload player',
      checkUpdates: 'Check updates',
      versionFooter: 'Tempo Desktop',
      qAria: 'Spotify Audio Quality',
      qHeading: 'Audio Quality',
      qAutoLabel: 'Automatic',
      qAutoDesc: 'Default · adapts to your connection speed',
      qAutoShort: 'Auto-adjust',
      qLosslessDesc: 'Lossless FLAC · up to 24-bit / 44.1 kHz',
      qVeryHighLabel: 'Very High',
      qVeryHighDesc: 'Highest compressed quality · ~320 kbps Ogg',
      qHighLabel: 'High',
      qHighDesc: 'High quality · ~160 kbps Ogg',
      qMediumLabel: 'Normal',
      qMediumDesc: 'Balanced quality · ~96 kbps Ogg',
      qLowLabel: 'Low',
      qLowDesc: 'Data saver · ~24 kbps',
      qTipCached: 'Target: {sel} · Playing cached copy ({live})',
      qTipLive: 'Audio quality: {live} · Target: {sel}',
      qTipFallback: 'Spotify Audio Quality: {sel}',
      qTelCached: 'Playing from cache: {live} · Next tracks: {sel} ({badge})',
      qTelLive: 'Active stream: {live}',
      qTelTrackMax: ' · Track up to {max}',
      qTelSelected: 'Selected quality: {sel} ({desc})',
      qTelConnecting: 'Connecting to Spotify settings…',
      qNoteLossless: 'Spotify · up to FLAC 24-bit / 44.1 kHz',
      qNotePremium: 'Spotify Premium · up to 320 kbps Ogg',
      qNoteFree: 'Spotify Free · up to 160 kbps Ogg',
      npBackTitle: 'Show Tempo card',
      npContextTitle: 'Open playback source',
      npNowPlaying: 'Now Playing',
      npNativeTitle: 'Open native Spotify panel',
      npCloseAria: 'Close panel',
      npPipTitle: 'Miniplayer',
      npPipAria: 'Open in Miniplayer',
      npFullTitle: 'Full screen',
      npFullAria: 'Full screen',
      npCinemaTitle: 'Cinema mode',
      npCinemaAria: 'Expand Now Playing view',
      npSwitchToVideo: 'Switch to video',
      npSwitchToAudio: 'Switch to audio',
      npSaveLiked: 'Save to Liked Songs',
      npSavedLiked: 'Saved to Your Library',
      npLyricsTitle: 'Lyrics preview',
      npLyricsExpand: 'Open full lyrics',
      npVideosTitle: 'Related music videos',
      npVideosPrev: 'Previous music videos',
      npVideosNext: 'Next music videos',
      npAboutTag: 'About the artist',
      npVerified: 'Verified artist',
      npCreditsTitle: 'Credits',
      npShowAll: 'Show all',
      npNextTitle: 'Next in queue',
      npOpenQueue: 'Open queue',
    },
  };

  function t(key, vars) {
    const lang = getActiveLang();
    let str = (TEMPO_I18N[lang] && TEMPO_I18N[lang][key]) || TEMPO_I18N.en[key] || key;
    if (vars) {
      for (const [k, v] of Object.entries(vars)) {
        str = str.replaceAll(`{${k}}`, String(v));
      }
    }
    return str;
  }

  /* =========================================================================
     AdBlock Engine: Early Network Filter, Protobuf Codec, Native Esperanto
     Slots & ProductState Overrides, Audio Ad Safety Net
     ========================================================================= */
  const AD_REQUEST_RE =
    /^https?:\/\/([^/]+\.)?(ads-fa\.spotify\.com|ads\.spotify\.com|admocker\.spotify\.com|adstudio-assets\.scdn\.co|adeventtracker\.spotify\.com|aet\.spotify\.com|pixel\.spotify\.com|pixel-static\.spotify\.com|analytics\.spotify\.com|doubleclick\.net|googlesyndication\.com|googleadservices\.com|imasdk\.googleapis\.com|adxcel\.com|amillionads\.com|2mdn\.net)(\/|$)|\/ad-logic\/|\/ads\/v\d+\/|\/ads-identity-web-enricher\/|open\.spotifycdn\.com\/cdn\/(js\/retargeting-pixels|js\/gtm|templates\/leaderboard)/i;
  const AD_MEDIA_SRC_RE = /(\/mp3-ad\/|adstudio-assets\.scdn\.co|spclient\.wg\.spotify\.com\/(ad-logic|ads)\/)/i;
  const AD_CARD_CONTAINER_SELECTOR =
    '[data-testid="home-ads-container"], [data-testid="home-ad-card"], [data-testid="home-ad-video-asset"], [data-testid="leaderboard-ad-element"], #leaderboard-ad-element, [data-testid="billboard-ad"], [data-testid="hpto-ad"], [data-testid="ad-slot"]';
  const BLOCKED_AD_ENDPOINT = 'https://127.0.0.1:1/blocked';
  const BLOCKED_STREAM_INTERVAL_SEC = 86400000; // 1000 days in seconds (Spotify multiplies by 1000 to ms)
  const FALLBACK_AD_SLOTS = [
    'stream',
    'preroll',
    'hpto',
    'leaderboard',
    'sponsored-playlist',
    'embedded-npv',
    'embedded-playlist',
    'stream-user-actions',
    'music-see-all',
    'podcast-preroll',
    'podcast-midroll-1',
    'podcast-midroll-2',
    'podcast-midroll-3',
    'podcast-midroll-4',
    'podcast-midroll-5',
    'podcast-postroll',
    'podcast-creator-sponsorship-1',
    'podcast-creator-sponsorship-2',
    'podcast-show-page',
    'podcast-episode-page',
    'podcast-see-all',
    'audio',
    'billboard',
    'watchnow',
    'midroll-watch-feed',
  ];
  const WATCHED_AD_SLOTS = [
    'stream',
    'preroll',
    'hpto',
    'leaderboard',
    'sponsored-playlist',
    'embedded-npv',
    'embedded-playlist',
    'podcast-preroll',
    'podcast-midroll-1',
    'podcast-midroll-2',
    'podcast-midroll-3',
    'podcast-midroll-4',
    'podcast-midroll-5',
    'podcast-postroll',
  ];

  const adBlockRuntime = {
    applyGen: 0,
    accountAttrsPatched: false,
    productStatePatched: false,
    productStateSubWired: false,
    lastPsRetryAt: 0,
    adEngineDisabled: false,
    endpointsBlocked: false,
    originalSlotSettings: new Map(),
    disabledSlotIds: new Set(),
    disabledManagers: new Set(),
    slotSubscriptions: [],
    stateSubscription: null,
    inStreamSubscription: null,
    sweepTimers: [],
    maintenanceTimer: 0,
    stateReapplyTimer: 0,
    clearedSlotAds: 0,
    blockedRequests: 0,
    handledAudioAds: 0,
    lastStatusSync: 0,
    reapplyTimer: 0,
  };

  const adAudioGuard = {
    mutedByGuard: false,
    prevMuted: false,
    prevVolume: -1,
    lastAdId: '',
    lastSkipAt: 0,
    skipAttemptsForAd: 0,
    verifyUnmuteTimer: 0,
  };

  let statusSyncQueued = false;
  function scheduleAdBlockStatusSync() {
    if (statusSyncQueued) return;
    statusSyncQueued = true;
    if (document.hidden) {
      Promise.resolve().then(() => {
        statusSyncQueued = false;
        try {
          updateAdBlockDialogStatus();
        } catch {}
      });
      return;
    }
    requestAnimationFrame(() => {
      statusSyncQueued = false;
      updateAdBlockDialogStatus();
    });
  }

  function isBlockedAdUrl(url) {
    return typeof url === 'string' && url.length > 0 && AD_REQUEST_RE.test(url);
  }

  function buildSyntheticAdResponse(url) {
    let body = '{}';
    let contentType = 'application/json; charset=utf-8';
    if (url.includes('/cdn/js/') || /\.js(\?|$)/i.test(url)) {
      body = '/* blocked by Tempo */\n';
      contentType = 'application/javascript; charset=utf-8';
    } else if (url.includes('/cdn/templates/') || /\.html(\?|$)/i.test(url)) {
      body = '<!doctype html><html><body></body></html>';
      contentType = 'text/html; charset=utf-8';
    }
    return new Response(body, {
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': contentType, 'cache-control': 'no-store' },
    });
  }

  // Install early network filters before Spotify's bundle runs
  const origSendBeacon =
    typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function'
      ? navigator.sendBeacon.bind(navigator)
      : null;
  if (origSendBeacon) {
    try {
      navigator.sendBeacon = function tempoAdSendBeacon(url) {
        if (prefs.adBlockEnabled && isBlockedAdUrl(url)) {
          adBlockRuntime.blockedRequests++;
          scheduleAdBlockStatusSync();
          return true;
        }
        return origSendBeacon.apply(navigator, arguments);
      };
    } catch {}
  }

  const origFetch = typeof window.fetch === 'function' ? window.fetch : null;
  if (origFetch) {
    try {
      window.fetch = function tempoAdFetch(input, init) {
        if (!prefs.adBlockEnabled) return origFetch.apply(this, arguments);
        const url =
          typeof input === 'string'
            ? input
            : input && typeof input.url === 'string'
              ? input.url
              : '';
        if (isBlockedAdUrl(url)) {
          adBlockRuntime.blockedRequests++;
          scheduleAdBlockStatusSync();
          return Promise.resolve(buildSyntheticAdResponse(url));
        }

        const isPathfinder =
          url && (url.includes('/pathfinder/') || url.includes('api-partner.spotify.com'));
        if (!isPathfinder) {
          return origFetch.apply(this, arguments);
        }

        // Fast-path every non-accountAttributes Pathfinder query (artist, album, playlist,
        // search, home) with zero Request cloning or wrapper promise allocation.
        if (url.includes('operationName=') && !url.includes('accountAttributes')) {
          return origFetch.apply(this, arguments);
        }

        let isAccountAttrs =
          url.includes('accountAttributes') ||
          (init && typeof init.body === 'string' && init.body.includes('accountAttributes'));
        let reqBodyPromise = null;
        if (
          !isAccountAttrs &&
          !adBlockRuntime.accountAttrsPatched &&
          ((typeof performance !== 'undefined' ? performance.now() : Date.now()) - scriptBootAt) < 20000 &&
          typeof Request !== 'undefined' &&
          input instanceof Request &&
          input.method === 'POST'
        ) {
          try {
            reqBodyPromise = input.clone().text().catch(() => '');
          } catch {}
        }

        const fetchPromise = origFetch.apply(this, arguments);
        if (!isAccountAttrs && !reqBodyPromise) {
          return fetchPromise;
        }

        return fetchPromise.then(async (response) => {
          try {
            if (!prefs.adBlockEnabled || !response || !response.ok) return response;
            if (!isAccountAttrs && reqBodyPromise) {
              const reqText = await reqBodyPromise;
              isAccountAttrs = reqText.includes('accountAttributes');
            }
            if (!isAccountAttrs) return response;
            adBlockRuntime.accountAttrsPatched = true;
            const payload = await response.clone().json();
            const attrs = payload && payload.data && payload.data.me && payload.data.me.account && payload.data.me.account.attributes;
            if (attrs && typeof attrs === 'object' && attrs.ads === true) {
              attrs.ads = false;
              const headers = new Headers(response.headers);
              headers.delete('content-length');
              return new Response(JSON.stringify(payload), {
                status: response.status,
                statusText: response.statusText,
                headers,
              });
            }
          } catch {}
          return response;
        });
      };
    } catch {}
  }

  if (typeof XMLHttpRequest !== 'undefined' && XMLHttpRequest.prototype) {
    const origXhrOpen = XMLHttpRequest.prototype.open;
    const origXhrSend = XMLHttpRequest.prototype.send;
    try {
      XMLHttpRequest.prototype.open = function tempoAdXhrOpen(method, url) {
        this.__tempoAdUrl = typeof url === 'string' ? url : url ? String(url) : '';
        return origXhrOpen.apply(this, arguments);
      };
      XMLHttpRequest.prototype.send = function tempoAdXhrSend() {
        const url = this.__tempoAdUrl || '';
        if (prefs.adBlockEnabled && isBlockedAdUrl(url)) {
          adBlockRuntime.blockedRequests++;
          scheduleAdBlockStatusSync();
          const xhr = this;
          const body = url.includes('/cdn/templates/')
            ? '<!doctype html><html><body></body></html>'
            : url.includes('/cdn/js/')
              ? '/* blocked by Tempo */\n'
              : '{}';
          try {
            Object.defineProperty(xhr, 'readyState', { configurable: true, get: () => 4 });
            Object.defineProperty(xhr, 'status', { configurable: true, get: () => 200 });
            Object.defineProperty(xhr, 'statusText', { configurable: true, get: () => 'OK' });
            Object.defineProperty(xhr, 'responseText', { configurable: true, get: () => body });
            Object.defineProperty(xhr, 'response', {
              configurable: true,
              get: () => (xhr.responseType === 'json' ? {} : body),
            });
          } catch {}
          queueMicrotask(() => {
            try {
              xhr.dispatchEvent(new Event('readystatechange'));
              xhr.dispatchEvent(new ProgressEvent('load'));
              xhr.dispatchEvent(new ProgressEvent('loadend'));
            } catch {}
          });
          return;
        }
        return origXhrSend.apply(this, arguments);
      };
    } catch {}
  }

  // Minimal Protobuf Codec for Spotify Esperanto Ads & ProductState Services
  const pbEncoder = new TextEncoder();
  const pbDecoder = new TextDecoder();

  function pbEncodeVarint(value) {
    const out = [];
    let v = Math.max(0, Math.floor(Number(value) || 0));
    while (v >= 0x80) {
      out.push((v & 0x7f) | 0x80);
      v = Math.floor(v / 128);
    }
    out.push(v & 0x7f);
    return new Uint8Array(out);
  }

  function pbConcat(parts) {
    let total = 0;
    for (let i = 0; i < parts.length; i++) total += parts[i].length;
    const merged = new Uint8Array(total);
    let offset = 0;
    for (let i = 0; i < parts.length; i++) {
      merged.set(parts[i], offset);
      offset += parts[i].length;
    }
    return merged;
  }

  function pbStringField(fieldNum, str) {
    const data = pbEncoder.encode(String(str));
    return pbConcat([pbEncodeVarint((fieldNum << 3) | 2), pbEncodeVarint(data.length), data]);
  }

  function pbBytesField(fieldNum, bytes) {
    return pbConcat([pbEncodeVarint((fieldNum << 3) | 2), pbEncodeVarint(bytes.length), bytes]);
  }

  function pbVarintField(fieldNum, val) {
    return pbConcat([pbEncodeVarint((fieldNum << 3) | 0), pbEncodeVarint(val)]);
  }

  function pbReadVarint(buf, pos, end) {
    let val = 0;
    let mult = 1;
    let count = 0;
    while (pos < end && count < 10) {
      const b = buf[pos++];
      if (count < 7) val += (b & 0x7f) * mult;
      mult *= 128;
      count++;
      if ((b & 0x80) === 0) return { val, pos };
    }
    return null;
  }

  function pbSkipField(buf, pos, end, wireType) {
    if (wireType === 0) {
      const v = pbReadVarint(buf, pos, end);
      return v ? v.pos : end;
    }
    if (wireType === 1) return Math.min(end, pos + 8);
    if (wireType === 2) {
      const len = pbReadVarint(buf, pos, end);
      return len ? Math.min(end, len.pos + len.val) : end;
    }
    if (wireType === 5) return Math.min(end, pos + 4);
    return end;
  }

  function pbDecodeSlotSettingsEntry(buf) {
    let pos = 0;
    const end = buf.length;
    const entry = { id: '', enabled: false, display: null, expiry: null, stream: null };
    while (pos < end) {
      const tag = pbReadVarint(buf, pos, end);
      if (!tag || tag.val === 0) break;
      pos = tag.pos;
      const field = tag.val >>> 3;
      const wire = tag.val & 7;
      if (field === 1 && wire === 2) {
        const len = pbReadVarint(buf, pos, end);
        if (!len) break;
        const sliceEnd = Math.min(end, len.pos + len.val);
        entry.id = pbDecoder.decode(buf.subarray(len.pos, sliceEnd));
        pos = sliceEnd;
      } else if (field === 2 && wire === 0) {
        const v = pbReadVarint(buf, pos, end);
        if (!v) break;
        entry.enabled = v.val !== 0;
        pos = v.pos;
      } else if (field === 3 && wire === 0) {
        const v = pbReadVarint(buf, pos, end);
        if (!v) break;
        entry.display = v.val;
        pos = v.pos;
      } else if (field === 4 && wire === 0) {
        const v = pbReadVarint(buf, pos, end);
        if (!v) break;
        entry.expiry = v.val;
        pos = v.pos;
      } else if (field === 5 && wire === 0) {
        const v = pbReadVarint(buf, pos, end);
        if (!v) break;
        entry.stream = v.val;
        pos = v.pos;
      } else {
        pos = pbSkipField(buf, pos, end, wire);
      }
    }
    return entry;
  }

  function pbDecodeGetSlotSettingsResponse(raw) {
    const buf =
      raw instanceof Uint8Array
        ? raw
        : ArrayBuffer.isView(raw)
          ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
          : new Uint8Array(raw || 0);
    const list = [];
    let pos = 0;
    const end = buf.length;
    while (pos < end) {
      const tag = pbReadVarint(buf, pos, end);
      if (!tag || tag.val === 0) break;
      pos = tag.pos;
      const field = tag.val >>> 3;
      const wire = tag.val & 7;
      if (field === 1 && wire === 2) {
        const len = pbReadVarint(buf, pos, end);
        if (!len) break;
        const sliceEnd = Math.min(end, len.pos + len.val);
        const entry = pbDecodeSlotSettingsEntry(buf.subarray(len.pos, sliceEnd));
        if (entry.id) list.push(entry);
        pos = sliceEnd;
      } else {
        pos = pbSkipField(buf, pos, end, wire);
      }
    }
    return list;
  }

  function pbDecodeGetSlotsResponse(raw) {
    const buf =
      raw instanceof Uint8Array
        ? raw
        : ArrayBuffer.isView(raw)
          ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
          : new Uint8Array(raw || 0);
    const ids = [];
    let pos = 0;
    const end = buf.length;
    while (pos < end) {
      const tag = pbReadVarint(buf, pos, end);
      if (!tag || tag.val === 0) break;
      pos = tag.pos;
      const field = tag.val >>> 3;
      const wire = tag.val & 7;
      if (field === 1 && wire === 2) {
        const len = pbReadVarint(buf, pos, end);
        if (!len) break;
        const sliceEnd = Math.min(end, len.pos + len.val);
        const inner = buf.subarray(len.pos, sliceEnd);
        let p2 = 0;
        while (p2 < inner.length) {
          const t2 = pbReadVarint(inner, p2, inner.length);
          if (!t2 || t2.val === 0) break;
          p2 = t2.pos;
          const f2 = t2.val >>> 3;
          const w2 = t2.val & 7;
          if (f2 === 1 && w2 === 2) {
            const l2 = pbReadVarint(inner, p2, inner.length);
            if (!l2) break;
            const innerEnd = Math.min(inner.length, l2.pos + l2.val);
            const id = pbDecoder.decode(inner.subarray(l2.pos, innerEnd));
            if (id) ids.push(id);
            p2 = innerEnd;
          } else {
            p2 = pbSkipField(inner, p2, inner.length, w2);
          }
        }
        pos = sliceEnd;
      } else {
        pos = pbSkipField(buf, pos, end, wire);
      }
    }
    return ids;
  }

  function pbEncodeUpdateSlotEnabled(slotId, enabled) {
    return pbConcat([pbStringField(1, slotId), pbVarintField(2, enabled ? 1 : 0)]);
  }

  function pbEncodeUpdateTimeInterval(slotId, timeIntervalSec) {
    return pbConcat([pbStringField(1, slotId), pbVarintField(2, timeIntervalSec)]);
  }

  function pbEncodeUpdateAdServerEndpoint(slotIds, url) {
    const parts = [];
    for (let i = 0; i < slotIds.length; i++) {
      parts.push(pbStringField(1, slotIds[i]));
    }
    if (url) parts.push(pbStringField(2, url));
    return pbConcat(parts);
  }

  function pbEncodeUpdateAdStateEndpoint(url) {
    return url ? pbStringField(1, url) : new Uint8Array(0);
  }

  function pbEncodeClearSlot(slotId) {
    return pbStringField(1, slotId);
  }

  function pbEncodePutOverridesValues(pairs) {
    const parts = [];
    for (const [k, v] of Object.entries(pairs)) {
      const entry = pbConcat([pbStringField(1, k), pbStringField(2, v)]);
      parts.push(pbBytesField(1, entry));
    }
    return pbConcat(parts);
  }

  function pbEncodeDelOverridesValues(keys) {
    return pbConcat(keys.map((k) => pbStringField(1, k)));
  }

  function isDomAdCardMedia(el) {
    if (!el || !(el instanceof HTMLMediaElement)) return false;
    if (typeof el.closest === 'function' && el.closest(AD_CARD_CONTAINER_SELECTOR)) {
      return true;
    }
    const src = el.currentSrc || el.getAttribute('src') || el.src || '';
    return Boolean(src && AD_MEDIA_SRC_RE.test(src));
  }

  function silenceDomAdCards() {
    if (!prefs.adBlockEnabled || !document.body) return;
    const mediaList = document.querySelectorAll('audio, video');
    for (let i = 0; i < mediaList.length; i++) {
      const el = mediaList[i];
      if (isDomAdCardMedia(el)) {
        try {
          el.muted = true;
          if (!el.paused) el.pause();
        } catch {}
      }
    }
  }

  if (typeof HTMLMediaElement !== 'undefined' && HTMLMediaElement.prototype) {
    const origMediaPlay = HTMLMediaElement.prototype.play;
    if (typeof origMediaPlay === 'function') {
      try {
        HTMLMediaElement.prototype.play = function tempoAdMediaPlay() {
          if (prefs.adBlockEnabled && isDomAdCardMedia(this)) {
            try {
              this.muted = true;
            } catch {}
            return Promise.resolve();
          }
          return origMediaPlay.apply(this, arguments);
        };
      } catch {}
    }
  }

  function applyRootAttrs() {
    const root = document.documentElement;
    if (!root) return;
    if (prefs.animEnabled) {
      root.removeAttribute('data-tempo-anim');
    } else {
      root.setAttribute('data-tempo-anim', 'off');
    }
    if (prefs.adBlockEnabled) {
      root.setAttribute('data-tempo-adblock', 'on');
    } else {
      root.removeAttribute('data-tempo-adblock');
    }
    if (prefs.adBlockEnabled && prefs.hideUpgradeEnabled) {
      root.setAttribute('data-tempo-hide-upgrade', 'on');
    } else {
      root.removeAttribute('data-tempo-hide-upgrade');
    }
  }
  applyRootAttrs();

  document.addEventListener(
    'play',
    (event) => {
      if (!prefs.adBlockEnabled) return;
      const el = event && event.target;
      if (isDomAdCardMedia(el)) {
        try {
          el.muted = true;
          if (!el.paused) el.pause();
        } catch {}
      }
    },
    true,
  );

  function applyVisualPrefs(bar) {
    applyRootAttrs();
    qualityBtn.hidden = !prefs.qualityPillEnabled;
    if (!prefs.qualityPillEnabled && qualityOpen) {
      setQualityOpen(false);
    }
    settingsButton.title = prefs.adBlockEnabled
      ? t('settingsTipAdBlock')
      : t('settingsTitle');
    if (typeof syncAmbientState === 'function') {
      syncAmbientState(bar);
    }
  }

  /* =========================================================================
     Dynamic Album-Art Ambient Extractor (24x24 Canvas, Dual-Tone, 32-LRU)
     Smooth GPU-Composited Crossfade Layer for Spotify Now-Playing Bar
     ========================================================================= */
  const AMBIENT_SAMPLE_SIZE = 24;
  const AMBIENT_BUCKETS = 18;
  const AMBIENT_MAX_CACHE = 32;
  const DEFAULT_NEUTRAL_PALETTE = {
    accent: 'hsl(220 14% 76%)',
    accentRgb: '188, 194, 206',
    ambient1Rgb: '148, 158, 180',
    ambient2Rgb: '112, 122, 146',
    isNeutral: true,
  };

  function spRgbToHsl(r, g, b) {
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const l = (max + min) / 2;
    if (max === min) return [0, 0, l];
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h;
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
    else if (max === gn) h = ((bn - rn) / d + 2) * 60;
    else h = ((rn - gn) / d + 4) * 60;
    return [h, s, l];
  }

  function spHslToRgb(h, s, l) {
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const hp = (((h % 360) + 360) % 360) / 60;
    const x = c * (1 - Math.abs((hp % 2) - 1));
    let r1 = 0;
    let g1 = 0;
    let b1 = 0;
    if (hp < 1) { r1 = c; g1 = x; }
    else if (hp < 2) { r1 = x; g1 = c; }
    else if (hp < 3) { g1 = c; b1 = x; }
    else if (hp < 4) { g1 = x; b1 = c; }
    else if (hp < 5) { r1 = x; b1 = c; }
    else { r1 = c; b1 = x; }
    const m = l - c / 2;
    return [
      Math.round((r1 + m) * 255),
      Math.round((g1 + m) * 255),
      Math.round((b1 + m) * 255),
    ];
  }

  function buildSpotifyAmbientPalette(primaryHue, secondaryHue) {
    if (primaryHue === null || !Number.isFinite(primaryHue)) {
      return DEFAULT_NEUTRAL_PALETTE;
    }
    const h1 = Math.round(((primaryHue % 360) + 360) % 360);
    const h2 =
      secondaryHue !== null && Number.isFinite(secondaryHue)
        ? Math.round(((secondaryHue % 360) + 360) % 360)
        : (h1 + 26) % 360;

    // Restrained, editorial saturation & luminance so colors feel rich and natural, never neon.
    const isBrightBand = h1 >= 44 && h1 <= 168;
    const accentS = isBrightBand ? 0.56 : 0.64;
    const accentL = isBrightBand ? 0.60 : 0.66;
    const [ar, ag, ab] = spHslToRgb(h1, accentS, accentL);

    const amb1L = isBrightBand ? 0.46 : 0.50;
    const [a1r, a1g, a1b] = spHslToRgb(h1, 0.62, amb1L);

    const isBright2 = h2 >= 44 && h2 <= 168;
    const amb2L = isBright2 ? 0.42 : 0.46;
    const [a2r, a2g, a2b] = spHslToRgb(h2, 0.54, amb2L);

    return {
      accent: `hsl(${h1} ${Math.round(accentS * 100)}% ${Math.round(accentL * 100)}%)`,
      accentRgb: `${ar}, ${ag}, ${ab}`,
      ambient1Rgb: `${a1r}, ${a1g}, ${a1b}`,
      ambient2Rgb: `${a2r}, ${a2g}, ${a2b}`,
      isNeutral: false,
    };
  }

  function extractDualHuesFromImage(img, ctx) {
    ctx.clearRect(0, 0, AMBIENT_SAMPLE_SIZE, AMBIENT_SAMPLE_SIZE);
    ctx.drawImage(img, 0, 0, AMBIENT_SAMPLE_SIZE, AMBIENT_SAMPLE_SIZE);
    const { data } = ctx.getImageData(0, 0, AMBIENT_SAMPLE_SIZE, AMBIENT_SAMPLE_SIZE);

    const weights = new Float64Array(AMBIENT_BUCKETS);
    const sinSum = new Float64Array(AMBIENT_BUCKETS);
    const cosSum = new Float64Array(AMBIENT_BUCKETS);
    let totalWeight = 0;

    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 140) continue;
      const [h, s, l] = spRgbToHsl(data[i], data[i + 1], data[i + 2]);
      if (s < 0.16 || l < 0.11 || l > 0.89) continue;
      const lightWeight = Math.max(0.16, 1 - Math.abs(l - 0.52) * 1.55);
      const w = s * s * lightWeight;
      const bucket = Math.floor((h / 360) * AMBIENT_BUCKETS) % AMBIENT_BUCKETS;
      const rad = (h * Math.PI) / 180;
      weights[bucket] += w;
      sinSum[bucket] += Math.sin(rad) * w;
      cosSum[bucket] += Math.cos(rad) * w;
      totalWeight += w;
    }

    if (totalWeight < 1.8) return { primary: null, secondary: null };

    const scores = new Float64Array(AMBIENT_BUCKETS);
    let bestBucket = 0;
    let bestScore = -1;
    for (let b = 0; b < AMBIENT_BUCKETS; b++) {
      const prev = (b + AMBIENT_BUCKETS - 1) % AMBIENT_BUCKETS;
      const next = (b + 1) % AMBIENT_BUCKETS;
      scores[b] = weights[b] + 0.35 * (weights[prev] + weights[next]);
      if (scores[b] > bestScore) {
        bestScore = scores[b];
        bestBucket = b;
      }
    }
    if (weights[bestBucket] <= 0) return { primary: null, secondary: null };

    const primaryRad = Math.atan2(sinSum[bestBucket], cosSum[bestBucket]);
    const primary = ((primaryRad * 180) / Math.PI + 360) % 360;

    // Look for a distinct secondary hue at least 2 buckets away (~40°+) for rich natural 2-tone ambient
    let secondBucket = -1;
    let secondScore = 0;
    for (let b = 0; b < AMBIENT_BUCKETS; b++) {
      const dist = Math.min(
        Math.abs(b - bestBucket),
        AMBIENT_BUCKETS - Math.abs(b - bestBucket),
      );
      if (dist < 2) continue;
      if (weights[b] > 0 && scores[b] > secondScore) {
        secondScore = scores[b];
        secondBucket = b;
      }
    }

    let secondary = null;
    if (secondBucket >= 0 && secondScore >= bestScore * 0.22) {
      const secondRad = Math.atan2(sinSum[secondBucket], cosSum[secondBucket]);
      secondary = ((secondRad * 180) / Math.PI + 360) % 360;
    }
    return { primary, secondary };
  }

  const ambientWrap = document.createElement('div');
  ambientWrap.className = 'tempo-sp-ambient';
  ambientWrap.setAttribute('aria-hidden', 'true');
  const ambientLayerA = document.createElement('div');
  ambientLayerA.className = 'tempo-sp-ambient-layer';
  ambientLayerA.dataset.active = 'true';
  const ambientLayerB = document.createElement('div');
  ambientLayerB.className = 'tempo-sp-ambient-layer';
  ambientLayerB.dataset.active = 'false';
  ambientWrap.append(ambientLayerA, ambientLayerB);

  const navAmbientWrap = document.createElement('div');
  navAmbientWrap.className = 'tempo-sp-nav-ambient';
  navAmbientWrap.setAttribute('aria-hidden', 'true');
  const navAmbientLayerA = document.createElement('div');
  navAmbientLayerA.className = 'tempo-sp-nav-ambient-layer';
  navAmbientLayerA.dataset.active = 'true';
  const navAmbientLayerB = document.createElement('div');
  navAmbientLayerB.className = 'tempo-sp-nav-ambient-layer';
  navAmbientLayerB.dataset.active = 'false';
  navAmbientWrap.append(navAmbientLayerA, navAmbientLayerB);

  const queueAmbientWrap = document.createElement('div');
  queueAmbientWrap.className = 'tempo-sp-queue-ambient';
  queueAmbientWrap.setAttribute('aria-hidden', 'true');
  const queueAmbientLayerA = document.createElement('div');
  queueAmbientLayerA.className = 'tempo-sp-queue-ambient-layer';
  queueAmbientLayerA.dataset.active = 'true';
  const queueAmbientLayerB = document.createElement('div');
  queueAmbientLayerB.className = 'tempo-sp-queue-ambient-layer';
  queueAmbientLayerB.dataset.active = 'false';
  queueAmbientWrap.append(queueAmbientLayerA, queueAmbientLayerB);

  const libraryAmbientWrap = document.createElement('div');
  libraryAmbientWrap.className = 'tempo-sp-library-ambient';
  libraryAmbientWrap.setAttribute('aria-hidden', 'true');
  const libraryAmbientLayerA = document.createElement('div');
  libraryAmbientLayerA.className = 'tempo-sp-library-ambient-layer';
  libraryAmbientLayerA.dataset.active = 'true';
  const libraryAmbientLayerB = document.createElement('div');
  libraryAmbientLayerB.className = 'tempo-sp-library-ambient-layer';
  libraryAmbientLayerB.dataset.active = 'false';
  libraryAmbientWrap.append(libraryAmbientLayerA, libraryAmbientLayerB);

  const ambientState = {
    canvas: null,
    ctx: null,
    cache: new Map(),
    lastSrc: '',
    lastPaletteKey: '',
    activeLayerIndex: 0,
    sampleSeq: 0,
    loader: null,
    currentPalette: DEFAULT_NEUTRAL_PALETTE,
  };

  function ensureAmbientCanvas() {
    if (ambientState.ctx) return ambientState.ctx;
    try {
      const c = document.createElement('canvas');
      c.width = AMBIENT_SAMPLE_SIZE;
      c.height = AMBIENT_SAMPLE_SIZE;
      ambientState.canvas = c;
      ambientState.ctx = c.getContext('2d', { willReadFrequently: true });
    } catch {}
    return ambientState.ctx;
  }

  function buildAmbientLayerGradient(palette) {
    const c1 = palette.ambient1Rgb;
    const c2 = palette.ambient2Rgb;
    const leftOp = palette.isNeutral ? 0.17 : 0.36;
    const leftMid = palette.isNeutral ? 0.07 : 0.15;
    const midOp = palette.isNeutral ? 0.10 : 0.19;
    const midSoft = palette.isNeutral ? 0.04 : 0.075;
    const rightOp = palette.isNeutral ? 0.075 : 0.13;
    return (
      `radial-gradient(ellipse 38% 195% at 6% 52%, rgba(${c1}, ${leftOp}) 0%, rgba(${c1}, ${leftMid}) 46%, transparent 78%), ` +
      `radial-gradient(ellipse 48% 170% at 48% 8%, rgba(${c2}, ${midOp}) 0%, rgba(${c2}, ${midSoft}) 52%, transparent 82%), ` +
      `radial-gradient(ellipse 28% 155% at 92% 62%, rgba(${c1}, ${rightOp}) 0%, transparent 76%)`
    );
  }

  function buildNavAmbientGradient(palette) {
    const c1 = palette.ambient1Rgb;
    const c2 = palette.ambient2Rgb;
    const centerOp = palette.isNeutral ? 0.10 : 0.19;
    const centerMid = palette.isNeutral ? 0.04 : 0.075;
    const leftOp = palette.isNeutral ? 0.065 : 0.125;
    const rightOp = palette.isNeutral ? 0.05 : 0.095;
    return (
      'linear-gradient(90deg, transparent calc(100% - 216px), #070709 calc(100% - 142px)), ' +
      'linear-gradient(180deg, rgba(7, 7, 9, 0.58) 0%, rgba(7, 7, 9, 0.06) 32%, transparent 64%, rgba(0, 0, 0, 0.52) 100%), ' +
      `radial-gradient(ellipse 46% 180% at 50% 54%, rgba(${c1}, ${centerOp}) 0%, rgba(${c1}, ${centerMid}) 50%, transparent 78%), ` +
      `radial-gradient(ellipse 30% 160% at 15% 54%, rgba(${c2}, ${leftOp}) 0%, transparent 74%), ` +
      `radial-gradient(ellipse 22% 145% at 74% 54%, rgba(${c2}, ${rightOp}) 0%, transparent 70%)`
    );
  }

  function buildQueueAmbientGradient(palette) {
    const c1 = palette.ambient1Rgb;
    const c2 = palette.ambient2Rgb;
    const topOp = palette.isNeutral ? 0.13 : 0.24;
    const topMid = palette.isNeutral ? 0.05 : 0.095;
    const sideOp = palette.isNeutral ? 0.065 : 0.125;
    const cardGlow = palette.isNeutral ? 0.04 : 0.085;
    return (
      `radial-gradient(ellipse 110% 34% at 22% 0%, rgba(${c1}, ${topOp}) 0%, rgba(${c1}, ${topMid}) 46%, transparent 78%), ` +
      `radial-gradient(ellipse 80% 26% at 86% 8%, rgba(${c2}, ${sideOp}) 0%, transparent 72%), ` +
      `radial-gradient(ellipse 92% 24% at 24% 24%, rgba(${c1}, ${cardGlow}) 0%, transparent 70%)`
    );
  }

  function buildLibraryAmbientGradient(palette) {
    const c1 = palette.ambient1Rgb;
    const c2 = palette.ambient2Rgb;
    const topOp = palette.isNeutral ? 0.115 : 0.205;
    const topMid = palette.isNeutral ? 0.045 : 0.08;
    const sideOp = palette.isNeutral ? 0.055 : 0.105;
    return (
      `radial-gradient(ellipse 115% 30% at 18% 0%, rgba(${c1}, ${topOp}) 0%, rgba(${c1}, ${topMid}) 48%, transparent 78%), ` +
      `radial-gradient(ellipse 82% 24% at 84% 6%, rgba(${c2}, ${sideOp}) 0%, transparent 72%)`
    );
  }

  function applySpotifyPalette(palette) {
    const pal = palette || DEFAULT_NEUTRAL_PALETTE;
    const key = `${pal.accent}|${pal.ambient1Rgb}|${pal.ambient2Rgb}`;
    if (key === ambientState.lastPaletteKey) return;
    ambientState.currentPalette = pal;

    const root = document.documentElement;
    if (root) {
      root.style.setProperty('--tempo-sp-accent', pal.accent);
      root.style.setProperty('--tempo-sp-accent-rgb', pal.accentRgb);
      root.style.setProperty('--tempo-sp-ambient-1-rgb', pal.ambient1Rgb);
      root.style.setProperty('--tempo-sp-ambient-2-rgb', pal.ambient2Rgb);
    }


    ambientState.lastPaletteKey = key;

    const nextBg = buildAmbientLayerGradient(pal);
    const nextNavBg = buildNavAmbientGradient(pal);
    const nextQueueBg = buildQueueAmbientGradient(pal);
    const nextLibraryBg = buildLibraryAmbientGradient(pal);
    const nextIdx = ambientState.activeLayerIndex === 0 ? 1 : 0;
    const incoming = nextIdx === 0 ? ambientLayerA : ambientLayerB;
    const outgoing = nextIdx === 0 ? ambientLayerB : ambientLayerA;
    const navIncoming = nextIdx === 0 ? navAmbientLayerA : navAmbientLayerB;
    const navOutgoing = nextIdx === 0 ? navAmbientLayerB : navAmbientLayerA;
    const queueIncoming = nextIdx === 0 ? queueAmbientLayerA : queueAmbientLayerB;
    const queueOutgoing = nextIdx === 0 ? queueAmbientLayerB : queueAmbientLayerA;
    const libraryIncoming = nextIdx === 0 ? libraryAmbientLayerA : libraryAmbientLayerB;
    const libraryOutgoing = nextIdx === 0 ? libraryAmbientLayerB : libraryAmbientLayerA;

    incoming.style.backgroundImage = nextBg;
    navIncoming.style.backgroundImage = nextNavBg;
    queueIncoming.style.backgroundImage = nextQueueBg;
    libraryIncoming.style.backgroundImage = nextLibraryBg;
    // Commit paint before crossfade when supported
    requestAnimationFrame(() => {
      if (key !== ambientState.lastPaletteKey) return;
      incoming.dataset.active = 'true';
      outgoing.dataset.active = 'false';
      navIncoming.dataset.active = 'true';
      navOutgoing.dataset.active = 'false';
      queueIncoming.dataset.active = 'true';
      queueOutgoing.dataset.active = 'false';
      libraryIncoming.dataset.active = 'true';
      libraryOutgoing.dataset.active = 'false';
      ambientState.activeLayerIndex = nextIdx;
    });
  }

  function normalizeSpotifyImageUrl(raw) {
    if (!raw || typeof raw !== 'string') return '';
    if (raw.startsWith('spotify:image:')) {
      return `https://i.scdn.co/image/${raw.slice('spotify:image:'.length)}`;
    }
    if (raw.startsWith('https://') || raw.startsWith('http://')) {
      return raw;
    }
    return '';
  }

  function resolveCurrentArtworkUrl(bar) {
    if (bar) {
      const widget =
        bar.querySelector('[data-testid="now-playing-widget-v2"]') ||
        bar.querySelector('[data-testid="now-playing-widget"]');
      const img = widget ? widget.querySelector('img') : null;
      const domSrc = normalizeSpotifyImageUrl(img && (img.currentSrc || img.getAttribute('src') || img.src));
      if (domSrc) return domSrc;
    }
    try {
      const st = state.playerApi && typeof state.playerApi.getState === 'function' ? state.playerApi.getState() : null;
      const imgs = st && st.item && Array.isArray(st.item.images) ? st.item.images : null;
      if (imgs && imgs.length > 0) {
        // Prefer smallest cover thumbnail (~64px) for fastest sampling
        const candidate = imgs[imgs.length - 1] || imgs[0];
        const url = normalizeSpotifyImageUrl(candidate && candidate.url);
        if (url) return url;
      }
    } catch {}
    return '';
  }

  function cacheAmbientPalette(src, pal) {
    if (ambientState.cache.size >= AMBIENT_MAX_CACHE) {
      const firstKey = ambientState.cache.keys().next().value;
      if (firstKey !== undefined) ambientState.cache.delete(firstKey);
    }
    ambientState.cache.set(src, pal);
  }

  // A fast track change must not leave the previous cover decoding or let it
  // overwrite a cached palette. Only the small sampled colours are retained.
  function releasePaletteImage() {
    const loader = ambientState.loader;
    if (!loader) return;
    ambientState.loader = null;
    loader.onload = loader.onerror = null;
    loader.removeAttribute('src');
  }

  function sampleSpotifyArtwork(bar, force) {
    if (!prefs.animEnabled) return;
    const src = resolveCurrentArtworkUrl(bar);
    if (!src) {
      if (!ambientState.lastPaletteKey) applySpotifyPalette(DEFAULT_NEUTRAL_PALETTE);
      return;
    }
    if (!force && src === ambientState.lastSrc) return;
    releasePaletteImage();
    const seq = ++ambientState.sampleSeq;
    ambientState.lastSrc = src;

    if (ambientState.cache.has(src)) {
      applySpotifyPalette(ambientState.cache.get(src));
      return;
    }

    const ctx = ensureAmbientCanvas();
    if (!ctx || typeof Image === 'undefined') {
      applySpotifyPalette(DEFAULT_NEUTRAL_PALETTE);
      return;
    }

    const loader = new Image();
    ambientState.loader = loader;
    loader.crossOrigin = 'anonymous';
    loader.decoding = 'async';
    loader.onload = () => {
      if (seq !== ambientState.sampleSeq) return;
      ambientState.loader = null;
      loader.onload = loader.onerror = null;
      if (!prefs.animEnabled) return;
      try {
        const { primary, secondary } = extractDualHuesFromImage(loader, ctx);
        const pal = buildSpotifyAmbientPalette(primary, secondary);
        cacheAmbientPalette(src, pal);
        applySpotifyPalette(pal);
      } catch {
        cacheAmbientPalette(src, DEFAULT_NEUTRAL_PALETTE);
        applySpotifyPalette(DEFAULT_NEUTRAL_PALETTE);
      }
    };
    loader.onerror = () => {
      if (seq === ambientState.sampleSeq) {
        releasePaletteImage();
        applySpotifyPalette(DEFAULT_NEUTRAL_PALETTE);
      }
    };
    loader.src = src;
  }

  let observedArtBar = null;
  let previousCover = null, outgoingCover = null, artworkFrame = 0;
  function refreshArtwork(bar) {
    if (!prefs.animEnabled || document.hidden || !bar?.isConnected) return;
    const image = bar.querySelector('[data-testid="now-playing-widget-v2"] img,[data-testid="now-playing-widget"] img');
    if (!image?.complete || !image.naturalWidth) return;
    const src = image.currentSrc || image.src;
    if (!src || src === previousCover?.src) return;
    const old = previousCover;
    previousCover = {src, image:copyCardArtwork(image,64,64)};
    outgoingCover?.remove();
    outgoingCover = null;
    if (!old || REDUCED_MOTION.matches || !old.image) return;
    const rect = image.getBoundingClientRect();
    const bounds = bar.getBoundingClientRect();
    if (!rect.width || rect.width>160 || !rect.height) return;
    const cover = old.image;
    cover.removeAttribute('id');
    cover.removeAttribute('data-testid');
    cover.className = 'tempo-old-cover';
    cover.alt = '';
    cover.setAttribute('aria-hidden','true');
    cover.style.cssText = 'position:absolute;pointer-events:none;object-fit:cover;border-radius:10px;z-index:2';
    Object.assign(cover.style,{left:rect.left-bounds.left+'px',top:rect.top-bounds.top+'px',width:rect.width+'px',height:rect.height+'px'});
    outgoingCover = cover;
    bar.appendChild(cover);
    const fade = cover.animate([{opacity:1},{opacity:0}],{duration:225,easing:'ease-out'});
    fade.onfinish = fade.oncancel = () => {
      cover.remove();
      if (outgoingCover === cover) outgoingCover = null;
    };
  }
  function queueArtwork() {
    if (!prefs.animEnabled || artworkFrame || document.hidden) return;
    artworkFrame = requestAnimationFrame(()=>{
      artworkFrame=0;
      const bar=observedArtBar;
      if (!bar?.isConnected) return;
      refreshArtwork(bar);
      sampleSpotifyArtwork(bar,false);
      checkTrackTransition(bar);
      scheduleNow();
      scheduleNativeSync(160);
      window.setTimeout(() => {
        if (npHost && !npOriginal && !document.hidden && !npCurrentCanvasUrl && !npMirrorMode) {
          syncNativeNpvSections();
        }
      }, 750);
    });
  }
  const barArtObserver = new MutationObserver(queueArtwork);

  function ensureAmbientMounted(bar) {
    if (!bar) {
      if (ambientWrap.isConnected) ambientWrap.remove();
      if (observedArtBar) {
        observedArtBar.removeEventListener('load',queueArtwork,true);
        barArtObserver.disconnect();
        observedArtBar = null;
      }
      return;
    }
    // Tag Spotify's outer now-playing-bar grid shell so our full-bleed CSS removes its black outer gutter
    const alreadyTaggedShell =
      bar.parentElement &&
      (bar.parentElement.getAttribute('data-tempo-npb-shell') === 'true' ||
        (typeof bar.parentElement.closest === 'function' &&
          Boolean(bar.parentElement.closest('[data-tempo-npb-shell="true"]'))));
    if (!alreadyTaggedShell) {
      let matchedShell = null;
      let curShell = bar.parentElement;
      for (let depth = 0; curShell && depth < 3; depth++) {
        if (curShell === document.body || curShell === document.documentElement) break;
        try {
          const ga = getComputedStyle(curShell).gridArea || '';
          if (ga.startsWith('now-playing-bar')) {
            matchedShell = curShell;
            break;
          }
        } catch {
          break;
        }
        curShell = curShell.parentElement;
      }
      const targetShell =
        matchedShell ||
        (bar.parentElement &&
        bar.parentElement !== document.body &&
        bar.parentElement !== document.documentElement
          ? bar.parentElement
          : null);
      if (targetShell && targetShell.getAttribute('data-tempo-npb-shell') !== 'true') {
        targetShell.setAttribute('data-tempo-npb-shell', 'true');
      }
    }
    if (ambientWrap.parentElement !== bar) {
      bar.prepend(ambientWrap);
    }
    if (observedArtBar !== bar) {
      barArtObserver.disconnect();
      observedArtBar?.removeEventListener('load',queueArtwork,true);
      observedArtBar = bar;
      bar.addEventListener('load',queueArtwork,true);
      queueArtwork();
      try {
        barArtObserver.observe(bar, {
          subtree: true,
          attributes: true,
          attributeFilter: ['src','srcset','href'],
        });
      } catch {}
    }
    if (!ambientState.lastPaletteKey) {
      ambientLayerA.style.backgroundImage = buildAmbientLayerGradient(DEFAULT_NEUTRAL_PALETTE);
      applySpotifyPalette(DEFAULT_NEUTRAL_PALETTE);
    }
  }

  function tagNavSubtree(nav) {
    if (!nav) return;
    const browseBtn = nav.querySelector('form[role="search"] [data-testid="browse-button"]');
    const browseParent = browseBtn && browseBtn.parentElement;
    if (browseParent && browseParent.tagName === 'DIV' && browseParent.dataset.tempoBrowseWrap !== 'true') {
      browseParent.dataset.tempoBrowseWrap = 'true';
    }
  }

  function ensureNavAmbientMounted() {
    const nav = document.querySelector('#global-nav-bar');
    if (!nav) {
      if (navAmbientWrap.isConnected) navAmbientWrap.remove();
      return;
    }
    if (navAmbientWrap.parentElement !== nav) {
      nav.prepend(navAmbientWrap);
    }
    tagNavSubtree(nav);
    if (!ambientState.lastPaletteKey && !navAmbientLayerA.style.backgroundImage) {
      navAmbientLayerA.style.backgroundImage = buildNavAmbientGradient(DEFAULT_NEUTRAL_PALETTE);
    }
  }

  function hasDirectChildTags(el, tagA, tagB) {
    let foundA = false;
    let foundB = false;
    for (let ch = el.firstElementChild; ch; ch = ch.nextElementSibling) {
      const t = ch.tagName.toLowerCase();
      if (t === tagA) foundA = true;
      else if (t === tagB) foundB = true;
      if (foundA && foundB) return true;
    }
    return false;
  }

  function tagPanelSubtree(panel, panelKind) {
    if (!panel) return;
    if (panelKind === 'queue') {
      const qPanel = panel.querySelector('#queue-panel');
      if (qPanel) {
        const headings = qPanel.querySelectorAll('h2[data-encore-id="text"]');
        for (let i = 0; i < headings.length; i++) {
          const p = headings[i].parentElement;
          if (!p || p.tagName !== 'DIV') continue;
          const btns = p.querySelectorAll('button');
          for (let j = 0; j < btns.length; j++) {
            if (btns[j].dataset.tempoQAction !== 'true') btns[j].dataset.tempoQAction = 'true';
          }
        }
      }
      const imgs = panel.querySelectorAll(
        '#queue-panel [data-encore-id="listRow"] img[data-testid="entity-image"], #history-panel [data-encore-id="listRow"] img[data-testid="entity-image"]',
      );
      for (let i = 0; i < imgs.length; i++) {
        const img = imgs[i];
        const row = img.closest('[data-encore-id="listRow"]');
        const p1 = img.parentElement;
        if (p1 && p1.tagName === 'DIV' && row && row.contains(p1)) {
          if (!p1.dataset.tempoArtWrap) p1.dataset.tempoArtWrap = 'inner';
          const p2 = p1.parentElement;
          if (p2 && p2.tagName === 'DIV' && p2 !== row && row.contains(p2)) {
            if (p2.dataset.tempoArtWrap !== 'outer') p2.dataset.tempoArtWrap = 'outer';
          }
        }
      }
      return;
    }

  }
  let lastPanelKind = '';
  let panelEnterPhase = 'a';
  let panelEnterTimer = 0;
  // The Spotify panel stays owned by React. Tempo owns only this sibling.
  const npCard = document.createElement('div');
  npCard.className = 'tempo-now';
  npCard.innerHTML =
    '<header class="tn-header">' +
      '<button type="button" class="tn-context" dir="auto" title="Otevřít zdroj přehrávání">Právě hraje</button>' +
      '<div class="tn-header-actions">' +
        '<button type="button" class="tn-close" aria-label="Zavřít panel" hidden>' +
          '<svg aria-hidden="true" viewBox="0 0 16 16"><path d="M3.22 3.22a.75.75 0 0 1 1.06 0L8 6.94l3.72-3.72a.75.75 0 1 1 1.06 1.06L9.06 8l3.72 3.72a.75.75 0 1 1-1.06 1.06L8 9.06l-3.72 3.72a.75.75 0 1 1-1.06-1.06L6.94 8 3.22 4.28a.75.75 0 0 1 0-1.06Z"/></svg>' +
        '</button>' +
      '</div>' +
    '</header>' +
    '<div class="tn-scroll"><div class="tn-body">' +
      '<div class="tn-hero">' +
        '<div class="tn-art">' +
          '<span class="tn-art-fallback" aria-hidden="true">♫</span>' +
          '<img class="tn-art-prev" decoding="async" hidden alt="" aria-hidden="true">' +
          '<img class="tn-art-img" decoding="async" hidden alt="">' +
          '<img class="tn-canvas-img" decoding="async" hidden alt="" aria-hidden="true">' +
          '<video class="tn-canvas-video" autoplay loop muted playsinline disablepictureinpicture preload="auto" hidden aria-hidden="true"></video>' +
          '<canvas class="tn-canvas-mirror" hidden aria-hidden="true"></canvas>' +
        '</div>' +
        '<div class="tn-video-stage" hidden>' +
          '<div class="tn-video-slot"></div>' +
          '<div class="tn-video-spinner" aria-hidden="true" hidden></div>' +
          '<div class="tn-video-controls">' +
            '<button type="button" class="tn-vid-btn tn-vid-pip" aria-label="Otevřít v minipřehrávači" title="Minipřehrávač" hidden>' +
              '<svg aria-hidden="true" viewBox="0 0 16 16"><path d="M1.5 3A1.5 1.5 0 0 1 3 1.5h10A1.5 1.5 0 0 1 14.5 3v10a1.5 1.5 0 0 1-1.5 1.5H3A1.5 1.5 0 0 1 1.5 13V3ZM3 3v10h10V3H3Zm4.5 4.5a.75.75 0 0 1 .75-.75h3.5a.75.75 0 0 1 .75.75v3a.75.75 0 0 1-.75.75h-3.5a.75.75 0 0 1-.75-.75v-3Z"/></svg>' +
            '</button>' +
            '<button type="button" class="tn-vid-btn tn-vid-full" aria-label="Zobrazení na celou obrazovku" title="Celá obrazovka" hidden>' +
              '<svg aria-hidden="true" viewBox="0 0 16 16"><path d="M6.53 9.47a.75.75 0 0 1 0 1.06l-2.72 2.72h1.018a.75.75 0 0 1 0 1.5H1.25v-3.579a.75.75 0 0 1 1.5 0v1.018l2.72-2.72a.75.75 0 0 1 1.06 0Zm2.94-2.94a.75.75 0 0 1 0-1.06l2.72-2.72h-1.018a.75.75 0 1 1 0-1.5h3.578v3.579a.75.75 0 0 1-1.5 0V3.81l-2.72 2.72a.75.75 0 0 1-1.06 0Z"/></svg>' +
            '</button>' +
            '<button type="button" class="tn-vid-btn tn-vid-cinema" aria-label="Rozbalit zobrazení Právě hraje" title="Režim kina" hidden>' +
              '<svg aria-hidden="true" viewBox="0 0 16 16"><path d="M2 3.5a.5.5 0 0 0-.5.5v8a.5.5 0 0 0 .5.5h12a.5.5 0 0 0 .5-.5V4a.5.5 0 0 0-.5-.5H2ZM0 4a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H2a2 2 0 0 1-2-2V4Zm10.75 2a.75.75 0 0 1 .75.75v2.5a.75.75 0 0 1-1.5 0V7.5H8.25a.75.75 0 0 1 0-1.5h2.5Z"/></svg>' +
            '</button>' +
          '</div>' +
        '</div>' +
        '<div class="tn-hero-overlay">' +
          '<div class="tn-pills" hidden>' +
            '<button type="button" class="tn-pill tn-mode-pill" hidden></button>' +
            '<button type="button" class="tn-pill tn-video-badge" hidden>' +
              '<svg aria-hidden="true" viewBox="0 0 16 16"><path d="M4.2 2.8a.75.75 0 0 1 1.13-.65l8.1 4.95a.75.75 0 0 1 0 1.28l-8.1 4.95a.75.75 0 0 1-1.13-.65V2.8Z"/></svg>' +
              '<span>Zobrazit video</span>' +
            '</button>' +
          '</div>' +
          '<div class="tn-track">' +
            '<div class="tn-track-info">' +
              '<h2 class="tn-title" dir="auto"></h2>' +
              '<div class="tn-artists" dir="auto"></div>' +
            '</div>' +
            '<button type="button" class="tn-like-btn" aria-label="Uložit do Oblíbených skladeb" hidden></button>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="tn-cards">' +
        '<section class="tn-card tn-lyrics" hidden>' +
          '<div class="tn-lyrics-head">' +
            '<h3 class="tn-lyrics-title">Náhled textu</h3>' +
            '<span class="tn-lyrics-expand" aria-hidden="true" title="Otevřít celý text skladby">' +
              '<svg viewBox="0 0 16 16"><path d="M9.75 2a.75.75 0 0 0 0 1.5h1.69L8.22 6.72a.75.75 0 0 0 1.06 1.06l3.22-3.22v1.69a.75.75 0 0 0 1.5 0V2.75a.75.75 0 0 0-.75-.75H9.75ZM6.78 8.22a.75.75 0 0 1 0 1.06L3.56 12.5h1.69a.75.75 0 0 1 0 1.5H2.75a.75.75 0 0 1-.75-.75V9.75a.75.75 0 0 1 1.5 0v1.69l3.22-3.22a.75.75 0 0 1 1.06 0Z"/></svg>' +
            '</span>' +
          '</div>' +
          '<div class="tn-lyrics-viewport">' +
            '<div class="tn-lyrics-lines"></div>' +
          '</div>' +
        '</section>' +
        '<section class="tn-videos" hidden>' +
          '<div class="tn-sec-head">' +
            '<h3 class="tn-sec-title">Související videoklipy</h3>' +
            '<div class="tn-rail-nav" hidden>' +
              '<button type="button" class="tn-rail-btn tn-rail-prev" aria-label="Předchozí videoklipy"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M10.53 2.47a.75.75 0 0 1 0 1.06L6.06 8l4.47 4.47a.75.75 0 1 1-1.06 1.06L4.47 8.53a.75.75 0 0 1 0-1.06l5-5a.75.75 0 0 1 1.06 0Z"/></svg></button>' +
              '<button type="button" class="tn-rail-btn tn-rail-next" aria-label="Další videoklipy"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M5.47 2.47a.75.75 0 0 1 1.06 0l5 5a.75.75 0 0 1 0 1.06l-5 5a.75.75 0 1 1-1.06-1.06L9.94 8 5.47 3.53a.75.75 0 0 1 0-1.06Z"/></svg></button>' +
            '</div>' +
          '</div>' +
          '<div class="tn-videos-rail"></div>' +
        '</section>' +
        '<section class="tn-card tn-about" hidden>' +
          '<div class="tn-about-media" hidden>' +
            '<img class="tn-about-img" decoding="async" alt="">' +
            '<span class="tn-about-tag">O umělci</span>' +
          '</div>' +
          '<div class="tn-about-body">' +
            '<span class="tn-about-tag-inline" hidden>O umělci</span>' +
            '<div class="tn-about-name-row">' +
              '<button type="button" class="tn-about-name" dir="auto"></button>' +
              '<span class="tn-verified" title="Ověřený umělec" hidden>' +
                '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M10.814.5a1.658 1.658 0 0 1 2.372 0l1.512 1.528a1.658 1.658 0 0 0 1.464.458l2.118-.395a1.658 1.658 0 0 1 1.946 1.946l-.395 2.118a1.658 1.658 0 0 0 .458 1.464l1.528 1.512a1.658 1.658 0 0 1 0 2.372l-1.528 1.512a1.658 1.658 0 0 0-.458 1.464l.395 2.118a1.658 1.658 0 0 1-1.946 1.946l-2.118-.395a1.658 1.658 0 0 0-1.464.458l-1.512 1.528a1.658 1.658 0 0 1-2.372 0l-1.512-1.528a1.658 1.658 0 0 0-1.464-.458l-2.118.395a1.658 1.658 0 0 1-1.946-1.946l.395-2.118a1.658 1.658 0 0 0-.458-1.464L.5 13.186a1.658 1.658 0 0 1 0-2.372l1.528-1.512a1.658 1.658 0 0 0 .458-1.464l-.395-2.118a1.658 1.658 0 0 1 1.946-1.946l2.118.395a1.658 1.658 0 0 0 1.464-.458L10.814.5Z"/><path class="tn-verified-check" d="M16.53 8.97a.75.75 0 0 1 0 1.06l-5.25 5.25a.75.75 0 0 1-1.06 0l-2.5-2.5a.75.75 0 1 1 1.06-1.06l1.97 1.97 4.72-4.72a.75.75 0 0 1 1.06 0Z"/></svg>' +
              '</span>' +
            '</div>' +
            '<div class="tn-about-stats-row">' +
              '<span class="tn-about-listeners" dir="auto"></span>' +
              '<button type="button" class="tn-follow-btn tn-about-follow" hidden></button>' +
            '</div>' +
            '<p class="tn-about-bio" dir="auto" hidden></p>' +
          '</div>' +
        '</section>' +
        '<section class="tn-card tn-credits" hidden>' +
          '<div class="tn-card-head">' +
            '<h3 class="tn-card-title">Informace o tvůrcích</h3>' +
            '<button type="button" class="tn-card-more" hidden>Zobrazit vše</button>' +
          '</div>' +
          '<div class="tn-credits-list"></div>' +
        '</section>' +
        '<section class="tn-card tn-merch" hidden>' +
          '<div class="tn-card-head">' +
            '<h3 class="tn-card-title">Merch</h3>' +
            '<button type="button" class="tn-card-more tn-merch-more" hidden>Zobrazit vše</button>' +
          '</div>' +
          '<div class="tn-merch-list"></div>' +
        '</section>' +
        '<section class="tn-card tn-next" hidden>' +
          '<div class="tn-card-head">' +
            '<h3 class="tn-card-title">Další ve frontě</h3>' +
            '<button type="button" class="tn-card-more tn-next-open" hidden>Otevřít frontu</button>' +
          '</div>' +
          '<button type="button" class="tn-next-row">' +
            '<span class="tn-next-art">' +
              '<img class="tn-next-img" decoding="async" hidden alt="">' +
              '<span class="tn-next-play" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M4.2 2.8a.75.75 0 0 1 1.13-.65l8.1 4.95a.75.75 0 0 1 0 1.28l-8.1 4.95a.75.75 0 0 1-1.13-.65V2.8Z"/></svg></span>' +
            '</span>' +
            '<span class="tn-next-meta">' +
              '<strong class="tn-next-title" dir="auto"></strong>' +
              '<span class="tn-next-artist" dir="auto"></span>' +
            '</span>' +
          '</button>' +
        '</section>' +
      '</div>' +
    '</div></div>';

  const npScroll = npCard.querySelector('.tn-scroll');
  const npContextBtn = npCard.querySelector('.tn-context');
  const npClose = npCard.querySelector('.tn-close');
  const npImage = npCard.querySelector('.tn-art-img');
  const npPrevImage = npCard.querySelector('.tn-art-prev');
  const npCanvasImg = npCard.querySelector('.tn-canvas-img');
  const npCanvasVideo = npCard.querySelector('.tn-canvas-video');
  const npCanvasMirror = npCard.querySelector('.tn-canvas-mirror');
  const npVideoStage = npCard.querySelector('.tn-video-stage');
  const npVideoSlot = npCard.querySelector('.tn-video-slot');
  const npVideoSpinner = npCard.querySelector('.tn-video-spinner');
  const npVidPipBtn = npCard.querySelector('.tn-vid-pip');
  const npVidFullBtn = npCard.querySelector('.tn-vid-full');
  const npVidCinemaBtn = npCard.querySelector('.tn-vid-cinema');
  const npVideoBadge = npCard.querySelector('.tn-video-badge');
  const npPillsRow = npCard.querySelector('.tn-pills');
  const npModePill = npCard.querySelector('.tn-mode-pill');
  const npTitle = npCard.querySelector('.tn-title');
  const npArtists = npCard.querySelector('.tn-artists');
  const npLikeBtn = npCard.querySelector('.tn-like-btn');
  const npLyricsSec = npCard.querySelector('.tn-lyrics');
  const npLyricsTitle = npCard.querySelector('.tn-lyrics-title');
  const npLyricsViewport = npCard.querySelector('.tn-lyrics-viewport');
  const npLyricsLines = npCard.querySelector('.tn-lyrics-lines');
  const npVideosSec = npCard.querySelector('.tn-videos');
  const npVideosTitle = npCard.querySelector('.tn-sec-title');
  const npVideosNav = npCard.querySelector('.tn-rail-nav');
  const npVideosRail = npCard.querySelector('.tn-videos-rail');
  const npAboutSec = npCard.querySelector('.tn-about');
  const npAboutMedia = npCard.querySelector('.tn-about-media');
  const npAboutImg = npCard.querySelector('.tn-about-img');
  const npAboutTag = npCard.querySelector('.tn-about-tag');
  const npAboutTagInline = npCard.querySelector('.tn-about-tag-inline');
  const npAboutName = npCard.querySelector('.tn-about-name');
  const npAboutVerified = npCard.querySelector('.tn-verified');
  const npAboutListeners = npCard.querySelector('.tn-about-listeners');
  const npAboutFollow = npCard.querySelector('.tn-about-follow');
  const npAboutBio = npCard.querySelector('.tn-about-bio');
  const npCreditsSec = npCard.querySelector('.tn-credits');
  const npCreditsTitle = npCard.querySelector('.tn-credits .tn-card-title');
  const npCreditsMore = npCard.querySelector('.tn-credits .tn-card-more');
  const npCreditsList = npCard.querySelector('.tn-credits-list');
  const npMerchSec = npCard.querySelector('.tn-merch');
  const npMerchTitle = npCard.querySelector('.tn-merch .tn-card-title');
  const npMerchMore = npCard.querySelector('.tn-merch-more');
  const npMerchList = npCard.querySelector('.tn-merch-list');
  const npNextSec = npCard.querySelector('.tn-next');
  const npNextTitleHead = npCard.querySelector('.tn-next .tn-card-title');
  const npNextOpen = npCard.querySelector('.tn-next-open');
  const npNextRow = npCard.querySelector('.tn-next-row');
  const npNextArt = npCard.querySelector('.tn-next-art');
  const npNextImg = npCard.querySelector('.tn-next-img');
  const npNextTrackTitle = npCard.querySelector('.tn-next-title');
  const npNextTrackArtist = npCard.querySelector('.tn-next-artist');

  const npBack = document.createElement('button');
  npBack.type = 'button';
  npBack.className = 'tempo-now-back';
  npBack.textContent = '← Tempo';
  npBack.title = 'Zobrazit kartu Tempo';

  let npHost = null, npOriginal = false, npFrame = 0, npNativeTimer = 0;
  let npCurrentArtSrc = '', npFadeTimer = 0;
  let npCurrentCanvasUrl = '', npCurrentCanvasIsImg = false;
  let npMirrorSourceVid = null, npMirrorMode = '', npMirrorVfcId = 0, npMirrorRafId = 0, npMirrorWatchdog = 0, npMirrorCtx = null;
  let npActiveNativeCanvasVid = null, npCanvasKeepAliveTimer = 0, npCanvasRecheckTimer = 0;
  let npModeSwitchingTimer = 0, npLastPlayerVideoSig = '';
  const npWatchedNativeVids = new WeakSet();
  const npCanvasResumeState = new WeakMap();
  const npLyricsState = {
    trackUri: '',
    isSynced: false,
    timeline: [],
    lineEls: [],
    activeDisplayIdx: -1,
    lastPassedDisplayIdx: -1,
    lastOffsetY: -1,
    timer: 0,
    raf: 0,
  };
  let npNativeRefs = {
    contextTarget: null,
    titleTarget: null,
    modeBtn: null,
    modeIsVideoActive: false,
    modeSignal: '',
    videoCinemaBtn: null,
    videoPipBtn: null,
    videoFullBtn: null,
    videoCards: [],
    creditRows: [],
    aboutCardTarget: null,
    aboutArtistTarget: null,
    aboutFollowBtn: null,
    creditsMoreBtn: null,
    merchMoreBtn: null,
    nextOpenBtn: null,
    nextPlayTarget: null,
    nextPlayIsDbl: false,
  };
  let npSigs = {
    artists: '',
    like: '',
    mode: '',
    lyrics: '',
    videos: '',
    about: '',
    credits: '',
    merch: '',
    next: '',
  };

  const npSelectors = '[data-npv-root],[data-testid="npv-artist-bio-button"],[data-testid="video-player-npv"],[data-testid="npv-artist-link"],[data-testid="lyrics-npv-section"],[data-testid="now-playing-view-cinema-button"],[data-testid="npv-visual-slot"]';
  const NP_SVG_ADD = '<svg aria-hidden="true" viewBox="0 0 16 16"><path d="M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Z"/><path d="M11.75 8a.75.75 0 0 1-.75.75H8.75V11a.75.75 0 0 1-1.5 0V8.75H5a.75.75 0 0 1 0-1.5h2.25V5a.75.75 0 0 1 1.5 0v2.25H11a.75.75 0 0 1 .75.75Z"/></svg>';
  const NP_SVG_SAVED = '<svg aria-hidden="true" viewBox="0 0 16 16"><path d="M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm11.748-1.97a.75.75 0 0 0-1.06-1.06l-4.47 4.47-1.405-1.406a.75.75 0 1 0-1.061 1.06l2.466 2.467 5.53-5.53Z"/></svg>';
  const NP_SVG_AUDIO = '<svg aria-hidden="true" viewBox="0 0 16 16"><path d="M13.5 1.75a.75.75 0 0 0-.89-.737l-7 1.35A.75.75 0 0 0 5 3.1v7.437A2.5 2.5 0 1 0 6.5 12.75V5.72l5.5-1.06v4.877a2.5 2.5 0 1 0 1.5 2.213V1.75Z"/></svg>';
  const NP_SVG_VIDEO = '<svg aria-hidden="true" viewBox="0 0 16 16"><path d="M2.5 3A1.5 1.5 0 0 0 1 4.5v7A1.5 1.5 0 0 0 2.5 13h11a1.5 1.5 0 0 0 1.5-1.5v-7A1.5 1.5 0 0 0 13.5 3h-11ZM6.4 5.55a.5.5 0 0 1 .76-.43l3.65 2.45a.5.5 0 0 1 0 .86l-3.65 2.45a.5.5 0 0 1-.76-.43v-4.9Z"/></svg>';
  const NP_SVG_EXT = '<svg aria-hidden="true" viewBox="0 0 16 16"><path d="M1 2.75A.75.75 0 0 1 1.75 2H7v1.5H2.5v11h10.219V9h1.5v6.25a.75.75 0 0 1-.75.75H1.75a.75.75 0 0 1-.75-.75z"/><path d="M15 1v4.993a.75.75 0 1 1-1.5 0V3.56L8.78 8.28a.75.75 0 0 1-1.06-1.06l4.72-4.72h-2.433a.75.75 0 0 1 0-1.5z"/></svg>';

  const npCleanText = (raw) => (raw || '').replace(/[\u00a0\s]+/g, ' ').trim();
  const npVisibleText = (rootNode, skipNode = null) => {
    if (!rootNode) return '';
    let out = '';
    const visit = (n) => {
      if (!n || n === skipNode) return;
      if (n.nodeType === 3) {
        out += n.nodeValue || '';
        return;
      }
      if (n.nodeType !== 1) return;
      const tag = n.tagName.toUpperCase();
      const isEncoreRowText =
        n === rootNode ||
        n.getAttribute('data-encore-id') === 'listRowTitle' ||
        n.getAttribute('data-encore-id') === 'listRowSubtitle' ||
        /^listrow-(title|subtitle)-/i.test(n.id || '');
      if (
        tag === 'SVG' ||
        tag === 'TITLE' ||
        tag === 'DESC' ||
        tag === 'STYLE' ||
        tag === 'SCRIPT' ||
        n.hidden ||
        (!isEncoreRowText && n.getAttribute('aria-hidden') === 'true')
      ) {
        return;
      }
      const cls = typeof n.className === 'string' ? n.className : '';
      if (/visually-?hidden|sr-only/i.test(cls)) return;
      try {
        const cs = getComputedStyle(n);
        if (
          cs.display === 'none' ||
          cs.visibility === 'hidden' ||
          cs.clip === 'rect(0px, 0px, 0px, 0px)' ||
          cs.clipPath === 'inset(50%)' ||
          (cs.overflow === 'hidden' && cs.width === '1px' && cs.height === '1px')
        ) {
          return;
        }
      } catch {}
      for (let c = n.firstChild; c; c = c.nextSibling) visit(c);
    };
    visit(rootNode);
    return npCleanText(out);
  };
  const npStripVerifiedSr = (raw) =>
    npCleanText(raw).replace(/\s*(Verified\s+account|Verified\s+artist|Ověřený\s+účet|Ověřený\s+umělec)\s*$/i, '').trim();
  const npNormalizeImg = (raw) => {
    if (!raw || typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    if (trimmed.startsWith('//')) return 'https:' + trimmed;
    return normalizeSpotifyImageUrl(trimmed);
  };
  const npExtractUrlFromBg = (bg) => {
    if (!bg || typeof bg !== 'string' || !bg.includes('url(')) return '';
    let best = '';
    const re = /url\(\s*["']?([^"')]+)["']?\s*\)/gi;
    let m;
    while ((m = re.exec(bg))) {
      const candidate = npNormalizeImg(m[1] || '');
      if (candidate) best = candidate;
    }
    return best;
  };
  const npExtractImgUrl = (img) => {
    if (!img) return '';
    const srcset = img.getAttribute('srcset') || '';
    if (srcset) {
      let bestUrl = '';
      let bestScore = -1;
      for (const part of srcset.split(',')) {
        const tokens = part.trim().split(/\s+/);
        const u = npNormalizeImg(tokens[0] || '');
        if (!u) continue;
        const desc = tokens[1] || '';
        const score = parseFloat(desc) || 1;
        if (score >= bestScore) {
          bestScore = score;
          bestUrl = u;
        }
      }
      if (bestUrl) return bestUrl;
    }
    return npNormalizeImg(
      img.getAttribute('src') ||
        img.getAttribute('data-src') ||
        img.currentSrc ||
        img.src ||
        '',
    );
  };
  const npReadFiberMerchItems = (node) => {
    if (!node) return null;
    try {
      const fk = Object.keys(node).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
      if (!fk) return null;
      let fib = node[fk];
      for (let steps = 0; fib && steps < 18; steps++) {
        const props = fib.memoizedProps;
        if (props && Array.isArray(props.merch) && props.merch.length) return props.merch;
        if (props && props.item && typeof props.item === 'object' && (props.item.imageUri || props.item.imageUrl || props.item.image)) {
          return [props.item];
        }
        fib = fib.return;
      }
    } catch {}
    return null;
  };
  const npMerchObjImg = (obj) => {
    if (!obj || typeof obj !== 'object') return '';
    const direct =
      obj.imageUri ||
      obj.imageUrl ||
      obj.image_url ||
      (typeof obj.image === 'string' ? obj.image : obj.image?.url || obj.image?.uri) ||
      obj.visual?.url ||
      obj.thumbnailUrl;
    if (typeof direct === 'string') {
      const u = npNormalizeImg(direct);
      if (u) return u;
    }
    const sources = obj.image?.sources || obj.images || obj.visual?.sources;
    if (Array.isArray(sources) && sources.length) {
      for (let i = 0; i < sources.length; i++) {
        const s = sources[i];
        const u = npNormalizeImg(typeof s === 'string' ? s : s?.url || s?.uri || '');
        if (u) return u;
      }
    }
    return '';
  };

  const getNativeNpvRoot = () => {
    if (!npHost) return null;
    const direct = npHost.querySelector('[data-npv-root]');
    if (direct && !direct.closest('.tempo-now')) return direct;
    for (let ch = npHost.firstElementChild; ch; ch = ch.nextElementSibling) {
      if (ch !== npCard && ch !== npBack && !ch.classList.contains('tempo-sp-queue-ambient')) return ch;
    }
    return null;
  };
  const nativeClose = () => {
    const root = getNativeNpvRoot();
    return root?.querySelector('[data-testid="PanelHeader_CloseButton"],button[aria-label="Zavřít"],button[aria-label="Close"]') || null;
  };

  npClose.onclick = () => nativeClose()?.click();
  npContextBtn.onclick = () => {
    if (npNativeRefs.contextTarget?.isConnected) npNativeRefs.contextTarget.click();
    else if (npNativeRefs.titleTarget?.isConnected) npNativeRefs.titleTarget.click();
  };
  npTitle.onclick = () => {
    if (npNativeRefs.titleTarget?.isConnected) npNativeRefs.titleTarget.click();
  };
  npVideoBadge.onclick = () => switchToNativeNpv();
  npVidPipBtn.onclick = (ev) => {
    ev.stopPropagation();
    if (npNativeRefs.videoPipBtn?.isConnected) npNativeRefs.videoPipBtn.click();
  };
  npVidFullBtn.onclick = (ev) => {
    ev.stopPropagation();
    if (npNativeRefs.videoFullBtn?.isConnected) npNativeRefs.videoFullBtn.click();
  };
  npVidCinemaBtn.onclick = (ev) => {
    ev.stopPropagation();
    if (npNativeRefs.videoCinemaBtn?.isConnected) npNativeRefs.videoCinemaBtn.click();
  };
  npVideoSlot.ondblclick = () => {
    if (npNativeRefs.videoCinemaBtn?.isConnected) npNativeRefs.videoCinemaBtn.click();
  };
  npModePill.onclick = () => {
    const signal = npNativeRefs.modeSignal || (npNativeRefs.modeIsVideoActive ? 'switch-to-audio' : 'switch-to-video');
    const btn = npNativeRefs.modeBtn;
    const btnRestricted = btn?.getAttribute('aria-disabled') === 'true';
    npModePill.classList.add('is-loading');
    clearTimeout(npModeSwitchingTimer);
    npModeSwitchingTimer = window.setTimeout(() => {
      npModeSwitchingTimer = 0;
      npModePill.classList.remove('is-loading');
    }, 2400);

    if (!btnRestricted && signal && typeof state.playerApi?.sendSignal === 'function') {
      try {
        const st = state.playerApi.getState?.();
        const sigs = Array.isArray(st?.signals) ? st.signals : [];
        if (sigs.includes(signal) || !btn?.isConnected) {
          Promise.resolve(state.playerApi.sendSignal(signal)).catch(() => {});
        } else {
          btn.click();
        }
      } catch {
        if (btn?.isConnected) btn.click();
      }
    } else if (btn?.isConnected) {
      btn.click();
    }
    scheduleNativeSync(120);
    window.setTimeout(() => { if (npHost && !npOriginal) syncNativeNpvSections(); }, 450);
    window.setTimeout(() => { if (npHost && !npOriginal) syncNativeNpvSections(); }, 1000);
  };
  npLyricsLines.onclick = (ev) => {
    const lineEl = ev.target?.closest?.('.tn-lyrics-line[data-start-ms]');
    if (!lineEl || !npLyricsState.isSynced || typeof state.playerApi?.seekTo !== 'function') return;
    const ms = Number(lineEl.dataset.startMs);
    if (!Number.isFinite(ms) || ms < 0) return;
    ev.stopPropagation();
    try {
      Promise.resolve(state.playerApi.seekTo(ms)).catch(() => {});
      const st = state.playerApi.getState?.();
      if (st?.isPaused && typeof state.playerApi.resume === 'function') {
        Promise.resolve(state.playerApi.resume({ featureIdentifier: 'lyrics' })).catch(() => {});
      }
    } catch {}
    window.setTimeout(() => syncNowLyricsPosition(false, false), 45);
  };
  npLyricsSec.onclick = () => {
    markLyricsLaunchOrigin(npLyricsSec, 'card');
    const btn =
      observedArtBar?.querySelector('[data-testid="lyrics-button"]') ||
      document.querySelector('[data-testid="lyrics-button"]');
    btn?.click();
  };
  npLikeBtn.onclick = () => {
    const target =
      observedArtBar?.querySelector('[data-testid="add-button"]') ||
      getNativeNpvRoot()?.querySelector('[data-testid="add-button"]');
    if (!target) return;
    target.click();
    npLikeBtn.classList.remove('is-pop');
    void npLikeBtn.offsetWidth;
    npLikeBtn.classList.add('is-pop');
    scheduleNow();
    scheduleNativeSync(160);
  };
  npCard.querySelector('.tn-rail-prev').onclick = () => {
    npVideosRail.scrollBy({ left: -Math.max(160, npVideosRail.clientWidth * 0.85), behavior: 'smooth' });
  };
  npCard.querySelector('.tn-rail-next').onclick = () => {
    npVideosRail.scrollBy({ left: Math.max(160, npVideosRail.clientWidth * 0.85), behavior: 'smooth' });
  };
  const npInvokeFiberOpenModal = (nodes) => {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (!node || !node.isConnected) continue;
      try {
        const fk = Object.keys(node).find(
          (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'),
        );
        if (!fk) continue;
        let fib = node[fk];
        for (let steps = 0; fib && steps < 28; steps++) {
          const props = fib.memoizedProps;
          if (props && typeof props.onOpenModal === 'function') {
            props.onOpenModal();
            return true;
          }
          fib = fib.return;
        }
      } catch {}
    }
    return false;
  };
  const npOpenArtistAboutModal = () => {
    const card = npNativeRefs.aboutCardTarget;
    const deep = npNativeRefs.aboutArtistTarget || npNativeRefs.aboutFollowBtn || card?.querySelector?.('p, a, img, button') || null;
    if (npInvokeFiberOpenModal([deep, npNativeRefs.aboutFollowBtn, card])) return;
    if (!card?.isConnected) return;
    const explicit = card.matches('[data-testid="npv-artist-bio-button"], [role="button"], button')
      ? card
      : card.querySelector('[data-testid="npv-artist-bio-button"], [role="button"]');
    if (explicit && explicit !== npNativeRefs.aboutFollowBtn) {
      explicit.click();
      return;
    }
    // Fallback: click an inner node that carries a React onClick handler (excluding Follow & Artist link)
    const all = [card, ...card.querySelectorAll('div, p, span')];
    for (let i = 0; i < all.length; i++) {
      const el = all[i];
      if (npNativeRefs.aboutFollowBtn && (el === npNativeRefs.aboutFollowBtn || npNativeRefs.aboutFollowBtn.contains(el))) continue;
      if (npNativeRefs.aboutArtistTarget && (el === npNativeRefs.aboutArtistTarget || npNativeRefs.aboutArtistTarget.contains(el))) continue;
      try {
        const pk = Object.keys(el).find((k) => k.startsWith('__reactProps$'));
        if (pk && typeof el[pk]?.onClick === 'function') {
          el.click();
          return;
        }
      } catch {}
    }
    card.click();
  };

  npAboutSec.onclick = (e) => {
    if (e.target.closest('button')) return;
    npOpenArtistAboutModal();
  };
  npAboutName.onclick = (e) => {
    e.stopPropagation();
    if (npNativeRefs.aboutArtistTarget?.isConnected) npNativeRefs.aboutArtistTarget.click();
    else npOpenArtistAboutModal();
  };
  npAboutFollow.onclick = (e) => {
    e.stopPropagation();
    if (!npNativeRefs.aboutFollowBtn?.isConnected) return;
    npNativeRefs.aboutFollowBtn.click();
    scheduleNativeSync(140);
    scheduleNativeSync(450);
  };
  npCreditsMore.onclick = () => {
    if (npNativeRefs.creditsMoreBtn?.isConnected) npNativeRefs.creditsMoreBtn.click();
  };
  npMerchMore.onclick = () => {
    if (npNativeRefs.merchMoreBtn?.isConnected) npNativeRefs.merchMoreBtn.click();
  };
  npNextOpen.onclick = () => {
    if (npNativeRefs.nextOpenBtn?.isConnected) npNativeRefs.nextOpenBtn.click();
    else observedArtBar?.querySelector('[data-testid="control-button-queue"]')?.click();
  };
  npNextRow.onclick = () => {
    const t = npNativeRefs.nextPlayTarget;
    if (t?.isConnected) {
      if (npNativeRefs.nextPlayIsDbl) {
        t.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, view: window }));
      } else {
        t.click();
      }
    } else {
      observedArtBar?.querySelector('[data-testid="control-button-queue"]')?.click();
    }
  };

  function canRunNowCanvas() {
    return Boolean(npHost && !npOriginal && !document.hidden && prefs.animEnabled && !npCard.classList.contains('is-video-mode'));
  }
  function isTrackedNativeCanvasVid(nativeVid) {
    return Boolean(
      nativeVid &&
      nativeVid.isConnected &&
      (nativeVid === npMirrorSourceVid || nativeVid === npActiveNativeCanvasVid),
    );
  }
  function ensureNativeCanvasPlaying(nativeVid) {
    if (!canRunNowCanvas() || !isTrackedNativeCanvasVid(nativeVid)) return;
    try {
      if (!nativeVid.muted) nativeVid.muted = true;
      if (!nativeVid.loop) nativeVid.loop = true;
      if (nativeVid.ended) {
        const startAt = nativeVid.buffered?.length ? nativeVid.buffered.start(0) : 0;
        if (Number.isFinite(startAt)) nativeVid.currentTime = startAt;
      }
      if (nativeVid.paused) {
        const p = nativeVid.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch {}
    if (npMirrorSourceVid === nativeVid) {
      if (npMirrorMode === 'stream') {
        const tracks = npCanvasVideo.srcObject?.getVideoTracks?.();
        if (tracks && tracks.length > 0 && tracks.every((t) => t.readyState === 'ended')) {
          startCanvas2dMirror(nativeVid);
        } else if (npCanvasVideo.paused) {
          try {
            const p = npCanvasVideo.play();
            if (p && typeof p.catch === 'function') p.catch(() => {});
          } catch {}
        }
      } else if (npMirrorMode === 'canvas' && !npMirrorVfcId && !npMirrorRafId) {
        startCanvas2dMirror(nativeVid);
      }
    }
  }
  function scheduleNativeCanvasResume(nativeVid, delay = 24) {
    if (!canRunNowCanvas() || !isTrackedNativeCanvasVid(nativeVid)) return;
    const now = performance.now();
    let guard = npCanvasResumeState.get(nativeVid);
    if (!guard) {
      guard = { count: 0, windowStart: now };
      npCanvasResumeState.set(nativeVid, guard);
    }
    if (now - guard.windowStart > 1200) {
      guard.count = 0;
      guard.windowStart = now;
    }
    guard.count += 1;
    if (guard.count > 14) return;
    const effectiveDelay = guard.count > 6 ? 450 : delay;
    clearTimeout(npCanvasKeepAliveTimer);
    npCanvasKeepAliveTimer = window.setTimeout(() => {
      npCanvasKeepAliveTimer = 0;
      ensureNativeCanvasPlaying(nativeVid);
    }, effectiveDelay);
  }
  function stopNowCanvasMirror() {
    clearTimeout(npMirrorWatchdog);
    npMirrorWatchdog = 0;
    clearTimeout(npCanvasKeepAliveTimer);
    npCanvasKeepAliveTimer = 0;
    clearTimeout(npCanvasRecheckTimer);
    npCanvasRecheckTimer = 0;
    if (npMirrorVfcId && npMirrorSourceVid && typeof npMirrorSourceVid.cancelVideoFrameCallback === 'function') {
      try { npMirrorSourceVid.cancelVideoFrameCallback(npMirrorVfcId); } catch {}
    }
    npMirrorVfcId = 0;
    if (npMirrorRafId) {
      cancelAnimationFrame(npMirrorRafId);
      npMirrorRafId = 0;
    }
    npActiveNativeCanvasVid = null;
    npMirrorSourceVid = null;
    npMirrorMode = '';
    if (npCanvasVideo.srcObject) {
      try {
        npCanvasVideo.pause();
        npCanvasVideo.srcObject = null;
      } catch {}
      if (!npCurrentCanvasUrl) {
        npCanvasVideo.classList.remove('is-ready');
        npCanvasVideo.hidden = true;
      }
    }
    npCanvasMirror.classList.remove('is-ready');
    npCanvasMirror.hidden = true;
  }
  function stopNowCanvas(clearSrc = false) {
    clearTimeout(npCanvasKeepAliveTimer);
    npCanvasKeepAliveTimer = 0;
    clearTimeout(npCanvasRecheckTimer);
    npCanvasRecheckTimer = 0;
    try { npCanvasVideo.pause(); } catch {}
    if (clearSrc) {
      stopNowCanvasMirror();
      npCurrentCanvasUrl = '';
      npCurrentCanvasIsImg = false;
      npCanvasVideo.classList.remove('is-ready');
      npCanvasVideo.hidden = true;
      npCanvasVideo.removeAttribute('src');
      try { npCanvasVideo.load(); } catch {}
      npCanvasImg.classList.remove('is-ready');
      npCanvasImg.hidden = true;
      npCanvasImg.removeAttribute('src');
    } else if (npMirrorMode === 'canvas') {
      if (npMirrorVfcId && npMirrorSourceVid && typeof npMirrorSourceVid.cancelVideoFrameCallback === 'function') {
        try { npMirrorSourceVid.cancelVideoFrameCallback(npMirrorVfcId); } catch {}
      }
      npMirrorVfcId = 0;
      if (npMirrorRafId) {
        cancelAnimationFrame(npMirrorRafId);
        npMirrorRafId = 0;
      }
    }
  }
  function startCanvas2dMirror(nativeVid) {
    if (!nativeVid || !nativeVid.isConnected || !npHost || npOriginal || !prefs.animEnabled) return;
    clearTimeout(npMirrorWatchdog);
    npMirrorWatchdog = 0;
    if (npCanvasVideo.srcObject) {
      try { npCanvasVideo.pause(); npCanvasVideo.srcObject = null; } catch {}
    }
    npCanvasVideo.classList.remove('is-ready');
    npCanvasVideo.hidden = true;
    npCanvasImg.classList.remove('is-ready');
    npCanvasImg.hidden = true;
    npActiveNativeCanvasVid = nativeVid;
    npMirrorSourceVid = nativeVid;
    npMirrorMode = 'canvas';
    npCanvasMirror.hidden = false;
    if (!npMirrorCtx) {
      try { npMirrorCtx = npCanvasMirror.getContext('2d', { alpha: false, desynchronized: true }); } catch {}
    }
    let lastDrawAt = 0;
    const drawFrame = () => {
      if (npMirrorSourceVid !== nativeVid || npMirrorMode !== 'canvas' || !nativeVid.isConnected || !npHost || npOriginal) {
        return;
      }
      if (!document.hidden && prefs.animEnabled && (!npScroll || npScroll.scrollTop < 520) && nativeVid.readyState >= 2 && nativeVid.videoWidth > 0 && npMirrorCtx) {
        const vw = nativeVid.videoWidth;
        const vh = nativeVid.videoHeight;
        const scale = vw > 540 ? 540 / vw : 1;
        const tw = Math.max(1, Math.round(vw * scale));
        const th = Math.max(1, Math.round(vh * scale));
        if (npCanvasMirror.width !== tw || npCanvasMirror.height !== th) {
          npCanvasMirror.width = tw;
          npCanvasMirror.height = th;
        }
        try {
          npMirrorCtx.drawImage(nativeVid, 0, 0, tw, th);
          if (!npCanvasMirror.classList.contains('is-ready')) {
            npCanvasMirror.classList.add('is-ready');
          }
        } catch {}
      }
      scheduleNextMirrorFrame();
    };
    const scheduleNextMirrorFrame = () => {
      if (npMirrorSourceVid !== nativeVid || npMirrorMode !== 'canvas' || !nativeVid.isConnected || !npHost || npOriginal) {
        return;
      }
      if (typeof nativeVid.requestVideoFrameCallback === 'function') {
        npMirrorVfcId = nativeVid.requestVideoFrameCallback(() => {
          npMirrorVfcId = 0;
          drawFrame();
        });
      } else {
        npMirrorRafId = requestAnimationFrame((ts) => {
          npMirrorRafId = 0;
          if (ts - lastDrawAt >= 32) {
            lastDrawAt = ts;
            drawFrame();
          } else {
            scheduleNextMirrorFrame();
          }
        });
      }
    };
    drawFrame();
  }
  function attachLiveNativeCanvasVideo(nativeVid) {
    if (!nativeVid || !nativeVid.isConnected || !prefs.animEnabled || !npHost || npOriginal) return false;
    npActiveNativeCanvasVid = nativeVid;
    if (!npWatchedNativeVids.has(nativeVid)) {
      npWatchedNativeVids.add(nativeVid);
      const wake = () => {
        if (!canRunNowCanvas() || !isTrackedNativeCanvasVid(nativeVid)) return;
        if (nativeVid.paused) scheduleNativeCanvasResume(nativeVid, 20);
        scheduleNativeSync(40);
      };
      const keepLooping = () => {
        if (!canRunNowCanvas() || !isTrackedNativeCanvasVid(nativeVid)) return;
        scheduleNativeCanvasResume(nativeVid, 24);
      };
      const onEnded = () => {
        if (!canRunNowCanvas() || !isTrackedNativeCanvasVid(nativeVid)) return;
        try {
          nativeVid.loop = true;
          const startAt = nativeVid.buffered?.length ? nativeVid.buffered.start(0) : 0;
          if (Number.isFinite(startAt)) nativeVid.currentTime = startAt;
        } catch {}
        scheduleNativeCanvasResume(nativeVid, 20);
      };
      nativeVid.addEventListener('loadedmetadata', wake);
      nativeVid.addEventListener('loadeddata', wake);
      nativeVid.addEventListener('canplay', wake);
      nativeVid.addEventListener('playing', wake);
      nativeVid.addEventListener('pause', keepLooping);
      nativeVid.addEventListener('ended', onEnded);
    }
    ensureNativeCanvasPlaying(nativeVid);
    if (nativeVid.readyState < 2 || !nativeVid.videoWidth) {
      return false;
    }
    if (npMirrorSourceVid === nativeVid && npMirrorMode) {
      return true;
    }
    stopNowCanvasMirror();
    npActiveNativeCanvasVid = nativeVid;
    npCurrentCanvasUrl = '';
    npCurrentCanvasIsImg = false;
    npCanvasImg.classList.remove('is-ready');
    npCanvasImg.hidden = true;

    // 1. Try zero-copy GPU MediaStream via captureStream()
    let stream = null;
    try {
      if (typeof nativeVid.captureStream === 'function') stream = nativeVid.captureStream();
      else if (typeof nativeVid.mozCaptureStream === 'function') stream = nativeVid.mozCaptureStream();
    } catch {}
    if (stream && stream.getVideoTracks && stream.getVideoTracks().length > 0) {
      npMirrorSourceVid = nativeVid;
      npMirrorMode = 'stream';
      npCanvasVideo.removeAttribute('src');
      npCanvasVideo.classList.remove('is-ready');
      npCanvasVideo.hidden = false;
      npCanvasVideo.muted = true;
      npCanvasVideo.defaultMuted = true;
      npCanvasVideo.playsInline = true;
      npCanvasVideo.srcObject = stream;
      const p = npCanvasVideo.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
      // Watchdog: if stream doesn't present frames within 450ms, seamlessly switch to 2D canvas mirror
      npMirrorWatchdog = window.setTimeout(() => {
        npMirrorWatchdog = 0;
        if (npMirrorSourceVid === nativeVid && npMirrorMode === 'stream' && !npCanvasVideo.classList.contains('is-ready')) {
          startCanvas2dMirror(nativeVid);
        }
      }, 450);
      return true;
    }

    // 2. Fallback: requestVideoFrameCallback -> 2D canvas mirror
    startCanvas2dMirror(nativeVid);
    return true;
  }
  function syncNowCanvasPlayback() {
    if (!canRunNowCanvas()) {
      clearTimeout(npCanvasKeepAliveTimer);
      npCanvasKeepAliveTimer = 0;
      clearTimeout(npCanvasRecheckTimer);
      npCanvasRecheckTimer = 0;
      try { npCanvasVideo.pause(); } catch {}
      return;
    }
    const liveVid =
      (npMirrorSourceVid && npMirrorSourceVid.isConnected ? npMirrorSourceVid : null) ||
      (npActiveNativeCanvasVid && npActiveNativeCanvasVid.isConnected ? npActiveNativeCanvasVid : null);
    if (liveVid) {
      ensureNativeCanvasPlaying(liveVid);
      return;
    }
    if (!npCurrentCanvasUrl || npCurrentCanvasIsImg) return;
    if (npCanvasVideo.paused) {
      try {
        npCanvasVideo.muted = true;
        npCanvasVideo.loop = true;
        const p = npCanvasVideo.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch {}
    }
  }
  function applyNowCanvas(url, type) {
    const cleanUrl = npNormalizeImg(url);
    if (!cleanUrl || !prefs.animEnabled) {
      if (npCurrentCanvasUrl) stopNowCanvas(true);
      return;
    }
    const isImg =
      /image|gif/i.test(type || '') ||
      /\.(jpe?g|png|webp|gif|avif)(\?|$)/i.test(cleanUrl);
    if (cleanUrl === npCurrentCanvasUrl && isImg === npCurrentCanvasIsImg && !npMirrorMode) {
      syncNowCanvasPlayback();
      return;
    }
    stopNowCanvasMirror();
    npCurrentCanvasUrl = cleanUrl;
    npCurrentCanvasIsImg = isImg;
    if (isImg) {
      try { npCanvasVideo.pause(); } catch {}
      npCanvasVideo.classList.remove('is-ready');
      npCanvasVideo.hidden = true;
      npCanvasVideo.removeAttribute('src');
      npCanvasImg.classList.remove('is-ready');
      npCanvasImg.hidden = false;
      npCanvasImg.src = cleanUrl;
    } else {
      npCanvasImg.classList.remove('is-ready');
      npCanvasImg.hidden = true;
      npCanvasImg.removeAttribute('src');
      npCanvasVideo.classList.remove('is-ready');
      npCanvasVideo.hidden = false;
      npCanvasVideo.muted = true;
      npCanvasVideo.defaultMuted = true;
      npCanvasVideo.loop = true;
      npCanvasVideo.playsInline = true;
      npCanvasVideo.src = cleanUrl;
      try { npCanvasVideo.load(); } catch {}
      syncNowCanvasPlayback();
    }
  }
  function npExtractCanvasFromFiber(fib) {
    if (!fib) return null;
    const p = fib.memoizedProps;
    if (p && typeof p === 'object') {
      if (typeof p.canvasUrl === 'string' && p.canvasUrl) {
        return { url: p.canvasUrl, type: p.canvasType || '' };
      }
      if (p.canvas && typeof p.canvas.url === 'string' && p.canvas.url) {
        return { url: p.canvas.url, type: p.canvas.type || '' };
      }
      if (typeof p.url === 'string' && /canvaz\.scdn\.co|\.cnvs\.mp4/i.test(p.url)) {
        return { url: p.url, type: p.type || p.canvasType || '' };
      }
      const fm = p.item?.metadata;
      if (fm && typeof fm['canvas.url'] === 'string' && fm['canvas.url']) {
        return { url: fm['canvas.url'], type: fm['canvas.type'] || '' };
      }
    }
    let ms = fib.memoizedState;
    for (let h = 0; ms && h < 14; h++) {
      const v = ms.memoizedState;
      if (v && typeof v === 'object') {
        if (typeof v.canvasUrl === 'string' && v.canvasUrl) {
          return { url: v.canvasUrl, type: v.canvasType || '' };
        }
        if (v.canvas && typeof v.canvas.url === 'string' && v.canvas.url) {
          return { url: v.canvas.url, type: v.canvas.type || '' };
        }
        const cur = v.current;
        if (cur && typeof cur === 'object') {
          if (typeof cur.canvasUrl === 'string' && cur.canvasUrl) {
            return { url: cur.canvasUrl, type: cur.canvasType || '' };
          }
          if (cur.canvas && typeof cur.canvas.url === 'string' && cur.canvas.url) {
            return { url: cur.canvas.url, type: cur.canvas.type || '' };
          }
        }
      }
      ms = ms.next;
    }
    return null;
  }
  function npScanFiberSubtreeForCanvas(startNode, maxDown = 140, maxUp = 16) {
    if (!startNode) return null;
    try {
      const fk = Object.keys(startNode).find(
        (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'),
      );
      if (!fk) return null;
      const rootFib = startNode[fk];
      if (!rootFib) return null;
      // 1. BFS downward into BOTH current and alternate fiber trees (React 18 swaps alternates on re-render)
      const visited = new Set();
      const queue = [];
      const enqueue = (f) => {
        if (f && !visited.has(f)) {
          visited.add(f);
          queue.push(f);
        }
      };
      if (rootFib.alternate) enqueue(rootFib.alternate);
      enqueue(rootFib);
      for (let idx = 0; idx < queue.length && idx < maxDown; idx++) {
        const f = queue[idx];
        const hit = npExtractCanvasFromFiber(f) || (f.alternate ? npExtractCanvasFromFiber(f.alternate) : null);
        if (hit) return hit;
        const isRoot = f === rootFib || f === rootFib.alternate;
        if (f.child) enqueue(f.child);
        if (!isRoot && f.sibling) enqueue(f.sibling);
      }
      // 2. Walk upward as fallback
      let up = rootFib.return;
      for (let steps = 0; up && steps < maxUp; steps++) {
        const hit = npExtractCanvasFromFiber(up) || (up.alternate ? npExtractCanvasFromFiber(up.alternate) : null);
        if (hit) return hit;
        up = up.return;
      }
    } catch {}
    return null;
  }
  function resolveNativeCanvas(root) {
    try {
      const meta = state.playerApi?.getState?.()?.item?.metadata;
      if (meta && typeof meta === 'object') {
        const mUrl = meta['canvas.url'] || meta['ad.canvas.url'] || '';
        const mType = meta['canvas.type'] || meta['ad.canvas.type'] || '';
        if (mUrl) return { url: mUrl, type: mType };
      }
    } catch {}
    if (!root) return { url: '', type: '' };

    const surface = root.querySelector('[data-canvas-surface]');
    if (surface) {
      const hit = npScanFiberSubtreeForCanvas(surface, 100, 14);
      if (hit) return hit;
      const sVid = surface.querySelector('video');
      if (sVid) {
        const sSrc = sVid.getAttribute('src') || sVid.querySelector('source')?.getAttribute('src') || sVid.currentSrc || '';
        if (sSrc && /^https?:\/\//i.test(sSrc)) return { url: sSrc, type: 'VIDEO' };
      }
      const sImg = surface.querySelector('img');
      const sImgUrl = npExtractImgUrl(sImg);
      if (sImgUrl) return { url: sImgUrl, type: 'IMAGE' };
    }

    const vid = root.querySelector('video:not([data-testid="video-player-npv"] video)');
    if (vid) {
      const hit = npScanFiberSubtreeForCanvas(vid, 30, 20);
      if (hit) return hit;
      const vSrc = vid.getAttribute('src') || vid.querySelector('source')?.getAttribute('src') || vid.currentSrc || '';
      if (vSrc && /^https?:\/\//i.test(vSrc)) return { url: vSrc, type: 'VIDEO' };
    }

    // Shallow scan from VisualFrame / root (VisualFrame is the first child inside MainContent)
    const visualProbe =
      root.querySelector('[data-testid="npv-visual-slot"], [data-testid="cover-art-slot"], [data-testid="canvas-image-container"]') ||
      root;
    const hitRoot = npScanFiberSubtreeForCanvas(visualProbe, 120, 12);
    if (hitRoot) return hitRoot;

    return { url: '', type: '' };
  }

  npCanvasImg.onload = () => {
    npCanvasImg.classList.add('is-ready');
  };
  npCanvasImg.onerror = () => {
    npCanvasImg.classList.remove('is-ready');
    npCanvasImg.hidden = true;
  };
  const onCanvasVideoReady = () => {
    if (!npCanvasVideo.hidden && (npCurrentCanvasUrl || npMirrorMode === 'stream') && !npCurrentCanvasIsImg) {
      npCanvasVideo.classList.add('is-ready');
      clearTimeout(npMirrorWatchdog);
      npMirrorWatchdog = 0;
      if (npCanvasVideo.paused && canRunNowCanvas()) syncNowCanvasPlayback();
    }
  };
  npCanvasVideo.addEventListener('loadeddata', onCanvasVideoReady);
  npCanvasVideo.addEventListener('canplay', onCanvasVideoReady);
  npCanvasVideo.addEventListener('playing', onCanvasVideoReady);
  npCanvasVideo.addEventListener('error', () => {
    if (npMirrorMode === 'stream' && npMirrorSourceVid?.isConnected) {
      startCanvas2dMirror(npMirrorSourceVid);
      return;
    }
    npCanvasVideo.classList.remove('is-ready');
    npCanvasVideo.hidden = true;
  });
  document.addEventListener('visibilitychange', () => {
    syncNowCanvasPlayback();
    syncNowLyricsPosition(false, false);
  });

  function npParseLyricTimeMs(item) {
    if (!item || typeof item !== 'object') return NaN;
    const keys = ['start', 'startTimeMs', 'startTime', 'startMs', 'timeMs', 'time', 'timestamp', 'offsetMs'];
    for (let i = 0; i < keys.length; i++) {
      const raw = item[keys[i]];
      if (raw === undefined || raw === null || raw === '') continue;
      const n = Number(raw);
      if (Number.isFinite(n) && n >= 0) return n;
    }
    const nested = item.startTime?.totalMilliseconds ?? item.offset?.totalMilliseconds;
    if (nested !== undefined && nested !== null) {
      const n = Number(nested);
      if (Number.isFinite(n) && n >= 0) return n;
    }
    return NaN;
  }
  function npParseLyricWords(item) {
    if (!item) return '';
    if (typeof item === 'string') return npCleanText(item);
    const raw = item.words ?? item.text ?? item.string ?? item.line ?? item.content ?? '';
    return npCleanText(typeof raw === 'string' ? raw : '');
  }
  function npInspectLyricsPayload(obj, fallbackUri = '') {
    if (!obj || typeof obj !== 'object') return null;
    const candidates = [];
    if (Array.isArray(obj)) candidates.push(obj);
    else {
      if (Array.isArray(obj.lines)) candidates.push(obj.lines);
      if (Array.isArray(obj.lyrics?.lines)) candidates.push(obj.lyrics.lines);
      if (Array.isArray(obj.lyrics)) candidates.push(obj.lyrics);
      if (Array.isArray(obj.syncedLines)) candidates.push(obj.syncedLines);
      if (Array.isArray(obj.data?.lines)) candidates.push(obj.data.lines);
      if (Array.isArray(obj.data?.lyrics?.lines)) candidates.push(obj.data.lyrics.lines);
      if (Array.isArray(obj.data?.lyrics)) candidates.push(obj.data.lyrics);
      if (Array.isArray(obj.previewLines)) candidates.push(obj.previewLines);
      if (!candidates.length && (obj.hasLyrics || obj.colors || obj.dynamicColors || obj.syncType || obj.provider)) {
        for (const v of Object.values(obj)) {
          if (Array.isArray(v) && v.length && v[0] && typeof v[0] === 'object') {
            candidates.push(v);
          } else if (v && typeof v === 'object' && !Array.isArray(v) && Array.isArray(v.lines) && v.lines.length) {
            candidates.push(v.lines);
          }
        }
      }
    }
    for (let c = 0; c < candidates.length; c++) {
      const arr = candidates[c];
      if (!arr || !arr.length) continue;
      const parsed = [];
      const distinctTimes = new Set();
      let validTimes = 0;
      let maxTimeMs = 0;
      let nonEmptyWords = 0;
      for (let i = 0; i < arr.length; i++) {
        const it = arr[i];
        if (!it || typeof it !== 'object') continue;
        const words = npParseLyricWords(it);
        const startTimeMs = npParseLyricTimeMs(it);
        const hasWordsProp =
          typeof it.words === 'string' ||
          typeof it.text === 'string' ||
          typeof it.string === 'string' ||
          typeof it.line === 'string' ||
          typeof it.content === 'string';
        if (!hasWordsProp) continue;
        if (words && words !== '♪') nonEmptyWords++;
        if (Number.isFinite(startTimeMs)) {
          validTimes++;
          distinctTimes.add(startTimeMs);
          if (startTimeMs > maxTimeMs) maxTimeMs = startTimeMs;
        }
        parsed.push({ startTimeMs, words });
      }
      if (!parsed.length || !nonEmptyWords) continue;
      const syncTypeStr = String(obj.syncType || obj.lyrics?.syncType || obj.data?.syncType || '');
      const explicitUnsynced = /^UNSYNCED$/i.test(syncTypeStr);
      const explicitSynced =
        obj.isTimeSynced === true ||
        obj.data?.isTimeSynced === true ||
        /LINE_SYNCED|SYLLABLE_SYNCED/i.test(syncTypeStr);
      const hasRealTimestamps = distinctTimes.size >= 2 && maxTimeMs > 0;
      const isSynced = !explicitUnsynced && (hasRealTimestamps || (explicitSynced && validTimes >= 2));
      const uri =
        (typeof obj.trackUri === 'string' && obj.trackUri) ||
        (typeof obj.uri === 'string' && obj.uri) ||
        (typeof obj.data?.trackUri === 'string' && obj.data.trackUri) ||
        fallbackUri ||
        '';
      return { lines: parsed, isSynced, uri };
    }
    return null;
  }
  function npExtractFiberLyrics(lyricsRoot) {
    if (!lyricsRoot) return null;
    let best = null;
    const consider = (res) => {
      if (!res || !res.lines.length) return;
      if (!best) {
        best = res;
        return;
      }
      if (res.isSynced && !best.isSynced) {
        best = res;
      } else if (res.isSynced === best.isSynced && res.lines.length > best.lines.length) {
        best = res;
      } else if (res.isSynced === best.isSynced && !best.uri && res.uri) {
        best = { ...best, uri: res.uri };
      }
    };
    const inspectFiber = (fib) => {
      if (!fib) return;
      const props = fib.memoizedProps;
      const uriHint =
        (typeof props?.trackUri === 'string' && props.trackUri) ||
        (typeof props?.uri === 'string' && props.uri) ||
        '';
      if (props && typeof props === 'object') {
        if (props.data) consider(npInspectLyricsPayload(props.data, uriHint));
        if (props.lyrics) consider(npInspectLyricsPayload(props.lyrics, uriHint));
        consider(npInspectLyricsPayload(props, uriHint));
      }
      if (!best || !best.isSynced) {
        let hook = fib.memoizedState;
        for (let h = 0; hook && h < 12; h++) {
          const st = hook.memoizedState;
          if (st && typeof st === 'object') {
            if (Array.isArray(st) && st.length === 2 && st[0] && typeof st[0] === 'object') {
              consider(npInspectLyricsPayload(st[0], uriHint));
            } else {
              consider(npInspectLyricsPayload(st, uriHint));
            }
          }
          hook = hook.next;
        }
      }
    };
    try {
      const fk = Object.keys(lyricsRoot).find(
        (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'),
      );
      if (!fk) return null;
      const rootFib = lyricsRoot[fk];
      // 1. Walk UP to hit NPVLyricsWithData (unmasked data.isTimeSynced + full lines)
      let up = rootFib;
      for (let step = 0; up && step < 24; step++) {
        inspectFiber(up);
        if (best && best.isSynced && best.lines.length >= 4 && best.uri) return best;
        up = up.return;
      }
      // 2. Shallow BFS DOWN into lyricsRoot to hit the lyrics card renderer
      const q = [rootFib];
      let visited = 0;
      while (q.length && visited < 72) {
        const cur = q.shift();
        visited++;
        inspectFiber(cur);
        if (best && best.isSynced && best.lines.length >= 4) return best;
        if (cur.child) q.push(cur.child);
        if (cur !== rootFib && cur.sibling) q.push(cur.sibling);
      }
    } catch {}
    return best;
  }
  function getNowPlaybackClock() {
    try {
      const st = state.playerApi?.getState?.();
      if (st && st.item) {
        const segPos = parseInt(st.item?.metadata?.['segment.position_as_of_timestamp'] ?? '', 10);
        let pos = Number.isFinite(segPos) ? segPos : Number(st.positionAsOfTimestamp) || 0;
        const paused = Boolean(st.isPaused || st.isBuffering || st.hasContext === false);
        const speed = typeof st.speed === 'number' && st.speed > 0 ? st.speed : 1;
        if (!paused) {
          const ts = Number(st.timestamp) || Date.now();
          pos += Math.max(0, Date.now() - ts) * speed;
        }
        if (typeof st.duration === 'number' && st.duration > 0) {
          pos = Math.min(st.duration, pos);
        }
        return {
          posMs: Math.max(0, pos),
          isPaused: paused,
          speed,
          uri: typeof st.item.uri === 'string' ? st.item.uri : '',
        };
      }
    } catch {}
    const posEl = observedArtBar?.querySelector('[data-testid="playback-position"]');
    const txt = npCleanText(posEl?.textContent);
    if (txt) {
      const parts = txt.split(':').map((x) => Number(x));
      if (parts.length >= 2 && parts.every(Number.isFinite)) {
        const sec = parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1];
        const playBtn = observedArtBar?.querySelector('[data-testid="control-button-playpause"]');
        const lbl = playBtn?.getAttribute('aria-label') || '';
        const paused = lbl ? !/pau|pozastav/i.test(lbl) : false;
        return { posMs: sec * 1000, isPaused: paused, speed: 1, uri: '' };
      }
    }
    return null;
  }
  function stopNowLyricsTimer() {
    clearTimeout(npLyricsState.timer);
    npLyricsState.timer = 0;
    if (npLyricsState.raf) {
      cancelAnimationFrame(npLyricsState.raf);
      npLyricsState.raf = 0;
    }
  }
  function resetNowLyricsState() {
    stopNowLyricsTimer();
    npLyricsState.trackUri = '';
    npLyricsState.isSynced = false;
    npLyricsState.timeline = [];
    npLyricsState.lineEls = [];
    npLyricsState.activeDisplayIdx = -1;
    npLyricsState.lastPassedDisplayIdx = -1;
    npLyricsState.lastOffsetY = -1;
    npLyricsSec.classList.remove('is-synced');
    npLyricsLines.classList.remove('is-instant');
    npLyricsLines.style.transform = '';
  }
  function syncNowLyricsPosition(forceLayout = false, instant = false) {
    clearTimeout(npLyricsState.timer);
    npLyricsState.timer = 0;
    if (
      !npLyricsState.isSynced ||
      !npLyricsState.timeline.length ||
      !npLyricsState.lineEls.length ||
      !npHost ||
      npOriginal ||
      document.hidden ||
      npLyricsSec.hidden
    ) {
      return;
    }
    const clock = getNowPlaybackClock();
    if (!clock) return;
    if (clock.uri && npLyricsState.trackUri && clock.uri !== npLyricsState.trackUri) return;

    const tl = npLyricsState.timeline;
    const effectivePos = clock.posMs + 100;
    let lo = 0;
    let hi = tl.length - 1;
    let tIdx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (tl[mid].startTimeMs <= effectivePos) {
        tIdx = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    let activeDisplayIdx = -1;
    let lastPassedDisplayIdx = -1;
    if (tIdx >= 0) {
      const entry = tl[tIdx];
      if (entry.displayIdx >= 0) {
        activeDisplayIdx = entry.displayIdx;
        lastPassedDisplayIdx = activeDisplayIdx - 1;
      } else {
        activeDisplayIdx = -1;
        lastPassedDisplayIdx = entry.prevDisplayIdx;
      }
    }

    const changed =
      forceLayout ||
      activeDisplayIdx !== npLyricsState.activeDisplayIdx ||
      lastPassedDisplayIdx !== npLyricsState.lastPassedDisplayIdx;

    if (changed) {
      npLyricsState.activeDisplayIdx = activeDisplayIdx;
      npLyricsState.lastPassedDisplayIdx = lastPassedDisplayIdx;
      const els = npLyricsState.lineEls;
      for (let i = 0; i < els.length; i++) {
        const el = els[i];
        const isAct = i === activeDisplayIdx;
        const isPass = i <= lastPassedDisplayIdx;
        el.classList.toggle('is-active', isAct);
        el.classList.toggle('is-passed', isPass);
        el.classList.toggle('is-upcoming', !isAct && !isPass);
      }

      const vh = npLyricsViewport.clientHeight;
      const totalH = npLyricsLines.scrollHeight;
      if (vh > 0 && totalH > 0) {
        const focusIdx =
          activeDisplayIdx >= 0
            ? activeDisplayIdx
            : Math.min(els.length - 1, Math.max(0, lastPassedDisplayIdx + 1));
        const focusEl = els[focusIdx];
        const idealY = focusEl ? focusEl.offsetTop - Math.round(vh * 0.30) : 0;
        const maxY = Math.max(0, totalH - vh);
        const targetY = Math.max(0, Math.min(maxY, idealY));
        if (forceLayout || Math.abs(targetY - npLyricsState.lastOffsetY) >= 1) {
          npLyricsState.lastOffsetY = targetY;
          const noAnim = instant || REDUCED_MOTION.matches || !prefs.animEnabled;
          if (noAnim) {
            npLyricsLines.classList.add('is-instant');
            npLyricsLines.style.transform = `translate3d(0, ${-targetY}px, 0)`;
            void npLyricsLines.offsetWidth;
            npLyricsLines.classList.remove('is-instant');
          } else {
            npLyricsLines.style.transform = `translate3d(0, ${-targetY}px, 0)`;
          }
        }
      }
    }

    if (!clock.isPaused) {
      const nextEntry = tl[tIdx + 1];
      if (nextEntry) {
        const deltaMs = (nextEntry.startTimeMs - effectivePos) / (clock.speed || 1);
        const waitMs = Math.max(40, Math.min(500, Math.ceil(deltaMs) + 12));
        npLyricsState.timer = window.setTimeout(() => syncNowLyricsPosition(false, false), waitMs);
      }
    }
  }
  if (typeof ResizeObserver === 'function') {
    try {
      const npLyricsRo = new ResizeObserver(() => {
        if (npLyricsState.isSynced && !npLyricsSec.hidden && npHost && !npOriginal) {
          syncNowLyricsPosition(true, true);
        }
      });
      npLyricsRo.observe(npLyricsViewport);
    } catch {}
  }

  function releaseNowVideoPlayer(preferNativeHost = false) {
    const videoEl = npVideoSlot.querySelector('.VideoPlayer__container');
    npCard.classList.remove('is-video-mode');
    npVideoStage.hidden = true;
    npVideoStage.classList.remove('is-portrait');
    npVideoSpinner.hidden = true;
    npVidPipBtn.hidden = true;
    npVidFullBtn.hidden = true;
    npVidCinemaBtn.hidden = true;
    npNativeRefs.videoCinemaBtn = null;
    npNativeRefs.videoPipBtn = null;
    npNativeRefs.videoFullBtn = null;
    if (!videoEl) return;
    if (preferNativeHost) {
      const root = getNativeNpvRoot();
      const nativeHost = root?.querySelector('[data-testid="video-player-npv"], [data-testid="ads-video-player-npv"]');
      if (nativeHost?.isConnected) {
        nativeHost.insertBefore(videoEl, nativeHost.firstChild);
        return;
      }
    }
    const parking = document.getElementById('video-player-parking-surface');
    if (parking?.isConnected) {
      parking.append(videoEl);
    }
  }
  const npVideoSlotObserver = new MutationObserver(() => {
    if (npHost && !npOriginal && npCard.classList.contains('is-video-mode') && !npVideoSlot.querySelector('.VideoPlayer__container')) {
      scheduleNativeSync(40);
    }
  });
  npVideoSlotObserver.observe(npVideoSlot, { childList: true });
  function syncNowVideoPlayer(root) {
    if (!npHost || npOriginal || !root) {
      releaseNowVideoPlayer(true);
      return false;
    }
    const nativeVideoHost = root.querySelector('[data-testid="video-player-npv"], [data-testid="ads-video-player-npv"]');
    if (!nativeVideoHost) {
      if (npCard.classList.contains('is-video-mode') || npVideoSlot.querySelector('.VideoPlayer__container')) {
        releaseNowVideoPlayer(false);
      }
      return false;
    }
    const videoEl =
      npVideoSlot.querySelector('.VideoPlayer__container') ||
      nativeVideoHost.querySelector('.VideoPlayer__container') ||
      document.querySelector('#video-player-parking-surface .VideoPlayer__container');

    if (!videoEl) {
      if (npCard.classList.contains('is-video-mode')) {
        releaseNowVideoPlayer(false);
      }
      return false;
    }
    const inNativeOrUs = nativeVideoHost.contains(videoEl) || npVideoSlot.contains(videoEl);
    const inParking = Boolean(videoEl.closest('#video-player-parking-surface'));
    if (!inNativeOrUs && !inParking) {
      if (npCard.classList.contains('is-video-mode')) {
        releaseNowVideoPlayer(false);
      }
      return false;
    }

    if (videoEl.parentElement !== npVideoSlot) {
      npVideoSlot.insertBefore(videoEl, npVideoSlot.firstChild);
    }
    if (npMirrorSourceVid || npCurrentCanvasUrl) {
      stopNowCanvas(false);
    }
    npVideoStage.hidden = false;
    const isPortraitAd = Boolean(
      nativeVideoHost.getAttribute('data-testid') === 'ads-video-player-npv' &&
      nativeVideoHost.className &&
      /BQMlbPRxc3MrAxkMYY67|portrait/i.test(nativeVideoHost.className),
    );
    npVideoStage.classList.toggle('is-portrait', isPortraitAd);
    npCard.classList.add('is-video-mode');

    let isBuffering = false;
    try {
      const st = state.playerApi?.getState?.();
      isBuffering = Boolean(st?.isBuffering && !st?.isPaused);
    } catch {}
    npVideoSpinner.hidden = !isBuffering;

    let pipBtn = null, fullBtn = null, cinemaBtn = null;
    const hostBtns = nativeVideoHost.querySelectorAll('button');
    for (let i = 0; i < hostBtns.length; i++) {
      const b = hostBtns[i];
      const lbl = npCleanText(b.getAttribute('aria-label') || b.title || b.textContent);
      if (!lbl) continue;
      if (!pipBtn && /minipřehrávač|miniplayer|obraz v obraze|picture-in-picture|pip/i.test(lbl)) {
        pipBtn = b;
      } else if (!fullBtn && /cel(ou|á)\s+obrazovk|full\s*screen/i.test(lbl)) {
        fullBtn = b;
      } else if (!cinemaBtn && /rozbalit|expand|režim\s+kina|cinema/i.test(lbl)) {
        cinemaBtn = b;
      }
    }
    npNativeRefs.videoPipBtn = pipBtn;
    npNativeRefs.videoFullBtn = fullBtn;
    npNativeRefs.videoCinemaBtn = cinemaBtn;
    npVidPipBtn.hidden = !pipBtn;
    if (pipBtn) {
      const lbl = npCleanText(pipBtn.getAttribute('aria-label')) || 'Otevřít v minipřehrávači';
      npVidPipBtn.setAttribute('aria-label', lbl);
      npVidPipBtn.title = lbl;
    }
    npVidFullBtn.hidden = !fullBtn;
    if (fullBtn) {
      const lbl = npCleanText(fullBtn.getAttribute('aria-label')) || 'Zobrazení na celou obrazovku';
      npVidFullBtn.setAttribute('aria-label', lbl);
      npVidFullBtn.title = lbl;
    }
    npVidCinemaBtn.hidden = !cinemaBtn;
    if (cinemaBtn) {
      const lbl = npCleanText(cinemaBtn.getAttribute('aria-label')) || 'Rozbalit zobrazení Právě hraje';
      npVidCinemaBtn.setAttribute('aria-label', lbl);
      npVidCinemaBtn.title = lbl;
    }
    return true;
  }

  function switchToNativeNpv() {
    if (!npHost) return;
    releaseNowVideoPlayer(true);
    stopNowCanvas(false);
    stopNowLyricsTimer();
    clearTimeout(npModeSwitchingTimer);
    npModeSwitchingTimer = 0;
    npOriginal = true;
    npObserver.disconnect();
    npNativeObserver.disconnect();
    clearTimeout(npNativeTimer);
    npNativeTimer = 0;
    npCard.remove();
    mountNow(npHost);
    npBack.focus();
  }

  function applyNowArtwork(src) {
    if (src === npCurrentArtSrc) return;
    const prevSrc = npCurrentArtSrc;
    npCurrentArtSrc = src;
    clearTimeout(npFadeTimer);
    if (!src) {
      npImage.hidden = true;
      npImage.removeAttribute('src');
      npPrevImage.hidden = true;
      npPrevImage.removeAttribute('src');
      return;
    }
    if (prevSrc && !npImage.hidden && !REDUCED_MOTION.matches) {
      npPrevImage.src = prevSrc;
      npPrevImage.hidden = false;
      npPrevImage.style.opacity = '1';
    } else {
      npPrevImage.hidden = true;
    }
    npImage.src = src;
  }
  npImage.onload = () => {
    npImage.hidden = false;
    if (!npPrevImage.hidden) {
      requestAnimationFrame(() => {
        if (!npPrevImage.hidden) npPrevImage.style.opacity = '0';
      });
      npFadeTimer = window.setTimeout(() => {
        npPrevImage.hidden = true;
        npPrevImage.removeAttribute('src');
      }, 280);
    }
  };
  npImage.onerror = () => {
    npImage.hidden = true;
  };
  npAboutImg.onload = () => { npAboutImg.hidden = false; };
  npAboutImg.onerror = () => { npAboutMedia.hidden = true; npAboutTagInline.hidden = false; };
  npNextImg.onload = () => {
    npNextImg.hidden = false;
    const isWide = Boolean(npNextImg.naturalWidth && npNextImg.naturalHeight && npNextImg.naturalWidth > npNextImg.naturalHeight * 1.25);
    npNextArt.classList.toggle('is-wide', isWide);
  };
  npNextImg.onerror = () => {
    npNextImg.hidden = true;
    npNextArt.classList.remove('is-wide');
  };

  function syncNativeNpvSections() {
    if (!npHost || npOriginal || document.hidden) return;
    const root = getNativeNpvRoot();
    if (!root) return;

    // 1. Header context title (prefer context link, then primary artist — avoid duplicating track title)
    const ctxLink =
      root.querySelector('a[data-testid="context-link"]') ||
      root.querySelector('[data-testid="npv-header-section"] a') ||
      root.querySelector(':scope > div:first-child a[href]');
    const primaryArtist = npCleanText(npArtists.textContent.split(',')[0]);
    const ctxText =
      npVisibleText(ctxLink) ||
      primaryArtist ||
      npTitle.textContent ||
      'Právě hraje';
    npNativeRefs.contextTarget = ctxLink || null;
    if (npContextBtn.textContent !== ctxText) npContextBtn.textContent = ctxText;
    npContextBtn.classList.toggle('is-link', Boolean(ctxLink || npNativeRefs.titleTarget));

    // 1a. Live Music Video inside rewritten panel (claims Spotify's non-React .VideoPlayer__container)
    const videoModeActive = syncNowVideoPlayer(root);

    // 1b. Spotify Canvas — prefer live mirror of Spotify's native Betamax/Shaka Canvas <video>, fallback to URL/image
    if (!videoModeActive) {
      const surfaceEl = root.querySelector('[data-canvas-surface]');
      const nativeCanvasVid =
        surfaceEl?.querySelector('video') ||
        root.querySelector('video:not([data-testid="video-player-npv"] video):not([data-testid="ads-video-player-npv"] video):not(.VideoPlayer__container video)');
      if (nativeCanvasVid && attachLiveNativeCanvasVideo(nativeCanvasVid)) {
        // Live native canvas stream/frame mirror active
      } else {
        if (npMirrorSourceVid && (!nativeCanvasVid || !npMirrorSourceVid.isConnected)) {
          stopNowCanvasMirror();
        }
        const canvasInfo = resolveNativeCanvas(root);
        if (canvasInfo.url) {
          applyNowCanvas(canvasInfo.url, canvasInfo.type);
        } else if (!nativeCanvasVid && npCurrentCanvasUrl) {
          stopNowCanvas(true);
        }
      }
    }

    // 2. Switch to Audio / Switch to Video button (supports both PlayerAPI signals and native DOM button)
    let modeBtn = null;
    const allBtns = root.querySelectorAll('button');
    for (let i = 0; i < allBtns.length; i++) {
      const b = allBtns[i];
      if (b.closest('[data-testid="lyrics-npv-section"], [data-testid="npv-artist-bio-button"], [data-testid="carousel-scroller"]')) continue;
      const tid = b.getAttribute('data-testid') || '';
      const txt = npCleanText(b.textContent);
      const aria = npCleanText(b.getAttribute('aria-label'));
      if (
        /switch-to-(audio|video)/i.test(tid) ||
        /^(přepnout na (zvuk|video)|switch to (audio|video))$/i.test(txt) ||
        /^(přepnout na (zvuk|video)|switch to (audio|video))$/i.test(aria)
      ) {
        modeBtn = b;
        break;
      }
    }
    let signals = [];
    try {
      const pSt = state.playerApi?.getState?.();
      if (Array.isArray(pSt?.signals)) signals = pSt.signals;
    } catch {}
    const sigToAudio = signals.includes('switch-to-audio');
    const sigToVideo = signals.includes('switch-to-video');
    const domLabel = modeBtn ? npCleanText(modeBtn.textContent || modeBtn.getAttribute('aria-label')) : '';
    const domIsVideoActive = Boolean(modeBtn && /zvuk|audio/i.test(domLabel));
    const hasSwitchControl = Boolean(sigToAudio || sigToVideo || (modeBtn && domLabel));
    const isVideoActive = sigToAudio ? true : sigToVideo ? false : (domIsVideoActive || videoModeActive);
    const modeSignal = sigToAudio ? 'switch-to-audio' : sigToVideo ? 'switch-to-video' : (isVideoActive ? 'switch-to-audio' : 'switch-to-video');
    const modeLabel = hasSwitchControl
      ? (domLabel && (/zvuk|audio/i.test(domLabel) === isVideoActive)
          ? domLabel
          : (isVideoActive ? t('npSwitchToAudio') : t('npSwitchToVideo')))
      : '';
    npNativeRefs.modeBtn = modeBtn;
    npNativeRefs.modeIsVideoActive = isVideoActive;
    npNativeRefs.modeSignal = hasSwitchControl ? modeSignal : '';
    const modeSig = hasSwitchControl ? `${modeLabel}|${isVideoActive ? 1 : 0}` : '';
    if (modeSig !== npSigs.mode) {
      npSigs.mode = modeSig;
      clearTimeout(npModeSwitchingTimer);
      npModeSwitchingTimer = 0;
      npModePill.classList.remove('is-loading');
      if (hasSwitchControl && modeLabel) {
        npModePill.hidden = false;
        npModePill.innerHTML = (isVideoActive ? NP_SVG_AUDIO : NP_SVG_VIDEO) + '<span></span>';
        npModePill.querySelector('span').textContent = modeLabel;
      } else {
        npModePill.hidden = true;
      }
      npVideoBadge.hidden = true;
      npPillsRow.hidden = npModePill.hidden;
    }

    // 3. Native track title link fallback
    const nativeTrackLink =
      root.querySelector('a[href*="/track/"], a[href*="/album/"]') ||
      observedArtBar?.querySelector('[data-testid="context-item-info-title"] a, a[data-testid="context-item-link"]');
    if (nativeTrackLink) {
      npNativeRefs.titleTarget = nativeTrackLink;
      npTitle.classList.add('is-link');
    }

    // 3b. Lyrics Preview ("Náhled textu") — live time-synced from Spotify's lyrics fiber data
    const lyricsRoot = root.querySelector('[data-testid="lyrics-npv-section"]');
    if (lyricsRoot) {
      const lHeadEl = lyricsRoot.querySelector('h2, h3, header');
      const lHead = npVisibleText(lHeadEl) || t('npLyricsTitle');
      const bgVar =
        lyricsRoot.style.getPropertyValue('--lyrics-color-background')?.trim() ||
        lyricsRoot.style.backgroundColor ||
        '';
      let currentPlayerUri = '';
      try {
        currentPlayerUri = state.playerApi?.getState?.()?.item?.uri || '';
      } catch {}

      const fiberLyrics = npExtractFiberLyrics(lyricsRoot);
      const isStaleTrackFiber = Boolean(
        fiberLyrics?.uri && currentPlayerUri && fiberLyrics.uri !== currentPlayerUri,
      );

      if (!isStaleTrackFiber) {
        if (fiberLyrics && fiberLyrics.isSynced && fiberLyrics.lines.length) {
          const sortedRaw = fiberLyrics.lines
            .filter((item) => Number.isFinite(item.startTimeMs))
            .sort((a, b) => a.startTimeMs - b.startTimeMs);
          const displayLines = [];
          const timeline = [];
          let lastNonEmptyIdx = -1;
          for (let i = 0; i < sortedRaw.length; i++) {
            const raw = sortedRaw[i];
            const w = raw.words;
            const isDisplay = Boolean(w && w !== '♪' && !/nejsou\s+synchroniz|not\s+synced/i.test(w));
            if (isDisplay) {
              const dIdx = displayLines.length;
              displayLines.push({ startTimeMs: raw.startTimeMs, words: w });
              timeline.push({
                startTimeMs: raw.startTimeMs,
                displayIdx: dIdx,
                prevDisplayIdx: lastNonEmptyIdx,
              });
              lastNonEmptyIdx = dIdx;
            } else {
              timeline.push({
                startTimeMs: raw.startTimeMs,
                displayIdx: -1,
                prevDisplayIdx: lastNonEmptyIdx,
              });
            }
          }

          if (displayLines.length) {
            const trackUri = fiberLyrics.uri || currentPlayerUri;
            const lyricsSig = `SYNC|${trackUri}|${lHead}|${bgVar}|${displayLines.length}|${displayLines[0].words}|${displayLines[displayLines.length - 1].words}`;
            if (lyricsSig !== npSigs.lyrics) {
              npSigs.lyrics = lyricsSig;
              stopNowLyricsTimer();
              npLyricsSec.classList.add('is-synced');
              npLyricsSec.hidden = false;
              npLyricsTitle.textContent = lHead;
              if (bgVar) npLyricsSec.style.setProperty('--tn-lyrics-tint', bgVar);
              else npLyricsSec.style.removeProperty('--tn-lyrics-tint');
              const frag = document.createDocumentFragment();
              const lineEls = [];
              for (let idx = 0; idx < displayLines.length; idx++) {
                const p = document.createElement('p');
                p.className = 'tn-lyrics-line is-upcoming';
                p.dir = 'auto';
                p.dataset.startMs = String(Math.round(displayLines[idx].startTimeMs));
                p.textContent = displayLines[idx].words;
                frag.appendChild(p);
                lineEls.push(p);
              }
              npLyricsLines.style.transform = 'translate3d(0, 0, 0)';
              npLyricsLines.replaceChildren(frag);
              npLyricsState.trackUri = trackUri;
              npLyricsState.isSynced = true;
              npLyricsState.timeline = timeline;
              npLyricsState.lineEls = lineEls;
              npLyricsState.activeDisplayIdx = -1;
              npLyricsState.lastPassedDisplayIdx = -1;
              npLyricsState.lastOffsetY = -1;
              syncNowLyricsPosition(true, true);
              npLyricsState.raf = requestAnimationFrame(() => {
                npLyricsState.raf = 0;
                syncNowLyricsPosition(true, true);
              });
            } else if (!npLyricsState.timer) {
              syncNowLyricsPosition(false, false);
            }
          }
        } else {
          // Static / unsynced lyrics fallback
          const lLines = [];
          if (fiberLyrics && fiberLyrics.lines.length) {
            for (let j = 0; j < fiberLyrics.lines.length && lLines.length < 4; j++) {
              const w = fiberLyrics.lines[j].words;
              if (w && w !== '♪' && !/nejsou\s+synchroniz|not\s+synced/i.test(w)) lLines.push(w);
            }
          }
          if (!lLines.length) {
            const domLyricNodes = lyricsRoot.querySelectorAll('[data-testid="fullscreen-lyric"], [dir="auto"]');
            for (let i = 0; i < domLyricNodes.length && lLines.length < 4; i++) {
              const el = domLyricNodes[i];
              if (el.closest('button, header, h2, h3')) continue;
              if (el.querySelector('[data-testid="fullscreen-lyric"]')) continue;
              const t = npVisibleText(el);
              if (!t || t === lHead || t === '♪' || /nejsou\s+synchroniz|not\s+synced/i.test(t)) continue;
              if (!lLines.includes(t)) lLines.push(t);
            }
          }
          const lyricsSig = lLines.length ? `STATIC|${lHead}|${bgVar}|${lLines.join('\n')}` : '';
          if (lyricsSig !== npSigs.lyrics) {
            npSigs.lyrics = lyricsSig;
            resetNowLyricsState();
            if (lLines.length) {
              npLyricsSec.hidden = false;
              npLyricsTitle.textContent = lHead;
              if (bgVar) npLyricsSec.style.setProperty('--tn-lyrics-tint', bgVar);
              else npLyricsSec.style.removeProperty('--tn-lyrics-tint');
              const frag = document.createDocumentFragment();
              lLines.forEach((line, idx) => {
                const p = document.createElement('p');
                p.className = 'tn-lyrics-line' + (idx >= 2 ? ' is-dim' : '');
                p.dir = 'auto';
                p.textContent = line;
                frag.appendChild(p);
              });
              npLyricsLines.replaceChildren(frag);
            } else {
              npLyricsSec.hidden = true;
              npLyricsLines.replaceChildren();
            }
          }
        }
      }
    } else if (npSigs.lyrics !== '') {
      npSigs.lyrics = '';
      resetNowLyricsState();
      npLyricsSec.hidden = true;
      npLyricsLines.replaceChildren();
    }

    // 4. Related Music Videos ("Související videoklipy")
    const scroller = root.querySelector('[data-testid="carousel-scroller"]');
    const vidImgMarker = root.querySelector('[data-testid="video-card-image"]');
    let videosBox = null;
    let videosHeading = t('npVideosTitle');
    const videoItems = [];
    if (scroller || vidImgMarker) {
      let cur = (scroller || vidImgMarker).parentElement;
      while (cur && cur !== root) {
        const h = cur.querySelector(':scope > h2, :scope > div > h2, :scope > h3, :scope > div > h3');
        if (h) {
          videosBox = cur;
          const ht = npCleanText(h.textContent);
          if (ht) videosHeading = ht;
          break;
        }
        cur = cur.parentElement;
      }
      const searchScope = scroller || videosBox || (vidImgMarker && vidImgMarker.parentElement?.parentElement);
      if (searchScope) {
        const cards = searchScope.querySelectorAll('[data-encore-id="card"]');
        const sourceList = cards.length
          ? cards
          : searchScope.querySelectorAll('[data-testid="video-card-image"]');
        for (let i = 0; i < sourceList.length && videoItems.length < 10; i++) {
          const raw = sourceList[i];
          const card = raw.matches('[data-encore-id="card"], [data-video-preview-card]')
            ? raw
            : raw.closest('[data-encore-id="card"], [data-video-preview-card], div[role="group"], li, div');
          if (!card) continue;
          const img = card.querySelector('img[data-testid="video-card-image"], img');
          const imgUrl = npExtractImgUrl(img);
          const titleEl = card.querySelector('[data-encore-id="cardTitle"], a[title], p');
          const subEl = card.querySelector('[data-encore-id="cardSubtitle"]');
          let title = npVisibleText(titleEl);
          let subtitle = npVisibleText(subEl);
          if (!subtitle) {
            const textEls = card.querySelectorAll('[data-encore-id="text"], a, p, span');
            for (let j = 0; j < textEls.length; j++) {
              if (textEls[j].querySelector('[data-encore-id="text"]')) continue;
              const t = npVisibleText(textEls[j]);
              if (!t || t === title) continue;
              if (!title) title = t;
              else {
                subtitle = t;
                break;
              }
            }
          }
          // Encore VideoPreviewCard puts the play/pause onClick handler on its internal
          // card__on-click [role="button"] div — NOT on a[href] (artist link) or trailing <button> (3-dots menu).
          const playClickEl =
            card.querySelector('[role="button"][aria-labelledby^="card-title-"], [class*="card__on-click"], [role="button"][tabindex="0"]') ||
            card.querySelector('button[aria-label*="Přehr"], button[aria-label*="Play"], button[aria-label*="Pozastav"], button[aria-label*="Pause"]') ||
            null;
          const labelledBy = playClickEl?.getAttribute('aria-labelledby') || card.getAttribute('aria-labelledby') || '';
          const uriMatch =
            (card.id && /^spotify:[a-z]+:[a-zA-Z0-9]+$/.test(card.id) && card.id) ||
            (labelledBy.match(/spotify:[a-z]+:[a-zA-Z0-9]+/) || [])[0] ||
            '';
          if (title || imgUrl) {
            videoItems.push({ imgUrl, title, subtitle, cardEl: card, playClickEl, uri: uriMatch });
          }
        }
      }
    }
    npNativeRefs.videoCards = videoItems;
    const videosSig = videoItems.length
      ? videosHeading + '||' + videoItems.map((v) => `${v.imgUrl}|${v.title}|${v.subtitle}`).join(';')
      : '';
    if (videosSig !== npSigs.videos) {
      npSigs.videos = videosSig;
      if (videoItems.length) {
        npVideosSec.hidden = false;
        npVideosTitle.textContent = videosHeading;
        npVideosNav.hidden = videoItems.length <= 2;
        const frag = document.createDocumentFragment();
        videoItems.forEach((item, idx) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'tn-video-card';
          const thumb = document.createElement('span');
          thumb.className = 'tn-video-thumb';
          if (item.imgUrl) {
            const im = document.createElement('img');
            im.decoding = 'async';
            im.alt = '';
            im.src = item.imgUrl;
            thumb.appendChild(im);
          }
          const playIcon = document.createElement('span');
          playIcon.className = 'tn-video-play';
          playIcon.setAttribute('aria-hidden', 'true');
          playIcon.innerHTML = '<svg viewBox="0 0 16 16"><path d="M4.2 2.8a.75.75 0 0 1 1.13-.65l8.1 4.95a.75.75 0 0 1 0 1.28l-8.1 4.95a.75.75 0 0 1-1.13-.65V2.8Z"/></svg>';
          thumb.appendChild(playIcon);
          const tEl = document.createElement('strong');
          tEl.className = 'tn-video-name';
          tEl.dir = 'auto';
          tEl.textContent = item.title;
          const sEl = document.createElement('span');
          sEl.className = 'tn-video-artist';
          sEl.dir = 'auto';
          sEl.textContent = item.subtitle;
          btn.append(thumb, tEl, sEl);
          btn.onclick = () => {
            const curItem = npNativeRefs.videoCards[idx] || item;
            let triggered = false;
            const target =
              (curItem.playClickEl?.isConnected && curItem.playClickEl) ||
              curItem.cardEl?.querySelector?.('[role="button"][aria-labelledby^="card-title-"], [class*="card__on-click"], [role="button"][tabindex="0"]') ||
              null;
            if (target?.isConnected) {
              target.click();
              triggered = true;
            }
            if (!triggered && curItem.cardEl?.isConnected) {
              try {
                const fk = Object.keys(curItem.cardEl).find(
                  (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'),
                );
                let fib = fk ? curItem.cardEl[fk] : null;
                for (let step = 0; fib && step < 12; step++) {
                  if (typeof fib.memoizedProps?.onClick === 'function') {
                    fib.memoizedProps.onClick({ preventDefault() {}, stopPropagation() {}, currentTarget: curItem.cardEl, target: curItem.cardEl });
                    triggered = true;
                    break;
                  }
                  fib = fib.return;
                }
              } catch {}
            }
            if (!triggered && curItem.uri && typeof state.playerApi?.play === 'function') {
              try {
                Promise.resolve(state.playerApi.play({ uri: curItem.uri }, {}, {})).catch(() => {});
                triggered = true;
              } catch {}
            }
            if (triggered) {
              if (npScroll && npScroll.scrollTop > 40) {
                npScroll.scrollTo({ top: 0, behavior: REDUCED_MOTION.matches || !prefs.animEnabled ? 'auto' : 'smooth' });
              }
              scheduleNativeSync(120);
              window.setTimeout(() => { if (npHost && !npOriginal) syncNativeNpvSections(); }, 450);
              window.setTimeout(() => { if (npHost && !npOriginal) syncNativeNpvSections(); }, 1000);
            }
          };
          frag.appendChild(btn);
        });
        npVideosRail.replaceChildren(frag);
      } else {
        npVideosSec.hidden = true;
        npVideosRail.replaceChildren();
      }
    }

    // 5. About the Artist ("O umělci")
    let bioRoot = root.querySelector('[data-testid="npv-artist-bio-button"]');
    if (!bioRoot) {
      const candidates = root.querySelectorAll('section, [role="button"], div');
      for (let i = 0; i < candidates.length; i++) {
        const el = candidates[i];
        if (el === root || el.contains(scroller || null)) continue;
        const headingEl = el.querySelector(':scope > div h2, :scope > div > div > span, :scope > h2');
        const hTxt = npCleanText(headingEl?.textContent);
        if (/^(o\s+umělci|about\s+the\s+artist)$/i.test(hTxt)) {
          bioRoot = el;
          break;
        }
      }
    }
    if (!bioRoot) {
      const leafEls = root.querySelectorAll('div, span, p');
      for (let i = 0; i < leafEls.length; i++) {
        const el = leafEls[i];
        if (el.children.length > 0) continue;
        const t = npCleanText(el.textContent);
        if (/\d[\d\s.,]*\s*(posluchač|monthly\s*listener)/i.test(t)) {
          bioRoot = el.closest('[data-testid="npv-artist-bio-button"], [role="button"], section') || el.parentElement?.parentElement?.parentElement;
          break;
        }
      }
    }
    if (bioRoot && bioRoot !== root) {
      let heroImg = '';
      const imgs = bioRoot.querySelectorAll('img');
      for (let i = 0; i < imgs.length; i++) {
        const u = npExtractImgUrl(imgs[i]);
        if (u) { heroImg = u; break; }
      }
      if (!heroImg) {
        const styled = bioRoot.querySelectorAll('[style*="background"]');
        for (let i = 0; i < styled.length; i++) {
          const u = npExtractUrlFromBg(styled[i].style.backgroundImage || styled[i].getAttribute('style') || '');
          if (u) { heroImg = u; break; }
        }
      }
      if (!heroImg) {
        const topDivs = bioRoot.querySelectorAll(':scope > div, :scope > div > div');
        for (let i = 0; i < Math.min(topDivs.length, 6); i++) {
          try {
            const u = npExtractUrlFromBg(getComputedStyle(topDivs[i]).backgroundImage);
            if (u) { heroImg = u; break; }
          } catch {}
        }
      }

      let tagLabel = 'O umělci';
      let listenersText = '';
      let bioText = '';
      const artistLink = bioRoot.querySelector('a[href*="/artist/"]');
      const followBtn =
        bioRoot.querySelector('button[data-encore-id="buttonSecondary"]') ||
        Array.from(bioRoot.querySelectorAll('button')).find((b) =>
          /^(sledovat|sledováno|zrušit sledování|follow|following|unfollow)$/i.test(npCleanText(b.textContent)),
        ) ||
        null;
      const followLabel = followBtn ? npCleanText(followBtn.textContent) : '';
      const isFollowing = Boolean(
        followBtn &&
          (followBtn.getAttribute('aria-pressed') === 'true' ||
            /sledováno|zrušit|following|unfollow/i.test(followLabel)),
      );

      const rawArtistLinkText = npCleanText(artistLink?.textContent);
      let artistName = npStripVerifiedSr(npVisibleText(artistLink));
      const nodes = bioRoot.querySelectorAll('h2, h3, p, span, div, a');
      for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i];
        if (followBtn && (el === followBtn || followBtn.contains(el))) continue;
        if (el.querySelector('button, section')) continue;
        const txt = npVisibleText(el, followBtn);
        if (!txt) continue;
        if (/^(o\s+umělci|about\s+the\s+artist)$/i.test(txt)) {
          tagLabel = txt;
          continue;
        }
        if (!listenersText && el.children.length <= 1 && /\d[\d\s.,]*\s*(posluchač|listener)/i.test(txt) && txt.length < 64) {
          listenersText = txt;
          continue;
        }
      }
      if (!artistName) {
        artistName = npStripVerifiedSr(npArtists.textContent.split(',')[0]) || '';
      }
      for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i];
        if (followBtn && (el === followBtn || followBtn.contains(el))) continue;
        if (el.querySelector('button, h2')) continue;
        if (el.tagName !== 'P' && el.querySelector('a[href*="/artist/"]')) continue;
        const txt = npVisibleText(el, followBtn);
        if (
          txt.length >= 24 &&
          txt !== tagLabel &&
          txt !== artistName &&
          txt !== listenersText &&
          !/\d[\d\s.,]*\s*(posluchač|listener)/i.test(txt) &&
          txt.length > bioText.length
        ) {
          bioText = txt;
        }
      }
      const hasVerified = Boolean(
        /(Verified\s+account|Verified\s+artist|Ověřený\s+účet|Ověřený\s+umělec)/i.test(rawArtistLinkText) ||
          bioRoot.querySelector(
            '[aria-label*="Ověřen" i], [aria-label*="Verified" i], [title*="Ověřen" i], [title*="Verified" i], [data-testid*="verified" i]',
          ) ||
          (artistLink && artistLink.querySelector('svg')) ||
          (artistLink?.parentElement &&
            Array.from(artistLink.parentElement.querySelectorAll('svg')).some(
              (s) => !s.closest('button'),
            )),
      );

      npNativeRefs.aboutCardTarget =
        bioRoot.matches('[data-testid="npv-artist-bio-button"], [role="button"], button')
          ? bioRoot
          : bioRoot.querySelector('[data-testid="npv-artist-bio-button"], [role="button"]') || bioRoot;
      npNativeRefs.aboutArtistTarget = artistLink || null;
      npNativeRefs.aboutFollowBtn = followBtn;

      const aboutSig = `${heroImg}|${tagLabel}|${artistName}|${hasVerified ? 1 : 0}|${listenersText}|${followLabel}|${isFollowing ? 1 : 0}|${bioText}`;
      if (aboutSig !== npSigs.about) {
        npSigs.about = aboutSig;
        if (artistName || bioText || heroImg) {
          npAboutSec.hidden = false;
          npAboutTag.textContent = tagLabel;
          npAboutTagInline.textContent = tagLabel;
          if (heroImg) {
            npAboutMedia.hidden = false;
            npAboutTagInline.hidden = true;
            if (npAboutImg.getAttribute('src') !== heroImg) {
              npAboutImg.hidden = false;
              npAboutImg.src = heroImg;
            }
          } else {
            npAboutMedia.hidden = true;
            npAboutTagInline.hidden = false;
            npAboutImg.removeAttribute('src');
          }
          npAboutName.textContent = artistName;
          npAboutName.classList.toggle('is-link', Boolean(artistLink));
          npAboutVerified.hidden = !hasVerified;
          npAboutListeners.textContent = listenersText;
          npAboutListeners.hidden = !listenersText;
          if (followBtn && followLabel) {
            npAboutFollow.hidden = false;
            npAboutFollow.textContent = followLabel;
            npAboutFollow.classList.toggle('is-following', isFollowing);
            npAboutFollow.setAttribute('aria-pressed', isFollowing ? 'true' : 'false');
          } else {
            npAboutFollow.hidden = true;
          }
          if (bioText) {
            npAboutBio.hidden = false;
            npAboutBio.textContent = bioText;
          } else {
            npAboutBio.hidden = true;
          }
        } else {
          npAboutSec.hidden = true;
        }
      }
    } else if (npSigs.about !== '') {
      npSigs.about = '';
      npAboutSec.hidden = true;
      npNativeRefs.aboutCardTarget = null;
      npNativeRefs.aboutArtistTarget = null;
      npNativeRefs.aboutFollowBtn = null;
    }

    // 6. Credits ("Informace o tvůrcích") & Next in Queue ("Další ve frontě")
    let creditsSec = null;
    let nextSec = null;
    const sections = root.querySelectorAll('section');
    for (let i = 0; i < sections.length; i++) {
      const sec = sections[i];
      const h = sec.querySelector('h2, h3');
      const ht = npCleanText(h?.textContent);
      if (!creditsSec && /^(informace\s+o\s+tvůrcích|credits)/i.test(ht)) {
        creditsSec = sec;
      } else if (!nextSec && /^(další\s+ve\s+frontě|další\s+v\s+pořadí|next\s+in\s+queue|next\s+up)/i.test(ht)) {
        nextSec = sec;
      }
    }

    if (creditsSec) {
      const h = creditsSec.querySelector('h2, h3');
      const headText = npCleanText(h?.textContent) || t('npCreditsTitle');
      const headBox = h?.parentElement;
      const moreBtn =
        headBox?.querySelector('button') ||
        Array.from(creditsSec.querySelectorAll('button')).find((b) =>
          /zobrazit\s+vše|show\s+all/i.test(npCleanText(b.textContent)),
        ) ||
        null;
      const moreLabel = moreBtn ? npCleanText(moreBtn.textContent) : '';
      npNativeRefs.creditsMoreBtn = moreBtn;

      // Extract contributor rows cleanly (Encore listRow first, then structural fallback)
      const rows = [];
      const encoreRows = creditsSec.querySelectorAll('[data-encore-id="listRow"]');
      let rowEls = [];
      if (encoreRows.length) {
        rowEls = Array.from(encoreRows);
      } else {
        const bodyContainer = headBox?.parentElement || creditsSec;
        const bodyChildren = Array.from(bodyContainer.children).filter((el) => el !== headBox);
        rowEls = bodyChildren;
        for (let depth = 0; depth < 3 && rowEls.length === 1 && rowEls[0].children.length >= 1; depth++) {
          if (rowEls[0].querySelector(':scope > button')) break;
          rowEls = Array.from(rowEls[0].children);
        }
      }
      for (let i = 0; i < rowEls.length && rows.length < 6; i++) {
        const row = rowEls[i];
        if (!row || row === headBox || row.contains(h)) continue;
        const fBtn =
          row.querySelector('button[data-encore-id="buttonSecondary"]') ||
          Array.from(row.querySelectorAll('button')).find((b) =>
            /^(sledovat|sledováno|zrušit sledování|follow|following|unfollow)$/i.test(npVisibleText(b)),
          ) ||
          null;
        const aLink = row.querySelector('a[href*="/artist/"], a[href]');
        const listRowClickEl =
          Array.from(
            row.querySelectorAll(
              '[role="button"][aria-labelledby^="listrow-title-"], [data-testid="mouse-only-link"], [class*="list-row__on-click"], [class*="listRow__on-click"], [role="button"][tabindex="0"]',
            ),
          ).find((el) => !fBtn || (el !== fBtn && !fBtn.contains(el))) || null;
        let hasFiberOnClick = false;
        let externalUrl = '';
        try {
          const fk = Object.keys(row).find(
            (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'),
          );
          let fib = fk ? row[fk] : null;
          for (let step = 0; fib && step < 10; step++) {
            const p = fib.memoizedProps;
            if (p) {
              if (!hasFiberOnClick && typeof p.onClick === 'function') hasFiberOnClick = true;
              if (!externalUrl && typeof p.contributor?.url === 'string' && p.contributor.url) {
                externalUrl = p.contributor.url;
              }
            }
            fib = fib.return;
          }
        } catch {}
        const clickEl = listRowClickEl || aLink || null;
        const isClickable = Boolean(clickEl || hasFiberOnClick || externalUrl);
        const fLabel = fBtn ? npVisibleText(fBtn) : '';
        const fActive = Boolean(
          fBtn &&
            (fBtn.getAttribute('aria-pressed') === 'true' ||
              /sledováno|zrušit|following|unfollow/i.test(fLabel)),
        );

        let name = '';
        let role = '';
        const titleEl = row.querySelector('[data-encore-id="listRowTitle"], [id^="listrow-title-"]');
        const subEl = row.querySelector('[data-encore-id="listRowSubtitle"], [id^="listrow-subtitle-"]');
        if (titleEl) name = npStripVerifiedSr(npVisibleText(titleEl, fBtn));
        if (subEl) role = npVisibleText(subEl, fBtn);

        if (!name || !role) {
          const textEls = Array.from(row.querySelectorAll('[data-encore-id="text"]')).filter(
            (el) => (!fBtn || (el !== fBtn && !fBtn.contains(el))) && !el.querySelector('[data-encore-id="text"]'),
          );
          const encoreParts = [];
          for (let j = 0; j < textEls.length; j++) {
            const t = npStripVerifiedSr(npVisibleText(textEls[j], fBtn));
            if (t && !encoreParts.includes(t)) encoreParts.push(t);
          }
          if (encoreParts.length >= 2) {
            if (!name) name = encoreParts[0];
            if (!role) {
              const rest = encoreParts.filter((t) => t !== name);
              if (rest.length) role = rest.join(' • ');
            }
          }
        }

        if (!name || !role) {
          const leafParts = [];
          const collectLeaves = (node) => {
            if (!node || node === fBtn) return;
            if (node.nodeType === 1) {
              const tag = node.tagName.toUpperCase();
              if (tag === 'SVG' || tag === 'TITLE' || tag === 'STYLE' || tag === 'SCRIPT' || node.hidden || node.getAttribute('aria-hidden') === 'true') return;
              if (node.children.length === 0) {
                const t = npStripVerifiedSr(npVisibleText(node, fBtn));
                if (t) leafParts.push(t);
                return;
              }
              for (let c = node.firstChild; c; c = c.nextSibling) {
                if (c.nodeType === 3) {
                  const t = npCleanText(c.nodeValue);
                  if (t) leafParts.push(t);
                } else {
                  collectLeaves(c);
                }
              }
            }
          };
          collectLeaves(row);
          if (!name && aLink) name = npStripVerifiedSr(npVisibleText(aLink, fBtn));
          if (!name && leafParts[0]) name = leafParts[0];
          if (!role && leafParts.length > 1) {
            const rest = leafParts.filter((t, idx) => !(idx === 0 && t === name));
            if (rest.length) {
              role = rest
                .join(' ')
                .replace(/\s*([•·])\s*/g, ' $1 ')
                .replace(/\s*,\s*/g, ', ')
                .replace(/\s+/g, ' ')
                .trim();
            }
          }
        }

        const hasTrailingExtSvg = Boolean(
          isClickable &&
            !fBtn &&
            Array.from(row.querySelectorAll('svg')).some(
              (svg) => !titleEl?.contains(svg) && !subEl?.contains(svg) && !fBtn?.contains(svg),
            ),
        );
        const isExternal = Boolean(externalUrl || hasTrailingExtSvg);

        if (name) {
          rows.push({
            name,
            role,
            rowEl: row,
            clickEl,
            isClickable,
            isExternal,
            externalUrl,
            fBtn,
            fLabel,
            fActive,
          });
        }
      }

      npNativeRefs.creditRows = rows;
      const creditsSig =
        rows.length
          ? `${headText}|${moreLabel}||` +
            rows
              .map((r) => `${r.name}|${r.role}|${r.isClickable ? 1 : 0}|${r.isExternal ? 1 : 0}|${r.fLabel}|${r.fActive ? 1 : 0}`)
              .join(';')
          : '';
      if (creditsSig !== npSigs.credits) {
        npSigs.credits = creditsSig;
        if (rows.length) {
          npCreditsSec.hidden = false;
          npCreditsTitle.textContent = headText;
          if (moreBtn && moreLabel) {
            npCreditsMore.hidden = false;
            npCreditsMore.textContent = moreLabel;
          } else {
            npCreditsMore.hidden = true;
          }
          const frag = document.createDocumentFragment();
          const triggerCreditOpen = (idx, fallbackItem) => {
            const cur = npNativeRefs.creditRows[idx] || fallbackItem;
            if (!cur || !cur.isClickable) return;
            const target =
              (cur.clickEl?.isConnected && cur.clickEl) ||
              cur.rowEl?.querySelector?.(
                '[role="button"][aria-labelledby^="listrow-title-"], [data-testid="mouse-only-link"], [class*="list-row__on-click"], [class*="listRow__on-click"], [role="button"][tabindex="0"], a[href]',
              ) ||
              null;
            if (target?.isConnected && target !== cur.fBtn) {
              target.click();
              return;
            }
            if (cur.rowEl?.isConnected) {
              try {
                const fk = Object.keys(cur.rowEl).find(
                  (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'),
                );
                let fib = fk ? cur.rowEl[fk] : null;
                for (let step = 0; fib && step < 10; step++) {
                  if (typeof fib.memoizedProps?.onClick === 'function') {
                    fib.memoizedProps.onClick({
                      preventDefault() {},
                      stopPropagation() {},
                      currentTarget: cur.rowEl,
                      target: cur.rowEl,
                    });
                    return;
                  }
                  fib = fib.return;
                }
              } catch {}
            }
            if (cur.externalUrl) {
              window.open(cur.externalUrl, '_blank', 'noopener,noreferrer');
            }
          };
          rows.forEach((item, idx) => {
            const rowEl = document.createElement('div');
            rowEl.className = 'tn-credit-row' + (item.isClickable ? ' is-clickable' : '');
            const info = document.createElement('div');
            info.className = 'tn-credit-info';
            const nameEl = document.createElement(item.isClickable ? 'button' : 'span');
            if (item.isClickable) {
              nameEl.type = 'button';
              nameEl.className = 'tn-credit-name is-link';
              nameEl.onclick = (ev) => {
                ev.stopPropagation();
                triggerCreditOpen(idx, item);
              };
              rowEl.onclick = (ev) => {
                if (ev.target?.closest?.('.tn-follow-btn')) return;
                triggerCreditOpen(idx, item);
              };
            } else {
              nameEl.className = 'tn-credit-name';
            }
            nameEl.dir = 'auto';
            nameEl.textContent = item.name;
            info.appendChild(nameEl);
            if (item.role) {
              const roleEl = document.createElement('span');
              roleEl.className = 'tn-credit-role';
              roleEl.dir = 'auto';
              roleEl.textContent = item.role;
              info.appendChild(roleEl);
            }
            rowEl.appendChild(info);
            if (item.fBtn && item.fLabel) {
              const fb = document.createElement('button');
              fb.type = 'button';
              fb.className = 'tn-follow-btn' + (item.fActive ? ' is-following' : '');
              fb.textContent = item.fLabel;
              fb.setAttribute('aria-pressed', item.fActive ? 'true' : 'false');
              fb.onclick = (ev) => {
                ev.stopPropagation();
                const cur = npNativeRefs.creditRows[idx] || item;
                if (!cur.fBtn?.isConnected) return;
                cur.fBtn.click();
                scheduleNativeSync(140);
                scheduleNativeSync(450);
              };
              rowEl.appendChild(fb);
            } else if (item.isExternal) {
              const extIcon = document.createElement('span');
              extIcon.className = 'tn-credit-ext';
              extIcon.setAttribute('aria-hidden', 'true');
              extIcon.innerHTML = NP_SVG_EXT;
              rowEl.appendChild(extIcon);
            }
            frag.appendChild(rowEl);
          });
          npCreditsList.replaceChildren(frag);
        } else {
          npCreditsSec.hidden = true;
          npCreditsList.replaceChildren();
        }
      }
    } else if (npSigs.credits !== '') {
      npSigs.credits = '';
      npCreditsSec.hidden = true;
      npCreditsList.replaceChildren();
      npNativeRefs.creditsMoreBtn = null;
    }

    // 7. Merch ("Merch")
    let merchSec = null;
    const offerMarker = root.querySelector('[data-testid="offer-name"]');
    if (offerMarker) {
      let cur = offerMarker.parentElement;
      while (cur && cur !== root) {
        if (cur.tagName === 'SECTION') {
          merchSec = cur;
          break;
        }
        const h = cur.querySelector(':scope > h2, :scope > div > h2, :scope > h3, :scope > div > h3');
        if (h && /merch|zboží/i.test(npVisibleText(h))) {
          merchSec = cur;
          break;
        }
        cur = cur.parentElement;
      }
      if (!merchSec) merchSec = offerMarker.closest('section') || offerMarker.parentElement?.parentElement?.parentElement || null;
    }
    if (!merchSec) {
      const mHeads = root.querySelectorAll('h2, h3');
      for (let i = 0; i < mHeads.length; i++) {
        if (/^(merch(andise)?|zboží)$/i.test(npVisibleText(mHeads[i]))) {
          merchSec = mHeads[i].closest('section') || mHeads[i].parentElement?.parentElement || null;
          if (merchSec && merchSec !== root) break;
        }
      }
    }

    if (merchSec && merchSec !== root) {
      const mh = merchSec.querySelector('h2, h3');
      const merchHead = npVisibleText(mh) || 'Merch';
      const merchHeadBox = mh?.parentElement || null;
      const merchMore =
        merchHeadBox?.querySelector('a[href], button') ||
        Array.from(merchSec.querySelectorAll('a[href], button')).find((b) =>
          /^(zobrazit\s+vše|show\s+all|see\s+all)$/i.test(npVisibleText(b)),
        ) ||
        null;
      const merchMoreLabel = merchMore ? npVisibleText(merchMore) : '';
      npNativeRefs.merchMoreBtn = merchMore;

      const merchItems = [];
      const seenMerch = new Set();
      const offerNameEls = merchSec.querySelectorAll('[data-testid="offer-name"]');
      const allMerchImgs = merchSec.querySelectorAll('img');
      const fiberMerch = npReadFiberMerchItems(offerNameEls[0] || merchSec) || npReadFiberMerchItems(merchSec);
      const findImgInBox = (box) => {
        if (!box) return '';
        const im = box.querySelector('img');
        const u1 = npExtractImgUrl(im);
        if (u1) return u1;
        const bgEls = box.querySelectorAll('[style*="background"]');
        for (let k = 0; k < bgEls.length; k++) {
          const u2 = npExtractUrlFromBg(bgEls[k].style.backgroundImage || bgEls[k].getAttribute('style') || '');
          if (u2) return u2;
        }
        return '';
      };
      const matchFiberMerchImg = (name, idx) => {
        if (!Array.isArray(fiberMerch) || !fiberMerch.length) return '';
        const low = (name || '').toLowerCase();
        const byName = low
          ? fiberMerch.find((m) => {
              const mn = npCleanText(m?.name || m?.title || '').toLowerCase();
              return mn && (mn === low || mn.startsWith(low.replace(/\.+$/, '')) || low.startsWith(mn));
            })
          : null;
        return npMerchObjImg(byName || fiberMerch[idx]);
      };
      if (offerNameEls.length) {
        for (let i = 0; i < offerNameEls.length && merchItems.length < 6; i++) {
          const nameEl = offerNameEls[i];
          // Walk up from offer-name to the enclosing row that contains both the title and its thumbnail
          let itemBox = null;
          let cur = nameEl.parentElement;
          while (cur && cur !== merchSec) {
            if (cur.querySelectorAll('[data-testid="offer-name"]').length > 1) break;
            if (cur.querySelector('img, [style*="background"]')) {
              itemBox = cur;
              break;
            }
            cur = cur.parentElement;
          }
          if (!itemBox) {
            itemBox =
              nameEl.closest('[data-encore-id="listRow"], li, a[href], button') ||
              nameEl.parentElement?.parentElement ||
              nameEl.parentElement;
          }
          if (!itemBox || itemBox === merchSec || seenMerch.has(itemBox)) continue;
          seenMerch.add(itemBox);
          const name = npVisibleText(nameEl);
          let imgUrl = findImgInBox(itemBox);
          if (!imgUrl && allMerchImgs.length === offerNameEls.length) {
            imgUrl = npExtractImgUrl(allMerchImgs[i]);
          }
          if (!imgUrl) {
            imgUrl = matchFiberMerchImg(name, i);
          }
          let sub = '';
          const subEl = itemBox.querySelector('[data-testid="offer-price"], [data-testid="offer-description"], [data-encore-id="listRowSubtitle"]');
          if (subEl && subEl !== nameEl) sub = npVisibleText(subEl);
          const clickTarget =
            nameEl.closest('a[href], button') ||
            (itemBox.matches('a[href], button') ? itemBox : itemBox.querySelector('a[href], button')) ||
            itemBox;
          if (name || imgUrl) {
            merchItems.push({ name, sub, imgUrl, clickTarget });
          }
        }
      } else {
        const candidates = merchSec.querySelectorAll('[data-encore-id="listRow"], a[href], li');
        for (let i = 0; i < candidates.length && merchItems.length < 6; i++) {
          const itemBox = candidates[i];
          if (itemBox === merchMore || (merchHeadBox && merchHeadBox.contains(itemBox))) continue;
          const tEl = itemBox.querySelector('[data-encore-id="listRowTitle"], [data-encore-id="text"], p, span');
          const sEl = itemBox.querySelector('[data-encore-id="listRowSubtitle"]');
          const name = npVisibleText(tEl) || npVisibleText(itemBox);
          let imgUrl = findImgInBox(itemBox);
          if (!imgUrl) imgUrl = findImgInBox(itemBox.parentElement !== merchSec ? itemBox.parentElement : null);
          if (!imgUrl) imgUrl = matchFiberMerchImg(name, merchItems.length);
          const sub = sEl && sEl !== tEl ? npVisibleText(sEl) : '';
          const clickTarget =
            itemBox.matches('a[href], button')
              ? itemBox
              : itemBox.querySelector('a[href], button') || itemBox;
          if ((name || imgUrl) && !seenMerch.has(name + '|' + imgUrl)) {
            seenMerch.add(name + '|' + imgUrl);
            merchItems.push({ name, sub, imgUrl, clickTarget });
          }
        }
      }

      const merchSig = merchItems.length
        ? `${merchHead}|${merchMoreLabel}||` +
          merchItems.map((m) => `${m.imgUrl}|${m.name}|${m.sub}`).join(';')
        : '';
      if (merchSig !== npSigs.merch) {
        npSigs.merch = merchSig;
        if (merchItems.length) {
          npMerchSec.hidden = false;
          npMerchTitle.textContent = merchHead;
          if (merchMore && merchMoreLabel) {
            npMerchMore.hidden = false;
            npMerchMore.textContent = merchMoreLabel;
          } else {
            npMerchMore.hidden = true;
          }
          const frag = document.createDocumentFragment();
          for (const item of merchItems) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'tn-merch-row';
            const art = document.createElement('span');
            art.className = 'tn-merch-art';
            if (item.imgUrl) {
              const im = document.createElement('img');
              im.decoding = 'async';
              im.alt = '';
              im.src = item.imgUrl;
              art.appendChild(im);
            }
            const meta = document.createElement('span');
            meta.className = 'tn-merch-meta';
            const titleEl = document.createElement('strong');
            titleEl.className = 'tn-merch-name';
            titleEl.dir = 'auto';
            titleEl.textContent = item.name;
            meta.appendChild(titleEl);
            if (item.sub) {
              const subEl = document.createElement('span');
              subEl.className = 'tn-merch-sub';
              subEl.dir = 'auto';
              subEl.textContent = item.sub;
              meta.appendChild(subEl);
            }
            const ext = document.createElement('span');
            ext.className = 'tn-merch-arrow';
            ext.setAttribute('aria-hidden', 'true');
            ext.innerHTML = '<svg viewBox="0 0 16 16"><path d="M5.25 3.5a.75.75 0 0 0 0 1.5h4.69L3.22 11.72a.75.75 0 1 0 1.06 1.06L11 6.06v4.69a.75.75 0 0 0 1.5 0v-6.5a.75.75 0 0 0-.75-.75h-6.5Z"/></svg>';
            btn.append(art, meta, ext);
            btn.onclick = () => {
              if (item.clickTarget?.isConnected) item.clickTarget.click();
            };
            frag.appendChild(btn);
          }
          npMerchList.replaceChildren(frag);
        } else {
          npMerchSec.hidden = true;
          npMerchList.replaceChildren();
        }
      }
    } else if (npSigs.merch !== '') {
      npSigs.merch = '';
      npMerchSec.hidden = true;
      npMerchList.replaceChildren();
      npNativeRefs.merchMoreBtn = null;
    }

    // 8. Next in Queue ("Další ve frontě")
    if (!nextSec) {
      const qHeads = root.querySelectorAll('h2, h3');
      for (let i = 0; i < qHeads.length; i++) {
        if (/^(další\s+ve\s+frontě|další\s+v\s+pořadí|next\s+in\s+queue|next\s+up)/i.test(npVisibleText(qHeads[i]))) {
          nextSec = qHeads[i].closest('section') || qHeads[i].parentElement?.parentElement || null;
          if (nextSec && nextSec !== root) break;
        }
      }
    }

    let nextHead = t('npNextTitle');
    let nextOpenLabel = t('npOpenQueue');
    let nextImgUrl = '';
    let nextTitle = '';
    let nextArtist = '';
    let nextOpenBtn = null;
    let nextPlayTarget = null;
    let nextPlayIsDbl = false;

    if (nextSec && nextSec !== root) {
      const h = nextSec.querySelector('h2, h3');
      const headBox = h?.parentElement || null;
      nextHead = npVisibleText(h) || t('npNextTitle');
      nextOpenBtn =
        headBox?.querySelector('button') ||
        Array.from(nextSec.querySelectorAll('button')).find((b) =>
          /otevřít\s+frontu|open\s+queue/i.test(npVisibleText(b)),
        ) ||
        null;
      nextOpenLabel = nextOpenBtn ? npVisibleText(nextOpenBtn) : t('npOpenQueue');

      const bodyParent = headBox?.parentElement || nextSec;
      const row =
        nextSec.querySelector('[data-encore-id="listRow"]') ||
        nextSec.querySelector('[tabindex="0"]') ||
        Array.from(bodyParent.children).find((el) => el !== headBox && (!h || !el.contains(h))) ||
        null;
      const scope = row || nextSec;
      const img =
        scope.querySelector('img[data-testid="entity-image"], img') ||
        nextSec.querySelector('img');
      nextImgUrl = npExtractImgUrl(img);

      const tEl = scope.querySelector(
        '[data-encore-id="listRowTitle"], [id^="listrow-title-"], a[href*="/track/"], a[href*="/album/"]',
      );
      const sEl = scope.querySelector(
        '[data-encore-id="listRowSubtitle"], [id^="listrow-subtitle-"]',
      );
      if (tEl && (!headBox || !headBox.contains(tEl))) nextTitle = npVisibleText(tEl);
      if (sEl && (!headBox || !headBox.contains(sEl))) nextArtist = npVisibleText(sEl);

      // Prefer structured React Fiber item on NextInQueueRow (memoizedProps.item) whenever DOM title/artist is missing or ambiguous
      if (!nextTitle || !nextArtist || !nextImgUrl || nextTitle === nextArtist) {
        try {
          const probe = row || nextSec.firstElementChild || nextSec;
          const fk = probe && Object.keys(probe).find(
            (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'),
          );
          if (fk) {
            let fib = probe[fk];
            for (let steps = 0; fib && steps < 22; steps++) {
              const it = fib.memoizedProps?.item;
              if (it && typeof it === 'object' && (it.name || it.metadata?.title || it.uri)) {
                const fibName = npCleanText(it.name || it.metadata?.title || '');
                const fibArtist = Array.isArray(it.artists)
                  ? it.artists.map((a) => npCleanText(a?.name)).filter(Boolean).join(', ')
                  : npCleanText(it.metadata?.artist_name || '');
                if (fibName && (!nextTitle || nextTitle === nextArtist)) nextTitle = fibName;
                if (fibArtist && !nextArtist) nextArtist = fibArtist;
                if (!nextImgUrl && Array.isArray(it.images) && it.images.length) {
                  const pick = it.images.find((im) => im.width >= 120 && im.width <= 480) || it.images[0];
                  nextImgUrl = npNormalizeImg(pick?.url || '');
                }
                break;
              }
              fib = fib.return;
            }
          }
        } catch {}
      }

      if (!nextTitle || !nextArtist) {
        const textEls = Array.from(scope.querySelectorAll('[data-encore-id="text"]')).filter(
          (el) =>
            (!headBox || !headBox.contains(el)) &&
            !el.closest('button') &&
            !el.querySelector('[data-encore-id="text"]'),
        );
        const pts = [];
        for (let i = 0; i < textEls.length; i++) {
          const el = textEls[i];
          if (sEl && (el === sEl || sEl.contains(el))) continue;
          const t = npVisibleText(el);
          if (t && t !== nextHead && t !== nextOpenLabel && !pts.includes(t)) pts.push(t);
        }
        if (!nextTitle) {
          const cand = pts.find((t) => t !== nextArtist) || pts[0];
          if (cand) nextTitle = cand;
        }
        if (!nextArtist) {
          const rest = pts.filter((t) => t !== nextTitle);
          if (rest[0]) nextArtist = rest[0];
        }
      }

      if (!nextTitle || !nextArtist) {
        const leafPts = [];
        const walkNext = (node) => {
          if (!node || node === headBox) return;
          if (node.nodeType === 1) {
            const tag = node.tagName.toUpperCase();
            if (tag === 'SVG' || tag === 'BUTTON' || tag === 'H2' || tag === 'H3' || node.hidden) return;
            if (node.children.length === 0) {
              const t = npVisibleText(node);
              if (t && t !== nextHead && t !== nextOpenLabel && !leafPts.includes(t)) leafPts.push(t);
              return;
            }
            for (let c = node.firstChild; c; c = c.nextSibling) {
              if (c.nodeType === 3) {
                const t = npCleanText(c.nodeValue);
                if (t && t !== nextHead && t !== nextOpenLabel && !leafPts.includes(t)) leafPts.push(t);
              } else {
                walkNext(c);
              }
            }
          }
        };
        walkNext(scope);
        if (!nextTitle) {
          const cand = leafPts.find((t) => t !== nextArtist) || leafPts[0];
          if (cand) nextTitle = cand;
        }
        if (!nextArtist && leafPts.length > 1) {
          const rest = leafPts.filter((t) => t !== nextTitle);
          if (rest.length) nextArtist = rest.join(', ');
        }
      }

      const playBtn = Array.from(scope.querySelectorAll('button')).find((b) => {
        if (b === nextOpenBtn || (headBox && headBox.contains(b))) return false;
        const lbl = b.getAttribute('aria-label') || '';
        const tid = b.getAttribute('data-testid') || '';
        return /přehrát|play/i.test(lbl) || /play/i.test(tid);
      });
      if (playBtn) {
        nextPlayTarget = playBtn;
        nextPlayIsDbl = false;
      } else if (row) {
        nextPlayTarget = row;
        nextPlayIsDbl = true;
      }
    }

    if (!nextTitle || (nextArtist && nextTitle === nextArtist)) {
      try {
        const st = state.playerApi?.getState?.();
        const nextItem = st?.nextItems?.[0] || null;
        if (nextItem?.name) {
          nextTitle = npCleanText(nextItem.name);
          if (!nextArtist && Array.isArray(nextItem.artists)) {
            nextArtist = nextItem.artists.map((a) => npCleanText(a?.name)).filter(Boolean).join(', ');
          }
          if (!nextImgUrl && Array.isArray(nextItem.images) && nextItem.images.length) {
            const pick = nextItem.images.find((i) => i.width >= 120 && i.width <= 480) || nextItem.images[0];
            nextImgUrl = npNormalizeImg(pick?.url || '');
          }
        }
      } catch {}
    }

    npNativeRefs.nextOpenBtn = nextOpenBtn;
    npNativeRefs.nextPlayTarget = nextPlayTarget;
    npNativeRefs.nextPlayIsDbl = nextPlayIsDbl;
    const nextSig = nextTitle ? `${nextHead}|${nextOpenLabel}|${nextImgUrl}|${nextTitle}|${nextArtist}` : '';
    if (nextSig !== npSigs.next) {
      npSigs.next = nextSig;
      if (nextTitle) {
        npNextSec.hidden = false;
        npNextTitleHead.textContent = nextHead;
        if (nextOpenLabel) {
          npNextOpen.hidden = false;
          npNextOpen.textContent = nextOpenLabel;
        } else {
          npNextOpen.hidden = true;
        }
        npNextTrackTitle.textContent = nextTitle;
        npNextTrackArtist.textContent = nextArtist;
        if (nextImgUrl) {
          if (npNextImg.getAttribute('src') !== nextImgUrl) {
            npNextArt.classList.remove('is-wide');
            npNextImg.hidden = false;
            npNextImg.src = nextImgUrl;
          }
        } else {
          npNextArt.classList.remove('is-wide');
          npNextImg.hidden = true;
          npNextImg.removeAttribute('src');
        }
      } else {
        npNextSec.hidden = true;
      }
    }
  }

  function scheduleNativeSync(delay = 120) {
    if (!npHost || npOriginal || document.hidden) return;
    clearTimeout(npNativeTimer);
    npNativeTimer = window.setTimeout(() => {
      npNativeTimer = 0;
      syncNativeNpvSections();
    }, delay);
  }

  const npNativeObserver = new MutationObserver((mutations) => {
    if (!npHost || npOriginal || document.hidden) return;
    for (let i = 0; i < mutations.length; i++) {
      const t = mutations[i].target;
      const el = t && t.nodeType === 1 ? t : t?.parentElement;
      if (!el || el.closest('.tempo-now')) continue;
      if (el.closest('[data-testid="video-player-npv"],[data-testid="playback-progressbar"],[data-testid="playback-position"],[data-testid="playback-duration"]')) continue;
      scheduleNativeSync(120);
      return;
    }
  });

  const npObserver = new MutationObserver(scheduleNow);
  function scheduleNow() {
    if (!npHost || npOriginal || npFrame || document.hidden) return;
    npFrame = requestAnimationFrame(() => { npFrame = 0; updateNow(); });
  }
  function updateNow() {
    if (!npHost || npOriginal || !observedArtBar) return;
    const widget = observedArtBar.querySelector('[data-testid="now-playing-widget-v2"],[data-testid="now-playing-widget"]');
    npClose.hidden = !nativeClose();

    const titleEl = widget?.querySelector(
      '[data-testid="context-item-link"], [data-testid="context-item-info-title"], [data-testid="context-item-info-first-row"] a, [data-testid="context-item-info-first-row"] span',
    );
    const titleLink = titleEl?.tagName === 'A' ? titleEl : titleEl?.querySelector('a[href]') || null;
    let playerTrackName = '';
    try {
      playerTrackName = npCleanText(state.playerApi?.getState?.()?.item?.name);
    } catch {}
    const nativeNpvTitleEl =
      !titleEl && getNativeNpvRoot()
        ? Array.from(getNativeNpvRoot().querySelectorAll('a[href*="/track/"], a[href*="/album/"]')).find(
            (a) => !a.closest('section') && !a.closest('[data-testid="carousel-scroller"]'),
          ) || null
        : null;
    const title =
      npVisibleText(titleEl) ||
      playerTrackName ||
      npVisibleText(nativeNpvTitleEl) ||
      'Spotify';
    if (npTitle.textContent !== title) {
      if (npTitle.textContent) {
        if (npScroll) npScroll.scrollTop = 0;
        stopNowCanvas(true);
        stopNowLyricsTimer();
      }
      npTitle.textContent = title;
    }
    const resolvedTitleLink = titleLink || nativeNpvTitleEl;
    if (resolvedTitleLink) {
      npNativeRefs.titleTarget = resolvedTitleLink;
      npTitle.classList.add('is-link');
    } else if (!npNativeRefs.titleTarget?.isConnected) {
      npTitle.classList.remove('is-link');
    }

    const subtitleWrap = widget?.querySelector('[data-testid="now-playing-widget-v2-byline"],[data-testid="context-item-info-subtitles"]');
    const artistLinks = subtitleWrap ? Array.from(subtitleWrap.querySelectorAll('a[href]')) : [];
    const artistPlain = npCleanText(subtitleWrap?.textContent);
    const artistSig = artistLinks.length
      ? artistLinks.map((a) => npCleanText(a.textContent) + '|' + (a.getAttribute('href') || '')).join(',')
      : artistPlain;
    if (artistSig !== npSigs.artists) {
      npSigs.artists = artistSig;
      const frag = document.createDocumentFragment();
      if (artistLinks.length) {
        artistLinks.forEach((a, idx) => {
          if (idx > 0) frag.appendChild(document.createTextNode(', '));
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'tn-artist-link';
          btn.textContent = npCleanText(a.textContent);
          btn.onclick = () => { if (a.isConnected) a.click(); };
          frag.appendChild(btn);
        });
      } else if (artistPlain) {
        const sp = document.createElement('span');
        sp.textContent = artistPlain;
        frag.appendChild(sp);
      }
      npArtists.replaceChildren(frag);
    }

    // High-res artwork (prefer 640px+ from PlayerAPI, fallback to widget img)
    const img = widget?.querySelector('img');
    let src = npExtractImgUrl(img);
    try {
      const images = state.playerApi?.getState?.()?.item?.images;
      if (Array.isArray(images) && images.length) {
        const sorted = images
          .map((i) => ({ url: normalizeSpotifyImageUrl(i.url), w: Number(i.width) || 0 }))
          .filter((i) => i.url)
          .sort((a, b) => b.w - a.w);
        const hi = sorted.find((i) => i.w >= 480 && i.w <= 1200) || sorted[0];
        if (hi?.url) src = hi.url;
      }
    } catch {}
    if (!src) {
      const nativeCover = getNativeNpvRoot()?.querySelector('[data-testid="cover-art-image"], [data-testid="npv-visual-slot"] img');
      src = npExtractImgUrl(nativeCover);
    }
    applyNowArtwork(src);
    const nativeRootNow = getNativeNpvRoot();
    const videoActiveNow = syncNowVideoPlayer(nativeRootNow);
    if (!videoActiveNow) {
      const nativeVidNow =
        nativeRootNow?.querySelector('[data-canvas-surface] video') ||
        nativeRootNow?.querySelector('video:not([data-testid="video-player-npv"] video):not([data-testid="ads-video-player-npv"] video):not(.VideoPlayer__container video)');
      if (nativeVidNow && attachLiveNativeCanvasVideo(nativeVidNow)) {
        // Live mirror attached
      } else if (!npMirrorMode) {
        const earlyCanvas = resolveNativeCanvas(nativeRootNow);
        if (earlyCanvas.url) applyNowCanvas(earlyCanvas.url, earlyCanvas.type);
        else if (npCurrentCanvasUrl) syncNowCanvasPlayback();
      }
    }

    // Add / Liked (+) button sync
    const addBtn =
      observedArtBar.querySelector('[data-testid="add-button"]') ||
      getNativeNpvRoot()?.querySelector('[data-testid="add-button"]');
    if (addBtn) {
      const saved = addBtn.getAttribute('aria-checked') === 'true';
      const label = addBtn.getAttribute('aria-label') || (saved ? t('npSavedLiked') : t('npSaveLiked'));
      const likeSig = `${saved ? 1 : 0}|${label}`;
      npLikeBtn.hidden = false;
      npLikeBtn.disabled = Boolean(addBtn.disabled || addBtn.getAttribute('aria-disabled') === 'true');
      if (likeSig !== npSigs.like) {
        npSigs.like = likeSig;
        npLikeBtn.classList.toggle('is-saved', saved);
        npLikeBtn.setAttribute('aria-pressed', saved ? 'true' : 'false');
        npLikeBtn.setAttribute('aria-label', label);
        npLikeBtn.title = label;
        npLikeBtn.innerHTML = saved ? NP_SVG_SAVED : NP_SVG_ADD;
      }
    } else {
      npLikeBtn.hidden = true;
      npSigs.like = '';
    }

    npPillsRow.hidden = npModePill.hidden;
  }

  function unmountNow() {
    releaseNowVideoPlayer(true);
    stopNowCanvas(true);
    resetNowLyricsState();
    clearTimeout(npModeSwitchingTimer); npModeSwitchingTimer = 0;
    npObserver.disconnect();
    npNativeObserver.disconnect();
    cancelAnimationFrame(npFrame); npFrame = 0;
    clearTimeout(npNativeTimer); npNativeTimer = 0;
    clearTimeout(npFadeTimer); npFadeTimer = 0;
    npSigs = { artists: '', like: '', mode: '', lyrics: '', videos: '', about: '', credits: '', merch: '', next: '' };
    npHost?.removeAttribute('data-tempo-now');
    npCard.remove(); npBack.remove();
    npHost = null; npOriginal = false;
  }
  function bindNativeNpvObserver() {
    npNativeObserver.disconnect();
    if (!npHost || npOriginal) return;
    const root = getNativeNpvRoot();
    if (root) {
      try {
        npNativeObserver.observe(root, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: ['src', 'srcset', 'style', 'aria-pressed', 'aria-checked'],
        });
      } catch {}
    }
    syncNativeNpvSections();
    scheduleNativeSync(240);
  }
  function mountNow(panel) {
    if (npHost !== panel) { unmountNow(); npHost = panel; }
    const mode = npOriginal ? 'spotify' : 'tempo';
    const node = npOriginal ? npBack : npCard;
    if (panel.dataset.tempoNow !== mode) panel.dataset.tempoNow = mode;
    if (node.parentElement !== panel) panel.append(node);
    if (!npOriginal) {
      scheduleNow();
      bindNativeNpvObserver();
    }
  }
  npBack.onclick = () => {
    if (!npHost) return;
    npOriginal = false;
    npBack.remove();
    mountNow(npHost);
    bindNowBar(observedArtBar);
    npCard.querySelector('button')?.focus();
  };
  function bindNowBar(bar) {
    npObserver.disconnect();
    if (!bar || npOriginal || !npHost) return;
    const widget = bar.querySelector('[data-testid="now-playing-widget-v2"],[data-testid="now-playing-widget"]');
    if (widget) npObserver.observe(widget, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['src', 'srcset', 'aria-checked', 'aria-label'] });
    const add = bar.querySelector('[data-testid="add-button"]');
    if (add) npObserver.observe(add, { attributes: true, attributeFilter: ['aria-checked', 'aria-label', 'disabled', 'aria-disabled'] });
    const play = bar.querySelector('[data-testid="control-button-playpause"]');
    if (play) npObserver.observe(play, { attributes: true, attributeFilter: ['aria-label'] });
    scheduleNow();
  }

  // Keep the transport in a separate compositor layer only while Now Playing is open.
  let transportBar = null;
  function setTransportPanel(bar, open) {
    if (transportBar && transportBar !== bar) transportBar.removeAttribute('data-tempo-live-panel');
    transportBar = bar;
    if (bar && bar.hasAttribute('data-tempo-live-panel') !== open)
      bar.toggleAttribute('data-tempo-live-panel', open);
  }
  // Avoid mounting Spotify's floating tooltip portal for every icon crossed.
  // Keep keyboard focus, clicks, slider and menu events with Spotify.
  let helpTimer, helpNode, helpOwner;
  function clearTransportHelp() {
    clearTimeout(helpTimer);
    helpNode?.remove();
    helpNode = helpOwner = null;
  }
  function transportHover(event) {
    const target = event.target;
    if (event.type !== 'mouseenter' && helpOwner && (!helpOwner.isConnected || !helpOwner.contains(target))) clearTransportHelp();
    if (!prefs.animEnabled || !(target instanceof Element)) return;
    const button = target.closest('button');
    if (!button || button.disabled || !button.getAttribute('aria-label') ||
        !button.closest('[data-testid="now-playing-bar"]') ||
        !(button.matches('[data-testid^="control-button-"],[data-testid="volume-bar-toggle-mute-button"],[data-testid="lyrics-button"],[data-testid*="connect"]') ||
          button.closest('[data-testid="player-controls"]'))) return;
    event.stopPropagation();
    if (button === helpOwner) return;
    clearTransportHelp();
    helpOwner = button;
    button.addEventListener('mouseleave', () => {
      if (helpOwner === button) clearTransportHelp();
    }, {once:true});
    helpTimer = setTimeout(() => {
      if (!button.isConnected || !button.matches(':hover') || button !== helpOwner || !prefs.animEnabled) return;
      const r = button.getBoundingClientRect();
      helpNode = document.createElement('span');
      helpNode.setAttribute('aria-hidden','true');
      helpNode.textContent = button.getAttribute('aria-label');
      helpNode.style.cssText = 'position:fixed;pointer-events:none;z-index:10000001;transform:translateX(-50%);background:#292b30;color:white;padding:6px 10px;border-radius:7px;font:500 12px Segoe UI;max-width:210px;text-align:center';
      helpNode.style.left = Math.max(115,Math.min(innerWidth-115,r.left+r.width/2))+'px';
      helpNode.style.bottom = (innerHeight-r.top+9)+'px';
      document.body.appendChild(helpNode);
    },350);
  }
  window.addEventListener('pointerover',transportHover,true);
  window.addEventListener('mouseover',transportHover,true);
  window.addEventListener('pointerout',event=>{
    if (helpOwner && helpOwner.contains(event.target) && !helpOwner.contains(event.relatedTarget)) clearTransportHelp();
  },true);
  document.addEventListener('mouseenter',transportHover,true);
  document.addEventListener('pointerdown',clearTransportHelp,true);
  window.addEventListener('blur',clearTransportHelp);

  function ensureQueueAmbientMounted() {
    const panel = document.getElementById('Desktop_PanelContainer_Id');
    const isQueuePanel = Boolean(panel && panel.querySelector('#queue-tab'));
    const isNpvPanel = !!(panel && !isQueuePanel && panel.querySelector(npSelectors));
    setTransportPanel(observedArtBar,isNpvPanel);
    if(isNpvPanel){
      if(queueAmbientWrap.isConnected)queueAmbientWrap.remove();
      if(lastPanelKind!=='npv' || npHost!==panel){
        clearTimeout(panelEnterTimer);
        delete panel.dataset.tempoPanelEnter;
        panel.dataset.tempoPanel='npv';
        lastPanelKind='npv';
      }
      mountNow(panel);
      bindNowBar(observedArtBar);
      return;
    }
    if(npHost)unmountNow();
    if(!isQueuePanel){
      lastPanelKind='';
      clearTimeout(panelEnterTimer);
      if(panel){delete panel.dataset.tempoPanel;delete panel.dataset.tempoPanelEnter}
      if(queueAmbientWrap.isConnected)queueAmbientWrap.remove();
      return;
    }
    const panelKind='queue';
    const panelChanged = lastPanelKind !== panelKind;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const shouldAnimatePanel =
      panelChanged &&
      prefs.animEnabled &&
      !REDUCED_MOTION.matches &&
      (lastPanelKind !== '' || now - scriptBootAt > 900);
    lastPanelKind = panelKind;

    if (panel.dataset.tempoPanel !== panelKind) {
      panel.dataset.tempoPanel = panelKind;
    }

    if (shouldAnimatePanel) {
      panelEnterPhase = panelEnterPhase === 'a' ? 'b' : 'a';
      const phase = panelEnterPhase;
      panel.dataset.tempoPanelEnter = phase;
      window.clearTimeout(panelEnterTimer);
      panelEnterTimer = window.setTimeout(() => {
        panelEnterTimer = 0;
        if (panel.dataset.tempoPanelEnter === phase) {
          delete panel.dataset.tempoPanelEnter;
        }
      }, 180);
    }

    if (queueAmbientWrap.parentElement !== panel) {
      panel.prepend(queueAmbientWrap);
    }
    tagPanelSubtree(panel, panelKind);

    const activeQueueLayer =
      ambientState.activeLayerIndex === 0 ? queueAmbientLayerA : queueAmbientLayerB;
    if (!activeQueueLayer.style.backgroundImage) {
      activeQueueLayer.style.backgroundImage = buildQueueAmbientGradient(
        ambientState.currentPalette || DEFAULT_NEUTRAL_PALETTE,
      );
    }
  }

  let observedLibraryRoot = null;
  let libraryTagFrame = 0;
  function tagLibrarySubtree(root) {
    const lib =
      (root && root.classList && root.classList.contains('YourLibraryX')
        ? root
        : root && root.querySelector('.YourLibraryX')) ||
      document.querySelector('#Desktop_LeftSidebar_Id .YourLibraryX');
    if (!lib) return;

    const hdrBtns = lib.querySelectorAll('header button:not([data-encore-id])');
    for (let i = 0; i < hdrBtns.length; i++) {
      const b = hdrBtns[i];
      if (b.dataset.tempoLibCreate !== 'true' && hasDirectChildTags(b, 'svg', 'span')) {
        b.dataset.tempoLibCreate = 'true';
      }
    }

    const rows = lib.querySelectorAll('[data-encore-id="listRow"]');
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const hasCurrent = Boolean(row.querySelector('[aria-current="page"]'));
      if (hasCurrent) {
        if (row.dataset.tempoLibActive !== 'true') row.dataset.tempoLibActive = 'true';
      } else if (row.dataset.tempoLibActive) {
        delete row.dataset.tempoLibActive;
      }

      const entityImg = row.querySelector('img[data-testid="entity-image"]');
      if (entityImg) {
        if (row.dataset.tempoLibNoimg) delete row.dataset.tempoLibNoimg;
        const isArtist = Boolean(row.querySelector('[id*="spotify:artist:"]'));
        const imgParent = entityImg.parentElement;
        if (imgParent && imgParent.tagName === 'DIV') {
          if (!isArtist) {
            if (imgParent.dataset.tempoLibArtwrap !== 'true') {
              imgParent.dataset.tempoLibArtwrap = 'true';
            }
          } else if (imgParent.dataset.tempoLibArtwrap) {
            delete imgParent.dataset.tempoLibArtwrap;
          }
        }
      } else if (!row.querySelector('img')) {
        if (row.dataset.tempoLibNoimg !== 'true') row.dataset.tempoLibNoimg = 'true';
      } else if (row.dataset.tempoLibNoimg) {
        delete row.dataset.tempoLibNoimg;
      }
    }
  }

  const libraryTagObserver = new MutationObserver(() => {
    if (libraryTagFrame || document.hidden) return;
    libraryTagFrame = requestAnimationFrame(() => {
      libraryTagFrame = 0;
      if (observedLibraryRoot && observedLibraryRoot.isConnected) {
        tagLibrarySubtree(observedLibraryRoot);
      }
    });
  });

  function ensureLibraryAmbientMounted() {
    const shell = document.querySelector('#Desktop_LeftSidebar_Id > nav > div');
    if (!shell) {
      if (libraryAmbientWrap.isConnected) libraryAmbientWrap.remove();
      if (observedLibraryRoot) {
        libraryTagObserver.disconnect();
        observedLibraryRoot = null;
      }
      return;
    }
    if (libraryAmbientWrap.parentElement !== shell) {
      shell.prepend(libraryAmbientWrap);
    }
    const lib = shell.querySelector('.YourLibraryX');
    if (lib) {
      if (observedLibraryRoot !== lib) {
        libraryTagObserver.disconnect();
        observedLibraryRoot = lib;
        try {
          libraryTagObserver.observe(lib, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['aria-current'],
          });
        } catch {}
      }
      tagLibrarySubtree(lib);
    }
    const activeLibLayer =
      ambientState.activeLayerIndex === 0 ? libraryAmbientLayerA : libraryAmbientLayerB;
    if (!activeLibLayer.style.backgroundImage) {
      activeLibLayer.style.backgroundImage = buildLibraryAmbientGradient(
        ambientState.currentPalette || DEFAULT_NEUTRAL_PALETTE,
      );
    }
  }

  function syncAmbientState(bar = document.querySelector('[data-testid="now-playing-bar"]')) {
    ambientWrap.hidden = !prefs.animEnabled;
    navAmbientWrap.hidden = !prefs.animEnabled;
    queueAmbientWrap.hidden = !prefs.animEnabled;
    libraryAmbientWrap.hidden = !prefs.animEnabled;
    if (prefs.animEnabled) {
      ensureNavAmbientMounted();
      ensureQueueAmbientMounted();
      ensureLibraryAmbientMounted();
      ensureAmbientMounted(bar);
      setTransportPanel(bar,lastPanelKind === 'npv');
      if(npHost)bindNowBar(bar);
      if (bar) sampleSpotifyArtwork(bar, false);
    } else {
      clearTransportHelp();
      setTransportPanel(null,false);
      previousCover=null;
      unmountNow();
      lastPanelKind = '';
      window.clearTimeout(panelEnterTimer);
      panelEnterTimer = 0;
      const panel = document.querySelector('#Desktop_PanelContainer_Id');
      if (panel) {
        if (panel.dataset.tempoPanel) delete panel.dataset.tempoPanel;
        if (panel.dataset.tempoPanelEnter) delete panel.dataset.tempoPanelEnter;
      }
    }
  }

  /* =========================================================================
     Native Spotify Quality Enum & Metadata (matches Spotify Desktop SettingsAPI)
     streamingQuality (0..6):
       0 = AUTOMATIC, 1 = LOW (~24k), 2 = MEDIUM (~96k),
       3 = HIGH (~160k), 4 = VERY_HIGH (~320k), 5 = LOSSLESS, 6 = PETREL
     maxSupportedQuality:
       0 = STANDARD (up to 160k), 1 = VERY_HIGH (up to 320k), 2 = LOSSLESS
     ========================================================================= */
  const QUALITY_OPTIONS = [
    {
      value: 0,
      id: 'auto',
      label: 'Automaticky',
      desc: 'Výchozí · přizpůsobí se rychlosti připojení',
      shortBadge: 'AUTO',
      shortRate: '',
      badgeText: 'Auto',
      minMsq: 0,
      visualTier: 'normal',
    },
    {
      value: 5,
      id: 'lossless',
      label: 'Lossless',
      desc: 'Bezztrátový FLAC · až 24-bit / 44,1 kHz',
      shortBadge: 'FLAC',
      shortRate: '',
      badgeText: 'FLAC',
      minMsq: 2,
      visualTier: 'lossless',
    },
    {
      value: 4,
      id: 'very_high',
      label: 'Velmi vysoká',
      desc: 'Nejvyšší komprimovaná kvalita · ~320 kbps Ogg',
      shortBadge: 'HD',
      shortRate: '320k',
      badgeText: '320k Ogg',
      minMsq: 1,
      visualTier: 'high',
    },
    {
      value: 3,
      id: 'high',
      label: 'Vysoká',
      desc: 'Kvalitní poslech · ~160 kbps Ogg',
      shortBadge: 'HQ',
      shortRate: '160k',
      badgeText: '160k Ogg',
      minMsq: 0,
      visualTier: 'high',
    },
    {
      value: 2,
      id: 'medium',
      label: 'Normální',
      desc: 'Vyvážená kvalita · ~96 kbps Ogg',
      shortBadge: 'SD',
      shortRate: '96k',
      badgeText: '96k Ogg',
      minMsq: 0,
      visualTier: 'normal',
    },
    {
      value: 1,
      id: 'low',
      label: 'Nízká',
      desc: 'Úspora dat · ~24 kbps',
      shortBadge: 'LQ',
      shortRate: '24k',
      badgeText: '24k',
      minMsq: 0,
      visualTier: 'low',
    },
  ];

  const QUALITY_BY_VALUE = new Map(QUALITY_OPTIONS.map((q) => [q.value, q]));

  function mapPlaybackBitrateLevel(raw) {
    if (raw === null || raw === undefined) return null;
    if (typeof raw === 'string') {
      const s = raw.toLowerCase();
      if (s.includes('lossless') || s.includes('petrel') || s.includes('flac')) {
        return { label: 'Lossless (FLAC)', shortBadge: 'FLAC', shortRate: '', visualTier: 'lossless' };
      }
      if (s.includes('very_high') || s.includes('veryhigh') || s.includes('320')) {
        return { label: `${t('qVeryHighLabel')} (~320 kbps)`, shortBadge: 'HD', shortRate: '320k', visualTier: 'high' };
      }
      if (s.includes('high') || s.includes('160')) {
        return { label: `${t('qHighLabel')} (~160 kbps)`, shortBadge: 'HQ', shortRate: '160k', visualTier: 'high' };
      }
      if (s.includes('normal') || s.includes('medium') || s.includes('96')) {
        return { label: `${t('qMediumLabel')} (~96 kbps)`, shortBadge: 'SD', shortRate: '96k', visualTier: 'normal' };
      }
      if (s.includes('low') || s.includes('24')) {
        return { label: `${t('qLowLabel')} (~24 kbps)`, shortBadge: 'LQ', shortRate: '24k', visualTier: 'low' };
      }
      return null;
    }
    if (typeof raw === 'number') {
      if (raw >= 5) return { label: 'Lossless (FLAC)', shortBadge: 'FLAC', shortRate: '', visualTier: 'lossless' };
      if (raw === 4) return { label: `${t('qVeryHighLabel')} (~320 kbps)`, shortBadge: 'HD', shortRate: '320k', visualTier: 'high' };
      if (raw === 3) return { label: `${t('qHighLabel')} (~160 kbps)`, shortBadge: 'HQ', shortRate: '160k', visualTier: 'high' };
      if (raw === 2) return { label: `${t('qMediumLabel')} (~96 kbps)`, shortBadge: 'SD', shortRate: '96k', visualTier: 'normal' };
      if (raw === 1) return { label: `${t('qLowLabel')} (~24 kbps)`, shortBadge: 'LQ', shortRate: '24k', visualTier: 'low' };
    }
    return null;
  }
  function getQualityOptLabel(opt) {
    if (!opt) return '';
    if (opt.value === 0) return t('qAutoLabel');
    if (opt.value === 5) return 'Lossless';
    if (opt.value === 4) return t('qVeryHighLabel');
    if (opt.value === 3) return t('qHighLabel');
    if (opt.value === 2) return t('qMediumLabel');
    if (opt.value === 1) return t('qLowLabel');
    return opt.label;
  }
  function getQualityOptDesc(opt) {
    if (!opt) return '';
    if (opt.value === 0) return t('qAutoDesc');
    if (opt.value === 5) return t('qLosslessDesc');
    if (opt.value === 4) return t('qVeryHighDesc');
    if (opt.value === 3) return t('qHighDesc');
    if (opt.value === 2) return t('qMediumDesc');
    if (opt.value === 1) return t('qLowDesc');
    return opt.desc;
  }

  /* =========================================================================
     Runtime API Discovery via React Fiber Context (zero hardcoded module IDs)
     ========================================================================= */
  const state = {
    qualityApi: null,
    playerApi: null,
    playbackApi: null,
    nativeApi: null,
    historyApi: null,
    productStateApi: null,
    esperantoTransport: null,
    adManagers: null,
    adsCoreConnector: null,
    homeAds: null,
    reduxStore: null,
    refreshFromApi: null,
    streamingQuality: 0,
    maxSupportedQuality: 1,
    supportedFormatValues: new Set([0, 1, 2, 3, 4]),
    playbackQuality: null,
    isPlaying: false,
    apiReady: false,
    busy: false,
  };

  let qualityOpen = false;
  let syncFrame = 0;

  async function esperantoCallSingle(service, method, payload) {
    const transport = state.esperantoTransport;
    if (!transport || typeof transport.callSingle !== 'function') return null;
    try {
      return await transport.callSingle({
        service,
        method,
        payload:
          payload instanceof Uint8Array
            ? payload
            : ArrayBuffer.isView(payload)
              ? new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength)
              : new Uint8Array(0),
      });
    } catch {
      return null;
    }
  }

  const PRODUCT_STATE_AD_OVERRIDES = {
    ads: '0',
    'ab-ad-player-targeting': '0',
    'ad-session-persistence': '0',
    'ad-formats-preroll-video': '0',
  };

  async function applyProductStateAdsOverride(enableBlock) {
    const api = state.productStateApi;
    const inner = api && api.productStateApi ? api.productStateApi : api;

    if (enableBlock) {
      if (inner && typeof inner.putOverridesValues === 'function') {
        try {
          await inner.putOverridesValues({ pairs: PRODUCT_STATE_AD_OVERRIDES });
          return true;
        } catch {}
      }
      const res = await esperantoCallSingle(
        'spotify.product_state.esperanto.proto.ProductState',
        'PutOverridesValues',
        pbEncodePutOverridesValues(PRODUCT_STATE_AD_OVERRIDES),
      );
      return res !== null;
    }

    const keys = Object.keys(PRODUCT_STATE_AD_OVERRIDES);
    if (inner && typeof inner.delOverridesValues === 'function') {
      try {
        await inner.delOverridesValues({ keys });
        return true;
      } catch {}
    }
    const res = await esperantoCallSingle(
      'spotify.product_state.esperanto.proto.ProductState',
      'DelOverridesValues',
      pbEncodeDelOverridesValues(keys),
    );
    return res !== null;
  }

  function resolveAdsCoreConnector() {
    if (state.adsCoreConnector) return state.adsCoreConnector;
    const mgrs = state.adManagers;
    if (!mgrs || typeof mgrs !== 'object') return null;
    const acc =
      mgrs.adsCoreConnector ||
      (mgrs.inStreamApi && mgrs.inStreamApi.adsCoreConnector) ||
      null;
    if (acc) state.adsCoreConnector = acc;
    return acc;
  }

  function applyReactAdManagers(enableBlock) {
    const mgrs = state.adManagers;
    if (mgrs && typeof mgrs === 'object') {
      if (enableBlock) {
        try {
          if (mgrs.adsCoreConnector && typeof mgrs.adsCoreConnector.hideHpto === 'function') {
            mgrs.adsCoreConnector.hideHpto();
          }
        } catch {}

        // Standard .disable() ad managers (audio, inStreamApi, billboard, sponsoredPlaylist, etc.)
        for (const key of ['audio', 'billboard', 'leaderboard', 'inStreamApi', 'sponsoredPlaylist', 'vto', 'hpto', 'embeddedAds']) {
          const m = mgrs[key];
          if (m && typeof m.disable === 'function') {
            try {
              if (typeof m.enable === 'function' && !m.__tempoOrigEnable) {
                const origEn = m.enable.bind(m);
                m.__tempoOrigEnable = origEn;
                m.enable = function tempoBlockedEnable() {
                  if (prefs.adBlockEnabled) return;
                  return origEn.apply(this, arguments);
                };
              }
              m.disable();
              adBlockRuntime.disabledManagers.add(key);
            } catch {}
          }
        }

        // Spotify 1.3.x specialized ad manager shapes
        if (mgrs.leaderboard) {
          try {
            if (typeof mgrs.leaderboard.enableLeaderboard === 'function' && !mgrs.leaderboard.__tempoOrigEnableLb) {
              const origLb = mgrs.leaderboard.enableLeaderboard.bind(mgrs.leaderboard);
              mgrs.leaderboard.__tempoOrigEnableLb = origLb;
              mgrs.leaderboard.enableLeaderboard = function tempoBlockedEnableLb() {
                if (prefs.adBlockEnabled) return;
                return origLb.apply(this, arguments);
              };
            }
            if (typeof mgrs.leaderboard.disableLeaderboard === 'function') {
              mgrs.leaderboard.disableLeaderboard();
              adBlockRuntime.disabledManagers.add('leaderboard:fn');
            }
            if (typeof mgrs.leaderboard.clearCurrentAd === 'function') {
              mgrs.leaderboard.clearCurrentAd();
            }
            if (typeof mgrs.leaderboard.teardownCurrentAd === 'function') {
              mgrs.leaderboard.teardownCurrentAd();
            }
          } catch {}
        }
        if (mgrs.vto && mgrs.vto.manager && typeof mgrs.vto.manager.disable === 'function') {
          try {
            if (typeof mgrs.vto.manager.enable === 'function' && !mgrs.vto.manager.__tempoOrigEnable) {
              const origVto = mgrs.vto.manager.enable.bind(mgrs.vto.manager);
              mgrs.vto.manager.__tempoOrigEnable = origVto;
              mgrs.vto.manager.enable = function tempoBlockedVtoEnable() {
                if (prefs.adBlockEnabled) return;
                return origVto.apply(this, arguments);
              };
            }
            mgrs.vto.manager.disable();
            adBlockRuntime.disabledManagers.add('vto:manager');
          } catch {}
        }
        if (
          mgrs.embeddedAd &&
          mgrs.embeddedAd.embeddedAdManager &&
          typeof mgrs.embeddedAd.embeddedAdManager.disable === 'function'
        ) {
          try {
            const em = mgrs.embeddedAd.embeddedAdManager;
            if (typeof em.enable === 'function' && !em.__tempoOrigEnable) {
              const origEm = em.enable.bind(em);
              em.__tempoOrigEnable = origEm;
              em.enable = function tempoBlockedEmEnable() {
                if (prefs.adBlockEnabled) return;
                return origEm.apply(this, arguments);
              };
            }
            em.disable();
            adBlockRuntime.disabledManagers.add('embeddedAd:manager');
          } catch {}
        }
        if (mgrs.adStateReporter && typeof mgrs.adStateReporter.destroy === 'function') {
          try {
            mgrs.adStateReporter.destroy();
          } catch {}
        }
        if (mgrs.home && typeof mgrs.home.fetchHomeAd === 'function' && !mgrs.home.__tempoOrigFetchHomeAd) {
          try {
            const orig = mgrs.home.fetchHomeAd.bind(mgrs.home);
            mgrs.home.__tempoOrigFetchHomeAd = orig;
            mgrs.home.fetchHomeAd = function tempoBlockedFetchHomeAd() {
              if (prefs.adBlockEnabled) return Promise.resolve(null);
              return orig.apply(this, arguments);
            };
          } catch {}
        }
      } else {
        for (const key of Array.from(adBlockRuntime.disabledManagers)) {
          try {
            if (key === 'leaderboard:fn') {
              if (mgrs.leaderboard && typeof mgrs.leaderboard.enableLeaderboard === 'function') {
                mgrs.leaderboard.enableLeaderboard();
              }
            } else if (key === 'vto:manager') {
              if (mgrs.vto && mgrs.vto.manager && typeof mgrs.vto.manager.enable === 'function') {
                mgrs.vto.manager.enable();
              }
            } else if (key === 'embeddedAd:manager') {
              if (
                mgrs.embeddedAd &&
                mgrs.embeddedAd.embeddedAdManager &&
                typeof mgrs.embeddedAd.embeddedAdManager.enable === 'function'
              ) {
                mgrs.embeddedAd.embeddedAdManager.enable();
              }
            } else {
              const m = mgrs[key];
              if (m && typeof m.enable === 'function') m.enable();
            }
          } catch {}
          adBlockRuntime.disabledManagers.delete(key);
        }
      }
    }

    if (state.homeAds && typeof state.homeAds === 'object') {
      if (enableBlock) {
        try {
          if (typeof state.homeAds.dismiss === 'function') state.homeAds.dismiss();
          if (typeof state.homeAds.setHomeAd === 'function') state.homeAds.setHomeAd(null);
          if (
            typeof state.homeAds.fetchAndSetHomeAd === 'function' &&
            !state.homeAds.__tempoOrigFetchAndSet
          ) {
            const origFetchHome = state.homeAds.fetchAndSetHomeAd.bind(state.homeAds);
            state.homeAds.__tempoOrigFetchAndSet = origFetchHome;
            state.homeAds.fetchAndSetHomeAd = function tempoBlockedHomeAd() {
              if (prefs.adBlockEnabled) return Promise.resolve(null);
              return origFetchHome.apply(this, arguments);
            };
          }
        } catch {}
      }
    }

    if (state.reduxStore && typeof state.reduxStore.dispatch === 'function') {
      try {
        if (enableBlock) {
          state.reduxStore.dispatch({ type: 'root/setAdsDisabled' });
          state.reduxStore.dispatch({ type: 'root/setHptoHidden', payload: true });
        }
      } catch {}
    }
  }

  function wireProductStateReenforcer(psApi) {
    if (adBlockRuntime.productStateSubWired || !psApi) return;
    const inner = psApi.productStateApi || psApi;
    if (typeof inner.subValues !== 'function') return;
    adBlockRuntime.productStateSubWired = true;
    try {
      // Rate-limited direct ProductState re-apply ONLY (never recursively cancels syncAdBlockEngine!)
      inner.subValues({ keys: ['ab-ad-player-targeting', 'ads'] }, (val) => {
        if (!prefs.adBlockEnabled) return;
        const pairs = val && val.pairs && typeof val.pairs === 'object' ? val.pairs : val;
        if (!pairs || typeof pairs !== 'object') return;
        const needsReapply = pairs['ab-ad-player-targeting'] === '1';
        const now = Date.now();
        if (needsReapply && now - adBlockRuntime.lastPsRetryAt > 30000) {
          adBlockRuntime.lastPsRetryAt = now;
          window.clearTimeout(adBlockRuntime.reapplyTimer);
          adBlockRuntime.reapplyTimer = window.setTimeout(() => {
            if (prefs.adBlockEnabled) applyProductStateAdsOverride(true);
          }, 250);
        }
      });
    } catch {}
  }

  async function clearCoreAdSlots(slotIds) {
    const acc = resolveAdsCoreConnector();
    const hasEsperanto = Boolean(state.esperantoTransport);
    if (!acc && !hasEsperanto) return;

    const batchSize = 6;
    for (let i = 0; i < slotIds.length; i += batchSize) {
      const batch = slotIds.slice(i, i + batchSize);
      await Promise.all(
        batch.map(async (slotId) => {
          if (acc && typeof acc.clearSlot === 'function') {
            try {
              await acc.clearSlot(slotId, 'tempo_adblock');
            } catch {}
          } else if (hasEsperanto) {
            await esperantoCallSingle(
              'spotify.ads.esperanto.proto.Slots',
              'ClearAllAds',
              pbEncodeClearSlot(slotId),
            );
          }
          if (acc && typeof acc.clearAvailableAds === 'function') {
            try {
              await acc.clearAvailableAds(slotId, 'tempo_adblock');
            } catch {}
          } else if (hasEsperanto) {
            await esperantoCallSingle(
              'spotify.ads.esperanto.proto.Slots',
              'ClearAvailableAds',
              pbEncodeClearSlot(slotId),
            );
          }
        }),
      );
    }
  }

  function clearAdBlockWatchers() {
    for (let i = 0; i < adBlockRuntime.sweepTimers.length; i++) {
      window.clearTimeout(adBlockRuntime.sweepTimers[i]);
    }
    adBlockRuntime.sweepTimers = [];
    if (adBlockRuntime.maintenanceTimer) {
      window.clearInterval(adBlockRuntime.maintenanceTimer);
      adBlockRuntime.maintenanceTimer = 0;
    }
    if (adBlockRuntime.stateReapplyTimer) {
      window.clearTimeout(adBlockRuntime.stateReapplyTimer);
      adBlockRuntime.stateReapplyTimer = 0;
    }
    for (let i = 0; i < adBlockRuntime.slotSubscriptions.length; i++) {
      try {
        const sub = adBlockRuntime.slotSubscriptions[i];
        if (sub && typeof sub.cancel === 'function') sub.cancel();
      } catch {}
    }
    adBlockRuntime.slotSubscriptions = [];
    if (adBlockRuntime.stateSubscription) {
      try {
        if (typeof adBlockRuntime.stateSubscription.cancel === 'function') {
          adBlockRuntime.stateSubscription.cancel();
        }
      } catch {}
      adBlockRuntime.stateSubscription = null;
    }
    if (adBlockRuntime.inStreamSubscription) {
      try {
        if (typeof adBlockRuntime.inStreamSubscription.cancel === 'function') {
          adBlockRuntime.inStreamSubscription.cancel();
        }
      } catch {}
      adBlockRuntime.inStreamSubscription = null;
    }
  }

  async function applyCoreAdEngineState(disableAds) {
    const acc = resolveAdsCoreConnector();
    if (!acc || typeof acc.putState !== 'function') return false;
    try {
      await acc.putState('ad_enabled', disableAds ? 'false' : 'true');
      if (disableAds) {
        await acc.putState('ad_break_time', '0').catch(() => {});
        await acc.putState('triggered_ad_duration', '0').catch(() => {});
        await acc.putState('elapsed_stream_time', '0').catch(() => {});
      }
      return true;
    } catch {
      return false;
    }
  }

  function wireReactiveAdWatchers(slotList) {
    clearAdBlockWatchers();
    if (!prefs.adBlockEnabled) return;

    const acc = resolveAdsCoreConnector();
    if (acc) {
      // 1. Keep native C++ ad_enabled locked to 'false' if Spotify tries to re-enable it
      if (typeof acc.subscribeToState === 'function') {
        try {
          adBlockRuntime.stateSubscription = acc.subscribeToState((ev) => {
            if (!prefs.adBlockEnabled) return;
            const st = ev && ev.state ? ev.state : ev;
            const adEn = st && st.ad_enabled && st.ad_enabled.value;
            if (adEn === 'true') {
              window.clearTimeout(adBlockRuntime.stateReapplyTimer);
              adBlockRuntime.stateReapplyTimer = window.setTimeout(() => {
                if (prefs.adBlockEnabled) applyCoreAdEngineState(true);
              }, 150);
            }
          });
        } catch {}
      }

      // 2. Instantly wipe any ad that arrives in any watched slot before playback can touch it
      if (typeof acc.subscribeToSlot === 'function') {
        const watchSet = new Set(WATCHED_AD_SLOTS);
        for (let i = 0; i < slotList.length; i++) watchSet.add(slotList[i]);
        for (const slotId of watchSet) {
          try {
            const sub = acc.subscribeToSlot(slotId, (ev) => {
              if (!prefs.adBlockEnabled) return;
              const slotEv = ev && ev.adSlotEvent ? ev.adSlotEvent : ev;
              if (slotEv && (slotEv.ad || slotEv.eventType === 0 || slotEv.eventType === 'AVAILABLE')) {
                adBlockRuntime.clearedSlotAds++;
                clearCoreAdSlots([slotId]);
                scheduleAdBlockStatusSync();
              }
            });
            if (sub) adBlockRuntime.slotSubscriptions.push(sub);
          } catch {}
        }
      }

      // 3. Instant audio-ad guard reaction via in-stream ad stream
      if (typeof acc.subscribeToInStreamAds === 'function') {
        try {
          adBlockRuntime.inStreamSubscription = acc.subscribeToInStreamAds((ev) => {
            if (!prefs.adBlockEnabled || !prefs.audioAdGuardEnabled) return;
            const ad = ev && (ev.ad || ev.inStreamAd);
            if (ad && (ad.adId || ad.slot)) {
              triggerImmediateAudioAdSkip((ad.adId || 'instream'), [ad.slot || 'stream']);
            }
          });
        } catch {}
      }
    }

    // 4. Delayed startup sweeps catch startup prefetch ads & late React ad-manager mounts
    for (const delayMs of [1200, 3500, 7500]) {
      const tid = window.setTimeout(() => {
        if (!prefs.adBlockEnabled) return;
        applyReactAdManagers(true);
        applyCoreAdEngineState(true);
        clearCoreAdSlots(slotList);
      }, delayMs);
      adBlockRuntime.sweepTimers.push(tid);
    }

    // 5. Lightweight 60s maintenance heartbeat during active sessions (runs even when minimized)
    adBlockRuntime.maintenanceTimer = window.setInterval(() => {
      if (!prefs.adBlockEnabled) return;
      applyCoreAdEngineState(true);
      const activeAcc = resolveAdsCoreConnector();
      if (activeAcc && typeof activeAcc.getSlot === 'function') {
        Promise.resolve(activeAcc.getSlot('stream'))
          .then((res) => {
            const sl = res && res.adSlot ? res.adSlot : res;
            if (sl && (sl.hasAvailableAds || (Array.isArray(sl.availableAds) && sl.availableAds.length > 0))) {
              adBlockRuntime.clearedSlotAds += (sl.availableAds && sl.availableAds.length) || 1;
              clearCoreAdSlots(['stream', 'preroll', 'hpto', 'leaderboard']);
              scheduleAdBlockStatusSync();
            }
          })
          .catch(() => {});
      }
    }, 60000);
  }

  async function syncAdBlockEngine() {
    const gen = ++adBlockRuntime.applyGen;
    applyVisualPrefs();

    if (!prefs.adBlockEnabled) {
      clearAdBlockWatchers();
      restoreAudioAdGuard();
      applyReactAdManagers(false);
      await applyProductStateAdsOverride(false);
      if (gen !== adBlockRuntime.applyGen) return;
      adBlockRuntime.productStatePatched = false;

      await applyCoreAdEngineState(false);
      if (gen !== adBlockRuntime.applyGen) return;
      adBlockRuntime.adEngineDisabled = false;

      const allRestoreSlots = Array.from(
        new Set([...FALLBACK_AD_SLOTS, ...adBlockRuntime.originalSlotSettings.keys()]),
      );
      const acc = resolveAdsCoreConnector();
      if (acc && typeof acc.updateAdServerEndpoint === 'function') {
        try {
          await acc.updateAdServerEndpoint(allRestoreSlots, '');
        } catch {}
      } else if (state.esperantoTransport) {
        await esperantoCallSingle(
          'spotify.ads.esperanto.proto.Settings',
          'updateAdServerEndpoint',
          pbEncodeUpdateAdServerEndpoint(allRestoreSlots, ''),
        );
      }
      if (acc && typeof acc.updateAdStateEndpoint === 'function') {
        try {
          await acc.updateAdStateEndpoint('');
        } catch {}
      } else if (state.esperantoTransport) {
        await esperantoCallSingle(
          'spotify.ads.esperanto.proto.Settings',
          'updateAdStateEndpoint',
          pbEncodeUpdateAdStateEndpoint(''),
        );
      }
      adBlockRuntime.endpointsBlocked = false;

      if (state.esperantoTransport && adBlockRuntime.originalSlotSettings.size > 0) {
        for (const [slotId, orig] of adBlockRuntime.originalSlotSettings.entries()) {
          if (gen !== adBlockRuntime.applyGen) return;
          if (orig.enabled) {
            await esperantoCallSingle(
              'spotify.ads.esperanto.proto.Settings',
              'updateSlotEnabled',
              pbEncodeUpdateSlotEnabled(slotId, true),
            );
          }
          if (typeof orig.stream === 'number' && orig.stream > 0) {
            await esperantoCallSingle(
              'spotify.ads.esperanto.proto.Settings',
              'updateStreamTimeInterval',
              pbEncodeUpdateTimeInterval(slotId, Math.max(1, Math.round(orig.stream / 1000))),
            );
          }
          if (typeof orig.expiry === 'number' && orig.expiry > 0) {
            await esperantoCallSingle(
              'spotify.ads.esperanto.proto.Settings',
              'updateExpiryTimeInterval',
              pbEncodeUpdateTimeInterval(slotId, Math.max(1, Math.round(orig.expiry / 1000))),
            );
          }
          if (typeof orig.display === 'number' && orig.display > 0) {
            await esperantoCallSingle(
              'spotify.ads.esperanto.proto.Settings',
              'updateDisplayTimeInterval',
              pbEncodeUpdateTimeInterval(slotId, Math.max(1, Math.round(orig.display / 1000))),
            );
          }
        }
      }
      adBlockRuntime.disabledSlotIds.clear();
      scheduleAdBlockStatusSync();
      return;
    }

    silenceDomAdCards();
    applyReactAdManagers(true);

    // Run ProductState override concurrently so slow cold-boot ProductState RPCs
    // never delay local C++ Ads Core shutdown (putState, endpoints, intervals, clearSlot).
    applyProductStateAdsOverride(true)
      .then((psOk) => {
        if (gen !== adBlockRuntime.applyGen || !prefs.adBlockEnabled) return;
        if (psOk) {
          adBlockRuntime.productStatePatched = true;
          scheduleAdBlockStatusSync();
        }
      })
      .catch(() => {});

    const coreStateOk = await applyCoreAdEngineState(true);
    if (gen !== adBlockRuntime.applyGen) return;
    if (coreStateOk) adBlockRuntime.adEngineDisabled = true;

    const discoveredSlots = new Set();
    const streamIntervalSlots = new Set(['stream']);
    const displayIntervalSlots = new Set(['leaderboard']);

    if (state.esperantoTransport) {
      const settingsRes = await esperantoCallSingle(
        'spotify.ads.esperanto.proto.Settings',
        'getAllSlotSettings',
        new Uint8Array(0),
      );
      if (gen !== adBlockRuntime.applyGen) return;
      if (settingsRes) {
        const entries = pbDecodeGetSlotSettingsResponse(settingsRes);
        for (let i = 0; i < entries.length; i++) {
          const entry = entries[i];
          if (!adBlockRuntime.originalSlotSettings.has(entry.id)) {
            adBlockRuntime.originalSlotSettings.set(entry.id, {
              enabled: entry.enabled,
              display: entry.display,
              expiry: entry.expiry,
              stream: entry.stream,
            });
          }
          discoveredSlots.add(entry.id);
          if (typeof entry.stream === 'number' && entry.stream > 0) streamIntervalSlots.add(entry.id);
          if (typeof entry.display === 'number' && entry.display > 0) displayIntervalSlots.add(entry.id);
        }
      }

      const slotsRes = await esperantoCallSingle(
        'spotify.ads.esperanto.proto.Slots',
        'GetSlots',
        new Uint8Array(0),
      );
      if (gen !== adBlockRuntime.applyGen) return;
      if (slotsRes) {
        const activeSlots = pbDecodeGetSlotsResponse(slotsRes);
        for (let i = 0; i < activeSlots.length; i++) {
          discoveredSlots.add(activeSlots[i]);
        }
      }

      // Use real discovered slots when available (avoids stalling on nonexistent legacy IDs);
      // always include 'stream' & fallback list if Settings returned empty.
      const slotSet =
        discoveredSlots.size > 0
          ? new Set(['stream', ...discoveredSlots])
          : new Set(FALLBACK_AD_SLOTS);
      const allSlots = Array.from(slotSet);
      const acc = resolveAdsCoreConnector();

      // 1. Neutralize ad server & state endpoints so C++ core cannot fetch new ads
      let epBlocked = false;
      if (acc && typeof acc.updateAdServerEndpoint === 'function') {
        try {
          await acc.updateAdServerEndpoint(allSlots, BLOCKED_AD_ENDPOINT);
          epBlocked = true;
        } catch {}
      }
      if (!epBlocked) {
        const epRes = await esperantoCallSingle(
          'spotify.ads.esperanto.proto.Settings',
          'updateAdServerEndpoint',
          pbEncodeUpdateAdServerEndpoint(allSlots, BLOCKED_AD_ENDPOINT),
        );
        if (epRes !== null) epBlocked = true;
      }
      if (acc && typeof acc.updateAdStateEndpoint === 'function') {
        try {
          await acc.updateAdStateEndpoint(BLOCKED_AD_ENDPOINT);
        } catch {}
      } else {
        await esperantoCallSingle(
          'spotify.ads.esperanto.proto.Settings',
          'updateAdStateEndpoint',
          pbEncodeUpdateAdStateEndpoint(BLOCKED_AD_ENDPOINT),
        );
      }
      if (gen !== adBlockRuntime.applyGen) return;
      adBlockRuntime.endpointsBlocked = epBlocked;

      // 2. Push stream ad-break interval to 1000 days, zero expiry/display intervals, and disable slots
      const batchSize = 6;
      for (let i = 0; i < allSlots.length; i += batchSize) {
        if (gen !== adBlockRuntime.applyGen) return;
        const batch = allSlots.slice(i, i + batchSize);
        await Promise.all(
          batch.map(async (slotId) => {
            const upd = await esperantoCallSingle(
              'spotify.ads.esperanto.proto.Settings',
              'updateSlotEnabled',
              pbEncodeUpdateSlotEnabled(slotId, false),
            );
            if (upd !== null) {
              adBlockRuntime.disabledSlotIds.add(slotId);
            }
            if (streamIntervalSlots.has(slotId)) {
              await esperantoCallSingle(
                'spotify.ads.esperanto.proto.Settings',
                'updateStreamTimeInterval',
                pbEncodeUpdateTimeInterval(slotId, BLOCKED_STREAM_INTERVAL_SEC),
              );
            }
            await esperantoCallSingle(
              'spotify.ads.esperanto.proto.Settings',
              'updateExpiryTimeInterval',
              pbEncodeUpdateTimeInterval(slotId, 0),
            );
            if (displayIntervalSlots.has(slotId)) {
              await esperantoCallSingle(
                'spotify.ads.esperanto.proto.Settings',
                'updateDisplayTimeInterval',
                pbEncodeUpdateTimeInterval(slotId, 0),
              );
            }
          }),
        );
      }
      if (gen !== adBlockRuntime.applyGen) return;
      scheduleAdBlockStatusSync();

      // 3. Wipe every preloaded ad across all slots
      await clearCoreAdSlots(allSlots);
      if (gen !== adBlockRuntime.applyGen) return;

      // 4. Arm reactive slot/state/in-stream watchers & startup follow-up sweeps
      wireReactiveAdWatchers(allSlots);
    }

    if (gen === adBlockRuntime.applyGen) {
      updateAdBlockDialogStatus();
    }
  }

  function isAdPlayerState(st) {
    if (!st || typeof st !== 'object' || !st.item) return false;
    const item = st.item;
    if (item.type === 'ad') return true;
    const uri = typeof item.uri === 'string' ? item.uri : '';
    if (uri.startsWith('spotify:ad:')) return true;
    if (item.provider === 'ad' || item.provider === 'ads') return true;
    const meta = item.metadata;
    if (meta && (meta.is_advertisement === 'true' || meta.is_advertisement === true)) {
      return true;
    }
    return false;
  }

  function readNativeMuted() {
    try {
      const pb = state.playbackApi;
      if (pb && typeof pb.getMuteHelper === 'function') {
        const mh = pb.getMuteHelper();
        if (mh && typeof mh.isMuted === 'function') return Boolean(mh.isMuted());
      }
      if (pb && typeof pb.getMuted === 'function') return Boolean(pb.getMuted());
      if (pb && typeof pb.isMuted === 'function') return Boolean(pb.isMuted());
    } catch {}
    const volBtn = document.querySelector('[data-testid="volume-bar-toggle-mute-button"]');
    if (volBtn) {
      const label = (volBtn.getAttribute('aria-label') || '').toLowerCase();
      if (label.includes('unmute') || label.includes('zrušit ztlumení') || label.includes('zapnout zvuk')) {
        return true;
      }
    }
    return false;
  }

  function setNativeMuted(muted) {
    const pb = state.playbackApi;
    if (pb) {
      try {
        if (typeof pb.getMuteHelper === 'function') {
          const mh = pb.getMuteHelper();
          if (mh) {
            if (typeof mh.setMuted === 'function') {
              Promise.resolve(mh.setMuted(Boolean(muted))).catch(() => {});
              return true;
            }
            if (muted && typeof mh.mute === 'function') {
              Promise.resolve(mh.mute()).catch(() => {});
              return true;
            }
            if (!muted && typeof mh.unmute === 'function') {
              Promise.resolve(mh.unmute()).catch(() => {});
              return true;
            }
          }
        }
        if (typeof pb.setMuted === 'function') {
          pb.setMuted(Boolean(muted));
          return true;
        }
        if (muted && typeof pb.mute === 'function') {
          pb.mute();
          return true;
        }
        if (!muted && typeof pb.unmute === 'function') {
          pb.unmute();
          return true;
        }
        if (typeof pb.setVolume === 'function') {
          if (muted) {
            if (adAudioGuard.prevVolume < 0 && typeof pb.getVolume === 'function') {
              const curV = pb.getVolume();
              if (typeof curV === 'number' && Number.isFinite(curV)) adAudioGuard.prevVolume = curV;
            }
            Promise.resolve(pb.setVolume(0)).catch(() => {});
            return true;
          }
          if (adAudioGuard.prevVolume >= 0) {
            const restoreV = adAudioGuard.prevVolume;
            adAudioGuard.prevVolume = -1;
            Promise.resolve(pb.setVolume(restoreV)).catch(() => {});
            return true;
          }
        }
      } catch {}
    }
    const pApi = state.playerApi;
    if (pApi) {
      try {
        if (typeof pApi.setMuted === 'function') {
          pApi.setMuted(Boolean(muted));
          return true;
        }
      } catch {}
    }
    return false;
  }

  function restoreAudioAdGuard() {
    if (adAudioGuard.verifyUnmuteTimer) {
      window.clearTimeout(adAudioGuard.verifyUnmuteTimer);
      adAudioGuard.verifyUnmuteTimer = 0;
    }
    if (!adAudioGuard.mutedByGuard) return;
    adAudioGuard.mutedByGuard = false;
    setNativeMuted(adAudioGuard.prevMuted);
  }

  function triggerImmediateAudioAdSkip(adId, slotsToClear) {
    if (adId !== adAudioGuard.lastAdId) {
      adAudioGuard.lastAdId = adId;
      adAudioGuard.skipAttemptsForAd = 0;
      adBlockRuntime.handledAudioAds++;
      scheduleAdBlockStatusSync();
    }

    if (!adAudioGuard.mutedByGuard) {
      adAudioGuard.prevMuted = readNativeMuted();
      adAudioGuard.mutedByGuard = true;
    }
    setNativeMuted(true);

    clearCoreAdSlots(slotsToClear || ['stream', 'preroll']);

    // Safety check: if trigger fired from an in-stream ad event without actually entering an ad state,
    // never leave playback muted.
    window.clearTimeout(adAudioGuard.verifyUnmuteTimer);
    adAudioGuard.verifyUnmuteTimer = window.setTimeout(() => {
      if (!adAudioGuard.mutedByGuard) return;
      try {
        const st =
          state.playerApi && typeof state.playerApi.getState === 'function'
            ? state.playerApi.getState()
            : null;
        if (st && !isAdPlayerState(st)) {
          restoreAudioAdGuard();
        }
      } catch {}
    }, 1500);

    const now = Date.now();
    if (adAudioGuard.skipAttemptsForAd < 3 && now - adAudioGuard.lastSkipAt >= 900) {
      adAudioGuard.lastSkipAt = now;
      adAudioGuard.skipAttemptsForAd++;
      // 1. Native C++ Ads Core skipNext (bypasses skippable: false on free-tier ads!)
      const acc = resolveAdsCoreConnector();
      if (acc && typeof acc.skipToNext === 'function') {
        try {
          Promise.resolve(acc.skipToNext()).catch(() => {});
        } catch {}
      }
      if (
        state.adManagers &&
        state.adManagers.inStreamApi &&
        typeof state.adManagers.inStreamApi.skipToNext === 'function'
      ) {
        try {
          Promise.resolve(state.adManagers.inStreamApi.skipToNext()).catch(() => {});
        } catch {}
      }
      // 2. Fallback PlayerAPI skipToNext
      if (state.playerApi && typeof state.playerApi.skipToNext === 'function') {
        try {
          Promise.resolve(state.playerApi.skipToNext()).catch(() => {});
        } catch {}
      }
    }
  }

  function handlePlayerAdState(st) {
    const isAd = isAdPlayerState(st);
    if (!isAd || !prefs.adBlockEnabled || !prefs.audioAdGuardEnabled) {
      if (!isAd) {
        adAudioGuard.lastAdId = '';
        adAudioGuard.skipAttemptsForAd = 0;
      }
      restoreAudioAdGuard();
      return;
    }

    const adId = (st.item && (st.item.uid || st.item.uri)) || 'ad';
    triggerImmediateAudioAdSkip(adId, ['stream', 'preroll']);
  }

  function discoverSpotifyApis(bar) {
    if (
      state.qualityApi &&
      state.playerApi &&
      state.playbackApi &&
      state.nativeApi &&
      state.historyApi &&
      state.productStateApi &&
      state.esperantoTransport &&
      state.adManagers
    ) {
      return true;
    }
    if (!bar) return false;
    const fiberKey = Object.keys(bar).find((k) => k.startsWith('__reactFiber$'));
    if (!fiberKey) return false;

    let cur = bar[fiberKey];
    let steps = 0;
    const seen = new Set();
    let foundQuality = state.qualityApi;
    let foundPlatform = null;
    let foundHistory = state.historyApi;
    let coreAdApisDiscovered = false;
    let psApiDiscovered = false;
    let reactAdUiDiscovered = false;

    while (cur && steps++ < 1200) {
      const val = cur.memoizedProps && cur.memoizedProps.value;
      if (val && typeof val === 'object' && !seen.has(val)) {
        seen.add(val);
        if (!foundQuality && val.quality && val.quality.streamingQuality) {
          foundQuality = val.quality;
        }
        if (!foundPlatform && typeof val.getRegistry === 'function') {
          foundPlatform = val;
        }
        if (
          !foundHistory &&
          val.history &&
          typeof val.history.listen === 'function' &&
          val.history.location
        ) {
          foundHistory = val.history;
        }
        if (!state.homeAds && val.homeAds && typeof val.homeAds === 'object') {
          state.homeAds = val.homeAds;
          reactAdUiDiscovered = true;
        }
        if (
          !state.adManagers &&
          (val.adsAPI || val.leaderboard || val.inStreamApi || val.adsCoreConnector || val.embeddedAds)
        ) {
          state.adManagers = val.adsAPI || val;
          resolveAdsCoreConnector();
          coreAdApisDiscovered = true;
        }
        if (!state.reduxStore && val.store && typeof val.store.dispatch === 'function') {
          state.reduxStore = val.store;
          reactAdUiDiscovered = true;
        }
      }
      cur = cur.return;
    }

    if (foundQuality && !state.qualityApi) {
      state.qualityApi = foundQuality;
      wireQualityApi(foundQuality);
    }

    if (foundPlatform) {
      try {
        const reg = foundPlatform.getRegistry();
        if (reg && reg._map && typeof reg._map.entries === 'function') {
          for (const [sym] of reg._map.entries()) {
            const name = String(sym);
            if (!state.playerApi && name === 'Symbol(PlayerAPI)') {
              const pApi = reg.resolve(sym);
              if (pApi) {
                state.playerApi = pApi;
                wirePlayerApi(pApi);
              }
            } else if (!state.playbackApi && name === 'Symbol(PlaybackAPI)') {
              state.playbackApi = reg.resolve(sym);
            } else if (!state.nativeApi && name === 'Symbol(NativeAPI)') {
              state.nativeApi = reg.resolve(sym);
              try {
                if (state.nativeApi && typeof state.nativeApi.setWindowButtonsVisibility === 'function') {
                  state.nativeApi.setWindowButtonsVisibility(false);
                }
              } catch {}
            } else if (!state.productStateApi && name === 'Symbol(ProductStateAPI)') {
              const psApi = reg.resolve(sym);
              if (psApi) {
                state.productStateApi = psApi;
                wireProductStateReenforcer(psApi);
                psApiDiscovered = true;
              }
            } else if (!state.adManagers && name === 'Symbol(AdManagers)') {
              const mgrs = reg.resolve(sym);
              if (mgrs) {
                state.adManagers = mgrs;
                resolveAdsCoreConnector();
                coreAdApisDiscovered = true;
              }
            } else if (!foundHistory && name === 'Symbol(History)') {
              const hist = reg.resolve(sym);
              if (hist && typeof hist.listen === 'function') {
                foundHistory = hist;
              }
            } else if (!state.esperantoTransport && name === 'Symbol(EsperantoTransport)') {
              const transport = reg.resolve(sym);
              if (transport) {
                state.esperantoTransport = transport;
                coreAdApisDiscovered = true;
              }
            }
          }
        }
        if (!state.adManagers && typeof foundPlatform.getAdManagers === 'function') {
          const mgrs = foundPlatform.getAdManagers();
          if (mgrs) {
            state.adManagers = mgrs;
            resolveAdsCoreConnector();
            coreAdApisDiscovered = true;
          }
        }
        if (!foundHistory && typeof foundPlatform.getHistory === 'function') {
          const hist = foundPlatform.getHistory();
          if (hist && typeof hist.listen === 'function') {
            foundHistory = hist;
          }
        }
      } catch {}
    }

    if (foundHistory && !state.historyApi) {
      state.historyApi = foundHistory;
      wireHistoryApi(foundHistory);
    }

    if (prefs.adBlockEnabled) {
      if (coreAdApisDiscovered) {
        syncAdBlockEngine();
      } else {
        if (reactAdUiDiscovered) applyReactAdManagers(true);
        if (psApiDiscovered) {
          applyProductStateAdsOverride(true)
            .then((psOk) => {
              if (psOk && prefs.adBlockEnabled) {
                adBlockRuntime.productStatePatched = true;
                scheduleAdBlockStatusSync();
              }
            })
            .catch(() => {});
        }
      }
    }

    return Boolean(state.qualityApi);
  }

  function wireQualityApi(q) {
    const normalizeQuality = (val) => {
      if (typeof val === 'number' && Number.isFinite(val)) {
        return val === 6 ? 5 : val;
      }
      return 0;
    };

    const loadInitial = async () => {
      try {
        if (typeof q.getFormats === 'function') {
          const formats = await q.getFormats();
          if (Array.isArray(formats) && formats.length > 0) {
            state.supportedFormatValues = new Set(
              formats
                .map((f) => (f && typeof f.quality === 'number' ? f.quality : -1))
                .filter((n) => n >= 0),
            );
          }
        }
      } catch {}

      try {
        if (q.maxSupportedQuality && typeof q.maxSupportedQuality.getValue === 'function') {
          const msq = await q.maxSupportedQuality.getValue();
          if (typeof msq === 'number' && Number.isFinite(msq)) {
            state.maxSupportedQuality = msq;
          }
        }
      } catch {}

      try {
        if (q.streamingQuality && typeof q.streamingQuality.getValue === 'function') {
          const sq = await q.streamingQuality.getValue();
          state.streamingQuality = normalizeQuality(sq);
        }
      } catch {}

      try {
        if (
          q.autoAdjustQuality &&
          typeof q.autoAdjustQuality.getValue === 'function' &&
          typeof q.autoAdjustQuality.setValue === 'function'
        ) {
          const autoAdj = await q.autoAdjustQuality.getValue();
          if (autoAdj) {
            await q.autoAdjustQuality.setValue(false);
          }
        }
      } catch {}

      try {
        if (localStorage.getItem(STORAGE_KEYS.qualityDefaultApplied) !== '1') {
          localStorage.setItem(STORAGE_KEYS.qualityDefaultApplied, '1');
          if (
            state.streamingQuality !== 0 &&
            q.streamingQuality &&
            typeof q.streamingQuality.setValue === 'function'
          ) {
            await q.streamingQuality.setValue(0);
            state.streamingQuality = 0;
          }
        }
      } catch {}

      state.apiReady = true;
      scheduleQualitySync();
    };

    state.refreshFromApi = loadInitial;
    loadInitial();

    try {
      if (q.streamingQuality && typeof q.streamingQuality.subValue === 'function') {
        q.streamingQuality.subValue((val) => {
          state.streamingQuality = normalizeQuality(val);
          state.apiReady = true;
          scheduleQualitySync();
        });
      }
    } catch {}

    try {
      if (q.maxSupportedQuality && typeof q.maxSupportedQuality.subValue === 'function') {
        q.maxSupportedQuality.subValue((val) => {
          if (typeof val === 'number' && Number.isFinite(val)) {
            state.maxSupportedQuality = val;
            scheduleQualitySync();
          }
        });
      }
    } catch {}
  }

  function wirePlayerApi(pApi) {
    const updateFromState = (st) => {
      if (!st || typeof st !== 'object') {
        state.playbackQuality = null;
        state.isPlaying = false;
      } else {
        state.playbackQuality = st.playbackQuality || null;
        state.isPlaying = Boolean(st.item && !st.isPaused);
      }
      handlePlayerAdState(st);
      const nextUri = st?.item?.uri || '';
      const uriChanged = Boolean(nextUri && nextUri !== ambientState.lastPlayerUri);
      if (uriChanged) {
        ambientState.lastPlayerUri = nextUri;
        if (prefs.animEnabled) queueArtwork();
        if (npHost && !npOriginal) scheduleNativeSync(200);
      }
      const nextVideoSig = `${nextUri}|${st?.isBuffering ? 1 : 0}|${Array.isArray(st?.signals) ? st.signals.join(',') : ''}`;
      if (nextVideoSig !== npLastPlayerVideoSig) {
        npLastPlayerVideoSig = nextVideoSig;
        if (npHost && !npOriginal) scheduleNativeSync(60);
      }
      syncNowCanvasPlayback();
      syncNowLyricsPosition(false, false);
      if (canRunNowCanvas()) {
        clearTimeout(npCanvasRecheckTimer);
        npCanvasRecheckTimer = window.setTimeout(() => {
          npCanvasRecheckTimer = 0;
          syncNowCanvasPlayback();
        }, 120);
      }
      scheduleQualitySync();
    };

    try {
      if (typeof pApi.getState === 'function') {
        updateFromState(pApi.getState());
      }
    } catch {}

    try {
      const events = typeof pApi.getEvents === 'function' ? pApi.getEvents() : null;
      if (events && typeof events.addListener === 'function') {
        events.addListener('update', (ev) => {
          updateFromState(ev && ev.data ? ev.data : pApi.getState && pApi.getState());
        });
      }
    } catch {}
  }

  /* =========================================================================
     Top-bar settings button (#tempo-spotify-settings)
     + Tempo Settings Modal (#tempo-spotify-dialog)
     ========================================================================= */
  const settingsButton = document.createElement('button');
  settingsButton.type = 'button';
  settingsButton.id = 'tempo-spotify-settings';
  settingsButton.setAttribute('aria-label', 'Nastavení Tempa');
  settingsButton.setAttribute('aria-haspopup', 'dialog');
  settingsButton.setAttribute('aria-controls', 'tempo-spotify-dialog');
  settingsButton.title = 'Nastavení Tempa';
  const gearSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  gearSvg.setAttribute('viewBox', '0 0 24 24');
  gearSvg.setAttribute('aria-hidden', 'true');
  const gearPath = document.createElementNS(gearSvg.namespaceURI, 'path');
  gearPath.setAttribute(
    'd',
    'M10 3h4l.5 2.2 1.5.9 2.2-.7 2 3.5-1.7 1.6v2l1.7 1.6-2 3.5-2.2-.7-1.5.9L14 20h-4l-.5-2.2-1.5-.9-2.2.7-2-3.5 1.7-1.6v-2L3.8 9 5.8 5.5l2.2.7 1.5-.9L10 3Z',
  );
  const gearRing = document.createElementNS(gearSvg.namespaceURI, 'circle');
  gearRing.setAttribute('cx', '12');
  gearRing.setAttribute('cy', '11.5');
  gearRing.setAttribute('r', '2.8');
  gearSvg.append(gearPath, gearRing);
  settingsButton.append(gearSvg);

  // Settings Dialog
  const settingsDialog = document.createElement('dialog');
  settingsDialog.id = 'tempo-spotify-dialog';
  settingsDialog.setAttribute('aria-labelledby', 'tempo-spotify-title');

  const dlgHeader = document.createElement('header');
  const dlgTitleGroup = document.createElement('div');
  dlgTitleGroup.className = 'tempo-dlg-title-group';
  const dlgTitle = document.createElement('h2');
  dlgTitle.id = 'tempo-spotify-title';
  dlgTitle.textContent = t('settingsTitle');
  const dlgVersionBadge = document.createElement('span');
  dlgVersionBadge.className = 'tempo-dlg-version';
  dlgVersionBadge.textContent = `v${TEMPO_VERSION}`;
  dlgVersionBadge.title = `Tempo Desktop v${TEMPO_VERSION}`;
  dlgTitleGroup.append(dlgTitle, dlgVersionBadge);
  const dlgClose = document.createElement('button');
  dlgClose.type = 'button';
  dlgClose.className = 'tempo-dlg-close';
  dlgClose.setAttribute('aria-label', t('close'));
  dlgClose.textContent = '×';
  dlgClose.addEventListener('click', () => settingsDialog.close());
  dlgHeader.append(dlgTitleGroup, dlgClose);

  // Section: Blokování reklam
  const adCard = document.createElement('section');
  adCard.className = 'tempo-dlg-card tempo-dlg-card--adblock';

  const adCardHead = document.createElement('div');
  adCardHead.className = 'tempo-dlg-card-head';
  const adCardLabel = document.createElement('span');
  adCardLabel.className = 'tempo-dlg-card-label';
  adCardLabel.textContent = 'Blokování reklam';
  const adStatusPill = document.createElement('span');
  adStatusPill.className = 'tempo-dlg-pill';
  adCardHead.append(adCardLabel, adStatusPill);

  const adBlockRow = document.createElement('label');
  adBlockRow.className = 'tempo-dlg-switch-row';
  const adBlockCopy = document.createElement('span');
  adBlockCopy.className = 'tempo-dlg-switch-copy';
  const adBlockTitle = document.createElement('strong');
  adBlockTitle.textContent = 'Blokování reklam ve Spotify';
  const adBlockSub = document.createElement('small');
  adBlockSub.textContent =
    'Blokuje audio a video reklamy, bannery, sponzorované prvky a sledovací požadavky';
  adBlockCopy.append(adBlockTitle, adBlockSub);
  const adBlockCheckbox = document.createElement('input');
  adBlockCheckbox.type = 'checkbox';
  adBlockCheckbox.id = 'tempo-adblock-toggle';
  adBlockCheckbox.className = 'tempo-dlg-switch';
  adBlockCheckbox.setAttribute('role', 'switch');
  adBlockCheckbox.checked = prefs.adBlockEnabled;
  adBlockCheckbox.addEventListener('change', () => {
    prefs.adBlockEnabled = adBlockCheckbox.checked;
    writeBool(STORAGE_KEYS.adBlockEnabled, prefs.adBlockEnabled);
    syncSettingsDialog();
    syncAdBlockEngine();
  });
  adBlockRow.append(adBlockCopy, adBlockCheckbox);

  const hideUpgradeRow = document.createElement('label');
  hideUpgradeRow.className = 'tempo-dlg-switch-row tempo-dlg-switch-row--divider tempo-dlg-switch-row--sub';
  const hideUpgradeCopy = document.createElement('span');
  hideUpgradeCopy.className = 'tempo-dlg-switch-copy';
  const hideUpgradeTitle = document.createElement('strong');
  hideUpgradeTitle.textContent = 'Skrýt tlačítka a výzvy k Premium';
  const hideUpgradeSub = document.createElement('small');
  hideUpgradeSub.textContent = 'Odstraní tlačítko „Prozkoumat Premium“ a reklamní výzvy k upgradu';
  hideUpgradeCopy.append(hideUpgradeTitle, hideUpgradeSub);
  const hideUpgradeCheckbox = document.createElement('input');
  hideUpgradeCheckbox.type = 'checkbox';
  hideUpgradeCheckbox.id = 'tempo-hide-upgrade-toggle';
  hideUpgradeCheckbox.className = 'tempo-dlg-switch';
  hideUpgradeCheckbox.setAttribute('role', 'switch');
  hideUpgradeCheckbox.checked = prefs.hideUpgradeEnabled;
  hideUpgradeCheckbox.addEventListener('change', () => {
    prefs.hideUpgradeEnabled = hideUpgradeCheckbox.checked;
    writeBool(STORAGE_KEYS.hideUpgradeEnabled, prefs.hideUpgradeEnabled);
    applyVisualPrefs();
    updateAdBlockDialogStatus();
  });
  hideUpgradeRow.append(hideUpgradeCopy, hideUpgradeCheckbox);

  const audioGuardRow = document.createElement('label');
  audioGuardRow.className = 'tempo-dlg-switch-row tempo-dlg-switch-row--divider tempo-dlg-switch-row--sub';
  const audioGuardCopy = document.createElement('span');
  audioGuardCopy.className = 'tempo-dlg-switch-copy';
  const audioGuardTitle = document.createElement('strong');
  audioGuardTitle.textContent = 'Ztlumit a přeskočit případnou audio reklamu';
  const audioGuardSub = document.createElement('small');
  audioGuardSub.textContent =
    'Záchranná pojistka: pokud se reklama přesto spustí, okamžitě ji ztlumí a zkusí přeskočit';
  audioGuardCopy.append(audioGuardTitle, audioGuardSub);
  const audioGuardCheckbox = document.createElement('input');
  audioGuardCheckbox.type = 'checkbox';
  audioGuardCheckbox.id = 'tempo-audio-ad-guard-toggle';
  audioGuardCheckbox.className = 'tempo-dlg-switch';
  audioGuardCheckbox.setAttribute('role', 'switch');
  audioGuardCheckbox.checked = prefs.audioAdGuardEnabled;
  audioGuardCheckbox.addEventListener('change', () => {
    prefs.audioAdGuardEnabled = audioGuardCheckbox.checked;
    writeBool(STORAGE_KEYS.audioAdGuardEnabled, prefs.audioAdGuardEnabled);
    if (!prefs.audioAdGuardEnabled) {
      restoreAudioAdGuard();
    } else if (state.playerApi && typeof state.playerApi.getState === 'function') {
      try {
        handlePlayerAdState(state.playerApi.getState());
      } catch {}
    }
    updateAdBlockDialogStatus();
  });
  audioGuardRow.append(audioGuardCopy, audioGuardCheckbox);

  const adStatusNote = document.createElement('div');
  adStatusNote.className = 'tempo-dlg-status';
  adStatusNote.setAttribute('role', 'status');

  adCard.append(adCardHead, adBlockRow, hideUpgradeRow, audioGuardRow, adStatusNote);

  // Section: Vzhled a kvalita
  const uiCard = document.createElement('section');
  uiCard.className = 'tempo-dlg-card';

  const uiCardHead = document.createElement('div');
  uiCardHead.className = 'tempo-dlg-card-head';
  const uiCardLabel = document.createElement('span');
  uiCardLabel.className = 'tempo-dlg-card-label';
  uiCardLabel.textContent = 'Vzhled a kvalita';
  uiCardHead.append(uiCardLabel);

  const animRow = document.createElement('label');
  animRow.className = 'tempo-dlg-switch-row';
  const animCopy = document.createElement('span');
  animCopy.className = 'tempo-dlg-switch-copy';
  const animTitle = document.createElement('strong');
  animTitle.textContent = 'Moderní spodní lišta a dynamický ambient';
  const animSub = document.createElement('small');
  animSub.textContent =
    'Živý ambient podle obalu alba, čistý moderní přehrávač, jemné animace a kolečko hlasitosti';
  animCopy.append(animTitle, animSub);
  const animCheckbox = document.createElement('input');
  animCheckbox.type = 'checkbox';
  animCheckbox.className = 'tempo-dlg-switch';
  animCheckbox.setAttribute('role', 'switch');
  animCheckbox.checked = prefs.animEnabled;
  animCheckbox.addEventListener('change', () => {
    prefs.animEnabled = animCheckbox.checked;
    if (!prefs.animEnabled) resetShortcutMotion();
    writeBool(STORAGE_KEYS.animEnabled, prefs.animEnabled);
    applyVisualPrefs();
  });
  animRow.append(animCopy, animCheckbox);

  const qPillRow = document.createElement('label');
  qPillRow.className = 'tempo-dlg-switch-row tempo-dlg-switch-row--divider';
  const qPillCopy = document.createElement('span');
  qPillCopy.className = 'tempo-dlg-switch-copy';
  const qPillTitle = document.createElement('strong');
  qPillTitle.textContent = 'Kapsle kvality zvuku u přehrávače';
  const qPillSub = document.createElement('small');
  qPillSub.textContent = 'Rychlé přepínání 320 kbps / Lossless přímo ve spodní liště';
  qPillCopy.append(qPillTitle, qPillSub);
  const qPillCheckbox = document.createElement('input');
  qPillCheckbox.type = 'checkbox';
  qPillCheckbox.className = 'tempo-dlg-switch';
  qPillCheckbox.setAttribute('role', 'switch');
  qPillCheckbox.checked = prefs.qualityPillEnabled;
  qPillCheckbox.addEventListener('change', () => {
    prefs.qualityPillEnabled = qPillCheckbox.checked;
    writeBool(STORAGE_KEYS.qualityPillEnabled, prefs.qualityPillEnabled);
    applyVisualPrefs();
  });
  qPillRow.append(qPillCopy, qPillCheckbox);

  const colorRow = document.createElement('div');
  colorRow.className = 'tempo-dlg-switch-row tempo-dlg-switch-row--divider tempo-colors';
  colorRow.innerHTML = '<label for="tempo-color-mode">Barvy rozhraní</label><select id="tempo-color-mode"><option value="album">Podle alba</option><option value="classic">Klasické</option><option value="custom">Vlastní</option></select><input type="color" aria-label="Vlastní barva" value="#70e0cf">';
  const colorLabelEl = colorRow.querySelector('label');
  const mode = colorRow.querySelector('select');
  const picker = colorRow.querySelector('input');
  try {
    const saved = localStorage.getItem('tempo-color-mode');
    if (['album','classic','custom'].includes(saved)) mode.value=saved;
    const hex = localStorage.getItem('tempo-color-hex');
    if (/^#[0-9a-f]{6}$/i.test(hex)) picker.value=hex;
  } catch {}
  function updateColors() {
    const root = document.documentElement;
    root.dataset.tempoColors = mode.value;
    picker.hidden = mode.value !== 'custom';
    root.style.setProperty('--tempo-custom',picker.value);
  }
  colorRow.addEventListener('change',()=>{
    updateColors();
    try {
      localStorage.setItem('tempo-color-mode',mode.value);
      localStorage.setItem('tempo-color-hex',picker.value);
    } catch {}
  });
  updateColors();

  // Language selector (Device auto-detect by default; Czech & English)
  const langRow = document.createElement('div');
  langRow.className = 'tempo-dlg-switch-row tempo-dlg-switch-row--divider tempo-colors tempo-lang-row';
  langRow.innerHTML = '<label for="tempo-lang-mode">Jazyk</label><select id="tempo-lang-mode"><option value="auto"></option><option value="cs">Čeština</option><option value="en">English</option></select>';
  const langLabelEl = langRow.querySelector('label');
  const langSelect = langRow.querySelector('select');
  langSelect.value = prefs.language;
  langSelect.addEventListener('change', () => {
    const next = langSelect.value;
    prefs.language = next === 'cs' || next === 'en' ? next : 'auto';
    try {
      localStorage.setItem(STORAGE_KEYS.language, prefs.language);
    } catch {}
    applyTempoLanguage();
  });

  uiCard.append(uiCardHead, animRow, colorRow, langRow, qPillRow);


  // Dialog footer (Tempo version on left, Update + Reload actions on right)
  const dlgFooter = document.createElement('div');
  dlgFooter.className = 'tempo-dlg-footer';
  const dlgFooterVer = document.createElement('span');
  dlgFooterVer.className = 'tempo-dlg-footer-ver';
  dlgFooterVer.textContent = `${t('versionFooter')} v${TEMPO_VERSION}`;
  const dlgFooterActions = document.createElement('div');
  dlgFooterActions.className = 'tempo-dlg-footer-actions';
  const checkUpdateBtn = document.createElement('button');
  checkUpdateBtn.type = 'button';
  checkUpdateBtn.className = 'tempo-dlg-action';
  checkUpdateBtn.textContent = t('checkUpdates');
  checkUpdateBtn.addEventListener('click', () => {
    signalTempoWindowHost(`check-tempo-update?lang=${getActiveLang()}`);
    if (settingsDialog.open) settingsDialog.close();
  });
  const reloadBtn = document.createElement('button');
  reloadBtn.type = 'button';
  reloadBtn.className = 'tempo-dlg-action tempo-dlg-action--primary';
  reloadBtn.textContent = t('reloadPlayer');
  reloadBtn.addEventListener('click', () => location.reload());

  dlgFooterActions.append(checkUpdateBtn, reloadBtn);
  dlgFooter.append(dlgFooterVer, dlgFooterActions);

  settingsDialog.append(dlgHeader, adCard, uiCard, dlgFooter);

  function updateAdBlockDialogStatus() {
    const active = prefs.adBlockEnabled;
    adStatusPill.textContent = active ? t('adStatusActive') : t('adStatusOff');
    adStatusPill.dataset.active = active ? 'true' : 'false';

    if (!active) {
      adStatusNote.textContent = t('adStatusOffNote');
      return;
    }

    const parts = [];
    if (adBlockRuntime.disabledSlotIds.size > 0) {
      parts.push(`${t('adSlots')}: ${adBlockRuntime.disabledSlotIds.size}`);
    }
    if (adBlockRuntime.adEngineDisabled || adBlockRuntime.endpointsBlocked) {
      parts.push(t('adEngineOff'));
    } else if (adBlockRuntime.productStatePatched) {
      parts.push('ProductState');
    }
    if (adBlockRuntime.clearedSlotAds > 0) {
      parts.push(`${t('adCleared')}: ${adBlockRuntime.clearedSlotAds}`);
    }
    parts.push(`${t('adBlockedReqs')}: ${adBlockRuntime.blockedRequests}`);
    if (adBlockRuntime.handledAudioAds > 0) {
      parts.push(`${t('adAudioGuard')}: ${adBlockRuntime.handledAudioAds}`);
    }
    adStatusNote.textContent = parts.join(' · ');
  }

  function applyTempoLanguage() {
    const activeLang = getActiveLang();
    const deviceLang = detectDeviceLang();
    document.documentElement.dataset.tempoLang = activeLang;

    // Top-bar settings button & Settings dialog
    settingsButton.setAttribute('aria-label', t('settingsTitle'));
    settingsButton.title = prefs.adBlockEnabled ? t('settingsTipAdBlock') : t('settingsTitle');
    dlgTitle.textContent = t('settingsTitle');
    dlgClose.setAttribute('aria-label', t('close'));
    adCardLabel.textContent = t('adCardLabel');
    adBlockTitle.textContent = t('adBlockTitle');
    adBlockSub.textContent = t('adBlockSub');
    hideUpgradeTitle.textContent = t('hideUpgradeTitle');
    hideUpgradeSub.textContent = t('hideUpgradeSub');
    audioGuardTitle.textContent = t('audioGuardTitle');
    audioGuardSub.textContent = t('audioGuardSub');
    uiCardLabel.textContent = t('uiCardLabel');
    animTitle.textContent = t('animTitle');
    animSub.textContent = t('animSub');
    qPillTitle.textContent = t('qPillTitle');
    qPillSub.textContent = t('qPillSub');
    colorLabelEl.textContent = t('colorLabel');
    if (mode.options[0]) mode.options[0].textContent = t('colorAlbum');
    if (mode.options[1]) mode.options[1].textContent = t('colorClassic');
    if (mode.options[2]) mode.options[2].textContent = t('colorCustom');
    picker.setAttribute('aria-label', t('colorCustomAria'));
    langLabelEl.textContent = t('langLabel');
    if (langSelect.options[0]) {
      const detectedLabel = deviceLang === 'cs' ? t('langNameCs') : t('langNameEn');
      langSelect.options[0].textContent = `${t('langAutoPrefix')} (${detectedLabel})`;
    }
    langSelect.value = prefs.language;
    dlgFooterVer.textContent = `${t('versionFooter')} v${TEMPO_VERSION}`;
    checkUpdateBtn.textContent = t('checkUpdates');
    reloadBtn.textContent = t('reloadPlayer');
    updateAdBlockDialogStatus();

    // Audio Quality pill & popover
    if (typeof qualityBtn !== 'undefined') {
      qualityBtn.setAttribute('aria-label', t('qAria'));
      qualityPopover.setAttribute('aria-label', t('qAria'));
      const headingSvg = qHeading.querySelector('svg');
      qHeading.textContent = t('qHeading');
      if (headingSvg) qHeading.prepend(headingSvg);
      for (const opt of QUALITY_OPTIONS) {
        const row = optionRows.get(opt.value);
        if (!row) continue;
        const lblEl = row.querySelector('.tempo-sp-quality-option-label');
        const descEl = row.querySelector('.tempo-sp-quality-option-desc');
        if (lblEl) lblEl.textContent = getQualityOptLabel(opt);
        if (descEl && opt.value === 0) descEl.textContent = t('qAutoShort');
        row.title = getQualityOptDesc(opt);
      }
      lastTitle = '';
      scheduleQualitySync();
    }

    // Rewritten Tempo Now Playing card static labels & tooltips
    npBack.title = t('npBackTitle');
    npContextBtn.title = t('npContextTitle');
    npClose.setAttribute('aria-label', t('npCloseAria'));
    const npLyricsExp = npCard.querySelector('.tn-lyrics-expand');
    if (npLyricsExp) npLyricsExp.title = t('npLyricsExpand');
    const prevRail = npCard.querySelector('.tn-rail-prev');
    const nextRail = npCard.querySelector('.tn-rail-next');
    if (prevRail) prevRail.setAttribute('aria-label', t('npVideosPrev'));
    if (nextRail) nextRail.setAttribute('aria-label', t('npVideosNext'));
    npAboutVerified.title = t('npVerified');
    if (!npNativeRefs.videoPipBtn) {
      npVidPipBtn.title = t('npPipTitle');
      npVidPipBtn.setAttribute('aria-label', t('npPipAria'));
    }
    if (!npNativeRefs.videoFullBtn) {
      npVidFullBtn.title = t('npFullTitle');
      npVidFullBtn.setAttribute('aria-label', t('npFullAria'));
    }
    if (!npNativeRefs.videoCinemaBtn) {
      npVidCinemaBtn.title = t('npCinemaTitle');
      npVidCinemaBtn.setAttribute('aria-label', t('npCinemaAria'));
    }
    if (npHost && !npOriginal) scheduleNativeSync(40);
  }

  function syncSettingsDialog() {
    adBlockCheckbox.checked = prefs.adBlockEnabled;
    hideUpgradeCheckbox.checked = prefs.hideUpgradeEnabled;
    audioGuardCheckbox.checked = prefs.audioAdGuardEnabled;
    hideUpgradeCheckbox.disabled = !prefs.adBlockEnabled;
    audioGuardCheckbox.disabled = !prefs.adBlockEnabled;
    hideUpgradeRow.toggleAttribute('data-disabled', !prefs.adBlockEnabled);
    audioGuardRow.toggleAttribute('data-disabled', !prefs.adBlockEnabled);
    animCheckbox.checked = prefs.animEnabled;
    qPillCheckbox.checked = prefs.qualityPillEnabled;
    langSelect.value = prefs.language;
    updateAdBlockDialogStatus();
  }

  settingsButton.addEventListener('click', (event) => {
    event.stopPropagation();
    if (settingsDialog.open) return;
    const bar = document.querySelector('[data-testid="now-playing-bar"]');
    if (bar) discoverSpotifyApis(bar);
    if (!settingsDialog.isConnected && document.body) {
      document.body.append(settingsDialog);
    }
    syncSettingsDialog();
    settingsDialog.showModal();
  });

  settingsDialog.addEventListener('click', (event) => {
    if (event.target === settingsDialog) settingsDialog.close();
  });
  settingsDialog.addEventListener('close', () => {
    settingsButton.focus({ preventScroll: true });
  });

  function ensureHeaderButtonsMounted() {
    if (!document.body) return;
    if (settingsDialog.parentElement !== document.body) {
      document.body.append(settingsDialog);
    }
    const homeBtn = document.querySelector('[data-testid="home-button"]');
    if (homeBtn && homeBtn.parentElement) {
      settingsButton.removeAttribute('data-floating');
      if (settingsButton.nextElementSibling !== homeBtn) {
        homeBtn.before(settingsButton);
      }
      return;
    }
    if (!settingsButton.isConnected) {
      settingsButton.setAttribute('data-floating', '');
      document.body.append(settingsButton);
    }
  }

  /* =========================================================================
     Audio Quality Pill + Dark Obsidian Ambient Popover UI
     ========================================================================= */
  const qualityBtn = document.createElement('button');
  qualityBtn.type = 'button';
  qualityBtn.className = 'tempo-sp-quality-btn';
  qualityBtn.setAttribute('aria-haspopup', 'dialog');
  qualityBtn.setAttribute('aria-expanded', 'false');
  qualityBtn.setAttribute('aria-label', 'Kvalita zvuku Spotify');
  qualityBtn.innerHTML =
    '<svg class="tempo-sp-quality-svg" width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M2 9v2M6 5v10M10 2v16M14 7v6M18 5v10"/></svg>' +
    '<span class="tempo-sp-quality-tier">HD</span>' +
    '<span class="tempo-sp-quality-rate" hidden></span>';

  const qualityBtnTier = qualityBtn.querySelector('.tempo-sp-quality-tier');
  const qualityBtnRate = qualityBtn.querySelector('.tempo-sp-quality-rate');

  const qualityPopover = document.createElement('div');
  qualityPopover.className = 'tempo-sp-quality-popover';
  qualityPopover.setAttribute('role', 'dialog');
  qualityPopover.setAttribute('aria-label', 'Kvalita zvuku Spotify');
  qualityPopover.hidden = true;

  const qHeader = document.createElement('div');
  qHeader.className = 'tempo-sp-quality-header';
  const qHeading = document.createElement('span');
  qHeading.className = 'tempo-sp-quality-heading';
  qHeading.textContent = 'Kvalita zvuku';
  const qLiveBadge = document.createElement('span');
  qLiveBadge.className = 'tempo-sp-quality-live-badge';
  qLiveBadge.textContent = 'Auto';
  qHeading.prepend(qualityBtn.firstElementChild.cloneNode(true));
  qHeader.append(qHeading, qLiveBadge);

  const qList = document.createElement('div');
  qList.className = 'tempo-sp-quality-list';

  const optionRows = new Map();
  for (const opt of QUALITY_OPTIONS) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'tempo-sp-quality-option';
    row.dataset.tier = opt.id;
    row.dataset.value = String(opt.value);
    if (opt.minMsq > 0) row.hidden = true;

    const textWrap = document.createElement('span');
    textWrap.className = 'tempo-sp-quality-option-text';
    const labelEl = document.createElement('span');
    labelEl.className = 'tempo-sp-quality-option-label';
    labelEl.textContent = opt.label;
    const descEl = document.createElement('span');
    descEl.className = 'tempo-sp-quality-option-desc';
    descEl.textContent = ['Podle připojení','24 kbps','96 kbps','160 kbps','320 kbps','FLAC · 24 bit'][opt.value];
    row.title = opt.desc;
    textWrap.append(labelEl, descEl);

    const radio = document.createElement('span');
    radio.className = 'tempo-sp-quality-radio';
    radio.setAttribute('aria-hidden', 'true');

    const meter = document.createElementNS('http://www.w3.org/2000/svg','svg');
    meter.setAttribute('class','tempo-sp-quality-meter');
    meter.setAttribute('width','18');meter.setAttribute('height','18');
    meter.setAttribute('viewBox','0 0 20 20');meter.setAttribute('aria-hidden','true');
    meter.innerHTML = opt.value === 0
      ? '<path d="M16.8 8A7 7 0 0 0 4 6L2 9m0-5v5h5m-4 3a7 7 0 0 0 13 2l2-3m0 5v-5h-5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>'
      : [4,7,10,13,16].map((h,i)=>'<rect x="'+(1+i*3.9)+'" y="'+(18-h)+'" width="2.6" height="'+h+'" rx="1.3" fill="currentColor" opacity="'+(i<opt.value?1:.2)+'"/>').join('');
    row.append(meter,textWrap, radio);
    row.addEventListener('click', (event) => {
      event.stopPropagation();
      selectNativeQuality(opt.value);
    });
    optionRows.set(opt.value, row);
    qList.append(row);
  }

  const qFooter = document.createElement('div');
  qFooter.className = 'tempo-sp-quality-footer';
  const qTelemetry = document.createElement('span');
  qTelemetry.className = 'tempo-sp-quality-telemetry';
  const qNote = document.createElement('span');
  qNote.className = 'tempo-sp-quality-note';
  qFooter.append(qTelemetry, qNote);

  qualityPopover.append(qHeader, qList, qFooter);

  async function reloadCurrentTrackForQualityChange(nextValue) {
    const pApi = state.playerApi;
    if (!pApi || typeof pApi.getState !== 'function' || typeof pApi.play !== 'function') return;
    try {
      const st = pApi.getState();
      if (!st || st.isPaused || !st.item || !st.item.uri || st.item.isLocal) return;
      if (isAdPlayerState(st)) return;

      const pq = st.playbackQuality;
      const curBitrate = pq && typeof pq.bitrateLevel === 'number' ? pq.bitrateLevel : 0;
      const isCached = Boolean(pq && pq.strategy === 4);

      if (nextValue > 0 && curBitrate === nextValue) return;
      // Spotify Desktop intentionally plays already-cached higher-bitrate local
      // files (strategy 4) instead of re-downloading a lower bitrate copy; avoid
      // a pointless audio hiccup when the track is already cached above target.
      if (nextValue > 0 && isCached && curBitrate > nextValue) return;
      if (nextValue === 0 && curBitrate >= 3) return;

      const elapsed = Math.max(0, Date.now() - (st.timestamp || Date.now()));
      const rawPos = (st.positionAsOfTimestamp || 0) + elapsed;
      const posMs = Math.max(
        0,
        Math.min(typeof st.duration === 'number' && st.duration > 0 ? st.duration - 1000 : rawPos, rawPos),
      );
      const contextUri =
        st.context && typeof st.context.uri === 'string' && st.context.uri
          ? st.context.uri
          : st.item.uri;
      const skipTo = st.item.uid ? { uid: st.item.uid } : { uri: st.item.uri };

      await pApi.play({ uri: contextUri }, {}, { skipTo, seekTo: Math.round(posMs) });
    } catch {}
  }

  async function selectNativeQuality(nextValue) {
    if (!state.qualityApi || !state.qualityApi.streamingQuality || state.busy) return;
    state.busy = true;
    const prev = state.streamingQuality;
    state.streamingQuality = nextValue;
    try {
      localStorage.setItem(STORAGE_KEYS.qualityDefaultApplied, '1');
    } catch {}
    syncQualityUi();
    try {
      if (
        state.qualityApi.autoAdjustQuality &&
        typeof state.qualityApi.autoAdjustQuality.setValue === 'function'
      ) {
        try {
          await state.qualityApi.autoAdjustQuality.setValue(false);
        } catch {}
      }
      await state.qualityApi.streamingQuality.setValue(nextValue);
      await reloadCurrentTrackForQualityChange(nextValue);
    } catch {
      state.streamingQuality = prev;
    } finally {
      state.busy = false;
      scheduleQualitySync();
    }
  }

  function positionQualityPopover() {
    if (!qualityOpen || !qualityBtn.isConnected) return;
    const rect = qualityBtn.getBoundingClientRect();
    const bar = qualityBtn.closest('[data-testid="now-playing-bar"]');
    const barRect = bar ? bar.getBoundingClientRect() : null;
    const popWidth = qualityPopover.offsetWidth || 298;
    const margin = 12;
    const desiredLeft = rect.left + rect.width / 2 - popWidth / 2;
    const clampedLeft = Math.max(margin, Math.min(window.innerWidth - popWidth - margin, desiredLeft));
    const anchorTop = barRect ? Math.min(rect.top, barRect.top) : rect.top;
    const bottomOffset = Math.max(82, window.innerHeight - anchorTop + 10);
    qualityPopover.style.maxHeight = Math.max(80,window.innerHeight-bottomOffset-margin)+"px";
    qualityPopover.style.left = `${Math.round(clampedLeft)}px`;
    qualityPopover.style.bottom = `${Math.round(bottomOffset)}px`;
  }

  function setQualityOpen(next) {
    if (next === qualityOpen) return;
    qualityOpen = next;
    qualityBtn.setAttribute('aria-expanded', String(next));
    qualityBtn.toggleAttribute('data-open', next);
    qualityPopover.hidden = !next;
    if (next) {
      const bar = document.querySelector('[data-testid="now-playing-bar"]');
      if (bar) discoverSpotifyApis(bar);
      if (typeof state.refreshFromApi === 'function') state.refreshFromApi();
      syncQualityUi();
      positionQualityPopover();
      qualityPopover.setAttribute('data-open', 'true');
    } else {
      qualityPopover.removeAttribute('data-open');
    }
  }

  let lastTierText = '';
  let lastRateText = '';
  let lastRateHidden = null;
  let lastVisualTier = '';
  let lastTitle = '';

  function syncQualityUi() {
    syncFrame = 0;

    const selectedOpt = QUALITY_BY_VALUE.get(state.streamingQuality) || QUALITY_OPTIONS[0];
    const pq = state.playbackQuality;
    const liveMapped = pq ? mapPlaybackBitrateLevel(pq.bitrateLevel) : null;
    const trackMaxMapped = pq ? mapPlaybackBitrateLevel(pq.highestAvailableQuality) : null;
    const isPlayingFromCache = Boolean(pq && pq.strategy === 4);
    const isCachedAboveTarget =
      state.streamingQuality > 0 &&
      isPlayingFromCache &&
      pq &&
      typeof pq.bitrateLevel === 'number' &&
      pq.bitrateLevel > state.streamingQuality;

    // When Auto (0) is selected, show the live active bitrate (or AUTO when idle).
    // When a fixed manual quality is selected and the current track is playing a
    // previously cached higher-bitrate copy, show the selected target on the pill
    // so the chosen quality is immediately reflected and explain cache in telemetry.
    const useLiveForPill = Boolean(liveMapped && (state.streamingQuality === 0 || !isCachedAboveTarget));
    const displayBadge = useLiveForPill ? liveMapped.shortBadge : selectedOpt.shortBadge;
    const displayRate = useLiveForPill ? liveMapped.shortRate : selectedOpt.shortRate;
    const visualTier = useLiveForPill ? liveMapped.visualTier : selectedOpt.visualTier;

    if (lastVisualTier !== visualTier) {
      lastVisualTier = visualTier;
      qualityBtn.dataset.tier = visualTier;
    }
    if (lastTierText !== displayBadge) {
      lastTierText = displayBadge;
      qualityBtnTier.textContent = displayBadge;
    }
    if (lastRateText !== displayRate) {
      lastRateText = displayRate;
      qualityBtnRate.textContent = displayRate;
    }
    const rateHidden = !displayRate;
    if (lastRateHidden !== rateHidden) {
      lastRateHidden = rateHidden;
      qualityBtnRate.hidden = rateHidden;
    }

    const selLabel = getQualityOptLabel(selectedOpt);
    const selDesc = getQualityOptDesc(selectedOpt);
    const nextTitle = isCachedAboveTarget && liveMapped
      ? t('qTipCached', { sel: selLabel, live: liveMapped.label })
      : liveMapped
        ? t('qTipLive', { live: liveMapped.label, sel: selLabel })
        : t('qTipFallback', { sel: selLabel });
    if (lastTitle !== nextTitle) {
      lastTitle = nextTitle;
      qualityBtn.title = nextTitle;
    }

    if (!qualityOpen) return;

    const badgeText = useLiveForPill
      ? (liveMapped.shortRate ? `${liveMapped.shortBadge} ${liveMapped.shortRate}` : liveMapped.shortBadge)
      : selectedOpt.badgeText;
    if (qLiveBadge.textContent !== badgeText) qLiveBadge.textContent = badgeText;

    for (const opt of QUALITY_OPTIONS) {
      const row = optionRows.get(opt.value);
      if (!row) continue;
      const supportedByAccount = state.maxSupportedQuality >= opt.minMsq;
      const supportedByFormats = state.supportedFormatValues.size === 0 || state.supportedFormatValues.has(opt.value);
      const isSelected = opt.value === state.streamingQuality;
      row.hidden = !isSelected && !(supportedByAccount && supportedByFormats);
      const pressed = String(isSelected);
      if (row.getAttribute('aria-pressed') !== pressed) {
        row.setAttribute('aria-pressed', pressed);
      }
    }

    let telemetryText;
    if (isCachedAboveTarget && liveMapped) {
      telemetryText = t('qTelCached', { live: liveMapped.label, sel: selLabel, badge: selectedOpt.badgeText });
    } else if (liveMapped) {
      telemetryText = t('qTelLive', { live: liveMapped.label });
      if (trackMaxMapped) {
        telemetryText += t('qTelTrackMax', { max: trackMaxMapped.shortRate || trackMaxMapped.shortBadge });
      }
    } else if (state.apiReady) {
      telemetryText = t('qTelSelected', { sel: selLabel, desc: selDesc });
    } else {
      telemetryText = t('qTelConnecting');
    }
    if (qTelemetry.textContent !== telemetryText) qTelemetry.textContent = telemetryText;

    const noteText =
      state.maxSupportedQuality >= 2
        ? t('qNoteLossless')
        : state.maxSupportedQuality >= 1
          ? t('qNotePremium')
          : t('qNoteFree');
    if (qNote.textContent !== noteText) qNote.textContent = noteText;

    positionQualityPopover();
  }

  applyTempoLanguage();

  function scheduleQualitySync() {
    if (syncFrame || document.hidden) return;
    syncFrame = requestAnimationFrame(syncQualityUi);
  }

  function ensureQualityMounted(bar) {
    if (!document.body) return;
    if (qualityPopover.parentElement !== document.body) {
      document.body.append(qualityPopover);
    }
    if (!bar) {
      if (qualityBtn.isConnected) qualityBtn.remove();
      if (qualityOpen) setQualityOpen(false);
      return;
    }
    if (qualityBtn.isConnected && bar.contains(qualityBtn)) return;

    const volBar = bar.querySelector('[data-testid="volume-bar"]');
    const queueBtn = bar.querySelector('[data-testid="control-button-queue"]');
    const rightContainer =
      (volBar && volBar.parentElement) ||
      (queueBtn && queueBtn.parentElement) ||
      bar.lastElementChild;
    if (!rightContainer) return;
    rightContainer.prepend(qualityBtn);
  }

  qualityBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    setQualityOpen(!qualityOpen);
  });
  qualityPopover.addEventListener('click', (event) => {
    event.stopPropagation();
  });
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (!qualityOpen) return;
      const t = event.target;
      if (t instanceof Node && (qualityPopover.contains(t) || qualityBtn.contains(t))) return;
      setQualityOpen(false);
    },
    true,
  );
  window.addEventListener(
    'keydown',
    (event) => {
      if (qualityOpen && event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setQualityOpen(false);
        qualityBtn.focus();
      }
    },
    true,
  );
  window.addEventListener(
    'resize',
    () => {
      if (qualityOpen) positionQualityPopover();
    },
    { passive: true },
  );

  /* =========================================================================
     Styles: Top-Bar Buttons, Settings Modal, Quality Pill & Animated Player Bar
     ========================================================================= */
  const cssText = `
    /* Keep the player bar compact without PiP and fullscreen controls. */
    :is([data-testid="now-playing-bar"], [data-testid="desktop-next-now-playing-bar"], [data-npb-layer]) :is([data-testid="pip-toggle-button"], [data-testid="fullscreen-mode-button"]) { display: none !important; }
    /* Unified Motion Curves (GPU-composited exponential deceleration & restrained spring) */
    :root {
      --tempo-ease-out: cubic-bezier(0.22, 1, 0.36, 1);
      --tempo-ease-spring: cubic-bezier(0.34, 1.42, 0.64, 1);
      --tempo-ease-smooth: cubic-bezier(0.25, 0.9, 0.3, 1);
    }

    /* Tempo Desktop owns outer window dragging via SpotifyHost; never let embedded
       Spotify's child HWND return HTCAPTION or initiate its own SC_MOVE loop. */
    .body-drag-top,
    #global-nav-bar,
    #global-nav-bar *,
    .Root__top-container,
    .Root__globalNav,
    .Root__top-bar,
    .main-topBar-container,
    .main-topBar-container *,
    [data-testid="top-bar"],
    [data-testid="top-bar"] *,
    header,
    header *,
    .HNrZFkZkSIR_hzxqysWc,
    .HNrZFkZkSIR_hzxqysWc *,
    .WYnZL4DVSStCuw4d66g_ {
      -webkit-app-region: no-drag !important;
      app-region: no-drag !important;
    }
    .body-drag-top {
      pointer-events: none !important;
    }

    /* Tempo top-bar settings button inside Spotify header */
    #tempo-spotify-settings {
      display: inline-grid;
      place-items: center;
      flex: 0 0 44px;
      box-sizing: border-box;
      width: 44px;
      height: 44px;
      margin-inline: 4px;
      padding: 0;
      border: 0;
      border-radius: 50%;
      background: rgba(255, 255, 255, 0.055);
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, 0.075),
        inset 0 1px 0 rgba(255, 255, 255, 0.05);
      cursor: pointer;
      -webkit-app-region: no-drag;
      transition:
        background-color 160ms ease,
        transform 210ms cubic-bezier(0.22, 1, 0.36, 1),
        box-shadow 180ms ease;
    }
    #tempo-spotify-settings:hover {
      background: rgba(255, 255, 255, 0.105);
      transform: scale(1.035);
      box-shadow:
        inset 0 0 0 1px rgba(var(--tempo-sp-accent-rgb), 0.24),
        inset 0 1px 0 rgba(255, 255, 255, 0.085),
        0 4px 14px rgba(0, 0, 0, 0.36);
    }
    #tempo-spotify-settings:active {
      transform: scale(0.95);
      transition-duration: 85ms;
    }
    #tempo-spotify-settings:focus-visible,
    #tempo-spotify-dialog :focus-visible {
      outline: 2px solid var(--tempo-sp-accent);
      outline-offset: 2px;
    }
    #tempo-spotify-settings svg {
      width: 21px;
      height: 21px;
      fill: none;
      stroke: rgba(244, 244, 246, 0.86);
      stroke-width: 1.75;
      stroke-linejoin: round;
      transition: transform 320ms cubic-bezier(0.22, 1, 0.36, 1), stroke 160ms ease;
    }
    #tempo-spotify-settings { margin-inline-end: 0; }
    #tempo-spotify-settings:hover svg { transform: rotate(45deg); stroke: #ffffff; }
    #tempo-spotify-settings[data-floating] {
      position: fixed;
      inset: 10px auto auto 72px;
      z-index: 10000;
    }

    /* Subtle Ambient Top Navigation Bar & Refined Search Pill
       (Matches Tempo's restrained obsidian aesthetic — soft album-tinted wash,
       machined hairline borders, optically aligned 44px controls, zero loud neon.
       Elevated to Spotify's --above-everything-grid-area-z-index with negative
       z-index ambient backdrop so search dropdowns always float cleanly above
       the main content grid without disturbing Spotify's native child positioning.) */
    html:not([data-tempo-anim="off"]) #global-nav-bar {
      position: relative !important;
      z-index: var(--above-everything-grid-area-z-index, 7) !important;
      overflow: visible !important;
      background-color: #070709 !important;
      background-image: none !important;
    }

    .tempo-sp-nav-ambient {
      position: absolute;
      inset: 0;
      z-index: -1;
      overflow: hidden;
      pointer-events: none;
      contain: strict;
    }

    html[data-tempo-anim="off"] .tempo-sp-nav-ambient,
    .tempo-sp-nav-ambient[hidden] {
      display: none !important;
    }

    /* Ultra-faint hairline separating top chrome from content cards */
    .tempo-sp-nav-ambient::after {
      content: '';
      position: absolute;
      inset: auto 0 0 0;
      height: 1px;
      background: linear-gradient(
        90deg,
        transparent 6%,
        rgba(255, 255, 255, 0.035) 26%,
        rgba(var(--tempo-sp-ambient-1-rgb), 0.11) 50%,
        rgba(255, 255, 255, 0.035) 72%,
        transparent calc(100% - 148px)
      );
      pointer-events: none;
    }

    .tempo-sp-nav-ambient-layer {
      position: absolute;
      inset: 0;
      opacity: 0;
      transition: opacity 520ms var(--tempo-ease-out) 45ms;
      pointer-events: none;
    }

    .tempo-sp-nav-ambient-layer[data-active="true"] {
      opacity: 1;
    }

    /* Harmonize Home & Profile circular buttons with Settings (44px smoked obsidian) */
    html:not([data-tempo-anim="off"]) #global-nav-bar [data-testid="home-button"] {
      width: 44px !important;
      height: 44px !important;
      min-inline-size: 44px !important;
      min-block-size: 44px !important;
      background-color: rgba(255, 255, 255, 0.055) !important;
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, 0.075),
        inset 0 1px 0 rgba(255, 255, 255, 0.05) !important;
      transition:
        background-color 160ms ease,
        transform 210ms cubic-bezier(0.22, 1, 0.36, 1),
        box-shadow 180ms ease !important;
    }

    html:not([data-tempo-anim="off"]) #global-nav-bar [data-testid="home-button"]:hover {
      background-color: rgba(255, 255, 255, 0.105) !important;
      transform: scale(1.035) !important;
      box-shadow:
        inset 0 0 0 1px rgba(var(--tempo-sp-accent-rgb), 0.24),
        inset 0 1px 0 rgba(255, 255, 255, 0.085),
        0 4px 14px rgba(0, 0, 0, 0.36) !important;
    }

    html:not([data-tempo-anim="off"]) #global-nav-bar [data-testid="home-button"]:active {
      transform: scale(0.95) !important;
      transition-duration: 85ms !important;
    }

    html:not([data-tempo-anim="off"]) #global-nav-bar [data-testid="user-widget-link"] {
      width: 44px !important;
      height: 44px !important;
      min-inline-size: 44px !important;
      min-block-size: 44px !important;
      background-color: rgba(255, 255, 255, 0.055) !important;
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, 0.08),
        inset 0 1px 0 rgba(255, 255, 255, 0.05) !important;
      transition:
        background-color 160ms ease,
        transform 200ms cubic-bezier(0.22, 1, 0.36, 1),
        box-shadow 180ms ease !important;
    }

    html:not([data-tempo-anim="off"]) #global-nav-bar [data-testid="user-widget-link"]:hover {
      background-color: rgba(255, 255, 255, 0.105) !important;
      transform: scale(1.035) !important;
      box-shadow:
        inset 0 0 0 1px rgba(var(--tempo-sp-accent-rgb), 0.24),
        0 4px 12px rgba(0, 0, 0, 0.34) !important;
    }

    html:not([data-tempo-anim="off"]) #global-nav-bar [data-testid="user-widget-link"]:active {
      transform: scale(0.95) !important;
      transition-duration: 85ms !important;
    }

    /* Hide Spotify's 5/5 onboarding checklist pill next to the profile avatar */
    #global-nav-bar .YTyq5w_iVOrbEx70e2UK,
    #global-nav-bar div:has(> button [style*="--onboarding-circle-percentage"]),
    #global-nav-bar button:has([style*="--onboarding-circle-percentage"]) {
      display: none !important;
    }
    #global-nav-bar .t7ePB190BhFSaw2njvVp,
    #global-nav-bar div:has(> .YTyq5w_iVOrbEx70e2UK):has([data-testid="user-widget-link"]) {
      width: 44px !important;
      height: 44px !important;
      min-width: 44px !important;
      background: transparent !important;
      transition: none !important;
    }
    #global-nav-bar .t7ePB190BhFSaw2njvVp :is(.wC24XGkTzh_Lo2wGuxmZ, div:has(> [data-testid="user-widget-link"])) {
      position: static !important;
    }
    #global-nav-bar .wC24XGkTzh_Lo2wGuxmZ::after {
      display: none !important;
    }

    html:not([data-tempo-anim="off"]) #global-nav-bar :is(
      [data-testid="whats-new-feed-button"],
      [data-testid="friend-activity-button"],
      [data-testid="top-bar-back-button"],
      [data-testid="top-bar-forward-button"]
    ) {
      transition: background-color 150ms ease, color 150ms ease, opacity 150ms ease, transform 160ms var(--tempo-ease-out) !important;
    }

    html:not([data-tempo-anim="off"]) #global-nav-bar :is(
      [data-testid="whats-new-feed-button"],
      [data-testid="friend-activity-button"],
      [data-testid="top-bar-back-button"],
      [data-testid="top-bar-forward-button"]
    ):not(:disabled):active {
      transform: scale(0.92) !important;
      transition-duration: 75ms !important;
    }

    html:not([data-tempo-anim="off"]) #global-nav-bar :is(
      [data-testid="whats-new-feed-button"],
      [data-testid="friend-activity-button"]
    ):hover {
      background-color: rgba(255, 255, 255, 0.075) !important;
      color: #ffffff !important;
    }

    /* Refined Modern Search Pill (Smoked Obsidian + Subtle Directional Ambient Kiss) */
    html:not([data-tempo-anim="off"]) #global-nav-bar form[role="search"] {
      align-items: center;
      min-block-size: 44px;
    }

    html:not([data-tempo-anim="off"]) #global-nav-bar form[role="search"] [data-testid="search-input"] {
      height: 44px !important;
      min-block-size: 44px !important;
      border: 0 !important;
      border-radius: 9999px !important;
      background-color: rgba(16, 16, 20, 0.64) !important;
      background-image:
        radial-gradient(
          ellipse 46% 145% at 7% 50%,
          rgba(var(--tempo-sp-accent-rgb), 0.115) 0%,
          transparent 72%
        ),
        linear-gradient(
          180deg,
          rgba(255, 255, 255, 0.045) 0%,
          rgba(255, 255, 255, 0.015) 100%
        ) !important;
      color: #f4f4f6 !important;
      caret-color: var(--tempo-sp-accent) !important;
      font-size: 13.5px !important;
      font-weight: 450 !important;
      letter-spacing: -0.006em;
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, 0.095),
        inset 0 1px 0 rgba(255, 255, 255, 0.06),
        0 2px 10px rgba(0, 0, 0, 0.28) !important;
      outline: none !important;
      transition:
        background-color 180ms ease,
        box-shadow 190ms ease,
        color 150ms ease !important;
    }

    html:not([data-tempo-anim="off"]) #global-nav-bar form[role="search"] [data-testid="search-input"]::placeholder {
      color: rgba(255, 255, 255, 0.46) !important;
      opacity: 1;
    }

    html:not([data-tempo-anim="off"]) #global-nav-bar form[role="search"]:hover [data-testid="search-input"] {
      background-color: rgba(21, 21, 26, 0.76) !important;
      background-image:
        radial-gradient(
          ellipse 52% 150% at 8% 50%,
          rgba(var(--tempo-sp-accent-rgb), 0.155) 0%,
          transparent 74%
        ),
        linear-gradient(
          180deg,
          rgba(255, 255, 255, 0.06) 0%,
          rgba(255, 255, 255, 0.02) 100%
        ) !important;
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, 0.155),
        inset 0 1px 0 rgba(255, 255, 255, 0.085),
        0 4px 14px rgba(0, 0, 0, 0.34) !important;
    }

    html:not([data-tempo-anim="off"]) #global-nav-bar form[role="search"]:focus-within [data-testid="search-input"] {
      background-color: rgba(14, 14, 18, 0.92) !important;
      background-image:
        radial-gradient(
          ellipse 50% 150% at 7% 50%,
          rgba(var(--tempo-sp-accent-rgb), 0.17) 0%,
          transparent 72%
        ),
        linear-gradient(
          180deg,
          rgba(255, 255, 255, 0.04) 0%,
          transparent 100%
        ) !important;
      box-shadow:
        inset 0 0 0 1px rgba(var(--tempo-sp-accent-rgb), 0.42),
        inset 0 1px 0 rgba(255, 255, 255, 0.075),
        0 0 0 3px rgba(var(--tempo-sp-accent-rgb), 0.085),
        0 8px 24px rgba(0, 0, 0, 0.42) !important;
      outline: none !important;
    }

    /* Search icon, softened Browse divider, Browse & Clear buttons inside search pill */
    html:not([data-tempo-anim="off"]) #global-nav-bar form[role="search"] [data-testid="search-icon"] {
      height: 44px !important;
      min-block-size: 44px !important;
      color: rgba(255, 255, 255, 0.56) !important;
      transition: color 160ms ease !important;
    }

    html:not([data-tempo-anim="off"]) #global-nav-bar form[role="search"]:hover [data-testid="search-icon"] {
      color: rgba(255, 255, 255, 0.86) !important;
    }

    html:not([data-tempo-anim="off"]) #global-nav-bar form[role="search"]:focus-within [data-testid="search-icon"] {
      color: var(--tempo-sp-accent) !important;
    }

    html:not([data-tempo-anim="off"]) #global-nav-bar form[role="search"] [data-tempo-browse-wrap="true"] {
      border-inline-start-color: rgba(255, 255, 255, 0.11) !important;
      border-left-color: rgba(255, 255, 255, 0.11) !important;
    }

    html:not([data-tempo-anim="off"]) #global-nav-bar form[role="search"] :is(
      [data-testid="browse-button"],
      [data-testid="clear-button"]
    ) {
      color: rgba(255, 255, 255, 0.58) !important;
      transition: color 150ms ease, background-color 150ms ease, transform 150ms ease !important;
    }

    html:not([data-tempo-anim="off"]) #global-nav-bar form[role="search"] :is(
      [data-testid="browse-button"],
      [data-testid="clear-button"]
    ):hover {
      color: #ffffff !important;
      transform: scale(1.05);
    }

    /* Keep the previous page behind artist and album openings from search. */
    [data-tempo-search-zoom] {
      will-change: transform, opacity;
      overflow: hidden;
      border-radius: 8px;
    }
    html[data-tempo-crossfade] { view-transition-name: none; }
    [data-tempo-scene] { view-transition-name: tempo-scene; }
    html[data-tempo-crossfade]::view-transition,
    html[data-tempo-crossfade]::view-transition-group(tempo-scene),
    html[data-tempo-crossfade]::view-transition-image-pair(tempo-scene),
    html[data-tempo-crossfade]::view-transition-old(tempo-scene) {
      pointer-events: none;
      animation: none;
      mix-blend-mode: normal;
    }
    html[data-tempo-crossfade]::view-transition-old(tempo-scene) {
      animation: tempo-scene-hold 1400ms linear both;
    }

    @keyframes tempo-scene-hold { from, to { opacity: 1; } }

    /* Buttery-smooth GPU fullscreen Lyrics / Cinema transition stage.
       Replaces Spotify's 15-layer cinema-npv View Transition with pure
       compositor-thread WAAPI transform/opacity compositing (zero 180Hz jank). */
    html[data-tempo-cinema-anim] :is(
      .yQCyOSVcMCen_NJKPHB6,
      .R1kU6b2KxZc8FWfbYf3m,
      .XvuTwlgQRqJ5NnVLN9ZH,
      .Ho539Cb0LwVdYEIDfHCW,
      .hWhY_hHpdvPpf3Z7K9ju,
      .gLQcUF0SFsNfYVPkrZkQ::before
    ) {
      view-transition-name: none !important;
    }
    html[data-tempo-cinema-anim] :is(.yQCyOSVcMCen_NJKPHB6, .R1kU6b2KxZc8FWfbYf3m) {
      transform: none !important;
    }
    html[data-tempo-cinema-anim="enter"] :is(.yQCyOSVcMCen_NJKPHB6, .R1kU6b2KxZc8FWfbYf3m) {
      pointer-events: none !important;
    }
    html[data-tempo-cinema-anim] .WDGCR4wjBcw7jSoDr1ei {
      outline-color: transparent !important;
    }
    .tempo-lyrics-stage {
      position: fixed;
      z-index: 9990;
      pointer-events: none;
      overflow: hidden;
      border-radius: 8px;
      contain: strict;
    }
    .tempo-lyrics-scrim {
      position: absolute;
      inset: 0;
      background: #06070a;
      opacity: 0;
      will-change: opacity;
    }
    .tempo-lyrics-morph {
      position: absolute;
      inset: 0;
      border-radius: 14px;
      overflow: hidden;
      transform-origin: 50% 50%;
      will-change: transform, opacity;
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, 0.13),
        0 24px 64px rgba(0, 0, 0, 0.54);
    }
    .tempo-lyrics-morph-tint {
      position: absolute;
      inset: 0;
      opacity: 0;
      will-change: opacity;
    }
    .tempo-lyrics-morph-sheen {
      position: absolute;
      inset: 0;
      background:
        radial-gradient(ellipse 85% 48% at 50% 0%, rgba(255, 255, 255, 0.12) 0%, transparent 66%),
        linear-gradient(180deg, rgba(255, 255, 255, 0.06) 0%, transparent 34%);
      pointer-events: none;
    }

    html[data-tempo-dismiss-search] :is(#search-dropdown, [data-testid="search-dropdown"],
      #recent-searches-dropdown, [data-testid="recent-searches-dropdown"],
      #recent-searches-dropdown-traits, [data-testid="recent-searches-dropdown-traits"],
      #global-nav-bar [role="listbox"]), [data-tempo-dismiss-list] {
      visibility: hidden !important;
      pointer-events: none !important;
      transition: none !important;
      animation: none !important;
    }

    /* One GPU-isolated surface for the search popup even when it contains a nested listbox.
       Opaque obsidian base + compositor layer promotion avoids re-blending 4K content behind
       the popup on every row hover, and inheriting transparent Encore hover vars kills
       Spotify's delayed [data-hovered] highlight at O(1) cost without [class*=...] scans. */
    html:not([data-tempo-anim="off"]) :is(
      #search-dropdown, [data-testid="search-dropdown"],
      #recent-searches-dropdown, [data-testid="recent-searches-dropdown"],
      #recent-searches-dropdown-traits, [data-testid="recent-searches-dropdown-traits"],
      #global-nav-bar [role="listbox"]
    ):not(:is(#search-dropdown, [data-testid="search-dropdown"],
      #recent-searches-dropdown, [data-testid="recent-searches-dropdown"],
      #recent-searches-dropdown-traits, [data-testid="recent-searches-dropdown-traits"],
      #global-nav-bar [role="listbox"]) *) {
      --encore-list-row-bg: transparent !important;
      --list-row-hover-bg: transparent !important;
      --encore-list-row-hover-bg: transparent !important;
      --encore-container-hover-bg: transparent !important;
      --background-elevated-highlight: transparent !important;
      --background-highlight: transparent !important;
      --background-tinted-highlight: transparent !important;
      --box-hover-background-color: transparent !important;
      /* Spotify's outer shell otherwise stays 398px high even when its
         scrolling child grows to 590px on taller screens. */
      height: auto !important;
      overflow: hidden;
      border-radius: 19px !important;
      border: 1px solid rgba(255,255,255,.115) !important;
      background-color: #111216 !important;
      background-image: radial-gradient(ellipse 95% 210px at 10% 0,
        rgba(var(--tempo-sp-ambient-1-rgb, 138,178,188), .115), transparent 82%) !important;
      backdrop-filter: none !important;
      contain: layout style paint;
      transform: translate3d(0, 0, 0);
      box-shadow: inset 0 1px 0 rgba(255,255,255,.05), 0 16px 36px rgba(0,0,0,.55) !important;
      scrollbar-width: thin;
      scrollbar-color: rgba(255,255,255,.25) transparent;
      transition: none !important;
      transform-origin: top center;
      animation: tempo-search-open 150ms cubic-bezier(.16,1,.3,1) backwards;
    }

    @keyframes tempo-search-open {
      from { opacity: 0; transform: translate3d(0, -6px, 0) scale(.988); }
      to { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
    }

    html:not([data-tempo-anim="off"]) :is(#search-dropdown, [data-testid="search-dropdown"],
      #recent-searches-dropdown, [data-testid="recent-searches-dropdown"],
      #recent-searches-dropdown-traits, [data-testid="recent-searches-dropdown-traits"]) :is([role="listbox"], [role="menu"]) {
      animation: none !important;
      background: transparent !important;
      box-shadow: none !important;
      scrollbar-width: thin;
      scrollbar-color: rgba(255,255,255,.25) transparent;
    }
    html:not([data-tempo-anim="off"]) :is(#search-dropdown, [data-testid="search-dropdown"],
      #recent-searches-dropdown, [data-testid="recent-searches-dropdown"],
      #recent-searches-dropdown-traits, [data-testid="recent-searches-dropdown-traits"]) > div:not([data-encore-id="listRow"], [data-tempo-search-row="1"]) {
      background-color: transparent !important;
      box-shadow: none !important;
    }

    @media (prefers-reduced-motion: no-preference) {
      html:not([data-tempo-anim="off"]) [data-tempo-search-track="static"] { position: relative; }
      html:not([data-tempo-anim="off"]) [data-tempo-search-track] { isolation: isolate; }
      /* Keyboard-only sliding pill (GPU 3D transform; never active during mouse hover). */
      html:not([data-tempo-anim="off"]) [data-tempo-search-track]::before {
        content: '';
        position: absolute;
        z-index: 1;
        pointer-events: none;
        top: 0;
        left: var(--tempo-hit-x, 0px);
        width: var(--tempo-hit-w, 0px);
        height: var(--tempo-hit-h, 0px);
        border-radius: 12px;
        background-color: color-mix(in srgb, rgb(var(--tempo-sp-ambient-1-rgb, 151,213,201)) 13%, rgba(255,255,255,.08));
        box-shadow: inset 0 0 0 1px rgba(255,255,255,.065);
        transform: translate3d(0, var(--tempo-hit-y, 0px), 0);
        will-change: transform, opacity;
        opacity: 0;
        transition: opacity 65ms ease-out;
      }
      html:not([data-tempo-anim="off"]) [data-tempo-search-hit]::before { opacity: 1; }
      html:not([data-tempo-anim="off"]) [data-tempo-search-hit="move"]::before {
        transition: transform 65ms cubic-bezier(.16,1,.3,1), opacity 50ms ease-out;
      }
      /* Fast O(1) row hover inside search popups: zero universal * :not(), zero [class*=...],
         killing LegacyBox ::after avoids delayed inset layers, and flat tinted fill avoids
         gradient rasterization on every mouse crossing. */
      html:not([data-tempo-anim="off"]) :is(
        #search-dropdown, [data-testid="search-dropdown"],
        #recent-searches-dropdown, [data-testid="recent-searches-dropdown"],
        #recent-searches-dropdown-traits, [data-testid="recent-searches-dropdown-traits"],
        #global-nav-bar [role="listbox"]
      ) :is([role="option"], [role="row"], [role="listitem"], [data-encore-id="listRow"], [data-encore-id="listBoxRow"], [data-encore-id="gridListRow"], [data-encore-id="box"], li, [data-testid="tracklist-row"], [role="menuitem"]) {
        background-color: transparent !important;
        background-image: none !important;
        transition: none !important;
      }
      html:not([data-tempo-anim="off"]) :is(
        #search-dropdown, [data-testid="search-dropdown"],
        #recent-searches-dropdown, [data-testid="recent-searches-dropdown"],
        #recent-searches-dropdown-traits, [data-testid="recent-searches-dropdown-traits"],
        #global-nav-bar [role="listbox"]
      ) :is([data-tempo-search-row="1"], [data-encore-id="box"], [data-encore-id="listRow"])::after {
        content: none !important;
        display: none !important;
        background-color: transparent !important;
        transition: none !important;
        inset: 0 !important;
      }
      html:not([data-tempo-anim="off"]) [data-tempo-search-row="1"] {
        contain: style;
        border-radius: 12px !important;
        transition: none !important;
        cursor: pointer;
      }
      html:not([data-tempo-anim="off"]) :is(
        #search-dropdown, [data-testid="search-dropdown"],
        #recent-searches-dropdown, [data-testid="recent-searches-dropdown"],
        #recent-searches-dropdown-traits, [data-testid="recent-searches-dropdown-traits"],
        #global-nav-bar [role="listbox"]
      ) [data-tempo-search-row="1"]:hover,
      html:not([data-tempo-anim="off"]) :is(
        #search-dropdown, [data-testid="search-dropdown"],
        #recent-searches-dropdown, [data-testid="recent-searches-dropdown"],
        #recent-searches-dropdown-traits, [data-testid="recent-searches-dropdown-traits"],
        #global-nav-bar [role="listbox"]
      ):not([data-tempo-search-bound="1"]) :is(
        :is(ul, [role="listbox"], [role="list"]) > :is(li, [role="option"], [role="row"], [role="listitem"]),
        [data-encore-id="listRow"], [data-encore-id="listBoxRow"], [data-encore-id="gridListRow"]
      ):not([data-tempo-search-row="1"]):hover {
        opacity: 1 !important;
        transition: none !important;
        border-radius: 12px !important;
        background-color: color-mix(in srgb, rgb(var(--tempo-sp-ambient-1-rgb, 151,213,201)) 13%, rgba(255,255,255,.08)) !important;
        box-shadow: inset 0 0 0 1px rgba(255,255,255,.065) !important;
      }
      html:not([data-tempo-anim="off"]) :is(
        #search-dropdown, [data-testid="search-dropdown"],
        #recent-searches-dropdown, [data-testid="recent-searches-dropdown"],
        #recent-searches-dropdown-traits, [data-testid="recent-searches-dropdown-traits"],
        #global-nav-bar [role="listbox"]
      )[data-tempo-search-hit] [data-tempo-search-row="1"]:hover,
      html:not([data-tempo-anim="off"]) :is(
        #search-dropdown, [data-testid="search-dropdown"],
        #recent-searches-dropdown, [data-testid="recent-searches-dropdown"],
        #recent-searches-dropdown-traits, [data-testid="recent-searches-dropdown-traits"],
        #global-nav-bar [role="listbox"]
      ) [data-tempo-search-hit] [data-tempo-search-row="1"]:hover {
        background-color: transparent !important;
        box-shadow: none !important;
      }
    }

    /* Refined Modern Queue Sidebar (Fronta / Nedávno přehrávané)
       (Deep obsidian panel with quiet top album-color ambient wash,
       harmonized active tab indicator, editorial section headers,
       subtle Now Playing spotlight card, airy upcoming track rows — zero AI neon;
       keyed via [data-tempo-panel="queue"] to avoid expensive subtree :has() recalcs) */
    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="queue"] {
      position: relative !important;
      isolation: isolate;
      contain: layout style;
      overflow: hidden !important;
      border-radius: 12px !important;
      background-color: #0d0d10 !important;
      background-image: none !important;
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, 0.048),
        inset 0 1px 0 rgba(255, 255, 255, 0.065) !important;
    }

    .tempo-sp-queue-ambient {
      position: absolute;
      inset: 0;
      z-index: -1;
      border-radius: inherit;
      overflow: hidden;
      pointer-events: none;
      contain: strict;
    }

    html[data-tempo-anim="off"] .tempo-sp-queue-ambient,
    .tempo-sp-queue-ambient[hidden] {
      display: none !important;
    }

    .tempo-sp-queue-ambient::after {
      content: '';
      position: absolute;
      inset: 0 0 auto 0;
      height: 1px;
      background: linear-gradient(
        90deg,
        rgba(var(--tempo-sp-ambient-1-rgb), 0.34) 0%,
        rgba(var(--tempo-sp-ambient-2-rgb), 0.18) 52%,
        rgba(255, 255, 255, 0.04) 100%
      );
      pointer-events: none;
    }

    .tempo-sp-queue-ambient-layer {
      position: absolute;
      inset: 0;
      opacity: 0;
      transition: opacity 520ms var(--tempo-ease-out) 25ms;
      pointer-events: none;
    }

    .tempo-sp-queue-ambient-layer[data-active="true"] {
      opacity: 1;
    }

    /* Let ambient wash breathe cleanly behind the Queue header and scroll area */
    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="queue"] > div:not(.tempo-sp-queue-ambient),
    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="queue"] > div:not(.tempo-sp-queue-ambient) > div:first-child {
      background-color: transparent !important;
      background-image: none !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="queue"] > div:not(.tempo-sp-queue-ambient) > div:first-child {
      border-bottom: 1px solid rgba(255, 255, 255, 0.06);
    }

    /* Smooth GPU-composited entrance when opening or switching right sidebar (Queue <-> NPV) */
    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel-enter="a"] > div:not(.tempo-sp-queue-ambient) {
      animation: tempo-sp-panel-in-a 160ms var(--tempo-ease-out) both;
    }
    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel-enter="b"] > div:not(.tempo-sp-queue-ambient) {
      animation: tempo-sp-panel-in-b 160ms var(--tempo-ease-out) both;
    }
    @keyframes tempo-sp-panel-in-a {
      0% { opacity: 0.55; transform: translate3d(10px, 0, 0); }
      100% { opacity: 1; transform: translate3d(0, 0, 0); }
    }
    @keyframes tempo-sp-panel-in-b {
      0% { opacity: 0.55; transform: translate3d(10px, 0, 0); }
      100% { opacity: 1; transform: translate3d(0, 0, 0); }
    }

    /* Directional tab-panel choreography inside Queue (Fronta <- / -> Nedávno přehrávané) */
    html:not([data-tempo-anim="off"]) #queue-panel {
      animation: tempo-sp-tab-from-left 150ms var(--tempo-ease-out) both;
    }
    html:not([data-tempo-anim="off"]) #history-panel {
      animation: tempo-sp-tab-from-right 150ms var(--tempo-ease-out) both;
    }
    @keyframes tempo-sp-tab-from-left {
      0% { opacity: 0.5; transform: translate3d(-7px, 0, 0); }
      100% { opacity: 1; transform: translate3d(0, 0, 0); }
    }
    @keyframes tempo-sp-tab-from-right {
      0% { opacity: 0.5; transform: translate3d(7px, 0, 0); }
      100% { opacity: 1; transform: translate3d(0, 0, 0); }
    }

    /* Tabs (Fronta / Nedávno přehrávané) + Close button */
    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id :is(#queue-tab, #history-tab) {
      font-size: 13.5px !important;
      font-weight: 600 !important;
      letter-spacing: -0.01em !important;
      color: rgba(255, 255, 255, 0.5) !important;
      transition: color 150ms ease !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id :is(#queue-tab, #history-tab):hover {
      color: rgba(255, 255, 255, 0.86) !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id :is(#queue-tab, #history-tab)[aria-selected="true"] {
      color: #f5f5f7 !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id :is(#queue-tab, #history-tab)[aria-selected="true"]::before {
      background-color: var(--tempo-sp-accent) !important;
      border-radius: 9999px !important;
      height: 2px !important;
      transform-origin: center;
      animation: tempo-sp-tab-bar-in 210ms var(--tempo-ease-out) both;
    }
    @keyframes tempo-sp-tab-bar-in {
      0% { opacity: 0.4; transform: scaleX(0.45); }
      100% { opacity: 1; transform: scaleX(1); }
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="queue"] [data-testid="PanelHeader_CloseButton"] {
      color: rgba(255, 255, 255, 0.56) !important;
      transition: background-color 150ms ease, color 150ms ease, transform 160ms ease !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="queue"] [data-testid="PanelHeader_CloseButton"]:hover {
      background-color: rgba(255, 255, 255, 0.085) !important;
      color: #ffffff !important;
    }

    /* Editorial section labels (PRÁVĚ HRAJE / DALŠÍ V POŘADÍ) */
    html:not([data-tempo-anim="off"]) #queue-panel h2[data-encore-id="text"],
    html:not([data-tempo-anim="off"]) #history-panel h2[data-encore-id="text"] {
      font-size: 11px !important;
      font-weight: 650 !important;
      letter-spacing: 0.06em !important;
      text-transform: uppercase !important;
      color: rgba(255, 255, 255, 0.46) !important;
    }

    /* Clear-queue / secondary section action buttons inside Queue */
    html:not([data-tempo-anim="off"]) #queue-panel button[data-tempo-q-action="true"] {
      padding: 4px 10px !important;
      border: 1px solid rgba(255, 255, 255, 0.09) !important;
      border-radius: 9999px !important;
      background-color: rgba(255, 255, 255, 0.045) !important;
      color: rgba(255, 255, 255, 0.72) !important;
      font-size: 11.5px !important;
      font-weight: 550 !important;
      transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease, transform 140ms var(--tempo-ease-out) !important;
    }

    html:not([data-tempo-anim="off"]) #queue-panel button[data-tempo-q-action="true"]:hover {
      background-color: rgba(255, 255, 255, 0.1) !important;
      border-color: rgba(255, 255, 255, 0.16) !important;
      color: #ffffff !important;
    }

    html:not([data-tempo-anim="off"]) #queue-panel button[data-tempo-q-action="true"]:active {
      transform: scale(0.96);
    }

    /* Hero Now-Playing card (first section inside #queue-panel) */
    html:not([data-tempo-anim="off"]) #queue-panel > div > div:first-child [data-encore-id="listRow"] {
      border-radius: 12px !important;
      background-color: rgba(255, 255, 255, 0.042) !important;
      background-image:
        radial-gradient(
          ellipse 76% 175% at 8% 50%,
          rgba(var(--tempo-sp-ambient-1-rgb), 0.19) 0%,
          rgba(var(--tempo-sp-ambient-1-rgb), 0.05) 48%,
          transparent 76%
        ),
        linear-gradient(
          180deg,
          rgba(255, 255, 255, 0.03) 0%,
          transparent 100%
        ) !important;
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, 0.08),
        inset 0 1px 0 rgba(255, 255, 255, 0.095),
        0 6px 18px rgba(0, 0, 0, 0.30) !important;
      transition: background-color 160ms ease, box-shadow 180ms ease, transform 160ms var(--tempo-ease-out) !important;
    }

    html:not([data-tempo-anim="off"]) #queue-panel > div > div:first-child [data-encore-id="listRow"]:hover {
      background-color: rgba(255, 255, 255, 0.068) !important;
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, 0.125),
        inset 0 1px 0 rgba(255, 255, 255, 0.12),
        0 8px 22px rgba(0, 0, 0, 0.36) !important;
    }

    html:not([data-tempo-anim="off"]) #queue-panel > div > div:first-child [data-encore-id="listRow"][data-tempo-q-pulse="a"] {
      animation: tempo-sp-q-hero-a 260ms var(--tempo-ease-out) both;
    }
    html:not([data-tempo-anim="off"]) #queue-panel > div > div:first-child [data-encore-id="listRow"][data-tempo-q-pulse="b"] {
      animation: tempo-sp-q-hero-b 260ms var(--tempo-ease-out) both;
    }
    @keyframes tempo-sp-q-hero-a {
      0% { opacity: 0.65; transform: translate3d(0, 4px, 0) scale(0.99); }
      100% { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
    }
    @keyframes tempo-sp-q-hero-b {
      0% { opacity: 0.65; transform: translate3d(0, 4px, 0) scale(0.99); }
      100% { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
    }

    html:not([data-tempo-anim="off"]) #queue-panel > div > div:first-child [id^="listrow-title-"],
    html:not([data-tempo-anim="off"]) #queue-panel > div > div:first-child [id^="listrow-title-"] * {
      color: var(--tempo-sp-accent) !important;
      font-weight: 600 !important;
      letter-spacing: -0.01em;
    }

    /* Upcoming & Recently Played rows — calm, airy, tactile press */
    html:not([data-tempo-anim="off"]) #queue-panel > div > div:not(:first-child) [data-encore-id="listRow"],
    html:not([data-tempo-anim="off"]) #history-panel [data-encore-id="listRow"] {
      border-radius: 10px !important;
      transition: background-color 140ms ease, box-shadow 150ms ease, transform 140ms var(--tempo-ease-out) !important;
    }

    html:not([data-tempo-anim="off"]) #queue-panel > div > div:not(:first-child) [data-encore-id="listRow"]:hover,
    html:not([data-tempo-anim="off"]) #history-panel [data-encore-id="listRow"]:hover {
      background-color: rgba(255, 255, 255, 0.052) !important;
      box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.048) !important;
    }

    html:not([data-tempo-anim="off"]) #queue-panel > div > div:not(:first-child) [data-encore-id="listRow"]:active,
    html:not([data-tempo-anim="off"]) #history-panel [data-encore-id="listRow"]:active {
      transform: scale(0.992);
      transition-duration: 75ms !important;
    }

    /* Crisp artwork & hover-overlay rounding across Queue & History */
    html:not([data-tempo-anim="off"]) :is(#queue-panel, #history-panel) [data-encore-id="listRow"] [data-tempo-art-wrap] {
      border-radius: 7px !important;
      overflow: hidden !important;
    }

    html:not([data-tempo-anim="off"]) :is(#queue-panel, #history-panel) [data-encore-id="listRow"] [data-tempo-art-wrap="outer"] {
      box-shadow: 0 3px 10px rgba(0, 0, 0, 0.42);
    }

    html:not([data-tempo-anim="off"]) :is(#queue-panel, #history-panel) [data-encore-id="listRow"] img {
      border-radius: 7px !important;
      transition: transform 180ms var(--tempo-ease-out) !important;
    }

    html:not([data-tempo-anim="off"]) :is(#queue-panel, #history-panel) [data-encore-id="listRow"]:hover img {
      transform: scale(1.035);
    }

    html:not([data-tempo-anim="off"]) :is(#queue-panel, #history-panel) [id^="listrow-title-"] {
      color: #f2f2f5;
      font-size: 14px;
      font-weight: 500;
      letter-spacing: -0.008em;
    }

    /* Thin refined scrollbar inside Queue & Now Playing View panels */
    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel] .os-scrollbar-vertical {
      width: 6px !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel] .os-scrollbar-handle {
      background-color: rgba(255, 255, 255, 0.14) !important;
      border-radius: 9999px !important;
      transition: background-color 150ms ease !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel] .os-scrollbar-handle:hover {
      background-color: rgba(255, 255, 255, 0.28) !important;
    }

    #Desktop_PanelContainer_Id[data-tempo-now] {
      position: relative !important;
      min-height: 0;
    }
    #Desktop_PanelContainer_Id[data-tempo-now="tempo"] {
      overflow: hidden !important;
      border-radius: 12px !important;
      background:
        radial-gradient(
          ellipse 118% 36% at 22% 0%,
          rgba(var(--tempo-sp-ambient-1-rgb, 151, 213, 201), 0.24) 0%,
          rgba(var(--tempo-sp-ambient-1-rgb, 151, 213, 201), 0.08) 44%,
          transparent 76%
        ),
        radial-gradient(
          ellipse 84% 26% at 86% 6%,
          rgba(var(--tempo-sp-ambient-2-rgb, 108, 122, 137), 0.12) 0%,
          transparent 72%
        ),
        #0d0d10 !important;
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, 0.048),
        inset 0 1px 0 rgba(255, 255, 255, 0.065) !important;
      container-type: size;
    }
    #Desktop_PanelContainer_Id[data-tempo-now="tempo"]::after {
      content: '';
      position: absolute;
      inset: 0 0 auto 0;
      height: 1px;
      z-index: 8;
      background: linear-gradient(
        90deg,
        rgba(var(--tempo-sp-ambient-1-rgb, 151, 213, 201), 0.38) 0%,
        rgba(var(--tempo-sp-ambient-2-rgb, 108, 122, 137), 0.20) 54%,
        rgba(255, 255, 255, 0.04) 100%
      );
      pointer-events: none;
    }
    #Desktop_PanelContainer_Id[data-tempo-now="tempo"] > :not(.tempo-now) {
      position: absolute !important;
      inset: 0 !important;
      z-index: 0 !important;
      pointer-events: none !important;
      user-select: none !important;
      overflow: hidden !important;
      contain: strict !important;
    }
    #Desktop_PanelContainer_Id[data-tempo-now="tempo"] > :not(.tempo-now) :is(
      section,
      [data-testid="npv-artist-bio-button"],
      [data-testid="carousel-scroller"],
      [data-testid="lyrics-npv-section"],
      .os-scrollbar,
      [data-npv-root] > div:first-child
    ) {
      display: none !important;
    }
    #Desktop_PanelContainer_Id[data-tempo-now="spotify"] {
      box-sizing: border-box;
      padding-bottom: 44px !important;
    }
    #Desktop_PanelContainer_Id .tempo-now-back {
      position: absolute;
      bottom: 8px;
      left: 12px;
      z-index: 10;
      padding: 7px 14px;
      border: 1px solid rgba(255, 255, 255, 0.16);
      border-radius: 9999px;
      background: rgba(18, 19, 24, 0.92);
      color: #f4f5f8;
      font: 600 12.5px/1 "SpotifyMixUI", "Segoe UI", system-ui, sans-serif;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.48), inset 0 1px 0 rgba(255, 255, 255, 0.09);
      cursor: pointer;
      transition: background-color 150ms ease, border-color 150ms ease, transform 140ms var(--tempo-ease-out);
    }
    #Desktop_PanelContainer_Id .tempo-now-back:hover {
      background: rgba(32, 34, 42, 0.96);
      border-color: rgba(255, 255, 255, 0.28);
      color: #ffffff;
    }
    #Desktop_PanelContainer_Id .tempo-now-back:active {
      transform: scale(0.97);
    }

    .tempo-now {
      position: absolute;
      inset: 0;
      z-index: 2;
      box-sizing: border-box;
      overflow: hidden;
      contain: strict;
      color: #f5f6f9;
      font: 400 13.5px/1.4 "SpotifyMixUI", "Segoe UI", system-ui, sans-serif;
      background: transparent;
    }
    .tempo-now::before {
      content: '';
      position: absolute;
      inset: 0;
      z-index: 0;
      pointer-events: none;
      background:
        radial-gradient(
          ellipse 118% 36% at 22% 0%,
          rgba(var(--tempo-sp-ambient-1-rgb, 151, 213, 201), 0.24) 0%,
          rgba(var(--tempo-sp-ambient-1-rgb, 151, 213, 201), 0.08) 44%,
          transparent 76%
        ),
        radial-gradient(
          ellipse 84% 26% at 86% 6%,
          rgba(var(--tempo-sp-ambient-2-rgb, 108, 122, 137), 0.12) 0%,
          transparent 72%
        ),
        #0d0d10;
    }
    .tempo-now .tn-scroll {
      position: absolute;
      inset: 0;
      z-index: 1;
      overflow-y: auto;
      overflow-x: hidden;
      overscroll-behavior: contain;
      background: transparent;
      will-change: scroll-position;
      contain: layout style paint;
      scrollbar-width: thin;
      scrollbar-color: rgba(255, 255, 255, 0.16) transparent;
    }
    .tempo-now .tn-scroll::-webkit-scrollbar {
      width: 6px;
    }
    .tempo-now .tn-scroll::-webkit-scrollbar-track {
      background: transparent;
    }
    .tempo-now .tn-scroll::-webkit-scrollbar-thumb {
      background: rgba(255, 255, 255, 0.14);
      border-radius: 9999px;
    }
    .tempo-now .tn-scroll::-webkit-scrollbar-thumb:hover {
      background: rgba(255, 255, 255, 0.28);
    }
    .tempo-now [hidden] {
      display: none !important;
    }
    .tempo-now button {
      box-sizing: border-box;
      font: inherit;
      color: inherit;
      background: transparent;
      border: 0;
      padding: 0;
      margin: 0;
      cursor: pointer;
    }
    .tempo-now button:disabled {
      opacity: 0.4;
      cursor: default;
    }
    .tempo-now button:focus-visible,
    .tempo-now-back:focus-visible {
      outline: 2px solid var(--tempo-ink, var(--tempo-sp-accent, #ffffff));
      outline-offset: 2px;
    }

    /* Floating Top Header over full-bleed hero (GPU scroll-driven veil — zero JS scroll jank) */
    .tempo-now .tn-header {
      position: absolute;
      inset: 0 0 auto 0;
      z-index: 8;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 13px 16px 11px;
      background: transparent;
      pointer-events: none;
    }
    .tempo-now .tn-header > * {
      pointer-events: auto;
    }
    .tempo-now .tn-header::before {
      content: '';
      position: absolute;
      inset: 0;
      z-index: -1;
      background: rgba(13, 13, 16, 0.94);
      border-bottom: 1px solid rgba(255, 255, 255, 0.08);
      opacity: 0;
      pointer-events: none;
    }
    @keyframes tempo-now-hdr-veil {
      from { opacity: 0; }
      to { opacity: 1; }
    }
    @supports (timeline-scope: --tempo-now-scroll) and (animation-range: 120px 240px) {
      .tempo-now {
        timeline-scope: --tempo-now-scroll;
      }
      .tempo-now .tn-scroll {
        scroll-timeline: --tempo-now-scroll block;
      }
      .tempo-now .tn-header::before {
        will-change: opacity;
        animation: tempo-now-hdr-veil linear both;
        animation-timeline: --tempo-now-scroll;
        animation-range: 120px 240px;
      }
    }
    .tempo-now .tn-context {
      min-width: 0;
      flex: 1 1 auto;
      text-align: left;
      font: 750 15px/1.25 "SpotifyMixUITitleVariable", "SpotifyMixUI", "Segoe UI", system-ui, sans-serif;
      letter-spacing: -0.016em;
      color: #ffffff;
      text-shadow: 0 1px 8px rgba(0, 0, 0, 0.72);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      cursor: default;
    }
    .tempo-now .tn-context.is-link {
      cursor: pointer;
    }
    .tempo-now .tn-context.is-link:hover {
      text-decoration: underline;
      text-underline-offset: 3px;
      color: #ffffff;
    }
    .tempo-now .tn-header-actions {
      display: flex;
      align-items: center;
      gap: 5px;
      flex: none;
    }
    .tempo-now .tn-native {
      padding: 5px 10px;
      border-radius: 9999px;
      border: 1px solid rgba(255, 255, 255, 0.16);
      background: rgba(11, 12, 16, 0.62);
      color: rgba(246, 247, 250, 0.92);
      font-size: 11.5px;
      font-weight: 600;
      letter-spacing: -0.005em;
      transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease, transform 140ms var(--tempo-ease-out);
    }
    .tempo-now .tn-native:hover {
      background: rgba(22, 24, 30, 0.88);
      border-color: rgba(255, 255, 255, 0.3);
      color: #ffffff;
    }
    .tempo-now .tn-native:active {
      transform: scale(0.96);
    }
    .tempo-now .tn-close {
      display: grid;
      place-items: center;
      width: 28px;
      height: 28px;
      border-radius: 9999px;
      background: rgba(11, 12, 16, 0.52);
      color: rgba(255, 255, 255, 0.82);
      transition: background-color 150ms ease, color 150ms ease;
    }
    .tempo-now .tn-close:hover {
      background: rgba(24, 26, 33, 0.86);
      color: #ffffff;
    }
    .tempo-now .tn-close svg {
      width: 15px;
      height: 15px;
      fill: currentColor;
    }

    /* Main Scroll Body */
    .tempo-now .tn-body {
      display: flex;
      flex-direction: column;
      padding: 0 0 22px;
    }

    /* Full-Bleed Edge-to-Edge Immersive Hero */
    .tempo-now .tn-hero {
      position: relative;
      width: 100%;
      aspect-ratio: 4 / 4.75;
      min-height: 356px;
      max-height: 495px;
      overflow: hidden;
      background: #121318;
    }
    .tempo-now .tn-art {
      position: absolute;
      inset: 0;
      display: grid;
      place-items: center;
      overflow: hidden;
      background: #121318;
    }
    .tempo-now .tn-art-fallback {
      font-size: 54px;
      color: rgba(255, 255, 255, 0.22);
      user-select: none;
    }
    .tempo-now .tn-art img,
    .tempo-now .tn-art video,
    .tempo-now .tn-art canvas {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: cover;
      object-position: center 42%;
    }
    .tempo-now .tn-art-prev {
      z-index: 2;
      pointer-events: none;
      transition: opacity 250ms ease-out;
    }
    .tempo-now .tn-art-img {
      z-index: 1;
    }
    .tempo-now .tn-canvas-img,
    .tempo-now .tn-canvas-video,
    .tempo-now .tn-canvas-mirror {
      z-index: 2;
      object-position: center center;
      pointer-events: none;
      opacity: 0;
      transition: opacity 260ms ease-out;
    }
    .tempo-now .tn-canvas-img.is-ready,
    .tempo-now .tn-canvas-video.is-ready,
    .tempo-now .tn-canvas-mirror.is-ready {
      opacity: 1;
    }
    /* Seamless top vignette + deep bottom melt into obsidian card canvas */
    .tempo-now .tn-art::after {
      content: '';
      position: absolute;
      inset: 0;
      z-index: 3;
      background: linear-gradient(
        180deg,
        rgba(9, 10, 14, 0.62) 0%,
        rgba(9, 10, 14, 0.14) 22%,
        transparent 44%,
        rgba(13, 13, 16, 0.34) 66%,
        rgba(13, 13, 16, 0.86) 86%,
        #0d0d10 100%
      );
      pointer-events: none;
    }
    .tempo-now .tn-hero-overlay {
      position: absolute;
      inset: auto 0 0 0;
      z-index: 4;
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 0 16px 14px;
    }

    /* Live Music Video Stage inside rewritten panel */
    .tempo-now.is-video-mode .tn-hero {
      aspect-ratio: auto;
      min-height: 0;
      max-height: none;
      padding-top: 52px;
      background: transparent;
      overflow: visible;
    }
    .tempo-now.is-video-mode .tn-art {
      display: none;
    }
    .tempo-now.is-video-mode .tn-hero-overlay {
      position: relative;
      inset: auto;
      padding: 14px 16px 10px;
      gap: 11px;
    }
    @supports (timeline-scope: --tempo-now-scroll) and (animation-range: 20px 100px) {
      .tempo-now.is-video-mode .tn-header::before {
        animation-range: 20px 100px;
      }
    }
    .tempo-now .tn-video-stage {
      position: relative;
      margin: 4px 16px 0;
      aspect-ratio: 16 / 9;
      border-radius: 12px;
      overflow: hidden;
      background: #07080b;
      border: 1px solid rgba(255, 255, 255, 0.1);
      box-shadow: 0 10px 26px rgba(0, 0, 0, 0.42);
    }
    .tempo-now .tn-video-stage.is-portrait {
      aspect-ratio: 9 / 16;
      max-height: 440px;
    }
    .tempo-now .tn-video-slot {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #000;
    }
    .tempo-now .tn-video-slot .VideoPlayer__container {
      width: 100% !important;
      height: 100% !important;
      display: grid !important;
      place-items: center !important;
      overflow: hidden !important;
    }
    .tempo-now .tn-video-slot .VideoPlayer__container video {
      width: 100% !important;
      height: 100% !important;
      max-width: 100% !important;
      max-height: 100% !important;
      object-fit: contain !important;
      border-radius: 0 !important;
      background: #000;
    }
    @keyframes tempo-vid-spin {
      to { transform: translate(-50%, -50%) rotate(360deg); }
    }
    .tempo-now .tn-video-spinner {
      position: absolute;
      top: 50%;
      left: 50%;
      z-index: 4;
      width: 38px;
      height: 38px;
      border: 3px solid rgba(255, 255, 255, 0.28);
      border-top-color: #ffffff;
      border-radius: 50%;
      transform: translate(-50%, -50%);
      animation: tempo-vid-spin 0.85s linear infinite;
      pointer-events: none;
    }
    .tempo-now .tn-video-controls {
      position: absolute;
      top: 8px;
      right: 8px;
      z-index: 6;
      display: flex;
      align-items: center;
      gap: 6px;
      opacity: 0;
      transition: opacity 160ms ease;
    }
    .tempo-now .tn-video-stage:hover .tn-video-controls,
    .tempo-now .tn-video-controls:focus-within {
      opacity: 1;
    }
    .tempo-now .tn-vid-btn {
      display: grid;
      place-items: center;
      width: 30px;
      height: 30px;
      border-radius: 9999px;
      border: 1px solid rgba(255, 255, 255, 0.18);
      background: rgba(10, 11, 15, 0.76);
      color: #f6f7fa;
      transition: background-color 140ms ease, border-color 140ms ease, transform 140ms var(--tempo-ease-out);
    }
    .tempo-now .tn-vid-btn:hover {
      background: rgba(24, 26, 33, 0.94);
      border-color: rgba(255, 255, 255, 0.34);
      color: #ffffff;
    }
    .tempo-now .tn-vid-btn:active {
      transform: scale(0.94);
    }
    .tempo-now .tn-vid-btn svg {
      width: 14px;
      height: 14px;
      fill: currentColor;
    }
    .tempo-now .tn-mode-pill.is-loading {
      opacity: 0.68;
      pointer-events: none;
    }

    /* Switch-to-Video / Switch-to-Audio Pill over Hero */
    .tempo-now .tn-pills {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 7px;
    }
    .tempo-now .tn-pill {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      padding: 7px 13px;
      border-radius: 9999px;
      border: 1px solid rgba(255, 255, 255, 0.16);
      background: rgba(11, 12, 16, 0.78);
      color: #f6f7fa;
      font-size: 12.5px;
      font-weight: 650;
      line-height: 1;
      transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease, transform 140ms var(--tempo-ease-out);
    }
    .tempo-now .tn-pill:hover:not(:disabled) {
      background: rgba(24, 26, 33, 0.94);
      border-color: rgba(255, 255, 255, 0.3);
      color: #ffffff;
    }
    .tempo-now .tn-pill:active:not(:disabled) {
      transform: scale(0.965);
    }
    .tempo-now .tn-pill svg {
      width: 14px;
      height: 14px;
      fill: currentColor;
      flex: none;
    }

    /* Track Title + Artist + Add/Like Button inside Hero Fade */
    .tempo-now .tn-track {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .tempo-now .tn-track-info {
      min-width: 0;
      flex: 1 1 auto;
    }
    .tempo-now .tn-title {
      margin: 0;
      font: 750 23px/1.16 "SpotifyMixUITitleVariable", "SpotifyMixUI", "Segoe UI", system-ui, sans-serif;
      letter-spacing: -0.025em;
      color: #ffffff;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
      overflow-wrap: anywhere;
    }
    .tempo-now .tn-title.is-link {
      cursor: pointer;
    }
    .tempo-now .tn-title.is-link:hover {
      text-decoration: underline;
      text-underline-offset: 3px;
      color: #ffffff;
    }

    /* Cards Column below Hero */
    .tempo-now .tn-cards {
      display: flex;
      flex-direction: column;
      gap: 16px;
      padding: 4px 16px 0;
    }

    /* Lyrics Preview Card ("Náhled textu") */
    .tempo-now .tn-lyrics {
      padding: 15px 18px 18px;
      cursor: pointer;
      border: 1px solid rgba(255, 255, 255, 0.095);
      background: color-mix(
        in srgb,
        var(--tn-lyrics-tint, rgb(var(--tempo-sp-ambient-1-rgb, 52, 98, 146))) 32%,
        #111520
      );
      transition: border-color 160ms ease, filter 160ms ease, transform 150ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    .tempo-now .tn-lyrics:hover {
      border-color: rgba(255, 255, 255, 0.2);
      filter: brightness(1.06);
    }
    .tempo-now .tn-lyrics:active {
      transform: scale(0.985);
    }
    .tempo-now .tn-lyrics-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 12px;
    }
    .tempo-now .tn-lyrics-title {
      margin: 0;
      font: 750 13.5px/1.2 "SpotifyMixUITitleVariable", "SpotifyMixUI", "Segoe UI", system-ui, sans-serif;
      letter-spacing: -0.01em;
      color: #ffffff;
    }
    .tempo-now .tn-lyrics-expand {
      display: grid;
      place-items: center;
      width: 24px;
      height: 24px;
      border-radius: 9999px;
      color: rgba(255, 255, 255, 0.62);
      background: rgba(0, 0, 0, 0.2);
      transition: color 140ms ease, background-color 140ms ease, transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    .tempo-now .tn-lyrics:hover .tn-lyrics-expand {
      color: #ffffff;
      background: rgba(0, 0, 0, 0.36);
      transform: scale(1.08);
    }
    .tempo-now .tn-lyrics-expand svg {
      width: 13px;
      height: 13px;
      fill: currentColor;
      transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    .tempo-now .tn-lyrics:hover .tn-lyrics-expand svg {
      transform: scale(1.08);
    }
    .tempo-now .tn-lyrics-viewport {
      position: relative;
    }
    .tempo-now .tn-lyrics.is-synced .tn-lyrics-viewport {
      height: 176px;
      overflow: hidden;
      -webkit-mask-image: linear-gradient(180deg, transparent 0%, #000 7%, #000 84%, transparent 100%);
      mask-image: linear-gradient(180deg, transparent 0%, #000 7%, #000 84%, transparent 100%);
    }
    .tempo-now .tn-lyrics-lines {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .tempo-now .tn-lyrics.is-synced .tn-lyrics-lines {
      padding: 8px 0 28px;
      will-change: transform;
      transition: transform 360ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    .tempo-now .tn-lyrics.is-synced .tn-lyrics-lines.is-instant,
    html[data-tempo-anim="off"] .tempo-now .tn-lyrics.is-synced .tn-lyrics-lines {
      transition: none !important;
    }
    .tempo-now .tn-lyrics-line {
      margin: 0;
      font: 700 19.5px/1.3 "SpotifyMixUITitleVariable", "SpotifyMixUI", "Segoe UI", system-ui, sans-serif;
      letter-spacing: -0.02em;
      color: rgba(235, 243, 255, 0.94);
    }
    .tempo-now .tn-lyrics-line.is-dim {
      color: rgba(214, 226, 245, 0.56);
    }
    .tempo-now .tn-lyrics.is-synced .tn-lyrics-line {
      cursor: pointer;
      color: rgba(210, 224, 245, 0.42);
      transition: color 220ms ease;
    }
    .tempo-now .tn-lyrics.is-synced .tn-lyrics-line.is-passed {
      color: rgba(232, 241, 255, 0.58);
    }
    .tempo-now .tn-lyrics.is-synced .tn-lyrics-line.is-upcoming {
      color: rgba(210, 224, 245, 0.42);
    }
    .tempo-now .tn-lyrics.is-synced .tn-lyrics-line:hover {
      color: rgba(255, 255, 255, 0.9);
    }
    .tempo-now .tn-lyrics.is-synced .tn-lyrics-line.is-active {
      color: #ffffff;
    }
    .tempo-now .tn-artists {
      margin-top: 4px;
      font-size: 14.5px;
      font-weight: 550;
      line-height: 1.35;
      color: #c2c6cf;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .tempo-now .tn-artist-link {
      display: inline;
      color: #c2c6cf;
      font-weight: 550;
      transition: color 140ms ease;
    }
    .tempo-now .tn-artist-link:hover {
      color: #ffffff;
      text-decoration: underline;
      text-underline-offset: 3px;
    }
    .tempo-now .tn-like-btn {
      flex: none;
      display: grid;
      place-items: center;
      width: 34px;
      height: 34px;
      border-radius: 9999px;
      color: rgba(255, 255, 255, 0.68);
      transition: color 150ms ease, background-color 150ms ease, transform 150ms var(--tempo-ease-out);
    }
    .tempo-now .tn-like-btn:hover:not(:disabled) {
      color: #ffffff;
      background: rgba(255, 255, 255, 0.085);
      transform: scale(1.06);
    }
    .tempo-now .tn-like-btn:active:not(:disabled) {
      transform: scale(0.94);
    }
    .tempo-now .tn-like-btn.is-saved {
      color: var(--tempo-ink, var(--tempo-sp-accent, #1ed760));
    }
    .tempo-now .tn-like-btn.is-pop {
      animation: tempo-sp-like-pop 380ms var(--tempo-ease-out);
    }
    .tempo-now .tn-like-btn svg {
      width: 21px;
      height: 21px;
      fill: currentColor;
    }

    /* Related Music Videos ("Související videoklipy") */
    .tempo-now .tn-videos {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .tempo-now .tn-sec-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .tempo-now .tn-sec-title {
      margin: 0;
      font: 700 14.5px/1.25 "SpotifyMixUITitleVariable", "SpotifyMixUI", "Segoe UI", system-ui, sans-serif;
      letter-spacing: -0.012em;
      color: #f3f4f7;
    }
    .tempo-now .tn-rail-nav {
      display: flex;
      align-items: center;
      gap: 4px;
    }
    .tempo-now .tn-rail-btn {
      display: grid;
      place-items: center;
      width: 24px;
      height: 24px;
      border-radius: 9999px;
      background: rgba(255, 255, 255, 0.06);
      border: 1px solid rgba(255, 255, 255, 0.09);
      color: rgba(255, 255, 255, 0.72);
      transition: background-color 140ms ease, color 140ms ease, transform 140ms ease;
    }
    .tempo-now .tn-rail-btn:hover {
      background: rgba(255, 255, 255, 0.14);
      color: #ffffff;
    }
    .tempo-now .tn-rail-btn svg {
      width: 12px;
      height: 12px;
      fill: currentColor;
    }
    .tempo-now .tn-videos-rail {
      display: flex;
      gap: 10px;
      overflow-x: auto;
      scrollbar-width: none;
      padding-bottom: 2px;
    }
    .tempo-now .tn-videos-rail::-webkit-scrollbar {
      display: none;
    }
    .tempo-now .tn-video-card {
      flex: 0 0 calc(50% - 5px);
      min-width: 128px;
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 4px;
      margin: -4px;
      border-radius: 12px;
      text-align: left;
      transition: background-color 150ms ease;
    }
    .tempo-now .tn-video-card:hover {
      background: rgba(255, 255, 255, 0.05);
    }
    .tempo-now .tn-video-thumb {
      position: relative;
      display: block;
      width: 100%;
      aspect-ratio: 16 / 9;
      border-radius: 9px;
      overflow: hidden;
      background: #1a1b22;
      box-shadow: 0 6px 16px rgba(0, 0, 0, 0.36), inset 0 0 0 1px rgba(255, 255, 255, 0.08);
    }
    .tempo-now .tn-video-thumb img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
      transition: transform 240ms var(--tempo-ease-out);
    }
    .tempo-now .tn-video-card:hover .tn-video-thumb img {
      transform: scale(1.045);
    }
    .tempo-now .tn-video-play {
      position: absolute;
      inset: 0;
      display: grid;
      place-items: center;
      background: rgba(0, 0, 0, 0.24);
      opacity: 0;
      transition: opacity 160ms ease;
    }
    .tempo-now .tn-video-play svg {
      width: 28px;
      height: 28px;
      padding: 7px;
      box-sizing: border-box;
      border-radius: 9999px;
      background: rgba(14, 15, 20, 0.84);
      color: #ffffff;
      fill: currentColor;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.45), inset 0 0 0 1px rgba(255, 255, 255, 0.2);
    }
    .tempo-now .tn-video-card:hover .tn-video-play {
      opacity: 1;
    }
    .tempo-now .tn-video-name {
      font-size: 13px;
      font-weight: 650;
      line-height: 1.25;
      color: #f4f5f8;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .tempo-now .tn-video-artist {
      margin-top: -3px;
      font-size: 12px;
      color: #9399a4;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    /* Unified Smoked Obsidian Info Cards (GPU-friendly flat surface + crisp hairline border) */
    .tempo-now .tn-card {
      border-radius: 16px;
      border: 1px solid rgba(255, 255, 255, 0.075);
      background: #14151b;
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.24);
    }

    /* About the Artist ("O umělci") */
    .tempo-now .tn-about {
      overflow: hidden;
      cursor: pointer;
      transition: border-color 160ms ease;
    }
    .tempo-now .tn-about:hover {
      border-color: rgba(255, 255, 255, 0.15);
    }
    .tempo-now .tn-about-media {
      position: relative;
      width: 100%;
      aspect-ratio: 16 / 10.5;
      overflow: hidden;
      background: #1a1c22;
    }
    .tempo-now .tn-about-img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      object-position: center 22%;
      display: block;
      transition: transform 340ms var(--tempo-ease-out);
    }
    .tempo-now .tn-about:hover .tn-about-img {
      transform: scale(1.03);
    }
    .tempo-now .tn-about-media::after {
      content: '';
      position: absolute;
      inset: 0;
      background: linear-gradient(
        180deg,
        rgba(12, 13, 18, 0.24) 0%,
        transparent 32%,
        rgba(20, 21, 27, 0.66) 76%,
        #14151b 100%
      );
      pointer-events: none;
    }
    .tempo-now .tn-about-tag {
      position: absolute;
      top: 12px;
      left: 12px;
      z-index: 2;
      padding: 4px 10px;
      border-radius: 9999px;
      background: rgba(11, 12, 16, 0.78);
      border: 1px solid rgba(255, 255, 255, 0.16);
      color: #ffffff;
      font-size: 12px;
      font-weight: 650;
      letter-spacing: -0.005em;
    }
    .tempo-now .tn-about-body {
      position: relative;
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 12px 16px 16px;
      background: #14151b;
    }
    .tempo-now .tn-about-tag-inline {
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.02em;
      color: rgba(255, 255, 255, 0.68);
    }
    .tempo-now .tn-about-name-row {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }
    .tempo-now .tn-about-name {
      min-width: 0;
      font: 750 17px/1.2 "SpotifyMixUITitleVariable", "SpotifyMixUI", "Segoe UI", system-ui, sans-serif;
      letter-spacing: -0.018em;
      color: #ffffff;
      text-align: left;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .tempo-now .tn-about-name.is-link:hover {
      text-decoration: underline;
      text-underline-offset: 3px;
    }
    .tempo-now .tn-verified {
      flex: none;
      display: inline-grid;
      place-items: center;
      width: 18px;
      height: 18px;
      color: var(--tempo-ink, var(--tempo-sp-accent, #7ce6c8));
    }
    .tempo-now .tn-verified svg {
      width: 17px;
      height: 17px;
      fill: currentColor;
    }
    .tempo-now .tn-verified-check {
      fill: #0d0f14 !important;
    }
    .tempo-now .tn-about-stats-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }
    .tempo-now .tn-about-listeners {
      font-size: 13px;
      font-weight: 500;
      color: #9ea4ae;
      font-variant-numeric: tabular-nums;
      min-width: 0;
    }
    .tempo-now .tn-follow-btn {
      flex: none;
      padding: 6px 14px;
      border-radius: 9999px;
      border: 1px solid rgba(255, 255, 255, 0.28);
      background: rgba(255, 255, 255, 0.035);
      color: #f5f6f9;
      font-size: 12.5px;
      font-weight: 650;
      line-height: 1.1;
      transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease, transform 140ms var(--tempo-ease-out);
    }
    .tempo-now .tn-follow-btn:hover {
      background: rgba(255, 255, 255, 0.11);
      border-color: rgba(255, 255, 255, 0.54);
      color: #ffffff;
    }
    .tempo-now .tn-follow-btn:active {
      transform: scale(0.96);
    }
    .tempo-now .tn-follow-btn.is-following {
      background: var(--tempo-wash, rgba(130, 231, 214, 0.14));
      border-color: var(--tempo-edge, rgba(130, 231, 214, 0.42));
      color: var(--tempo-ink, #ffffff);
    }
    .tempo-now .tn-about-bio {
      margin: 0;
      font-size: 13px;
      line-height: 1.5;
      color: #b4b9c3;
      display: -webkit-box;
      -webkit-line-clamp: 3;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }

    /* Credits ("Informace o tvůrcích"), Merch & Next in Queue Cards */
    .tempo-now .tn-credits,
    .tempo-now .tn-merch,
    .tempo-now .tn-next {
      padding: 15px 16px;
    }
    .tempo-now .tn-card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 10px;
    }
    .tempo-now .tn-card-title {
      margin: 0;
      font: 700 14.5px/1.25 "SpotifyMixUITitleVariable", "SpotifyMixUI", "Segoe UI", system-ui, sans-serif;
      letter-spacing: -0.012em;
      color: #f5f6f8;
    }
    .tempo-now .tn-card-more {
      font-size: 12.5px;
      font-weight: 600;
      color: #9ba1ac;
      transition: color 140ms ease;
    }
    .tempo-now .tn-card-more:hover {
      color: #ffffff;
      text-decoration: underline;
      text-underline-offset: 3px;
    }
    .tempo-now .tn-credits-list {
      display: flex;
      flex-direction: column;
    }
    .tempo-now .tn-credit-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 9px 0;
    }
    .tempo-now .tn-credit-row.is-clickable {
      cursor: pointer;
    }
    .tempo-now .tn-credit-row + .tn-credit-row {
      border-top: 1px solid rgba(255, 255, 255, 0.055);
    }
    .tempo-now .tn-credit-row:first-child {
      padding-top: 4px;
    }
    .tempo-now .tn-credit-row:last-child {
      padding-bottom: 2px;
    }
    .tempo-now .tn-credit-info {
      min-width: 0;
      flex: 1 1 auto;
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 2px;
    }
    .tempo-now .tn-credit-name {
      max-width: 100%;
      font-size: 13.5px;
      font-weight: 650;
      line-height: 1.28;
      color: #f3f4f7;
      text-align: left;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .tempo-now .tn-credit-name.is-link:hover,
    .tempo-now .tn-credit-row.is-clickable:hover:not(:has(.tn-follow-btn:hover)) .tn-credit-name.is-link {
      color: #ffffff;
      text-decoration: underline;
      text-underline-offset: 3px;
    }
    .tempo-now .tn-credit-ext {
      display: grid;
      place-items: center;
      width: 24px;
      height: 24px;
      flex: none;
      color: rgba(210, 215, 224, 0.68);
      transition: color 140ms ease;
    }
    .tempo-now .tn-credit-ext svg {
      width: 15px;
      height: 15px;
      fill: currentColor;
    }
    .tempo-now .tn-credit-row.is-clickable:hover .tn-credit-ext {
      color: #ffffff;
    }
    .tempo-now .tn-credit-role {
      font-size: 12.5px;
      line-height: 1.35;
      color: #8f95a0;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }

    /* Merch items list */
    .tempo-now .tn-merch-list {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .tempo-now .tn-merch-row {
      display: flex;
      align-items: center;
      gap: 12px;
      width: calc(100% + 12px);
      margin-inline: -6px;
      padding: 6px;
      border-radius: 10px;
      text-align: left;
      transition: background-color 150ms ease;
    }
    .tempo-now .tn-merch-row:hover {
      background: rgba(255, 255, 255, 0.06);
    }
    .tempo-now .tn-merch-art {
      flex: none;
      width: 48px;
      height: 48px;
      border-radius: 8px;
      overflow: hidden;
      background: #101116;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.36), inset 0 0 0 1px rgba(255, 255, 255, 0.08);
    }
    .tempo-now .tn-merch-art img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
      transition: transform 220ms var(--tempo-ease-out);
    }
    .tempo-now .tn-merch-row:hover .tn-merch-art img {
      transform: scale(1.05);
    }
    .tempo-now .tn-merch-meta {
      min-width: 0;
      flex: 1 1 auto;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .tempo-now .tn-merch-name {
      font-size: 13.5px;
      font-weight: 600;
      line-height: 1.3;
      color: #f4f5f8;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .tempo-now .tn-merch-sub {
      font-size: 12px;
      color: #9399a4;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .tempo-now .tn-merch-arrow {
      flex: none;
      display: grid;
      place-items: center;
      width: 22px;
      height: 22px;
      color: rgba(255, 255, 255, 0.48);
      opacity: 0;
      transform: translate(-2px, 2px);
      transition: opacity 150ms ease, transform 150ms var(--tempo-ease-out), color 150ms ease;
    }
    .tempo-now .tn-merch-arrow svg {
      width: 13px;
      height: 13px;
      fill: currentColor;
    }
    .tempo-now .tn-merch-row:hover .tn-merch-arrow {
      opacity: 1;
      transform: translate(0, 0);
      color: #ffffff;
    }

    /* Next in Queue mini track row */
    .tempo-now .tn-next-row {
      display: flex;
      align-items: center;
      gap: 11px;
      width: calc(100% + 12px);
      margin: -4px -6px;
      padding: 6px;
      border-radius: 10px;
      text-align: left;
      transition: background-color 150ms ease;
    }
    .tempo-now .tn-next-row:hover {
      background: rgba(255, 255, 255, 0.06);
    }
    .tempo-now .tn-next-art {
      position: relative;
      flex: none;
      width: 46px;
      height: 46px;
      border-radius: 8px;
      overflow: hidden;
      background: #1d1f26;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.36), inset 0 0 0 1px rgba(255, 255, 255, 0.07);
      transition: width 160ms var(--tempo-ease-out);
    }
    .tempo-now .tn-next-art.is-wide {
      width: 78px;
      height: 44px;
    }
    .tempo-now .tn-next-img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }
    .tempo-now .tn-next-play {
      position: absolute;
      inset: 0;
      display: grid;
      place-items: center;
      background: rgba(0, 0, 0, 0.45);
      color: #ffffff;
      opacity: 0;
      transition: opacity 140ms ease;
    }
    .tempo-now .tn-next-play svg {
      width: 16px;
      height: 16px;
      fill: currentColor;
    }
    .tempo-now .tn-next-row:hover .tn-next-play {
      opacity: 1;
    }
    .tempo-now .tn-next-meta {
      min-width: 0;
      flex: 1 1 auto;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .tempo-now .tn-next-title {
      font-size: 13.5px;
      font-weight: 600;
      color: #f3f4f7;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .tempo-now .tn-next-artist {
      font-size: 12.5px;
      color: #9298a3;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    /* Refined Modern Left Sidebar — Your Library (Tvoje knihovna)
       (Deep obsidian navigation rail mirroring the top bar & right panels:
       quiet top album-color ambient wash, machined smoked controls, clean
       filter chips, calm airy rows preserving circular artist avatars — zero AI neon) */
    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id > nav > div {
      position: relative !important;
      isolation: isolate;
      contain: layout style;
      overflow: hidden !important;
      border-radius: 12px !important;
      background-color: #0d0d10 !important;
      background-image: none !important;
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, 0.048),
        inset 0 1px 0 rgba(255, 255, 255, 0.065) !important;
    }

    .tempo-sp-library-ambient {
      position: absolute;
      inset: 0;
      z-index: -1;
      border-radius: inherit;
      overflow: hidden;
      pointer-events: none;
      contain: strict;
    }

    html[data-tempo-anim="off"] .tempo-sp-library-ambient,
    .tempo-sp-library-ambient[hidden] {
      display: none !important;
    }

    .tempo-sp-library-ambient::after {
      content: '';
      position: absolute;
      inset: 0 0 auto 0;
      height: 1px;
      background: linear-gradient(
        90deg,
        rgba(var(--tempo-sp-ambient-1-rgb), 0.30) 0%,
        rgba(var(--tempo-sp-ambient-2-rgb), 0.16) 54%,
        rgba(255, 255, 255, 0.035) 100%
      );
      pointer-events: none;
    }

    .tempo-sp-library-ambient-layer {
      position: absolute;
      inset: 0;
      opacity: 0;
      transition: opacity 520ms var(--tempo-ease-out) 65ms;
      pointer-events: none;
    }

    .tempo-sp-library-ambient-layer[data-active="true"] {
      opacity: 1;
    }

    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .YourLibraryX {
      background-color: transparent !important;
      background-image: none !important;
    }

    /* Subtle hairline separating Library header + filter pills from scroll list */
    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .YourLibraryX > div:first-child {
      border-bottom: 1px solid rgba(255, 255, 255, 0.055);
      padding-bottom: 4px;
    }

    /* Header title, + Vytvořit smoked pill, expand/collapse button */
    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .YourLibraryX header h1 {
      font-size: 15px !important;
      font-weight: 650 !important;
      letter-spacing: -0.015em !important;
      color: #f3f3f6 !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .YourLibraryX header button[data-tempo-lib-create="true"] {
      border-radius: 9999px !important;
      background-color: rgba(255, 255, 255, 0.062) !important;
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, 0.088),
        inset 0 1px 0 rgba(255, 255, 255, 0.075),
        0 3px 10px rgba(0, 0, 0, 0.24) !important;
      color: rgba(245, 245, 247, 0.92) !important;
      transition: background-color 150ms ease, box-shadow 160ms ease, color 150ms ease, transform 150ms ease !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .YourLibraryX header button[data-tempo-lib-create="true"]:hover {
      background-color: rgba(255, 255, 255, 0.112) !important;
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, 0.155),
        inset 0 1px 0 rgba(255, 255, 255, 0.11),
        0 5px 14px rgba(0, 0, 0, 0.32) !important;
      color: #ffffff !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .YourLibraryX header button[data-tempo-lib-create="true"]:active {
      transform: scale(0.97);
    }

    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .YourLibraryX header button[data-encore-id="buttonTertiary"] {
      color: rgba(255, 255, 255, 0.6) !important;
      transition: background-color 150ms ease, color 150ms ease !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .YourLibraryX header button[data-encore-id="buttonTertiary"]:hover {
      background-color: rgba(255, 255, 255, 0.085) !important;
      color: #ffffff !important;
    }

    /* Filter chips (Playlisty / Podcasty / Alba / Umělci) — smoked obsidian pills */
    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .YourLibraryX [data-encore-id="chip"] > span {
      background-color: rgba(255, 255, 255, 0.056) !important;
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, 0.072),
        inset 0 1px 0 rgba(255, 255, 255, 0.055) !important;
      color: rgba(242, 242, 246, 0.86) !important;
      transition: background-color 150ms ease, box-shadow 150ms ease, color 150ms ease !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .YourLibraryX [data-encore-id="chip"]:hover > span {
      background-color: rgba(255, 255, 255, 0.105) !important;
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, 0.13),
        inset 0 1px 0 rgba(255, 255, 255, 0.08) !important;
      color: #ffffff !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .YourLibraryX [data-encore-id="chip"][aria-checked="true"] > span {
      background-color: #f3f3f6 !important;
      box-shadow: 0 2px 10px rgba(0, 0, 0, 0.34) !important;
      color: #0d0d10 !important;
    }

    /* Library inline search & sort controls */
    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .YourLibraryX input[role="searchbox"] {
      border-radius: 8px !important;
      background-color: rgba(255, 255, 255, 0.062) !important;
      box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.095) !important;
      color: #f5f5f7 !important;
      transition: background-color 160ms ease, box-shadow 180ms ease !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .YourLibraryX input[role="searchbox"]:focus {
      background-color: rgba(14, 14, 18, 0.92) !important;
      box-shadow:
        inset 0 0 0 1px rgba(var(--tempo-sp-accent-rgb), 0.42),
        0 0 0 2.5px rgba(var(--tempo-sp-accent-rgb), 0.09) !important;
      outline: none !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .YourLibraryX [data-testid="expand-button"] {
      color: rgba(255, 255, 255, 0.62) !important;
      transition: background-color 150ms ease, color 150ms ease !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .YourLibraryX [data-testid="expand-button"]:hover {
      background-color: rgba(255, 255, 255, 0.085) !important;
      color: #ffffff !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .YourLibraryX button[role="combobox"] {
      color: rgba(255, 255, 255, 0.64) !important;
      transition: color 150ms ease, background-color 150ms ease !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .YourLibraryX button[role="combobox"]:hover {
      color: #ffffff !important;
    }

    /* Calm, airy library rows — borderless at rest, subtle obsidian surface + tactile press */
    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .YourLibraryX [data-encore-id="listRow"] {
      border-radius: 10px !important;
      transition: background-color 140ms ease, box-shadow 150ms ease, transform 140ms var(--tempo-ease-out) !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .YourLibraryX [data-encore-id="listRow"]:hover {
      background-color: rgba(255, 255, 255, 0.052) !important;
      box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.048) !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .YourLibraryX [data-encore-id="listRow"]:active {
      transform: scale(0.992);
      transition-duration: 75ms !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .YourLibraryX [data-encore-id="listRow"]:is([aria-selected="true"], [aria-current="page"], [data-tempo-lib-active="true"]) {
      background-color: rgba(255, 255, 255, 0.075) !important;
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, 0.078),
        inset 0 1px 0 rgba(255, 255, 255, 0.06) !important;
    }

    /* Artwork rounding: 7px ONLY on non-artist rows so circular 50% artist avatars stay circular! */
    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .YourLibraryX [data-encore-id="listRow"] [data-tempo-lib-artwrap="true"] {
      border-radius: 7px !important;
      overflow: hidden !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .YourLibraryX [data-encore-id="listRow"] img[data-testid="entity-image"] {
      box-shadow: 0 3px 10px rgba(0, 0, 0, 0.40);
      transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1) !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .YourLibraryX [data-encore-id="listRow"]:hover img[data-testid="entity-image"] {
      transform: scale(1.035);
    }

    /* Refine empty-playlist square icon placeholders (replace flat #282828 with smoked obsidian) */
    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .YourLibraryX [data-encore-id="listRow"][data-tempo-lib-noimg="true"] [class*="header-side-flex"] > div > div {
      border-radius: 7px !important;
      overflow: hidden !important;
      background-color: rgba(255, 255, 255, 0.052) !important;
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, 0.07),
        0 3px 10px rgba(0, 0, 0, 0.34) !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .YourLibraryX [data-encore-id="listRow"][data-tempo-lib-noimg="true"] [class*="header-side-flex"] > div > div > div {
      background-color: transparent !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .YourLibraryX [id^="listrow-title-"] {
      letter-spacing: -0.008em;
    }

    /* Thin refined scrollbar inside Your Library */
    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .os-scrollbar-vertical {
      width: 6px !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .os-scrollbar-handle {
      background-color: rgba(255, 255, 255, 0.14) !important;
      border-radius: 9999px !important;
      transition: background-color 150ms ease !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_LeftSidebar_Id .os-scrollbar-handle:hover {
      background-color: rgba(255, 255, 255, 0.28) !important;
    }

    @media (prefers-reduced-motion: no-preference) {
    /* Simple, Clean GPU Page Entrance Animations (Home, Artist, Playlist, Mix, Album, Search)
       - Fires automatically the exact frame React mounts the loaded page content (zero network race!)
       - Uses fill-mode: backwards + transform: none at 100% so sticky headers & 180Hz scroll stay untouched
       - Alternates -a / -b phases via main[data-tempo-page-phase] only when React reuses DOM nodes
         across same-type navigations (e.g. Artist A -> Artist B), never double-triggering */
    html:not([data-tempo-anim="off"]) main:not([data-tempo-page-phase="b"]) [data-testid="entity-header"] {
      animation: tempo-sp-hdr-in-a 235ms cubic-bezier(.22,.75,.25,1) 0ms backwards;
    }
    html:not([data-tempo-anim="off"]) main[data-tempo-page-phase="b"] [data-testid="entity-header"] {
      animation: tempo-sp-hdr-in-b 235ms cubic-bezier(.22,.75,.25,1) 0ms backwards;
    }

    html:not([data-tempo-anim="off"]) main:not([data-tempo-page-phase="b"]) [data-testid="action-bar"] {
      animation: tempo-sp-bar-in-a 200ms cubic-bezier(.22,.75,.25,1) 12ms backwards;
    }
    html:not([data-tempo-anim="off"]) main[data-tempo-page-phase="b"] [data-testid="action-bar"] {
      animation: tempo-sp-bar-in-b 200ms cubic-bezier(.22,.75,.25,1) 12ms backwards;
    }

    html:not([data-tempo-anim="off"]) main:not([data-tempo-page-phase="b"]) :is(
      [data-testid="playlist-tracklist"],
      [data-testid="track-list"]
    ) {
      animation: tempo-sp-body-in-a 180ms cubic-bezier(.22,.75,.25,1) 24ms backwards;
    }
    html:not([data-tempo-anim="off"]) main[data-tempo-page-phase="b"] :is(
      [data-testid="playlist-tracklist"],
      [data-testid="track-list"]
    ) {
      animation: tempo-sp-body-in-b 180ms cubic-bezier(.22,.75,.25,1) 24ms backwards;
    }

    html:not([data-tempo-anim="off"]) main:not([data-tempo-page-phase="b"]) :is(
      section[data-testid="browse-page"],
      section[data-testid="search-page"],
      section[data-testid="collection-page"],
      section[data-testid="show-page"],
      section[data-testid="episode-page"],
      section[data-testid="user-page"]
    ) {
      animation: tempo-sp-page-in-a 210ms cubic-bezier(.22,.75,.25,1) 0ms backwards;
    }
    html:not([data-tempo-anim="off"]) main[data-tempo-page-phase="b"] :is(
      section[data-testid="browse-page"],
      section[data-testid="search-page"],
      section[data-testid="collection-page"],
      section[data-testid="show-page"],
      section[data-testid="episode-page"],
      section[data-testid="user-page"]
    ) {
      animation: tempo-sp-page-in-b 210ms cubic-bezier(.22,.75,.25,1) 0ms backwards;
    }

    /* Fade newly mounted entity pages cleanly without expensive ancestor :has()
       recalculations during virtualized tracklist scrolling. */
    html:not([data-tempo-anim="off"]) main :is([data-testid="artist-page"], [data-testid="album-page"], [data-testid="playlist-page"]) {
      animation: tempo-entity-dissolve 320ms cubic-bezier(.25,.55,.35,1) backwards;
    }
    @keyframes tempo-entity-dissolve {
      from { opacity: .08; }
      to { opacity: 1; }
    }

    /* Animate Home directly on mount with zero :has() on .main-view-container. */
    html:not([data-tempo-anim="off"]) main section[data-testid="home-page"] {
      animation: tempo-home-enter 300ms cubic-bezier(.2,.72,.24,1) backwards;
    }
    @keyframes tempo-home-enter {
      from { opacity: .32; transform: translate3d(0, 18px, 0); }
      to { opacity: 1; transform: none; }
    }

    /* Smooth pure-GPU fallback entrance when switching to Lyrics inside Cinema
       or opening classic /lyrics route directly (never double-fires after WAAPI). */
    html:not([data-tempo-anim="off"]) .wYWhVPZoG93lR7ogMIug:not([data-tempo-lyrics-animated]) .Ii0P5lvVrAzHgsutQTVz {
      animation: tempo-lyrics-bg-in 220ms ease-out backwards;
    }
    html:not([data-tempo-anim="off"]) .wYWhVPZoG93lR7ogMIug:not([data-tempo-lyrics-animated]) .z5jGVvMKwt3RUCcmlwby {
      animation: tempo-lyrics-lines-in 300ms cubic-bezier(0.16, 1, 0.3, 1) 40ms backwards;
    }
    @keyframes tempo-lyrics-bg-in {
      from { opacity: 0; }
      to { opacity: 1; }
    }
    @keyframes tempo-lyrics-lines-in {
      from { opacity: 0; transform: translate3d(0, 22px, 0) scale(0.986); }
      to { opacity: 1; transform: none; }
    }
    }
    html:not([data-tempo-anim="off"]) #global-nav-bar [data-testid="home-button"][data-tempo-sp-anim="home"] svg {
      animation: tempo-sp-home-btn-pop 280ms cubic-bezier(0.34, 1.56, 0.64, 1);
    }
    @keyframes tempo-sp-home-btn-pop {
      0% { transform: scale(0.86); }
      55% { transform: scale(1.12); }
      100% { transform: scale(1); }
    }

    @keyframes tempo-sp-hdr-in-a {
      0% { opacity: .48; transform: translate3d(var(--tempo-nav-dx, 0px), 7px, 0); }
      100% { opacity: 1; transform: none; }
    }
    @keyframes tempo-sp-hdr-in-b {
      0% { opacity: .48; transform: translate3d(var(--tempo-nav-dx, 0px), 7px, 0); }
      100% { opacity: 1; transform: none; }
    }
    @keyframes tempo-sp-bar-in-a {
      0% { opacity: .48; transform: translate3d(0, 5px, 0); }
      100% { opacity: 1; transform: none; }
    }
    @keyframes tempo-sp-bar-in-b {
      0% { opacity: .48; transform: translate3d(0, 5px, 0); }
      100% { opacity: 1; transform: none; }
    }
    @keyframes tempo-sp-body-in-a {
      0% { opacity: .68; }
      100% { opacity: 1; }
    }
    @keyframes tempo-sp-body-in-b {
      0% { opacity: .68; }
      100% { opacity: 1; }
    }
    @keyframes tempo-sp-page-in-a {
      0% { opacity: .48; transform: translate3d(var(--tempo-nav-dx, 0px), 5px, 0); }
      100% { opacity: 1; transform: none; }
    }
    @keyframes tempo-sp-page-in-b {
      0% { opacity: .48; transform: translate3d(var(--tempo-nav-dx, 0px), 5px, 0); }
      100% { opacity: 1; transform: none; }
    }

    /* Subtle hover zoom on Home shortcut thumbnails (e.g. Coldplay quick-access tile) */
    html:not([data-tempo-anim="off"]) main img[data-testid="shortcut-image"] {
      transition: transform 170ms var(--tempo-ease-out) !important;
    }
    html:not([data-tempo-anim="off"]) main a:hover img[data-testid="shortcut-image"] {
      transform: scale(1.045);
    }

    /* Keep Home shelf heights stable during fast scrolling (content-visibility: auto
       with an estimated 268px height shifts scrollHeight mid-scroll and makes the
       scrollbar thumb jump and stutter). Scoped strictly to Home shelves. */
    main section[data-testid="home-page"] {
      --carousel-shelf-content-visibility: visible !important;
    }
    main section[data-testid="home-page"] section[data-testid="component-shelf"] {
      content-visibility: visible !important;
    }

    /* Eliminate Spotify's 250ms opacity:0 fade-in delay on shelf/track cover art during fast scrolling
       without touching Spotify's native artist hero banner or compositor layer hints. */
    html:not([data-tempo-anim="off"]) main img[data-testid="card-image"],
    html:not([data-tempo-anim="off"]) main img[data-testid="shortcut-image"],
    html:not([data-tempo-anim="off"]) main [data-testid="tracklist-row"] img {
      opacity: 1 !important;
      animation: none !important;
    }

    /* Isolate style recalcs inside Home shelves and shortcut tiles
       (never override contain/content-visibility/will-change on artist page sections or carousels) */
    html:not([data-tempo-anim="off"]) main section[data-testid="home-page"] section[data-testid="component-shelf"],
    html:not([data-tempo-anim="off"]) main [data-testid="shortcut-card"] {
      contain: style;
    }

    /* Home & Browse shelf cards: restrained GPU-composited lift & crisp cover zoom */
    html:not([data-tempo-anim="off"]) main [data-encore-id="card"] {
      contain: style;
      transition:
        background-color 120ms ease,
        transform 150ms var(--tempo-ease-out) !important;
    }
    html:not([data-tempo-anim="off"]) main [data-encore-id="card"]:hover {
      transform: translate3d(0, -2px, 0);
    }
    html:not([data-tempo-anim="off"]) main [data-encore-id="card"]:active {
      transform: translate3d(0, 0, 0) scale(0.985);
      transition-duration: 65ms !important;
    }
    html:not([data-tempo-anim="off"]) main [data-encore-id="card"] img[data-testid="card-image"] {
      transition: transform 160ms var(--tempo-ease-out) !important;
    }
    html:not([data-tempo-anim="off"]) main [data-encore-id="card"]:hover img[data-testid="card-image"] {
      transform: scale(1.03);
    }
    html:not([data-tempo-anim="off"]) main [data-encore-id="card"] [data-testid="play-button"] {
      transition:
        transform 150ms var(--tempo-ease-out),
        opacity 130ms ease,
        background-color 120ms ease !important;
    }

    /* Home quick-access shortcut tiles */
    html:not([data-tempo-anim="off"]) main [data-testid="shortcut-card"],
    html:not([data-tempo-anim="off"]) main [data-testid="shortcuts-section"] [role="button"] {
      transition:
        background-color 120ms ease,
        transform 140ms var(--tempo-ease-out) !important;
    }
    html:not([data-tempo-anim="off"]) main [data-testid="shortcut-card"]:active {
      transform: scale(0.988);
      transition-duration: 65ms !important;
    }

    /* Tracklist rows in Playlists, Albums, Search & Artist pages: zero-jank hover glide + tactile press */
    html:not([data-tempo-anim="off"]) main [data-testid="tracklist-row"] {
      contain: style;
      border-radius: 8px;
      transition:
        background-color 110ms ease,
        transform 115ms var(--tempo-ease-out) !important;
    }
    /* Search results use both grid rows and Encore list rows. Keep the
       press animation, isolate layout/style, and never tween or delay hover fill. */
    html:not([data-tempo-anim="off"])[data-tempo-search-page] main :is([data-testid="tracklist-row"], [data-encore-id="listRow"], [data-encore-id="listBoxRow"], [role="row"]),
    html:not([data-tempo-anim="off"]) main [data-testid="search-page"] :is([data-testid="tracklist-row"], [data-encore-id="listRow"], [data-encore-id="listBoxRow"]) {
      contain: layout style;
      transition-property: transform !important;
      transition-duration: 60ms !important;
      transition-delay: 0s !important;
    }
    html:not([data-tempo-anim="off"])[data-tempo-search-page] main :is([data-testid="tracklist-row"], [data-encore-id="listRow"], [data-encore-id="listBoxRow"], [role="row"])[data-hovered]:not(:hover, :focus-within, [aria-selected="true"]) {
      --list-row-hover-bg: transparent !important;
      background-color: var(--encore-list-row-bg, transparent) !important;
    }
    html:not([data-tempo-anim="off"])[data-tempo-search-page] main [data-testid="tracklist-row"]:hover img,
    html:not([data-tempo-anim="off"]) main [data-testid="search-page"] [data-testid="tracklist-row"]:hover img {
      transform: none;
    }
    html:not([data-tempo-anim="off"]) main [data-testid="tracklist-row"]:active {
      transform: scale(0.996);
      transition-duration: 60ms !important;
    }
    html:not([data-tempo-anim="off"]) main [data-testid="tracklist-row"] img {
      transition: transform 150ms var(--tempo-ease-out) !important;
    }
    html:not([data-tempo-anim="off"]) main [data-testid="tracklist-row"]:hover img {
      transform: scale(1.04);
    }

    /* Chromium drives wheel/trackpad momentum and carousel scrolling. Link
       the nav tint to its own timeline alongside Spotify's main header. */
    @keyframes tempo-nav-scroll-fade {
      from { opacity: 1; }
      to { opacity: 0.28; }
    }

    @media (prefers-reduced-motion: no-preference) {
      html:not([data-tempo-anim="off"]) main [data-testid="carousel-scroller"] {
        scroll-behavior: smooth;
      }

      /* A mandatory snap can pull a short wheel step back to the same album. */
      html:not([data-tempo-anim="off"]) main [data-testid="carousel-scroller"] {
        scroll-snap-type: none !important;
      }

      @supports (timeline-scope: --tempo-feed) and (animation-range: 0px 160px) {
        html:not([data-tempo-anim="off"]) body {
          timeline-scope: --tempo-feed;
        }
        html:not([data-tempo-anim="off"]) .main-view-container .main-view-container__scroll-node > :is([data-overlayscrollbars-viewport], .os-viewport) {
          scroll-timeline: --main-view-scroll block, --tempo-feed block, --tempo-os-main block;
        }
        html:not([data-tempo-anim="off"]) .tempo-sp-nav-ambient {
          animation: tempo-nav-scroll-fade linear both;
          animation-timeline: --tempo-feed;
          animation-range: 0px 160px;
        }
      }
    }

    /* Drive vertical OverlayScrollbars thumbs directly on Chromium's GPU compositor
       thread via CSS Scroll-Driven Animations instead of main-thread JS scroll events,
       keeping the grey scrollbar thumb locked 1:1 to 144/180 Hz scrolling with zero lag. */
    @supports (timeline-scope: --tempo-os-main) and (animation-timeline: --tempo-os-main) and (container-type: size) {
      @keyframes tempo-os-thumb-y {
        from { transform: translate3d(0, 0, 0); }
        to { transform: translate3d(0, calc(100cqh - 100%), 0); }
      }

      .os-scrollbar-vertical > .os-scrollbar-track {
        container-type: size;
      }

      .main-view-container .main-view-container__scroll-node {
        timeline-scope: --tempo-os-main;
      }
      .main-view-container .main-view-container__scroll-node > :is([data-overlayscrollbars-viewport], .os-viewport),
      .main-view-container .main-view-container__scroll-node > [data-overlayscrollbars-padding] > :is([data-overlayscrollbars-viewport], .os-viewport) {
        scroll-timeline: --main-view-scroll block, --tempo-feed block, --tempo-os-main block;
      }
      .main-view-container .main-view-container__scroll-node > .os-scrollbar-vertical:not(.os-scrollbar-rtl):not(.os-scrollbar-unusable) .os-scrollbar-handle {
        top: auto !important;
        will-change: transform;
        animation: tempo-os-thumb-y linear both !important;
        animation-timeline: --tempo-os-main !important;
        animation-range: 0% 100% !important;
      }

      #Desktop_LeftSidebar_Id [data-overlayscrollbars]:not([data-overlayscrollbars] [data-overlayscrollbars]) {
        timeline-scope: --tempo-os-left;
      }
      #Desktop_LeftSidebar_Id [data-overlayscrollbars]:not([data-overlayscrollbars] [data-overlayscrollbars]) > :is([data-overlayscrollbars-viewport], .os-viewport),
      #Desktop_LeftSidebar_Id [data-overlayscrollbars]:not([data-overlayscrollbars] [data-overlayscrollbars]) > [data-overlayscrollbars-padding] > :is([data-overlayscrollbars-viewport], .os-viewport) {
        scroll-timeline: --tempo-os-left block;
      }
      #Desktop_LeftSidebar_Id [data-overlayscrollbars]:not([data-overlayscrollbars] [data-overlayscrollbars]) > .os-scrollbar-vertical:not(.os-scrollbar-rtl):not(.os-scrollbar-unusable) .os-scrollbar-handle {
        top: auto !important;
        will-change: transform;
        animation: tempo-os-thumb-y linear both !important;
        animation-timeline: --tempo-os-left !important;
        animation-range: 0% 100% !important;
      }

      #Desktop_PanelContainer_Id [data-overlayscrollbars]:not([data-overlayscrollbars] [data-overlayscrollbars]) {
        timeline-scope: --tempo-os-right;
      }
      #Desktop_PanelContainer_Id [data-overlayscrollbars]:not([data-overlayscrollbars] [data-overlayscrollbars]) > :is([data-overlayscrollbars-viewport], .os-viewport),
      #Desktop_PanelContainer_Id [data-overlayscrollbars]:not([data-overlayscrollbars] [data-overlayscrollbars]) > [data-overlayscrollbars-padding] > :is([data-overlayscrollbars-viewport], .os-viewport) {
        scroll-timeline: --tempo-os-right block;
      }
      #Desktop_PanelContainer_Id [data-overlayscrollbars]:not([data-overlayscrollbars] [data-overlayscrollbars]) > .os-scrollbar-vertical:not(.os-scrollbar-rtl):not(.os-scrollbar-unusable) .os-scrollbar-handle {
        top: auto !important;
        will-change: transform;
        animation: tempo-os-thumb-y linear both !important;
        animation-timeline: --tempo-os-right !important;
        animation-range: 0% 100% !important;
      }
    }

    /* Context menus, dropdowns & Spotify popovers: crisp scale + fade entrance
       (Never hijack search dropdowns' tempo-search-open or animate empty hover-tooltip shells.) */
    html:not([data-tempo-anim="off"]) #context-menu > :is([role="menu"], ul, [data-encore-id="popover"]),
    html:not([data-tempo-anim="off"]) [role="menu"]:not(#tempo-spotify-dialog *),
    html:not([data-tempo-anim="off"]) [role="listbox"]:not(
      #tempo-spotify-dialog *,
      #search-dropdown, [data-testid="search-dropdown"],
      #recent-searches-dropdown, [data-testid="recent-searches-dropdown"],
      #recent-searches-dropdown-traits, [data-testid="recent-searches-dropdown-traits"],
      #global-nav-bar [role="listbox"]
    ) {
      animation: tempo-sp-popover-in 110ms var(--tempo-ease-out) both;
      transform-origin: top center;
    }
    @keyframes tempo-sp-popover-in {
      0% { opacity: 0; transform: translate3d(0, 3px, 0) scale(0.98); }
      100% { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
    }
    @keyframes tempo-user-menu-in {
      0% { opacity: 0; transform: translate3d(0, -6px, 0) scale(0.965); }
      100% { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
    }

    /* Refined Tempo User Profile Dropdown Menu ([data-testid="user-widget-menu"]) */
    html:not([data-tempo-anim="off"]) #context-menu:has([data-testid="user-widget-menu"]),
    html:not([data-tempo-anim="off"]) #context-menu:has([data-testid="user-widget-menu"]) > div,
    html:not([data-tempo-anim="off"]) [data-tippy-root]:has([data-testid="user-widget-menu"]) > div,
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] {
      background: transparent !important;
      box-shadow: none !important;
      border: 0 !important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] > :is([role="menu"], ul) {
      box-sizing: border-box !important;
      width: 316px !important;
      max-width: calc(100vw - 24px) !important;
      padding: 8px !important;
      border-radius: 16px !important;
      border: 1px solid rgba(255, 255, 255, 0.11) !important;
      background:
        radial-gradient(
          ellipse 115% 42% at 84% 0%,
          rgba(var(--tempo-sp-ambient-1-rgb, 151, 213, 201), 0.21) 0%,
          rgba(var(--tempo-sp-ambient-1-rgb, 151, 213, 201), 0.06) 46%,
          transparent 76%
        ),
        rgba(15, 16, 21, 0.975) !important;
      box-shadow:
        0 24px 56px rgba(0, 0, 0, 0.72),
        0 4px 16px rgba(0, 0, 0, 0.42),
        inset 0 1px 0 rgba(255, 255, 255, 0.085) !important;
      overflow: hidden !important;
      transform-origin: top right !important;
      animation: tempo-user-menu-in 175ms cubic-bezier(0.16, 1, 0.3, 1) both !important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] > :is([role="menu"], ul) > li {
      list-style: none !important;
      margin: 1px 0 !important;
      padding: 0 !important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] > :is([role="menu"], ul) > li > :is([role="menuitem"], [role="menuitemcheckbox"], a, button) {
      box-sizing: border-box !important;
      width: 100% !important;
      min-height: 37px !important;
      height: auto !important;
      padding: 8px 12px !important;
      border-radius: 10px !important;
      border: 0 !important;
      background: transparent !important;
      color: rgba(242, 244, 248, 0.92) !important;
      font: 550 13.5px/1.25 "SpotifyMixUI", "Segoe UI", system-ui, sans-serif !important;
      letter-spacing: -0.008em;
      transition:
        background-color 140ms ease,
        color 140ms ease,
        box-shadow 140ms ease,
        transform 160ms cubic-bezier(0.34, 1.56, 0.64, 1) !important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] > :is([role="menu"], ul) > li > :is([role="menuitem"], [role="menuitemcheckbox"], a, button):hover {
      background: color-mix(
        in srgb,
        rgb(var(--tempo-sp-ambient-1-rgb, 151, 213, 201)) 14%,
        rgba(255, 255, 255, 0.085)
      ) !important;
      color: #ffffff !important;
      box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.075) !important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] > :is([role="menu"], ul) > li > :is([role="menuitem"], [role="menuitemcheckbox"], a, button):active {
      transform: scale(0.985) !important;
      transition-duration: 75ms !important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] > :is([role="menu"], ul) > li > :is([role="menuitem"], [role="menuitemcheckbox"], a, button) svg {
      opacity: 0.6;
      transition: transform 170ms cubic-bezier(0.22, 1, 0.36, 1), opacity 140ms ease !important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] > :is([role="menu"], ul) > li > :is([role="menuitem"], [role="menuitemcheckbox"], a, button):hover svg {
      opacity: 1;
      transform: translate3d(1.5px, -1.5px, 0);
    }
    /* Active Private Session highlight */
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] [role="menuitemcheckbox"][aria-checked="true"] {
      color: var(--tempo-ink, var(--tempo-sp-accent, #83efdc)) !important;
      background: color-mix(in srgb, var(--tempo-ink, var(--tempo-sp-accent, #83efdc)) 13%, transparent) !important;
    }
    /* Subtle destructive cue on Log out ("Odhlásit") */
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] [data-testid="user-widget-dropdown-logout"] {
      color: rgba(246, 210, 214, 0.88) !important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] [data-testid="user-widget-dropdown-logout"]:hover {
      background: rgba(255, 92, 108, 0.15) !important;
      color: #ff949e !important;
      box-shadow: inset 0 0 0 1px rgba(255, 110, 124, 0.24) !important;
    }
    /* Remove Spotify's raw divider hairline above "Tvoje aktuality" (card container provides crisp separation) */
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] > :is([role="menu"], ul) > li:has([data-testid="user-widget-dropdown-logout"]),
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] > :is([role="menu"], ul) > li:has([data-testid="user-widget-dropdown-logout"])::after {
      border-bottom: 0 !important;
    }
    /* "Tvoje aktuality" elevated sub-card */
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] :is(.QcRz2QRl6_yDuIRsdxaH, .k8jsz_SoyJNqbiNfMDcp) {
      box-sizing: border-box !important;
      width: 100% !important;
      margin-top: 7px !important;
      padding: 10px 8px 6px !important;
      border-radius: 12px !important;
      border: 1px solid rgba(255, 255, 255, 0.07) !important;
      background: rgba(255, 255, 255, 0.032) !important;
      overflow: hidden !important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] :is(.PmujcXJaaoWYDUJ_Psms, .M3podY_tMTwmZI1HJvCT, [data-encore-id="menuSectionHeader"]) {
      margin: 0 !important;
      padding: 0 6px 8px !important;
      font: 700 12px/1.2 "SpotifyMixUITitleVariable", "SpotifyMixUI", "Segoe UI", system-ui, sans-serif !important;
      letter-spacing: 0.03em !important;
      text-transform: uppercase !important;
      color: rgba(255, 255, 255, 0.56) !important;
    }
    /* Sleek thin scrollbar for updates list (kills classic Windows ▲ / ▼ arrows!) */
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] :is(.KSQb6OKakHGMrz4qAXA1, .k8jsz_SoyJNqbiNfMDcp) {
      margin-inline: 0 !important;
      padding-right: 2px !important;
      max-height: min(30vh, 268px) !important;
      overflow-y: auto !important;
      overflow-x: hidden !important;
      scrollbar-width: thin !important;
      scrollbar-color: rgba(255, 255, 255, 0.16) transparent !important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] *::-webkit-scrollbar {
      width: 5px !important;
      height: 5px !important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] *::-webkit-scrollbar-button {
      display: none !important;
      width: 0 !important;
      height: 0 !important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] *::-webkit-scrollbar-track {
      background: transparent !important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] *::-webkit-scrollbar-thumb {
      background: rgba(255, 255, 255, 0.16) !important;
      border-radius: 9999px !important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] *::-webkit-scrollbar-thumb:hover {
      background: rgba(255, 255, 255, 0.30) !important;
    }
    /* Notification rows inside "Tvoje aktuality" */
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] :is(.KSQb6OKakHGMrz4qAXA1 li, .k8jsz_SoyJNqbiNfMDcp li) {
      list-style: none !important;
      margin: 2px 0 !important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] :is(.VkPB9YkIPRfxJbhjDBrh, .c6HPL2rnzeVBbpiUBz5T) {
      box-sizing: border-box !important;
      width: 100% !important;
      margin-inline: 0 !important;
      padding: 4px 6px !important;
      border-radius: 10px !important;
      background: transparent !important;
      transition: background-color 140ms ease, transform 160ms cubic-bezier(0.34, 1.56, 0.64, 1) !important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] :is(.VkPB9YkIPRfxJbhjDBrh, .c6HPL2rnzeVBbpiUBz5T):hover {
      background: rgba(255, 255, 255, 0.08) !important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] :is(.VkPB9YkIPRfxJbhjDBrh, .c6HPL2rnzeVBbpiUBz5T):active {
      transform: scale(0.985) !important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] :is(.VkPB9YkIPRfxJbhjDBrh, .c6HPL2rnzeVBbpiUBz5T) [data-encore-id="listRow"] {
      padding-block: 4px !important;
      padding-inline: 2px !important;
      min-block-size: 0 !important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] .Dq0DRhVIXTM70WnaPWzy {
      flex: none !important;
      transform: scale(0.88);
      transform-origin: center left;
    }
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] .BQTr93hsT42DmFCZzl_V {
      border-radius: 10px !important;
      overflow: hidden !important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] .d3cudcu_ycpURdQSq_UQ {
      outline-color: #16171d !important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] .K186g0ikG_nbGbZK3TCm {
      font-size: 12.8px !important;
      line-height: 1.38 !important;
      color: rgba(242, 244, 248, 0.9) !important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="user-widget-menu"] .hl5Ub4tsbCunqTMCDKER {
      color: rgba(186, 192, 206, 0.56) !important;
      font-size: 12px !important;
    }

    /* Tempo Settings Dialog (Dark Obsidian + Subtle Emerald Ambient) */
    #tempo-spotify-dialog {
      position: fixed;
      inset: 0;
      box-sizing: border-box;
      width: min(468px, calc(100vw - 32px));
      max-height: calc(100dvh - 44px);
      margin: auto;
      padding: 20px;
      border: 1px solid rgba(255, 255, 255, 0.11);
      border-radius: 16px;
      background:
        radial-gradient(ellipse 78% 36% at 18% 0%, rgba(30, 215, 96, 0.14) 0%, transparent 72%),
        rgba(14, 14, 18, 0.97);
      color: #f4f4f6;
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.72);
      font: 13.5px/1.42 "Segoe UI", system-ui, sans-serif;
      overflow: auto;
    }
    #tempo-spotify-dialog[open] {
      animation: tempo-sp-dialog-in 140ms var(--tempo-ease-out) both;
    }
    @keyframes tempo-sp-dialog-in {
      0% { opacity: 0; transform: translate3d(0, 8px, 0) scale(0.97); }
      100% { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
    }
    #tempo-spotify-dialog::backdrop {
      background: rgba(0, 0, 0, 0.68);
      backdrop-filter: blur(5px);
    }
    #tempo-spotify-dialog header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 14px;
    }
    .tempo-dlg-title-group {
      display: flex;
      align-items: center;
      gap: 9px;
      min-width: 0;
    }
    #tempo-spotify-dialog h2 {
      margin: 0;
      font-size: 19px;
      font-weight: 700;
      letter-spacing: -0.015em;
    }
    .tempo-dlg-version {
      display: inline-flex;
      align-items: center;
      padding: 2px 8px;
      border-radius: 9999px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      background: rgba(255, 255, 255, 0.065);
      color: rgba(235, 239, 246, 0.78);
      font: 600 11px/1.2 "Segoe UI", system-ui, sans-serif;
      font-variant-numeric: tabular-nums;
      letter-spacing: 0.02em;
    }
    .tempo-dlg-close {
      flex: none;
      width: 32px;
      height: 32px;
      padding: 0;
      border: 0;
      border-radius: 50%;
      background: rgba(255, 255, 255, 0.08);
      color: #f4f4f6;
      font: 21px/1 system-ui;
      cursor: pointer;
      transition: background-color 140ms ease;
    }
    .tempo-dlg-close:hover { background: rgba(255, 255, 255, 0.16); }

    .tempo-dlg-card {
      padding: 13px 14px;
      margin-bottom: 12px;
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 12px;
      background: rgba(255, 255, 255, 0.03);
    }
    .tempo-dlg-card--adblock {
      border-color: rgba(30, 215, 96, 0.16);
      background:
        radial-gradient(ellipse 90% 55% at 0% 0%, rgba(30, 215, 96, 0.07) 0%, transparent 70%),
        rgba(255, 255, 255, 0.03);
    }
    .tempo-dlg-card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 10px;
    }
    .tempo-dlg-card-label {
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: rgba(255, 255, 255, 0.54);
    }
    .tempo-dlg-pill {
      padding: 2px 8px;
      border-radius: 9999px;
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.01em;
      background: rgba(255, 255, 255, 0.08);
      color: rgba(255, 255, 255, 0.68);
      border: 1px solid rgba(255, 255, 255, 0.1);
      transition: background-color 150ms ease, color 150ms ease, border-color 150ms ease;
    }
    .tempo-dlg-pill[data-active="true"] {
      background: rgba(30, 215, 96, 0.16);
      color: #6ef09c;
      border-color: rgba(30, 215, 96, 0.34);
    }
    .tempo-dlg-switch-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      cursor: pointer;
      transition: opacity 150ms ease;
    }
    .tempo-dlg-switch-row--divider {
      margin-top: 12px;
      padding-top: 12px;
      border-top: 1px solid rgba(255, 255, 255, 0.07);
    }
    .tempo-dlg-switch-row--sub[data-disabled] {
      opacity: 0.45;
      cursor: not-allowed;
    }
    .tempo-dlg-switch:disabled {
      cursor: not-allowed;
    }
    .tempo-dlg-status {
      margin-top: 11px;
      padding-top: 9px;
      border-top: 1px solid rgba(255, 255, 255, 0.06);
      font-size: 11px;
      color: rgba(255, 255, 255, 0.56);
      font-variant-numeric: tabular-nums;
      line-height: 1.35;
    }

    /* Spotify AdBlock CSS Rules (toggled live via html[data-tempo-adblock="on"]) */
    html[data-tempo-adblock="on"] [data-testid="home-ads-container"],
    html[data-tempo-adblock="on"] [data-testid="home-ad-card"],
    html[data-tempo-adblock="on"] [data-testid="home-ad-video-asset"],
    html[data-tempo-adblock="on"] [data-testid="compact-advertiser-info"],
    html[data-tempo-adblock="on"] [data-testid="regular-advertiser-info"],
    html[data-tempo-adblock="on"] [data-testid="leaderboard-ad-element"],
    html[data-tempo-adblock="on"] #leaderboard-ad-element,
    html[data-tempo-adblock="on"] iframe[src*="leaderboard"],
    html[data-tempo-adblock="on"] iframe[src*="admocker"],
    html[data-tempo-adblock="on"] iframe[src*="doubleclick"],
    html[data-tempo-adblock="on"] [data-testid="billboard-ad"],
    html[data-tempo-adblock="on"] [data-testid="hpto-ad"],
    html[data-tempo-adblock="on"] [data-testid="ad-slot"],
    html[data-tempo-adblock="on"] [data-testid="scroll-card-ad"],
    html[data-tempo-adblock="on"] [data-testid="ad-companion-card"],
    html[data-tempo-adblock="on"] [data-testid="sponsored-playlist-header"],
    html[data-tempo-adblock="on"] .main-leaderboardComponent-container,
    html[data-tempo-adblock="on"] .main-billboardComponent-container,
    html[data-tempo-adblock="on"] .sponsor-container,
    html[data-tempo-adblock="on"] .Root__ads-container {
      display: none !important;
    }
    html[data-tempo-hide-upgrade="on"] [data-testid="upgrade-button"],
    html[data-tempo-hide-upgrade="on"] [data-testid="explore-premium-button"],
    html[data-tempo-hide-upgrade="on"] #global-nav-bar a[href*="/premium"],
    html[data-tempo-hide-upgrade="on"] a[data-testid="upgrade-button"] {
      display: none !important;
    }
    .tempo-dlg-switch-copy {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .tempo-dlg-switch-copy strong {
      font-size: 13.5px;
      font-weight: 600;
      color: #ffffff;
    }
    .tempo-dlg-switch-copy small {
      font-size: 11.5px;
      color: rgba(255, 255, 255, 0.56);
    }
    .tempo-dlg-switch {
      display: block;
      position: relative;
      flex: none;
      appearance: none;
      margin: 0;
      width: 36px;
      height: 20px;
      border-radius: 9999px;
      background: rgba(255, 255, 255, 0.22);
      cursor: pointer;
      transition: background-color 160ms ease;
    }
    .tempo-dlg-switch::after {
      content: '';
      position: absolute;
      inset: 2px auto auto 2px;
      width: 16px;
      height: 16px;
      border-radius: 50%;
      background: #f4f4f6;
      transition: transform 190ms cubic-bezier(0.34, 1.56, 0.64, 1), background-color 150ms ease;
    }
    .tempo-dlg-switch:checked { background: #1ed760; }
    .tempo-dlg-switch:checked::after { transform: translateX(16px); background: #0c1f13; }

    .tempo-dlg-footer {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-top: 4px;
    }
    .tempo-dlg-footer-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-left: auto;
    }
    .tempo-dlg-footer-ver {
      font-size: 11.5px;
      font-weight: 500;
      color: rgba(255, 255, 255, 0.44);
      font-variant-numeric: tabular-nums;
      letter-spacing: 0.01em;
    }
    .tempo-dlg-action {
      padding: 8px 14px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      border-radius: 9999px;
      background: rgba(255, 255, 255, 0.06);
      color: #f4f4f6;
      font: 600 12.5px/1 "Segoe UI", system-ui, sans-serif;
      cursor: pointer;
      transition: background-color 140ms ease, transform 120ms ease;
    }
    .tempo-dlg-action:hover { background: rgba(255, 255, 255, 0.13); }
    .tempo-dlg-action:active { transform: scale(0.97); }
    .tempo-dlg-action--primary {
      border-color: rgba(30, 215, 96, 0.35);
      background: rgba(30, 215, 96, 0.18);
      color: #ffffff;
    }
    .tempo-dlg-action--primary:hover { background: rgba(30, 215, 96, 0.28); }

    /* Modern Crafted Spotify Now-Playing Bar + Dynamic Album-Art Ambient
       (Restrained dark obsidian surface, photographic dual-tone ambient wash,
       monochrome-first sliders that adopt album hue on hover/scrub — zero AI neon) */
    :root {
      --tempo-sp-accent: hsl(220 14% 76%);
      --tempo-sp-accent-rgb: 188, 194, 206;
      --tempo-sp-ambient-1-rgb: 148, 158, 180;
      --tempo-sp-ambient-2-rgb: 112, 122, 146;
    }

    html:not([data-tempo-anim="off"]) [data-tempo-npb-shell="true"] {
      padding: 0 !important;
      background-color: transparent !important;
    }

    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] {
      position: relative !important;
      isolation: isolate;
      border-radius: 14px !important;
      background-color: #0d0d10 !important;
      background-image: none !important;
      padding: 4px 18px 4px 12px !important;
      box-shadow:
        inset 0 1px 0 rgba(255, 255, 255, 0.085),
        inset 0 0 0 1px rgba(255, 255, 255, 0.045),
        0 -8px 28px rgba(0, 0, 0, 0.46) !important;
      transition: box-shadow 360ms ease, background-color 360ms ease;
    }

    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] > :not(.tempo-sp-ambient) {
      position: relative;
      z-index: 1;
    }

    /* Let ambient shine cleanly through Spotify's next-gen inner bar container if active */
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="desktop-next-now-playing-bar"] {
      background-color: transparent !important;
      background-image: none !important;
    }

    .tempo-sp-ambient {
      position: absolute;
      inset: 0;
      z-index: 0;
      border-radius: inherit;
      overflow: hidden;
      pointer-events: none;
      contain: strict;
    }

    html[data-tempo-anim="off"] .tempo-sp-ambient,
    .tempo-sp-ambient[hidden] {
      display: none !important;
    }

    /* Subtle top specular hairline gently tinted by the album cover */
    .tempo-sp-ambient::after {
      content: '';
      position: absolute;
      inset: 0 0 auto 0;
      height: 1px;
      background: linear-gradient(
        90deg,
        rgba(var(--tempo-sp-ambient-1-rgb), 0.34) 0%,
        rgba(var(--tempo-sp-ambient-2-rgb), 0.22) 48%,
        rgba(255, 255, 255, 0.06) 100%
      );
      pointer-events: none;
    }

    .tempo-sp-ambient-layer {
      position: absolute;
      inset: 0;
      opacity: 0;
      transition: opacity 520ms var(--tempo-ease-out);
      pointer-events: none;
    }

    .tempo-sp-ambient-layer[data-active="true"] {
      opacity: 1;
    }

    /* Crisp Typography & Tabular Timestamps */
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="context-item-info-title"] a,
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="context-item-info-title"] {
      color: #f5f5f7 !important;
      font-weight: 600;
      letter-spacing: -0.01em;
    }

    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="context-item-info-subtitles"],
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="context-item-info-subtitles"] a,
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="now-playing-widget-v2-byline"] {
      color: rgba(255, 255, 255, 0.58);
      transition: color 150ms ease;
    }

    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="context-item-info-subtitles"] a:hover {
      color: #ffffff;
    }

    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="playback-position"],
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="playback-duration"] {
      font-variant-numeric: tabular-nums;
      font-size: 11px;
      letter-spacing: 0.01em;
      color: rgba(255, 255, 255, 0.5);
    }

    /* Refined Tactile Controls with Quiet Circular Hover Wells */
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="player-controls"] button,
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="volume-bar-toggle-mute-button"],
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="add-button"],
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="lyrics-button"],
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="control-button-queue"],
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="control-button-npv"],
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="fullscreen-mode-button"],
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="pip-toggle-button"] {
      position: relative;
      border-radius: 50% !important;
      transition:
        scale 220ms cubic-bezier(0.34, 1.56, 0.64, 1),
        color 150ms ease,
        background-color 160ms ease,
        box-shadow 200ms ease,
        opacity 150ms ease !important;
    }

    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="control-button-playpause"] {
      border-radius: 9999px !important;
      overflow: visible !important;
      box-shadow: 0 2px 10px rgba(0, 0, 0, 0.34);
    }

    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="control-button-playpause"]::after {
      content: '';
      position: absolute;
      top: 50%;
      left: 50%;
      width: 34px;
      height: 34px;
      margin: -17px 0 0 -17px;
      border-radius: 50%;
      border: 1.5px solid rgba(var(--tempo-sp-accent-rgb), 0.62);
      opacity: 0;
      pointer-events: none;
      transform: scale(0.84);
    }

    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="control-button-playpause"]:not([disabled]):not([aria-disabled="true"]):hover {
      scale: 1.07 !important;
      box-shadow:
        0 4px 16px rgba(0, 0, 0, 0.44),
        0 0 18px rgba(var(--tempo-sp-accent-rgb), 0.20);
    }

    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="control-button-playpause"]:not([disabled]):not([aria-disabled="true"]):active {
      scale: 0.92 !important;
      transition-duration: 85ms !important;
    }

    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="control-button-playpause"][data-tempo-sp-anim="play"] {
      animation: tempo-sp-play-pop 320ms cubic-bezier(0.34, 1.56, 0.64, 1);
    }

    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="control-button-playpause"][data-tempo-sp-anim="play"]::after {
      animation: tempo-sp-play-ripple 440ms cubic-bezier(0.16, 1, 0.3, 1) forwards;
    }

    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="player-controls"] button:not([data-testid="control-button-playpause"]):not([disabled]):not([aria-disabled="true"]):hover,
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="volume-bar-toggle-mute-button"]:hover,
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="add-button"]:hover,
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="lyrics-button"]:hover,
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="control-button-queue"]:hover,
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="control-button-npv"]:hover,
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="pip-toggle-button"]:hover,
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="fullscreen-mode-button"]:hover {
      scale: 1.08 !important;
      background-color: rgba(255, 255, 255, 0.085) !important;
      color: #ffffff !important;
    }

    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="player-controls"] button:not([data-testid="control-button-playpause"]):not([disabled]):not([aria-disabled="true"]):active,
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="volume-bar-toggle-mute-button"]:active,
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="add-button"]:active,
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="lyrics-button"]:active,
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="control-button-queue"]:active,
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="control-button-npv"]:active,
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="pip-toggle-button"]:active,
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="fullscreen-mode-button"]:active {
      scale: 0.9 !important;
      transition-duration: 85ms !important;
    }

    /* Harmonize active toggle buttons (Shuffle, Repeat, Lyrics, Queue, NPV) with dynamic album accent */
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="control-button-shuffle"][aria-checked="true"],
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="control-button-repeat"][aria-checked="true"],
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="control-button-repeat"][aria-checked="mixed"],
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="lyrics-button"][data-active="true"],
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="control-button-queue"][data-active="true"],
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="control-button-npv"][data-active="true"] {
      --toggle-button-active-color: var(--tempo-sp-accent);
      --toggle-button-active-hover-color: #ffffff;
      --toggle-button-indicator-color: var(--tempo-sp-accent);
      color: var(--tempo-sp-accent) !important;
    }

    [data-tempo-sp-anim="prev"] svg { animation: tempo-sp-kick-left 280ms cubic-bezier(0.34, 1.56, 0.64, 1); }
    [data-tempo-sp-anim="next"] svg { animation: tempo-sp-kick-right 280ms cubic-bezier(0.34, 1.56, 0.64, 1); }
    [data-tempo-sp-anim="shuffle"] svg { animation: tempo-sp-shuffle-hop 340ms cubic-bezier(0.34, 1.56, 0.64, 1); }
    [data-tempo-sp-anim="repeat"] svg { animation: tempo-sp-repeat-spin 400ms cubic-bezier(0.22, 1, 0.36, 1); }
    [data-tempo-sp-anim="like"] svg { animation: tempo-sp-like-pop 360ms cubic-bezier(0.34, 1.56, 0.64, 1); }
    [data-tempo-sp-anim="vol"] svg { animation: tempo-sp-vol-pop 260ms cubic-bezier(0.34, 1.56, 0.64, 1); }

    /* Monochrome-First Sliders with Tactile Scrub Physics & Spring Choreography
       (crisp played fill on translucent track; expands smoothly on hover/drag with
        velocity-reactive liquid thumb, subtle active sheen, hover caret, and landing ripple) */
    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"] {
      position: relative;
      height: 18px !important;
      display: flex !important;
      align-items: center !important;
      overflow: visible !important;
    }

    /* Hide Spotify's native duplicate timestamp pill so only Tempo's animated pill renders */
    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"] [data-testid="progress-label"] {
      display: none !important;
      opacity: 0 !important;
      visibility: hidden !important;
    }

    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"] [data-testid="progress-bar"],
    html:not([data-tempo-anim="off"]) [data-testid="volume-bar"] [data-testid="progress-bar"] {
      --bg-color: #494b51 !important;
      --mg-color: #60636a !important;
      --fg-color: color-mix(in srgb,var(--tempo-ink,#fff) 68%,white) !important;
      --is-active-fg-color: color-mix(in srgb,var(--tempo-ink,#fff) 68%,white) !important;
      --progress-bar-height: 4px !important;
      position: relative !important;
      overflow: visible !important;
    }

    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"]:hover [data-testid="progress-bar"],
    html:not([data-tempo-anim="off"]) [data-testid="volume-bar"]:hover [data-testid="progress-bar"] {
      --bg-color: #494b51 !important;
      --mg-color: #60636a !important;
      --is-active-fg-color: color-mix(in srgb,var(--tempo-ink,#fff) 68%,white) !important;
      --progress-bar-height: 6px !important;
    }

    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"][data-tempo-scrubbing="true"] [data-testid="progress-bar"],
    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"][data-tempo-seek-glide="true"] [data-testid="progress-bar"],
    html:not([data-tempo-anim="off"]) [data-testid="volume-bar"][data-tempo-scrubbing="true"] [data-testid="progress-bar"],
    html:not([data-tempo-anim="off"]) [data-testid="volume-bar"][data-tempo-seek-glide="true"] [data-testid="progress-bar"] {
      --bg-color: #494b51 !important;
      --mg-color: #60636a !important;
      --fg-color: color-mix(in srgb,var(--tempo-ink,#fff) 68%,white) !important;
      --is-active-fg-color: color-mix(in srgb,var(--tempo-ink,#fff) 68%,white) !important;
      --progress-bar-height: 8px !important;
    }

    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"] [data-testid="progress-bar-background"],
    html:not([data-tempo-anim="off"]) [data-testid="volume-bar"] [data-testid="progress-bar-background"] {
      overflow: visible !important;
      transition:
        height 220ms cubic-bezier(0.22, 1, 0.36, 1),
        border-radius 220ms cubic-bezier(0.22, 1, 0.36, 1),
        background-color 180ms ease,
        box-shadow 220ms ease !important;
    }

    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"] [data-testid="progress-bar-background"] > div:not([data-testid="progress-bar-handle"]):not([data-progress-tooltip-anchor]),
    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"] [data-testid="progress-bar-background"] > div:not([data-testid="progress-bar-handle"]):not([data-progress-tooltip-anchor]) > div,
    html:not([data-tempo-anim="off"]) [data-testid="volume-bar"] [data-testid="progress-bar-background"] > div:not([data-testid="progress-bar-handle"]):not([data-progress-tooltip-anchor]),
    html:not([data-tempo-anim="off"]) [data-testid="volume-bar"] [data-testid="progress-bar-background"] > div:not([data-testid="progress-bar-handle"]):not([data-progress-tooltip-anchor]) > div {
      height: 100% !important;
      border-radius: 9999px !important;
    }

    /* Smooth liquid glide on click-to-seek (overrides Spotify's instant snap while clicking,
       then yields immediately to 1:1 tracking if the user starts dragging) */
    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"][data-tempo-seek-glide="true"] [data-testid="progress-bar-background"] > div:not([data-testid="progress-bar-handle"]):not([data-progress-tooltip-anchor]) > div {
      transition:
        transform 270ms cubic-bezier(0.22, 1, 0.36, 1),
        background-color 180ms ease !important;
    }

    /* Volume slider always tracks 1:1 with zero rubber-band lag during drag or wheel */
    html:not([data-tempo-anim="off"]) [data-testid="volume-bar"] [data-testid="progress-bar-background"] > div:not([data-testid="progress-bar-handle"]):not([data-progress-tooltip-anchor]) > div {
      transition: none !important;
    }

    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"]:hover [data-testid="progress-bar-background"] {
      box-shadow: 0 0 12px rgba(var(--tempo-sp-accent-rgb), 0.16);
    }

    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"][data-tempo-scrubbing="true"] [data-testid="progress-bar-background"],
    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"][data-tempo-seek-glide="true"] [data-testid="progress-bar-background"] {
      box-shadow:
        0 0 0 1px rgba(var(--tempo-sp-accent-rgb), 0.22),
        0 0 18px rgba(var(--tempo-sp-accent-rgb), 0.34);
    }

    /* Spring-blooming thumb (only playback progressbar needs linear left interpolation;
       volume handle MUST track 1:1 with zero left transition lag!) */
    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"] [data-testid="progress-bar-handle"],
    html:not([data-tempo-anim="off"]) [data-testid="volume-bar"] [data-testid="progress-bar-handle"] {
      display: flex !important;
      width: 13px !important;
      height: 13px !important;
      margin-left: -6.5px !important;
      background-color: #ffffff !important;
      opacity: 1 !important;
      pointer-events: none;
      transform: translateY(-50%) scale(0.74);
      box-shadow:
        0 0 0 2px rgba(0,0,0,.62),
        0 2px 8px rgba(0, 0, 0, 0.56) !important;
      transition:
        opacity 140ms ease,
        transform 180ms cubic-bezier(0.22, 1, 0.36, 1),
        box-shadow 160ms ease !important;
      will-change: transform, opacity;
    }

    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"] [data-testid="progress-bar-handle"] {
      transition:
        left var(--progress-bar-duration, 200ms) linear,
        opacity 160ms ease,
        transform 240ms cubic-bezier(0.34, 1.56, 0.64, 1),
        box-shadow 200ms ease !important;
    }

    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"]:hover [data-testid="progress-bar-handle"],
    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"]:focus-within [data-testid="progress-bar-handle"],
    html:not([data-tempo-anim="off"]) [data-testid="volume-bar"]:hover [data-testid="progress-bar-handle"],
    html:not([data-tempo-anim="off"]) [data-testid="volume-bar"]:focus-within [data-testid="progress-bar-handle"] {
      opacity: 1 !important;
      transform: translateY(-50%) scale(1.06);
    }

    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"][data-tempo-scrubbing="true"] [data-testid="progress-bar-handle"] {
      opacity: 1 !important;
      transform: translateY(-50%) scale(var(--tempo-knob-sx, 1.24), var(--tempo-knob-sy, 1.24)) skewX(var(--tempo-knob-skew, 0deg)) !important;
      box-shadow:
        0 0 0 4px rgba(var(--tempo-sp-accent-rgb), 0.42),
        0 0 18px rgba(var(--tempo-sp-accent-rgb), 0.48),
        0 3px 12px rgba(0, 0, 0, 0.66) !important;
      transition:
        opacity 120ms ease,
        box-shadow 180ms ease !important;
    }

    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"][data-tempo-seek-glide="true"] [data-testid="progress-bar-handle"] {
      opacity: 1 !important;
      transform: translateY(-50%) scale(var(--tempo-knob-sx, 1.26), var(--tempo-knob-sy, 1.12)) skewX(var(--tempo-knob-skew, 0deg)) !important;
      box-shadow:
        0 0 0 4px rgba(var(--tempo-sp-accent-rgb), 0.44),
        0 0 18px rgba(var(--tempo-sp-accent-rgb), 0.50),
        0 3px 12px rgba(0, 0, 0, 0.66) !important;
      transition:
        left 270ms cubic-bezier(0.22, 1, 0.36, 1),
        opacity 140ms ease,
        transform 240ms cubic-bezier(0.22, 1, 0.36, 1),
        box-shadow 180ms ease !important;
    }

    html:not([data-tempo-anim="off"]) [data-testid="volume-bar"][data-tempo-scrubbing="true"] [data-testid="progress-bar-handle"] {
      opacity: 1 !important;
      transform: translateY(-50%) scale(1.2) !important;
      box-shadow:
        0 0 0 3.5px rgba(var(--tempo-sp-accent-rgb), 0.42),
        0 2px 10px rgba(0, 0, 0, 0.64) !important;
      transition:
        opacity 100ms ease,
        box-shadow 140ms ease !important;
    }

    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"][data-tempo-seek-settle="true"] [data-testid="progress-bar-handle"] {
      animation: tempo-sp-knob-settle 340ms cubic-bezier(0.22, 1, 0.36, 1);
    }

    /* Tactile overlays mounted inside playback progress bar (zero extra layout cost) */
    .tempo-sp-scrub-fx {
      position: absolute;
      inset: 0;
      pointer-events: none;
      overflow: visible;
      z-index: 4;
    }

    .tempo-sp-scrub-sheen-clip {
      position: absolute;
      top: 50%;
      left: 0;
      width: var(--progress-bar-transform, 0%);
      height: var(--progress-bar-height, 4px);
      transform: translateY(-50%);
      border-radius: 9999px;
      overflow: hidden;
      opacity: 0;
      transition:
        opacity 180ms ease,
        height 220ms cubic-bezier(0.22, 1, 0.36, 1);
    }

    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"][data-tempo-seek-glide="true"] .tempo-sp-scrub-sheen-clip {
      opacity: 1;
      transition:
        width 270ms cubic-bezier(0.22, 1, 0.36, 1),
        opacity 160ms ease,
        height 220ms cubic-bezier(0.22, 1, 0.36, 1);
    }

    .tempo-sp-scrub-sheen {
      position: absolute;
      inset: 0;
      background: linear-gradient(
        90deg,
        transparent 0%,
        rgba(255, 255, 255, 0.16) 35%,
        rgba(255, 255, 255, 0.52) 52%,
        rgba(255, 255, 255, 0.14) 68%,
        transparent 100%
      );
      background-size: 220% 100%;
      mix-blend-mode: overlay;
    }

    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"][data-tempo-scrubbing="true"] .tempo-sp-scrub-sheen-clip {
      opacity: 1;
    }

    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"][data-tempo-scrubbing="true"] .tempo-sp-scrub-sheen,
    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"][data-tempo-seek-glide="true"] .tempo-sp-scrub-sheen {
      animation: tempo-sp-scrub-shimmer 1.15s linear infinite;
    }

    .tempo-sp-hover-caret {
      position: absolute;
      top: 50%;
      left: var(--tempo-hover-pct, 0%);
      width: 2px;
      height: 11px;
      border-radius: 9999px;
      background: rgba(255, 255, 255, 0.78);
      box-shadow: 0 0 8px rgba(var(--tempo-sp-accent-rgb), 0.55);
      transform: translate(-50%, -50%) scaleY(0.5);
      opacity: 0;
      transition:
        opacity 140ms ease,
        transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
      will-change: left, opacity, transform;
    }

    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"][data-tempo-hovering="true"]:not([data-tempo-scrubbing="true"]):not([data-tempo-seek-glide="true"]) .tempo-sp-hover-caret {
      opacity: 1;
      transform: translate(-50%, -50%) scaleY(1);
    }

    .tempo-sp-seek-pulse {
      position: absolute;
      top: 50%;
      left: var(--tempo-pulse-pct, 0%);
      width: 14px;
      height: 14px;
      border-radius: 50%;
      border: 1.75px solid rgba(var(--tempo-sp-accent-rgb), 0.85);
      background: rgba(var(--tempo-sp-accent-rgb), 0.22);
      transform: translate(-50%, -50%) scale(0.55);
      opacity: 0;
      pointer-events: none;
      will-change: transform, opacity;
    }

    .tempo-sp-seek-pulse[data-active="true"] {
      animation: tempo-sp-seek-ring 440ms cubic-bezier(0.16, 1, 0.3, 1) forwards;
    }

    /* Subtle elapsed-time emphasis while scrubbing so numbers feel linked to the bar */
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="playback-position"] {
      transition: color 160ms ease, transform 200ms cubic-bezier(0.22, 1, 0.36, 1);
      transform-origin: right center;
    }

    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"][data-tempo-scrubbing-bar="true"] [data-testid="playback-position"] {
      color: #ffffff !important;
      transform: scale(1.06);
    }

    @keyframes tempo-sp-scrub-shimmer {
      0% { background-position: 180% 0; }
      100% { background-position: -80% 0; }
    }

    @keyframes tempo-sp-knob-settle {
      0% { transform: translateY(-50%) scale(1.26); }
      45% { transform: translateY(-50%) scale(0.92); }
      78% { transform: translateY(-50%) scale(1.1); }
      100% { transform: translateY(-50%) scale(1.06); }
    }

    @keyframes tempo-sp-seek-ring {
      0% { opacity: 0.9; transform: translate(-50%, -50%) scale(0.65); }
      100% { opacity: 0; transform: translate(-50%, -50%) scale(2.55); }
    }

    /* Elevated Album Artwork with Hairline Rim */
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] :is([data-testid="now-playing-widget"], [data-testid="now-playing-widget-v2"]) img {
      transition: transform 240ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 220ms ease !important;
      border-radius: 7px !important;
      box-shadow:
        0 0 0 1px rgba(255, 255, 255, 0.085),
        0 6px 18px rgba(0, 0, 0, 0.48);
    }

    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] :is([data-testid="now-playing-widget"], [data-testid="now-playing-widget-v2"]) img:hover {
      transform: scale(1.045);
      box-shadow:
        0 0 0 1px rgba(255, 255, 255, 0.14),
        0 8px 22px rgba(0, 0, 0, 0.56);
    }

    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-tempo-track-enter="a"] img {
      animation: tempo-sp-art-in-a 280ms var(--tempo-ease-out) both;
    }
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-tempo-track-enter="b"] img {
      animation: tempo-sp-art-in-b 280ms var(--tempo-ease-out) both;
    }

    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-tempo-track-enter="a"] [data-testid="context-item-info-title"] {
      animation: tempo-sp-text-in-a 260ms var(--tempo-ease-out) 32ms both;
    }
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-tempo-track-enter="b"] [data-testid="context-item-info-title"] {
      animation: tempo-sp-text-in-b 260ms var(--tempo-ease-out) 32ms both;
    }

    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-tempo-track-enter="a"] [data-testid="context-item-info-subtitles"],
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-tempo-track-enter="a"] [data-testid="now-playing-widget-v2-byline"] {
      animation: tempo-sp-sub-in-a 250ms var(--tempo-ease-out) 62ms both;
    }
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-tempo-track-enter="b"] [data-testid="context-item-info-subtitles"],
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-tempo-track-enter="b"] [data-testid="now-playing-widget-v2-byline"] {
      animation: tempo-sp-sub-in-b 250ms var(--tempo-ease-out) 62ms both;
    }

    .tempo-sp-tooltip {
      position: fixed;
      left: 0;
      top: 0;
      z-index: 999999;
      contain: layout style;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 4px 9px;
      border-radius: 8px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      background: rgba(16, 16, 20, 0.96);
      box-shadow: 0 8px 22px rgba(0, 0, 0, 0.58);
      color: #f4f4f6;
      font: 600 11px/1.2 "Segoe UI", system-ui, sans-serif;
      font-variant-numeric: tabular-nums;
      letter-spacing: 0.02em;
      pointer-events: none;
      opacity: 0;
      transform-origin: center bottom;
      transform: translate3d(var(--tempo-tip-x, -9999px), var(--tempo-tip-y, -9999px), 0) translate(-50%, 5px) scale(0.92) rotate(var(--tempo-tip-tilt, 0deg));
      transition:
        opacity 140ms ease,
        border-color 180ms ease,
        box-shadow 180ms ease;
      white-space: nowrap;
      will-change: transform, opacity;
    }

    .tempo-sp-tooltip[data-visible="true"] {
      opacity: 1;
      transform: translate3d(var(--tempo-tip-x, -9999px), var(--tempo-tip-y, -9999px), 0) translate(-50%, 0) scale(1) rotate(var(--tempo-tip-tilt, 0deg));
    }

    .tempo-sp-tooltip[data-scrubbing="true"] {
      border-color: rgba(var(--tempo-sp-accent-rgb), 0.42);
      box-shadow:
        0 10px 26px rgba(0, 0, 0, 0.66),
        0 0 16px rgba(var(--tempo-sp-accent-rgb), 0.22);
      transform: translate3d(var(--tempo-tip-x, -9999px), var(--tempo-tip-y, -9999px), 0) translate(-50%, -4px) scale(1.06) rotate(var(--tempo-tip-tilt, 0deg));
      transition:
        opacity 120ms ease,
        border-color 160ms ease,
        box-shadow 160ms ease;
    }

    .tempo-sp-tooltip-delta {
      font-size: 10px;
      font-weight: 600;
      color: var(--tempo-sp-accent);
      opacity: 0.92;
    }
    .tempo-sp-tooltip-delta[hidden] { display: none !important; }

    @keyframes tempo-sp-play-pop-a { 0% { transform: scale(0.88); } 48% { transform: scale(1.13); } 76% { transform: scale(0.98); } 100% { transform: scale(1); } }
    @keyframes tempo-sp-play-pop-b { 0% { transform: scale(0.88); } 48% { transform: scale(1.13); } 76% { transform: scale(0.98); } 100% { transform: scale(1); } }
    @keyframes tempo-sp-play-icon-a { 0% { transform: scale(0.56) rotate(-22deg); opacity: 0.55; } 56% { transform: scale(1.15) rotate(5deg); opacity: 1; } 100% { transform: scale(1) rotate(0deg); opacity: 1; } }
    @keyframes tempo-sp-play-icon-b { 0% { transform: scale(0.56) rotate(-22deg); opacity: 0.55; } 56% { transform: scale(1.15) rotate(5deg); opacity: 1; } 100% { transform: scale(1) rotate(0deg); opacity: 1; } }
    @keyframes tempo-sp-play-ripple-a { 0% { opacity: 0.82; transform: scale(0.86); } 100% { opacity: 0; transform: scale(1.74); } }
    @keyframes tempo-sp-play-ripple-b { 0% { opacity: 0.82; transform: scale(0.86); } 100% { opacity: 0; transform: scale(1.74); } }
    @keyframes tempo-sp-btn-pulse-a { 0% { opacity: 0.52; transform: scale(0.58); } 100% { opacity: 0; transform: scale(1.38); } }
    @keyframes tempo-sp-btn-pulse-b { 0% { opacity: 0.52; transform: scale(0.58); } 100% { opacity: 0; transform: scale(1.38); } }
    @keyframes tempo-sp-kick-left-a { 0% { transform: translate3d(0, 0, 0) scale(1); } 36% { transform: translate3d(-5.5px, 0, 0) scale(0.91); } 72% { transform: translate3d(1.6px, 0, 0) scale(1.08); } 100% { transform: translate3d(0, 0, 0) scale(1); } }
    @keyframes tempo-sp-kick-left-b { 0% { transform: translate3d(0, 0, 0) scale(1); } 36% { transform: translate3d(-5.5px, 0, 0) scale(0.91); } 72% { transform: translate3d(1.6px, 0, 0) scale(1.08); } 100% { transform: translate3d(0, 0, 0) scale(1); } }
    @keyframes tempo-sp-kick-right-a { 0% { transform: translate3d(0, 0, 0) scale(1); } 36% { transform: translate3d(5.5px, 0, 0) scale(0.91); } 72% { transform: translate3d(-1.6px, 0, 0) scale(1.08); } 100% { transform: translate3d(0, 0, 0) scale(1); } }
    @keyframes tempo-sp-kick-right-b { 0% { transform: translate3d(0, 0, 0) scale(1); } 36% { transform: translate3d(5.5px, 0, 0) scale(0.91); } 72% { transform: translate3d(-1.6px, 0, 0) scale(1.08); } 100% { transform: translate3d(0, 0, 0) scale(1); } }
    @keyframes tempo-sp-shuffle-hop-a { 0% { transform: scale(0.86) rotate(0deg); } 42% { transform: translate3d(0, -2.5px, 0) scale(1.18) rotate(-14deg); } 74% { transform: translate3d(0, 1px, 0) scale(0.95) rotate(8deg); } 100% { transform: translate3d(0, 0, 0) scale(1) rotate(0deg); } }
    @keyframes tempo-sp-shuffle-hop-b { 0% { transform: scale(0.86) rotate(0deg); } 42% { transform: translate3d(0, -2.5px, 0) scale(1.18) rotate(-14deg); } 74% { transform: translate3d(0, 1px, 0) scale(0.95) rotate(8deg); } 100% { transform: translate3d(0, 0, 0) scale(1) rotate(0deg); } }
    @keyframes tempo-sp-repeat-spin-a { 0% { transform: rotate(0deg) scale(0.88); } 54% { transform: rotate(225deg) scale(1.16); } 82% { transform: rotate(378deg) scale(0.97); } 100% { transform: rotate(360deg) scale(1); } }
    @keyframes tempo-sp-repeat-spin-b { 0% { transform: rotate(0deg) scale(0.88); } 54% { transform: rotate(225deg) scale(1.16); } 82% { transform: rotate(378deg) scale(0.97); } 100% { transform: rotate(360deg) scale(1); } }
    @keyframes tempo-sp-like-pop { 0% { transform: scale(0.88); } 45% { transform: scale(1.24); } 75% { transform: scale(0.94); } 100% { transform: scale(1); } }
    @keyframes tempo-sp-vol-pop { 0% { transform: scale(0.9); } 45% { transform: scale(1.16); } 100% { transform: scale(1); } }
    @keyframes tempo-sp-art-in-a { 0% { opacity: 0.85; transform: scale(0.985); } 100% { opacity: 1; transform: translate3d(0, 0, 0) scale(1); } }
    @keyframes tempo-sp-art-in-b { 0% { opacity: 0.85; transform: scale(0.985); } 100% { opacity: 1; transform: translate3d(0, 0, 0) scale(1); } }
    @keyframes tempo-sp-text-in-a { 0% { opacity: 0; transform: translate3d(calc(var(--tempo-track-dir, 1) * 7px), 0, 0); } 100% { opacity: 1; transform: translate3d(0, 0, 0); } }
    @keyframes tempo-sp-text-in-b { 0% { opacity: 0; transform: translate3d(calc(var(--tempo-track-dir, 1) * 7px), 0, 0); } 100% { opacity: 1; transform: translate3d(0, 0, 0); } }
    @keyframes tempo-sp-sub-in-a { 0% { opacity: 0; transform: translate3d(calc(var(--tempo-track-dir, 1) * 5px), 0, 0); } 100% { opacity: 1; transform: translate3d(0, 0, 0); } }
    @keyframes tempo-sp-sub-in-b { 0% { opacity: 0; transform: translate3d(calc(var(--tempo-track-dir, 1) * 5px), 0, 0); } 100% { opacity: 1; transform: translate3d(0, 0, 0); } }

    .tempo-sp-quality-btn {
      display:inline-flex; align-items:center; justify-content:center; flex:none; gap:6px;
      height:28px; padding:0 10px; margin-inline:2px 6px; cursor:pointer;
      border:1px solid #78e7db40; border-radius:999px!important; background:#63e5d511;
      color:#effffc; font:650 11px/1 "Segoe UI",sans-serif; letter-spacing:.25px;
      transition:background .15s,border-color .15s;
    }
    .tempo-sp-quality-btn:hover,.tempo-sp-quality-btn[data-open] {background:#65e8d922;border-color:#76ede18c}
    .tempo-sp-quality-svg {color:#77ebda;flex:none}
    .tempo-sp-quality-rate {font-weight:500;color:#bccec9;font-variant-numeric:tabular-nums}
    @media(max-width:1050px){.tempo-sp-quality-rate{display:none}}
    .tempo-sp-quality-popover {
      position:fixed; z-index:10000010; width:min(322px,calc(100vw - 24px));
      max-height:calc(100vh - 120px); overflow:auto; box-sizing:border-box;
      padding:10px; border-radius:18px; border:1px solid #ffffff20;
      background:radial-gradient(ellipse at 0% 0%,#22423f 0%,transparent 42%),#16181c;
      color:#f6faf9; box-shadow:0 14px 40px #0008,0 3px 8px #0003;
      font:400 13px/1.35 "Segoe UI",system-ui,sans-serif;user-select:none;transform-origin:bottom;
    }
    .tempo-sp-quality-btn[hidden],.tempo-sp-quality-popover[hidden],.tempo-sp-quality-option[hidden],.tempo-sp-quality-rate[hidden]{display:none!important}
    @media(prefers-reduced-motion:no-preference){
      html:not([data-tempo-anim="off"]) .tempo-sp-quality-popover[data-open]{animation:tempo-sp-quality-pop .16s ease-out}
    }
    @keyframes tempo-sp-quality-pop{from{opacity:0;transform:translateY(5px) scale(.985)}}
    .tempo-sp-quality-header,.tempo-sp-quality-heading,.tempo-sp-quality-option,.tempo-sp-quality-option-text{display:flex;align-items:center}
    .tempo-sp-quality-header{justify-content:space-between;padding:7px 8px 15px;gap:6px}
    .tempo-sp-quality-heading{gap:9px;font-size:16px;font-weight:650;letter-spacing:-.3px}
    .tempo-sp-quality-heading svg{width:21px;height:21px}
    .tempo-sp-quality-live-badge{border-radius:8px;color:#8ef2df;background:#71efda17;padding:4px 8px;font-size:11px;font-weight:650}
    .tempo-sp-quality-list{display:grid;gap:3px}
    .tempo-sp-quality-option{
      box-sizing:border-box;width:100%;min-height:48px;gap:11px;padding:8px 11px;
      background:transparent;border:1px solid transparent;border-radius:11px;
      font:inherit;text-align:left;color:#e9edee;cursor:pointer;transition:background .14s;
    }
    .tempo-sp-quality-option:hover{background:#ffffff0b}
    .tempo-sp-quality-option[aria-pressed="true"]{background:#64ebd617;border-color:#73eddb52;color:#98f5e5}
    .tempo-sp-quality-option:focus-visible,.tempo-sp-quality-btn:focus-visible{outline:2px solid #72ebd9;outline-offset:1px}
    .tempo-sp-quality-option-text{flex:1;justify-content:space-between;gap:5px;flex-wrap:wrap}
    .tempo-sp-quality-option-label{font-size:13px;font-weight:600}
    .tempo-sp-quality-option-desc{font-size:12px;color:#abb4bd;font-variant-numeric:tabular-nums}
    .tempo-sp-quality-option[aria-pressed="true"] .tempo-sp-quality-option-desc{color:#bce6df}
    .tempo-sp-quality-meter{flex:none;color:#a2adb6}
    .tempo-sp-quality-option[aria-pressed="true"] .tempo-sp-quality-meter{color:#78ead6}
    .tempo-sp-quality-radio{width:16px;height:16px;flex:none;display:grid;place-items:center}
    .tempo-sp-quality-option[aria-pressed="true"] .tempo-sp-quality-radio:after{content:"";width:5px;height:10px;border:solid #80efda;border-width:0 2px 2px 0;transform:translateY(-1px) rotate(45deg)}
    .tempo-sp-quality-footer{display:grid;gap:4px;border-top:1px solid #ffffff15;margin:7px 6px 0;padding:12px 3px 5px}
    .tempo-sp-quality-telemetry{font-size:12px;color:#dee6e6}
    .tempo-sp-quality-note{font-size:11.5px;color:#a3aeb6}
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] > .tempo-old-cover {position:absolute!important;z-index:2!important}
    .tempo-colors{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px;font-weight:600}
    .tempo-colors label{margin-right:auto}
    .tempo-colors select{color-scheme:dark;color:#f6fafb;background:#24272b;border:1px solid #ffffff24;border-radius:8px;padding:6px 9px;font:inherit}
    .tempo-colors input[type=color]{width:32px;height:30px;border:0;padding:1px;background:none;cursor:pointer}
    .tempo-colors input[hidden]{display:none!important}
    html[data-tempo-colors="album"]{--tempo-tone:var(--tempo-sp-accent,#82e7d6)}
    html[data-tempo-colors="custom"]{--tempo-tone:var(--tempo-custom)}
    html[data-tempo-colors]:not([data-tempo-colors="classic"]):not([data-tempo-anim="off"]){
      --tempo-ink:color-mix(in srgb,var(--tempo-tone) 64%,white);
      --tempo-wash:color-mix(in srgb,var(--tempo-tone) 16%,transparent);
      --tempo-edge:color-mix(in srgb,var(--tempo-ink) 35%,transparent);
    }
    html:not([data-tempo-anim="off"]) [data-tempo-npb-shell="true"]{box-sizing:border-box;padding:0 6px 4px!important}
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"]{
      box-sizing:border-box;min-width:0;border-radius:18px!important;
      background-color:#101217!important;
      box-shadow:inset 0 0 0 1px #ffffff18,inset 0 1px #ffffff0a,0 -3px 14px #0004!important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] :is([data-testid="now-playing-widget"],[data-testid="now-playing-widget-v2"]) img{border-radius:10px!important}
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] :is([data-testid="playback-position"],[data-testid="playback-duration"]){font-variant-numeric:tabular-nums;font-size:11px}
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="control-button-playpause"]{
      background-color:var(--tempo-ink,#fff)!important;color:#0c1015!important;
      box-shadow:0 0 0 4px var(--tempo-wash,#ffffff0c),0 3px 10px #0004;
    }
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="control-button-playpause"] svg{color:#0c1015!important;fill:currentColor}

    @media(prefers-reduced-motion:no-preference){
      html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="control-button-playpause"]{transition:background-color .55s ease,box-shadow .45s ease,transform .15s ease!important}
      html:not([data-tempo-anim="off"]) :is(.tempo-sp-quality-svg,.tempo-sp-quality-meter,.tempo-sp-quality-live-badge){transition:color .55s ease,background-color .55s ease}
    }
    html:is([data-tempo-colors="album"],[data-tempo-colors="custom"]):not([data-tempo-anim="off"]) :is([data-testid="now-playing-bar"],#global-nav-bar,#queue-panel,main,[data-testid="left-sidebar"]){
      --text-bright-accent:var(--tempo-ink);--essential-bright-accent:var(--tempo-ink);
    }
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] :is(button[aria-checked="true"],button[aria-checked="mixed"],button[data-active="true"]):not([data-testid="control-button-playpause"]){color:var(--tempo-ink,var(--tempo-sp-accent))!important}
    html:not([data-tempo-anim="off"]) :is(.tempo-sp-quality-svg,.tempo-sp-quality-live-badge,.tempo-sp-quality-option[aria-pressed=true],.tempo-sp-quality-option[aria-pressed=true] .tempo-sp-quality-meter){color:var(--tempo-ink,#83efdc)}
    .tempo-sp-quality-btn,.tempo-sp-quality-option[aria-pressed=true],.tempo-sp-quality-btn[data-open],.tempo-sp-quality-btn:hover{border-color:var(--tempo-edge,#73eddb52)}
    .tempo-sp-quality-option[aria-pressed=true],.tempo-sp-quality-live-badge,.tempo-sp-quality-btn[data-open],.tempo-sp-quality-btn:hover{background:var(--tempo-wash,#64ebd617)}
    .tempo-sp-quality-option[aria-pressed=true] .tempo-sp-quality-radio:after{border-color:var(--tempo-ink,#80efda)}
    .tempo-sp-quality-popover{background:radial-gradient(ellipse at 0% 0%,var(--tempo-wash,#22423f),transparent 46%),#16181c}
    .tempo-sp-quality-btn{background:color-mix(in srgb,var(--tempo-ink,#78efda) 7%,transparent)}
    html:not([data-tempo-anim="off"]) [data-testid="tracklist-row"]:is([aria-selected=true],[data-active=true]){background-color:var(--tempo-wash,#ffffff16)!important}
    html:not([data-tempo-anim="off"]) :is(#global-nav-bar,[data-testid="left-sidebar"],#queue-panel) [aria-current=page]{color:var(--tempo-ink,#fff)!important}
    @media(max-width:980px){html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"]{padding-inline:7px!important}}


    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] :is(button[data-testid="lyrics-button"],button[data-testid="control-button-queue"],button[data-testid="control-button-npv"],button[data-testid="control-button-connect"],button[data-testid="volume-bar-toggle-mute-button"],button.tempo-sp-quality-btn){
      transition:none!important;animation:none!important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] button:is([data-testid="lyrics-button"],[data-testid="control-button-queue"],[data-testid="control-button-npv"],[data-testid="control-button-connect"],[data-testid="volume-bar-toggle-mute-button"]):hover:not(:disabled){
      scale:1!important;background-color:#ffffff26!important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="volume-bar"] :is([data-testid="progress-bar-handle"],[data-testid="progress-bar-background"]){transition:none!important}
    [data-testid="now-playing-bar"][data-tempo-live-panel]{will-change:transform;isolation:isolate}
    /* Expressive GPU-composited spring animations for bottom transport controls
       (Play/Pause, Previous, Next, Shuffle, Repeat — zero layout reflow, 144/180 Hz smooth) */
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="player-controls"] button[data-testid^="control-button-"]:is(
      [data-testid="control-button-playpause"],
      [data-testid="control-button-shuffle"],
      [data-testid="control-button-repeat"],
      [data-testid="control-button-skip-back"],
      [data-testid="control-button-skip-forward"]
    ):not([disabled]):not([aria-disabled="true"]) {
      position: relative !important;
      overflow: visible !important;
      scale: 1 !important;
      will-change: transform;
      transition:
        transform 240ms cubic-bezier(0.34, 1.56, 0.64, 1),
        background-color 180ms ease,
        color 160ms ease,
        box-shadow 220ms ease,
        opacity 150ms ease !important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="player-controls"] button[data-testid^="control-button-"]:is(
      [data-testid="control-button-playpause"],
      [data-testid="control-button-shuffle"],
      [data-testid="control-button-repeat"],
      [data-testid="control-button-skip-back"],
      [data-testid="control-button-skip-forward"]
    ):not([disabled]):not([aria-disabled="true"]) svg {
      will-change: transform;
      transform-origin: center center;
      transition:
        transform 240ms cubic-bezier(0.34, 1.56, 0.64, 1),
        filter 180ms ease,
        opacity 150ms ease !important;
    }
    /* Circular click pulse well on secondary transport buttons (preserves Spotify's ::after active dot!) */
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="player-controls"] button:is(
      [data-testid="control-button-shuffle"],
      [data-testid="control-button-repeat"],
      [data-testid="control-button-skip-back"],
      [data-testid="control-button-skip-forward"]
    )::before {
      content: '';
      position: absolute;
      inset: 0;
      border-radius: 50%;
      background: radial-gradient(circle, rgba(var(--tempo-sp-accent-rgb, 255, 255, 255), 0.32) 0%, rgba(255, 255, 255, 0.08) 70%, transparent 100%);
      opacity: 0;
      transform: scale(0.58);
      pointer-events: none;
    }
    /* Hover states with tactile spring lift + directional icon teaser */
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="player-controls"] button[data-testid^="control-button-"]:is(
      [data-testid="control-button-shuffle"],
      [data-testid="control-button-repeat"],
      [data-testid="control-button-skip-back"],
      [data-testid="control-button-skip-forward"]
    ):not([disabled]):not([aria-disabled="true"]):hover {
      scale: 1 !important;
      transform: scale(1.09) !important;
      color: #ffffff !important;
      opacity: 1 !important;
      background-color: rgba(255, 255, 255, 0.11) !important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="player-controls"] [data-testid="control-button-skip-back"]:not([disabled]):not([aria-disabled="true"]):hover svg {
      transform: translate3d(-1.6px, 0, 0) scale(1.08);
    }
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="player-controls"] [data-testid="control-button-skip-forward"]:not([disabled]):not([aria-disabled="true"]):hover svg {
      transform: translate3d(1.6px, 0, 0) scale(1.08);
    }
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="player-controls"] [data-testid="control-button-shuffle"]:not([disabled]):not([aria-disabled="true"]):hover svg {
      transform: scale(1.1) rotate(-7deg);
    }
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="player-controls"] [data-testid="control-button-repeat"]:not([disabled]):not([aria-disabled="true"]):hover svg {
      transform: scale(1.1) rotate(28deg);
    }
    /* Active Shuffle/Repeat accent glow */
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="player-controls"] :is(
      [data-testid="control-button-shuffle"][aria-checked="true"],
      [data-testid="control-button-repeat"][aria-checked="true"],
      [data-testid="control-button-repeat"][aria-checked="mixed"]
    ) svg {
      filter: drop-shadow(0 0 6px rgba(var(--tempo-sp-accent-rgb), 0.48));
    }
    /* Hero Play/Pause button hover & halo */
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="player-controls"] button[data-testid="control-button-playpause"]:not([disabled]):not([aria-disabled="true"]):hover {
      scale: 1 !important;
      transform: scale(1.09) !important;
      background-color: #ffffff !important;
      color: #0c1015 !important;
      box-shadow:
        0 0 0 5px var(--tempo-edge, rgba(255, 255, 255, 0.24)),
        0 6px 20px rgba(var(--tempo-sp-accent-rgb), 0.34) !important;
    }
    html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="player-controls"] button[data-testid="control-button-playpause"]:not([disabled]):not([aria-disabled="true"]):hover svg {
      transform: scale(1.06);
    }
    /* Crisp press compression */
    @media(prefers-reduced-motion:no-preference){
      html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="player-controls"] button[data-testid^="control-button-"]:is(
        [data-testid="control-button-playpause"],
        [data-testid="control-button-shuffle"],
        [data-testid="control-button-repeat"],
        [data-testid="control-button-skip-back"],
        [data-testid="control-button-skip-forward"]
      ):not([disabled]):not([aria-disabled="true"]):active {
        scale: 1 !important;
        transform: scale(0.88) !important;
        transition-duration: 80ms !important;
      }
      /* Zero-reflow A/B click choreographies */
      html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="control-button-playpause"][data-tempo-sp-anim="play-a"] {
        animation: tempo-sp-play-pop-a 360ms cubic-bezier(0.34, 1.56, 0.64, 1) !important;
      }
      html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="control-button-playpause"][data-tempo-sp-anim="play-b"] {
        animation: tempo-sp-play-pop-b 360ms cubic-bezier(0.34, 1.56, 0.64, 1) !important;
      }
      html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="control-button-playpause"][data-tempo-sp-anim="play-a"] svg {
        animation: tempo-sp-play-icon-a 320ms cubic-bezier(0.34, 1.56, 0.64, 1) !important;
      }
      html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="control-button-playpause"][data-tempo-sp-anim="play-b"] svg {
        animation: tempo-sp-play-icon-b 320ms cubic-bezier(0.34, 1.56, 0.64, 1) !important;
      }
      html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="control-button-playpause"][data-tempo-sp-anim="play-a"]::after {
        animation: tempo-sp-play-ripple-a 480ms cubic-bezier(0.16, 1, 0.3, 1) forwards !important;
      }
      html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-testid="control-button-playpause"][data-tempo-sp-anim="play-b"]::after {
        animation: tempo-sp-play-ripple-b 480ms cubic-bezier(0.16, 1, 0.3, 1) forwards !important;
      }
      html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-tempo-sp-anim="prev-a"] svg {
        animation: tempo-sp-kick-left-a 340ms cubic-bezier(0.34, 1.56, 0.64, 1) !important;
      }
      html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-tempo-sp-anim="prev-b"] svg {
        animation: tempo-sp-kick-left-b 340ms cubic-bezier(0.34, 1.56, 0.64, 1) !important;
      }
      html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-tempo-sp-anim="next-a"] svg {
        animation: tempo-sp-kick-right-a 340ms cubic-bezier(0.34, 1.56, 0.64, 1) !important;
      }
      html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-tempo-sp-anim="next-b"] svg {
        animation: tempo-sp-kick-right-b 340ms cubic-bezier(0.34, 1.56, 0.64, 1) !important;
      }
      html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-tempo-sp-anim="shuffle-a"] svg {
        animation: tempo-sp-shuffle-hop-a 400ms cubic-bezier(0.34, 1.56, 0.64, 1) !important;
      }
      html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-tempo-sp-anim="shuffle-b"] svg {
        animation: tempo-sp-shuffle-hop-b 400ms cubic-bezier(0.34, 1.56, 0.64, 1) !important;
      }
      html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-tempo-sp-anim="repeat-a"] svg {
        animation: tempo-sp-repeat-spin-a 460ms cubic-bezier(0.22, 1, 0.36, 1) !important;
      }
      html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] [data-tempo-sp-anim="repeat-b"] svg {
        animation: tempo-sp-repeat-spin-b 460ms cubic-bezier(0.22, 1, 0.36, 1) !important;
      }
      html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] button:is(
        [data-tempo-sp-anim="prev-a"],[data-tempo-sp-anim="next-a"],[data-tempo-sp-anim="shuffle-a"],[data-tempo-sp-anim="repeat-a"]
      )::before {
        animation: tempo-sp-btn-pulse-a 380ms cubic-bezier(0.16, 1, 0.3, 1) forwards !important;
      }
      html:not([data-tempo-anim="off"]) [data-testid="now-playing-bar"] button:is(
        [data-tempo-sp-anim="prev-b"],[data-tempo-sp-anim="next-b"],[data-tempo-sp-anim="shuffle-b"],[data-tempo-sp-anim="repeat-b"]
      )::before {
        animation: tempo-sp-btn-pulse-b 380ms cubic-bezier(0.16, 1, 0.3, 1) forwards !important;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      [data-testid="now-playing-bar"] *,
      #Desktop_PanelContainer_Id[data-tempo-panel],
      #Desktop_PanelContainer_Id[data-tempo-panel] :not(.os-scrollbar-handle),
      #queue-panel,
      #history-panel,
      main,
      main section[data-testid],
      main section[data-testid="home-page"] > div > section,
      main [data-testid="entity-header"],
      main [data-testid="action-bar"],
      main [data-testid="playlist-tracklist"],
      main [data-testid="track-list"],
      main [data-testid="grid-container"],
      main [data-encore-id="card"],
      main [data-testid="tracklist-row"],
      main [data-testid="carousel-scroller"],
      #context-menu,
      [data-tippy-root] > div,
      [role="menu"],
      [role="listbox"],
      img[data-tempo-img-fade],
      #search-dropdown,
      [data-testid="search-dropdown"],
      #recent-searches-dropdown,
      [data-testid="recent-searches-dropdown"],
      #recent-searches-dropdown-traits,
      [data-testid="recent-searches-dropdown-traits"],
      #tempo-spotify-dialog,
      .tempo-sp-ambient-layer,
      .tempo-sp-nav-ambient-layer,
      .tempo-sp-queue-ambient-layer,
      .tempo-sp-library-ambient-layer,
      .tempo-sp-tooltip,
      .tempo-sp-scrub-sheen,
      .tempo-sp-hover-caret,
      .tempo-sp-seek-pulse,
      .tempo-sp-quality-btn,
      .tempo-sp-quality-popover,
      #tempo-spotify-settings {
        animation: none !important;
        transition-duration: 0.01ms !important;
      }
    }
  `;

  function injectStyles() {
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(cssText);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    } catch {
      const st = document.createElement('style');
      st.id = 'tempo-native-spotify-css';
      st.textContent = cssText;
      (document.head || document.documentElement).appendChild(st);
    }
  }
  injectStyles();

  // Enhance the existing search list. Spotify keeps focus, keyboard navigation,
  // playback, click targets and the original artwork for the page transition.
  (function installSearchMotion() {
    const popup = '#search-dropdown, [data-testid="search-dropdown"], #recent-searches-dropdown, [data-testid="recent-searches-dropdown"], #recent-searches-dropdown-traits, [data-testid="recent-searches-dropdown-traits"], #global-nav-bar [role="listbox"]';
    const input = '[data-testid="search-input"], #global-nav-bar input[role="combobox"], #global-nav-bar input[role="searchbox"], form[role="search"] input';
    const rowSelector = [
      '[role="option"]',
      '[role="row"]',
      '[role="listitem"]',
      '[role="menuitem"]',
      '[data-encore-id="listRow"]',
      '[data-encore-id="listBoxRow"]',
      '[data-encore-id="gridListRow"]',
      '[data-encore-id="menuRow"]',
      '[data-testid="tracklist-row"]',
      '[class*="-list-row--interactive"]',
      '[class*="-legacy-list-row"]',
      '[class*="-legacy-box--interactive"]',
      'li',
    ].join(', ');
    const legacyRowPartSelector = [
      '[class*="-legacy-list-row__on-click"]',
      '[class*="-legacy-list-row__row-button"]',
      '[class*="-legacy-list-row__header"]',
      '[class*="-legacy-list-row__column"]',
      '[class*="-legacy-list-row__slot"]',
      '[class*="-legacy-list-row__bottom"]',
      '[class*="-legacy-list-row-image"]',
      '[class*="-legacy-list-row-title"]',
    ].join(', ');
    const listShellSelector = 'ul, ol, nav, header, form, [role="listbox"], [role="list"], [role="menu"]';

    function isListContainer(el) {
      if (!el || el.nodeType !== 1) return true;
      if (el.matches(listShellSelector)) return true;
      if (el.querySelector('ul, ol, [role="listbox"], [role="list"]')) return true;
      return /^(auto|scroll)$/.test(getComputedStyle(el).overflowY);
    }

    function isValidSearchRow(el, menu) {
      if (!el || el === menu || el.nodeType !== 1) return false;
      if (el.matches(legacyRowPartSelector) || el.matches(listShellSelector)) return false;
      if (el.querySelector('ul, ol, [role="listbox"], [role="list"]')) return false;
      return true;
    }

    function liftRowElement(el, menu) {
      let cur = el;
      while (cur && cur.parentElement && cur.parentElement !== menu) {
        const p = cur.parentElement;
        if (isListContainer(p)) break;
        if (p.querySelector('h1, h2, h3, header, input, form')) break;
        const curRect = cur.getBoundingClientRect();
        const pRect = p.getBoundingClientRect();
        const curPos = getComputedStyle(cur).position;
        const isOverlay = curPos === 'absolute' || curPos === 'fixed';
        const curHasText = (cur.textContent || '').trim().length > 0;
        const pHasText = (p.textContent || '').trim().length > 0;
        const maxSingleRowH = curRect.height >= 28 ? Math.max(128, curRect.height + 40) : 128;
        if (pRect.height > maxSingleRowH || p.childElementCount > 12) break;
        if (!isOverlay && p.childElementCount > 1 && Array.from(p.children).every(c => c.tagName === 'A')) break;
        const sameRowBand = curRect.height > 0 && pRect.height > 0 && pRect.height <= Math.max(110, curRect.height + 40);
        const addsSiblings = p.childElementCount > 1;
        const curMissingParts = !curHasText || !cur.querySelector('img') || (curRect.width > 0 && pRect.width > curRect.width + 24);
        if (isOverlay || (!curHasText && pHasText) || (sameRowBand && addsSiblings && curMissingParts)) {
          cur = p;
          continue;
        }
        break;
      }
      return cur;
    }

    function collectSearchRows(menu) {
      const rawCandidates = Array.from(menu.querySelectorAll(rowSelector)).filter(el => isValidSearchRow(el, menu));
      const sources = rawCandidates.length ? rawCandidates : Array.from(menu.querySelectorAll('a[href]'));
      const seen = new Set();
      const lifted = [];
      for (let i = 0; i < sources.length; i++) {
        const row = liftRowElement(sources[i], menu);
        if (isValidSearchRow(row, menu) && !seen.has(row)) {
          seen.add(row);
          lifted.push(row);
        }
      }
      return lifted.filter(el => {
        for (let p = el.parentElement; p && p !== menu; p = p.parentElement) {
          if (seen.has(p)) return false;
        }
        return true;
      });
    }
    const menus = new WeakMap();
    const syntheticMouseOut = new WeakSet();
    let activeSearchMenu = null;
    let editedAt = -Infinity;

    function findLiveSearchMenu() {
      if (activeSearchMenu && activeSearchMenu.isConnected) return activeSearchMenu;
      activeSearchMenu =
        document.getElementById('search-dropdown') ||
        document.getElementById('recent-searches-dropdown') ||
        document.getElementById('recent-searches-dropdown-traits') ||
        null;
      return activeSearchMenu;
    }

    function enabled() {
      return prefs.animEnabled && !REDUCED_MOTION.matches && !document.hidden &&
        !document.documentElement.hasAttribute('data-tempo-dismiss-search');
    }

    function bind(menu) {
      let frame = 0;
      let track = null;
      let usingPointer = true;
      let rows = [];
      let signatures = [];
      let contentDirty = true;
      const effects = new WeakMap();

      function clear() {
        if (!track) return;
        track.removeAttribute('data-tempo-search-hit');
        track.removeAttribute('data-tempo-search-track');
        for (const axis of ['x', 'y', 'w', 'h']) track.style.removeProperty('--tempo-hit-' + axis);
        track = null;
      }

      function highlight(row) {
        if (!row || !menu.contains(row)) {
          clear();
          return;
        }
        // Keep the marker inside the nearest scrolling list, including menus
        // whose heading stays fixed while recent results scroll below it.
        let host = row.parentElement;
        while (host !== menu && !/^(auto|scroll)$/.test(getComputedStyle(host).overflowY)) {
          host = host.parentElement;
        }
        const rect = row.getBoundingClientRect();
        const bounds = host.getBoundingClientRect();
        if (!rect.height || !rect.width || !bounds.width) return clear();
        const left = Math.max(6, rect.left - bounds.left - host.clientLeft);
        const right = Math.min(host.clientWidth - 6, rect.right - bounds.left - host.clientLeft);
        const top = rect.top - bounds.top - host.clientTop + host.scrollTop;
        if (host !== track) {
          clear();
          track = host;
          host.dataset.tempoSearchTrack = getComputedStyle(host).position === 'static' ? 'static' : 'positioned';
        }
        host.style.setProperty('--tempo-hit-x', left + 'px');
        host.style.setProperty('--tempo-hit-w', Math.max(0, right - left) + 'px');
        host.style.setProperty('--tempo-hit-y', top + 1 + 'px');
        host.style.setProperty('--tempo-hit-h', Math.max(0, rect.height - 2) + 'px');
        host.dataset.tempoSearchHit = host.hasAttribute('data-tempo-search-hit') ? 'move' : 'show';
      }

      function updateRows() {
        contentDirty = false;
        // Stamp only the true outer row containers (including Encore LegacyBox /
        // LegacyListRow / ListBoxRow and lifted link rows) so CSS :hover stays O(1)
        // and covers cover art, song title, subtitle, empty space, and Remove button.
        rows = collectSearchRows(menu);
        const boundVal = rows.length ? '1' : null;
        if (boundVal) menu.setAttribute('data-tempo-search-bound', '1');
        else menu.removeAttribute('data-tempo-search-bound');
        for (const sub of menu.querySelectorAll('[role="listbox"]')) {
          if (boundVal) sub.setAttribute('data-tempo-search-bound', '1');
          else sub.removeAttribute('data-tempo-search-bound');
        }
        const nextSet = new Set(rows);
        for (const prev of menu.querySelectorAll('[data-tempo-search-row="1"]')) {
          if (!nextSet.has(prev)) prev.removeAttribute('data-tempo-search-row');
        }
        for (let i = 0; i < rows.length; i++) {
          if (rows[i].getAttribute('data-tempo-search-row') !== '1') {
            rows[i].setAttribute('data-tempo-search-row', '1');
          }
        }
        // A short fade leaves artwork and hit boxes fixed during fast typing.
        const typing = performance.now() - editedAt < 1800;
        signatures = rows.map((row, i) => {
          const link = row.matches('a[href]') ? row : row.querySelector('a[href]');
          const title = row.querySelector('[data-encore-id="listRowTitle"]') || link || row;
          const key = (row.dataset.testUri || row.dataset.uri || link?.getAttribute('href') || '') + '|' + title.textContent.trim();
          if (typing && i < 12 && signatures[i] !== key && !row.matches(':hover')) {
            effects.get(row)?.cancel();
            effects.set(row, row.animate([
              { opacity: .28 }, { opacity: 1 },
            ], { duration: 145, delay: Math.min(i, 4) * 9, fill: 'backwards', easing: 'cubic-bezier(.2,.8,.25,1)' }));
          }
          return key;
        });
      }

      function refresh() {
        frame = 0;
        if (!menu.isConnected || !enabled()) return clear();
        if (contentDirty) updateRows();
        if (usingPointer) return;
        const active = document.querySelector(input)?.getAttribute('aria-activedescendant') ||
          menu.querySelector('[aria-activedescendant]')?.getAttribute('aria-activedescendant') ||
          menu.getAttribute('aria-activedescendant');
        const selected = (active && document.getElementById(active)) ||
          menu.querySelector('[aria-selected="true"], [data-highlighted]:not([data-highlighted="false"]), [data-focused="true"]');
        const row = rows.find(el => el.contains(document.activeElement)) ||
          (selected && rows.find(el => el.contains(selected) || selected.contains(el)));
        highlight(row);
      }

      function schedule() {
        if (!frame) frame = requestAnimationFrame(refresh);
      }

      function keyboard() {
        if (usingPointer) {
          contentDirty = true;
          menu.addEventListener('pointerover', pointer, { capture: true, passive: true });
          menu.addEventListener('pointermove', pointer, { capture: true, passive: true });
        }
        usingPointer = false;
        schedule();
      }

      // Never track individual mouse positions. The only job here is to
      // retire the keyboard marker when the user switches back to the mouse.
      // Pointer hover is owned by CSS. Only listen for movement while
      // keyboard selection is active, including when the cursor is stationary.
      function pointer() {
        usingPointer = true;
        clear();
        menu.removeEventListener('pointermove', pointer, true);
        menu.removeEventListener('pointerover', pointer, true);
      }

      // Self-healing pointerover: O(1) fast-path when cursor is already inside a
      // stamped row; if cursor lands on an uncovered part of a row (e.g. a song title
      // sitting above an absolute overlay or a newly rendered row), immediately lift
      // and stamp the true outer row container (and its sibling rows) in the same frame.
      menu.addEventListener('pointerover', event => {
        if (!enabled()) return;
        const t = event.target;
        if (!(t instanceof Element) || t === menu) return;
        if (t.closest('[data-tempo-search-row="1"]')) return;
        const badAncestor = t.closest('h1, h2, h3, h4, header, input, form');
        if (badAncestor && menu.contains(badAncestor)) return;

        let targetRow = null;
        let overlayWrapper = null;
        for (let cur = t; cur && cur !== menu; cur = cur.parentElement) {
          if (isListContainer(cur)) break;
          if (cur.matches('h1, h2, h3, h4, header, input, form')) break;
          if (cur.querySelector('h1, h2, h3, header, input, form')) break;
          const rect = cur.getBoundingClientRect();
          if (rect.height > 135) break;
          if (cur.querySelector('[data-tempo-search-row="1"]')) {
            overlayWrapper = cur;
            break;
          }
          if (rect.height >= 32 && rect.width >= 180 && !cur.matches('button') &&
              (cur.textContent || '').trim().length > 0 &&
              cur.querySelector('img, a[href], [data-encore-id="listRowTitle"], [data-encore-id="listRowSubtitle"], svg')) {
            targetRow = cur;
          }
        }
        targetRow = overlayWrapper || targetRow;
        if (!targetRow) return;
        targetRow = liftRowElement(targetRow, menu);
        if (!isValidSearchRow(targetRow, menu)) return;

        const parent = targetRow.parentElement;
        const targets = [];
        if (parent && parent !== menu) {
          for (const sib of parent.children) {
            if (sib.nodeType !== 1 || !isValidSearchRow(sib, menu)) continue;
            if (sib.matches('button, h1, h2, h3, h4, header, hr')) continue;
            const r = sib.getBoundingClientRect();
            if (r.height >= 32 && r.height <= 135 && r.width >= 180 &&
                sib.querySelector('[data-tempo-search-row="1"], img, a[href], [data-encore-id="listRowTitle"], svg')) {
              targets.push(sib);
            }
          }
        }
        if (!targets.length) targets.push(targetRow);
        for (const el of targets) {
          for (const inner of el.querySelectorAll('[data-tempo-search-row="1"]')) {
            inner.removeAttribute('data-tempo-search-row');
          }
          el.setAttribute('data-tempo-search-row', '1');
        }
        menu.setAttribute('data-tempo-search-bound', '1');
        for (const sub of menu.querySelectorAll('[role="listbox"]')) {
          sub.setAttribute('data-tempo-search-bound', '1');
        }
        rows = Array.from(menu.querySelectorAll('[data-tempo-search-row="1"]'));
      }, { passive: true });
      const observer = new MutationObserver(records => {
        if (!enabled()) return;
        const typing = performance.now() - editedAt < 1800;
        // Fast path: during pointer hover over a settled list (e.g. Recent Searches),
        // Spotify only mounts/unmounts Play/Remove buttons and toggles attributes
        // INSIDE an existing row. Skip all in-row hover churn in O(1), while still
        // catching rows added or replaced anywhere outside existing rows (even inside
        // wrapper <div>s or when the menu opened empty).
        if (usingPointer && !typing) {
          let structuralChange = false;
          for (let i = 0; i < records.length; i++) {
            const rec = records[i];
            if (rec.type !== 'childList' || (!rec.addedNodes.length && !rec.removedNodes.length)) continue;
            const recTarget = rec.target.nodeType === 1 ? rec.target : rec.target.parentElement;
            if (rows.length && recTarget && recTarget.closest('[data-tempo-search-row="1"]')) continue;
            for (let j = 0; j < rec.addedNodes.length; j++) {
              const n = rec.addedNodes[j];
              if (n.nodeType !== 1) continue;
              if (n.matches('button, svg, [role="button"], [aria-hidden="true"]')) continue;
              if (n.matches(rowSelector) || n.matches(listShellSelector) || n.querySelector?.(rowSelector) || (!rows.length && (n.matches('a[href]') || n.querySelector?.('a[href]')))) {
                structuralChange = true;
                break;
              }
            }
            if (structuralChange) break;
            if (rec.removedNodes.length) {
              for (let j = 0; j < rec.removedNodes.length; j++) {
                const n = rec.removedNodes[j];
                if (n.nodeType === 1 && (n.getAttribute?.('data-tempo-search-row') === '1' || n.querySelector?.('[data-tempo-search-row="1"]'))) {
                  structuralChange = true;
                  break;
                }
              }
              if (structuralChange) break;
            }
          }
          if (!structuralChange) return;
          contentDirty = true;
          schedule();
          return;
        }
        let selection = false;
        for (const record of records) {
          if (record.type === 'attributes' && !['href', 'data-uri', 'data-test-uri'].includes(record.attributeName)) {
            selection = true;
            continue;
          }
          const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
          if (record.type === 'childList') {
            let structural = false;
            let textChanged = false;
            for (const nodes of [record.addedNodes, record.removedNodes]) {
              for (const n of nodes) {
                if (n.nodeType === 3) { textChanged = true; continue; }
                if (n.nodeType !== 1) continue;
                if (n.matches(rowSelector)) { structural = true; break; }
                if (n.matches('button, svg, [role="button"], [aria-hidden="true"]')) continue;
                if (n.querySelector(rowSelector) || (!rows.length && n.matches('a[href]'))) {
                  structural = true;
                  break;
                }
                if (typing && (n.matches('a[href]') || n.querySelector('a[href]'))) textChanged = true;
              }
              if (structural) break;
            }
            if (!structural && (!typing || !textChanged || target?.closest('button, svg, [role="button"]'))) continue;
          } else if (record.type === 'characterData' &&
              (!typing || target?.closest('button, svg, [role="button"]'))) continue;
          contentDirty = true;
          break;
        }
        if (contentDirty || (selection && !usingPointer)) schedule();
      });
      observer.observe(menu, {
        subtree: true, childList: true, characterData: true, attributes: true,
        attributeFilter: ['href', 'data-uri', 'data-test-uri', 'aria-selected', 'aria-activedescendant', 'data-highlighted', 'data-focused'],
      });
      return {
        keyboard,
        selection() { if (!usingPointer) schedule(); },
        open() {
          pointer();
          updateRows();
        },
      };
    }

    function followKeyboard() {
      for (const menu of document.querySelectorAll(popup)) menus.get(menu)?.keyboard();
    }

    function attach(menu) {
      activeSearchMenu = menu;
      if (!menus.has(menu)) menus.set(menu, bind(menu));
      menus.get(menu).open();
    }

    // Spotify wraps every search-row title, subtitle and artist link (right side of each row)
    // in hover-triggered Tippy/Popper tooltips (while leaving the cover image on the left bare).
    // On every mouse crossing over the right side, React's delegated mouseover/mouseout mounts
    // a Tippy portal on document.body, mutates data-context-menu-open, runs synchronous
    // getBoundingClientRect() + a 60-rAF layout-polling loop, and triggers Blink's global
    // :has() style invalidation across ~8,600 DOM nodes. Intercepting mouseover/mouseout at
    // document capture (above React's #main root) eliminates that entire storm while keeping
    // native CSS :hover, clicks, Play/Remove buttons, right-click menus, and keyboard nav intact.
    function suppressSearchRowTooltips(event) {
      if (syntheticMouseOut.has(event) || document.hidden ||
          document.documentElement.hasAttribute('data-tempo-dismiss-search')) return;
      const menu = findLiveSearchMenu();
      if (!menu) return;
      const t = event.target;
      const rt = event.relatedTarget;
      const tIn = t instanceof Node && menu.contains(t);
      const rIn = rt instanceof Node && menu.contains(rt);
      if (!tIn && !rIn) return;
      if (enabled() && (!menus.has(menu) || !menu.hasAttribute('data-tempo-search-bound'))) {
        attach(menu);
      }
      if (event.type === 'mouseover') {
        if (tIn) event.stopPropagation();
        return;
      }
      if (tIn && rIn) {
        event.stopPropagation();
        return;
      }
      if (!tIn && rIn) {
        event.stopPropagation();
        if (t instanceof Element) {
          const cleanOut = new MouseEvent('mouseout', {
            bubbles: true,
            cancelable: true,
            relatedTarget: document.body,
          });
          syntheticMouseOut.add(cleanOut);
          t.dispatchEvent(cleanOut);
        }
      }
    }
    document.addEventListener('mouseover', suppressSearchRowTooltips, true);
    document.addEventListener('mouseout', suppressSearchRowTooltips, true);

    const activeOption = new MutationObserver(() => {
      for (const menu of document.querySelectorAll(popup)) menus.get(menu)?.selection();
    });
    document.addEventListener('focusin', event => {
      if (!event.target.matches?.(input)) return;
      activeOption.disconnect();
      activeOption.observe(event.target, { attributes: true, attributeFilter: ['aria-activedescendant'] });
      // Some builds keep the popup mounted and toggle visibility on focus;
      // others populate rows shortly after focusin.
      requestAnimationFrame(() => {
        if (!enabled()) return;
        for (const menu of document.querySelectorAll(popup)) {
          if (menu.parentElement?.closest(popup) || !menu.clientHeight) continue;
          const alreadyOpening = menu.getAnimations().some(a => a.animationName === 'tempo-search-open');
          attach(menu);
          if (!alreadyOpening) {
            menu.animate([
              { opacity: 0, transform: 'translate3d(0, -6px, 0) scale(.988)' },
              { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
            ], { duration: 150, easing: 'cubic-bezier(.16,1,.3,1)' });
          }
        }
      });
      setTimeout(() => {
        if (!enabled()) return;
        for (const menu of document.querySelectorAll(popup)) {
          if (menu.parentElement?.closest(popup) || !menu.clientHeight) continue;
          if (!menus.has(menu) || !menu.hasAttribute('data-tempo-search-bound')) attach(menu);
        }
      }, 120);
    }, true);
    document.addEventListener('focusout', event => {
      if (!event.target.matches?.(input)) return;
      activeOption.disconnect();
      editedAt = -Infinity;
    }, true);
    document.addEventListener('input', event => {
      if (event.target.matches?.(input) && enabled()) {
        editedAt = performance.now();
        // Keep pointer hover instant while typing; only Arrow/Tab activates keyboard pill.
        for (const menu of document.querySelectorAll(popup)) {
          if (!menus.has(menu) && !menu.parentElement?.closest(popup)) attach(menu);
        }
      }
    }, true);
    document.addEventListener('pointerdown', event => {
      if (!enabled() || !(event.target instanceof Element)) return;
      if (!event.target.closest('form[role="search"], #global-nav-bar [data-testid="search-input"]')) return;
      requestAnimationFrame(() => {
        if (!enabled()) return;
        for (const menu of document.querySelectorAll(popup)) {
          if (menu.parentElement?.closest(popup) || !menu.clientHeight) continue;
          if (!menus.has(menu) || !menu.hasAttribute('data-tempo-search-bound')) attach(menu);
        }
      });
    }, { capture: true, passive: true });
    document.addEventListener('visibilitychange', () => {
      if (!enabled()) return;
      for (const menu of document.querySelectorAll(popup)) {
        if (!menu.parentElement?.closest(popup) && !menus.has(menu)) attach(menu);
      }
    });
    document.addEventListener('keydown', event => {
      if (/^(ArrowUp|ArrowDown|Home|End|PageUp|PageDown|Tab)$/.test(event.key) &&
          (event.target.matches?.(input) || event.target.closest?.(popup))) followKeyboard();
    }, true);

    document.addEventListener('animationstart', event => {
      if (event.animationName !== 'tempo-search-open' || !enabled()) return;
      const menu = event.target;
      // Switching from recent searches to live suggestions should only
      // animate changed rows, even if React replaces the entire popup.
      if (performance.now() - editedAt < 1800) {
        menu.getAnimations().find(a => a.animationName === event.animationName)?.cancel();
      }
      const field = document.querySelector(input);
      if (field) {
        activeOption.disconnect();
        activeOption.observe(field, { attributes: true, attributeFilter: ['aria-activedescendant'] });
      }
      attach(menu);
    }, true);
  })();

  /* =========================================================================
     Interactive Micro-Animations, Velocity-Reactive Scrubbing & Wheel Volume
     ========================================================================= */
  const progressTip = document.createElement('div');
  progressTip.className = 'tempo-sp-tooltip';
  const progressTipTime = document.createElement('span');
  progressTipTime.className = 'tempo-sp-tooltip-time';
  const progressTipTimeText = document.createTextNode('');
  progressTipTime.append(progressTipTimeText);
  const progressTipDelta = document.createElement('span');
  progressTipDelta.className = 'tempo-sp-tooltip-delta';
  const progressTipDeltaText = document.createTextNode('');
  progressTipDelta.append(progressTipDeltaText);
  progressTipDelta.hidden = true;
  progressTip.append(progressTipTime, progressTipDelta);

  const volumeTip = document.createElement('div');
  volumeTip.className = 'tempo-sp-tooltip';
  const volumeTipText = document.createTextNode('');
  volumeTip.append(volumeTipText);

  // Reusable GPU-composited progress bar FX overlays (shimmer, hover caret, seek pulse)
  const scrubFxWrap = document.createElement('div');
  scrubFxWrap.className = 'tempo-sp-scrub-fx';
  scrubFxWrap.setAttribute('aria-hidden', 'true');
  const scrubSheenClip = document.createElement('div');
  scrubSheenClip.className = 'tempo-sp-scrub-sheen-clip';
  const scrubSheen = document.createElement('div');
  scrubSheen.className = 'tempo-sp-scrub-sheen';
  scrubSheenClip.append(scrubSheen);
  const hoverCaret = document.createElement('div');
  hoverCaret.className = 'tempo-sp-hover-caret';
  const seekPulse = document.createElement('div');
  seekPulse.className = 'tempo-sp-seek-pulse';
  scrubFxWrap.append(scrubSheenClip, hoverCaret, seekPulse);

  let seekPulseTimer = 0;
  let seekSettleTimer = 0;
  let seekGlideTimer = 0;
  let clickTipHoldTimer = 0;

  function ensureScrubFxMounted(bar) {
    if (!bar) return;
    const track = bar.querySelector('[data-testid="progress-bar"]');
    if (!track) return;
    if (scrubFxWrap.parentElement !== track) {
      track.append(scrubFxWrap);
    }
  }

  function triggerSeekPulse(pBar, ratio, includeSettle) {
    if (!pBar || !prefs.animEnabled || REDUCED_MOTION.matches) return;
    ensureScrubFxMounted(pBar);
    const pct = `${(Math.max(0, Math.min(1, ratio)) * 100).toFixed(3)}%`;
    seekPulse.style.setProperty('--tempo-pulse-pct', pct);
    seekPulse.removeAttribute('data-active');
    void seekPulse.offsetWidth;
    seekPulse.setAttribute('data-active', 'true');
    window.clearTimeout(seekPulseTimer);
    seekPulseTimer = window.setTimeout(() => {
      seekPulse.removeAttribute('data-active');
    }, 460);

    if (includeSettle !== false) {
      pBar.dataset.tempoSeekSettle = 'true';
      window.clearTimeout(seekSettleTimer);
      seekSettleTimer = window.setTimeout(() => {
        delete pBar.dataset.tempoSeekSettle;
      }, 360);
    }
  }

  function clearSeekGlide(pBar) {
    window.clearTimeout(seekGlideTimer);
    seekGlideTimer = 0;
    if (!pBar) return;
    delete pBar.dataset.tempoSeekGlide;
    const track = pBar.querySelector('[data-testid="progress-bar"]') || pBar;
    track.style.removeProperty('--tempo-knob-sx');
    track.style.removeProperty('--tempo-knob-sy');
    track.style.removeProperty('--tempo-knob-skew');
  }

  function readCurrentBarRatio(pBar) {
    const track = pBar ? pBar.querySelector('[data-testid="progress-bar"]') || pBar : null;
    if (track) {
      const raw =
        (track.style && track.style.getPropertyValue('--progress-bar-transform')) ||
        (() => {
          try {
            return getComputedStyle(track).getPropertyValue('--progress-bar-transform');
          } catch {
            return '';
          }
        })();
      const parsed = Number.parseFloat(String(raw || '').replace('%', '').trim());
      if (Number.isFinite(parsed)) {
        return Math.max(0, Math.min(1, parsed / 100));
      }
    }
    return -1;
  }

  function ensureTooltips() {
    if (!document.body) return;
    if (!progressTip.isConnected) document.body.append(progressTip);
    if (!volumeTip.isConnected) document.body.append(volumeTip);
  }

  function parseTimeToSeconds(text) {
    if (!text) return 0;
    const parts = text.trim().split(':').map((n) => Number.parseInt(n, 10));
    if (parts.some((n) => Number.isNaN(n))) return 0;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return 0;
  }

  function formatSeconds(sec) {
    const clamped = Math.max(0, Math.floor(sec));
    const hours = Math.floor(clamped / 3600);
    const mins = Math.floor((clamped % 3600) / 60);
    const secs = clamped % 60;
    const ss = String(secs).padStart(2, '0');
    if (hours > 0) return `${hours}:${String(mins).padStart(2, '0')}:${ss}`;
    return `${mins}:${ss}`;
  }

  const btnAnimFlip = new WeakMap();
  const btnAnimTimers = new WeakMap();
  function triggerBtnAnim(el, baseName, durationMs) {
    if (!el || !prefs.animEnabled || REDUCED_MOTION.matches) return;
    const prevTimer = btnAnimTimers.get(el);
    if (prevTimer) clearTimeout(prevTimer);
    const nextSide = btnAnimFlip.get(el) === 'a' ? 'b' : 'a';
    btnAnimFlip.set(el, nextSide);
    const animName = `${baseName}-${nextSide}`;
    el.setAttribute('data-tempo-sp-anim', animName);
    const t = window.setTimeout(() => {
      if (el.getAttribute('data-tempo-sp-anim') === animName) {
        el.removeAttribute('data-tempo-sp-anim');
      }
      btnAnimTimers.delete(el);
    }, durationMs);
    btnAnimTimers.set(el, t);
  }

  function triggerAnim(el, name, durationMs) {
    if (!el || !prefs.animEnabled || REDUCED_MOTION.matches) return;
    el.removeAttribute('data-tempo-sp-anim');
    void el.offsetWidth;
    el.setAttribute('data-tempo-sp-anim', name);
    window.setTimeout(() => {
      if (el.getAttribute('data-tempo-sp-anim') === name) {
        el.removeAttribute('data-tempo-sp-anim');
      }
    }, durationMs);
  }

  let pendingTrackDir = 1;
  let pendingTrackDirAt = 0;
  // Open the live Spotify viewport from the card's bounds. No intercepted
  // clicks, second navigation, or copy of the Home feed.
  let pendingShortcut = null;
  let activeShortcut = null;

  function resetShortcutMotion() {
    if (pendingShortcut) {
      cancelAnimationFrame(pendingShortcut.frame);
      clearTimeout(pendingShortcut.timeout);
      pendingShortcut = null;
    }
    activeShortcut?.();
  }

  function shortcutMotionAllowed() {
    return prefs.animEnabled && !REDUCED_MOTION.matches && !document.hidden;
  }

  // A shelf card includes its caption and padding. Use the actual cover, even
  // if the click landed on a title or a transparent link above the artwork.
  function shelfCover(tile) {
    const frame = tile.querySelector('[data-encore-id="cardImage"]');
    const image = frame?.querySelector('img') || tile.querySelector('img[data-testid="card-image"]') ||
      tile.querySelector('img');
    let cover = frame || image || tile.querySelector('[data-testid="card-image"]');
    if (!cover) {
      // Empty playlists may have only a note glyph inside a square wrapper.
      const glyph = tile.querySelector('svg:not(button *, [data-testid="play-button"] *)');
      for (let node = glyph?.parentElement; node && node !== tile; node = node.parentElement) {
        const box = node.getBoundingClientRect();
        if (box.width >= 64 && Math.abs(box.width - box.height) <= 2) {
          cover = node;
          break;
        }
      }
    }
    let rect = cover?.getBoundingClientRect();
    if (!rect?.width || !rect.height) rect = image?.getBoundingClientRect();
    if (!rect?.width || !rect.height) return null;
    const limit = Math.min(rect.width, rect.height) / 2;
    let radius = 0;
    for (let node = image || cover; node && node !== tile; node = node.parentElement) {
      const value = getComputedStyle(node).borderTopLeftRadius;
      const r = parseFloat(value) || 0;
      radius = Math.max(radius, value.endsWith('%') ? limit * r / 50 : r);
    }
    const link = tile.querySelector('a[href]');
    const artist = link?.getAttribute('href')?.startsWith('/artist/') &&
      !link.closest('[data-encore-id="cardSubtitle"]');
    return { rect, image, radius: artist ? limit : Math.min(radius || 6, limit) };
  }

  function copyCardArtwork(image, width, height) {
    if (!image?.naturalWidth || !image.naturalHeight) return null;
    const art = document.createElement('canvas');
    // A small search thumbnail never grows beyond twice its CSS size.
    const limit = Math.max(128, Math.ceil(width * 2 * Math.min(2, window.devicePixelRatio || 1)));
    art.width = Math.min(image.naturalWidth, limit, 512);
    art.height = Math.max(1, Math.round(art.width * height / width));
    Object.assign(art.style, {
      width: width + 'px', height: height + 'px', flexShrink: '0',
    });
    try {
      const ratio = Math.max(art.width / image.naturalWidth, art.height / image.naturalHeight);
      const w = image.naturalWidth * ratio;
      const h = image.naturalHeight * ratio;
      art.getContext('2d').drawImage(image, (art.width - w) / 2, (art.height - h) / 2, w, h);
      return art;
    } catch { return null; }
  }

  function makeShortcutFace(tile, rect, scale, insetX, insetY, cover) {
    // Keep a small, already decoded copy of the cover when React removes Home.
    const face = document.createElement('div');
    face.setAttribute('aria-hidden', 'true');
    face.inert = true;
    Object.assign(face.style, {
      position: 'absolute', inset: '0', zIndex: '2147483645', overflow: 'hidden',
      pointerEvents: 'none', background: 'linear-gradient(115deg,#273541,#202428)',
    });
    const row = document.createElement('div');
    Object.assign(row.style, {
      position: 'absolute', top: insetY + 'px', left: insetX + 'px',
      display: 'flex', alignItems: 'center', width: rect.width + 'px',
      height: rect.height + 'px', transformOrigin: '0 0', transform: 'scale(' + 1 / scale + ')',
    });
    const image = cover ? cover.image : tile.querySelector('img');
    // The popup can disappear synchronously in Spotify's click handler.
    const art = cover?.bitmap || copyCardArtwork(image, cover ? rect.width : rect.height, rect.height);
    if (art) row.appendChild(art);
    if (cover) {
      if (!row.firstChild) {
        row.textContent = '♪';
        Object.assign(row.style, { justifyContent: 'center', background: '#333', color: '#ccc',
          fontSize: Math.round(rect.height * .38) + 'px' });
      }
      face.appendChild(row);
      return face;
    }
    const label = document.createElement('span');
    label.textContent = tile.querySelector('a[title], p')?.textContent?.trim() || image?.alt || '';
    Object.assign(label.style, {
      padding: '0 16px', color: '#fff', fontSize: rect.height < 65 ? '14px' : '16px',
      fontWeight: '700', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
    });
    row.appendChild(label);
    face.appendChild(row);
    return face;
  }

  // Prepare artwork transitions only on an intentional press. Merely moving
  // through the dropdown must never copy the main view or measure shelves.
  const searchPopupSelector = '#search-dropdown, [data-testid="search-dropdown"], #recent-searches-dropdown, [data-testid="recent-searches-dropdown"], [role="listbox"] [role="option"]';
  // Keep the search artwork at native resolution in its own small layer.
  // Its centre follows the zoom, without a large inverse scale or live clip mask.
  function flySearchArtwork(item, timing) {
    const row = item.face.firstElementChild;
    const rect = item.homeRect || item.artwork.rect;
    const { left, top, right, bottom, width, height } = item.windowBox;
    const dx = (width - left - right) / 2;
    const dy = (height - top - bottom) / 2;
    const h = rect.height;
    const cap = Math.max(h, Math.min(196, Math.max(h * 1.18, 100)));
    const end = rect.width > h + 6 ? 1.06 : Math.min(2, Math.min(cap, Math.max(h * 1.45, row.querySelector('canvas')?.width || h)) / h);
    row.inert = true;
    row.setAttribute('data-tempo-search-artwork', item.destination?.type || 'artist');
    row.setAttribute('aria-hidden', 'true');
    Object.assign(row.style, {
      position: 'fixed', top: rect.top + 'px', left: rect.left + 'px',
      zIndex: '2147483645', pointerEvents: 'none', borderRadius: item.artRadius || (rect.width > h + 6 ? "6px" : "50%"), overflow: 'hidden',
      transform: 'none', transformOrigin: 'center', willChange: 'transform, opacity',
    });
    document.body.appendChild(row);
    row.animate([0, .05, .15, .32, .6, 1].map(offset => {
      const k = 1 + (end - 1) * (1 - (1 - offset) ** 9);
      return { offset, transform: 'translate3d(' + dx * offset + 'px,' + dy * offset + 'px,0) scale(' + k + ')' };
    }), timing);
    row.animate([{ opacity: 1 }, { opacity: 1, offset: .63 }, { opacity: 0 }],
      { duration: 300, easing: 'linear', fill: 'both' });
  }


  // Only snapshot the music viewport. Keep the nav, dropdown and player live.
  let scene = null;
  function clearScene() {
    if (activeShortcut === clearScene) activeShortcut = null;
    const current = scene;
    if (!current) return;
    scene = null;
    clearTimeout(current.timer);
    current.old?.cancel();
    current.transition?.skipTransition();
    current.panel.removeAttribute('data-tempo-scene');
    document.documentElement.removeAttribute('data-tempo-crossfade');
  }

  // Do not change the document between pointerdown and click. Chromium may
  // otherwise send mouseup to the transition layer instead of the artist link.
  function openShortcutPage(item) {
    if (pendingShortcut !== item) return;
    resetShortcutMotion();
    const panel = item.panel;
    if (!shortcutMotionAllowed() || !panel.isConnected) return;
    if ((item.destination ? item.destination.type === 'artist' : item.artist) || !document.startViewTransition || !panel.matches('.main-view-container')) {
      playShortcutMotion(item, null);
      return;
    }

    // Navigation has already been accepted. Capture the old viewport if it is
    // still available, but never wait on the snapshot to load the next page.
    const current = scene = { panel };
    activeShortcut = clearScene;
    const play = (ready) => {
      if (scene !== current || activeShortcut !== clearScene) return;
      clearTimeout(current.timer);
      activeShortcut = null;
      if (!ready) clearScene();
      playShortcutMotion(item, ready ? current : null);
    };
    try {
      document.documentElement.setAttribute('data-tempo-crossfade', '');
      panel.setAttribute('data-tempo-scene', '');
      current.timer = setTimeout(() => play(false), 100);
      current.transition = document.startViewTransition(() => {
        if (scene === current) panel.removeAttribute('data-tempo-scene');
      });
      current.transition.ready.then(() => play(true), () => play(false));
    } catch { play(false); }
  }

  function playShortcutMotion(item, snapshot) {
    const { panel, face, from } = item;
    if (!shortcutMotionAllowed() || !panel.isConnected) {
      clearScene();
      return;
    }
    const duration = 510;
    const isArtist = item.destination ? item.destination.type === 'artist' : item.artist;
    const searchArt = item.search || (isArtist && item.homeRect) ? face.firstElementChild : null;
    let zoom, fade, timeout, observer, deadline, checkFrame;
    const stopWatching = () => {
      observer?.disconnect();
      clearTimeout(deadline);
      cancelAnimationFrame(checkFrame);
    };
    const finish = () => {
      if (activeShortcut !== finish) return;
      activeShortcut = null;
      clearTimeout(timeout);
      stopWatching();
      // Release the backing store and finished WAAPI effects, including
      // the portrait that lives outside the panel during search.
      const layer = searchArt || face.firstElementChild;
      layer?.getAnimations().forEach(animation => animation.cancel());
      const bitmap = layer?.querySelector('canvas');
      if (bitmap) bitmap.width = bitmap.height = 0;
      searchArt?.remove();
      if (item.search && searchArt) panel.removeAttribute('data-tempo-search-zoom');
      if (snapshot && scene === snapshot) clearScene();
      face.remove();
      fade?.cancel();
      zoom?.cancel();
    };
    activeShortcut = finish;
    try {
      panel.appendChild(face);
      // One uniform scale keeps covers square. The animated crop reveals the
      // rest of the page as its aspect ratio changes from a row to a window.
      const frames = [
        { ...from, transformOrigin: '50% 50%', opacity: .94 },
        { transformOrigin: '50% 50%', transform: 'translate3d(0,0,0) scale(1)', clipPath: 'inset(0px 0px round 8px)', opacity: 1 },
      ];
      // Use playlist timing for artist cards. Only scale the card layer,
      // keeping the banner and live viewport painted at native resolution.
      const useArtistTiming = !!searchArt && !isArtist;
      const timing = {
        duration, fill: 'both',
        easing: useArtistTiming ? 'cubic-bezier(.48,.04,.22,1)' : 'cubic-bezier(.22,.72,.22,1)',
      };
      if (snapshot) {
        try {
          const root = document.documentElement;
          // Cut a growing opening in the old viewport without blocking live hit testing.
          const hole = (l, t, r, b) => 'polygon(evenodd,0 0,100% 0,100% 100%,0 100%,0 0,' +
            [ [l,t], [r,t], [r,b], [l,b], [l,t] ].map(([x,y]) => x+'px '+y+'px').join(',') + ')';
          const { left, top, right, bottom, width, height } = item.windowBox;
          // Match the combined scale and crop instead of exposing dark strips.
          const scale = Math.max((right-left)/width, (bottom-top)/height);
          const masks = Array.from({ length: 17 }, (_, i) => {
            const p = i/16, q = 1-p, s = scale*q+p;
            const cx = (left+right)*q/2 + width*p/2;
            const cy = (top+bottom)*q/2 + height*p/2;
            const w = ((right-left)*q/scale + width*p)*s/2;
            const h = ((bottom-top)*q/scale + height*p)*s/2;
            if (isArtist) {
              // Overlap the snapshot edge slightly to cover rounded corners.
              const pad = Math.min(4, w/2, h/2);
              return {opacity: 1-p**6, clipPath: hole(cx-w+pad,cy-h+pad,cx+w-pad,cy+h-pad)};
            }
            return { opacity: 1-p*p, clipPath: hole(cx-w, cy-h, cx+w, cy+h) };
          });
          snapshot.old = root.animate(masks, { ...timing, pseudoElement: '::view-transition-old(tempo-scene)' });

        } catch { clearScene(); }
      }
      if (isArtist && searchArt) {
        // Only composite the lightweight card. Keep the portrait at thumbnail resolution.
        const {left,top,right,bottom,width,height} = item.windowBox;
        const x = (left+right-width)/2, y = (top+bottom-height)/2;
        face.style.borderRadius = '8px';
        zoom = face.animate([
          {transform:'translate3d('+x+'px,'+y+'px,0) scale('+(right-left)/width+','+(bottom-top)/height+')'},
          {transform:'translate3d(0,0,0) scale(1,1)'},
        ],timing);
        flySearchArtwork(item,timing);
      } else if (isArtist) {
        const cardFrames = frames.map(({transformOrigin,transform,clipPath}) =>
          ({transformOrigin,transform,clipPath}));
        zoom = face.animate(cardFrames, timing);
      } else if (searchArt) {
        const { left, top, right, bottom, width, height } = item.windowBox;
        const x = (left + right - width) / 2;
        const y = (top + bottom - height) / 2;
        // Only transform and opacity change while Spotify mounts the page.
        panel.setAttribute('data-tempo-search-zoom', '');
        zoom = panel.animate([
          { transformOrigin: '50% 50%', opacity: .94,
            transform: 'translate3d(' + x + 'px,' + y + 'px,0) scale(' + (right-left)/width + ',' + (bottom-top)/height + ')' },
          { transformOrigin: '50% 50%', opacity: 1, transform: 'translate3d(0,0,0) scale(1,1)' },
        ], timing);
        flySearchArtwork(item, timing);
      } else {
        zoom = panel.animate(frames, timing);

      }
      const started = performance.now();
      let expanded = false;
      let revealed = false;
      const reveal = () => {
        if (fade || activeShortcut !== finish) return;
        stopWatching();
        // Keep a brief, recognizable glimpse of the original artwork even on
        // cache hits. On slow routes the fade starts with the new header.
        fade = face.animate([{ opacity: 1 }, { opacity: 0 }], {
          delay: Math.max(0, (useArtistTiming ? 175 : 130) - (performance.now() - started)),
          duration: 380, easing: 'cubic-bezier(.32,.08,.28,1)', fill: 'both',
        });
        fade.finished.then(() => {
          revealed = true;
          if (expanded) finish();
        }, finish);
      };
      zoom.finished.then(() => {
        if (activeShortcut !== finish) return;
        expanded = true;
        if (snapshot && scene === snapshot) clearScene();
        if (revealed || !item.destination) finish();
      }, finish);
      timeout = setTimeout(finish, 2000);
      if (!item.destination) {
        reveal();
        return;
      }

      // Keep the existing transition for album and playlist cards outside search.
      if (!useArtistTiming && !searchArt) face.firstElementChild?.animate([
        { opacity: 1 }, { opacity: .98, offset: .22 }, { opacity: .24 },
      ], { duration: 485, easing: 'ease-in-out', fill: 'both' });
      const { type, id } = item.destination;
      const ready = () => {
        const page = panel.querySelector('[data-testid="' + type + '-page"]');
        const uri = page?.getAttribute('data-test-uri');
        if (uri && uri.startsWith('spotify:') && !uri.endsWith(':' + id)) return false;
        return !!page?.querySelector('[data-testid="entity-header"], [data-testid="entityTitle"], h1');
      };
      if (ready()) {
        reveal();
      } else {
        observer = new MutationObserver(() => {
          if (checkFrame) return;
          checkFrame = requestAnimationFrame(() => {
            checkFrame = 0;
            if (ready()) reveal();
          });
        });
        observer.observe(panel, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-test-uri'] });
        deadline = setTimeout(reveal, 1400);
      }
    } catch {
      finish();
    }
  }

  function cardTransform(rect, bounds, radius) {
    const scale = Math.max(rect.width / bounds.width, rect.height / bounds.height);
    const x = Math.max(0, (bounds.width - rect.width / scale) / 2);
    const y = Math.max(0, (bounds.height - rect.height / scale) / 2);
    const dx = rect.left - bounds.left + (rect.width - bounds.width) / 2;
    const dy = rect.top - bounds.top + (rect.height - bounds.height) / 2;
    return {
      x, y, scale,
      windowBox: {
        left: rect.left - bounds.left, top: rect.top - bounds.top,
        right: rect.right - bounds.left, bottom: rect.bottom - bounds.top,
        width: bounds.width, height: bounds.height,
      },
      from: {
        transform: 'translate3d(' + dx + 'px,' + dy + 'px,0) scale(' + scale + ')',
        clipPath: 'inset(' + y + 'px ' + x + 'px round ' + radius / scale + 'px)',
      },
    };
  }

  // Preserve native navigation. A second Home click scrolls the current feed.
  function scrollHomeToTop() {
    const home = document.querySelector('.main-view-container [data-testid="home-page"]');
    if (!home) return;
    for (let el = home; el; el = el.parentElement) {
      if (el.scrollTop > 0) {
        el.scrollTo({ top: 0, behavior: REDUCED_MOTION.matches ? 'instant' : 'smooth' });
        break;
      }
      if (el.classList.contains('main-view-container')) break;
    }
  }

  // Search results can be cards, rows, links or suggestions. Wait for navigation
  // so playing a song or dismissing the dropdown never moves the viewport.
  // Preserve the artwork bounds before Spotify dismisses the search popup.
  function searchArtwork(target, event) {
    for (let row = target; row && row !== document.body; row = row.parentElement) {
      if (row.matches('main, [role="listbox"], #search-dropdown, [data-testid="search-dropdown"], #recent-searches-dropdown, [data-testid="recent-searches-dropdown"], [data-testid="home-page"]')) break;
      const image = row.matches('img') ? row : row.querySelector('img');
      if (image) {
        const rect = image.getBoundingClientRect();
        if (rect.width && rect.height && Math.abs(rect.width - rect.height) < 6 &&
            (!event.clientY || (event.clientY >= rect.top - 65 && event.clientY <= rect.bottom + 65))) {
          return { image, rect, bitmap: copyCardArtwork(image, rect.width, rect.height) };
        }
      }
      if (row.matches('[role="option"], [data-encore-id="card"], [data-encore-id="listRow"]')) break;
    }
    const box = target.getBoundingClientRect();
    const x = event.clientX || box.left + box.width / 2;
    const y = event.clientY || box.top + box.height / 2;
    return { image: null, rect: new DOMRect(x - 24, y - 24, 48, 48) };
  }

  // Suppress Spotify's lingering popup in the same frame as the search zoom.
  // Keep the search query and let the next search interaction reopen it.
  let dismissSearchCleanup = null;
  function dismissSearchPopup(item) {
    dismissSearchCleanup?.();
    const input = document.querySelector('[data-testid="search-input"], #global-nav-bar input[role="combobox"]');
    const list = item.list;
    const root = document.documentElement;
    root.setAttribute('data-tempo-dismiss-search', '');
    list?.setAttribute('data-tempo-dismiss-list', '');
    const controller = new AbortController();
    const restore = () => {
      controller.abort();
      dismissSearchCleanup = null;
      root.removeAttribute('data-tempo-dismiss-search');
      document.querySelectorAll('[data-tempo-dismiss-list]').forEach(el => el.removeAttribute('data-tempo-dismiss-list'));
    };
    dismissSearchCleanup = restore;
    for (const type of ['focusin', 'pointerdown', 'input', 'keydown']) {
      document.addEventListener(type, event => {
        if (event.target.closest?.('[data-testid="search-input"], form[role="search"], #global-nav-bar [role="combobox"]') ||
            (event.type === 'keydown' && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k')) restore();
      }, { capture: true, signal: controller.signal });
    }
    const focused = document.activeElement;
    if (focused === input || list?.contains(focused) || focused?.closest('form[role="search"], #search-dropdown, #recent-searches-dropdown')) {
      focused.blur();
    }
  }

  function openSearchArtwork(item) {
    if (item.suggestion) queueMicrotask(() => dismissSearchPopup(item));
    const panel = document.querySelector('.main-view-container') || document.querySelector('main');
    const bounds = panel?.getBoundingClientRect();
    if (!bounds?.width || !bounds.height) return openSearchResult(item);
    const cover = item.artwork;
    const rect = cover.rect;
    const album = item.destination.type === 'album';
    const radius = album ? Math.min(6, rect.width / 12) : Math.min(rect.width, rect.height) / 2;
    item.artRadius = album ? radius + 'px' : '50%';
    const { x, y, scale, from, windowBox } = cardTransform(rect, bounds, radius);
    item.panel = panel;
    item.from = from;
    item.windowBox = windowBox;
    item.face = makeShortcutFace(null, rect, scale, x, y, cover);
    openShortcutPage(item);
  }

  function openSearchResult(item) {
    clearScene();
    resetShortcutMotion();
    const panel = document.querySelector('.main-view-container') || document.querySelector('main');
    if (!panel?.animate || !shortcutMotionAllowed()) return;
    const rect = panel.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, item.x - rect.left));
    const y = Math.max(0, Math.min(rect.height, item.y - rect.top));
    const origin = x + 'px ' + y + 'px';
    const motion = panel.animate([
      { opacity: .35, transformOrigin: origin, transform: 'translate3d(0,12px,0) scale(.955)' },
      { opacity: 1, transformOrigin: origin, transform: 'translate3d(0,0,0) scale(1)' },
    ], { duration: 330, easing: 'cubic-bezier(.2,.76,.22,1)' });
    const cancel = () => motion.cancel();
    activeShortcut = cancel;
    const clear = () => { if (activeShortcut === cancel) activeShortcut = null; };
    motion.finished.then(clear, clear);
  }

  function captureShortcut(event) {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest('[data-testid="now-playing-bar"]')) return;
    resetShortcutMotion();
    if (!shortcutMotionAllowed() || target.closest('[data-testid="play-button"], [data-testid="more-button"]')) return;
    const suggestion = target.closest(searchPopupSelector);
    const inSearch = target.closest('[data-testid="search-page"], [data-testid="top-result-card"]') ||
      (target.closest('main') && (location.pathname.startsWith('/search') || lastRoutePath.startsWith('/search')));
    if (!suggestion && target.closest('button')) return;
    if (suggestion || inSearch) {
      pendingShortcut = {
        suggestion: Boolean(suggestion), list: suggestion?.closest('[role="listbox"]'),
        search: true, artwork: searchArtwork(target, event), x: event.clientX, y: event.clientY, frame: 0,
        timeout: setTimeout(resetShortcutMotion, 900),
      };
      return;
    }
    const shelf = target.closest('main [data-encore-id="card"]');
    const tile = shelf || target.closest('div:has(> [data-testid="shortcut-background"])') ||
      target.closest('[data-testid="shortcut-card"], [data-testid="shortcuts-section"] [role="button"]');
    if (!tile) return;
    const panel = tile.closest('.main-view-container') || tile.closest('main');
    if (!panel?.animate) return;
    // If a card is clicked mid-entry, measure it in its final position.
    for (const el of [tile.closest('[data-testid="home-page"]'), panel]) {
      if (!el) continue;
      for (const animation of el.getAnimations()) {
        if (animation.animationName === 'tempo-home-enter') animation.cancel();
      }
    }
    const cover = shelf && shelfCover(shelf);
    if (shelf && !cover) return;
    const rect = cover?.rect || tile.getBoundingClientRect();
    const bounds = panel.getBoundingClientRect();
    if (!rect.width || !rect.height || !bounds.width || bounds.height <= rect.height ||
        bounds.width < rect.width - 1) return;

    const { x, y, scale, from, windowBox } = cardTransform(rect, bounds, cover?.radius ?? 5);
    const item = {
      panel, face: makeShortcutFace(tile, rect, scale, x, y, cover),
      from, windowBox, homeRect: rect,
      artist: !!tile.querySelector('a[href^="/artist/"]:not([data-encore-id="cardSubtitle"] *)'),
      frame: 0, timeout: 0,
    };
    pendingShortcut = item;
    // Some Spotify versions use an internal history stack. In those builds,
    // start when React unmounts the tile. A play-only click expires quietly.
    const check = () => {
      if (pendingShortcut !== item) return;
      if (!tile.isConnected) openShortcutPage(item);
      else item.frame = requestAnimationFrame(check);
    };
    item.frame = requestAnimationFrame(check);
    item.timeout = setTimeout(resetShortcutMotion, 700);
  }
  window.addEventListener('click', captureShortcut, true);
  window.addEventListener('resize', resetShortcutMotion);
  document.addEventListener('visibilitychange', resetShortcutMotion);
  REDUCED_MOTION.addEventListener?.('change', resetShortcutMotion);


  let pendingNavDir = 0; // -1 = back, 1 = forward, 0 = vertical/standard
  let pendingNavDirAt = 0;

  document.addEventListener(
    'click',
    (event) => {
      if (!prefs.animEnabled || REDUCED_MOTION.matches) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;

      const homeBtn = target.closest('#global-nav-bar [data-testid="home-button"]');
      if (homeBtn) {
        pendingNavDir = 0;
        pendingNavDirAt = performance.now();
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
        scrollHomeToTop();
        triggerAnim(homeBtn, 'home', 320);
        const mainEl = document.querySelector('main');
        if (mainEl) mainEl.style.setProperty('--tempo-nav-dx', '0px');
        disarmSameNodePageReveal();
        return;
      }

      const navBtn = target.closest(
        '#global-nav-bar [data-testid="top-bar-back-button"], #global-nav-bar [data-testid="top-bar-forward-button"]',
      );
      if (navBtn && !navBtn.hasAttribute('disabled')) {
        const navId = navBtn.getAttribute('data-testid') || '';
        pendingNavDir = navId === 'top-bar-back-button' ? -1 : 1;
        pendingNavDirAt = performance.now();
        return;
      }

      const btn = target.closest('[data-testid="now-playing-bar"] button');
      if (!btn || btn.classList.contains('tempo-sp-quality-btn')) return;

      const testId = btn.getAttribute('data-testid') || '';
      if (testId === 'control-button-playpause') {
        triggerBtnAnim(btn, 'play', 500);
      } else if (testId === 'control-button-skip-back') {
        pendingTrackDir = -1;
        pendingTrackDirAt = performance.now();
        triggerBtnAnim(btn, 'prev', 380);
      } else if (testId === 'control-button-skip-forward') {
        pendingTrackDir = 1;
        pendingTrackDirAt = performance.now();
        triggerBtnAnim(btn, 'next', 380);
      } else if (testId === 'control-button-shuffle') {
        triggerBtnAnim(btn, 'shuffle', 420);
      } else if (testId === 'control-button-repeat') {
        triggerBtnAnim(btn, 'repeat', 480);
      } else if (testId === 'add-button') {
        triggerAnim(btn, 'like', 400);
      } else if (testId === 'volume-bar-toggle-mute-button') {
        triggerAnim(btn, 'vol', 300);
      }
    },
    true,
  );
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.code !== 'Space' || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
      const ae = document.activeElement;
      if (
        ae &&
        (ae.tagName === 'INPUT' ||
          ae.tagName === 'TEXTAREA' ||
          ae.tagName === 'SELECT' ||
          ae.tagName === 'BUTTON' ||
          ae.isContentEditable)
      ) {
        return;
      }
      const playBtn = document.querySelector('[data-testid="now-playing-bar"] [data-testid="control-button-playpause"]');
      if (playBtn && !playBtn.disabled && playBtn.getAttribute('aria-disabled') !== 'true') {
        triggerBtnAnim(playBtn, 'play', 500);
      }
    },
    true,
  );

  function positionTip(tip, x, y, text, deltaText) {
    if (!prefs.animEnabled) return;
    ensureTooltips();
    const clampedX = Math.max(36, Math.min(window.innerWidth - 36, x));
    const clampedY = Math.max(8, y - 28);
    if (tip === progressTip) {
      if (progressTipTimeText.nodeValue !== text) progressTipTimeText.nodeValue = text;
      if (deltaText) {
        if (progressTipDeltaText.nodeValue !== deltaText) progressTipDeltaText.nodeValue = deltaText;
        if (progressTipDelta.hidden) progressTipDelta.hidden = false;
      } else if (!progressTipDelta.hidden) {
        progressTipDelta.hidden = true;
      }
    } else if (volumeTipText.nodeValue !== text) {
      volumeTipText.nodeValue = text;
    }
    const nextX = `${clampedX.toFixed(1)}px`;
    const nextY = `${clampedY.toFixed(1)}px`;
    if (tip._tempoLastX !== nextX) {
      tip._tempoLastX = nextX;
      tip.style.setProperty('--tempo-tip-x', nextX);
    }
    if (tip._tempoLastY !== nextY) {
      tip._tempoLastY = nextY;
      tip.style.setProperty('--tempo-tip-y', nextY);
    }
    if (tip.dataset.visible !== 'true') {
      tip.dataset.visible = 'true';
    }
  }

  function hideTip(tip) {
    if (tip.dataset.visible === 'true') tip.dataset.visible = 'false';
    if (tip === progressTip) {
      delete tip.dataset.scrubbing;
      tip.style.setProperty('--tempo-tip-tilt', '0deg');
      progressTipDelta.hidden = true;
    }
  }

  let activeScrubType = null;
  let activeScrubEl = null;
  let hoveredProgressBar = null;

  // Lightweight spring-physics state (only ticks while actively scrubbing, stops at rest)
  const scrubPhys = {
    rafId: 0,
    lastTime: 0,
    downX: 0,
    didDrag: false,
    targetX: 0,
    displayX: 0,
    targetY: 0,
    vx: 0,
    tiltDeg: 0,
    knobSx: 1.24,
    knobSy: 1.24,
    knobSkew: 0,
    startSec: -1,
    totalSec: 0,
    lastRatio: 0,
    trackRect: null,
    volTrackRect: null,
  };

  function readProgressTrackRect(pBar) {
    const track = pBar.querySelector('[data-testid="progress-bar"]') || pBar;
    const rect = track.getBoundingClientRect();
    return rect.width > 0 ? rect : null;
  }

  function formatScrubDelta(deltaSec) {
    const rounded = Math.round(deltaSec);
    if (Math.abs(rounded) < 2) return '';
    const sign = rounded > 0 ? '+' : '−';
    return `${sign}${formatSeconds(Math.abs(rounded))}`;
  }

  function stepScrubPhysics(now) {
    scrubPhys.rafId = 0;
    const pBar = activeScrubType === 'progress' ? activeScrubEl : null;
    if (!pBar || !pBar.isConnected || !prefs.animEnabled) {
      return;
    }

    const dt = scrubPhys.lastTime ? Math.min(0.05, Math.max(0.004, (now - scrubPhys.lastTime) / 1000)) : 0.016;
    scrubPhys.lastTime = now;

    // Smooth spring follow for the floating tooltip pill
    const prevDisplayX = scrubPhys.displayX;
    const followAlpha = 1 - Math.exp(-24 * dt);
    scrubPhys.displayX += (scrubPhys.targetX - scrubPhys.displayX) * followAlpha;

    // Smoothed horizontal velocity in px/sec -> drives liquid pill stretch & tooltip tilt
    const instVx = (scrubPhys.displayX - prevDisplayX) / dt;
    const velAlpha = 1 - Math.exp(-16 * dt);
    scrubPhys.vx += (instVx - scrubPhys.vx) * velAlpha;

    const speedNorm = Math.min(1, Math.abs(scrubPhys.vx) / 950);
    const dir = scrubPhys.vx >= 0 ? 1 : -1;

    const targetSx = 1.22 + speedNorm * 0.34;
    const targetSy = 1.22 - speedNorm * 0.22;
    const targetSkew = -dir * speedNorm * 9.5;
    const targetTilt = Math.max(-8.5, Math.min(8.5, (scrubPhys.vx / 130)));

    const shapeAlpha = 1 - Math.exp(-18 * dt);
    scrubPhys.knobSx += (targetSx - scrubPhys.knobSx) * shapeAlpha;
    scrubPhys.knobSy += (targetSy - scrubPhys.knobSy) * shapeAlpha;
    scrubPhys.knobSkew += (targetSkew - scrubPhys.knobSkew) * shapeAlpha;
    scrubPhys.tiltDeg += (targetTilt - scrubPhys.tiltDeg) * shapeAlpha;

    const track = pBar.querySelector('[data-testid="progress-bar"]') || pBar;
    track.style.setProperty('--tempo-knob-sx', scrubPhys.knobSx.toFixed(3));
    track.style.setProperty('--tempo-knob-sy', scrubPhys.knobSy.toFixed(3));
    track.style.setProperty('--tempo-knob-skew', `${scrubPhys.knobSkew.toFixed(2)}deg`);

    progressTip.dataset.scrubbing = 'true';
    progressTip.style.setProperty('--tempo-tip-tilt', `${scrubPhys.tiltDeg.toFixed(2)}deg`);

    if (scrubPhys.totalSec > 0) {
      const targetSec = scrubPhys.lastRatio * scrubPhys.totalSec;
      const deltaStr = scrubPhys.startSec >= 0 ? formatScrubDelta(targetSec - scrubPhys.startSec) : '';
      positionTip(progressTip, scrubPhys.displayX, scrubPhys.targetY, formatSeconds(targetSec), deltaStr);
    }

    scrubPhys.rafId = requestAnimationFrame(stepScrubPhysics);
  }

  function updateProgressTip(bar, clientX, isScrubbingNow) {
    ensureScrubFxMounted(bar);
    const rect = (isScrubbingNow && scrubPhys.trackRect) || readProgressTrackRect(bar);
    if (!rect || rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const clampedX = rect.left + ratio * rect.width;

    if (!isScrubbingNow) {
      bar.style.setProperty('--tempo-hover-pct', `${(ratio * 100).toFixed(3)}%`);
      bar.dataset.tempoHovering = 'true';
      hoveredProgressBar = bar;
    }

    const durEl = document.querySelector('[data-testid="playback-duration"]');
    const totalSec = parseTimeToSeconds(durEl && durEl.textContent);
    scrubPhys.totalSec = totalSec;
    scrubPhys.lastRatio = ratio;
    scrubPhys.targetX = clampedX;
    scrubPhys.targetY = rect.top;

    if (totalSec <= 0) {
      hideTip(progressTip);
      return;
    }

    if (isScrubbingNow && !REDUCED_MOTION.matches) {
      if (!scrubPhys.rafId) {
        scrubPhys.lastTime = 0;
        scrubPhys.rafId = requestAnimationFrame(stepScrubPhysics);
      }
      return;
    }

    positionTip(progressTip, clampedX, rect.top, formatSeconds(ratio * totalSec), '');
  }

  /* =========================================================================
     180 FPS Real-Time Volume Drag Engine
     Spotify's VolumeBar defines `useCallback(() => <VolumeIcon volume={W}/>, [e, W])`
     as an inline React component type, causing React to unmount & remount
     <svg id="volume-icon"> on EVERY pixel of pointermove during drag.
     Each SVG remount triggers Blink's global :has() style invalidation across
     all ~8,600 DOM nodes (50-120ms/move).
     While dragging, we keep Spotify in `shouldDragValueBeUsed = true` (so W stays
     constant and <svg id="volume-icon"> NEVER remounts), render the track fill,
     handle & GPU tooltip at native 180 FPS via rAF, and drive live audio volume
     at 40 Hz directly through Spotify's native volume helper — committing cleanly
     through Spotify's native pointerup on release.
     ========================================================================= */
  let volTipTimer = 0;
  let cachedVolHelper = null;
  function findVolumeHelper(volBar) {
    if (cachedVolHelper && typeof cachedVolHelper.setVolume === 'function') {
      return cachedVolHelper;
    }
    if (!volBar) return null;
    try {
      const fk = Object.keys(volBar).find((k) => k.startsWith('__reactFiber'));
      if (!fk) return null;
      let f = volBar[fk];
      for (let depth = 0; depth < 8 && f; depth++, f = f.return) {
        let h = f.memoizedState;
        for (let hi = 0; hi < 24 && h; hi++, h = h.next) {
          const st = h.memoizedState;
          if (
            Array.isArray(st) &&
            st.length === 2 &&
            typeof st[0] === 'function' &&
            Array.isArray(st[1])
          ) {
            const dep = st[1][0];
            if (dep && typeof dep === 'object' && typeof dep.setVolume === 'function') {
              cachedVolHelper = dep;
              return dep;
            }
          }
        }
      }
    } catch {}
    return null;
  }

  const volDrag = {
    active: false,
    bypassing: false,
    moved: false,
    volBar: null,
    trackEl: null,
    handleEl: null,
    rect: null,
    helper: null,
    pointerId: 1,
    lastRatio: 0,
    lastAudioRatio: -1,
    lastAudioTs: 0,
    lastClientX: 0,
    lastClientY: 0,
    rafId: 0,
    audioTimer: 0,
    fallbackTimer: 0,
  };

  function applyVolDragVisual(ratio) {
    const pct = `${(ratio * 100).toFixed(3)}%`;
    if (volDrag.trackEl) {
      volDrag.trackEl.style.setProperty('--progress-bar-transform', pct);
    }
    if (volDrag.handleEl) {
      volDrag.handleEl.style.left = pct;
    }
    if (prefs.animEnabled && volDrag.rect) {
      positionTip(
        volumeTip,
        volDrag.rect.left + ratio * volDrag.rect.width,
        volDrag.rect.top,
        `${Math.round(ratio * 100)} %`,
      );
    }
  }

  function flushVolDragVisual() {
    volDrag.rafId = 0;
    if (!volDrag.active) return;
    applyVolDragVisual(volDrag.lastRatio);
  }

  function commitVolDragAudio(ratio) {
    if (!volDrag.helper) return;
    volDrag.lastAudioTs = performance.now();
    volDrag.lastAudioRatio = ratio;
    try {
      volDrag.helper.setVolume(ratio);
    } catch {
      cachedVolHelper = null;
      volDrag.helper = null;
    }
  }

  function finishVolumeDrag(event, synthesizeRelease) {
    if (!volDrag.active) return;
    if (volDrag.rafId) {
      cancelAnimationFrame(volDrag.rafId);
      volDrag.rafId = 0;
    }
    if (volDrag.audioTimer) {
      window.clearTimeout(volDrag.audioTimer);
      volDrag.audioTimer = 0;
    }
    if (volDrag.fallbackTimer) {
      window.clearTimeout(volDrag.fallbackTimer);
      volDrag.fallbackTimer = 0;
    }

    const vBar = volDrag.volBar;
    const trackEl = volDrag.trackEl;
    const wasMoved = volDrag.moved;
    const finalX =
      event && typeof event.clientX === 'number' ? event.clientX : volDrag.lastClientX;
    const finalY =
      event && typeof event.clientY === 'number' ? event.clientY : volDrag.lastClientY;
    let finalRatio = volDrag.lastRatio;
    if (volDrag.rect && volDrag.rect.width > 0 && typeof finalX === 'number') {
      finalRatio = Math.max(0, Math.min(1, (finalX - volDrag.rect.left) / volDrag.rect.width));
    }

    if (wasMoved) {
      applyVolDragVisual(finalRatio);
      if (volDrag.helper && Math.abs(finalRatio - volDrag.lastAudioRatio) > 0.0005) {
        commitVolDragAudio(finalRatio);
      }
    }

    volDrag.active = false;
    volDrag.moved = false;
    volDrag.volBar = null;
    volDrag.trackEl = null;
    volDrag.handleEl = null;
    volDrag.rect = null;
    volDrag.helper = null;

    if (vBar) {
      delete vBar.dataset.tempoScrubbing;
      delete vBar.dataset.tempoSeekGlide;
    }
    scrubPhys.volTrackRect = null;
    hideTip(volumeTip);

    if (synthesizeRelease && trackEl && trackEl.isConnected) {
      volDrag.bypassing = true;
      try {
        window.dispatchEvent(
          new PointerEvent('pointerup', {
            bubbles: true,
            cancelable: true,
            clientX: finalX,
            clientY: finalY,
            button: 0,
            buttons: 0,
            pointerId: volDrag.pointerId || 1,
            pointerType: 'mouse',
            isPrimary: true,
          }),
        );
      } catch {} finally {
        volDrag.bypassing = false;
      }
    }
  }

  window.addEventListener(
    'pointerdown',
    (event) => {
      if (event.button !== 0 || volDrag.bypassing) return;
      const target = event.target instanceof Element ? event.target : null;
      const vSliderHit =
        target &&
        target.closest(
          '[data-testid="volume-bar"] [data-testid="progress-bar"], [data-testid="volume-bar"] input[type="range"]',
        );
      const vBar = vSliderHit ? target.closest('[data-testid="volume-bar"]') : null;
      if (!vBar) return;

      const trackEl = vBar.querySelector('[data-testid="progress-bar"]');
      const rect = readProgressTrackRect(vBar);
      if (!trackEl || !rect) return;

      const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
      volDrag.active = true;
      volDrag.moved = false;
      volDrag.volBar = vBar;
      volDrag.trackEl = trackEl;
      volDrag.handleEl = trackEl.querySelector('[data-testid="progress-bar-handle"]');
      volDrag.rect = rect;
      volDrag.helper = findVolumeHelper(vBar);
      volDrag.pointerId = event.pointerId || 1;
      volDrag.lastRatio = ratio;
      volDrag.lastAudioRatio = ratio;
      volDrag.lastAudioTs = performance.now();
      volDrag.lastClientX = event.clientX;
      volDrag.lastClientY = event.clientY;
      scrubPhys.volTrackRect = rect;

      window.clearTimeout(volTipTimer);
      volTipTimer = 0;
      delete vBar.dataset.tempoSeekGlide;
      if (prefs.animEnabled) {
        vBar.dataset.tempoScrubbing = 'true';
        positionTip(volumeTip, rect.left + ratio * rect.width, rect.top, `${Math.round(ratio * 100)} %`);
      }
    },
    true,
  );

  const onVolDragMove = (event) => {
    if (!volDrag.active || volDrag.bypassing) return;
    if (typeof event.buttons === 'number' && (event.buttons & 1) === 0) {
      finishVolumeDrag(event, true);
      return;
    }
    event.stopImmediatePropagation();
    const rect = volDrag.rect;
    if (!rect || rect.width <= 0) return;

    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    volDrag.moved = true;
    volDrag.lastRatio = ratio;
    volDrag.lastClientX = event.clientX;
    volDrag.lastClientY = event.clientY;

    if (!volDrag.rafId) {
      volDrag.rafId = requestAnimationFrame(flushVolDragVisual);
    }

    if (volDrag.helper) {
      const now = performance.now();
      const atEdge = (ratio === 0 || ratio === 1) && ratio !== volDrag.lastAudioRatio;
      if (atEdge || (now - volDrag.lastAudioTs >= 25 && Math.abs(ratio - volDrag.lastAudioRatio) >= 0.004)) {
        if (volDrag.audioTimer) {
          window.clearTimeout(volDrag.audioTimer);
          volDrag.audioTimer = 0;
        }
        commitVolDragAudio(ratio);
      } else if (!volDrag.audioTimer) {
        volDrag.audioTimer = window.setTimeout(() => {
          volDrag.audioTimer = 0;
          if (volDrag.active && Math.abs(volDrag.lastRatio - volDrag.lastAudioRatio) >= 0.002) {
            commitVolDragAudio(volDrag.lastRatio);
          }
        }, 25);
      }
    } else if (!volDrag.fallbackTimer && volDrag.trackEl) {
      // Graceful fallback if Spotify ever alters VolumeBar React fiber hooks
      volDrag.fallbackTimer = window.setTimeout(() => {
        volDrag.fallbackTimer = 0;
        if (!volDrag.active || !volDrag.trackEl || !volDrag.trackEl.isConnected) return;
        volDrag.bypassing = true;
        try {
          volDrag.trackEl.dispatchEvent(
            new PointerEvent('pointermove', {
              bubbles: true,
              cancelable: true,
              clientX: volDrag.lastClientX,
              clientY: volDrag.lastClientY,
              button: 0,
              buttons: 1,
              pointerId: volDrag.pointerId || 1,
              pointerType: 'mouse',
              isPrimary: true,
            }),
          );
        } catch {} finally {
          volDrag.bypassing = false;
        }
      }, 90);
    }
  };
  window.addEventListener('pointermove', onVolDragMove, true);
  window.addEventListener('mousemove', onVolDragMove, true);

  window.addEventListener(
    'pointerup',
    (event) => {
      if (!volDrag.active || volDrag.bypassing) return;
      finishVolumeDrag(event, false);
    },
    true,
  );
  window.addEventListener(
    'pointercancel',
    (event) => {
      if (!volDrag.active || volDrag.bypassing) return;
      finishVolumeDrag(event, true);
    },
    true,
  );
  window.addEventListener('blur', () => {
    if (!volDrag.active) return;
    finishVolumeDrag(null, true);
  });

  function updateVolumeTip(volBar, clientX, useCachedRect) {
    const rect = (useCachedRect && scrubPhys.volTrackRect) || readProgressTrackRect(volBar);
    if (!rect || rect.width <= 0) return;
    let ratio;
    if (typeof clientX === 'number') {
      ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    } else {
      const input = volBar.querySelector('input[type="range"]');
      const v = input ? Number.parseFloat(input.value) : NaN;
      const max = input ? Number.parseFloat(input.max || '1') : 1;
      ratio = Number.isFinite(v) && max > 0 ? Math.max(0, Math.min(1, v / max)) : 0.5;
    }
    positionTip(volumeTip, rect.left + ratio * rect.width, rect.top, `${Math.round(ratio * 100)} %`);
  }

  let hoverMoveFrame = 0;
  let pendingHoverEvent = null;

  function processHoverPointerMove() {
    hoverMoveFrame = 0;
    const ev = pendingHoverEvent;
    pendingHoverEvent = null;
    if (volDrag.active) return;
    if (!ev || !prefs.animEnabled) {
      hideTip(progressTip);
      hideTip(volumeTip);
      if (hoveredProgressBar) {
        delete hoveredProgressBar.dataset.tempoHovering;
        hoveredProgressBar = null;
      }
      return;
    }
    if (activeScrubEl) {
      if (activeScrubType === 'progress') {
        if (!scrubPhys.didDrag && Math.abs(ev.clientX - scrubPhys.downX) >= 5) {
          scrubPhys.didDrag = true;
          // User transitioned from click into active drag -> drop click-glide lag for 1:1 tracking
          clearSeekGlide(activeScrubEl);
          activeScrubEl.dataset.tempoScrubbing = 'true';
        }
        if (scrubPhys.didDrag) {
          updateProgressTip(activeScrubEl, ev.clientX, true);
        }
      }
      return;
    }
    const target = ev.target instanceof Element ? ev.target : null;
    const pBar = target && target.closest('[data-testid="playback-progressbar"]');
    if (pBar) {
      if (!clickTipHoldTimer) {
        updateProgressTip(pBar, ev.clientX, false);
      }
    } else {
      if (!clickTipHoldTimer) hideTip(progressTip);
      if (hoveredProgressBar) {
        delete hoveredProgressBar.dataset.tempoHovering;
        hoveredProgressBar = null;
      }
    }

    const vBar =
      target &&
      target.closest(
        '[data-testid="volume-bar"] [data-testid="progress-bar"], [data-testid="volume-bar"] input[type="range"]',
      )
        ? target.closest('[data-testid="volume-bar"]')
        : null;
    if (vBar) updateVolumeTip(vBar, ev.clientX, false);
    else if (!volTipTimer) hideTip(volumeTip);
  }

  document.addEventListener(
    'pointermove',
    (event) => {
      if (volDrag.active) return;
      // Skip rAF + deep closest() walks whenever moving across the upper main viewport
      // while not scrubbing and no bar tooltip is open.
      if (
        !activeScrubEl &&
        !hoveredProgressBar &&
        progressTip.dataset.visible !== 'true' &&
        volumeTip.dataset.visible !== 'true' &&
        typeof event.clientY === 'number' &&
        (event.clientY < window.innerHeight - 120 || event.target?.closest?.('[data-testid="player-controls"] button'))
      ) {
        return;
      }
      pendingHoverEvent = event;
      if (!hoverMoveFrame) {
        hoverMoveFrame = requestAnimationFrame(processHoverPointerMove);
      }
    },
    { passive: true },
  );

  document.addEventListener(
    'pointerdown',
    (event) => {
      if (!prefs.animEnabled || event.button !== 0) return;
      const target = event.target instanceof Element ? event.target : null;
      const pBar = target && target.closest('[data-testid="playback-progressbar"]');
      if (pBar) {
        window.clearTimeout(clickTipHoldTimer);
        clickTipHoldTimer = 0;
        clearSeekGlide(pBar);

        activeScrubType = 'progress';
        activeScrubEl = pBar;
        scrubPhys.downX = event.clientX;
        scrubPhys.didDrag = false;
        delete pBar.dataset.tempoHovering;

        const npb = pBar.closest('[data-testid="now-playing-bar"]');
        if (npb) npb.dataset.tempoScrubbingBar = 'true';

        const rect = readProgressTrackRect(pBar);
        scrubPhys.trackRect = rect;
        const prevRatio = readCurrentBarRatio(pBar);
        const ratio = rect ? Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) : 0;
        const clampedX = rect ? rect.left + ratio * rect.width : event.clientX;

        const durEl = document.querySelector('[data-testid="playback-duration"]');
        const posEl = document.querySelector('[data-testid="playback-position"]');
        const totalSec = parseTimeToSeconds(durEl && durEl.textContent);
        const startSec = posEl ? parseTimeToSeconds(posEl.textContent) : -1;

        scrubPhys.displayX = clampedX;
        scrubPhys.targetX = clampedX;
        scrubPhys.targetY = rect ? rect.top : event.clientY;
        scrubPhys.vx = 0;
        scrubPhys.tiltDeg = 0;
        scrubPhys.knobSx = 1.24;
        scrubPhys.knobSy = 1.24;
        scrubPhys.knobSkew = 0;
        scrubPhys.lastRatio = ratio;
        scrubPhys.totalSec = totalSec;
        scrubPhys.startSec = startSec;

        // Capture phase runs BEFORE Spotify updates --progress-bar-transform,
        // so enabling click-glide here lets Chromium smoothly interpolate the jump!
        if (!REDUCED_MOTION.matches) {
          const jumpDelta = prevRatio >= 0 ? ratio - prevRatio : 0;
          const jumpMag = Math.min(1, Math.abs(jumpDelta) * 2.8);
          const jumpDir = jumpDelta >= 0 ? 1 : -1;
          const track = pBar.querySelector('[data-testid="progress-bar"]') || pBar;
          track.style.setProperty('--tempo-knob-sx', (1.22 + jumpMag * 0.34).toFixed(3));
          track.style.setProperty('--tempo-knob-sy', (1.18 - jumpMag * 0.16).toFixed(3));
          track.style.setProperty('--tempo-knob-skew', `${(-jumpDir * jumpMag * 8.5).toFixed(2)}deg`);
          pBar.dataset.tempoSeekGlide = 'true';
          triggerSeekPulse(pBar, ratio, false);

          if (totalSec > 0) {
            const targetSec = ratio * totalSec;
            const deltaStr = startSec >= 0 ? formatScrubDelta(targetSec - startSec) : '';
            progressTip.dataset.scrubbing = 'true';
            progressTip.style.setProperty('--tempo-tip-tilt', `${(jumpDir * jumpMag * 6.5).toFixed(2)}deg`);
            positionTip(progressTip, clampedX, scrubPhys.targetY, formatSeconds(targetSec), deltaStr);
          }
        } else {
          pBar.dataset.tempoScrubbing = 'true';
          updateProgressTip(pBar, event.clientX, true);
        }
        return;
      }
    },
    true,
  );

  const endScrub = () => {
    if (!activeScrubEl) return;
    const endedEl = activeScrubEl;
    const endedType = activeScrubType;
    const wasDrag = scrubPhys.didDrag;

    if (scrubPhys.rafId) {
      cancelAnimationFrame(scrubPhys.rafId);
      scrubPhys.rafId = 0;
    }

    delete endedEl.dataset.tempoScrubbing;
    if (endedType === 'progress') {
      const npb = endedEl.closest('[data-testid="now-playing-bar"]');
      if (wasDrag) {
        if (npb) delete npb.dataset.tempoScrubbingBar;
        clearSeekGlide(endedEl);
        triggerSeekPulse(endedEl, scrubPhys.lastRatio, true);
        hideTip(progressTip);
      } else if (!REDUCED_MOTION.matches) {
        // Click-to-seek: let the smooth 270ms glide finish, bounce-settle on arrival,
        // and briefly hold the confirmation timestamp pill before relaxing cleanly.
        progressTip.style.setProperty('--tempo-tip-tilt', '0deg');
        window.clearTimeout(seekGlideTimer);
        seekGlideTimer = window.setTimeout(() => {
          seekGlideTimer = 0;
          clearSeekGlide(endedEl);
          if (npb) delete npb.dataset.tempoScrubbingBar;
          endedEl.dataset.tempoSeekSettle = 'true';
          window.clearTimeout(seekSettleTimer);
          seekSettleTimer = window.setTimeout(() => {
            delete endedEl.dataset.tempoSeekSettle;
          }, 340);
        }, 280);

        window.clearTimeout(clickTipHoldTimer);
        clickTipHoldTimer = window.setTimeout(() => {
          clickTipHoldTimer = 0;
          delete progressTip.dataset.scrubbing;
          progressTipDelta.hidden = true;
          if (!endedEl.matches || !endedEl.matches(':hover')) {
            hideTip(progressTip);
          }
        }, 520);
      } else {
        if (npb) delete npb.dataset.tempoScrubbingBar;
        clearSeekGlide(endedEl);
        hideTip(progressTip);
      }
      scrubPhys.trackRect = null;
      scrubPhys.startSec = -1;
    }

    activeScrubEl = null;
    activeScrubType = null;
    scrubPhys.didDrag = false;
  };
  window.addEventListener('pointerup', endScrub, true);
  window.addEventListener('pointercancel', endScrub, true);
  window.addEventListener('blur', endScrub);

  let lastWheelVol = -1;
  let lastWheelVolAt = 0;
  let boundVolumeWheelEl = null;
  const onVolumeBarWheel = (event) => {
    if (!prefs.animEnabled) return;
    const volBar = boundVolumeWheelEl;
    if (!volBar) return;
    const track = volBar.querySelector('[data-testid="progress-bar"]');
    if (!track) return;
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return;

    event.preventDefault();
    event.stopPropagation();
    const now = performance.now();
    let current = 0.5;
    if (lastWheelVol >= 0 && now - lastWheelVolAt < 220) {
      current = lastWheelVol;
    } else {
      const input = volBar.querySelector('input[type="range"]');
      if (input) {
        const v = Number.parseFloat(input.value);
        const max = Number.parseFloat(input.max || '1') || 1;
        if (Number.isFinite(v)) current = Math.max(0, Math.min(1, v / max));
      }
    }
    const step = event.deltaY < 0 ? 0.05 : -0.05;
    const next = Math.max(0, Math.min(1, Math.round((current + step) * 20) / 20));
    lastWheelVol = next;
    lastWheelVolAt = now;
    const clickX = rect.left + next * rect.width;
    const clickY = rect.top + rect.height / 2;

    const helper = findVolumeHelper(volBar);
    if (helper) {
      try {
        helper.setVolume(next);
      } catch {
        cachedVolHelper = null;
      }
    } else {
      volDrag.bypassing = true;
      try {
        track.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: clickX, clientY: clickY, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
        window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, clientX: clickX, clientY: clickY, button: 0, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      } catch {} finally {
        volDrag.bypassing = false;
      }
    }

    positionTip(volumeTip, clickX, rect.top, `${Math.round(next * 100)} %`);
    window.clearTimeout(volTipTimer);
    volTipTimer = window.setTimeout(() => {
      volTipTimer = 0;
      hideTip(volumeTip);
    }, 850);
  };

  function ensureVolumeWheelBound(bar) {
    if (
      boundVolumeWheelEl &&
      boundVolumeWheelEl.isConnected &&
      bar &&
      bar.contains(boundVolumeWheelEl)
    ) {
      return;
    }
    const volBar = bar ? bar.querySelector('[data-testid="volume-bar"]') : null;
    if (boundVolumeWheelEl === volBar) return;
    if (boundVolumeWheelEl) {
      boundVolumeWheelEl.removeEventListener('wheel', onVolumeBarWheel);
      boundVolumeWheelEl = null;
    }
    if (volBar) {
      // Scoped strictly to volume-bar so window/document have ZERO non-passive wheel
      // listeners and Chromium keeps multi-threaded GPU compositor scrolling active.
      volBar.addEventListener('wheel', onVolumeBarWheel, { passive: false });
      boundVolumeWheelEl = volBar;
    }
  }

  let lastTrackSignature = '';
  let trackEnterPhase = 'a';
  let trackEnterTimer = 0;
  let queuePulseTimer = 0;

  function pulseQueueHeroCard(phase) {
    const heroRow = document.querySelector('#queue-panel > div > div:first-child [data-encore-id="listRow"]');
    if (!heroRow) return;
    heroRow.dataset.tempoQPulse = phase;
    window.clearTimeout(queuePulseTimer);
    queuePulseTimer = window.setTimeout(() => {
      queuePulseTimer = 0;
      if (heroRow.dataset.tempoQPulse === phase) {
        delete heroRow.dataset.tempoQPulse;
      }
    }, 300);
  }

  function checkTrackTransition(bar) {
    if (!bar) return;
    const widget =
      bar.querySelector('[data-testid="now-playing-widget-v2"]') ||
      bar.querySelector('[data-testid="now-playing-widget"]');
    if (!widget) return;
    const titleEl = widget.querySelector('[data-testid="context-item-info-title"]');
    const title = titleEl?.textContent?.trim();
    if (!title) return;
    const link = titleEl.closest('a[href]') || titleEl.querySelector('a[href]');
    const sig = link?.getAttribute('href')?.split('?')[0] || title;
    if (sig !== lastTrackSignature) {
      if (lastTrackSignature && prefs.animEnabled && !REDUCED_MOTION.matches) {
        const now = performance.now();
        const dir = now - pendingTrackDirAt < 2500 ? pendingTrackDir : 1;
        pendingTrackDir = 1;
        pendingTrackDirAt = 0;

        trackEnterPhase = trackEnterPhase === 'a' ? 'b' : 'a';
        const phase = trackEnterPhase;
        widget.style.setProperty('--tempo-track-dir', String(dir));
        widget.dataset.tempoTrackEnter = phase;
        window.clearTimeout(trackEnterTimer);
        trackEnterTimer = window.setTimeout(() => {
          trackEnterTimer = 0;
          if (widget.dataset.tempoTrackEnter === phase) {
            delete widget.dataset.tempoTrackEnter;
          }
        }, 360);

        pulseQueueHeroCard(phase);
      }
      lastTrackSignature = sig;
      if (prefs.animEnabled) queueArtwork();
    }
  }

  /* =========================================================================
     Connected Main-View Route Choreography (Spotify History API + Browser Hook)
     ========================================================================= */
  /* =========================================================================
     Clean Page-Open Reveal Watcher (Replays CSS entrance when React reuses
     DOM containers between same-type pages like Artist A -> Artist B)
     ========================================================================= */
  let lastRoutePath = location.pathname || '/';
  document.documentElement.toggleAttribute('data-tempo-search-page', lastRoutePath === '/search' || lastRoutePath.startsWith('/search/'));
  let pagePhase = 'a';
  let revealObserver = null;
  let revealTimeout = 0;
  let revealFrame = 0;

  function disarmSameNodePageReveal() {
    if (revealObserver) {
      revealObserver.disconnect();
      revealObserver = null;
    }
    if (revealFrame) cancelAnimationFrame(revealFrame);
    revealFrame = 0;
    window.clearTimeout(revealTimeout);
    revealTimeout = 0;
  }

  function readHeaderTitle(header) {
    const title = header.querySelector('[data-testid="entityTitle"], [data-testid="adaptiveEntityTitle"], h1');
    return title?.textContent?.trim() || '';
  }

  function armSameNodePageReveal(navDir) {
    disarmSameNodePageReveal();
    if (!prefs.animEnabled || REDUCED_MOTION.matches || document.hidden) return;
    const mainEl = document.querySelector('main');
    if (!mainEl) return;

    mainEl.style.setProperty('--tempo-nav-dx', navDir ? `${navDir * 9}px` : '0px');
    // New containers animate via CSS. Watch only a reused header, once per frame.
    const header = mainEl.querySelector('[data-testid="entity-header"]');
    if (!header) return;
    const initialTitle = readHeaderTitle(header);
    if (!initialTitle) return;

    revealObserver = new MutationObserver(() => {
      if (revealFrame) return;
      revealFrame = requestAnimationFrame(() => {
        revealFrame = 0;
        if (!header.isConnected || !mainEl.contains(header) || document.hidden ||
            !prefs.animEnabled || REDUCED_MOTION.matches) {
          disarmSameNodePageReveal();
          return;
        }
        const title = readHeaderTitle(header);
        if (!title || title === initialTitle) return;
        pagePhase = pagePhase === 'a' ? 'b' : 'a';
        mainEl.dataset.tempoPagePhase = pagePhase;
        disarmSameNodePageReveal();
      });
    });

    try {
      revealObserver.observe(header, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    } catch {
      disarmSameNodePageReveal();
      return;
    }

    revealTimeout = window.setTimeout(disarmSameNodePageReveal, 2000);
  }

  function handleRouteChange(explicitPath, action) {
    const nextPath =
      typeof explicitPath === 'string' && explicitPath
        ? explicitPath
        : (state.historyApi &&
            state.historyApi.location &&
            state.historyApi.location.pathname) ||
          location.pathname ||
          '/';
    if (nextPath === lastRoutePath) return;
    if (!pendingShortcut && activeShortcut) resetShortcutMotion();
    const prevPath = lastRoutePath;
    lastRoutePath = nextPath;
    document.documentElement.toggleAttribute('data-tempo-search-page', lastRoutePath === '/search' || lastRoutePath.startsWith('/search/'));

    if (pendingShortcut?.search && (nextPath === '/' || nextPath.startsWith('/search') || action === 'POP')) {
      resetShortcutMotion();
    }
    if (prevPath.startsWith('/search') && nextPath.startsWith('/search')) {
      disarmSameNodePageReveal();
      return;
    }
    if (!prefs.animEnabled || REDUCED_MOTION.matches || document.hidden) {
      disarmSameNodePageReveal();
      return;
    }

    const now = performance.now();
    let navDir = now - pendingNavDirAt < 1200 ? pendingNavDir : 0;
    if (navDir === 0 && action === 'POP') {
      navDir = -1;
    }
    pendingNavDir = 0;
    pendingNavDirAt = 0;
    if (pendingShortcut) {
      const match = /^\/(artist|album|playlist)\/([^/?#]+)/.exec(nextPath);
      if (match) pendingShortcut.destination = { type: match[1], id: match[2] };
    }
    if (pendingShortcut?.search) {
      if (/^\/(?:artist|album)\/[^/?#]+\/?(?:[?#].*)?$/.test(nextPath)) {
        openSearchArtwork(pendingShortcut);
      } else {
        openSearchResult(pendingShortcut);
      }
    } else if (pendingShortcut) {
      openShortcutPage(pendingShortcut);
    } else if (nextPath === '/lyrics' || nextPath.startsWith('/lyrics/')) {
      disarmSameNodePageReveal();
      playRouteLyricsMorph();
    } else {
      armSameNodePageReveal(navDir);
    }
    scheduleIdleGc(15000, false);
  }

  function wireHistoryApi(hist) {
    if (!hist || typeof hist.listen !== 'function') return;
    try {
      const initialPath = hist.location && hist.location.pathname;
      if (typeof initialPath === 'string' && initialPath) {
        lastRoutePath = initialPath;
        document.documentElement.toggleAttribute('data-tempo-search-page', lastRoutePath === '/search' || lastRoutePath.startsWith('/search/'));
      }
      hist.listen((updateOrLoc, actionArg) => {
        const loc =
          updateOrLoc && updateOrLoc.location && typeof updateOrLoc.location === 'object'
            ? updateOrLoc.location
            : updateOrLoc;
        const nextPath = loc && typeof loc.pathname === 'string' ? loc.pathname : '';
        const action =
          typeof actionArg === 'string'
            ? actionArg
            : updateOrLoc && typeof updateOrLoc.action === 'string'
              ? updateOrLoc.action
              : '';
        if (nextPath) handleRouteChange(nextPath, action);
      });
    } catch {}
  }

  function installRouteMotionHooks() {
    try {
      const origPush = history.pushState;
      const origReplace = history.replaceState;
      if (typeof origPush === 'function') {
        history.pushState = function (...args) {
          const ret = origPush.apply(this, args);
          handleRouteChange(location.pathname, 'PUSH');
          return ret;
        };
      }
      if (typeof origReplace === 'function') {
        history.replaceState = function (...args) {
          const ret = origReplace.apply(this, args);
          handleRouteChange(location.pathname, 'REPLACE');
          return ret;
        };
      }
      window.addEventListener('popstate', () => handleRouteChange(location.pathname, 'POP'));
    } catch {}
  }
  installRouteMotionHooks();

  /* =========================================================================
     Smooth Fullscreen Lyrics & Cinema GPU Choreography (Off-Main-Thread WAAPI)
     Replaces Spotify's heavy 15-layer cinema-npv View Transition with pure
     compositor-thread transform/opacity animations for locked 144/180Hz smoothness.
     ========================================================================= */
  let lyricsLaunchOrigin = null;
  let activeCinemaAnim = null;

  function isValidCssColor(value) {
    if (!value) return false;
    const s = String(value).trim().toLowerCase();
    return Boolean(s && s !== 'transparent' && s !== 'rgba(0, 0, 0, 0)' && s !== 'initial' && s !== 'inherit' && s !== 'none');
  }

  function markLyricsLaunchOrigin(el, kind) {
    if (!el || !el.isConnected) return;
    try {
      const rect = el.getBoundingClientRect();
      if (!rect || rect.width < 12 || rect.height < 12) return;
      const cs = getComputedStyle(el);
      const bg = isValidCssColor(cs.backgroundColor) ? cs.backgroundColor : '#141824';
      const tint = el.style?.getPropertyValue?.('--tn-lyrics-tint')?.trim() || '';
      lyricsLaunchOrigin = {
        kind: kind || 'card',
        rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom },
        bg,
        tint,
        at: performance.now(),
      };
    } catch {}
  }

  function consumeLyricsLaunchOrigin(maxAgeMs = 700) {
    const o = lyricsLaunchOrigin;
    lyricsLaunchOrigin = null;
    if (!o) return null;
    if (performance.now() - o.at > maxAgeMs) return null;
    return o;
  }

  function readCinemaTargetColor(root, fallbackBg) {
    try {
      const lyricsWrap = root?.querySelector?.('.wYWhVPZoG93lR7ogMIug');
      if (lyricsWrap) {
        const v1 = getComputedStyle(lyricsWrap).getPropertyValue('--lyrics-color-background').trim();
        if (isValidCssColor(v1)) return v1;
      }
      const lyricsBg = root?.querySelector?.('.Ii0P5lvVrAzHgsutQTVz');
      if (lyricsBg) {
        const v2 = getComputedStyle(lyricsBg).backgroundColor;
        if (isValidCssColor(v2)) return v2;
      }
      const cinWrap = root?.querySelector?.('.SJ6kQcks6OWaQD8WvlrE');
      if (cinWrap) {
        const v3 = getComputedStyle(cinWrap).getPropertyValue('--cinema-mode-bg-color-from').trim();
        if (isValidCssColor(v3)) return v3;
      }
      const tint = npLyricsSec?.style?.getPropertyValue?.('--tn-lyrics-tint')?.trim();
      if (isValidCssColor(tint)) return tint;
    } catch {}
    return isValidCssColor(fallbackBg) ? fallbackBg : '#141824';
  }

  function finishActiveCinemaAnim() {
    const cur = activeCinemaAnim;
    if (!cur) return;
    activeCinemaAnim = null;
    try { cur.finish(); } catch {}
  }

  function createMorphStage(dst, baseBg, tintBg, withScrim) {
    const stage = document.createElement('div');
    stage.className = 'tempo-lyrics-stage';
    stage.setAttribute('aria-hidden', 'true');
    stage.style.left = `${Math.round(dst.left)}px`;
    stage.style.top = `${Math.round(dst.top)}px`;
    stage.style.width = `${Math.round(dst.width)}px`;
    stage.style.height = `${Math.round(dst.height)}px`;

    let scrim = null;
    if (withScrim) {
      scrim = document.createElement('div');
      scrim.className = 'tempo-lyrics-scrim';
      stage.appendChild(scrim);
    }

    const morph = document.createElement('div');
    morph.className = 'tempo-lyrics-morph';
    morph.style.background = baseBg || '#141824';

    const morphTint = document.createElement('div');
    morphTint.className = 'tempo-lyrics-morph-tint';
    morphTint.style.background = tintBg || baseBg || '#141824';

    const morphSheen = document.createElement('div');
    morphSheen.className = 'tempo-lyrics-morph-sheen';

    morph.appendChild(morphTint);
    morph.appendChild(morphSheen);
    stage.appendChild(morph);
    return { stage, scrim, morph, morphTint };
  }

  function computeMorphTransform(src, dst) {
    const sx = Math.max(0.08, Math.min(1, src.width / Math.max(1, dst.width)));
    const sy = Math.max(0.08, Math.min(1, src.height / Math.max(1, dst.height)));
    const dx = (src.left + src.width / 2) - (dst.left + dst.width / 2);
    const dy = (src.top + src.height / 2) - (dst.top + dst.height / 2);
    return `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
  }

  function runCinemaEnterAnim(cinemaEl, origin, onReady, onDone) {
    const dst = cinemaEl?.getBoundingClientRect?.();
    if (!cinemaEl || !dst || dst.width < 120 || dst.height < 120) {
      document.documentElement.removeAttribute('data-tempo-cinema-anim');
      onReady();
      onDone();
      return;
    }

    const initialLyricsWrap = cinemaEl.querySelector('.wYWhVPZoG93lR7ogMIug');
    if (initialLyricsWrap) initialLyricsWrap.setAttribute('data-tempo-lyrics-animated', '1');

    const useCardMorph = Boolean(
      origin &&
      origin.kind === 'card' &&
      origin.rect &&
      origin.rect.width > 40 &&
      origin.rect.height > 40 &&
      origin.rect.bottom > 0 &&
      origin.rect.top < window.innerHeight
    );

    const endBg = readCinemaTargetColor(cinemaEl, origin?.tint || origin?.bg);
    const anims = [];
    let stageNodes = null;
    let rafId = 0;
    let deadline = 0;
    let settled = false;

    const cleanup = () => {
      if (settled) return;
      settled = true;
      if (activeCinemaAnim === handle) activeCinemaAnim = null;
      if (rafId) cancelAnimationFrame(rafId);
      if (deadline) window.clearTimeout(deadline);
      if (cinemaEl.isConnected) cinemaEl.style.opacity = '';
      for (let i = 0; i < anims.length; i++) {
        try { anims[i].cancel(); } catch {}
      }
      anims.length = 0;
      if (stageNodes?.stage) stageNodes.stage.remove();
      document.documentElement.removeAttribute('data-tempo-cinema-anim');
      onReady();
      onDone();
    };
    const handle = { finish: cleanup };
    activeCinemaAnim = handle;

    // Frame 0: hold newly mounted Cinema view invisible so React mount/layout
    // never flashes or skips frames before the GPU animation starts on rAF 1.
    cinemaEl.style.opacity = '0';

    let startTransform = '';
    if (useCardMorph) {
      startTransform = computeMorphTransform(origin.rect, dst);
      stageNodes = createMorphStage(dst, origin.bg, endBg, true);
      stageNodes.morph.style.transform = startTransform;
      document.body.appendChild(stageNodes.stage);
    }

    deadline = window.setTimeout(cleanup, 780);

    // Wait 1 rAF so React's synchronous flushSync layout & paint is 100% done
    // and the main thread is idle before kicking off off-main-thread WAAPI.
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      if (settled || !cinemaEl.isConnected) {
        cleanup();
        return;
      }
      onReady();

      const liveLyricsWrap = cinemaEl.querySelector('.wYWhVPZoG93lR7ogMIug');
      if (liveLyricsWrap) liveLyricsWrap.setAttribute('data-tempo-lyrics-animated', '1');
      const lyricsLines = cinemaEl.querySelector('.z5jGVvMKwt3RUCcmlwby');
      const cinemaHeader = cinemaEl.querySelector('.XsSWx3aR_OYA3GMIEk7S');

      const trackAnim = (a) => {
        if (a) anims.push(a);
        return a;
      };

      try {
        if (useCardMorph && stageNodes) {
          const freshEndBg = readCinemaTargetColor(cinemaEl, endBg);
          stageNodes.morphTint.style.background = freshEndBg;

          if (stageNodes.scrim) {
            trackAnim(stageNodes.scrim.animate(
              [{ opacity: 0 }, { opacity: 0.42, offset: 0.65 }, { opacity: 0 }],
              { duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'both' }
            ));
          }

          trackAnim(stageNodes.morph.animate(
            [
              { transform: startTransform },
              { transform: 'translate3d(0px, 0px, 0) scale(1, 1)' },
            ],
            { duration: 275, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'both' }
          ));

          trackAnim(stageNodes.morphTint.animate(
            [{ opacity: 0 }, { opacity: 1 }],
            { duration: 210, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'both' }
          ));

          trackAnim(stageNodes.stage.animate(
            [
              { opacity: 0.96, offset: 0 },
              { opacity: 1, offset: 0.14 },
              { opacity: 1, offset: 0.67 },
              { opacity: 0, offset: 1 },
            ],
            { duration: 390, easing: 'cubic-bezier(0.32, 0, 0.2, 1)', fill: 'both' }
          ));

          trackAnim(cinemaEl.animate(
            [
              { opacity: 0, offset: 0 },
              { opacity: 0, offset: 0.77 },
              { opacity: 1, offset: 1 },
            ],
            { duration: 268, easing: 'linear', fill: 'both' }
          ));

          if (lyricsLines) {
            trackAnim(lyricsLines.animate(
              [
                { opacity: 0, transform: 'translate3d(0, 24px, 0) scale(0.985)' },
                { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
              ],
              { delay: 220, duration: 280, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'both' }
            ));
          }

          if (cinemaHeader) {
            trackAnim(cinemaHeader.animate(
              [
                { opacity: 0, transform: 'translate3d(0, -10px, 0)' },
                { opacity: 1, transform: 'translate3d(0, 0, 0)' },
              ],
              { delay: 230, duration: 230, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'both' }
            ));
          }
        } else {
          // Opened from bottom bar Lyrics button or Cinema expand: sleek rising sheet
          trackAnim(cinemaEl.animate(
            [
              { opacity: 0, transform: 'translate3d(0, 28px, 0) scale(0.976)' },
              { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
            ],
            { duration: 310, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'both' }
          ));

          if (lyricsLines) {
            trackAnim(lyricsLines.animate(
              [
                { opacity: 0, transform: 'translate3d(0, 18px, 0)' },
                { opacity: 1, transform: 'translate3d(0, 0, 0)' },
              ],
              { delay: 65, duration: 270, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'both' }
            ));
          }

          if (cinemaHeader) {
            trackAnim(cinemaHeader.animate(
              [
                { opacity: 0, transform: 'translate3d(0, -8px, 0)' },
                { opacity: 1, transform: 'translate3d(0, 0, 0)' },
              ],
              { delay: 70, duration: 220, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'both' }
            ));
          }
        }

        if (!anims.length) {
          cleanup();
          return;
        }
        Promise.all(anims.map((a) => a.finished.catch(() => {}))).then(cleanup);
      } catch {
        cleanup();
      }
    });
  }

  function runCinemaExitAnim(exitMeta, onReady, onDone) {
    const dst = exitMeta?.dst;
    if (!dst || dst.width < 120 || dst.height < 120) {
      document.documentElement.removeAttribute('data-tempo-cinema-anim');
      onReady();
      onDone();
      return;
    }

    let cardRect = null;
    let cardBg = exitMeta.bg;
    if (exitMeta.wasLyrics && npLyricsSec && npLyricsSec.isConnected && !npLyricsSec.hidden) {
      try {
        const r = npLyricsSec.getBoundingClientRect();
        if (r && r.width > 60 && r.height > 60 && r.top >= 36 && r.bottom <= window.innerHeight - 48) {
          cardRect = r;
          const csBg = getComputedStyle(npLyricsSec).backgroundColor;
          if (isValidCssColor(csBg)) cardBg = csBg;
        }
      } catch {}
    }

    const stageNodes = createMorphStage(dst, exitMeta.bg, cardBg, false);
    document.body.appendChild(stageNodes.stage);

    const anims = [];
    let rafId = 0;
    let deadline = 0;
    let settled = false;

    const cleanup = () => {
      if (settled) return;
      settled = true;
      if (activeCinemaAnim === handle) activeCinemaAnim = null;
      if (rafId) cancelAnimationFrame(rafId);
      if (deadline) window.clearTimeout(deadline);
      for (let i = 0; i < anims.length; i++) {
        try { anims[i].cancel(); } catch {}
      }
      anims.length = 0;
      stageNodes.stage.remove();
      document.documentElement.removeAttribute('data-tempo-cinema-anim');
      onReady();
      onDone();
    };
    const handle = { finish: cleanup };
    activeCinemaAnim = handle;

    deadline = window.setTimeout(cleanup, 520);

    rafId = requestAnimationFrame(() => {
      rafId = 0;
      if (settled) return;
      onReady();
      try {
        if (cardRect) {
          const endTransform = computeMorphTransform(cardRect, dst);
          anims.push(stageNodes.morph.animate(
            [
              { transform: 'translate3d(0px, 0px, 0) scale(1, 1)' },
              { transform: endTransform },
            ],
            { duration: 255, easing: 'cubic-bezier(0.32, 0.08, 0.24, 1)', fill: 'both' }
          ));
          anims.push(stageNodes.morphTint.animate(
            [{ opacity: 0 }, { opacity: 1 }],
            { duration: 175, easing: 'ease-out', fill: 'both' }
          ));
          anims.push(stageNodes.stage.animate(
            [
              { opacity: 0.96, offset: 0 },
              { opacity: 0.9, offset: 0.48 },
              { opacity: 0, offset: 1 },
            ],
            { duration: 265, easing: 'cubic-bezier(0.32, 0, 0.2, 1)', fill: 'both' }
          ));
        } else {
          anims.push(stageNodes.morph.animate(
            [
              { opacity: 0.96, transform: 'translate3d(0px, 0px, 0) scale(1)' },
              { opacity: 0, transform: 'translate3d(0px, 20px, 0) scale(0.972)' },
            ],
            { duration: 210, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', fill: 'both' }
          ));
        }
        Promise.all(anims.map((a) => a.finished.catch(() => {}))).then(cleanup);
      } catch {
        cleanup();
      }
    });
  }

  function playRouteLyricsMorph() {
    if (activeCinemaAnim || !prefs.animEnabled || REDUCED_MOTION.matches || document.hidden) return;
    const origin = consumeLyricsLaunchOrigin(700);
    if (!origin || origin.kind !== 'card') return;
    const target = document.querySelector('.main-view-container') || document.querySelector('main');
    if (!target) return;
    const dst = target.getBoundingClientRect();
    if (!dst || dst.width < 120 || dst.height < 120) return;

    const endBg = readCinemaTargetColor(target, origin.tint || origin.bg);
    const startTransform = computeMorphTransform(origin.rect, dst);
    const stageNodes = createMorphStage(dst, origin.bg, endBg, true);
    stageNodes.morph.style.transform = startTransform;
    document.body.appendChild(stageNodes.stage);

    const anims = [];
    let rafId = 0;
    let deadline = 0;
    let settled = false;
    const cleanup = () => {
      if (settled) return;
      settled = true;
      if (activeCinemaAnim === handle) activeCinemaAnim = null;
      if (rafId) cancelAnimationFrame(rafId);
      if (deadline) window.clearTimeout(deadline);
      for (let i = 0; i < anims.length; i++) {
        try { anims[i].cancel(); } catch {}
      }
      anims.length = 0;
      stageNodes.stage.remove();
    };
    const handle = { finish: cleanup };
    activeCinemaAnim = handle;
    deadline = window.setTimeout(cleanup, 650);

    rafId = requestAnimationFrame(() => {
      rafId = 0;
      if (settled) return;
      try {
        const liveWrap = target.querySelector('.wYWhVPZoG93lR7ogMIug');
        if (liveWrap) liveWrap.setAttribute('data-tempo-lyrics-animated', '1');
        stageNodes.morphTint.style.background = readCinemaTargetColor(target, endBg);
        if (stageNodes.scrim) {
          anims.push(stageNodes.scrim.animate(
            [{ opacity: 0 }, { opacity: 0.36, offset: 0.6 }, { opacity: 0 }],
            { duration: 230, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'both' }
          ));
        }
        anims.push(stageNodes.morph.animate(
          [{ transform: startTransform }, { transform: 'translate3d(0px, 0px, 0) scale(1, 1)' }],
          { duration: 265, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'both' }
        ));
        anims.push(stageNodes.morphTint.animate(
          [{ opacity: 0 }, { opacity: 1 }],
          { duration: 200, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'both' }
        ));
        anims.push(stageNodes.stage.animate(
          [{ opacity: 0.96, offset: 0 }, { opacity: 1, offset: 0.14 }, { opacity: 1, offset: 0.64 }, { opacity: 0, offset: 1 }],
          { duration: 370, easing: 'cubic-bezier(0.32, 0, 0.2, 1)', fill: 'both' }
        ));
        const lyricsLines = target.querySelector('.z5jGVvMKwt3RUCcmlwby');
        if (lyricsLines) {
          anims.push(lyricsLines.animate(
            [
              { opacity: 0, transform: 'translate3d(0, 22px, 0) scale(0.986)' },
              { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
            ],
            { delay: 205, duration: 270, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'both' }
          ));
        }
        Promise.all(anims.map((a) => a.finished.catch(() => {}))).then(cleanup);
      } catch {
        cleanup();
      }
    });
  }

  function installCinemaLyricsMotionHook() {
    if (typeof document.startViewTransition !== 'function') return;
    const origStartViewTransition = document.startViewTransition;
    if (origStartViewTransition.__tempoCinemaWrapped) return;

    const wrapped = function (arg) {
      const html = document.documentElement;
      const tx = html.getAttribute('data-transition');
      const isCinemaTx = tx === 'cinema-npv' || tx === 'cinema-library-npv';
      if (!isCinemaTx || html.hasAttribute('data-tempo-crossfade')) {
        return origStartViewTransition.call(this, arg);
      }

      const updateFn = typeof arg === 'function' ? arg : (arg && typeof arg.update === 'function' ? arg.update : null);
      const isEntering = html.hasAttribute(`data-${tx}-preEnter`);
      const isExiting = html.hasAttribute(`data-${tx}-preExit`);
      const canAnim = Boolean(prefs.animEnabled && !REDUCED_MOTION.matches && !document.hidden);

      finishActiveCinemaAnim();

      let exitMeta = null;
      if (isExiting && canAnim) {
        const prevCinema = document.querySelector('.WDGCR4wjBcw7jSoDr1ei.hWhY_hHpdvPpf3Z7K9ju, .WDGCR4wjBcw7jSoDr1ei');
        if (prevCinema) {
          const r = prevCinema.getBoundingClientRect();
          exitMeta = {
            dst: { left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom },
            bg: readCinemaTargetColor(prevCinema, '#141824'),
            wasLyrics: Boolean(prevCinema.querySelector('.wYWhVPZoG93lR7ogMIug')),
          };
        }
      }

      if (canAnim && (isEntering || isExiting)) {
        html.setAttribute('data-tempo-cinema-anim', isEntering ? 'enter' : 'exit');
      }

      let updatePromise;
      try {
        const res = updateFn ? updateFn() : undefined;
        updatePromise = Promise.resolve(res);
      } catch (err) {
        html.removeAttribute('data-tempo-cinema-anim');
        const rej = Promise.reject(err);
        rej.catch(() => {});
        return { updateCallbackDone: rej, ready: rej, finished: rej, skipTransition() {} };
      }

      if (!canAnim || (!isEntering && !isExiting)) {
        html.removeAttribute('data-tempo-cinema-anim');
        const ok = updatePromise.then(() => undefined);
        return { updateCallbackDone: ok, ready: ok, finished: ok, skipTransition() {} };
      }

      let resolveReady, resolveFinished;
      const ready = new Promise((r) => { resolveReady = r; });
      const finished = new Promise((r) => { resolveFinished = r; });

      if (isEntering) {
        const origin = consumeLyricsLaunchOrigin(700);
        const cinemaEl = document.querySelector('.WDGCR4wjBcw7jSoDr1ei.hWhY_hHpdvPpf3Z7K9ju, .WDGCR4wjBcw7jSoDr1ei');
        runCinemaEnterAnim(cinemaEl, origin, resolveReady, resolveFinished);
      } else {
        runCinemaExitAnim(exitMeta, resolveReady, resolveFinished);
      }

      return {
        updateCallbackDone: updatePromise.then(() => undefined),
        ready,
        finished,
        skipTransition() {
          finishActiveCinemaAnim();
        },
      };
    };

    wrapped.__tempoCinemaWrapped = true;
    try {
      document.startViewTransition = wrapped;
    } catch {}
  }
  installCinemaLyricsMotionHook();

  /* =========================================================================
     Lightweight Mount Loop & Narrowed DOM Observation
     ========================================================================= */
  let mountFrame = 0;
  let observerCheckFrame = 0;
  let apiDiscoveryAttempts = 0;
  let observerMode = 'none'; // 'none' | 'wide' | 'narrow'
  let observedBarEl = null;
  let observedNavEl = null;
  let observedRightSidebarEl = null;
  let observedTopContainerEl = null;
  let hiddenGcTimer = 0;
  let idleGcTimer = 0;
  let lastIdleGcAt = 0;
  let lastInputActivityAt = 0;

  const markUserActivity = () => {
    lastInputActivityAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  };
  document.addEventListener('pointerdown', markUserActivity, { capture: true, passive: true });
  document.addEventListener('keydown', markUserActivity, { capture: true, passive: true });
  document.addEventListener('pointerover', markUserActivity, { capture: true, passive: true });

  document.addEventListener('scroll', markUserActivity, { capture: true, passive: true });
  let idleGcRequest = 0;

  // A scheduled cleanup must never interrupt a gesture or page transition.
  // Leave the normal collector in charge of small heaps.
  function runQuietIdleGc(forceAfterBoot) {
    idleGcRequest = 0;
    if (document.hidden || typeof window.gc !== 'function') return;
    const now = performance.now();
    if (volDrag.active || activeScrubEl || activeShortcut || pendingShortcut || activeCinemaAnim ||
        document.activeElement?.matches('[data-testid="search-input"], #global-nav-bar input[role="combobox"]') ||
        (lastInputActivityAt && now - lastInputActivityAt < 4000)) {
      scheduleIdleGc(5500, forceAfterBoot);
      return;
    }
    if (!forceAfterBoot && lastIdleGcAt && now - lastIdleGcAt < 60000) return;
    const used = performance.memory?.usedJSHeapSize;
    if (!forceAfterBoot && used && used < 100 * 1024 * 1024) return;
    lastIdleGcAt = now;
    try {
      window.gc({ type: 'major', execution: 'async' })?.catch?.(() => {});
    } catch {}
  }

  function cancelIdleGc() {
    clearTimeout(idleGcTimer);
    idleGcTimer = 0;
    if (idleGcRequest) window.cancelIdleCallback?.(idleGcRequest);
    idleGcRequest = 0;
  }

  function scheduleIdleGc(delayMs, forceAfterBoot) {
    if (typeof window.gc !== 'function') return;
    cancelIdleGc();
    idleGcTimer = window.setTimeout(() => {
      idleGcTimer = 0;
      if (window.requestIdleCallback) {
        idleGcRequest = window.requestIdleCallback(() => runQuietIdleGc(forceAfterBoot));
      } else {
        runQuietIdleGc(forceAfterBoot);
      }
    }, delayMs);
  }

  function trimSpotifyUiMemory() {
    if (ambientState.loader) {
      releasePaletteImage();
      ambientState.lastSrc = '';
    }
    if (ambientState.canvas) {
      try {
        ambientState.canvas.width = 0;
        ambientState.canvas.height = 0;
      } catch {}
      ambientState.canvas = null;
      ambientState.ctx = null;
    }
    if (ambientState.cache.size > 1) {
      const keepKey = ambientState.lastSrc;
      const keepVal = keepKey ? ambientState.cache.get(keepKey) : undefined;
      ambientState.cache.clear();
      if (keepKey && keepVal) {
        ambientState.cache.set(keepKey, keepVal);
      }
    }
    if (typeof window.gc === 'function') {
      try {
        window.gc();
      } catch {}
    }
  }

  function scheduleDomSync() {
    if (mountFrame || document.hidden) return;
    mountFrame = requestAnimationFrame(syncDom);
  }

  function findRightSidebarHost() {
    const legacy = document.querySelector('.Root__right-sidebar');
    if (legacy) return legacy;
    const panel = document.querySelector('#Desktop_PanelContainer_Id');
    if (panel) {
      let cur = panel.parentElement;
      for (let d = 0; cur && d < 8; d++) {
        try {
          if ((getComputedStyle(cur).gridArea || '').startsWith('right-sidebar')) {
            return cur;
          }
        } catch {
          break;
        }
        cur = cur.parentElement;
      }
      return panel.parentElement || panel;
    }
    const rootGrid = document.querySelector('#main > div > div');
    if (rootGrid) {
      for (let i = 0; i < rootGrid.children.length; i++) {
        const ch = rootGrid.children[i];
        try {
          if ((getComputedStyle(ch).gridArea || '').startsWith('right-sidebar')) {
            return ch;
          }
        } catch {}
      }
    }
    return null;
  }

  let hiddenAdDiscoveryQueued = false;
  let pendingObsTree = false;
  let pendingObsNav = false;
  let pendingObsSidebar = false;
  let sidebarTimer = 0;
  function refreshSidebar(structural) {
    const panel = document.getElementById('Desktop_PanelContainer_Id');
    if (structural || !panel || panel.dataset.tempoPanel !== 'npv' ||
        panel !== npHost || panel.querySelector('#queue-tab')) {
      clearTimeout(sidebarTimer);
      sidebarTimer = 0;
      ensureQueueAmbientMounted();
      return;
    }
    // Batch optional decoration of asynchronously mounted cards outside the input frame.
    if (sidebarTimer) return;
    sidebarTimer = setTimeout(() => {
      sidebarTimer = 0;
      if (prefs.animEnabled && !document.hidden) ensureQueueAmbientMounted();
    }, 140);
  }
  function skipPlayerUpdate(m) {
    const el = m.target;
    if (el.nodeType !== 1) return false;
    if(el.closest('.tempo-now'))return true;
    if (observedRightSidebarEl?.contains(el) && lastPanelKind === 'npv') {
      if (el.closest('[data-testid="video-player-npv"],[data-testid="playback-progressbar"],[data-testid="playback-position"],[data-testid="playback-duration"]')) return true;
      if (m.addedNodes.length + m.removedNodes.length <= 2 &&
          !m.addedNodes[0]?.tagName && !m.removedNodes[0]?.tagName &&
          m.addedNodes.length <= 1 && m.removedNodes.length <= 1) return true;
    }
    return false;
  }
  let pendingObsBarMeta = false;

  // These subtrees own their controls. Mounting a Play button, a tooltip,
  // or a virtualized song must not rescan the entire player.
  const localChanges = '#search-dropdown, [data-testid="search-dropdown"], #recent-searches-dropdown, [data-testid="recent-searches-dropdown"], #recent-searches-dropdown-traits, [data-testid="recent-searches-dropdown-traits"], form[role="search"], #global-nav-bar [role="listbox"], [data-testid="tracklist-row"], [data-tippy-root], [role="tooltip"]';
  const isTransientBodyPortal = (mutation) => {
    if (mutation.target !== document.body || mutation.type !== 'childList') return false;
    for (const list of [mutation.addedNodes, mutation.removedNodes]) {
      for (let i = 0; i < list.length; i++) {
        const n = list[i];
        if (n.nodeType !== 1) continue;
        if (n.id === 'main' || n.id === 'tempo-spotify-dialog' || n.querySelector?.('#main')) {
          return false;
        }
      }
    }
    return true;
  };
  const observer = new MutationObserver((mutations) => {
    if (mutations.length && mutations.every(m => {
      if (skipPlayerUpdate(m)) return true;
      if (m.target === observedBarEl && m.addedNodes.length + m.removedNodes.length === 1 &&
          (m.addedNodes[0] || m.removedNodes[0])?.classList?.contains('tempo-old-cover')) return true;
      if (observedBarEl?.contains(m.target) && m.target?.nodeType === 1 && m.target.closest('[data-testid="player-controls"] button,[data-testid="playback-position"],[data-testid="playback-duration"],[data-testid="playback-progressbar"],[data-testid="volume-bar"]')) return true;
      if (isTransientBodyPortal(m)) return true;
      const el = m.target && m.target.nodeType === 1 ? m.target : m.target?.parentElement;
      return Boolean(el && el.closest(localChanges));
    })) return;
    if (document.hidden) {
      // Spotify launches hidden while Tempo embeds its window; never delay ad-engine
      // API discovery behind visibilitychange or background-throttled timers.
      if (
        !hiddenAdDiscoveryQueued &&
        apiDiscoveryAttempts < 40 &&
        (!state.esperantoTransport || !state.productStateApi || !state.adManagers)
      ) {
        hiddenAdDiscoveryQueued = true;
        Promise.resolve().then(() => {
          hiddenAdDiscoveryQueued = false;
          const bar = document.querySelector('[data-testid="now-playing-bar"]');
          if (bar) {
            apiDiscoveryAttempts++;
            discoverSpotifyApis(bar);
          }
        });
      }
      return;
    }

    if (observerMode !== 'narrow' || !Array.isArray(mutations) || mutations.length === 0) {
      pendingObsTree = true;
      pendingObsNav = true;
      pendingObsSidebar = true;
      pendingObsBarMeta = true;
    } else {
      for (let i = 0; i < mutations.length; i++) {
        const target = mutations[i] && mutations[i].target;
        if (!(target instanceof Element) || skipPlayerUpdate(mutations[i])) continue;
        if (
          target === document.body ||
          target.id === 'main' ||
          (observedTopContainerEl && target === observedTopContainerEl)
        ) {
          pendingObsTree = true;
        } else if (observedRightSidebarEl && observedRightSidebarEl.contains(target)) {
          pendingObsSidebar = true;
        } else if (observedNavEl && observedNavEl.contains(target)) {
          pendingObsNav = true;
        } else if (observedBarEl && observedBarEl.contains(target)) {
          // Ignore 1Hz progress-bar ticks and high-frequency volume-bar drag updates
          if (
            typeof target.closest === 'function' &&
            target.closest(
              '[data-testid="playback-progressbar"], [data-testid="playback-position"], [data-testid="volume-bar"]',
            )
          ) {
            continue;
          }
          pendingObsBarMeta = true;
        } else {
          pendingObsTree = true;
        }
      }
    }

    if (!pendingObsTree && !pendingObsNav && !pendingObsSidebar && !pendingObsBarMeta) {
      return;
    }

    if (observerCheckFrame) return;
    observerCheckFrame = requestAnimationFrame(() => {
      observerCheckFrame = 0;
      const dirtyTree = pendingObsTree;
      const dirtyNav = pendingObsNav;
      const dirtySidebar = pendingObsSidebar;
      const dirtyBarMeta = pendingObsBarMeta;
      pendingObsTree = false;
      pendingObsNav = false;
      pendingObsSidebar = false;
      pendingObsBarMeta = false;

      if (
        observerMode === 'narrow' &&
        ((observedBarEl && !observedBarEl.isConnected) ||
          (observedNavEl && !observedNavEl.isConnected) ||
          (observedRightSidebarEl && !observedRightSidebarEl.isConnected) ||
          (dirtyTree && !observedRightSidebarEl && findRightSidebarHost()))
      ) {
        updateObserverTargets(null);
        scheduleDomSync();
        return;
      }
      const bar =
        observedBarEl && observedBarEl.isConnected
          ? observedBarEl
          : document.querySelector('[data-testid="now-playing-bar"]');
      const home = dirtyNav || dirtyTree ? document.querySelector('[data-testid="home-button"]') : null;
      if (
        !bar ||
        !ambientWrap.isConnected ||
        !qualityBtn.isConnected ||
        !settingsButton.isConnected ||
        (home && settingsButton.nextElementSibling !== home)
      ) {
        scheduleDomSync();
        return;
      }
      if (prefs.animEnabled) {
        if ((dirtyNav || dirtyTree) && !navAmbientWrap.isConnected) ensureNavAmbientMounted();
        if (dirtyTree && !libraryAmbientWrap.isConnected) ensureLibraryAmbientMounted();
        if (dirtySidebar || dirtyTree) refreshSidebar(dirtyTree);
      }
      if (dirtyBarMeta || dirtyTree) {
        if(npHost)bindNowBar(bar);
        ensureVolumeWheelBound(bar);
        checkTrackTransition(bar);
      }
    });
  });

  function updateObserverTargets(bar) {
    if (!document.body) return;
    const home = document.querySelector('[data-testid="home-button"]');
    const navRoot =
      document.querySelector('#global-nav-bar') ||
      (home && home.parentElement) ||
      null;
    const rightSidebar = findRightSidebarHost();
    const topContainer =
      (rightSidebar && rightSidebar.parentElement) ||
      document.querySelector('.Root__top-container') ||
      document.querySelector('#main > div > div');
    // DOM readiness is independent of the playback APIs. Keep observing
    // only the actual bars even if a Spotify version lacks an optional API.
    const readyForNarrow =
      Boolean(bar && bar.isConnected) &&
      Boolean(navRoot && navRoot.isConnected) &&
      ambientWrap.isConnected &&
      qualityBtn.isConnected &&
      settingsButton.isConnected &&
      (!home || settingsButton.nextElementSibling === home);

    if (readyForNarrow) {
      if (
        observerMode === 'narrow' &&
        observedBarEl === bar &&
        observedNavEl === navRoot &&
        observedRightSidebarEl === rightSidebar &&
        observedTopContainerEl === (topContainer || null)
      ) {
        return;
      }
      observer.disconnect();
      observer.observe(document.body, { childList: true, subtree: false });
      const mainEl = document.querySelector('#main');
      if (mainEl && mainEl !== document.body) {
        observer.observe(mainEl, { childList: true, subtree: false });
      }
      if (topContainer && topContainer !== document.body && topContainer !== mainEl) {
        observer.observe(topContainer, { childList: true, subtree: false });
      }
      observer.observe(navRoot, { childList: true, subtree: true });
      observer.observe(bar, { childList: true, subtree: true });
      if (rightSidebar) {
        observer.observe(rightSidebar, { childList: true, subtree: true });
      }
      observedBarEl = bar;
      observedNavEl = navRoot;
      observedRightSidebarEl = rightSidebar;
      observedTopContainerEl = topContainer || null;
      observerMode = 'narrow';
      return;
    }

    if (observerMode !== 'wide') {
      observer.disconnect();
      observer.observe(document.body, { childList: true, subtree: true });
      observedBarEl = null;
      observedNavEl = null;
      observedRightSidebarEl = null;
      observedTopContainerEl = null;
      observerMode = 'wide';
    }
  }

  function syncDom() {
    mountFrame = 0;
    const bar = document.querySelector('[data-testid="now-playing-bar"]');
    applyVisualPrefs(bar);
    ensureHeaderButtonsMounted();
    if (prefs.adBlockEnabled) silenceDomAdCards();
    if (!prefs.animEnabled) ensureAmbientMounted(bar);
    ensureQualityMounted(bar);
    ensureVolumeWheelBound(bar);
    if (bar) {
      ensureScrubFxMounted(bar.querySelector('[data-testid="playback-progressbar"]'));
      apiDiscoveryAttempts++;
      discoverSpotifyApis(bar);
      checkTrackTransition(bar);
      scheduleQualitySync();
    }
    updateObserverTargets(bar);
  }

  function start() {
    if (!document.body) {
      window.addEventListener('DOMContentLoaded', start, { once: true });
      return;
    }
    syncDom();
    let retries = 0;
    const scheduleNextRetry = () => {
      const delayMs = retries < 12 ? 80 : 240;
      window.setTimeout(() => {
        retries++;
        // Mounts are driven by DOM changes. Retrying discovery should not
        // rewrite root styles, remount ambient layers or query all media.
        const bar = observedBarEl?.isConnected ? observedBarEl :
          document.querySelector('[data-testid="now-playing-bar"]');
        if (bar) {
          if (observerMode !== 'narrow' || !observedNavEl?.isConnected ||
              !ambientWrap.isConnected || !qualityBtn.isConnected || !settingsButton.isConnected) {
            if (!mountFrame) syncDom();
          } else {
            const hadQuality = Boolean(state.qualityApi);
            apiDiscoveryAttempts++;
            discoverSpotifyApis(bar);
            if (!hadQuality && state.qualityApi) scheduleQualitySync();
          }
        }
        const ready =
          state.qualityApi &&
          state.playerApi &&
          state.playbackApi &&
          state.productStateApi &&
          state.esperantoTransport &&
          state.adManagers &&
          qualityBtn.isConnected &&
          settingsButton.isConnected && !settingsButton.hasAttribute('data-floating');
        if (!ready && retries < 42) {
          scheduleNextRetry();
        }
      }, delayMs);
    };
    scheduleNextRetry();
    // Reclaim one-time cold startup V8 garbage once the Home feed has settled.
    scheduleIdleGc(6500, true);
  }

  document.addEventListener('visibilitychange', () => {
    window.clearTimeout(hiddenGcTimer);
    if (document.hidden) cancelIdleGc();
    if (document.hidden) {
      disarmSameNodePageReveal();
      hiddenGcTimer = window.setTimeout(() => {
        if (document.hidden) trimSpotifyUiMemory();
      }, 2500);
    } else {
      scheduleDomSync();
    }
  });

  /* =========================================================================
     Tempo Outer-Window Drag & Double-Click Maximize Bridge (Top Header Bar)
     ========================================================================= */
  const TEMPO_DRAG_BRIDGE_URL = 'http://127.0.0.1:47921';
  let navDragCandidate = null;

  function isTempoNavDragTarget(target, clientX, clientY) {
    if (!(target instanceof Element)) return false;
    if (document.querySelector('#tempo-spotify-dialog[open]')) return false;
    if (typeof clientX === 'number' && clientX >= window.innerWidth - 142) return false;
    const nav = target.closest('#global-nav-bar');
    const inTopStrip =
      Boolean(nav) ||
      (typeof clientY === 'number' && clientY >= 0 && clientY <= 64);
    if (!inTopStrip) return false;
    if (
      target.closest(
        'button, a, input, textarea, select, label, [role="button"], [role="link"], [role="menu"], [role="menuitem"], [role="listbox"], [role="option"], [role="dialog"], [role="searchbox"], [role="combobox"], [role="tab"], form[role="search"], #search-dropdown, [data-testid="search-dropdown"], #recent-searches-dropdown, [data-testid="recent-searches-dropdown"], [contenteditable="true"]',
      )
    ) {
      return false;
    }
    return true;
  }

  function signalTempoWindowHost(action) {
    try {
      fetch(`${TEMPO_DRAG_BRIDGE_URL}/${action}`, {
        method: 'POST',
        mode: 'no-cors',
        cache: 'no-store',
        keepalive: true,
      }).catch(() => {});
    } catch {}
  }

  /* =========================================================================
     Safe In-Tempo Spotify Updater Intercept (Prevents Broken Installer / Error 24)
     ========================================================================= */
  let updateRequestInFlight = false;

  function isSpotifyUpdateApplyButton(btn) {
    if (!(btn instanceof HTMLElement)) return false;
    if (btn.id === 'tempo-spotify-settings') return false;
    const inNav = Boolean(btn.closest('#global-nav-bar'));
    const inDialog = Boolean(btn.closest('[role="dialog"], dialog:not(#tempo-spotify-dialog)'));
    if (!inNav && !inDialog) return false;

    const ariaLabel = (btn.getAttribute('aria-label') || '').trim().toLowerCase();
    const testId = (btn.getAttribute('data-testid') || '').trim().toLowerCase();
    if (
      ariaLabel.includes('close') ||
      ariaLabel.includes('zavř') ||
      ariaLabel.includes('dismiss') ||
      testId.includes('close')
    ) {
      return false;
    }

    const label = (ariaLabel || btn.textContent || '').trim().toLowerCase();
    const strongUpdateLabel =
      label.includes('aktualizovat spotify') ||
      label.includes('update spotify') ||
      label.includes('relaunch to update') ||
      label.includes('restartovat a aktualizovat') ||
      label.includes('install update');
    const dialogActionLabel =
      strongUpdateLabel ||
      label.includes('restartovat') ||
      label.includes('relaunch') ||
      label.includes('aktualizovat');

    if (inNav && (btn.classList.contains('riCDTx8wwIkR8ilEuxOA') || strongUpdateLabel)) {
      return true;
    }

    try {
      const pk = Object.keys(btn).find((k) => k.startsWith('__reactProps'));
      const btnOnClick = pk && btn[pk] && typeof btn[pk].onClick === 'function' ? btn[pk].onClick : null;
      const fk = Object.keys(btn).find((k) => k.startsWith('__reactFiber'));
      let f = fk ? btn[fk] : null;
      for (let depth = 0; depth < 14 && f; depth++, f = f.return) {
        const props = f.memoizedProps;
        if (!props || typeof props !== 'object') continue;
        const applyFn =
          props.availability &&
          typeof props.availability === 'object' &&
          typeof props.availability.onApplyUpdate === 'function'
            ? props.availability.onApplyUpdate
            : typeof props.onApplyUpdate === 'function'
              ? props.onApplyUpdate
              : null;
        if (!applyFn) continue;
        if (inNav) return true;
        if (inDialog && ((btnOnClick && btnOnClick === applyFn) || dialogActionLabel)) {
          return true;
        }
      }
    } catch {}

    return inDialog && strongUpdateLabel;
  }

  document.addEventListener(
    'click',
    (event) => {
      if (event.button !== 0) return;
      const target = event.target instanceof Element ? event.target : null;
      const btn = target && target.closest('button, a, [role="button"]');
      if (!btn || !isSpotifyUpdateApplyButton(btn)) return;

      event.preventDefault();
      event.stopImmediatePropagation();

      if (updateRequestInFlight) return;
      updateRequestInFlight = true;
      try {
        btn.setAttribute('disabled', 'true');
        btn.style.opacity = '0.72';
        btn.style.pointerEvents = 'none';
      } catch {}

      signalTempoWindowHost('update');
      window.setTimeout(() => {
        updateRequestInFlight = false;
      }, 8000);
    },
    true,
  );

  document.addEventListener(
    'mousedown',
    (event) => {
      if (event.button !== 0) return;
      if (!isTempoNavDragTarget(event.target, event.clientX, event.clientY)) {
        navDragCandidate = null;
        return;
      }
      event.preventDefault();
      if (event.detail >= 2) {
        navDragCandidate = null;
        signalTempoWindowHost('dblclick');
        return;
      }
      navDragCandidate = { x: event.screenX, y: event.screenY };
    },
    true,
  );

  window.addEventListener(
    'mousemove',
    (event) => {
      if (!navDragCandidate) return;
      if ((event.buttons & 1) === 0) {
        navDragCandidate = null;
        return;
      }
      if (
        Math.abs(event.screenX - navDragCandidate.x) >= 4 ||
        Math.abs(event.screenY - navDragCandidate.y) >= 4
      ) {
        navDragCandidate = null;
        signalTempoWindowHost('drag');
      }
    },
    true,
  );

  window.addEventListener(
    'dragstart',
    (event) => {
      if (navDragCandidate) {
        event.preventDefault();
      }
    },
    true,
  );
  window.addEventListener(
    'mouseup',
    () => {
      navDragCandidate = null;
    },
    true,
  );
  window.addEventListener('blur', () => {
    navDragCandidate = null;
  });

  start();
})();
