(() => {
  if (window.__tempoNativeSpotifyUiInstalled) return;
  window.__tempoNativeSpotifyUiInstalled = true;

  // Convert Spotify's loading="lazy" covers to loading="eager" immediately at creation
  // so fast scrolling never hits unrequested/unpainted covers mid-scroll.
  // (Virtualized playlists/library only keep ~25-40 rows in DOM, keeping memory compact.)
  try {
    if (typeof HTMLImageElement !== 'undefined' && HTMLImageElement.prototype) {
      const origImgSetAttr = HTMLImageElement.prototype.setAttribute;
      if (typeof origImgSetAttr === 'function') {
        HTMLImageElement.prototype.setAttribute = function tempoImgSetAttr(name, value) {
          if (name === 'loading' && value === 'lazy') {
            return origImgSetAttr.call(this, 'loading', 'eager');
          }
          return origImgSetAttr.call(this, name, value);
        };
      }
      const loadingDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'loading');
      if (loadingDesc && loadingDesc.configurable && typeof loadingDesc.set === 'function') {
        Object.defineProperty(HTMLImageElement.prototype, 'loading', {
          configurable: true,
          enumerable: loadingDesc.enumerable,
          get: loadingDesc.get,
          set(val) {
            loadingDesc.set.call(this, val === 'lazy' ? 'eager' : val);
          },
        });
      }
    }
  } catch {}

  const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)');
  const scriptBootAt = typeof performance !== 'undefined' ? performance.now() : Date.now();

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

  const STORAGE_KEYS = {
    animEnabled: 'tempo-native-anim-enabled',
    qualityPillEnabled: 'tempo-native-quality-pill',
    qualityDefaultApplied: 'tempo-native-quality-default-auto-v1',
    adBlockEnabled: 'tempo-native-adblock-enabled',
    hideUpgradeEnabled: 'tempo-native-hide-upgrade',
    audioAdGuardEnabled: 'tempo-native-ad-audio-guard',
    adBlockSyncRev: 'tempo-native-adblock-sync-rev',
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
  };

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

  function applyVisualPrefs() {
    applyRootAttrs();
    qualityBtn.hidden = !prefs.qualityPillEnabled;
    if (!prefs.qualityPillEnabled && qualityOpen) {
      setQualityOpen(false);
    }
    settingsButton.title = prefs.adBlockEnabled
      ? 'Nastavení Tempa · Blokování reklam aktivní'
      : 'Nastavení Tempa';
    if (typeof syncAmbientState === 'function') {
      syncAmbientState();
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
    ambientState.currentPalette = pal;

    const root = document.documentElement;
    if (root) {
      root.style.setProperty('--tempo-sp-accent', pal.accent);
      root.style.setProperty('--tempo-sp-accent-rgb', pal.accentRgb);
      root.style.setProperty('--tempo-sp-ambient-1-rgb', pal.ambient1Rgb);
      root.style.setProperty('--tempo-sp-ambient-2-rgb', pal.ambient2Rgb);
    }

    if (key === ambientState.lastPaletteKey) return;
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

  function sampleSpotifyArtwork(bar, force) {
    if (!prefs.animEnabled) return;
    const src = resolveCurrentArtworkUrl(bar);
    if (!src) {
      if (!ambientState.lastPaletteKey) applySpotifyPalette(DEFAULT_NEUTRAL_PALETTE);
      return;
    }
    if (!force && src === ambientState.lastSrc) return;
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

    const seq = ++ambientState.sampleSeq;
    const loader = new Image();
    loader.crossOrigin = 'anonymous';
    loader.decoding = 'async';
    loader.onload = () => {
      if (seq !== ambientState.sampleSeq || !prefs.animEnabled) return;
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
        applySpotifyPalette(DEFAULT_NEUTRAL_PALETTE);
      }
    };
    loader.src = src;
  }

  let observedArtBar = null;
  const barArtObserver = new MutationObserver(() => {
    if (!prefs.animEnabled || !observedArtBar) return;
    sampleSpotifyArtwork(observedArtBar, false);
  });

  function ensureAmbientMounted(bar) {
    if (!bar) {
      if (ambientWrap.isConnected) ambientWrap.remove();
      if (observedArtBar) {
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
      observedArtBar = bar;
      try {
        barArtObserver.observe(bar, {
          subtree: true,
          attributes: true,
          attributeFilter: ['src'],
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

    if (panelKind === 'npv') {
      const btns = panel.querySelectorAll('button:not([data-encore-id])');
      for (let i = 0; i < btns.length; i++) {
        const b = btns[i];
        if (b.dataset.tempoNpvPill !== 'true' && hasDirectChildTags(b, 'svg', 'span')) {
          b.dataset.tempoNpvPill = 'true';
        }
      }
      const vidImgs = panel.querySelectorAll('[data-testid="video-card-image"]');
      for (let i = 0; i < vidImgs.length; i++) {
        const vp = vidImgs[i].parentElement;
        if (vp && vp.tagName === 'DIV' && vp.dataset.tempoNpvVidwrap !== 'true') {
          vp.dataset.tempoNpvVidwrap = 'true';
        }
      }
      const bioBtn = panel.querySelector('[data-testid="npv-artist-bio-button"]');
      const bioWrap = bioBtn && bioBtn.parentElement;
      if (bioWrap && bioWrap.tagName === 'DIV') {
        if (bioWrap.dataset.tempoNpvBiowrap !== 'true') bioWrap.dataset.tempoNpvBiowrap = 'true';
        for (let sib = bioWrap.nextElementSibling; sib; sib = sib.nextElementSibling) {
          if (sib.tagName === 'DIV' && sib.querySelector('[data-testid="offer-name"]')) {
            if (sib.dataset.tempoNpvMerch !== 'true') sib.dataset.tempoNpvMerch = 'true';
          }
        }
      }
      const secImgs = panel.querySelectorAll('section img[data-testid="entity-image"]');
      for (let i = 0; i < secImgs.length; i++) {
        const img = secImgs[i];
        const sec = img.closest('section');
        const p1 = img.parentElement;
        if (p1 && p1.tagName === 'DIV' && sec && sec.contains(p1)) {
          if (p1.dataset.tempoArtWrap !== 'true') p1.dataset.tempoArtWrap = 'true';
          const p2 = p1.parentElement;
          if (p2 && p2.tagName === 'DIV' && p2 !== sec && sec.contains(p2)) {
            if (p2.dataset.tempoArtWrap !== 'true') p2.dataset.tempoArtWrap = 'true';
          }
        }
      }
    }
  }

  let observedNpvScrollEl = null;
  let observedNpvScrollPanel = null;
  let lastPanelKind = '';
  let panelEnterPhase = 'a';
  let panelEnterTimer = 0;
  const onNpvScroll = () => {
    if (!observedNpvScrollEl || !observedNpvScrollPanel) return;
    const scrolled = observedNpvScrollEl.scrollTop > 12 ? 'true' : 'false';
    if (observedNpvScrollPanel.dataset.tempoScrolled !== scrolled) {
      observedNpvScrollPanel.dataset.tempoScrolled = scrolled;
    }
  };

  function detachNpvScrollWatcher() {
    if (observedNpvScrollEl) {
      observedNpvScrollEl.removeEventListener('scroll', onNpvScroll);
      observedNpvScrollEl = null;
    }
    if (observedNpvScrollPanel) {
      delete observedNpvScrollPanel.dataset.tempoScrolled;
      observedNpvScrollPanel = null;
    }
  }

  function ensureQueueAmbientMounted() {
    const panel = document.querySelector('#Desktop_PanelContainer_Id');
    const isQueuePanel = Boolean(panel && panel.querySelector('#queue-tab'));
    const isNpvPanel = Boolean(
      panel &&
        !isQueuePanel &&
        (document.querySelector('[data-testid="control-button-npv"][aria-pressed="true"]') ||
          panel.querySelector(
            '[data-testid="npv-artist-bio-button"], [data-testid="video-player-npv"], [data-testid="npv-artist-link"]',
          )),
    );

    if (!isQueuePanel && !isNpvPanel) {
      detachNpvScrollWatcher();
      lastPanelKind = '';
      window.clearTimeout(panelEnterTimer);
      panelEnterTimer = 0;
      if (panel) {
        if (panel.dataset.tempoPanel) delete panel.dataset.tempoPanel;
        if (panel.dataset.tempoPanelEnter) delete panel.dataset.tempoPanelEnter;
      }
      if (queueAmbientWrap.isConnected) queueAmbientWrap.remove();
      return;
    }

    const panelKind = isQueuePanel ? 'queue' : 'npv';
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

    if (isNpvPanel) {
      const rootChild = panel.querySelector(':scope > div:not(.tempo-sp-queue-ambient)');
      const vp =
        (rootChild && rootChild.querySelector('[data-overlayscrollbars-viewport], .os-viewport')) ||
        (rootChild && rootChild.children[1] && rootChild.children[1].firstElementChild) ||
        null;
      if (vp && (vp !== observedNpvScrollEl || panel !== observedNpvScrollPanel)) {
        detachNpvScrollWatcher();
        observedNpvScrollEl = vp;
        observedNpvScrollPanel = panel;
        vp.addEventListener('scroll', onNpvScroll, { passive: true });
        onNpvScroll();
      }
    } else {
      detachNpvScrollWatcher();
    }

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

  function syncAmbientState() {
    ambientWrap.hidden = !prefs.animEnabled;
    navAmbientWrap.hidden = !prefs.animEnabled;
    queueAmbientWrap.hidden = !prefs.animEnabled;
    libraryAmbientWrap.hidden = !prefs.animEnabled;
    if (prefs.animEnabled) {
      ensureNavAmbientMounted();
      ensureQueueAmbientMounted();
      ensureLibraryAmbientMounted();
      const bar = document.querySelector('[data-testid="now-playing-bar"]');
      if (bar) {
        ensureAmbientMounted(bar);
        sampleSpotifyArtwork(bar, false);
      }
    } else {
      detachNpvScrollWatcher();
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
        return { label: 'Velmi vysoká (~320 kbps)', shortBadge: 'HD', shortRate: '320k', visualTier: 'high' };
      }
      if (s.includes('high') || s.includes('160')) {
        return { label: 'Vysoká (~160 kbps)', shortBadge: 'HQ', shortRate: '160k', visualTier: 'high' };
      }
      if (s.includes('normal') || s.includes('medium') || s.includes('96')) {
        return { label: 'Normální (~96 kbps)', shortBadge: 'SD', shortRate: '96k', visualTier: 'normal' };
      }
      if (s.includes('low') || s.includes('24')) {
        return { label: 'Nízká (~24 kbps)', shortBadge: 'LQ', shortRate: '24k', visualTier: 'low' };
      }
      return null;
    }
    if (typeof raw === 'number') {
      if (raw >= 5) return { label: 'Lossless (FLAC)', shortBadge: 'FLAC', shortRate: '', visualTier: 'lossless' };
      if (raw === 4) return { label: 'Velmi vysoká (~320 kbps)', shortBadge: 'HD', shortRate: '320k', visualTier: 'high' };
      if (raw === 3) return { label: 'Vysoká (~160 kbps)', shortBadge: 'HQ', shortRate: '160k', visualTier: 'high' };
      if (raw === 2) return { label: 'Normální (~96 kbps)', shortBadge: 'SD', shortRate: '96k', visualTier: 'normal' };
      if (raw === 1) return { label: 'Nízká (~24 kbps)', shortBadge: 'LQ', shortRate: '24k', visualTier: 'low' };
    }
    return null;
  }

  /* =========================================================================
     Runtime API Discovery via React Fiber Context (zero hardcoded module IDs)
     ========================================================================= */
  const state = {
    qualityApi: null,
    playerApi: null,
    playbackApi: null,
    lifecycleApi: null,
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

  function returnToYouTubeMusic() {
    try {
      if (state.playerApi && typeof state.playerApi.pause === 'function') {
        state.playerApi.pause();
      }
    } catch {}
    try {
      if (state.lifecycleApi && typeof state.lifecycleApi.shutdown === 'function') {
        state.lifecycleApi.shutdown();
        return;
      }
    } catch {}
    try {
      window.close();
    } catch {}
  }

  function discoverSpotifyApis(bar) {
    if (
      state.qualityApi &&
      state.playerApi &&
      state.playbackApi &&
      state.lifecycleApi &&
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
            } else if (!state.lifecycleApi && name === 'Symbol(LifecycleAPI)') {
              state.lifecycleApi = reg.resolve(sym);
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
      if (prefs.animEnabled) {
        const bar = document.querySelector('[data-testid="now-playing-bar"]');
        sampleSpotifyArtwork(bar, false);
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
     Top-Bar Circular Buttons (#tempo-youtube-music & #tempo-spotify-settings)
     + Tempo Settings Modal (#tempo-spotify-dialog)
     ========================================================================= */
  const ytmButton = document.createElement('button');
  ytmButton.type = 'button';
  ytmButton.id = 'tempo-youtube-music';
  ytmButton.setAttribute('aria-label', 'YouTube Music');
  ytmButton.title = 'Zpět do YouTube Music';
  const ytmImg = document.createElement('img');
  ytmImg.src = 'data:image/png;base64,__TEMPO_YOUTUBE_ICON__';
  ytmImg.alt = '';
  ytmButton.append(ytmImg);
  ytmButton.addEventListener('click', (event) => {
    event.stopPropagation();
    returnToYouTubeMusic();
  });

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
  const dlgTitle = document.createElement('h2');
  dlgTitle.id = 'tempo-spotify-title';
  dlgTitle.textContent = 'Nastavení Tempa';
  const dlgClose = document.createElement('button');
  dlgClose.type = 'button';
  dlgClose.className = 'tempo-dlg-close';
  dlgClose.setAttribute('aria-label', 'Zavřít');
  dlgClose.textContent = '×';
  dlgClose.addEventListener('click', () => settingsDialog.close());
  dlgHeader.append(dlgTitle, dlgClose);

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

  uiCard.append(uiCardHead, animRow, qPillRow);

  // Dialog footer buttons
  const dlgFooter = document.createElement('div');
  dlgFooter.className = 'tempo-dlg-footer';
  const reloadBtn = document.createElement('button');
  reloadBtn.type = 'button';
  reloadBtn.className = 'tempo-dlg-action';
  reloadBtn.textContent = 'Obnovit přehrávač';
  reloadBtn.addEventListener('click', () => location.reload());

  const backYtmDlgBtn = document.createElement('button');
  backYtmDlgBtn.type = 'button';
  backYtmDlgBtn.className = 'tempo-dlg-action tempo-dlg-action--primary';
  backYtmDlgBtn.textContent = 'Přejít do YouTube Music';
  backYtmDlgBtn.addEventListener('click', () => {
    settingsDialog.close();
    returnToYouTubeMusic();
  });
  dlgFooter.append(reloadBtn, backYtmDlgBtn);

  settingsDialog.append(dlgHeader, adCard, uiCard, dlgFooter);

  function updateAdBlockDialogStatus() {
    const active = prefs.adBlockEnabled;
    adStatusPill.textContent = active ? 'Aktivní' : 'Vypnuto';
    adStatusPill.dataset.active = active ? 'true' : 'false';

    if (!active) {
      adStatusNote.textContent = 'Vypnuto · Spotify běží bez zásahu do reklam';
      return;
    }

    const parts = [];
    if (adBlockRuntime.disabledSlotIds.size > 0) {
      parts.push(`Sloty: ${adBlockRuntime.disabledSlotIds.size}`);
    }
    if (adBlockRuntime.adEngineDisabled || adBlockRuntime.endpointsBlocked) {
      parts.push('Ad Engine vypnut');
    } else if (adBlockRuntime.productStatePatched) {
      parts.push('ProductState');
    }
    if (adBlockRuntime.clearedSlotAds > 0) {
      parts.push(`Vyčištěno reklam: ${adBlockRuntime.clearedSlotAds}`);
    }
    parts.push(`Zablokováno požadavků: ${adBlockRuntime.blockedRequests}`);
    if (adBlockRuntime.handledAudioAds > 0) {
      parts.push(`Audio pojistka: ${adBlockRuntime.handledAudioAds}`);
    }
    adStatusNote.textContent = parts.join(' · ');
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
      ytmButton.removeAttribute('data-floating');
      settingsButton.removeAttribute('data-floating');
      if (ytmButton.nextElementSibling !== settingsButton || settingsButton.nextElementSibling !== homeBtn) {
        homeBtn.before(ytmButton, settingsButton);
      }
      return;
    }
    if (!ytmButton.isConnected || !settingsButton.isConnected) {
      ytmButton.setAttribute('data-floating', '');
      settingsButton.setAttribute('data-floating', '');
      document.body.append(ytmButton, settingsButton);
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
    '<svg class="tempo-sp-quality-svg" width="13" height="13" viewBox="0 0 14 14" aria-hidden="true">' +
    '<rect x="1.5" y="8" width="2.4" height="4.5" rx="1.1" fill="currentColor"/>' +
    '<rect x="5.8" y="4.7" width="2.4" height="7.8" rx="1.1" fill="currentColor"/>' +
    '<rect x="10.1" y="1.5" width="2.4" height="11" rx="1.1" fill="currentColor"/>' +
    '</svg>' +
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
    descEl.textContent = opt.desc;
    textWrap.append(labelEl, descEl);

    const radio = document.createElement('span');
    radio.className = 'tempo-sp-quality-radio';
    radio.setAttribute('aria-hidden', 'true');

    row.append(textWrap, radio);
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

    const nextTitle = isCachedAboveTarget && liveMapped
      ? `Nastaveno: ${selectedOpt.label} · Tato skladba hraje z cache (${liveMapped.label})`
      : liveMapped
        ? `Kvalita zvuku: ${liveMapped.label} · Nastaveno: ${selectedOpt.label}`
        : `Kvalita zvuku Spotify: ${selectedOpt.label}`;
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
      telemetryText = `Hraje z cache: ${liveMapped.label} · Nové skladby: ${selectedOpt.label} (${selectedOpt.badgeText})`;
    } else if (liveMapped) {
      telemetryText = `Aktivní tok: ${liveMapped.label}`;
      if (trackMaxMapped) {
        telemetryText += ` · Skladba až ${trackMaxMapped.shortRate || trackMaxMapped.shortBadge}`;
      }
    } else if (state.apiReady) {
      telemetryText = `Zvolená kvalita: ${selectedOpt.label} (${selectedOpt.desc})`;
    } else {
      telemetryText = 'Připojuji se k nastavení Spotify…';
    }
    if (qTelemetry.textContent !== telemetryText) qTelemetry.textContent = telemetryText;

    const noteText =
      state.maxSupportedQuality >= 2
        ? 'Nativní Spotify · podporuje až Lossless FLAC (24-bit / 44,1 kHz)'
        : state.maxSupportedQuality >= 1
          ? 'Nativní Spotify Premium · podporuje až 320 kbps Ogg (synchronizováno s Nastavením)'
          : 'Nativní Spotify Free · až 160 kbps Ogg (320 kbps vyžaduje Premium)';
    if (qNote.textContent !== noteText) qNote.textContent = noteText;

    positionQualityPopover();
  }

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

    /* Tempo top-bar switcher & settings buttons inside Spotify header */
    :is(#tempo-youtube-music, #tempo-spotify-settings) {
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
    :is(#tempo-youtube-music, #tempo-spotify-settings):hover {
      background: rgba(255, 255, 255, 0.105);
      transform: scale(1.035);
      box-shadow:
        inset 0 0 0 1px rgba(var(--tempo-sp-accent-rgb), 0.24),
        inset 0 1px 0 rgba(255, 255, 255, 0.085),
        0 4px 14px rgba(0, 0, 0, 0.36);
    }
    :is(#tempo-youtube-music, #tempo-spotify-settings):active {
      transform: scale(0.95);
      transition-duration: 85ms;
    }
    :is(#tempo-youtube-music, #tempo-spotify-settings):focus-visible,
    #tempo-spotify-dialog :focus-visible {
      outline: 2px solid var(--tempo-sp-accent);
      outline-offset: 2px;
    }
    #tempo-youtube-music img {
      width: 24px;
      height: 24px;
      display: block;
      transition: transform 200ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    #tempo-youtube-music:hover img { transform: scale(1.04); }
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
    :is(#tempo-youtube-music, #tempo-spotify-settings)[data-floating] {
      position: fixed;
      inset: 10px auto auto 72px;
      z-index: 10000;
    }
    #tempo-spotify-settings[data-floating] { inset-inline-start: 124px; }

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
      transform: translateZ(0);
      will-change: opacity;
      transition: opacity 340ms var(--tempo-ease-out) 45ms;
      pointer-events: none;
    }

    .tempo-sp-nav-ambient-layer[data-active="true"] {
      opacity: 1;
    }

    /* Harmonize Home & Profile circular buttons with YTM/Settings (44px smoked obsidian) */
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

    /* Matching dark obsidian dropdown for search suggestions & recent searches */
    html:not([data-tempo-anim="off"]) :is(
      #search-dropdown,
      [data-testid="search-dropdown"],
      #recent-searches-dropdown,
      [data-testid="recent-searches-dropdown"]
    ) {
      overflow: hidden;
      border: 1px solid rgba(255, 255, 255, 0.095) !important;
      border-radius: 14px !important;
      background-color: rgba(15, 15, 19, 0.97) !important;
      background-image:
        radial-gradient(
          ellipse 80% 40% at 18% 0%,
          rgba(var(--tempo-sp-ambient-1-rgb), 0.12) 0%,
          transparent 72%
        ) !important;
      box-shadow:
        inset 0 1px 0 rgba(255, 255, 255, 0.06),
        0 20px 52px rgba(0, 0, 0, 0.72) !important;
      transform-origin: top center;
      animation: tempo-sp-dropdown-in 180ms var(--tempo-ease-out) both;
    }

    @keyframes tempo-sp-dropdown-in {
      0% { opacity: 0; transform: translate3d(0, -6px, 0) scale(0.988); }
      100% { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
    }

    html:not([data-tempo-anim="off"]) :is(
      #search-dropdown,
      [data-testid="search-dropdown"],
      #recent-searches-dropdown,
      [data-testid="recent-searches-dropdown"]
    ) > div {
      background-color: transparent !important;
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
      transform: translateZ(0);
      will-change: opacity;
      transition: opacity 340ms var(--tempo-ease-out) 25ms;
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

    /* Refined Modern Now Playing View Sidebar (Zobrazení Právě hraje)
       (Matches Queue & Top/Bottom chrome: deep obsidian panel, quiet top
       album-color ambient wash, GPU-composited frosted header veil on scroll,
       crisp 12px media framing, smoked-glass info cards — zero AI neon) */
    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] {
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

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] > div:not(.tempo-sp-queue-ambient) {
      background-color: transparent !important;
      background-image: none !important;
    }

    /* Floating top header — crystal transparent at top, GPU-composited obsidian veil on scroll
       (pure opacity fade with zero backdrop-filter readback stall during scrolling) */
    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] > div:not(.tempo-sp-queue-ambient) > div:first-child {
      isolation: isolate;
      background-color: transparent !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] > div:not(.tempo-sp-queue-ambient) > div:first-child::before {
      content: '';
      position: absolute;
      inset: 0;
      z-index: -1;
      background: linear-gradient(180deg, rgba(13, 13, 16, 0.96) 0%, rgba(13, 13, 16, 0.88) 100%);
      border-bottom: 1px solid rgba(255, 255, 255, 0.068);
      opacity: 0;
      pointer-events: none;
      transition: opacity 180ms var(--tempo-ease-out);
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"][data-tempo-scrolled="true"] > div:not(.tempo-sp-queue-ambient) > div:first-child::before {
      opacity: 1;
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] > div:not(.tempo-sp-queue-ambient) > div:first-child a {
      font-size: 14px !important;
      font-weight: 600 !important;
      letter-spacing: -0.012em !important;
      color: rgba(245, 245, 247, 0.92) !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] > div:not(.tempo-sp-queue-ambient) > div:first-child button[data-encore-id="buttonTertiary"] {
      color: rgba(255, 255, 255, 0.62) !important;
      transition: background-color 150ms ease, color 150ms ease !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] > div:not(.tempo-sp-queue-ambient) > div:first-child button[data-encore-id="buttonTertiary"]:hover {
      background-color: rgba(255, 255, 255, 0.09) !important;
      color: #ffffff !important;
    }

    /* Hero media framing (video player & audio cover art) — crisp 12px frame, studio depth, zero neon */
    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] [data-testid="video-player-npv"] {
      border-radius: 12px !important;
      overflow: hidden !important;
      box-shadow:
        0 14px 34px rgba(0, 0, 0, 0.52),
        0 0 0 1px rgba(255, 255, 255, 0.075) !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] [data-testid="video-player-npv"] video {
      border-radius: 12px !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] a[href*="/album/"] img,
    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] [data-testid="cover-art-image"] {
      border-radius: 12px !important;
      box-shadow:
        0 16px 38px rgba(0, 0, 0, 0.54),
        0 0 0 1px rgba(255, 255, 255, 0.075) !important;
    }

    /* Switch to Audio / Switch to Video smoked obsidian pill (zero live-video backdrop-filter readback) */
    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] button[data-tempo-npv-pill="true"] {
      border-radius: 9999px !important;
      background-color: rgba(16, 16, 20, 0.84) !important;
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, 0.12),
        inset 0 1px 0 rgba(255, 255, 255, 0.10),
        0 4px 14px rgba(0, 0, 0, 0.36) !important;
      color: rgba(245, 245, 247, 0.94) !important;
      transition: background-color 150ms ease, box-shadow 160ms ease, color 150ms ease, transform 160ms var(--tempo-ease-out) !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] button[data-tempo-npv-pill="true"]:hover {
      background-color: rgba(28, 28, 34, 0.78) !important;
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, 0.19),
        inset 0 1px 0 rgba(255, 255, 255, 0.13),
        0 6px 18px rgba(0, 0, 0, 0.42) !important;
      color: #ffffff !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] button[data-tempo-npv-pill="true"]:active {
      transform: scale(0.975);
    }

    /* Related music videos carousel — rounded thumbnails, calm hover surface, frosted arrows */
    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] [data-testid="carousel-scroller"] [data-encore-id="card"] {
      border-radius: 10px !important;
      transition: background-color 150ms ease, box-shadow 160ms ease !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] [data-testid="carousel-scroller"] [data-encore-id="card"]:hover {
      background-color: rgba(255, 255, 255, 0.048) !important;
      box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.055) !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] [data-tempo-npv-vidwrap="true"] {
      border-radius: 9px !important;
      overflow: hidden !important;
      box-shadow: 0 6px 16px rgba(0, 0, 0, 0.42);
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] [data-testid="video-card-image"] {
      border-radius: 9px !important;
      transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1) !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] [data-encore-id="card"]:hover [data-testid="video-card-image"] {
      transform: scale(1.03);
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] :is(
      [data-testid="carousel-previous-button"],
      [data-testid="carousel-next-button"]
    ) {
      background-color: rgba(16, 16, 20, 0.92) !important;
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, 0.14),
        0 6px 18px rgba(0, 0, 0, 0.56) !important;
      transition: background-color 150ms ease, transform 150ms var(--tempo-ease-out) !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] :is(
      [data-testid="carousel-previous-button"],
      [data-testid="carousel-next-button"]
    ):hover {
      background-color: rgba(28, 28, 34, 0.96) !important;
      transform: scale(1.06);
    }

    /* About the Artist card — unified smoked obsidian surface + seamless photo-to-bio fade */
    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] [data-tempo-npv-biowrap="true"] {
      background-color: transparent !important;
      border-radius: 14px !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] [data-testid="npv-artist-bio-button"] {
      border-radius: 14px !important;
      overflow: hidden !important;
      background-color: rgba(255, 255, 255, 0.036) !important;
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, 0.068),
        inset 0 1px 0 rgba(255, 255, 255, 0.075),
        0 10px 26px rgba(0, 0, 0, 0.32) !important;
      transition: background-color 170ms ease, box-shadow 180ms ease !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] [data-testid="npv-artist-bio-button"]:hover {
      background-color: rgba(255, 255, 255, 0.052) !important;
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, 0.11),
        inset 0 1px 0 rgba(255, 255, 255, 0.10),
        0 12px 30px rgba(0, 0, 0, 0.38) !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] [data-testid="npv-artist-bio-button"] > div > div:first-child {
      position: relative;
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] [data-testid="npv-artist-bio-button"] > div > div:first-child::after {
      content: '';
      position: absolute;
      inset: auto 0 0 0;
      height: 54%;
      background: linear-gradient(180deg, transparent 0%, rgba(20, 20, 24, 0.96) 100%);
      pointer-events: none;
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] [data-testid="npv-artist-bio-button"] > div > div:last-child {
      background-color: transparent !important;
      background-image: linear-gradient(180deg, rgba(20, 20, 24, 0.96) 0%, transparent 18px) !important;
    }

    /* Credits, Merch & Next-in-Queue cards — consistent smoked obsidian elevation */
    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] section,
    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] [data-tempo-npv-merch="true"] {
      border-radius: 14px !important;
      background-color: rgba(255, 255, 255, 0.036) !important;
      background-image: linear-gradient(180deg, rgba(255, 255, 255, 0.022) 0%, transparent 48%) !important;
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, 0.068),
        inset 0 1px 0 rgba(255, 255, 255, 0.075),
        0 8px 22px rgba(0, 0, 0, 0.28) !important;
    }

    /* Lyrics preview card in Audio mode — keep Spotify's album tint, unify 14px card edge */
    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] [data-testid="lyrics-npv-section"] {
      border-radius: 14px !important;
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, 0.085),
        inset 0 1px 0 rgba(255, 255, 255, 0.095),
        0 8px 22px rgba(0, 0, 0, 0.30) !important;
    }

    /* Merch thumbnails rounded cleanly to match Queue artwork */
    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] [data-tempo-npv-merch="true"] img {
      border-radius: 7px !important;
    }

    /* Secondary pill buttons (Sledovat) inside NPV cards */
    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] button[data-encore-id="buttonSecondary"] {
      background-color: rgba(255, 255, 255, 0.035) !important;
      border-color: rgba(255, 255, 255, 0.22) !important;
      transition: background-color 150ms ease, border-color 150ms ease, transform 150ms ease !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] button[data-encore-id="buttonSecondary"]:hover {
      background-color: rgba(255, 255, 255, 0.09) !important;
      border-color: rgba(255, 255, 255, 0.42) !important;
    }

    /* Mini Next-in-Queue track row inside NPV — match Queue artwork & hover feel */
    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] section [data-tempo-art-wrap="true"] {
      border-radius: 7px !important;
      overflow: hidden !important;
    }

    html:not([data-tempo-anim="off"]) #Desktop_PanelContainer_Id[data-tempo-panel="npv"] section img[data-testid="entity-image"] {
      border-radius: 7px !important;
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
      transform: translateZ(0);
      will-change: opacity;
      transition: opacity 340ms var(--tempo-ease-out) 65ms;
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

    /* Simple, Clean GPU Page Entrance Animations (Home, Artist, Playlist, Mix, Album, Search)
       - Fires automatically the exact frame React mounts the loaded page content (zero network race!)
       - Uses fill-mode: backwards + transform: none at 100% so sticky headers & 180Hz scroll stay untouched
       - Alternates -a / -b phases via main[data-tempo-page-phase] only when React reuses DOM nodes
         across same-type navigations (e.g. Artist A -> Artist B), never double-triggering */
    html:not([data-tempo-anim="off"]) main:not([data-tempo-page-phase="b"]) [data-testid="entity-header"] {
      animation: tempo-sp-hdr-in-a 340ms cubic-bezier(0.16, 1, 0.3, 1) backwards;
    }
    html:not([data-tempo-anim="off"]) main[data-tempo-page-phase="b"] [data-testid="entity-header"] {
      animation: tempo-sp-hdr-in-b 340ms cubic-bezier(0.16, 1, 0.3, 1) backwards;
    }

    html:not([data-tempo-anim="off"]) main:not([data-tempo-page-phase="b"]) [data-testid="action-bar"] {
      animation: tempo-sp-bar-in-a 310ms cubic-bezier(0.16, 1, 0.3, 1) 45ms backwards;
    }
    html:not([data-tempo-anim="off"]) main[data-tempo-page-phase="b"] [data-testid="action-bar"] {
      animation: tempo-sp-bar-in-b 310ms cubic-bezier(0.16, 1, 0.3, 1) 45ms backwards;
    }

    html:not([data-tempo-anim="off"]) main:not([data-tempo-page-phase="b"]) :is(
      [data-testid="playlist-tracklist"],
      [data-testid="track-list"]
    ) {
      animation: tempo-sp-body-in-a 360ms cubic-bezier(0.16, 1, 0.3, 1) 85ms backwards;
    }
    html:not([data-tempo-anim="off"]) main[data-tempo-page-phase="b"] :is(
      [data-testid="playlist-tracklist"],
      [data-testid="track-list"]
    ) {
      animation: tempo-sp-body-in-b 360ms cubic-bezier(0.16, 1, 0.3, 1) 85ms backwards;
    }

    html:not([data-tempo-anim="off"]) main:not([data-tempo-page-phase="b"]) :is(
      section[data-testid="browse-page"],
      section[data-testid="search-page"],
      section[data-testid="collection-page"],
      section[data-testid="show-page"],
      section[data-testid="episode-page"],
      section[data-testid="user-page"]
    ) {
      animation: tempo-sp-page-in-a 320ms cubic-bezier(0.16, 1, 0.3, 1) backwards;
    }
    html:not([data-tempo-anim="off"]) main[data-tempo-page-phase="b"] :is(
      section[data-testid="browse-page"],
      section[data-testid="search-page"],
      section[data-testid="collection-page"],
      section[data-testid="show-page"],
      section[data-testid="episode-page"],
      section[data-testid="user-page"]
    ) {
      animation: tempo-sp-page-in-b 320ms cubic-bezier(0.16, 1, 0.3, 1) backwards;
    }

    /* Clean staggered cascade when returning to Home (shortcuts + top 3 visible shelves only;
       shelves 5+ stay unanimated so fast scrolling never triggers animations) */
    html:not([data-tempo-anim="off"]) main section[data-testid="home-page"] {
      animation: tempo-sp-home-fade 220ms ease-out backwards;
    }
    html:not([data-tempo-anim="off"]) main section[data-testid="home-page"] > div > section:nth-child(1) {
      animation: tempo-sp-home-row-in 320ms cubic-bezier(0.16, 1, 0.3, 1) backwards;
    }
    html:not([data-tempo-anim="off"]) main section[data-testid="home-page"] > div > section:nth-child(2) {
      animation: tempo-sp-home-shelf-in 350ms cubic-bezier(0.16, 1, 0.3, 1) 45ms backwards;
    }
    html:not([data-tempo-anim="off"]) main section[data-testid="home-page"] > div > section:nth-child(3) {
      animation: tempo-sp-home-shelf-in 370ms cubic-bezier(0.16, 1, 0.3, 1) 90ms backwards;
    }
    html:not([data-tempo-anim="off"]) main section[data-testid="home-page"] > div > section:nth-child(4) {
      animation: tempo-sp-home-shelf-in 390ms cubic-bezier(0.16, 1, 0.3, 1) 130ms backwards;
    }
    @keyframes tempo-sp-home-fade {
      0% { opacity: 0; }
      100% { opacity: 1; }
    }
    @keyframes tempo-sp-home-row-in {
      0% { opacity: 0; transform: translate3d(var(--tempo-nav-dx, 0px), 14px, 0) scale(0.988); }
      100% { opacity: 1; transform: none; }
    }
    @keyframes tempo-sp-home-shelf-in {
      0% { opacity: 0; transform: translate3d(var(--tempo-nav-dx, 0px), 22px, 0); }
      100% { opacity: 1; transform: none; }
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
      0% { opacity: 0; transform: translate3d(var(--tempo-nav-dx, 0px), 16px, 0) scale(0.988); }
      100% { opacity: 1; transform: none; }
    }
    @keyframes tempo-sp-hdr-in-b {
      0% { opacity: 0; transform: translate3d(var(--tempo-nav-dx, 0px), 16px, 0) scale(0.988); }
      100% { opacity: 1; transform: none; }
    }
    @keyframes tempo-sp-bar-in-a {
      0% { opacity: 0; transform: translate3d(0, 14px, 0); }
      100% { opacity: 1; transform: none; }
    }
    @keyframes tempo-sp-bar-in-b {
      0% { opacity: 0; transform: translate3d(0, 14px, 0); }
      100% { opacity: 1; transform: none; }
    }
    @keyframes tempo-sp-body-in-a {
      0% { opacity: 0; transform: translate3d(0, 20px, 0); }
      100% { opacity: 1; transform: none; }
    }
    @keyframes tempo-sp-body-in-b {
      0% { opacity: 0; transform: translate3d(0, 20px, 0); }
      100% { opacity: 1; transform: none; }
    }
    @keyframes tempo-sp-page-in-a {
      0% { opacity: 0; transform: translate3d(var(--tempo-nav-dx, 0px), 16px, 0); }
      100% { opacity: 1; transform: none; }
    }
    @keyframes tempo-sp-page-in-b {
      0% { opacity: 0; transform: translate3d(var(--tempo-nav-dx, 0px), 16px, 0); }
      100% { opacity: 1; transform: none; }
    }

    /* Subtle hover zoom on Home shortcut thumbnails (e.g. Coldplay quick-access tile) */
    html:not([data-tempo-anim="off"]) main img[data-testid="shortcut-image"] {
      transition: transform 170ms var(--tempo-ease-out) !important;
    }
    html:not([data-tempo-anim="off"]) main a:hover img[data-testid="shortcut-image"] {
      transform: scale(1.045);
    }

    /* Scope shelf content-visibility override ONLY to Home shelves so fast Home scrolling
       avoids late shelf pop-in WITHOUT breaking Spotify's artist/entity header compositing
       or overflowing 4K GPU tile memory on tall artist/album pages. */
    main section[data-testid="home-page"] {
      --carousel-shelf-content-visibility: visible !important;
    }

    html:not([data-tempo-anim="off"]) main section[data-testid="home-page"] section[data-testid="component-shelf"] {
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

    /* Smooth horizontal shelf carousels */
    html:not([data-tempo-anim="off"]) main [data-testid="carousel-scroller"] {
      scroll-behavior: smooth;
    }

    /* Context menus, dropdowns & Spotify popovers: crisp scale + fade entrance */
    html:not([data-tempo-anim="off"]) #context-menu,
    html:not([data-tempo-anim="off"]) [data-tippy-root] > div,
    html:not([data-tempo-anim="off"]) [role="menu"]:not(#tempo-spotify-dialog *),
    html:not([data-tempo-anim="off"]) [role="listbox"]:not(#tempo-spotify-dialog *) {
      animation: tempo-sp-popover-in 110ms var(--tempo-ease-out) both;
      transform-origin: top center;
    }
    @keyframes tempo-sp-popover-in {
      0% { opacity: 0; transform: translate3d(0, 3px, 0) scale(0.98); }
      100% { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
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
    #tempo-spotify-dialog h2 {
      margin: 0;
      font-size: 19px;
      font-weight: 700;
      letter-spacing: -0.015em;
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
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-top: 4px;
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
      transform: translateZ(0);
      will-change: opacity;
      transition: opacity 340ms var(--tempo-ease-out);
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
      --bg-color: rgba(255, 255, 255, 0.15) !important;
      --mg-color: rgba(255, 255, 255, 0.28) !important;
      --fg-color: rgba(255, 255, 255, 0.92) !important;
      --is-active-fg-color: var(--tempo-sp-accent) !important;
      --progress-bar-height: 4px !important;
      position: relative !important;
      overflow: visible !important;
    }

    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"]:hover [data-testid="progress-bar"],
    html:not([data-tempo-anim="off"]) [data-testid="volume-bar"]:hover [data-testid="progress-bar"] {
      --bg-color: rgba(255, 255, 255, 0.21) !important;
      --mg-color: rgba(var(--tempo-sp-accent-rgb), 0.32) !important;
      --is-active-fg-color: var(--tempo-sp-accent) !important;
      --progress-bar-height: 6px !important;
    }

    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"][data-tempo-scrubbing="true"] [data-testid="progress-bar"],
    html:not([data-tempo-anim="off"]) [data-testid="playback-progressbar"][data-tempo-seek-glide="true"] [data-testid="progress-bar"],
    html:not([data-tempo-anim="off"]) [data-testid="volume-bar"][data-tempo-scrubbing="true"] [data-testid="progress-bar"],
    html:not([data-tempo-anim="off"]) [data-testid="volume-bar"][data-tempo-seek-glide="true"] [data-testid="progress-bar"] {
      --bg-color: rgba(255, 255, 255, 0.25) !important;
      --mg-color: rgba(var(--tempo-sp-accent-rgb), 0.38) !important;
      --fg-color: var(--tempo-sp-accent) !important;
      --is-active-fg-color: var(--tempo-sp-accent) !important;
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
      opacity: 0;
      pointer-events: none;
      transform: translateY(-50%) scale(0.32);
      box-shadow:
        0 0 0 2px rgba(var(--tempo-sp-accent-rgb), 0.32),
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

    @keyframes tempo-sp-play-pop { 0% { scale: 0.92; } 55% { scale: 1.1; } 100% { scale: 1.04; } }
    @keyframes tempo-sp-play-ripple { 0% { opacity: 0.72; transform: scale(0.86); } 100% { opacity: 0; transform: scale(1.48); } }
    @keyframes tempo-sp-kick-left { 0% { transform: translateX(0); } 40% { transform: translateX(-3.5px) scale(0.95); } 100% { transform: translateX(0); } }
    @keyframes tempo-sp-kick-right { 0% { transform: translateX(0); } 40% { transform: translateX(3.5px) scale(0.95); } 100% { transform: translateX(0); } }
    @keyframes tempo-sp-shuffle-hop { 0% { transform: scale(0.9) rotate(0deg); } 45% { transform: translateY(-2px) scale(1.12) rotate(-8deg); } 75% { transform: translateY(0.5px) scale(0.98) rotate(4deg); } 100% { transform: scale(1) rotate(0deg); } }
    @keyframes tempo-sp-repeat-spin { 0% { transform: rotate(0deg) scale(0.94); } 55% { transform: rotate(210deg) scale(1.1); } 100% { transform: rotate(360deg) scale(1); } }
    @keyframes tempo-sp-like-pop { 0% { transform: scale(0.88); } 45% { transform: scale(1.24); } 75% { transform: scale(0.94); } 100% { transform: scale(1); } }
    @keyframes tempo-sp-vol-pop { 0% { transform: scale(0.9); } 45% { transform: scale(1.16); } 100% { transform: scale(1); } }
    @keyframes tempo-sp-art-in-a { 0% { opacity: 0.45; transform: translate3d(calc(var(--tempo-track-dir, 1) * 10px), 0, 0) scale(0.94); } 100% { opacity: 1; transform: translate3d(0, 0, 0) scale(1); } }
    @keyframes tempo-sp-art-in-b { 0% { opacity: 0.45; transform: translate3d(calc(var(--tempo-track-dir, 1) * 10px), 0, 0) scale(0.94); } 100% { opacity: 1; transform: translate3d(0, 0, 0) scale(1); } }
    @keyframes tempo-sp-text-in-a { 0% { opacity: 0; transform: translate3d(calc(var(--tempo-track-dir, 1) * 12px), 0, 0); } 100% { opacity: 1; transform: translate3d(0, 0, 0); } }
    @keyframes tempo-sp-text-in-b { 0% { opacity: 0; transform: translate3d(calc(var(--tempo-track-dir, 1) * 12px), 0, 0); } 100% { opacity: 1; transform: translate3d(0, 0, 0); } }
    @keyframes tempo-sp-sub-in-a { 0% { opacity: 0; transform: translate3d(calc(var(--tempo-track-dir, 1) * 10px), 0, 0); } 100% { opacity: 1; transform: translate3d(0, 0, 0); } }
    @keyframes tempo-sp-sub-in-b { 0% { opacity: 0; transform: translate3d(calc(var(--tempo-track-dir, 1) * 10px), 0, 0); } 100% { opacity: 1; transform: translate3d(0, 0, 0); } }

    /* Audio Quality Pill + Dark Obsidian Ambient Popover */
    .tempo-sp-quality-btn {
      position: relative;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      flex: 0 0 auto;
      height: 26px;
      padding: 0 9px 0 8px;
      margin-inline: 2px 6px;
      border: 0;
      border-radius: 9999px !important;
      background: rgba(255, 255, 255, 0.055);
      box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.075);
      color: rgba(255, 255, 255, 0.84);
      font: 500 11px/1 "Segoe UI", system-ui, sans-serif;
      letter-spacing: 0.015em;
      white-space: nowrap;
      cursor: pointer;
      user-select: none;
      appearance: none;
      transition:
        transform 160ms cubic-bezier(0.22, 1, 0.36, 1),
        background-color 150ms ease,
        box-shadow 150ms ease,
        color 150ms ease !important;
    }

    .tempo-sp-quality-btn[hidden] { display: none !important; }
    .tempo-sp-quality-btn:hover {
      background: rgba(255, 255, 255, 0.11) !important;
      box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.13);
      color: #ffffff !important;
      transform: scale(1.025);
      scale: 1 !important;
    }
    .tempo-sp-quality-btn:active {
      transform: scale(0.96);
      scale: 1 !important;
      transition-duration: 85ms !important;
    }
    .tempo-sp-quality-btn[data-open] {
      color: #ffffff !important;
      background: rgba(var(--tempo-sp-accent-rgb), 0.18) !important;
      box-shadow: inset 0 0 0 1px rgba(var(--tempo-sp-accent-rgb), 0.34);
    }
    .tempo-sp-quality-btn:focus-visible {
      outline: 2px solid var(--tempo-sp-accent);
      outline-offset: 1px;
    }
    .tempo-sp-quality-svg {
      flex: none;
      color: var(--tempo-sp-accent);
      transition: color 240ms ease;
    }
    .tempo-sp-quality-btn[data-tier="low"] .tempo-sp-quality-svg { color: rgba(255, 255, 255, 0.52); }
    .tempo-sp-quality-btn[data-tier="low"] .tempo-sp-quality-svg rect:nth-child(2),
    .tempo-sp-quality-btn[data-tier="low"] .tempo-sp-quality-svg rect:nth-child(3) { opacity: 0.3; }
    .tempo-sp-quality-btn[data-tier="normal"] .tempo-sp-quality-svg rect:nth-child(3) { opacity: 0.42; }
    .tempo-sp-quality-btn[data-open] .tempo-sp-quality-svg { color: #ffffff; }
    .tempo-sp-quality-tier { font-weight: 600; }
    .tempo-sp-quality-rate {
      color: rgba(255, 255, 255, 0.56);
      font-weight: 500;
      font-variant-numeric: tabular-nums;
    }
    .tempo-sp-quality-btn[data-open] .tempo-sp-quality-rate { color: rgba(255, 255, 255, 0.9); }

    @media (max-width: 1120px) {
      .tempo-sp-quality-rate { display: none; }
      .tempo-sp-quality-btn { padding: 0 8px; }
    }

    .tempo-sp-quality-popover {
      position: fixed;
      z-index: 10000010;
      width: 298px;
      padding: 12px;
      border-radius: 14px;
      border: 1px solid rgba(255, 255, 255, 0.1);
      background:
        radial-gradient(ellipse 80% 42% at 18% 0%, rgba(var(--tempo-sp-ambient-1-rgb), 0.18) 0%, transparent 72%),
        rgba(14, 14, 18, 0.96);
      box-shadow: 0 20px 48px rgba(0, 0, 0, 0.68);
      backdrop-filter: blur(8px) saturate(115%);
      color: #f5f5f7;
      font-family: "Segoe UI", system-ui, sans-serif;
      box-sizing: border-box;
      user-select: none;
      transform-origin: bottom center;
    }
    .tempo-sp-quality-popover[hidden] { display: none !important; }
    .tempo-sp-quality-popover[data-open="true"] {
      animation: tempo-sp-quality-pop 140ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    @keyframes tempo-sp-quality-pop {
      0% { opacity: 0; transform: translate3d(0, 8px, 0) scale(0.95); }
      100% { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
    }
    .tempo-sp-quality-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 10px;
      padding: 0 2px;
    }
    .tempo-sp-quality-heading { font-size: 13px; font-weight: 700; letter-spacing: 0.01em; color: #ffffff; }
    .tempo-sp-quality-live-badge {
      padding: 3px 8px;
      border-radius: 9999px;
      background: rgba(var(--tempo-sp-accent-rgb), 0.16);
      box-shadow: inset 0 0 0 1px rgba(var(--tempo-sp-accent-rgb), 0.32);
      color: #ffffff;
      font-size: 11px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .tempo-sp-quality-list { display: flex; flex-direction: column; gap: 4px; }
    .tempo-sp-quality-option {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      width: 100%;
      padding: 8px 10px;
      border: 0;
      border-radius: 9px;
      background: rgba(255, 255, 255, 0.03);
      color: rgba(255, 255, 255, 0.88);
      text-align: left;
      cursor: pointer;
      transition: background-color 140ms ease, color 140ms ease;
    }
    .tempo-sp-quality-option[hidden] { display: none !important; }
    .tempo-sp-quality-option:hover { background: rgba(255, 255, 255, 0.08); color: #ffffff; }
    .tempo-sp-quality-option[aria-pressed="true"] {
      background: linear-gradient(90deg, rgba(var(--tempo-sp-accent-rgb), 0.18), rgba(var(--tempo-sp-accent-rgb), 0.05));
      box-shadow: inset 0 0 0 1px rgba(var(--tempo-sp-accent-rgb), 0.30);
      color: #ffffff;
    }
    .tempo-sp-quality-option-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
    .tempo-sp-quality-option-label { font-size: 12.5px; font-weight: 600; line-height: 1.25; }
    .tempo-sp-quality-option-desc { font-size: 11px; line-height: 1.25; color: rgba(255, 255, 255, 0.56); }
    .tempo-sp-quality-option[aria-pressed="true"] .tempo-sp-quality-option-desc { color: rgba(255, 255, 255, 0.78); }
    .tempo-sp-quality-radio {
      flex: none;
      width: 14px;
      height: 14px;
      border-radius: 50%;
      border: 1.5px solid rgba(255, 255, 255, 0.28);
      box-sizing: border-box;
      transition: border-color 150ms ease, background-color 150ms ease, box-shadow 150ms ease;
    }
    .tempo-sp-quality-option[aria-pressed="true"] .tempo-sp-quality-radio {
      border-color: var(--tempo-sp-accent);
      border-width: 4.5px;
      background: #0d0d10;
      box-shadow: 0 0 6px rgba(var(--tempo-sp-accent-rgb), 0.38);
    }
    .tempo-sp-quality-footer {
      display: flex;
      flex-direction: column;
      gap: 4px;
      margin-top: 9px;
      padding-top: 9px;
      border-top: 1px solid rgba(255, 255, 255, 0.08);
    }
    .tempo-sp-quality-telemetry {
      font-size: 11px;
      font-weight: 500;
      color: rgba(255, 255, 255, 0.78);
      font-variant-numeric: tabular-nums;
      line-height: 1.35;
    }
    .tempo-sp-quality-note {
      font-size: 10.5px;
      line-height: 1.35;
      color: rgba(255, 255, 255, 0.46);
    }

    @media (prefers-reduced-motion: reduce) {
      [data-testid="now-playing-bar"] *,
      #Desktop_PanelContainer_Id[data-tempo-panel],
      #Desktop_PanelContainer_Id[data-tempo-panel] *,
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
      :is(#tempo-youtube-music, #tempo-spotify-settings) {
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
        armSameNodePageReveal(pendingNavDir);
        return;
      }

      if (
        !target.closest('[data-testid="play-button"], [data-testid="more-button"], [data-testid="add-button"]') &&
        (target.closest('a[href^="/artist/"], a[href^="/playlist/"], a[href^="/album/"], a[href^="/show/"], a[href^="/collection/"], main [data-encore-id="card"], #Desktop_LeftSidebar_Id [data-encore-id="listRow"]') ||
          (target.closest('main') && target.closest('a')))
      ) {
        armSameNodePageReveal(0);
      }

      const btn = target.closest('[data-testid="now-playing-bar"] button');
      if (!btn || btn.classList.contains('tempo-sp-quality-btn')) return;

      const testId = btn.getAttribute('data-testid') || '';
      if (testId === 'control-button-playpause') triggerAnim(btn, 'play', 500);
      else if (testId === 'control-button-skip-back') {
        pendingTrackDir = -1;
        pendingTrackDirAt = performance.now();
        triggerAnim(btn, 'prev', 320);
      } else if (testId === 'control-button-skip-forward') {
        pendingTrackDir = 1;
        pendingTrackDirAt = performance.now();
        triggerAnim(btn, 'next', 320);
      } else if (testId === 'control-button-shuffle') triggerAnim(btn, 'shuffle', 380);
      else if (testId === 'control-button-repeat') triggerAnim(btn, 'repeat', 440);
      else if (testId === 'add-button') triggerAnim(btn, 'like', 400);
      else if (testId === 'volume-bar-toggle-mute-button') triggerAnim(btn, 'vol', 300);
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
        event.clientY < window.innerHeight - 120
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
    const imgEl = widget.querySelector('img');
    const sig = `${(titleEl && titleEl.textContent) || ''}|${(imgEl && imgEl.src) || ''}`;
    if (!sig || sig === '|') return;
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
      if (prefs.animEnabled) sampleSpotifyArtwork(bar, false);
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
  let pagePhase = 'a';
  let revealObserver = null;
  let revealTimeout = 0;

  function disarmSameNodePageReveal() {
    if (revealObserver) {
      revealObserver.disconnect();
      revealObserver = null;
    }
    window.clearTimeout(revealTimeout);
    revealTimeout = 0;
  }

  function readMainPageSignature(mainEl) {
    if (!mainEl) return { hdr: null, title: '' };
    const hdr = mainEl.querySelector('[data-testid="entity-header"]');
    const titleEl = mainEl.querySelector(
      '[data-testid="entityTitle"], [data-testid="adaptiveEntityTitle"], h1',
    );
    return {
      hdr,
      title: titleEl ? String(titleEl.textContent || '').trim() : '',
    };
  }

  function armSameNodePageReveal(navDir) {
    disarmSameNodePageReveal();
    if (!prefs.animEnabled || REDUCED_MOTION.matches || document.hidden) return;
    const mainEl = document.querySelector('main');
    if (!mainEl) return;

    mainEl.style.setProperty('--tempo-nav-dx', navDir ? `${navDir * 14}px` : '0px');
    const initial = readMainPageSignature(mainEl);

    // Only need JS phase toggle if an entity-header was ALREADY mounted (e.g. Artist A -> Artist B);
    // brand-new page mounts (Home -> Artist/Playlist) animate automatically via CSS on mount!
    if (!initial.hdr) return;

    revealObserver = new MutationObserver(() => {
      if (!mainEl.isConnected) {
        disarmSameNodePageReveal();
        return;
      }
      const cur = readMainPageSignature(mainEl);
      // If React mounted a fresh entity-header node, CSS mount animation already plays -> done!
      if (cur.hdr && cur.hdr !== initial.hdr) {
        disarmSameNodePageReveal();
        return;
      }
      // If React reused the exact same entity-header node for a new Artist/Playlist (title changed!),
      // flip the persistent a <-> b phase once so the simple entrance animation replays cleanly!
      if (cur.hdr && cur.hdr === initial.hdr && cur.title && cur.title !== initial.title) {
        pagePhase = pagePhase === 'a' ? 'b' : 'a';
        mainEl.dataset.tempoPagePhase = pagePhase;
        disarmSameNodePageReveal();
      }
    });

    try {
      revealObserver.observe(mainEl, {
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
    const prevPath = lastRoutePath;
    lastRoutePath = nextPath;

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
    armSameNodePageReveal(navDir);
    scheduleIdleGc(15000, false);
  }

  function promoteExistingLazyImages() {
    const mainEl = document.querySelector('main');
    if (!mainEl) return;
    const lazyImgs = mainEl.querySelectorAll('img[loading="lazy"]');
    for (let i = 0; i < lazyImgs.length; i++) {
      try {
        lazyImgs[i].loading = 'eager';
        lazyImgs[i].decoding = 'async';
      } catch {}
    }
  }

  function wireHistoryApi(hist) {
    if (!hist || typeof hist.listen !== 'function') return;
    try {
      const initialPath = hist.location && hist.location.pathname;
      if (typeof initialPath === 'string' && initialPath) {
        lastRoutePath = initialPath;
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

  function runQuietIdleGc(forceAfterBoot) {
    if (typeof window.gc !== 'function') return;
    if (volDrag.active || activeScrubEl) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (!forceAfterBoot) {
      if (now - lastIdleGcAt < 60000) return;
      if (lastInputActivityAt > 0 && now - lastInputActivityAt < 5000) return;
      const mem = performance && performance.memory;
      if (mem && typeof mem.usedJSHeapSize === 'number' && mem.usedJSHeapSize < 110 * 1024 * 1024) {
        return;
      }
    }
    lastIdleGcAt = now;
    try {
      window.gc();
    } catch {}
  }

  function scheduleIdleGc(delayMs, forceAfterBoot) {
    if (typeof window.gc !== 'function') return;
    window.clearTimeout(idleGcTimer);
    idleGcTimer = window.setTimeout(() => {
      idleGcTimer = 0;
      if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(() => runQuietIdleGc(forceAfterBoot), { timeout: 2500 });
      } else {
        runQuietIdleGc(forceAfterBoot);
      }
    }, delayMs);
  }

  function trimSpotifyUiMemory() {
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
  let pendingObsBarMeta = false;

  const observer = new MutationObserver((mutations) => {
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
        if (!(target instanceof Element)) continue;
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
      const needsCoreAdApis =
        apiDiscoveryAttempts < 40 &&
        (!state.esperantoTransport || !state.productStateApi || !state.adManagers);
      if (
        !bar ||
        !ambientWrap.isConnected ||
        !qualityBtn.isConnected ||
        !state.qualityApi ||
        needsCoreAdApis ||
        (home && settingsButton.nextElementSibling !== home)
      ) {
        scheduleDomSync();
        return;
      }
      if (prefs.animEnabled) {
        if ((dirtyNav || dirtyTree) && !navAmbientWrap.isConnected) ensureNavAmbientMounted();
        if (dirtyTree && !libraryAmbientWrap.isConnected) ensureLibraryAmbientMounted();
        if (dirtySidebar || dirtyTree || dirtyBarMeta) ensureQueueAmbientMounted();
      }
      if (dirtyBarMeta || dirtyTree) {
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
    const needsCoreAdApis =
      apiDiscoveryAttempts < 40 &&
      (!state.esperantoTransport || !state.productStateApi || !state.adManagers);
    const readyForNarrow =
      Boolean(bar && bar.isConnected) &&
      Boolean(navRoot && navRoot.isConnected) &&
      ambientWrap.isConnected &&
      qualityBtn.isConnected &&
      Boolean(state.qualityApi) &&
      !needsCoreAdApis &&
      (!home || settingsButton.nextElementSibling === home);

    if (readyForNarrow) {
      if (
        observerMode === 'narrow' &&
        observedBarEl === bar &&
        observedNavEl === navRoot &&
        observedRightSidebarEl === rightSidebar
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
    applyVisualPrefs();
    ensureHeaderButtonsMounted();
    if (prefs.animEnabled) {
      ensureNavAmbientMounted();
      ensureQueueAmbientMounted();
      ensureLibraryAmbientMounted();
    }
    if (prefs.adBlockEnabled) silenceDomAdCards();
    const bar = document.querySelector('[data-testid="now-playing-bar"]');
    ensureAmbientMounted(bar);
    ensureQualityMounted(bar);
    ensureVolumeWheelBound(bar);
    if (bar) {
      ensureScrubFxMounted(bar.querySelector('[data-testid="playback-progressbar"]'));
      apiDiscoveryAttempts++;
      discoverSpotifyApis(bar);
      checkTrackTransition(bar);
      if (prefs.animEnabled) sampleSpotifyArtwork(bar, false);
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
    promoteExistingLazyImages();
    let retries = 0;
    const scheduleNextRetry = () => {
      const delayMs = retries < 12 ? 80 : 240;
      window.setTimeout(() => {
        retries++;
        syncDom();
        const ready =
          state.qualityApi &&
          state.playerApi &&
          state.playbackApi &&
          state.lifecycleApi &&
          state.productStateApi &&
          state.esperantoTransport &&
          state.adManagers &&
          qualityBtn.isConnected &&
          !ytmButton.hasAttribute('data-floating');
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
    if (btn.id === 'tempo-youtube-music' || btn.id === 'tempo-spotify-settings') return false;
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
