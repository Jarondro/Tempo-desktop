type SongItemKind = 'card' | 'row' | 'queue' | 'shelf-card';

interface ResolvedSongTarget {
  item: HTMLElement;
  kind: SongItemKind;
  thumbWrap: HTMLElement | null;
  img: HTMLImageElement | null;
}

const EXCLUDED_SELECTOR = [
  'ytmusic-menu-renderer',
  'ytmusic-like-button-renderer',
  'ytmusic-toggle-button-renderer',
  '.menu',
  '.like',
  '.dislike',
  '.dropdown-trigger',
  '.tempo-queue-drag-handle',
  '[aria-haspopup="menu"]',
  '[aria-haspopup="listbox"]',
  'tp-yt-paper-checkbox',
  'input',
  'textarea',
  'select',
].join(',');

function isWatchHref(href: string | null | undefined): boolean {
  if (!href) return false;
  return href.startsWith('watch?') || href.includes('/watch?');
}

function isNonPlayableBrowseLink(el: Element): boolean {
  const anchor = el.closest<HTMLAnchorElement>('a[href]');
  if (!anchor) return false;
  const href = anchor.getAttribute('href') || '';
  if (!href || isWatchHref(href)) return false;
  return (
    href.startsWith('browse/') ||
    href.startsWith('channel/') ||
    href.startsWith('playlist?') ||
    href.startsWith('podcast?')
  );
}

function resolveSongTarget(rawTarget: EventTarget | null): ResolvedSongTarget | null {
  if (!(rawTarget instanceof Element)) return null;
  if (rawTarget.closest(EXCLUDED_SELECTOR)) return null;

  const inPlayOverlay = Boolean(rawTarget.closest('ytmusic-play-button-renderer'));

  // 1. Home / Explore / Library cards (e.g. "Poslechnout znovu" 16:9 video & square song cards)
  const card = rawTarget.closest<HTMLElement>('ytmusic-two-row-item-renderer');
  if (card) {
    if (!inPlayOverlay) {
      if (isNonPlayableBrowseLink(rawTarget)) return null;
      const hasWatchLink = Boolean(card.querySelector('a[href^="watch?"], a[href*="/watch?"]'));
      const hasBrowsePrimary = Boolean(
        card.querySelector(
          'a.image-wrapper[href^="browse/"], a.image-wrapper[href^="playlist?"], a.image-wrapper[href^="channel/"], ' +
          '.title a[href^="browse/"], .title a[href^="playlist?"], .title a[href^="channel/"]',
        ),
      );
      const isTapPlayCard = !hasBrowsePrimary && Boolean(card.querySelector('ytmusic-play-button-renderer'));
      if (!hasWatchLink && !isTapPlayCard) {
        return null;
      }
    }
    const thumbWrap =
      card.querySelector<HTMLElement>('.image-wrapper') ??
      card.querySelector<HTMLElement>('ytmusic-thumbnail-renderer');
    const img = thumbWrap?.querySelector<HTMLImageElement>('img') ?? card.querySelector<HTMLImageElement>('img');
    return { item: card, kind: 'card', thumbWrap, img };
  }

  // 2. Queue items in the right-side player panel
  const queueItem = rawTarget.closest<HTMLElement>('ytmusic-player-queue-item');
  if (queueItem) {
    if (queueItem.hasAttribute('data-tempo-queue-dragged')) return null;
    if (!inPlayOverlay && isNonPlayableBrowseLink(rawTarget)) return null;
    const thumbWrap =
      queueItem.querySelector<HTMLElement>('.thumbnail-overlay, ytmusic-thumbnail-renderer, .left-items') ??
      queueItem;
    const img = queueItem.querySelector<HTMLImageElement>('img');
    return { item: queueItem, kind: 'queue', thumbWrap, img };
  }

  // 3. List rows (Quick picks, playlists, albums, search results, liked songs)
  const row = rawTarget.closest<HTMLElement>('ytmusic-responsive-list-item-renderer');
  if (row) {
    if (!inPlayOverlay) {
      if (isNonPlayableBrowseLink(rawTarget)) return null;
      const hasPlayable =
        Boolean(row.querySelector('ytmusic-play-button-renderer')) ||
        Boolean(row.querySelector('a[href^="watch?"], a[href*="/watch?"]'));
      if (!hasPlayable) return null;
    }
    const thumbWrap =
      row.querySelector<HTMLElement>('ytmusic-thumbnail-renderer, .thumbnail-overlay, .left-items') ??
      row;
    const img = row.querySelector<HTMLImageElement>('img');
    return { item: row, kind: 'row', thumbWrap, img };
  }

  // 4. Top result / featured card shelves in search & browse
  const shelfCard = rawTarget.closest<HTMLElement>(
    'ytmusic-card-shelf-renderer, ytmusic-music-two-column-item-renderer',
  );
  if (shelfCard) {
    if (!inPlayOverlay) {
      if (isNonPlayableBrowseLink(rawTarget)) return null;
      const watchLink = shelfCard.querySelector<HTMLAnchorElement>('a[href^="watch?"], a[href*="/watch?"]');
      if (!watchLink) return null;
    }
    const thumbWrap = shelfCard.querySelector<HTMLElement>('ytmusic-thumbnail-renderer, .thumbnail-container');
    const img = thumbWrap?.querySelector<HTMLImageElement>('img') ?? shelfCard.querySelector<HTMLImageElement>('img');
    return { item: shelfCard, kind: 'shelf-card', thumbWrap, img };
  }

  return null;
}

