interface PaperSliderElement extends HTMLElement {
  value?: number;
  immediateValue?: number;
  noink?: boolean;
}

interface MoviePlayerApi extends HTMLElement {
  getCurrentTime?: () => number;
  getDuration?: () => number;
  getPlayerState?: () => number;
}

interface VolumeControls {
  host: HTMLElement | null;
  slider: PaperSliderElement | HTMLInputElement | null;
  track: HTMLElement | null;
  muteBtn: HTMLElement | null;
  isRange: boolean;
}

interface AttachedBar {
  root: HTMLElement;
  layout: HTMLElement | null;
  time: HTMLElement;
  progress: PaperSliderElement | HTMLInputElement;
  styleTarget: HTMLElement;
  trackContainer: HTMLElement;
  progressContainer: HTMLElement | null;
  primaryProgress: HTMLElement | null;
  isRangeInput: boolean;
}

interface ScrubState {
  pointerId: number;
  offsetPx: number;
  ratio: number;
  startValue: number;
  moved: boolean;
}

const VALID_TIMESTAMP_RE = /^\d+(?::\d{2}){1,2}$/;

function formatSeconds(seconds: number) {
  const wholeSeconds = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(wholeSeconds / 60);
  const remainder = String(wholeSeconds % 60).padStart(2, '0');
  return minutes < 60
    ? `${minutes}:${remainder}`
    : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${remainder}`;
}

function resolveBar(): AttachedBar | undefined {
  const layout = document.querySelector<HTMLElement>('ytmusic-app-layout');
  const classic = layout?.querySelector<HTMLElement>(':scope > ytmusic-player-bar');
  if (classic && classic.querySelector(':scope > .left-controls > .left-controls-buttons')) {
    const time = classic.querySelector<HTMLElement>('.time-info');
    const progress = classic.querySelector<PaperSliderElement>('#progress-bar');
    if (time && progress) {
      return {
        root: classic,
        layout,
        time,
        progress,
        styleTarget: progress,
        trackContainer: progress.querySelector<HTMLElement>('#sliderContainer') ?? progress,
        progressContainer: progress.querySelector<HTMLElement>('#progressContainer'),
        primaryProgress: progress.querySelector<HTMLElement>('#primaryProgress'),
        isRangeInput: false,
      };
    }
  }

  const mini = layout?.querySelector<HTMLElement>(':scope > ytmusic-miniplayer');
  if (mini && mini.querySelector(':scope > .ytMusicMiniPlayerMiddleSection')) {
    const time = mini.querySelector<HTMLElement>('.ytMusicMiniPlayerTimeInfo');
    const progress = mini.querySelector<HTMLInputElement>('input.ytMusicMiniPlayerProgressBar');
    if (time && progress) {
      return {
        root: mini,
        layout,
        time,
        progress,
        styleTarget: progress.parentElement ?? progress,
        trackContainer: progress,
        progressContainer: null,
        primaryProgress: null,
        isRangeInput: true,
      };
    }
  }

  return undefined;
}

function readRange(bar: AttachedBar | undefined) {
  if (!bar) return { min: 0, max: 0, value: NaN };
  if (bar.isRangeInput) {
    const input = bar.progress as HTMLInputElement;
    const min = Number(input.min || 0);
    const max = Number(input.max || 0);
    const value = input.value === '' ? NaN : Number(input.value);
    return { min, max, value };
  }
  const min = Number(bar.progress.getAttribute('aria-valuemin') ?? 0);
  const max = Number(bar.progress.getAttribute('aria-valuemax') ?? 0);
  const rawValue = bar.progress.getAttribute('aria-valuenow');
  const value = rawValue === null ? NaN : Number(rawValue);
  return { min, max, value };
}

function commitSeek(bar: AttachedBar, target: number) {
  if (bar.isRangeInput) {
    const input = bar.progress as HTMLInputElement;
    input.value = String(target);
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    return;
  }
  const slider = bar.progress as PaperSliderElement;
  slider.immediateValue = target;
  slider.value = target;
  slider.setAttribute('aria-valuenow', String(target));
  slider.dispatchEvent(new CustomEvent('change', { bubbles: true, composed: true }));
}

function isInteractionBlocked(bar: AttachedBar) {
  return (
    bar.progress.getAttribute('aria-disabled') === 'true' ||
    bar.progress.hasAttribute('disabled') ||
    bar.root.hasAttribute('player-fullscreened') ||
    bar.root.parentElement?.hasAttribute('player-fullscreened') ||
    Boolean(bar.layout?.classList.contains('pip'))
  );
}

export function mountTempoPlayerBar() {
  let currentBar: AttachedBar | undefined;
  let scrubController: AbortController | undefined;
  let scrubState: ScrubState | undefined;
  let suppressNextClick = false;
  let suppressClickTimer: number | undefined;
  let seekGlideTimer: number | undefined;
  let smoothFrame: number | null = null;
  let timeSyncFrame: number | null = null;
  let trackCheckFrame: number | null = null;
  let hoverFrame: number | null = null;
  let scrubFrame: number | null = null;
  let trackEnterFrame: number | null = null;
  let pendingHoverX = 0;
  let pendingScrubX = 0;

  // Cached values to avoid redundant style/DOM mutations
  let lastPaintedRatio = -1;
  let lastHoverRatio = -1;
  let lastElapsedText = '';
  let lastDurationText = '';
  let lastTooltipText = '0:00';
  let lastVolPct = -1;
  let lastVolText = '100%';
  let isHovering = false;
  let isScrubbing = false;
  let lastRangeValue = NaN;
  let lastRangeMax = NaN;
  let lastRangeUpdatedAt = 0;
  let lastTrackKey = '';
  let lastTrackDirection: 'next' | 'prev' = 'next';
  let trackAnimTimer: number | undefined;
  let volumeTooltipTimer: number | undefined;
  let volumeSyncObserver: MutationObserver | undefined;
  let trackResizeObserver: ResizeObserver | undefined;
  let volResizeObserver: ResizeObserver | undefined;
  let lastPlayingAttr: boolean | null = null;

  // Cached geometry (eliminates getBoundingClientRect / getComputedStyle on pointermove)
  let cachedTrackLeft = 0;
  let cachedTrackRight = 0;
  let cachedTrackWidth = 0;
  let cachedIsRtl = false;
  let cachedVolWidth = 0;

  // Cached DOM nodes (validated via .isConnected)
  let cachedMoviePlayer: MoviePlayerApi | null = null;
  let cachedMainVideo: HTMLVideoElement | null = null;
  let cachedTitleEl: HTMLElement | null = null;
  let cachedSubtitleEl: HTMLElement | null = null;
  let cachedThumbEl: HTMLImageElement | null = null;
  let cachedVolControls: VolumeControls | null = null;

  const elapsed = document.createElement('span');
  const duration = document.createElement('span');
  const tooltip = document.createElement('span');
  const volumeTooltip = document.createElement('span');
  const progressKnob = document.createElement('span');
  const queueEq = document.createElement('span');
  const elapsedText = document.createTextNode('');
  const durationText = document.createTextNode('');
  const tooltipText = document.createTextNode('0:00');
  const volumeTooltipText = document.createTextNode('100%');
  elapsed.className = 'tempo-player-elapsed';
  duration.className = 'tempo-player-duration';
  tooltip.className = 'tempo-progress-tooltip';
  volumeTooltip.className = 'tempo-volume-tooltip';
  progressKnob.className = 'tempo-progress-knob';
  queueEq.className = 'tempo-queue-eq';
  elapsed.setAttribute('aria-hidden', 'true');
  duration.setAttribute('aria-hidden', 'true');
  tooltip.setAttribute('aria-hidden', 'true');
  volumeTooltip.setAttribute('aria-hidden', 'true');
  progressKnob.setAttribute('aria-hidden', 'true');
  queueEq.setAttribute('aria-hidden', 'true');
  elapsed.append(elapsedText);
  duration.append(durationText);
  tooltip.append(tooltipText);
  volumeTooltip.append(volumeTooltipText);
  for (let i = 0; i < 3; i++) {
    queueEq.append(document.createElement('i'));
  }

  const czech = /^cs\b/.test(
    window.mainConfig?.get?.('options.language') ?? document.documentElement.lang,
  );
  const mutedLabel = czech ? 'Ztlumeno' : 'Muted';

  function getMainVideo(): HTMLVideoElement | null {
    if (cachedMainVideo?.isConnected) return cachedMainVideo;
    cachedMainVideo = document.querySelector<HTMLVideoElement>(
      '#movie_player video.html5-main-video, ytmusic-player video, video',
    );
    return cachedMainVideo;
  }

  function getMoviePlayer(): MoviePlayerApi | null {
    if (cachedMoviePlayer?.isConnected && typeof cachedMoviePlayer.getCurrentTime === 'function') {
      return cachedMoviePlayer;
    }
    const mp = document.querySelector<MoviePlayerApi>('#movie_player');
    if (mp && typeof mp.getCurrentTime === 'function' && typeof mp.getDuration === 'function') {
      cachedMoviePlayer = mp;
      return mp;
    }
    const ytPlayer = document.querySelector<HTMLElement & { playerApi?: MoviePlayerApi }>(
      'ytmusic-player',
    );
    if (ytPlayer?.playerApi && typeof ytPlayer.playerApi.getCurrentTime === 'function') {
      cachedMoviePlayer = ytPlayer.playerApi;
      return ytPlayer.playerApi;
    }
    cachedMoviePlayer = null;
    return null;
  }

  function isActivelyPlaying(mpOverride?: MoviePlayerApi | null): boolean {
    const mp = mpOverride !== undefined ? mpOverride : getMoviePlayer();
    if (mp?.getPlayerState) {
      const state = mp.getPlayerState();
      // YouTube PlayerState.PLAYING === 1
      if (state === 1) return true;
      if (state === 2 || state === 0 || state === 5) return false;
    }
    const video = getMainVideo();
    return Boolean(video && !video.paused && !video.ended);
  }

  function syncPlayingState() {
    const isPlaying = isActivelyPlaying();
    if (lastPlayingAttr !== isPlaying) {
      lastPlayingAttr = isPlaying;
      if (isPlaying) {
        document.documentElement.setAttribute('data-tempo-playing', 'true');
      } else {
        document.documentElement.removeAttribute('data-tempo-playing');
      }
    }
  }

  function syncQueueEq() {
    const selectedItem = document.querySelector<HTMLElement>(
      'ytmusic-player-page #side-panel ytmusic-player-queue-item[selected]',
    );
    const host = selectedItem?.querySelector<HTMLElement>('.left-items');
    if (!host) {
      if (queueEq.isConnected) queueEq.remove();
      return;
    }
    if (queueEq.parentElement !== host) {
      host.append(queueEq);
    }
  }

  function measureTrackGeometry(bar: AttachedBar) {
    const rect = bar.trackContainer.getBoundingClientRect();
    cachedTrackLeft = rect.left;
    cachedTrackRight = rect.right;
    if (rect.width > 0 && Math.abs(rect.width - cachedTrackWidth) >= 0.5) {
      cachedTrackWidth = rect.width;
      bar.styleTarget.style.setProperty('--tempo-track-w', `${rect.width.toFixed(2)}px`);
    } else if (rect.width > 0) {
      cachedTrackWidth = rect.width;
    }
    cachedIsRtl = getComputedStyle(bar.progress).direction === 'rtl';
  }

  function measureVolumeGeometry(vol: VolumeControls) {
    if (!vol.host || !vol.track) return;
    const width = vol.track.getBoundingClientRect().width;
    if (width > 0 && Math.abs(width - cachedVolWidth) >= 0.5) {
      cachedVolWidth = width;
      vol.host.style.setProperty('--tempo-vol-w', `${width.toFixed(2)}px`);
    }
  }

  let cachedThumbWrapEl: HTMLElement | null = null;
  let boundThumbImg: HTMLImageElement | null = null;

  function formatSafeCssUrl(src: string): string | null {
    if (!/^https?:\/\/[^\s"'()\\<>]+$/i.test(src)) return null;
    return `url("${src}")`;
  }

  function syncThumbImageState(bar: AttachedBar) {
    if (!cachedThumbWrapEl?.isConnected) {
      cachedThumbWrapEl = bar.root.querySelector<HTMLElement>(
        '.thumbnail-image-wrapper, .ytmusicTrackInfoThumbnailWrapper',
      );
    }
    if (!cachedThumbEl?.isConnected) {
      cachedThumbEl = bar.root.querySelector<HTMLImageElement>(
        '.thumbnail-image-wrapper > img, .ytmusicTrackInfoThumbnail',
      );
    }
    const img = cachedThumbEl;
    if (!img) return;
    if (boundThumbImg !== img) {
      boundThumbImg = img;
      const onImgState = () => {
        if (currentBar) syncThumbImageState(currentBar);
      };
      img.addEventListener('load', onImgState, { passive: true });
      img.addEventListener('error', onImgState, { passive: true });
    }
    const rawSrc = img.getAttribute('src') ?? '';
    const isLoaded = Boolean(
      rawSrc &&
      !rawSrc.startsWith('data:image/gif') &&
      img.complete &&
      img.naturalWidth > 0,
    );
    if (isLoaded) {
      img.removeAttribute('data-tempo-img-empty');
      const cssUrl = formatSafeCssUrl(img.currentSrc || rawSrc);
      if (cssUrl && cachedThumbWrapEl) {
        cachedThumbWrapEl.style.setProperty('--tempo-bar-fallback-art', cssUrl);
      }
    } else {
      img.setAttribute('data-tempo-img-empty', 'true');
      if (rawSrc && !rawSrc.startsWith('data:image/gif') && typeof img.decode === 'function') {
        img.decode().then(() => {
          if (currentBar && cachedThumbEl === img && img.complete && img.naturalWidth > 0) {
            syncThumbImageState(currentBar);
          }
        }).catch(() => {});
      }
    }
  }

  function checkTrackTransition(bar: AttachedBar) {
    syncThumbImageState(bar);
    if (!cachedTitleEl?.isConnected) {
      cachedTitleEl = bar.root.querySelector<HTMLElement>(
        '.content-info-wrapper .title, .ytmusicTrackInfoTitle',
      );
    }
    if (!cachedSubtitleEl?.isConnected) {
      cachedSubtitleEl = bar.root.querySelector<HTMLElement>(
        '.content-info-wrapper .subtitle, .ytmusicTrackInfoByline',
      );
    }
    if (!cachedThumbEl?.isConnected) {
      cachedThumbEl = bar.root.querySelector<HTMLImageElement>(
        '.thumbnail-image-wrapper > img, .ytmusicTrackInfoThumbnail',
      );
    }

    const titleText = cachedTitleEl?.textContent?.trim() ?? '';
    const subtitleText = cachedSubtitleEl?.textContent?.trim() ?? '';
    const thumbSrc = cachedThumbEl?.getAttribute('src') ?? '';
    if (!titleText) return;

    const key = `${titleText}|${subtitleText}|${thumbSrc}`;
    if (!lastTrackKey) {
      lastTrackKey = key;
      syncQueueEq();
      return;
    }
    if (key === lastTrackKey) return;
    lastTrackKey = key;

    // Reset smooth progress interpolation immediately on track change so a previous
    // gapless segment can never leave the progress bar stuck near the end.
    lastPaintedRatio = -1;
    lastRangeValue = NaN;
    lastRangeMax = NaN;
    lastRangeUpdatedAt = performance.now();
    updateTime();
    updateProgress();
    syncPlayingState();
    ensureSmoothLoop();

    syncQueueEq();
    window.setTimeout(syncQueueEq, 240);
    window.setTimeout(syncQueueEq, 750);

    const dir = lastTrackDirection;
    lastTrackDirection = 'next';
    if (trackAnimTimer !== undefined) window.clearTimeout(trackAnimTimer);
    if (trackEnterFrame !== null) {
      cancelAnimationFrame(trackEnterFrame);
      trackEnterFrame = null;
    }

    const applyEnter = () => {
      if (currentBar !== bar) return;
      bar.root.setAttribute('data-tempo-track-enter', dir);
      trackAnimTimer = window.setTimeout(() => {
        trackAnimTimer = undefined;
        bar.root.removeAttribute('data-tempo-track-enter');
      }, 420);
    };

    if (bar.root.hasAttribute('data-tempo-track-enter')) {
      bar.root.removeAttribute('data-tempo-track-enter');
      trackEnterFrame = requestAnimationFrame(() => {
        trackEnterFrame = null;
        applyEnter();
      });
    } else {
      applyEnter();
    }
  }

  function resolveVolumeControls(bar: AttachedBar): VolumeControls {
    if (
      cachedVolControls &&
      cachedVolControls.host?.isConnected &&
      cachedVolControls.slider?.isConnected
    ) {
      return cachedVolControls;
    }
    if (bar.isRangeInput) {
      const popup = bar.root.querySelector<HTMLElement>('.ytMusicMiniPlayerVolumePopup');
      const input = popup?.querySelector<HTMLInputElement>('input#slider') ?? null;
      const muteBtn = bar.root.querySelector<HTMLElement>('.ytMusicMiniPlayerMuteButton');
      cachedVolControls = { host: popup, slider: input, track: input, muteBtn, isRange: true };
      return cachedVolControls;
    }
    const slider = bar.root.querySelector<PaperSliderElement>('#volume-slider, .volume-slider');
    const track = slider?.querySelector<HTMLElement>('#sliderContainer') ?? slider;
    const muteBtn = bar.root.querySelector<HTMLElement>('.volume');
    cachedVolControls = { host: slider, slider, track, muteBtn, isRange: false };
    return cachedVolControls;
  }

  function readVolumePercent(bar: AttachedBar): number {
    const { slider, isRange } = resolveVolumeControls(bar);
    if (slider) {
      const raw = isRange
        ? Number((slider as HTMLInputElement).value)
        : Number(slider.getAttribute('aria-valuenow') ?? slider.value ?? NaN);
      if (Number.isFinite(raw)) {
        return Math.max(0, Math.min(100, Math.round(raw)));
      }
    }
    const video = getMainVideo();
    if (video) {
      return video.muted ? 0 : Math.round(video.volume * 100);
    }
    return 100;
  }

  function syncVolumeVisual(bar: AttachedBar, percentOverride?: number) {
    const vol = resolveVolumeControls(bar);
    if (!vol.host || !vol.slider) return;
    const pct = percentOverride ?? readVolumePercent(bar);
    if (pct === lastVolPct) return;
    lastVolPct = pct;

    const ratioStr = (pct / 100).toFixed(4);
    vol.host.style.setProperty('--tempo-vol', ratioStr);
    if (vol.isRange) {
      const shape = vol.host.querySelector<HTMLElement>('slider-shape.ytSliderShapeHost');
      shape?.style.setProperty('--yt-slider-shape-gradient-percent', `${pct}%`);
    }
    const nextText = pct === 0 ? mutedLabel : `${pct} %`;
    if (nextText !== lastVolText) {
      lastVolText = nextText;
      volumeTooltipText.nodeValue = nextText;
    }
  }

  function applyVolumePercent(bar: AttachedBar, nextPct: number) {
    const clamped = Math.max(0, Math.min(100, Math.round(nextPct)));
    const { slider, isRange } = resolveVolumeControls(bar);
    if (slider) {
      if (isRange) {
        const input = slider as HTMLInputElement;
        input.value = String(clamped);
        input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      } else {
        const paper = slider as PaperSliderElement;
        paper.immediateValue = clamped;
        paper.value = clamped;
        paper.setAttribute('aria-valuenow', String(clamped));
        paper.dispatchEvent(new CustomEvent('immediate-value-change', { bubbles: true, composed: true }));
        paper.dispatchEvent(new CustomEvent('value-change', { bubbles: true, composed: true }));
        paper.dispatchEvent(new CustomEvent('change', { bubbles: true, composed: true }));
      }
    }
    syncVolumeVisual(bar, clamped);
  }

  function flashVolumeTooltip(host: HTMLElement, durationMs = 900) {
    if (volumeTooltipTimer !== undefined) window.clearTimeout(volumeTooltipTimer);
    if (!host.hasAttribute('data-tempo-vol-active')) {
      host.setAttribute('data-tempo-vol-active', '');
    }
    volumeTooltipTimer = window.setTimeout(() => {
      volumeTooltipTimer = undefined;
      host.removeAttribute('data-tempo-vol-active');
    }, durationMs);
  }

  const pulseTimers = new WeakMap<HTMLElement, number>();
  function triggerButtonAnim(target: HTMLElement, animName: string, durationMs: number) {
    const prev = pulseTimers.get(target);
    if (prev !== undefined) window.clearTimeout(prev);

    if (target.getAttribute('data-tempo-anim') === animName) {
      // Restart existing CSS keyframe animations directly on the compositor without forcing layout.
      const anims = target.getAnimations?.({ subtree: true }) ?? [];
      for (const anim of anims) {
        anim.currentTime = 0;
        anim.play();
      }
    } else {
      target.setAttribute('data-tempo-anim', animName);
    }

    pulseTimers.set(
      target,
      window.setTimeout(() => {
        pulseTimers.delete(target);
        if (target.getAttribute('data-tempo-anim') === animName) {
          target.removeAttribute('data-tempo-anim');
        }
      }, durationMs),
    );
  }

  function setScrubbing(bar: AttachedBar, active: boolean) {
    if (isScrubbing === active) return;
    isScrubbing = active;
    if (active) {
      bar.progress.setAttribute('data-tempo-scrubbing', '');
      if (bar.styleTarget !== bar.progress) {
        bar.styleTarget.setAttribute('data-tempo-scrubbing', '');
      }
      bar.root.setAttribute('data-tempo-scrubbing', '');
    } else {
      bar.progress.removeAttribute('data-tempo-scrubbing');
      if (bar.styleTarget !== bar.progress) {
        bar.styleTarget.removeAttribute('data-tempo-scrubbing');
      }
      bar.root.removeAttribute('data-tempo-scrubbing');
    }
  }

  function setHovering(bar: AttachedBar, active: boolean) {
    if (isHovering === active) return;
    isHovering = active;
    if (active) {
      bar.progress.setAttribute('data-tempo-hover', '');
      if (bar.styleTarget !== bar.progress) {
        bar.styleTarget.setAttribute('data-tempo-hover', '');
      }
    } else {
      bar.progress.removeAttribute('data-tempo-hover');
      if (bar.styleTarget !== bar.progress) {
        bar.styleTarget.removeAttribute('data-tempo-hover');
      }
    }
  }

  function triggerSeekGlide(bar: AttachedBar) {
    if (seekGlideTimer !== undefined) window.clearTimeout(seekGlideTimer);
    bar.styleTarget.setAttribute('data-tempo-seek-glide', '');
    seekGlideTimer = window.setTimeout(() => {
      seekGlideTimer = undefined;
      bar.styleTarget.removeAttribute('data-tempo-seek-glide');
    }, 220);
  }

  function setElapsedText(text: string) {
    if (text !== lastElapsedText) {
      lastElapsedText = text;
      elapsedText.nodeValue = text;
    }
  }

  function setDurationText(text: string) {
    if (text !== lastDurationText) {
      lastDurationText = text;
      durationText.nodeValue = text;
    }
  }

  function setTooltipText(text: string) {
    if (text !== lastTooltipText) {
      lastTooltipText = text;
      tooltipText.nodeValue = text;
    }
  }

  function applyRatio(ratio: number, updateElapsed: boolean) {
    if (!currentBar) return;
    const clamped = Math.max(0, Math.min(1, ratio));
    lastPaintedRatio = clamped;
    const ratioStr = clamped.toFixed(5);
    if (currentBar.isRangeInput) {
      currentBar.styleTarget.style.setProperty('--tempo-played', ratioStr);
    } else {
      // Target zero-child leaf elements directly to avoid custom-property inheritance across Polymer.
      currentBar.primaryProgress?.style.setProperty('--tempo-played', ratioStr);
      progressKnob.style.setProperty('--tempo-played', ratioStr);
      if (isScrubbing) {
        tooltip.style.setProperty('--tempo-played', ratioStr);
      }
    }
    if (updateElapsed) {
      const { min, max } = readRange(currentBar);
      if (max > min) {
        const target = Math.round(min + (clamped * (max - min)));
        const formatted = formatSeconds(target);
        setElapsedText(formatted);
        setTooltipText(formatted);
      }
    }
  }

  function updateHoverPreview(bar: AttachedBar, ratio: number) {
    const clamped = Math.max(0, Math.min(1, ratio));
    if (Math.abs(clamped - lastHoverRatio) >= 0.0004) {
      lastHoverRatio = clamped;
      const ratioStr = clamped.toFixed(5);
      if (bar.isRangeInput) {
        bar.styleTarget.style.setProperty('--tempo-hover', ratioStr);
      } else {
        bar.progressContainer?.style.setProperty('--tempo-hover', ratioStr);
        tooltip.style.setProperty('--tempo-hover', ratioStr);
      }
    }
    const { min, max } = readRange(bar);
    if (max > min) {
      setTooltipText(formatSeconds(Math.round(min + (clamped * (max - min)))));
    }
  }

  function stopSmoothLoop() {
    if (smoothFrame !== null) {
      cancelAnimationFrame(smoothFrame);
      smoothFrame = null;
    }
  }

  function resolvePlaybackRatio(
    bar: AttachedBar,
    mpOverride?: MoviePlayerApi | null,
    playingOverride?: boolean,
  ): number | null {
    const { min, max, value } = readRange(bar);
    const hasRange = max > min && Number.isFinite(value);
    const rangeSpan = hasRange ? max - min : 0;
    const rangeElapsed = hasRange ? Math.max(0, value - min) : NaN;

    if (hasRange && (value !== lastRangeValue || max !== lastRangeMax)) {
      lastRangeValue = value;
      lastRangeMax = max;
      lastRangeUpdatedAt = performance.now();
    }

    // Prefer YouTube's player API (#movie_player) over raw <video>.currentTime because
    // YouTube Music uses gapless MSE segments where raw video.currentTime can keep
    // counting from the previous track's end instead of resetting to 0.
    const mp = mpOverride !== undefined ? mpOverride : getMoviePlayer();
    if (mp?.getCurrentTime && mp?.getDuration) {
      const mpCur = mp.getCurrentTime();
      const mpDur = mp.getDuration();
      if (Number.isFinite(mpCur) && Number.isFinite(mpDur) && mpDur > 0) {
        const durMatches = !hasRange || Math.abs(mpDur - rangeSpan) <= 3;
        const posMatches = !hasRange || Math.abs(mpCur - rangeElapsed) <= 2.5;
        if (durMatches && posMatches) {
          return Math.max(0, Math.min(1, mpCur / mpDur));
        }
      }
    }

    // Fallback to authoritative progress-bar aria values with gentle sub-second
    // interpolation while actively playing so the bar never diverges from the timestamp.
    if (hasRange) {
      let smoothPos = rangeElapsed;
      const activelyPlaying =
        playingOverride !== undefined ? playingOverride : isActivelyPlaying(mp);
      if (activelyPlaying && lastRangeUpdatedAt > 0) {
        const dtSec = Math.max(0, (performance.now() - lastRangeUpdatedAt) / 1000);
        smoothPos = Math.min(rangeSpan, rangeElapsed + Math.min(1.05, dtSec));
      }
      return Math.max(0, Math.min(1, smoothPos / rangeSpan));
    }

    return null;
  }

  function tickSmoothProgress() {
    smoothFrame = null;
    if (!currentBar || document.hidden || scrubState) return;
    const mp = getMoviePlayer();
    if (!isActivelyPlaying(mp)) return;
    const ratio = resolvePlaybackRatio(currentBar, mp, true);
    const minDelta = cachedTrackWidth > 0 ? Math.max(0.00035, 0.2 / cachedTrackWidth) : 0.00045;
    if (ratio !== null && Math.abs(ratio - lastPaintedRatio) >= minDelta) {
      applyRatio(ratio, false);
    }
    smoothFrame = requestAnimationFrame(tickSmoothProgress);
  }

  function ensureSmoothLoop() {
    if (smoothFrame !== null || !currentBar || document.hidden || scrubState) return;
    if (isActivelyPlaying()) {
      smoothFrame = requestAnimationFrame(tickSmoothProgress);
    }
  }

  function updateTime() {
    const [current = '', total = ''] = currentBar?.time.textContent?.trim().split(/\s*\/\s*/, 2) ?? [];
    setDurationText(total);
    if (scrubState || !currentBar) return;
    const { min, max, value } = readRange(currentBar);
    let position = current;
    if (max > min && Number.isFinite(value) && value >= 0 && VALID_TIMESTAMP_RE.test(current)) {
      position = formatSeconds(value);
    }
    setElapsedText(position);
  }

  function updateProgress() {
    if (scrubState || !currentBar) return;
    const mp = getMoviePlayer();
    const playing = isActivelyPlaying(mp);
    const ratio = resolvePlaybackRatio(currentBar, mp, playing);
    if (ratio !== null) {
      if (Math.abs(ratio - lastPaintedRatio) >= 0.0003 || lastPaintedRatio < 0) {
        applyRatio(ratio, false);
      }
      if (playing) ensureSmoothLoop();
    } else if (lastPaintedRatio !== -1) {
      lastPaintedRatio = -1;
      currentBar.styleTarget.style.removeProperty('--tempo-played');
      currentBar.primaryProgress?.style.removeProperty('--tempo-played');
      progressKnob.style.removeProperty('--tempo-played');
    }
  }

  function scheduleTimeSync() {
    if (timeSyncFrame !== null || document.hidden) return;
    timeSyncFrame = requestAnimationFrame(() => {
      timeSyncFrame = null;
      updateTime();
      updateProgress();
    });
  }

  function scheduleTrackCheck() {
    if (trackCheckFrame !== null || document.hidden) return;
    trackCheckFrame = requestAnimationFrame(() => {
      trackCheckFrame = null;
      if (currentBar) checkTrackTransition(currentBar);
    });
  }

  function bindProgressScrub(bar: AttachedBar) {
    scrubController?.abort();
    scrubController = new AbortController();
    const { signal } = scrubController;
    const progressEl: HTMLElement = bar.progress;
    scrubState = undefined;
    isHovering = false;
    isScrubbing = false;
    lastHoverRatio = -1;
    cachedTrackWidth = 0;

    if (!bar.isRangeInput) {
      const slider = bar.progress as PaperSliderElement;
      slider.noink = true;
      slider.setAttribute('noink', '');
    }
    bar.progress.removeAttribute('data-tempo-scrubbing');
    bar.progress.removeAttribute('data-tempo-hover');
    if (bar.styleTarget !== bar.progress) {
      bar.styleTarget.removeAttribute('data-tempo-scrubbing');
      bar.styleTarget.removeAttribute('data-tempo-hover');
    }
    bar.root.removeAttribute('data-tempo-scrubbing');

    if (progressKnob.parentElement !== bar.styleTarget) {
      bar.styleTarget.append(progressKnob);
    }
    if (tooltip.parentElement !== bar.styleTarget) {
      bar.styleTarget.append(tooltip);
    }

    measureTrackGeometry(bar);
    trackResizeObserver?.disconnect();
    trackResizeObserver = new ResizeObserver(() => measureTrackGeometry(bar));
    trackResizeObserver.observe(bar.trackContainer);
    window.addEventListener('resize', () => measureTrackGeometry(bar), { passive: true, signal });

    const ratioFromClientX = (clientX: number, offsetPx: number) => {
      if (cachedTrackWidth <= 0) {
        measureTrackGeometry(bar);
        if (cachedTrackWidth <= 0) return 0;
      }
      const x = clientX - offsetPx;
      const raw = cachedIsRtl
        ? (cachedTrackRight - x) / cachedTrackWidth
        : (x - cachedTrackLeft) / cachedTrackWidth;
      return Math.max(0, Math.min(1, raw));
    };

    const flushHover = () => {
      hoverFrame = null;
      if (!isHovering || scrubState || currentBar !== bar) return;
      updateHoverPreview(bar, ratioFromClientX(pendingHoverX, 0));
    };

    const flushScrub = () => {
      scrubFrame = null;
      if (!scrubState || currentBar !== bar) return;
      const nextRatio = ratioFromClientX(pendingScrubX, scrubState.offsetPx);
      if (Math.abs(nextRatio - scrubState.ratio) > 0.0005) {
        scrubState.moved = true;
      }
      scrubState.ratio = nextRatio;
      if (bar.styleTarget.hasAttribute('data-tempo-seek-glide')) {
        bar.styleTarget.removeAttribute('data-tempo-seek-glide');
      }
      applyRatio(nextRatio, true);
    };

    const endScrub = (commit: boolean) => {
      if (scrubFrame !== null) {
        cancelAnimationFrame(scrubFrame);
        scrubFrame = null;
      }
      const state = scrubState;
      if (!state) return;
      scrubState = undefined;
      setScrubbing(bar, false);
      if (progressEl.hasPointerCapture?.(state.pointerId)) {
        try {
          progressEl.releasePointerCapture(state.pointerId);
        } catch {
          // Ignore if capture was already released.
        }
      }
      if (!commit) {
        updateTime();
        updateProgress();
        ensureSmoothLoop();
        return;
      }

      const { min, max } = readRange(bar);
      if (max > min) {
        const target = Math.max(min, Math.min(max, Math.round(min + (state.ratio * (max - min)))));
        const nextRatio = (target - min) / (max - min);
        applyRatio(nextRatio, true);
        if (state.moved || target !== state.startValue) {
          commitSeek(bar, target);
        }
      }
      updateTime();
      updateProgress();
      ensureSmoothLoop();
    };

    progressEl.addEventListener('pointerenter', (event: PointerEvent) => {
      if (isInteractionBlocked(bar)) return;
      measureTrackGeometry(bar);
      setHovering(bar, true);
      pendingHoverX = event.clientX;
      updateHoverPreview(bar, ratioFromClientX(event.clientX, 0));
    }, { passive: true, signal });

    progressEl.addEventListener('pointermove', (event: PointerEvent) => {
      if (scrubState || isInteractionBlocked(bar)) return;
      if (!isHovering) {
        measureTrackGeometry(bar);
        setHovering(bar, true);
      }
      pendingHoverX = event.clientX;
      if (hoverFrame === null) {
        hoverFrame = requestAnimationFrame(flushHover);
      }
    }, { passive: true, signal });

    progressEl.addEventListener('pointerleave', () => {
      if (hoverFrame !== null) {
        cancelAnimationFrame(hoverFrame);
        hoverFrame = null;
      }
      setHovering(bar, false);
    }, { passive: true, signal });

    progressEl.addEventListener('pointerdown', (event: PointerEvent) => {
      if (event.button !== 0 || isInteractionBlocked(bar)) return;
      const { min, max, value } = readRange(bar);
      if (max <= min) return;
      measureTrackGeometry(bar);
      if (cachedTrackWidth <= 0) return;

      event.preventDefault();
      event.stopImmediatePropagation();
      stopSmoothLoop();

      const startValue = Number.isFinite(value) ? value : min;
      const currentRatio = Math.max(0, Math.min(1, (startValue - min) / (max - min)));
      const dotX = cachedIsRtl
        ? cachedTrackRight - (currentRatio * cachedTrackWidth)
        : cachedTrackLeft + (currentRatio * cachedTrackWidth);
      // Preserve grab offset when pressing directly on the dot so it glides without snapping.
      const offsetPx = Math.abs(event.clientX - dotX) <= 14 ? event.clientX - dotX : 0;
      const initialRatio = ratioFromClientX(event.clientX, offsetPx);

      scrubState = {
        pointerId: event.pointerId,
        offsetPx,
        ratio: initialRatio,
        startValue,
        moved: offsetPx === 0,
      };
      if (offsetPx === 0) {
        triggerSeekGlide(bar);
      }
      setScrubbing(bar, true);
      try {
        progressEl.setPointerCapture?.(event.pointerId);
      } catch {
        // Ignore synthetic events without an active pointer capture target.
      }
      applyRatio(initialRatio, true);
      updateHoverPreview(bar, initialRatio);
    }, { capture: true, signal });

    // Delegated tactile interaction animations for transport & action buttons on the player bar.
    bar.root.addEventListener('click', (event: MouseEvent) => {
      if (suppressNextClick) {
        suppressNextClick = false;
        if (suppressClickTimer !== undefined) {
          clearTimeout(suppressClickTimer);
          suppressClickTimer = undefined;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }

      const rawTarget = event.target;
      if (!(rawTarget instanceof Element)) return;

      const playBtn = rawTarget.closest<HTMLElement>(
        '.play-pause-button:not(.buffering-spinner), .ytmusicPlayerControlsPlayPauseButton',
      );
      if (playBtn) {
        triggerButtonAnim(playBtn, 'play', 360);
        return;
      }

      const prevBtn = rawTarget.closest<HTMLElement>(
        '.previous-button, .ytmusicPlayerControlsPreviousButton',
      );
      if (prevBtn) {
        lastTrackDirection = 'prev';
        triggerButtonAnim(prevBtn, 'prev', 320);
        return;
      }

      const nextBtn = rawTarget.closest<HTMLElement>(
        '.next-button, .ytmusicPlayerControlsNextButton',
      );
      if (nextBtn) {
        lastTrackDirection = 'next';
        triggerButtonAnim(nextBtn, 'next', 320);
        return;
      }

      const shuffleBtn = rawTarget.closest<HTMLElement>(
        '.shuffle, .ytmusicPlayerControlsShuffleButton',
      );
      if (shuffleBtn) {
        triggerButtonAnim(shuffleBtn, 'shuffle', 380);
        return;
      }

      const repeatBtn = rawTarget.closest<HTMLElement>(
        '.repeat, .ytmusicPlayerControlsRepeatButton',
      );
      if (repeatBtn) {
        triggerButtonAnim(repeatBtn, 'repeat', 420);
        return;
      }

      const likeBtn = rawTarget.closest<HTMLElement>(
        '#like-button-renderer .like, #like-button-renderer #button-shape-like',
      );
      if (likeBtn) {
        triggerButtonAnim(likeBtn, 'like', 420);
        return;
      }

      const dislikeBtn = rawTarget.closest<HTMLElement>(
        '#like-button-renderer .dislike, #like-button-renderer #button-shape-dislike',
      );
      if (dislikeBtn) {
        triggerButtonAnim(dislikeBtn, 'dislike', 340);
        return;
      }

      const volBtn = rawTarget.closest<HTMLElement>(
        '.volume, .ytMusicMiniPlayerMuteButton',
      );
      if (volBtn) {
        triggerButtonAnim(volBtn, 'vol', 300);
        window.setTimeout(() => syncVolumeVisual(bar), 60);
      }
    }, { capture: true, signal });

    // Enhanced volume slider: synced dynamic fill, floating % pill, and mouse-wheel stepping
    cachedVolControls = null;
    lastVolPct = -1;
    cachedVolWidth = 0;
    const vol = resolveVolumeControls(bar);
    volumeSyncObserver?.disconnect();
    volResizeObserver?.disconnect();
    if (vol.host && vol.slider) {
      const volHost = vol.host;
      if (!vol.isRange) {
        const paperVol = vol.slider as PaperSliderElement;
        paperVol.noink = true;
        paperVol.setAttribute('noink', '');
      }
      if (volumeTooltip.parentElement !== volHost) {
        volHost.append(volumeTooltip);
      }
      measureVolumeGeometry(vol);
      if (vol.track) {
        volResizeObserver = new ResizeObserver(() => measureVolumeGeometry(vol));
        volResizeObserver.observe(vol.track);
      }
      syncVolumeVisual(bar);

      volumeSyncObserver = new MutationObserver(() => syncVolumeVisual(bar));
      volumeSyncObserver.observe(vol.slider, {
        attributes: true,
        attributeFilter: vol.isRange
          ? ['value', 'aria-valuenow']
          : ['aria-valuenow', 'value'],
      });

      const onVolUpdate = () => syncVolumeVisual(bar);
      vol.slider.addEventListener('input', onVolUpdate, { passive: true, signal });
      vol.slider.addEventListener('change', onVolUpdate, { passive: true, signal });
      vol.slider.addEventListener('immediate-value-change', onVolUpdate, { passive: true, signal });
      vol.slider.addEventListener('value-change', onVolUpdate, { passive: true, signal });

      volHost.addEventListener('pointerdown', () => {
        measureVolumeGeometry(vol);
        volHost.setAttribute('data-tempo-vol-scrubbing', '');
        syncVolumeVisual(bar);
      }, { capture: true, passive: true, signal });
      window.addEventListener('pointerup', () => {
        if (volHost.hasAttribute('data-tempo-vol-scrubbing')) {
          volHost.removeAttribute('data-tempo-vol-scrubbing');
          syncVolumeVisual(bar);
        }
      }, { passive: true, signal });
      window.addEventListener('pointercancel', () => {
        volHost.removeAttribute('data-tempo-vol-scrubbing');
      }, { passive: true, signal });

      const onWheelVolume = (event: WheelEvent) => {
        if (Math.abs(event.deltaY) < 1) return;
        event.preventDefault();
        event.stopPropagation();
        const step = event.shiftKey ? 1 : 4;
        const delta = event.deltaY < 0 ? step : -step;
        applyVolumePercent(bar, readVolumePercent(bar) + delta);
        flashVolumeTooltip(volHost, 900);
      };
      volHost.addEventListener('wheel', onWheelVolume, { passive: false, signal });
      vol.muteBtn?.addEventListener('wheel', onWheelVolume, { passive: false, signal });
    }

    progressEl.addEventListener('mousedown', (event: MouseEvent) => {
      if (scrubState) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, { capture: true, signal });

    progressEl.addEventListener('input', () => {
      if (!scrubState) scheduleTimeSync();
    }, { passive: true, signal });

    progressEl.addEventListener('change', () => {
      if (!scrubState) scheduleTimeSync();
    }, { passive: true, signal });

    if (bar.isRangeInput) {
      bar.root
        .querySelector<HTMLElement>('.ytMusicMiniPlayerVolumePopup')
        ?.addEventListener('click', (event: MouseEvent) => event.stopPropagation(), { signal });
    }

    progressEl.addEventListener('immediate-value-change', (event: Event) => {
      if (scrubState) event.stopImmediatePropagation();
    }, { capture: true, signal });

    window.addEventListener('pointermove', (event: PointerEvent) => {
      if (!scrubState || event.pointerId !== scrubState.pointerId) return;
      pendingScrubX = event.clientX;
      if (scrubFrame === null) {
        scrubFrame = requestAnimationFrame(flushScrub);
      }
    }, { capture: true, passive: true, signal });

    window.addEventListener('pointerup', (event: PointerEvent) => {
      if (!scrubState || event.pointerId !== scrubState.pointerId) return;
      if (scrubFrame !== null) {
        cancelAnimationFrame(scrubFrame);
        scrubFrame = null;
        flushScrub();
      }
      suppressNextClick = true;
      if (suppressClickTimer !== undefined) clearTimeout(suppressClickTimer);
      suppressClickTimer = window.setTimeout(() => {
        suppressNextClick = false;
        suppressClickTimer = undefined;
      }, 0);
      endScrub(true);
    }, { capture: true, signal });

    window.addEventListener('pointercancel', (event: PointerEvent) => {
      if (!scrubState || event.pointerId !== scrubState.pointerId) return;
      endScrub(false);
    }, { capture: true, signal });

    window.addEventListener('blur', () => {
      if (scrubState) endScrub(false);
    }, { signal });

    // Start/stop smooth 60fps progress loop cleanly with playback & track lifecycle events.
    document.addEventListener('playing', (e) => {
      if (e.target instanceof HTMLVideoElement) {
        cachedMainVideo = e.target;
        syncPlayingState();
        updateProgress();
        ensureSmoothLoop();
      }
    }, { capture: true, passive: true, signal });
    document.addEventListener('play', (e) => {
      if (e.target instanceof HTMLVideoElement) {
        cachedMainVideo = e.target;
        syncPlayingState();
        updateProgress();
        ensureSmoothLoop();
      }
    }, { capture: true, passive: true, signal });
    document.addEventListener('loadedmetadata', (e) => {
      if (e.target instanceof HTMLVideoElement) {
        cachedMainVideo = e.target;
        lastPaintedRatio = -1;
        scheduleTimeSync();
        ensureSmoothLoop();
      }
    }, { capture: true, passive: true, signal });
    document.addEventListener('durationchange', (e) => {
      if (e.target instanceof HTMLVideoElement) {
        lastPaintedRatio = -1;
        scheduleTimeSync();
      }
    }, { capture: true, passive: true, signal });
    document.addEventListener('pause', (e) => {
      if (e.target instanceof HTMLVideoElement) {
        syncPlayingState();
        stopSmoothLoop();
        updateProgress();
      }
    }, { capture: true, passive: true, signal });
    document.addEventListener('ended', (e) => {
      if (e.target instanceof HTMLVideoElement) {
        syncPlayingState();
        stopSmoothLoop();
      }
    }, { capture: true, passive: true, signal });
    document.addEventListener('videodatachange', () => {
      lastPaintedRatio = -1;
      scheduleTimeSync();
      syncPlayingState();
      syncQueueEq();
      ensureSmoothLoop();
    }, { passive: true, signal });
    document.addEventListener('volumechange', (e) => {
      if (e.target instanceof HTMLVideoElement) {
        syncVolumeVisual(bar);
      }
    }, { capture: true, passive: true, signal });
    window.addEventListener('yt-navigate-finish', () => {
      syncQueueEq();
      scheduleTrackCheck();
    }, { passive: true, signal });
  }

  const timeObserver = new MutationObserver(scheduleTimeSync);
  const trackObserver = new MutationObserver(() => {
    if (currentBar) syncThumbImageState(currentBar);
    scheduleTrackCheck();
  });

  function detach() {
    stopSmoothLoop();
    if (timeSyncFrame !== null) {
      cancelAnimationFrame(timeSyncFrame);
      timeSyncFrame = null;
    }
    if (trackCheckFrame !== null) {
      cancelAnimationFrame(trackCheckFrame);
      trackCheckFrame = null;
    }
    if (hoverFrame !== null) {
      cancelAnimationFrame(hoverFrame);
      hoverFrame = null;
    }
    if (scrubFrame !== null) {
      cancelAnimationFrame(scrubFrame);
      scrubFrame = null;
    }
    if (trackEnterFrame !== null) {
      cancelAnimationFrame(trackEnterFrame);
      trackEnterFrame = null;
    }
    scrubController?.abort();
    scrubController = undefined;
    scrubState = undefined;
    suppressNextClick = false;
    isHovering = false;
    isScrubbing = false;
    lastPaintedRatio = -1;
    lastHoverRatio = -1;
    lastVolPct = -1;
    lastRangeValue = NaN;
    lastRangeMax = NaN;
    lastRangeUpdatedAt = 0;
    cachedTitleEl = null;
    cachedSubtitleEl = null;
    cachedThumbEl = null;
    cachedThumbWrapEl = null;
    boundThumbImg = null;
    cachedVolControls = null;
    if (suppressClickTimer !== undefined) {
      clearTimeout(suppressClickTimer);
      suppressClickTimer = undefined;
    }
    if (seekGlideTimer !== undefined) {
      clearTimeout(seekGlideTimer);
      seekGlideTimer = undefined;
    }
    if (trackAnimTimer !== undefined) {
      clearTimeout(trackAnimTimer);
      trackAnimTimer = undefined;
    }
    if (volumeTooltipTimer !== undefined) {
      clearTimeout(volumeTooltipTimer);
      volumeTooltipTimer = undefined;
    }
    timeObserver.disconnect();
    trackObserver.disconnect();
    volumeSyncObserver?.disconnect();
    volumeSyncObserver = undefined;
    trackResizeObserver?.disconnect();
    trackResizeObserver = undefined;
    volResizeObserver?.disconnect();
    volResizeObserver = undefined;
    if (currentBar) {
      currentBar.progress.removeAttribute('data-tempo-scrubbing');
      currentBar.progress.removeAttribute('data-tempo-hover');
      currentBar.styleTarget.removeAttribute('data-tempo-scrubbing');
      currentBar.styleTarget.removeAttribute('data-tempo-hover');
      currentBar.styleTarget.removeAttribute('data-tempo-seek-glide');
      currentBar.styleTarget.style.removeProperty('--tempo-played');
      currentBar.styleTarget.style.removeProperty('--tempo-hover');
      currentBar.styleTarget.style.removeProperty('--tempo-track-w');
      currentBar.primaryProgress?.style.removeProperty('--tempo-played');
      currentBar.progressContainer?.style.removeProperty('--tempo-hover');
      progressKnob.style.removeProperty('--tempo-played');
      tooltip.style.removeProperty('--tempo-played');
      tooltip.style.removeProperty('--tempo-hover');
      currentBar.root.removeAttribute('data-tempo-scrubbing');
      currentBar.root.removeAttribute('data-tempo-player');
      currentBar.root.removeAttribute('data-tempo-track-enter');
      currentBar.layout?.removeAttribute('data-tempo-bar-active');
    }
    elapsed.remove();
    duration.remove();
    progressKnob.remove();
    tooltip.remove();
    volumeTooltip.remove();
    currentBar = undefined;
  }

  let observedLayout: HTMLElement | null = null;
  let observedShallow = false;
  let rootObserver: MutationObserver | undefined;

  function isCurrentBarHealthy(): boolean {
    return Boolean(
      currentBar &&
      currentBar.root.isConnected &&
      currentBar.time.isConnected &&
      currentBar.progress.isConnected &&
      elapsed.parentElement === currentBar.root,
    );
  }

  function updateRootObserver(layout: HTMLElement | null, shallow: boolean) {
    if (rootObserver && layout === observedLayout && shallow === observedShallow) return;
    rootObserver?.disconnect();
    observedLayout = layout;
    observedShallow = shallow;
    rootObserver = new MutationObserver(scheduleAttach);
    if (shallow && layout) {
      // Only watch direct children of ytmusic-app-layout once mounted (zero cost on feed/queue DOM churn).
      rootObserver.observe(layout, { childList: true, subtree: false });
      if (currentBar) {
        rootObserver.observe(currentBar.root, { childList: true, subtree: false });
      }
    } else {
      rootObserver.observe(layout ?? document.body, { childList: true, subtree: true });
    }
  }

  function attach() {
    if (isCurrentBarHealthy()) {
      return;
    }
    const next = resolveBar();
    if (!next) {
      if (currentBar) detach();
      updateRootObserver(document.querySelector<HTMLElement>('ytmusic-app-layout'), false);
      return;
    }
    if (
      currentBar &&
      currentBar.root === next.root &&
      currentBar.time === next.time &&
      currentBar.progress === next.progress &&
      currentBar.styleTarget === next.styleTarget &&
      elapsed.parentElement === next.root
    ) {
      return;
    }

    if (currentBar) detach();
    currentBar = next;
    bindProgressScrub(next);

    timeObserver.observe(next.time, { childList: true, characterData: true, subtree: true });
    timeObserver.observe(next.progress, {
      attributes: true,
      attributeFilter: next.isRangeInput
        ? ['min', 'max', 'aria-valuetext', 'disabled']
        : ['aria-valuemin', 'aria-valuemax', 'aria-valuenow'],
    });

    // Observe only track title/subtitle & thumbnail (skip Like/Dislike/Menu buttons to avoid hover churn).
    const trackText = next.root.querySelector<HTMLElement>(
      '.content-info-wrapper, .ytmusicTrackInfoContentInfoWrapper',
    );
    const trackThumb = next.root.querySelector<HTMLElement>(
      '.thumbnail-image-wrapper, .ytmusicTrackInfoThumbnailWrapper',
    );
    if (trackText) {
      trackObserver.observe(trackText, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    }
    if (trackThumb) {
      trackObserver.observe(trackThumb, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['src'],
      });
    }
    if (!trackText && !trackThumb) {
      const fallbackInfo = next.root.querySelector<HTMLElement>(
        '.middle-controls, .ytMusicMiniPlayerLeftSection',
      );
      if (fallbackInfo) {
        trackObserver.observe(fallbackInfo, {
          childList: true,
          characterData: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['src'],
        });
      }
    }

    elapsed.dir = duration.dir = next.time.dir;
    syncPlayingState();
    updateTime();
    updateProgress();
    checkTrackTransition(next);
    ensureSmoothLoop();
    next.root.append(elapsed, duration);
    next.root.setAttribute('data-tempo-player', '');
    next.layout?.setAttribute('data-tempo-bar-active', '');
    updateRootObserver(next.layout, true);
  }

  let attachFrame: number | null = null;
  const scheduleAttach = () => {
    if (isCurrentBarHealthy() || attachFrame !== null || document.hidden) return;
    attachFrame = requestAnimationFrame(() => {
      attachFrame = null;
      attach();
    });
  };

  attach();
  if (!rootObserver) {
    updateRootObserver(document.querySelector<HTMLElement>('ytmusic-app-layout'), false);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopSmoothLoop();
    } else {
      scheduleAttach();
      updateProgress();
      ensureSmoothLoop();
    }
  });
}
