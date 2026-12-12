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
    if (r.width >= 24 && r.height >= 24 && r.top > window.innerHeight - 180) {
      // If ytmusic-player-bar is currently mid-slide-up (translateY > 0), compensate for its
      // temporary vertical offset so the flying cover targets the exact final resting position.
      const bar = thumbWrap.closest<HTMLElement>('ytmusic-player-bar, ytmusic-miniplayer');
      const barBottom = bar ? bar.getBoundingClientRect().bottom : window.innerHeight;
      const slideOffsetY = Math.max(0, barBottom - window.innerHeight);
      return {
        left: r.left,
        top: r.top - slideOffsetY,
        width: r.width,
        height: r.height,
        el: thumbWrap,
      };
    }
  }
  const isRtl = document.documentElement.dir === 'rtl';
  const size = window.innerWidth <= 760 ? 37 : 48;
  return {
    left: isRtl ? window.innerWidth - 18 - size : 18,
    top: window.innerHeight - 18 - size,
    width: size,
    height: size,
    el: thumbWrap,
  };
}

function formatSafeCssUrl(src: string): string | null {
  if (!/^https?:\/\/[^\s"'()\\<>]+$/i.test(src)) return null;
  return `url("${src}")`;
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
  let activeFlyRaf = 0;
  let activeFlyCleanupTimer: number | undefined;
  let activeDockTimer: number | undefined;
  let activeDockAttrTimer: number | undefined;
  let activeCatchTimer: number | undefined;
  let activeCatchEl: HTMLElement | null = null;
  let fxRoot: HTMLElement | null = null;

  const getFxRoot = (): HTMLElement => {
    if (fxRoot?.isConnected) return fxRoot;
    const existing = document.getElementById('tempo-song-fx-root');
    if (existing) {
      fxRoot = existing;
      return existing;
    }
    const root = document.createElement('div');
    root.id = 'tempo-song-fx-root';
    document.body.append(root);
    fxRoot = root;
    return root;
  };

  const removeOnAnimationEnd = (el: HTMLElement, animEl: HTMLElement, fallbackMs: number) => {
    let removed = false;
    let timerId: number | undefined;
    const cleanup = () => {
      if (removed) return;
      removed = true;
      if (timerId !== undefined) window.clearTimeout(timerId);
      el.remove();
    };
    animEl.addEventListener('animationend', cleanup, { once: true });
    animEl.addEventListener('animationcancel', cleanup, { once: true });
    timerId = window.setTimeout(cleanup, fallbackMs);
  };

  const clearPress = () => {
    if (activePressEl) {
      activePressEl.removeAttribute('data-tempo-song-press');
      activePressEl = null;
    }
    pressPointerId = -1;
  };

  const markPlayerBarDocking = (durationMs: number) => {
    const bar = document.querySelector<HTMLElement>('ytmusic-player-bar, ytmusic-miniplayer');
    if (!bar) return;
    bar.setAttribute('data-tempo-flight-docking', '');
    if (activeDockAttrTimer !== undefined) {
      window.clearTimeout(activeDockAttrTimer);
    }
    activeDockAttrTimer = window.setTimeout(() => {
      activeDockAttrTimer = undefined;
      bar.removeAttribute('data-tempo-flight-docking');
    }, durationMs);
  };

  const cleanupFly = () => {
    if (activeFlyRaf) {
      cancelAnimationFrame(activeFlyRaf);
      activeFlyRaf = 0;
    }
    if (activeFlyCleanupTimer !== undefined) {
      window.clearTimeout(activeFlyCleanupTimer);
      activeFlyCleanupTimer = undefined;
    }
    if (activeDockTimer !== undefined) {
      window.clearTimeout(activeDockTimer);
      activeDockTimer = undefined;
    }
    if (activeFlyEl) {
      activeFlyEl.remove();
      activeFlyEl = null;
    }
  };

  const triggerDockCatch = (targetEl: HTMLElement | null, landedImgSrc?: string) => {
    const thumb =
      targetEl?.isConnected
        ? targetEl
        : document.querySelector<HTMLElement>(
            'ytmusic-player-bar .thumbnail-image-wrapper, ytmusic-miniplayer .ytmusicTrackInfoThumbnailWrapper',
          );
    if (!thumb) return;

    // Seed the player-bar thumbnail wrapper with the landed song's already-cached artwork so
    // YouTube Music clearing <img src=""> while loading never flashes an empty or broken box.
    if (landedImgSrc) {
      const cssUrl = formatSafeCssUrl(landedImgSrc);
      if (cssUrl) {
        thumb.style.setProperty('--tempo-bar-fallback-art', cssUrl);
      }
      const barImg = thumb.querySelector<HTMLImageElement>('img');
      if (barImg && (!barImg.getAttribute('src') || !barImg.complete || barImg.naturalWidth === 0)) {
        barImg.setAttribute('data-tempo-img-empty', 'true');
      }
    }

    // Tactile cushioned catch pulse on the bottom player bar thumbnail (100% native GPU CSS @keyframes).
    if (activeCatchEl && activeCatchEl !== thumb) {
      activeCatchEl.removeAttribute('data-tempo-dock-catch');
    }
    if (activeCatchTimer !== undefined) {
      window.clearTimeout(activeCatchTimer);
    }
    thumb.removeAttribute('data-tempo-dock-catch');
    activeCatchEl = thumb;
    requestAnimationFrame(() => {
      if (activeCatchEl !== thumb || !thumb.isConnected) return;
      thumb.setAttribute('data-tempo-dock-catch', '');
      activeCatchTimer = window.setTimeout(() => {
        activeCatchTimer = undefined;
        thumb.removeAttribute('data-tempo-dock-catch');
        if (activeCatchEl === thumb) activeCatchEl = null;
      }, 340);
    });

    const rect = thumb.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 20) return;

    const ring = document.createElement('div');
    ring.className = 'tempo-song-dock-ring';
    ring.style.left = `${rect.left.toFixed(1)}px`;
    ring.style.top = `${rect.top.toFixed(1)}px`;
    ring.style.width = `${rect.width}px`;
    ring.style.height = `${rect.height}px`;
    removeOnAnimationEnd(ring, ring, 420);
    getFxRoot().append(ring);
  };

  const spawnThumbnailEffects = (
    rect: DOMRect,
    radiusPx: number,
    clickX: number,
    clickY: number,
  ) => {
    const stage = document.createElement('div');
    stage.className = 'tempo-song-fx-stage';
    stage.style.width = `${rect.width}px`;
    stage.style.height = `${rect.height}px`;
    stage.style.borderRadius = `${radiusPx}px`;
    stage.style.transform = `translate3d(${rect.left.toFixed(1)}px, ${rect.top.toFixed(1)}px, 0)`;

    const insideX = clickX >= rect.left && clickX <= rect.right;
    const insideY = clickY >= rect.top && clickY <= rect.bottom;
    const localX = insideX ? clickX - rect.left : rect.width / 2;
    const localY = insideY ? clickY - rect.top : rect.height / 2;
    const ringSize = Math.max(34, Math.min(rect.width, rect.height) * 0.56);

    const ring = document.createElement('span');
    ring.className = 'tempo-song-ring';
    ring.style.width = `${ringSize}px`;
    ring.style.height = `${ringSize}px`;
    ring.style.left = `${localX - (ringSize / 2)}px`;
    ring.style.top = `${localY - (ringSize / 2)}px`;
    stage.append(ring);

    removeOnAnimationEnd(stage, ring, 380);
    getFxRoot().append(stage);
  };

  const spawnRowSweep = (rowRect: DOMRect) => {
    const stage = document.createElement('div');
    stage.className = 'tempo-song-row-fx';
    stage.style.width = `${rowRect.width}px`;
    stage.style.height = `${rowRect.height}px`;
    stage.style.transform = `translate3d(${rowRect.left.toFixed(1)}px, ${rowRect.top.toFixed(1)}px, 0)`;

    const sweep = document.createElement('span');
    sweep.className = 'tempo-song-row-sweep';
    stage.append(sweep);
    removeOnAnimationEnd(stage, sweep, 380);
    getFxRoot().append(stage);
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
      triggerDockCatch(target.el, imgSrc);
      return;
    }

    cleanupFly();

    // Build a 3-layer nested 100% native CSS GPU-composited flight (ZERO Element.animate() calls
    // so YouTube Music's Polymer web-animations-next-lite JS polyfill NEVER hijacks it onto rAF!):
    //  - flyX animates ONLY horizontal translate3d via @keyframes tempo-fly-x
    //  - flyY animates ONLY vertical translate3d via @keyframes tempo-fly-y
    //  - flyCard animates ONLY scale, subtle bank rotation, and landing crossfade via @keyframes tempo-fly-card
    // Because every animated property is strictly native CSS transform/opacity, Chromium executes
    // the entire curved trajectory on the GPU Compositor Thread at locked 180 FPS even while
    // YouTube Music's JS main thread loads the track!
    const size = Math.round(Math.min(startRect.width, startRect.height));
    const targetSize = Math.max(32, Math.min(target.width, target.height));
    const endScale = targetSize / size;
    const startLeft = startCx - (size / 2);
    const startTop = startCy - (size / 2);
    const endLeft = targetCx - (size / 2);
    const endTop = targetCy - (size / 2);
    const flightRadius = Math.min(18, Math.max(startRadius, Math.round(size * 0.075)));
    const duration = Math.round(Math.min(520, Math.max(380, 340 + (dist * 0.14))));

    const flyX = document.createElement('div');
    flyX.className = 'tempo-song-fly tempo-song-fly-x';
    flyX.style.width = `${size}px`;
    flyX.style.height = `${size}px`;

    const flyY = document.createElement('div');
    flyY.className = 'tempo-song-fly-y';

    const flyCard = document.createElement('div');
    flyCard.className = 'tempo-song-fly-card';
    flyCard.style.borderRadius = `${flightRadius}px`;

    const img = document.createElement('img');
    img.src = imgSrc;
    img.alt = '';
    img.decoding = 'async';
    img.onerror = () => {
      if (activeFlyEl === flyX) activeFlyEl = null;
      flyX.remove();
    };
    flyCard.append(img);
    flyY.append(flyCard);
    flyX.append(flyY);

    // Defer appending by 1 animation frame so YouTube Music's synchronous click/navigation dispatch
    // finishes BEFORE the CSS animations begin at t = 0ms (prevents Frame-1 teleporting).
    markPlayerBarDocking(duration + 280);
    activeFlyEl = flyX;

    activeFlyRaf = requestAnimationFrame(() => {
      activeFlyRaf = 0;
      if (activeFlyEl !== flyX) return;

      // Re-sample player-bar thumbnail in case YTM just revealed the bar on this click.
      const liveTarget = getPlayerBarTargetRect();
      const liveEndLeft = (liveTarget.left + (liveTarget.width / 2)) - (size / 2);
      const liveEndTop = (liveTarget.top + (liveTarget.height / 2)) - (size / 2);
      const liveTargetSize = Math.max(32, Math.min(liveTarget.width, liveTarget.height));
      const liveEndScale = liveTargetSize / size;
      const finalEndLeft = Number.isFinite(liveEndLeft) ? liveEndLeft : endLeft;
      const finalEndTop = Number.isFinite(liveEndTop) ? liveEndTop : endTop;
      const finalEndScale = Number.isFinite(liveEndScale) && liveEndScale > 0 ? liveEndScale : endScale;
      const liveDx = finalEndLeft - startLeft;
      const liveDy = finalEndTop - startTop;

      // Pair distinct X and Y cubic-beziers for a mathematically continuous C-infinity parabolic arc
      // whenever moving diagonally into the bottom player bar (zero intermediate kinks).
      const isDiagonalDown = Math.abs(liveDx) >= 72 && liveDy >= 72;
      const xEasing = isDiagonalDown
        ? 'cubic-bezier(0.26, 0.76, 0.30, 1)'
        : 'cubic-bezier(0.24, 0.84, 0.30, 1)';
      const yEasing = isDiagonalDown
        ? 'cubic-bezier(0.46, 0.06, 0.24, 1)'
        : 'cubic-bezier(0.26, 0.84, 0.32, 1)';

      const tiltDeg = Math.abs(liveDx) >= 72
        ? Math.max(-3.2, Math.min(3.2, liveDx * 0.0038))
        : 0;
      const liftScale = size <= 64
        ? 1.1
        : Math.max(finalEndScale, Math.min(1.03, 1 + ((finalEndScale - 1) * 0.12)));

      flyX.style.setProperty('--fly-dur', `${duration}ms`);
      flyX.style.setProperty('--fly-sx', `${startLeft.toFixed(1)}px`);
      flyX.style.setProperty('--fly-ex', `${finalEndLeft.toFixed(1)}px`);
      flyX.style.setProperty('--fly-xe', xEasing);
      flyX.style.setProperty('--fly-sy', `${startTop.toFixed(1)}px`);
      flyX.style.setProperty('--fly-ey', `${finalEndTop.toFixed(1)}px`);
      flyX.style.setProperty('--fly-ye', yEasing);
      flyX.style.setProperty('--fly-s1', liftScale.toFixed(4));
      flyX.style.setProperty('--fly-s2', (finalEndScale * 1.03).toFixed(4));
      flyX.style.setProperty('--fly-s3', (finalEndScale * 0.98).toFixed(4));
      flyX.style.setProperty('--fly-tilt', `${tiltDeg.toFixed(2)}deg`);

      const finish = () => {
        if (activeFlyCleanupTimer !== undefined) {
          window.clearTimeout(activeFlyCleanupTimer);
          activeFlyCleanupTimer = undefined;
        }
        if (activeFlyEl === flyX) activeFlyEl = null;
        flyX.remove();
      };
      flyX.addEventListener('animationend', (ev) => {
        if (ev.target === flyX) finish();
      });
      activeFlyCleanupTimer = window.setTimeout(finish, duration + 180);

      markPlayerBarDocking(duration + 260);
      getFxRoot().append(flyX);

      activeDockTimer = window.setTimeout(() => {
        activeDockTimer = undefined;
        triggerDockCatch(liveTarget.el, imgSrc);
      }, Math.round(duration * 0.84));
    });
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
      const hasValidSrc = Boolean(
        imgSrc &&
        /^https?:\/\//i.test(imgSrc) &&
        img &&
        img.complete &&
        img.naturalWidth > 0,
      );

      if (kind === 'card' || kind === 'shelf-card') {
        if (thumbRect && thumbRect.width > 16 && thumbRect.height > 16) {
          const radiusPx = parseBorderRadiusPx(thumbEl, 10);
          spawnThumbnailEffects(thumbRect, radiusPx, event.clientX, event.clientY);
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

      if (thumbRect && thumbRect.width > 16 && thumbRect.height > 16) {
        const radiusPx = parseBorderRadiusPx(thumbEl, 6);
        spawnThumbnailEffects(
          thumbRect,
          radiusPx,
          thumbRect.left + (thumbRect.width / 2),
          thumbRect.top + (thumbRect.height / 2),
        );
        // Glide artwork to bottom player bar for browse/playlist/search rows (not side-panel queue).
        if (kind === 'row' && hasValidSrc) {
          launchArtworkFlight(thumbRect, radiusPx, imgSrc);
        }
      }
    },
    { capture: true, passive: true },
  );

  if (document.body) {
    getFxRoot();
  }
}
