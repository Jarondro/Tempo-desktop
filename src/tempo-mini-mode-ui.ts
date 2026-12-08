function makeSvgIcon(pathD: string, size = 18): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', pathD);
  svg.append(path);
  return svg;
}

const ICON_MINI_MODE =
  'M19 11h-8v6h8v-6zm4 8V4.98C23 3.88 22.1 3 21 3H3c-1.1 0-2 .88-2 1.98V19c0 1.1.9 2 2 2h18c1.1 0 2-.9 2-2zm-2 .02H3V4.97h18v14.05z';
const ICON_EXPAND =
  'M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z';
const ICON_PREV = 'M6 6h2v12H6zm3.5 6 8.5 6V6z';
const ICON_NEXT = 'M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z';
const ICON_PLAY = 'M8 5v14l11-7z';
const ICON_PAUSE = 'M6 19h4V5H6v14zm8-14v14h4V5h-4z';
const ICON_THUMB_UP =
  'M1 21h4V9H1v12zm22-11c0-1.1-.9-2-2-2h-6.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L14.17 1 7.59 7.59C7.22 7.95 7 8.45 7 9v10c0 1.1.9 2 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.73v-2z';

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const whole = Math.floor(seconds);
  const mins = Math.floor(whole / 60);
  const secs = String(whole % 60).padStart(2, '0');
  return mins < 60
    ? `${mins}:${secs}`
    : `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}:${secs}`;
}

