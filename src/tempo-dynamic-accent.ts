interface AccentPalette {
  accent: string;
  accentRgb: string;
  pillTop: string;
  pillBottom: string;
  pillBorder: string;
  pillGlow: string;
  guideSelected: string;
  guideSelectedEdge: string;
  playerBarGlow: string;
  searchBorder: string;
  searchGlow: string;
}

const ACCENT_VARS = [
  '--tempo-accent',
  '--tempo-accent-rgb',
  '--tempo-pill-top',
  '--tempo-pill-bottom',
  '--tempo-pill-border',
  '--tempo-pill-glow',
  '--tempo-guide-selected',
  '--tempo-guide-selected-edge',
  '--tempo-player-bar-glow',
  '--tempo-search-border',
  '--tempo-search-glow',
] as const;

const MAX_CACHE = 32;
const SAMPLE_SIZE = 24;
const BUCKETS = 18;

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) h = (((gn - bn) / d) + (gn < bn ? 6 : 0)) * 60;
  else if (max === gn) h = (((bn - rn) / d) + 2) * 60;
  else h = (((rn - gn) / d) + 4) * 60;
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs((2 * l) - 1)) * s;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r1: number;
  let g1: number;
  let b1: number;
  if (hp < 1) [r1, g1, b1] = [c, x, 0];
  else if (hp < 2) [r1, g1, b1] = [x, c, 0];
  else if (hp < 3) [r1, g1, b1] = [0, c, x];
  else if (hp < 4) [r1, g1, b1] = [0, x, c];
  else if (hp < 5) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  const m = l - (c / 2);
  return [
    Math.round((r1 + m) * 255),
    Math.round((g1 + m) * 255),
    Math.round((b1 + m) * 255),
  ];
}

function buildPaletteFromHue(hue: number): AccentPalette {
  const h = Math.round(((hue % 360) + 360) % 360);
  // Slightly soften yellow-green luminance so text & icons stay crisp on dark backgrounds.
  const isBrightBand = h >= 42 && h <= 165;
  const accentL = isBrightBand ? 62 : 67;
  const [ar, ag, ab] = hslToRgb(h, 0.86, accentL / 100);
  return {
    accent: `hsl(${h} 86% ${accentL}%)`,
    accentRgb: `${ar}, ${ag}, ${ab}`,
    pillTop: `hsl(${h} 36% 31%)`,
    pillBottom: `hsl(${h} 28% 19%)`,
    pillBorder: `hsla(${h}, 86%, ${accentL + 6}%, 0.48)`,
    pillGlow: `hsla(${h}, 86%, ${accentL}%, 0.18)`,
    guideSelected: `hsl(${h} 25% 19%)`,
    guideSelectedEdge: `hsl(${h} 34% 31%)`,
    playerBarGlow: `hsla(${h}, 40%, 33%, 0.78)`,
    searchBorder: `hsl(${h} 54% ${accentL - 2}%)`,
    searchGlow: `hsla(${h}, 86%, ${accentL}%, 0.18)`,
  };
}

function toSmallThumbUrl(src: string): string {
  // Resize lh3/ytimg URLs down to 64x64 so color sampling downloads ~2 KB instead of full artwork.
  if (src.includes('googleusercontent.com')) {
    return src.replace(/=w\d+-h\d+[^&]*/i, '=w64-h64-l90-rj');
  }
  return src;
}

function extractHueFromImage(
  img: HTMLImageElement,
  ctx: CanvasRenderingContext2D,
): number | null {
  ctx.clearRect(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
  ctx.drawImage(img, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
  const { data } = ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);

  const weights = new Float64Array(BUCKETS);
  const sinSum = new Float64Array(BUCKETS);
  const cosSum = new Float64Array(BUCKETS);
  let totalWeight = 0;

  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a < 140) continue;
    const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
    if (s < 0.16 || l < 0.12 || l > 0.88) continue;

    // Favor rich mid-tone colors over muddy darks or washed-out highlights.
    const lightWeight = Math.max(0.15, 1 - (Math.abs(l - 0.52) * 1.6));
    const w = s * s * lightWeight;
    const bucket = Math.floor((h / 360) * BUCKETS) % BUCKETS;
    const rad = (h * Math.PI) / 180;
    weights[bucket] += w;
    sinSum[bucket] += Math.sin(rad) * w;
    cosSum[bucket] += Math.cos(rad) * w;
    totalWeight += w;
  }

  // Monochrome / grayscale cover: fall back to classic Tempo rose.
  if (totalWeight < 2.2) return null;

  let bestBucket = 0;
  let bestScore = -1;
  for (let b = 0; b < BUCKETS; b++) {
    // Include half of adjacent buckets so colors near a bucket boundary don't split.
    const prev = (b + BUCKETS - 1) % BUCKETS;
    const next = (b + 1) % BUCKETS;
    const score = weights[b] + (0.35 * (weights[prev] + weights[next]));
    if (score > bestScore) {
      bestScore = score;
      bestBucket = b;
    }
  }

  if (weights[bestBucket] <= 0) return null;
  const meanRad = Math.atan2(sinSum[bestBucket], cosSum[bestBucket]);
  const meanHue = (((meanRad * 180) / Math.PI) + 360) % 360;
  return meanHue;
}

