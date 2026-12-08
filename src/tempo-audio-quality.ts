export type AudioQualityPreference = 'high' | 'normal' | 'low';

interface AdaptiveFormat {
  itag?: number;
  mimeType?: string;
  bitrate?: number;
  averageBitrate?: number;
  audioQuality?: string;
  audioSampleRate?: string;
  audioChannels?: number;
}

interface QualityDataEntry {
  quality?: string;
  qualityLabel?: string;
  isPlayable?: boolean;
}

interface StatsForNerds {
  codecs?: string;
  volume?: string;
  resolution?: string;
}

interface MoviePlayerApi extends HTMLElement {
  getStatsForNerds?: () => StatsForNerds | undefined;
  getPlayerResponse?: () => {
    videoDetails?: {
      videoId?: string;
      musicVideoType?: string;
    };
    streamingData?: {
      adaptiveFormats?: AdaptiveFormat[];
    };
  } | undefined;
  getCurrentTime?: () => number;
  getPlayerState?: () => number;
  loadVideoById?: (opts: { videoId: string; startSeconds?: number }) => void;
  pauseVideo?: () => void;
  setUserAudioQualitySetting?: (setting: number) => void;
  getPlaybackQuality?: () => string;
  getPlaybackQualityLabel?: () => string;
  getAvailableQualityLevels?: () => string[];
  getAvailableQualityData?: () => QualityDataEntry[];
  setPlaybackQualityRange?: (min: string, max?: string) => void;
  setPlaybackQuality?: (quality: string) => void;
}

interface KnownItagInfo {
  codec: string;
  kbps: number;
  sampleRateKhz: string;
  tier: AudioQualityPreference;
}

const KNOWN_AUDIO_ITAGS: Record<number, KnownItagInfo> = {
  774: { codec: 'Opus', kbps: 256, sampleRateKhz: '48', tier: 'high' },
  141: { codec: 'AAC', kbps: 256, sampleRateKhz: '44.1', tier: 'high' },
  258: { codec: 'AAC 5.1', kbps: 384, sampleRateKhz: '48', tier: 'high' },
  327: { codec: 'AAC 5.1', kbps: 256, sampleRateKhz: '48', tier: 'high' },
  328: { codec: 'Dolby', kbps: 384, sampleRateKhz: '48', tier: 'high' },
  251: { codec: 'Opus', kbps: 135, sampleRateKhz: '48', tier: 'normal' },
  140: { codec: 'AAC', kbps: 128, sampleRateKhz: '44.1', tier: 'normal' },
  250: { codec: 'Opus', kbps: 70, sampleRateKhz: '48', tier: 'low' },
  249: { codec: 'Opus', kbps: 50, sampleRateKhz: '48', tier: 'low' },
  139: { codec: 'AAC', kbps: 48, sampleRateKhz: '22', tier: 'low' },
};

const STORAGE_KEY = 'tempo-audio-quality';
const VALID_PREFS = new Set<AudioQualityPreference>(['high', 'normal', 'low']);

let activePreference: AudioQualityPreference = 'high';
let fetchHookInstalled = false;

function readInitialPreference(): AudioQualityPreference {
  try {
    const configured = window.mainConfig?.get('options.audioQuality');
    if (configured && VALID_PREFS.has(configured)) {
      return configured;
    }
  } catch {
    // Ignore if mainConfig is not ready yet.
  }
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored && VALID_PREFS.has(stored as AudioQualityPreference)) {
      return stored as AudioQualityPreference;
    }
  } catch {
    // Ignore storage errors.
  }
  return 'high';
}

function persistPreference(pref: AudioQualityPreference) {
  activePreference = pref;
  try {
    window.mainConfig?.set('options.audioQuality', pref);
  } catch {
    // Ignore if mainConfig fails.
  }
  try {
    localStorage.setItem(STORAGE_KEY, pref);
  } catch {
    // Ignore storage errors.
  }
}

function classifyFormatTier(fmt: AdaptiveFormat): AudioQualityPreference {
  if (fmt.audioQuality === 'AUDIO_QUALITY_HIGH') return 'high';
  if (fmt.audioQuality === 'AUDIO_QUALITY_LOW') return 'low';
  if (fmt.audioQuality === 'AUDIO_QUALITY_MEDIUM') return 'normal';
  const kbps = (fmt.averageBitrate || fmt.bitrate || 0) / 1000;
  if (kbps >= 192) return 'high';
  if (kbps > 0 && kbps <= 96) return 'low';
  return 'normal';
}

