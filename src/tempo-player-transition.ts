const ANIMATING_ATTR = 'data-tempo-player-animating';
const OPEN_DURATION_MS = 530;
const CLOSE_DURATION_MS = 370;

export function mountTempoPlayerTransition() {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let attachedLayout: HTMLElement | null = null;
  let attrObserver: MutationObserver | null = null;
  let stateTimer: number | null = null;
  let ppTransitionCleanup: (() => void) | null = null;
  let wasOpen = false;

  const clearTimers = () => {
    if (stateTimer !== null) {
      window.clearTimeout(stateTimer);
      stateTimer = null;
    }
    ppTransitionCleanup?.();
    ppTransitionCleanup = null;
  };

  const clearAnimating = (layout: HTMLElement) => {
    clearTimers();
    layout.removeAttribute(ANIMATING_ATTR);
  };

  const attach = (layout: HTMLElement) => {
    attrObserver?.disconnect();
    clearTimers();
    attachedLayout = layout;
    wasOpen = layout.hasAttribute('player-page-open');

    const handleToggle = () => {
      const isOpen = layout.hasAttribute('player-page-open');
      if (isOpen === wasOpen) return;
      wasOpen = isOpen;

      if (
        reducedMotion.matches ||
        document.hidden ||
        layout.hasAttribute('no-animation') ||
        layout.hasAttribute('player-fullscreened') ||
        layout.classList.contains('pip') ||
        layout.hasAttribute('is-mweb-modernization-enabled')
      ) {
        clearAnimating(layout);
        return;
      }

      clearTimers();

      if (isOpen) {
        layout.setAttribute(ANIMATING_ATTR, 'opening');
        stateTimer = window.setTimeout(() => {
          stateTimer = null;
          if (layout.getAttribute(ANIMATING_ATTR) === 'opening') {
            layout.removeAttribute(ANIMATING_ATTR);
          }
        }, OPEN_DURATION_MS);
        return;
      }

      // Closing: hold player-page visibility cleanly for the full slide-down curve
      // before handing visibility back to YouTube Music.
      layout.setAttribute(ANIMATING_ATTR, 'closing');

      const finishClose = () => {
        clearTimers();
        if (layout.getAttribute(ANIMATING_ATTR) === 'closing') {
          layout.removeAttribute(ANIMATING_ATTR);
        }
      };

      const playerPage = layout.querySelector<HTMLElement>(
        ':scope > [slot="player-page"]',
      );
      if (playerPage) {
        const onEnd = (event: TransitionEvent) => {
          if (event.target === playerPage && event.propertyName === 'transform') {
            finishClose();
          }
        };
        playerPage.addEventListener('transitionend', onEnd);
        ppTransitionCleanup = () => {
          playerPage.removeEventListener('transitionend', onEnd);
        };
      }

      stateTimer = window.setTimeout(finishClose, CLOSE_DURATION_MS);
    };

    attrObserver = new MutationObserver(handleToggle);
    attrObserver.observe(layout, {
      attributes: true,
      attributeFilter: ['player-page-open'],
    });
  };

  let discoveryObserver: MutationObserver | null = null;
  const connect = (): boolean => {
    if (attachedLayout?.isConnected) return true;
    const layout = document.querySelector<HTMLElement>('ytmusic-app-layout#layout');
    if (layout && layout !== attachedLayout) {
      attach(layout);
      discoveryObserver?.disconnect();
      discoveryObserver = null;
      return true;
    }
    return false;
  };

  let frame: number | null = null;
  const scheduleConnect = () => {
    if (attachedLayout?.isConnected || frame !== null || document.hidden) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      connect();
    });
  };

  if (!connect()) {
    discoveryObserver = new MutationObserver(scheduleConnect);
    discoveryObserver.observe(document.body, {
      childList: true,
      subtree: true,
    });
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      scheduleConnect();
    } else if (attachedLayout) {
      clearAnimating(attachedLayout);
    }
  });
}
