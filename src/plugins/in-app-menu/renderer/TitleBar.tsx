import { createResource, createSignal, onCleanup, onMount, Show } from 'solid-js';
import { css } from 'solid-styled-components';

import { cacheNoArgs } from '@/providers/decorators';

import { WindowController } from './WindowController';

import type { InAppMenuConfig } from '../constants';
import type { RendererContext } from '@/types/contexts';

const titleStyle = cacheNoArgs(
  () => css`
    -webkit-app-region: drag;
    box-sizing: border-box;

    position: fixed;
    top: 0;
    z-index: 10000000;

    width: 100%;
    height: var(--menu-bar-height, 32px);

    display: flex;
    flex-flow: row;
    justify-content: flex-start;
    align-items: center;
    gap: 4px;

    color: #f1f1f1;
    font-size: 12px;
    padding: 4px 4px 4px var(--offset-left, 4px);
    background-color: var(--titlebar-background-color, #030303);
    user-select: none;

    transition:
      opacity 200ms ease 0s,
      transform 300ms cubic-bezier(0.2, 0, 0.6, 1) 0s,
      background-color 300ms cubic-bezier(0.2, 0, 0.6, 1) 0s;

    &[data-macos='true'] {
      padding: 4px 4px 4px 74px;
    }

    html[data-tempo-player-fullscreen='true'] &:not([data-show='true']) {
      transform: translateY(calc(-1 * var(--menu-bar-height, 32px)));
    }
  `,
);

export type TitleBarProps = {
  ipc: RendererContext<InAppMenuConfig>['ipc'];
  isMacOS?: boolean;
  enableController?: boolean;
};

export const TitleBar = (props: TitleBarProps) => {
  const [nearTop, setNearTop] = createSignal(false);
  const [isMaximized, { refetch }] = createResource(
    async () => (await props.ipc.invoke('window-is-maximized')) as boolean,
  );
  const trackMouse = (event: MouseEvent) => {
    const isNear = event.clientY < 32;
    if (nearTop() !== isNear) setNearTop(isNear);
  };
  let wasScrolled = false;
  const updateScroll = (event: Event) => {
    const layout = event.target;
    if (layout instanceof HTMLElement && layout.id === 'layout' && layout.tagName === 'YTMUSIC-APP-LAYOUT') {
      const scrolled = layout.scrollTop > 20;
      if (scrolled !== wasScrolled) {
        wasScrolled = scrolled;
        layout.classList.toggle('content-scrolled', scrolled);
      }
    }
  };

  onMount(() => {
    const isIntegratedWindowsBar = !props.enableController && !props.isMacOS;
    if (isIntegratedWindowsBar) {
      document.documentElement.dataset.tempoIntegratedTitlebar = 'true';
    }

    const syncYtmShell = () => {
      const hasShell = Boolean(
        document.querySelector('ytmusic-nav-bar') ||
          document.querySelector('ytmusic-app > ytmusic-app-layout#layout'),
      );
      if (hasShell) {
        document.documentElement.dataset.tempoHasYtmShell = 'true';
      } else {
        delete document.documentElement.dataset.tempoHasYtmShell;
      }
      return hasShell;
    };

    let shellObserver: MutationObserver | null = null;
    let layoutFullscreenObserver: MutationObserver | null = null;

    const syncFullscreen = () => {
      const layout = document.querySelector('ytmusic-app-layout#layout');
      const player = document.querySelector('ytmusic-player');
      const isFs = Boolean(
        document.fullscreenElement ||
          layout?.hasAttribute('player-fullscreened') ||
          player?.getAttribute('player-ui-state') === 'FULLSCREEN',
      );
      if (isFs) {
        document.documentElement.dataset.tempoPlayerFullscreen = 'true';
      } else {
        delete document.documentElement.dataset.tempoPlayerFullscreen;
      }
    };

    const attachLayoutFullscreenObserver = () => {
      if (layoutFullscreenObserver) return;
      const layout = document.querySelector('ytmusic-app-layout#layout');
      if (!layout) return;
      layoutFullscreenObserver = new MutationObserver(syncFullscreen);
      layoutFullscreenObserver.observe(layout, {
        attributes: true,
        attributeFilter: ['player-fullscreened'],
      });
      syncFullscreen();
    };

    if (!syncYtmShell()) {
      shellObserver = new MutationObserver(() => {
        if (syncYtmShell()) {
          attachLayoutFullscreenObserver();
          shellObserver?.disconnect();
          shellObserver = null;
        }
      });
      shellObserver.observe(document.documentElement, { childList: true, subtree: true });
    } else {
      attachLayoutFullscreenObserver();
    }

    props.ipc.on('window-maximize', refetch);
    props.ipc.on('window-unmaximize', refetch);
    document.addEventListener('fullscreenchange', syncFullscreen, { passive: true });
    window.addEventListener('mousemove', trackMouse, { passive: true });
    document.addEventListener('scroll', updateScroll, { capture: true, passive: true });
    onCleanup(() => {
      shellObserver?.disconnect();
      layoutFullscreenObserver?.disconnect();
      if (isIntegratedWindowsBar) {
        delete document.documentElement.dataset.tempoIntegratedTitlebar;
      }
      delete document.documentElement.dataset.tempoHasYtmShell;
      delete document.documentElement.dataset.tempoPlayerFullscreen;
      document.removeEventListener('fullscreenchange', syncFullscreen);
      window.removeEventListener('mousemove', trackMouse);
      document.removeEventListener('scroll', updateScroll, true);
    });
  });

  return (
    <nav
      class={titleStyle()}
      data-macos={props.isMacOS}
      data-show={nearTop()}
      data-ytmd-main-panel={true}
      id="ytmd-title-bar-main-panel"
    >
      <Show when={props.enableController}>
        <div style={{ flex: 1 }} />
        <WindowController
          isMaximize={isMaximized()}
          onClose={() => {
            props.ipc.invoke('window-close');
          }}
          onMinimize={() => {
            props.ipc.invoke('window-minimize');
          }}
          onToggleMaximize={async () => {
            await props.ipc.invoke(isMaximized() ? 'window-unmaximize' : 'window-maximize');
            await refetch();
          }}
        />
      </Show>
    </nav>
  );
};