function filterAdaptiveFormats(
  formats: AdaptiveFormat[],
  pref: AudioQualityPreference,
): AdaptiveFormat[] {
  const nonAudio: AdaptiveFormat[] = [];
  const audio: AdaptiveFormat[] = [];
  for (const fmt of formats) {
    if (fmt?.mimeType?.startsWith('audio/')) {
      audio.push(fmt);
    } else {
      nonAudio.push(fmt);
    }
  }
  if (audio.length <= 1) return formats;

  let chosen: AdaptiveFormat[] = audio;
  if (pref === 'low') {
    const low = audio.filter((f) => classifyFormatTier(f) === 'low');
    if (low.length > 0) {
      chosen = low;
    } else {
      const sorted = [...audio].sort(
        (a, b) =>
          (a.averageBitrate || a.bitrate || 0) -
          (b.averageBitrate || b.bitrate || 0),
      );
      chosen = [sorted[0]];
    }
  } else if (pref === 'normal') {
    const medium = audio.filter((f) => classifyFormatTier(f) === 'normal');
    if (medium.length > 0) {
      chosen = medium;
    } else {
      const nonHigh = audio.filter((f) => classifyFormatTier(f) !== 'high');
      if (nonHigh.length > 0) chosen = nonHigh;
    }
  } else {
    // 'high': prefer AUDIO_QUALITY_HIGH / AUDIO_QUALITY_MEDIUM and prevent
    // adaptive downshifts to low ~50 kbps audio streams.
    const highOrMed = audio.filter((f) => classifyFormatTier(f) !== 'low');
    if (highOrMed.length > 0) {
      chosen = highOrMed;
    }
  }

  return [...nonAudio, ...chosen];
}

function installPlayerFetchHook() {
  if (fetchHookInstalled || typeof window.fetch !== 'function') return;
  fetchHookInstalled = true;

  const originalFetch = window.fetch.bind(window);
  window.fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const response = await originalFetch(input, init);
    try {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (
        !url.includes('/youtubei/v1/player') ||
        !response.ok
      ) {
        return response;
      }
      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        return response;
      }

      const cloned = response.clone();
      const data = (await cloned.json()) as {
        streamingData?: { adaptiveFormats?: AdaptiveFormat[] };
      };
      const formats = data?.streamingData?.adaptiveFormats;
      if (!Array.isArray(formats) || formats.length === 0) {
        return response;
      }

      const filtered = filterAdaptiveFormats(formats, activePreference);
      if (filtered.length === formats.length) {
        return response;
      }
      data.streamingData!.adaptiveFormats = filtered;

      const headers = new Headers(response.headers);
      headers.delete('content-length');
      headers.delete('content-encoding');
      return new Response(JSON.stringify(data), {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    } catch {
      return response;
    }
  };
}

function parseCodecLabel(mimeOrName: string): string {
  const lower = mimeOrName.toLowerCase();
  if (lower.includes('opus')) return 'Opus';
  if (lower.includes('mp4a') || lower.includes('aac')) return 'AAC';
  if (lower.includes('ec-3') || lower.includes('ac-3')) return 'Dolby';
  if (lower.includes('flac')) return 'FLAC';
  return 'Audio';
}

function parseAudioItagFromCodecs(codecs: string | undefined): {
  itag: number | null;
  codecHint: string | null;
} {
  if (!codecs) return { itag: null, codecHint: null };
  // Format is usually "vp09... (244) / opus (251)" or "opus (251)"
  const parts = codecs.split('/').map((s) => s.trim());
  const audioPart = parts[parts.length - 1] || '';
  const match = audioPart.match(/([a-z0-9._-]+)\s*\((\d+)\)/i);
  if (!match) return { itag: null, codecHint: null };
  return {
    codecHint: parseCodecLabel(match[1]),
    itag: Number(match[2]),
  };
}

function parseLoudness(volumeStr: string | undefined): string | null {
  if (!volumeStr) return null;
  const m = volumeStr.match(/cont\.?\s*([+-]?\d+(?:\.\d+)?\s*dB)/i);
  return m ? m[1].replace(/\s+/g, ' ') : null;
}