export function mountTempoDynamicAccent() {
  let enabled = window.mainConfig.get('options.dynamicAccent') !== false;
  let lastThumbSrc = '';
  let sampleSeq = 0;
  let syncFrame: number | null = null;
  const cache = new Map<string, AccentPalette | null>();

  const canvas = document.createElement('canvas');
  canvas.width = SAMPLE_SIZE;
  canvas.height = SAMPLE_SIZE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  let lastAppliedAccent = '';

  const clearPalette = () => {
    if (!lastAppliedAccent && !document.documentElement.hasAttribute('data-tempo-dynamic-accent')) {
      return;
    }
    lastAppliedAccent = '';
    const style = document.documentElement.style;
    for (const prop of ACCENT_VARS) {
      style.removeProperty(prop);
    }
    document.documentElement.removeAttribute('data-tempo-dynamic-accent');
  };

  const applyPalette = (palette: AccentPalette | null) => {
    if (!enabled || !palette) {
      clearPalette();
      return;
    }
    if (palette.accent === lastAppliedAccent) return;
    lastAppliedAccent = palette.accent;
    const style = document.documentElement.style;
    style.setProperty('--tempo-accent', palette.accent);
    style.setProperty('--tempo-accent-rgb', palette.accentRgb);
    style.setProperty('--tempo-pill-top', palette.pillTop);
    style.setProperty('--tempo-pill-bottom', palette.pillBottom);
    style.setProperty('--tempo-pill-border', palette.pillBorder);
    style.setProperty('--tempo-pill-glow', palette.pillGlow);
    style.setProperty('--tempo-guide-selected', palette.guideSelected);
    style.setProperty('--tempo-guide-selected-edge', palette.guideSelectedEdge);
    style.setProperty('--tempo-player-bar-glow', palette.playerBarGlow);
    style.setProperty('--tempo-search-border', palette.searchBorder);
    style.setProperty('--tempo-search-glow', palette.searchGlow);
    document.documentElement.setAttribute('data-tempo-dynamic-accent', 'true');
  };

  const getCurrentThumbSrc = (): string => {
    const candidates = [
      'ytmusic-player-bar .thumbnail-image-wrapper > img',
      'ytmusic-miniplayer .ytmusicTrackInfoThumbnail',
      '#song-image img',
    ];
    for (const sel of candidates) {
      const img = document.querySelector<HTMLImageElement>(sel);
      const src = img?.currentSrc || img?.getAttribute('src') || '';
      if (src && !src.startsWith('data:')) {
        return src;
      }
    }
    return '';
  };

  const cacheSet = (key: string, value: AccentPalette | null) => {
    if (cache.size >= MAX_CACHE) {
      const firstKey = cache.keys().next().value;
      if (firstKey !== undefined) cache.delete(firstKey);
    }
    cache.set(key, value);
  };

  const sampleArtwork = (force = false) => {
    syncFrame = null;
    if (!enabled || !ctx) {
      clearPalette();
      return;
    }

    const rawSrc = getCurrentThumbSrc();
    if (!rawSrc) return;
    const smallSrc = toSmallThumbUrl(rawSrc);
    if (!force && smallSrc === lastThumbSrc) return;
    lastThumbSrc = smallSrc;

    if (cache.has(smallSrc)) {
      applyPalette(cache.get(smallSrc) ?? null);
      return;
    }

    const seq = ++sampleSeq;
    const loader = new Image();
    loader.crossOrigin = 'anonymous';
    loader.decoding = 'async';
    loader.onload = () => {
      if (seq !== sampleSeq || !enabled) return;
      try {
        const hue = extractHueFromImage(loader, ctx);
        const palette = hue !== null ? buildPaletteFromHue(hue) : null;
        cacheSet(smallSrc, palette);
        applyPalette(palette);
      } catch {
        cacheSet(smallSrc, null);
        clearPalette();
      }
    };
    loader.onerror = () => {
      if (seq === sampleSeq) {
        clearPalette();
      }
    };
    loader.src = smallSrc;
  };

  const scheduleSample = (force = false) => {
    if (document.hidden && !force) return;
    if (force) {
      if (syncFrame !== null) {
        cancelAnimationFrame(syncFrame);
        syncFrame = null;
      }
      sampleArtwork(true);
      return;
    }
    if (syncFrame !== null) return;
    syncFrame = requestAnimationFrame(() => sampleArtwork(false));
  };

  window.ipcRenderer.on('tempo:dynamic-accent', (_event, next: unknown) => {
    enabled = Boolean(next);
    if (!enabled) {
      clearPalette();
    } else {
      lastThumbSrc = '';
      scheduleSample(true);
    }
  });

  const observer = new MutationObserver(() => {
    if (enabled) scheduleSample(false);
  });

  let observedBar: Element | null = null;
  const discoveryObserver = new MutationObserver(() => {
    if (observedBar?.isConnected) return;
    ensureObserved();
  });

  const ensureObserved = () => {
    const bar = document.querySelector(
      'ytmusic-player-bar, ytmusic-miniplayer',
    );
    if (bar && bar !== observedBar) {
      observedBar = bar;
      observer.observe(bar, {
        subtree: true,
        attributes: true,
        attributeFilter: ['src'],
      });
      discoveryObserver.disconnect();
      const layout = document.querySelector('ytmusic-app-layout');
      if (layout) {
        discoveryObserver.observe(layout, { childList: true, subtree: false });
      }
      scheduleSample(false);
    }
  };

  discoveryObserver.observe(document.body, { childList: true, subtree: true });

  document.addEventListener('peard:src-changed', () => scheduleSample(false), true);
  document.addEventListener('videodatachange', () => scheduleSample(false));
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && enabled) scheduleSample(false);
  });

  ensureObserved();
  scheduleSample(true);
}