export function mountTempoMiniModeUi() {
  const czech = /^cs\b/.test(
    window.mainConfig.get('options.language') ?? document.documentElement.lang,
  );
  const copy = czech
    ? {
        enter: 'Kompaktní mini-přehrávač (Vždy navrchu) · Ctrl+Shift+M',
        expand: 'Plné okno',
        expandTip: 'Zpět do plného okna · Esc',
        prev: 'Předchozí',
        playPause: 'Přehrát / Pozastavit',
        next: 'Další',
        like: 'To se mi líbí',
        noTrack: 'Nic nehraje',
        chooseTrack: 'Vyber skladbu v Tempu',
      }
    : {
        enter: 'Compact mini-player (Always on Top) · Ctrl+Shift+M',
        expand: 'Full window',
        expandTip: 'Restore full window · Esc',
        prev: 'Previous',
        playPause: 'Play / Pause',
        next: 'Next',
        like: 'Like',
        noTrack: 'Nothing playing',
        chooseTrack: 'Pick a track in Tempo',
      };

  // Player-bar trigger button
  const triggerBtn = document.createElement('button');
  triggerBtn.type = 'button';
  triggerBtn.className = 'tempo-mini-mode-btn';
  triggerBtn.title = copy.enter;
  triggerBtn.setAttribute('aria-label', copy.enter);
  triggerBtn.append(makeSvgIcon(ICON_MINI_MODE, 18));
  triggerBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    window.ipcRenderer.invoke('tempo:toggle-mini-mode').catch(() => {});
  });

  // Compact floating widget overlay (rendered only when html[data-tempo-mini-mode="true"])
  const widget = document.createElement('div');
  widget.id = 'tempo-mini-widget';
  widget.setAttribute('role', 'region');
  widget.setAttribute('aria-label', 'Tempo Mini-Player');

  const topBar = document.createElement('div');
  topBar.className = 'tempo-mini-topbar';

  const brand = document.createElement('div');
  brand.className = 'tempo-mini-brand';
  const brandDot = document.createElement('span');
  brandDot.className = 'tempo-mini-dot';
  const brandLabel = document.createElement('span');
  brandLabel.textContent = 'Tempo';
  brand.append(brandDot, brandLabel);

  const expandBtn = document.createElement('button');
  expandBtn.type = 'button';
  expandBtn.className = 'tempo-mini-expand';
  expandBtn.title = copy.expandTip;
  expandBtn.append(makeSvgIcon(ICON_EXPAND, 14), document.createTextNode(copy.expand));
  expandBtn.addEventListener('click', () => {
    window.ipcRenderer.invoke('tempo:set-mini-mode', false).catch(() => {});
  });

  topBar.append(brand, expandBtn);

  const body = document.createElement('div');
  body.className = 'tempo-mini-body';

  const artBtn = document.createElement('button');
  artBtn.type = 'button';
  artBtn.className = 'tempo-mini-art';
  artBtn.title = copy.expandTip;
  const artImg = document.createElement('img');
  artImg.alt = '';
  artBtn.append(artImg);
  artBtn.addEventListener('click', () => {
    window.ipcRenderer.invoke('tempo:set-mini-mode', false).catch(() => {});
  });

  const infoCol = document.createElement('div');
  infoCol.className = 'tempo-mini-info';

  const titleEl = document.createElement('div');
  titleEl.className = 'tempo-mini-title';
  titleEl.textContent = copy.noTrack;

  const artistEl = document.createElement('div');
  artistEl.className = 'tempo-mini-artist';
  artistEl.textContent = copy.chooseTrack;

  const controls = document.createElement('div');
  controls.className = 'tempo-mini-controls';

  const prevBtn = document.createElement('button');
  prevBtn.type = 'button';
  prevBtn.className = 'tempo-mini-ctrl';
  prevBtn.title = copy.prev;
  prevBtn.setAttribute('aria-label', copy.prev);
  prevBtn.append(makeSvgIcon(ICON_PREV, 18));

  const playBtn = document.createElement('button');
  playBtn.type = 'button';
  playBtn.className = 'tempo-mini-ctrl tempo-mini-play';
  playBtn.title = copy.playPause;
  playBtn.setAttribute('aria-label', copy.playPause);
  const playIcon = makeSvgIcon(ICON_PLAY, 19);
  const pauseIcon = makeSvgIcon(ICON_PAUSE, 19);
  pauseIcon.style.display = 'none';
  playBtn.append(playIcon, pauseIcon);

  const nextBtn = document.createElement('button');
  nextBtn.type = 'button';
  nextBtn.className = 'tempo-mini-ctrl';
  nextBtn.title = copy.next;
  nextBtn.setAttribute('aria-label', copy.next);
  nextBtn.append(makeSvgIcon(ICON_NEXT, 18));

  const likeBtn = document.createElement('button');
  likeBtn.type = 'button';
  likeBtn.className = 'tempo-mini-ctrl tempo-mini-like';
  likeBtn.title = copy.like;
  likeBtn.setAttribute('aria-label', copy.like);
  likeBtn.append(makeSvgIcon(ICON_THUMB_UP, 15));

  controls.append(prevBtn, playBtn, nextBtn, likeBtn);
  infoCol.append(titleEl, artistEl, controls);
  body.append(artBtn, infoCol);

  const timeline = document.createElement('div');
  timeline.className = 'tempo-mini-timeline';

  const elapsedEl = document.createElement('span');
  elapsedEl.className = 'tempo-mini-time';
  elapsedEl.textContent = '0:00';

  const trackEl = document.createElement('div');
  trackEl.className = 'tempo-mini-track';
  const fillEl = document.createElement('div');
  fillEl.className = 'tempo-mini-fill';
  trackEl.append(fillEl);

  const durationEl = document.createElement('span');
  durationEl.className = 'tempo-mini-time';
  durationEl.textContent = '0:00';

  timeline.append(elapsedEl, trackEl, durationEl);
  widget.append(topBar, body, timeline);
  document.body.append(widget);

  const kickMiniBtn = (btn: HTMLElement, anim: string, ms = 340) => {
    if (btn.getAttribute('data-tempo-anim') === anim) {
      const anims = btn.getAnimations?.({ subtree: true }) ?? [];
      for (const a of anims) {
        a.currentTime = 0;
        a.play();
      }
    } else {
      btn.setAttribute('data-tempo-anim', anim);
    }
    window.setTimeout(() => {
      if (btn.getAttribute('data-tempo-anim') === anim) {
        btn.removeAttribute('data-tempo-anim');
      }
    }, ms);
  };

  // Control actions wired to existing YouTube Music player
  prevBtn.addEventListener('click', () => {
    kickMiniBtn(prevBtn, 'prev', 320);
    document
      .querySelector<HTMLElement>(
        '.previous-button.ytmusic-player-bar, ytmusic-app-layout > ytmusic-miniplayer .ytmusicPlayerControlsPreviousButton button',
      )
      ?.click();
    window.setTimeout(syncMiniWidget, 140);
  });
  nextBtn.addEventListener('click', () => {
    kickMiniBtn(nextBtn, 'next', 320);
    document
      .querySelector<HTMLElement>(
        '.next-button.ytmusic-player-bar, ytmusic-app-layout > ytmusic-miniplayer .ytmusicPlayerControlsNextButton button',
      )
      ?.click();
    window.setTimeout(syncMiniWidget, 140);
  });
  playBtn.addEventListener('click', () => {
    kickMiniBtn(playBtn, 'play', 360);
    const video = document.querySelector<HTMLVideoElement>('video');
    if (video) {
      if (video.paused) video.play().catch(() => {});
      else video.pause();
      window.setTimeout(syncMiniWidget, 80);
      return;
    }
    document
      .querySelector<HTMLElement>(
        '#play-pause-button, ytmusic-miniplayer .ytmusicPlayerControlsPlayPauseButton button',
      )
      ?.click();
    window.setTimeout(syncMiniWidget, 120);
  });
  likeBtn.addEventListener('click', () => {
    kickMiniBtn(likeBtn, 'like', 420);
    const nativeLike = document.querySelector<HTMLElement>(
      'ytmusic-player-bar #like-button-renderer #button-shape-like button, ' +
        'ytmusic-player-bar #like-button-renderer .like button, ' +
        'ytmusic-miniplayer .ytMusicMiniPlayerActionBar button',
    );
    nativeLike?.click();
    window.setTimeout(syncMiniWidget, 120);
  });

  // Interactive scrubbable timeline in mini-mode
  interface MiniMoviePlayer extends HTMLElement {
    getCurrentTime?: () => number;
    getDuration?: () => number;
    seekTo?: (seconds: number, allowSeekAhead?: boolean) => void;
    getPlayerState?: () => number;
  }
  const getMoviePlayer = () =>
    document.querySelector<MiniMoviePlayer>('#movie_player');

  const readPlaybackClock = () => {
    const mp = getMoviePlayer();
    if (mp?.getCurrentTime && mp?.getDuration) {
      const cur = mp.getCurrentTime();
      const dur = mp.getDuration();
      if (Number.isFinite(cur) && Number.isFinite(dur) && dur > 0) {
        return { cur: Math.max(0, cur), dur };
      }
    }
    const video = document.querySelector<HTMLVideoElement>(
      '#movie_player video.html5-main-video, ytmusic-player video, video',
    );
    if (video && Number.isFinite(video.duration) && video.duration > 0) {
      return { cur: Math.max(0, video.currentTime), dur: video.duration };
    }
    return null;
  };

  let scrubbing = false;
  const seekAtClientX = (clientX: number, commit: boolean) => {
    const rect = trackEl.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    fillEl.style.width = `${ratio * 100}%`;
    const clock = readPlaybackClock();
    if (clock) {
      const target = ratio * clock.dur;
      elapsedEl.textContent = formatTime(target);
      if (commit) {
        const mp = getMoviePlayer();
        if (mp?.seekTo) {
          mp.seekTo(target, true);
        } else {
          const video = document.querySelector<HTMLVideoElement>(
            '#movie_player video.html5-main-video, ytmusic-player video, video',
          );
          if (video) video.currentTime = target;
        }
      }
    }
  };
  trackEl.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    scrubbing = true;
    trackEl.setAttribute('data-scrubbing', '');
    try {
      trackEl.setPointerCapture(event.pointerId);
    } catch {
      // Ignore synthetic capture failures.
    }
    seekAtClientX(event.clientX, false);
  });
  trackEl.addEventListener('pointermove', (event) => {
    if (!scrubbing) return;
    seekAtClientX(event.clientX, false);
  });
  const endScrub = (event: PointerEvent, commit: boolean) => {
    if (!scrubbing) return;
    scrubbing = false;
    trackEl.removeAttribute('data-scrubbing');
    try {
      if (trackEl.hasPointerCapture(event.pointerId)) {
        trackEl.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore release errors.
    }
    if (commit) seekAtClientX(event.clientX, true);
  };
  trackEl.addEventListener('pointerup', (e) => endScrub(e, true));
  trackEl.addEventListener('pointercancel', (e) => endScrub(e, false));

  let active = false;
  let syncTimer: number | null = null;
  let lastMiniTrackKey = '';
  let miniTrackAnimTimer: number | undefined;

  const syncMiniWidget = () => {
    if (!active) return;

    const title =
      document
        .querySelector<HTMLElement>(
          'ytmusic-player-bar .content-info-wrapper .title, ytmusic-miniplayer .ytmusicTrackInfoTitle',
        )
        ?.textContent?.trim() || copy.noTrack;
    const rawSubtitle =
      document
        .querySelector<HTMLElement>(
          'ytmusic-player-bar .content-info-wrapper .subtitle, ytmusic-miniplayer .ytmusicTrackInfoByline',
        )
        ?.textContent?.trim() || copy.chooseTrack;
    const artist = rawSubtitle.split('•')[0]?.trim() || rawSubtitle;
    const thumb =
      document
        .querySelector<HTMLImageElement>(
          'ytmusic-player-bar .thumbnail-image-wrapper > img, ytmusic-miniplayer .ytmusicTrackInfoThumbnail, #song-image img',
        )
        ?.getAttribute('src') || '';

    const trackKey = `${title}|${artist}|${thumb}`;
    const trackChanged = Boolean(lastMiniTrackKey && lastMiniTrackKey !== trackKey);
    lastMiniTrackKey = trackKey;

    if (titleEl.textContent !== title) titleEl.textContent = title;
    if (artistEl.textContent !== artist) artistEl.textContent = artist;
    if (thumb && !thumb.startsWith('data:') && artImg.src !== thumb) {
      artImg.src = thumb;
    }

    if (trackChanged) {
      if (miniTrackAnimTimer !== undefined) window.clearTimeout(miniTrackAnimTimer);
      widget.removeAttribute('data-tempo-track-enter');
      widget.getBoundingClientRect();
      widget.setAttribute('data-tempo-track-enter', 'next');
      miniTrackAnimTimer = window.setTimeout(() => {
        miniTrackAnimTimer = undefined;
        widget.removeAttribute('data-tempo-track-enter');
      }, 400);
    }

    const video = document.querySelector<HTMLVideoElement>('video');
    const isPlaying = Boolean(video && !video.paused && !video.ended);
    playIcon.style.display = isPlaying ? 'none' : 'block';
    pauseIcon.style.display = isPlaying ? 'block' : 'none';

    const likeEl = document.querySelector<HTMLElement>(
      'ytmusic-player-bar #like-button-renderer',
    );
    const liked = likeEl?.getAttribute('like-status') === 'LIKE';
    likeBtn.toggleAttribute('data-liked', liked);

    if (!scrubbing) {
      const clock = readPlaybackClock();
      if (clock) {
        elapsedEl.textContent = formatTime(clock.cur);
        durationEl.textContent = formatTime(clock.dur);
        fillEl.style.width = `${Math.min(100, (clock.cur / clock.dur) * 100)}%`;
      }
    }
  };

  const setActiveState = (next: boolean) => {
    active = next;
    if (active) {
      document.documentElement.setAttribute('data-tempo-mini-mode', 'true');
    } else {
      document.documentElement.removeAttribute('data-tempo-mini-mode');
    }
    if (syncTimer !== null) {
      window.clearInterval(syncTimer);
      syncTimer = null;
    }
    if (active) {
      syncMiniWidget();
      syncTimer = window.setInterval(syncMiniWidget, 500);
    }
  };

  window.ipcRenderer.on('tempo:mini-mode-changed', (_event, next: unknown) => {
    setActiveState(Boolean(next));
  });
  window.ipcRenderer
    .invoke('tempo:get-mini-mode')
    .then((isMini) => {
      if (isMini) setActiveState(true);
    })
    .catch(() => {});

  // Mount trigger button in the bottom player bar (next to the expand player chevron)
  const mountTrigger = () => {
    const bar = document.querySelector<HTMLElement>(
      'ytmusic-player-bar[data-tempo-player], ytmusic-miniplayer[data-tempo-player]',
    );
    if (!bar) return;
    const container =
      bar.querySelector<HTMLElement>(':scope > .right-controls') ??
      bar.querySelector<HTMLElement>(':scope > .ytMusicMiniPlayerRightSection');
    if (!container) return;

    const chevron = container.querySelector<HTMLElement>(
      ':scope > .toggle-player-page-button',
    );
    if (chevron) {
      if (triggerBtn.nextElementSibling !== chevron) {
        chevron.before(triggerBtn);
      }
      return;
    }
    if (triggerBtn.parentElement !== container) {
      container.append(triggerBtn);
    }
  };

  let mountFrame: number | null = null;
  let observedContainer: HTMLElement | null = null;
  let observedLayout: HTMLElement | null = null;
  let mountObserver: MutationObserver | undefined;
  let observedDeep = false;

  const updateMountObserver = () => {
    const layout = document.querySelector<HTMLElement>('ytmusic-app-layout');
    const container = triggerBtn.isConnected ? triggerBtn.parentElement : null;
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
    mountObserver = new MutationObserver(scheduleMount);
    if (wantDeep) {
      mountObserver.observe(layout ?? document.body, { childList: true, subtree: true });
    } else {
      if (layout) mountObserver.observe(layout, { childList: true, subtree: false });
      mountObserver.observe(container, { childList: true, subtree: false });
    }
  };

  const scheduleMount = () => {
    if (triggerBtn.isConnected || mountFrame !== null || document.hidden) return;
    mountFrame = requestAnimationFrame(() => {
      mountFrame = null;
      mountTrigger();
      updateMountObserver();
    });
  };

  mountTrigger();
  updateMountObserver();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !triggerBtn.isConnected) scheduleMount();
  });

  // Keyboard shortcuts: Ctrl+Shift+M to toggle mini-mode, Escape to restore full window
  window.addEventListener(
    'keydown',
    (event) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === 'm'
      ) {
        event.preventDefault();
        event.stopPropagation();
        window.ipcRenderer.invoke('tempo:toggle-mini-mode').catch(() => {});
        return;
      }
      if (active && event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        window.ipcRenderer.invoke('tempo:set-mini-mode', false).catch(() => {});
      }
    },
    true,
  );
}