function getActiveBar(): HTMLElement | null {
  const layout = document.querySelector<HTMLElement>('ytmusic-app-layout');
  if (!layout) return null;
  const active = layout.querySelector<HTMLElement>(
    ':scope > ytmusic-player-bar[data-tempo-player], :scope > ytmusic-miniplayer[data-tempo-player]',
  );
  if (active) return active;
  const classic = layout.querySelector<HTMLElement>(':scope > ytmusic-player-bar');
  if (classic?.querySelector(':scope > .left-controls > .left-controls-buttons')) {
    return classic;
  }
  const mini = layout.querySelector<HTMLElement>(':scope > ytmusic-miniplayer');
  if (mini?.querySelector(':scope > .ytMusicMiniPlayerMiddleSection')) {
    return mini;
  }
  return null;
}

function createSignalIcon(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '13');
  svg.setAttribute('height', '13');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('tempo-quality-svg');

  const bars = [
    { x: '1.8', y: '9.5', w: '2.2', h: '4.7', rx: '1.1' },
    { x: '6.9', y: '5.8', w: '2.2', h: '8.4', rx: '1.1' },
    { x: '12', y: '2.2', w: '2.2', h: '12', rx: '1.1' },
  ];
  for (const bar of bars) {
    const rect = document.createElementNS(ns, 'rect');
    rect.setAttribute('x', bar.x);
    rect.setAttribute('y', bar.y);
    rect.setAttribute('width', bar.w);
    rect.setAttribute('height', bar.h);
    rect.setAttribute('rx', bar.rx);
    rect.setAttribute('fill', 'currentColor');
    svg.append(rect);
  }
  return svg;
}