function getPlayerBarTargetRect(): { left: number; top: number; width: number; height: number; el: HTMLElement | null } {
  const thumbWrap = document.querySelector<HTMLElement>(
    'ytmusic-player-bar .thumbnail-image-wrapper, ytmusic-miniplayer .ytmusicTrackInfoThumbnailWrapper',
  );
  if (thumbWrap) {
    const r = thumbWrap.getBoundingClientRect();
    if (r.width >= 28 && r.height >= 28 && r.bottom > window.innerHeight - 160) {
      return { left: r.left, top: r.top, width: r.width, height: r.height, el: thumbWrap };
    }
  }
  const isRtl = document.documentElement.dir === 'rtl';
  const size = window.innerWidth <= 760 ? 37 : 52;
  return {
    left: isRtl ? window.innerWidth - 16 - size : 16,
    top: window.innerHeight - 16 - size,
    width: size,
    height: size,
    el: thumbWrap,
  };
}

function parseBorderRadiusPx(el: HTMLElement | null, fallback: number): number {
  if (!el) return fallback;
  const raw = Number.parseFloat(getComputedStyle(el).borderTopLeftRadius);
  return Number.isFinite(raw) && raw >= 0 ? raw : fallback;
}

export function mountTempoSongClick() {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let activePressEl: HTMLElement | null = null;
  let pressStartX = 0;
  let pressStartY = 0;
  let pressPointerId = -1;
  let lastPointerDragged = false;
  let activeFlyEl: HTMLElement | null = null;
  let activeDockTimer: number | undefined;

  const clearPress = () => {
    if (activePressEl) {
      activePressEl.removeAttribute('data-tempo-song-press');
      activePressEl = null;
    }
    pressPointerId = -1;
  };

  const cleanupFly = () => {
    if (activeDockTimer !== undefined) {
      window.clearTimeout(activeDockTimer);
      activeDockTimer = undefined;
    }
    if (activeFlyEl) {
      activeFlyEl.remove();
      activeFlyEl = null;
    }
  };

  const triggerDockCatch = (targetEl: HTMLElement | null) => {
    const thumb =
      targetEl?.isConnected
        ? targetEl
        : document.querySelector<HTMLElement>(
            'ytmusic-player-bar .thumbnail-image-wrapper, ytmusic-miniplayer .ytmusicTrackInfoThumbnailWrapper',
          );
    if (!thumb) return;

    // Tactile cushioned catch pulse on the bottom player bar thumbnail (GPU-composited only).
    thumb.animate(
      [
        { transform: 'scale(1)' },
        { transform: 'scale(1.11)', offset: 0.36 },
        { transform: 'scale(0.97)', offset: 0.72 },
        { transform: 'scale(1)' },
      ],
      {
        duration: 320,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      },
    );

    const rect = thumb.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 20) return;

    const ring = document.createElement('div');
    ring.className = 'tempo-song-dock-ring';
    ring.style.left = `${rect.left}px`;
    ring.style.top = `${rect.top}px`;
    ring.style.width = `${rect.width}px`;
    ring.style.height = `${rect.height}px`;
    document.body.append(ring);

    const anim = ring.animate(
      [
        { transform: 'scale(0.92) translateZ(0)', opacity: 0.85 },
        { transform: 'scale(1.34) translateZ(0)', opacity: 0 },
      ],
      {
        duration: 360,
        easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
        fill: 'forwards',
      },
    );
    const remove = () => ring.remove();
    anim.onfinish = remove;
    anim.oncancel = remove;
  };

  const spawnThumbnailEffects = (
    rect: DOMRect,
    radiusPx: number,
    clickX: number,
    clickY: number,
    includeSheen: boolean,
  ) => {
    const stage = document.createElement('div');
    stage.className = 'tempo-song-fx-stage';
    stage.style.left = `${rect.left}px`;
    stage.style.top = `${rect.top}px`;
    stage.style.width = `${rect.width}px`;
    stage.style.height = `${rect.height}px`;
    stage.style.borderRadius = `${radiusPx}px`;

    // Local coordinates clamped cleanly inside thumbnail bounds
    const insideX = clickX >= rect.left && clickX <= rect.right;
    const insideY = clickY >= rect.top && clickY <= rect.bottom;
    const localX = insideX ? clickX - rect.left : rect.width / 2;
    const localY = insideY ? clickY - rect.top : rect.height / 2;
    const ringSize = Math.max(36, Math.min(rect.width, rect.height) * 0.62);

    const ring = document.createElement('span');
    ring.className = 'tempo-song-ring';
    ring.style.width = `${ringSize}px`;
    ring.style.height = `${ringSize}px`;
    ring.style.left = `${localX - (ringSize / 2)}px`;
    ring.style.top = `${localY - (ringSize / 2)}px`;
    stage.append(ring);

    const ringAnim = ring.animate(
      [
        { transform: 'scale(0.24) translateZ(0)', opacity: 0.92 },
        { transform: 'scale(1.42) translateZ(0)', opacity: 0.44, offset: 0.5 },
        { transform: 'scale(2.15) translateZ(0)', opacity: 0 },
      ],
      {
        duration: 380,
        easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
        fill: 'forwards',
      },
    );

    if (includeSheen) {
      // Subtle delayed inner acoustic echo ring for tactile musical depth on cards.
      const echo = document.createElement('span');
      echo.className = 'tempo-song-ring tempo-song-ring--echo';
      echo.style.width = `${ringSize}px`;
      echo.style.height = `${ringSize}px`;
      echo.style.left = `${localX - (ringSize / 2)}px`;
      echo.style.top = `${localY - (ringSize / 2)}px`;
      stage.append(echo);
      echo.animate(
        [
          { transform: 'scale(0.18) translateZ(0)', opacity: 0 },
          { transform: 'scale(0.35) translateZ(0)', opacity: 0.55, offset: 0.16 },
          { transform: 'scale(1.65) translateZ(0)', opacity: 0 },
        ],
        {
          duration: 360,
          delay: 55,
          easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
          fill: 'forwards',
        },
      );

      const sheen = document.createElement('span');
      sheen.className = 'tempo-song-sheen';
      stage.append(sheen);
      sheen.animate(
        [
          { transform: 'translate3d(-135%, 0, 0) skewX(-20deg)', opacity: 0 },
          { transform: 'translate3d(-15%, 0, 0) skewX(-20deg)', opacity: 0.95, offset: 0.32 },
          { transform: 'translate3d(145%, 0, 0) skewX(-20deg)', opacity: 0 },
        ],
        {
          duration: 320,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          fill: 'forwards',
        },
      );
    }

    document.body.append(stage);
    stage.animate(
      [
        { opacity: 0.95 },
        { opacity: 0.85, offset: 0.52 },
        { opacity: 0 },
      ],
      {
        duration: 420,
        easing: 'ease-out',
        fill: 'forwards',
      },
    );
    const cleanup = () => stage.remove();
    const cleanupTimer = window.setTimeout(cleanup, 440);
    ringAnim.oncancel = () => {
      window.clearTimeout(cleanupTimer);
      cleanup();
    };
  };

  const spawnRowSweep = (rowRect: DOMRect) => {
    const stage = document.createElement('div');
    stage.className = 'tempo-song-row-fx';
    stage.style.left = `${rowRect.left}px`;
    stage.style.top = `${rowRect.top}px`;
    stage.style.width = `${rowRect.width}px`;
    stage.style.height = `${rowRect.height}px`;

    const sweep = document.createElement('span');
    sweep.className = 'tempo-song-row-sweep';
    stage.append(sweep);
    document.body.append(stage);

    const anim = sweep.animate(
      [
        { transform: 'translate3d(-100%, 0, 0)', opacity: 0.85 },
        { transform: 'translate3d(10%, 0, 0)', opacity: 0.72, offset: 0.5 },
        { transform: 'translate3d(115%, 0, 0)', opacity: 0 },
      ],
      {
        duration: 360,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        fill: 'forwards',
      },
    );
    const cleanup = () => stage.remove();
    anim.onfinish = cleanup;
    anim.oncancel = cleanup;
  };

  const launchArtworkFlight = (
    startRect: DOMRect,
    startRadius: number,
    imgSrc: string,
  ) => {
    // Skip flight while compact always-on-top mini-mode overlay is active.
    if (document.documentElement.getAttribute('data-tempo-mini-mode') === 'true') return;
    if (startRect.width < 24 || startRect.height < 24) return;

    const target = getPlayerBarTargetRect();
    const startCx = startRect.left + (startRect.width / 2);
    const startCy = startRect.top + (startRect.height / 2);
    const targetCx = target.left + (target.width / 2);
    const targetCy = target.top + (target.height / 2);
    const dx = targetCx - startCx;
    const dy = targetCy - startCy;
    const dist = Math.hypot(dx, dy);
    if (dist < 48) {
      triggerDockCatch(target.el);
      return;
    }

    cleanupFly();

    const fly = document.createElement('div');
    fly.className = 'tempo-song-fly';
    fly.style.left = `${startRect.left}px`;
    fly.style.top = `${startRect.top}px`;
    fly.style.width = `${startRect.width}px`;
    fly.style.height = `${startRect.height}px`;

    const img = document.createElement('img');
    img.src = imgSrc;
    img.alt = '';
    img.decoding = 'sync';
    fly.append(img);
    document.body.append(fly);
    activeFlyEl = fly;

    // Uniform scale + symmetrical clip-path inset morphs 16:9 video cards into 52x52
    // square player-bar thumbnails with zero aspect-ratio squashing and 100% GPU compositing.
    const minDim = Math.min(startRect.width, startRect.height);
    const targetSize = Math.max(32, Math.min(target.width, target.height));
    const endScale = targetSize / minDim;
    const cropX = Math.max(0, (startRect.width - minDim) / 2);
    const cropY = Math.max(0, (startRect.height - minDim) / 2);
    const endRadiusUnscaled = Math.round(7 / endScale);

    const midScale = 1 + ((endScale - 1) * 0.42);
    const midCropX = cropX * 0.48;
    const midCropY = cropY * 0.48;
    const midRadius = startRadius + ((endRadiusUnscaled - startRadius) * 0.45);
    const arcLift = -Math.min(54, Math.max(18, dist * 0.085));
    const tiltDeg = Math.max(-3.5, Math.min(3.5, dx * 0.004));
    const duration = Math.round(Math.min(460, Math.max(330, 290 + (dist * 0.16))));

    const anim = fly.animate(
      [
        {
          transform: 'translate3d(0px, 0px, 0) scale(0.96) rotate(0deg)',
          clipPath: `inset(0px 0px 0px 0px round ${startRadius.toFixed(1)}px)`,
          opacity: 0.92,
        },
        {
          offset: 0.36,
          transform: `translate3d(${(dx * 0.38).toFixed(1)}px, ${((dy * 0.30) + arcLift).toFixed(1)}px, 0) scale(${midScale.toFixed(4)}) rotate(${tiltDeg.toFixed(2)}deg)`,
          clipPath: `inset(${midCropY.toFixed(1)}px ${midCropX.toFixed(1)}px round ${midRadius.toFixed(1)}px)`,
          opacity: 0.9,
        },
        {
          offset: 0.82,
          transform: `translate3d(${(dx * 0.97).toFixed(1)}px, ${(dy * 0.97).toFixed(1)}px, 0) scale(${(endScale * 1.05).toFixed(4)}) rotate(0deg)`,
          clipPath: `inset(${cropY.toFixed(1)}px ${cropX.toFixed(1)}px round ${endRadiusUnscaled}px)`,
          opacity: 0.65,
        },
        {
          transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${(endScale * 0.95).toFixed(4)}) rotate(0deg)`,
          clipPath: `inset(${cropY.toFixed(1)}px ${cropX.toFixed(1)}px round ${endRadiusUnscaled}px)`,
          opacity: 0,
        },
      ],
      {
        duration,
        easing: 'cubic-bezier(0.18, 0.95, 0.32, 1)',
        fill: 'forwards',
      },
    );

    activeDockTimer = window.setTimeout(() => {
      activeDockTimer = undefined;
      triggerDockCatch(target.el);
    }, Math.round(duration * 0.76));

    const finish = () => {
      if (activeFlyEl === fly) activeFlyEl = null;
      fly.remove();
    };
    anim.onfinish = finish;
    anim.oncancel = finish;
  };

  document.addEventListener(
    'pointerdown',
    (event: PointerEvent) => {
      if (reducedMotion.matches || event.button !== 0) return;
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const resolved = resolveSongTarget(event.target);
      if (!resolved) return;

      clearPress();
      lastPointerDragged = false;
      pressPointerId = event.pointerId;
      pressStartX = event.clientX;
      pressStartY = event.clientY;
      activePressEl = resolved.item;
      resolved.item.setAttribute('data-tempo-song-press', '');
    },
    { capture: true, passive: true },
  );

  document.addEventListener(
    'pointermove',
    (event: PointerEvent) => {
      if (!activePressEl || event.pointerId !== pressPointerId) return;
      if (Math.hypot(event.clientX - pressStartX, event.clientY - pressStartY) > 9) {
        lastPointerDragged = true;
        clearPress();
      }
    },
    { capture: true, passive: true },
  );

  window.addEventListener('pointerup', clearPress, { passive: true });
  window.addEventListener('pointercancel', clearPress, { passive: true });
  window.addEventListener('blur', clearPress, { passive: true });

  document.addEventListener(
    'click',
    (event: MouseEvent) => {
      if (reducedMotion.matches || document.hidden) return;
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;

      // Ignore clicks synthesized right after a pointer drag (e.g. queue reordering).
      if (lastPointerDragged) {
        lastPointerDragged = false;
        return;
      }

      const resolved = resolveSongTarget(event.target);
      if (!resolved) return;

      clearPress();

      const { item, kind, thumbWrap, img } = resolved;
      const thumbEl = thumbWrap ?? img;
      const thumbRect = thumbEl?.getBoundingClientRect();
      const imgSrc = img?.currentSrc || img?.getAttribute('src') || '';
      const hasValidSrc = Boolean(imgSrc && !imgSrc.startsWith('data:'));

      if (kind === 'card' || kind === 'shelf-card') {
        if (thumbEl) {
          thumbEl.animate(
            [
              { transform: 'scale(0.972)' },
              { transform: 'scale(1.026)', offset: 0.45 },
              { transform: 'scale(1)' },
            ],
            {
              duration: 310,
              easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            },
          );
        }
        if (thumbRect && thumbRect.width > 16 && thumbRect.height > 16) {
          const radiusPx = parseBorderRadiusPx(thumbEl, 10);
          spawnThumbnailEffects(thumbRect, radiusPx, event.clientX, event.clientY, true);
          if (hasValidSrc) {
            launchArtworkFlight(thumbRect, radiusPx, imgSrc);
          }
        }
        return;
      }

      // List rows & side-panel queue items
      const rowRect = item.getBoundingClientRect();
      if (rowRect.width > 40 && rowRect.height > 20) {
        spawnRowSweep(rowRect);
      }

      item.animate(
        [
          { transform: 'scale(0.992)' },
          { transform: 'scale(1.004)', offset: 0.45 },
          { transform: 'scale(1)' },
        ],
        {
          duration: 260,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        },
      );

      if (thumbEl && thumbEl !== item) {
        thumbEl.animate(
          [
            { transform: 'scale(0.93)' },
            { transform: 'scale(1.09)', offset: 0.45 },
            { transform: 'scale(1)' },
          ],
          {
            duration: 300,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          },
        );
      }

      if (thumbRect && thumbRect.width > 16 && thumbRect.height > 16) {
        const radiusPx = parseBorderRadiusPx(thumbEl, 6);
        spawnThumbnailEffects(
          thumbRect,
          radiusPx,
          thumbRect.left + (thumbRect.width / 2),
          thumbRect.top + (thumbRect.height / 2),
          false,
        );
        // Glide artwork to bottom player bar for browse/playlist/search rows (not side-panel queue).
        if (kind === 'row' && hasValidSrc) {
          launchArtworkFlight(thumbRect, radiusPx, imgSrc);
        }
      }
    },
    { capture: true, passive: true },
  );
}