export function mountTempoAudioQuality() {
  activePreference = readInitialPreference();
  installPlayerFetchHook();

  const czech = /^cs\b/i.test(
    window.mainConfig?.get('options.language') ??
      document.documentElement.lang ??
      '',
  );

  const copy = czech
    ? {
        title: 'Kvalita zvuku',
        videoTitle: 'Kvalita videa',
        tooltip: 'Kvalita zvuku a videa',
        auto: 'Auto',
        activePrefix: 'Aktivní tok:',
        waiting: 'Čeká se na data přehrávače…',
        premiumNote: '256 kbps vyžaduje YouTube Music Premium',
        tiers: [
          {
            id: 'high' as AudioQualityPreference,
            label: 'Vysoká',
            badge: 'HQ',
            desc: 'Nejvyšší dostupný tok · až 256 kbps',
          },
          {
            id: 'normal' as AudioQualityPreference,
            label: 'Normální',
            badge: 'SD',
            desc: 'Vyvážená kvalita · ~128–160 kbps',
          },
          {
            id: 'low' as AudioQualityPreference,
            label: 'Nízká',
            badge: 'LQ',
            desc: 'Úspora dat · ~50–70 kbps',
          },
        ],
      }
    : {
        title: 'Audio quality',
        videoTitle: 'Video quality',
        tooltip: 'Audio & video quality',
        auto: 'Auto',
        activePrefix: 'Active stream:',
        waiting: 'Waiting for stream info…',
        premiumNote: '256 kbps requires YouTube Music Premium',
        tiers: [
          {
            id: 'high' as AudioQualityPreference,
            label: 'High',
            badge: 'HQ',
            desc: 'Best available stream · up to 256 kbps',
          },
          {
            id: 'normal' as AudioQualityPreference,
            label: 'Normal',
            badge: 'SD',
            desc: 'Balanced quality · ~128–160 kbps',
          },
          {
            id: 'low' as AudioQualityPreference,
            label: 'Low',
            badge: 'LQ',
            desc: 'Data saver · ~50–70 kbps',
          },
        ],
      };

  // Player-bar glass pill button
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'tempo-quality-btn';
  btn.setAttribute('aria-haspopup', 'dialog');
  btn.setAttribute('aria-expanded', 'false');
  btn.setAttribute('aria-label', copy.title);
  btn.title = copy.tooltip;
  btn.hidden = true;

  const btnIcon = createSignalIcon();
  const btnTier = document.createElement('span');
  btnTier.className = 'tempo-quality-tier';
  btnTier.textContent = 'HQ';
  const btnRate = document.createElement('span');
  btnRate.className = 'tempo-quality-rate';
  btn.append(btnIcon, btnTier, btnRate);

  // Floating dark-glass popover anchored cleanly above the player bar
  const popover = document.createElement('div');
  popover.className = 'tempo-quality-popover';
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', copy.title);
  popover.hidden = true;

  const header = document.createElement('div');
  header.className = 'tempo-quality-header';
  const heading = document.createElement('span');
  heading.className = 'tempo-quality-heading';
  heading.textContent = copy.title;
  const liveBadge = document.createElement('span');
  liveBadge.className = 'tempo-quality-live-badge';
  header.append(heading, liveBadge);

  const list = document.createElement('div');
  list.className = 'tempo-quality-list';

  const tierButtons = new Map<AudioQualityPreference, HTMLButtonElement>();
  for (const tier of copy.tiers) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'tempo-quality-option';
    row.dataset.tier = tier.id;

    const textWrap = document.createElement('span');
    textWrap.className = 'tempo-quality-option-text';
    const labelEl = document.createElement('span');
    labelEl.className = 'tempo-quality-option-label';
    labelEl.textContent = tier.label;
    const descEl = document.createElement('span');
    descEl.className = 'tempo-quality-option-desc';
    descEl.textContent = tier.desc;
    textWrap.append(labelEl, descEl);

    const radio = document.createElement('span');
    radio.className = 'tempo-quality-radio';
    radio.setAttribute('aria-hidden', 'true');

    row.append(textWrap, radio);
    row.addEventListener('click', (event) => {
      event.stopPropagation();
      applyAudioTier(tier.id);
    });
    tierButtons.set(tier.id, row);
    list.append(row);
  }

  const videoSection = document.createElement('div');
  videoSection.className = 'tempo-quality-video-section';
  videoSection.hidden = true;
  const videoHeading = document.createElement('div');
  videoHeading.className = 'tempo-quality-subheading';
  videoHeading.textContent = copy.videoTitle;
  const videoChips = document.createElement('div');
  videoChips.className = 'tempo-quality-video-chips';
  videoSection.append(videoHeading, videoChips);

  const footer = document.createElement('div');
  footer.className = 'tempo-quality-footer';
  const telemetryLine = document.createElement('span');
  telemetryLine.className = 'tempo-quality-telemetry';
  const noteLine = document.createElement('span');
  noteLine.className = 'tempo-quality-note';
  noteLine.textContent = copy.premiumNote;
  footer.append(telemetryLine, noteLine);

  popover.append(header, list, videoSection, footer);
  document.body.append(popover);

  let isOpen = false;
  let pollTimer: number | undefined;
  let syncFrame: number | null = null;
  let lastRenderedVideoKey = '';
  let cachedMp: MoviePlayerApi | null = null;
  let cachedPlayer: HTMLElement | null = null;
  let lastBtnHidden: boolean | null = null;
  let lastBtnTier = '';
  let lastBtnRate = '';
  let lastBtnRateHidden: boolean | null = null;
  let lastBtnTitle = '';
  let lastBtnPref = '';

  function getMoviePlayer(): MoviePlayerApi | null {
    if (cachedMp?.isConnected) return cachedMp;
    cachedMp = document.querySelector<MoviePlayerApi>('#movie_player');
    return cachedMp;
  }

  function getYtPlayer(): HTMLElement | null {
    if (cachedPlayer?.isConnected) return cachedPlayer;
    cachedPlayer = document.querySelector<HTMLElement>('ytmusic-player');
    return cachedPlayer;
  }

  function readStreamInfo(includeVideoOptions: boolean) {
    const mp = getMoviePlayer();
    const player = getYtPlayer();
    const resp = mp?.getPlayerResponse?.();
    const videoId = resp?.videoDetails?.videoId;
    const hasTrack = Boolean(player?.hasAttribute('playable') || videoId);

    const stats = mp?.getStatsForNerds?.();
    const { itag, codecHint } = parseAudioItagFromCodecs(stats?.codecs);
    const loudness = parseLoudness(stats?.volume);
    const adaptiveFormats = resp?.streamingData?.adaptiveFormats;
    let activeFormat: AdaptiveFormat | undefined;
    let hasHighTier = false;
    if (Array.isArray(adaptiveFormats)) {
      for (const f of adaptiveFormats) {
        if (!f?.mimeType?.startsWith('audio/')) continue;
        if (itag !== null && f.itag === itag) activeFormat = f;
        if (!hasHighTier && classifyFormatTier(f) === 'high') hasHighTier = true;
      }
    }
    const known = itag !== null ? KNOWN_AUDIO_ITAGS[itag] : undefined;

    let codec = codecHint ?? known?.codec ?? null;
    if (activeFormat?.mimeType) {
      codec = parseCodecLabel(activeFormat.mimeType);
    }

    const rawBitrate =
      activeFormat?.averageBitrate || activeFormat?.bitrate || 0;
    const kbps =
      rawBitrate > 0 ? Math.round(rawBitrate / 1000) : (known?.kbps ?? 0);

    let sampleRateKhz = known?.sampleRateKhz ?? null;
    if (activeFormat?.audioSampleRate) {
      const hz = Number(activeFormat.audioSampleRate);
      if (Number.isFinite(hz) && hz > 0) {
        sampleRateKhz =
          hz % 1000 === 0 ? String(hz / 1000) : (hz / 1000).toFixed(1);
      }
    }

    const activeTier: AudioQualityPreference = activeFormat
      ? classifyFormatTier(activeFormat)
      : (known?.tier ?? activePreference);

    const availVideoData = includeVideoOptions
      ? (mp?.getAvailableQualityData?.() ?? []).filter(
          (q) => q.quality && q.quality !== 'auto' && q.isPlayable !== false,
        )
      : [];
    const currentVideoQuality = includeVideoOptions
      ? mp?.getPlaybackQuality?.() || 'auto'
      : 'auto';
    const currentVideoLabel = includeVideoOptions
      ? mp?.getPlaybackQualityLabel?.() || ''
      : '';

    return {
      mp,
      videoId,
      hasTrack,
      itag,
      codec,
      kbps,
      sampleRateKhz,
      loudness,
      activeTier,
      hasHighTier,
      availVideoData,
      currentVideoQuality,
      currentVideoLabel,
    };
  }

  function applyAudioTier(nextTier: AudioQualityPreference) {
    const info = readStreamInfo(isOpen);
    const changed = nextTier !== activePreference;
    persistPreference(nextTier);

    const settingCode =
      nextTier === 'high' ? 2 : nextTier === 'normal' ? 1 : 0;
    try {
      info.mp?.setUserAudioQualitySetting?.(settingCode);
    } catch {
      // Ignore if player API does not accept it.
    }

    // Reload the current song seamlessly at its exact timestamp when the active
    // stream tier differs so the selected audio quality takes effect immediately.
    if (
      changed &&
      info.mp?.loadVideoById &&
      info.videoId &&
      info.activeTier !== nextTier
    ) {
      const currentTime = Math.max(0, info.mp.getCurrentTime?.() ?? 0);
      const wasPaused = info.mp.getPlayerState?.() === 2;
      try {
        info.mp.loadVideoById({
          videoId: info.videoId,
          startSeconds: currentTime,
        });
        if (wasPaused) {
          window.setTimeout(() => info.mp?.pauseVideo?.(), 260);
        }
      } catch {
        // Fallback: next track will automatically use the new preference.
      }
    }

    syncUi();
  }

  function positionPopover() {
    if (!isOpen || !btn.isConnected) return;
    const rect = btn.getBoundingClientRect();
    const barRect = getActiveBar()?.getBoundingClientRect();
    const popWidth = popover.offsetWidth || 282;
    const margin = 12;
    const desiredLeft = rect.left + (rect.width / 2) - (popWidth / 2);
    const clampedLeft = Math.max(
      margin,
      Math.min(window.innerWidth - popWidth - margin, desiredLeft),
    );
    const anchorTop = barRect ? Math.min(rect.top, barRect.top) : rect.top;
    const bottomOffset = Math.max(
      84,
      window.innerHeight - anchorTop + 10,
    );
    popover.style.left = `${Math.round(clampedLeft)}px`;
    popover.style.bottom = `${Math.round(bottomOffset)}px`;
  }

  function setOpen(next: boolean) {
    if (next === isOpen) return;
    isOpen = next;
    btn.setAttribute('aria-expanded', String(next));
    btn.toggleAttribute('data-open', next);
    popover.hidden = !next;
    if (next) {
      syncUi();
      positionPopover();
      popover.setAttribute('data-open', 'true');
      if (pollTimer !== undefined) clearInterval(pollTimer);
      pollTimer = window.setInterval(syncUi, 1000);
    } else {
      popover.removeAttribute('data-open');
      if (pollTimer !== undefined) {
        clearInterval(pollTimer);
        pollTimer = undefined;
      }
    }
  }

  function renderVideoChips(
    mp: MoviePlayerApi | null,
    availVideoData: QualityDataEntry[],
    currentVideoQuality: string,
  ) {
    const showVideo = availVideoData.length > 0;
    videoSection.hidden = !showVideo;
    if (!showVideo) {
      lastRenderedVideoKey = '';
      return;
    }

    const key =
      currentVideoQuality +
      '|' +
      availVideoData.map((d) => `${d.quality}:${d.qualityLabel}`).join(',');
    if (key === lastRenderedVideoKey) return;
    lastRenderedVideoKey = key;

    const options: Array<{ id: string; label: string }> = [
      { id: 'auto', label: copy.auto },
      ...availVideoData.map((d) => ({
        id: d.quality!,
        label: d.qualityLabel || d.quality!,
      })),
    ];

    const nodes = options.map((opt) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'tempo-quality-video-chip';
      chip.textContent = opt.label;
      const isSelected = currentVideoQuality === opt.id;
      chip.setAttribute('aria-pressed', String(isSelected));
      chip.addEventListener('click', (event) => {
        event.stopPropagation();
        try {
          if (opt.id === 'auto') {
            mp?.setPlaybackQualityRange?.('tiny', 'hd2160');
            mp?.setPlaybackQuality?.('auto');
          } else {
            mp?.setPlaybackQualityRange?.(opt.id, opt.id);
            mp?.setPlaybackQuality?.(opt.id);
          }
        } catch {
          // Ignore player API errors.
        }
        window.setTimeout(syncUi, 220);
      });
      return chip;
    });

    videoChips.replaceChildren(...nodes);
  }

  function ensureMounted() {
    const bar = getActiveBar();
    if (!bar) {
      if (btn.isConnected) btn.remove();
      if (isOpen) setOpen(false);
      return;
    }

    if (bar.tagName === 'YTMUSIC-MINIPLAYER') {
      const container = bar.querySelector<HTMLElement>(
        ':scope > .ytMusicMiniPlayerRightSection',
      );
      if (!container) return;
      const avToggle = container.querySelector<HTMLElement>(
        ':scope > .tempo-av-toggle',
      );
      if (avToggle) {
        if (
          btn.parentElement !== container ||
          btn.previousElementSibling !== avToggle
        ) {
          avToggle.insertAdjacentElement('afterend', btn);
        }
      } else if (btn.parentElement !== container) {
        container.prepend(btn);
      }
      return;
    }

    const container = bar.querySelector<HTMLElement>(':scope > .right-controls');
    if (!container) return;
    const avToggle = container.querySelector<HTMLElement>(
      ':scope > .tempo-av-toggle',
    );
    if (avToggle) {
      if (
        btn.parentElement !== container ||
        btn.nextElementSibling !== avToggle
      ) {
        container.insertBefore(btn, avToggle);
      }
    } else if (btn.parentElement !== container) {
      container.prepend(btn);
    }
  }

  let observedContainer: HTMLElement | null = null;
  let observedLayout: HTMLElement | null = null;
  let mountObserver: MutationObserver | undefined;
  let observedDeep = false;

  function updateMountObserver() {
    const layout = document.querySelector<HTMLElement>('ytmusic-app-layout');
    const container = btn.isConnected ? btn.parentElement : null;
    const wantDeep = !container;
    if (
      mountObserver &&
      observedDeep === wantDeep &&
      observedLayout === layout &&
      observedContainer === container
    ) {
      return;
    }
    mountObserver?.disconnect();
    observedLayout = layout;
    observedContainer = container;
    observedDeep = wantDeep;
    mountObserver = new MutationObserver(() => {
      if (btn.isConnected) {
        ensureMounted();
      } else {
        scheduleSync();
      }
    });
    if (wantDeep) {
      mountObserver.observe(layout ?? document.body, { childList: true, subtree: true });
    } else {
      if (layout) mountObserver.observe(layout, { childList: true, subtree: false });
      mountObserver.observe(container, { childList: true, subtree: false });
    }
  }

  function syncUi() {
    syncFrame = null;
    ensureMounted();
    updateMountObserver();

    const info = readStreamInfo(isOpen);
    const nextHidden = !info.hasTrack;
    if (lastBtnHidden !== nextHidden) {
      lastBtnHidden = nextHidden;
      btn.hidden = nextHidden;
    }
    if (!info.hasTrack && isOpen) {
      setOpen(false);
    }

    const tierBadge =
      activePreference === 'low'
        ? 'LQ'
        : activePreference === 'normal'
          ? 'SD'
          : info.kbps >= 200
            ? 'HD'
            : 'HQ';

    if (lastBtnPref !== activePreference) {
      lastBtnPref = activePreference;
      btn.dataset.tier = activePreference;
    }
    if (lastBtnTier !== tierBadge) {
      lastBtnTier = tierBadge;
      btnTier.textContent = tierBadge;
    }
    const nextRate = info.kbps > 0 ? `${info.kbps}k` : '';
    if (lastBtnRate !== nextRate) {
      lastBtnRate = nextRate;
      btnRate.textContent = nextRate;
    }
    const nextRateHidden = info.kbps <= 0;
    if (lastBtnRateHidden !== nextRateHidden) {
      lastBtnRateHidden = nextRateHidden;
      btnRate.hidden = nextRateHidden;
    }

    const streamSummaryParts: string[] = [];
    if (info.codec) streamSummaryParts.push(info.codec);
    if (info.kbps > 0) streamSummaryParts.push(`${info.kbps} kbps`);
    if (info.sampleRateKhz) streamSummaryParts.push(`${info.sampleRateKhz} kHz`);
    if (info.loudness) streamSummaryParts.push(info.loudness);
    const streamSummary = streamSummaryParts.join(' · ');

    const nextTitle = streamSummary
      ? `${copy.title}: ${streamSummary}`
      : copy.tooltip;
    if (lastBtnTitle !== nextTitle) {
      lastBtnTitle = nextTitle;
      btn.title = nextTitle;
    }

    if (!isOpen) return;

    const nextLiveBadge =
      info.codec && info.kbps > 0
        ? `${info.codec} ${info.kbps}k`
        : tierBadge;
    if (liveBadge.textContent !== nextLiveBadge) {
      liveBadge.textContent = nextLiveBadge;
    }

    for (const [tierId, row] of tierButtons.entries()) {
      const pressed = String(tierId === activePreference);
      if (row.getAttribute('aria-pressed') !== pressed) {
        row.setAttribute('aria-pressed', pressed);
      }
    }

    renderVideoChips(
      info.mp,
      info.availVideoData,
      info.currentVideoQuality,
    );

    const nextTelemetry = streamSummary
      ? `${copy.activePrefix} ${streamSummary}`
      : copy.waiting;
    if (telemetryLine.textContent !== nextTelemetry) {
      telemetryLine.textContent = nextTelemetry;
    }
    const nextNoteHidden = info.hasHighTier || activePreference !== 'high';
    if (noteLine.hidden !== nextNoteHidden) {
      noteLine.hidden = nextNoteHidden;
    }
    positionPopover();
  }

  const scheduleSync = () => {
    if (syncFrame !== null || document.hidden) return;
    syncFrame = requestAnimationFrame(syncUi);
  };

  btn.addEventListener('click', (event) => {
    event.stopPropagation();
    setOpen(!isOpen);
  });

  popover.addEventListener('click', (event) => {
    event.stopPropagation();
  });

  document.addEventListener(
    'pointerdown',
    (event) => {
      if (!isOpen) return;
      const target = event.target as Node | null;
      if (target && (popover.contains(target) || btn.contains(target))) return;
      setOpen(false);
    },
    true,
  );

  window.addEventListener(
    'keydown',
    (event) => {
      if (isOpen && event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        btn.focus();
      }
    },
    true,
  );

  window.addEventListener('resize', () => {
    if (isOpen) positionPopover();
  }, { passive: true });

  for (const evt of ['playing', 'loadedmetadata', 'durationchange'] as const) {
    document.addEventListener(
      evt,
      (e) => {
        if (e.target instanceof HTMLVideoElement) {
          scheduleSync();
          // Stats for nerds settle ~350ms after metadata load.
          window.setTimeout(scheduleSync, 400);
        }
      },
      { capture: true, passive: true },
    );
  }
  document.addEventListener('videodatachange', scheduleSync, { passive: true });
  window.addEventListener('yt-navigate-finish', scheduleSync, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) scheduleSync();
  });

  syncUi();
}
