import { t } from '@/i18n';
import { createPlugin } from '@/utils';

const HIDDEN_STYLE_ID = 'tempo-perf-hidden-style';
const CACHE_TRIM_INTERVAL_MS = 3 * 60 * 1000;
const TRACK_CHANGES_BEFORE_TRIM = 4;

export default createPlugin({
  name: () => t('plugins.performance-improvement.name'),
  description: () => t('plugins.performance-improvement.description'),
  restartNeeded: false,
  addedVersion: '3.9.X',
  config: {
    enabled: true,
  },
  renderer: {
    trimTimer: null as ReturnType<typeof setInterval> | null,
    hiddenTrimTimer: null as ReturnType<typeof setTimeout> | null,
    visibilityListener: null as (() => void) | null,
    trackListener: null as (() => void) | null,
    trackChangeCount: 0,

    start() {
      if (!document.getElementById(HIDDEN_STYLE_ID)) {
        const style = document.createElement('style');
        style.id = HIDDEN_STYLE_ID;
        style.textContent = `
          :root[data-tempo-hidden] *,
          :root[data-tempo-hidden] *::before,
          :root[data-tempo-hidden] *::after {
            animation-play-state: paused !important;
            transition: none !important;
          }
        `;
        document.head.appendChild(style);
      }

      const trimMemory = () => {
        window.tempoMemory?.clearCache();
      };

      const syncVisibility = () => {
        document.documentElement.toggleAttribute(
          'data-tempo-hidden',
          document.hidden,
        );
        if (this.hiddenTrimTimer) {
          clearTimeout(this.hiddenTrimTimer);
          this.hiddenTrimTimer = null;
        }
        if (document.hidden) {
          this.hiddenTrimTimer = setTimeout(() => {
            this.hiddenTrimTimer = null;
            if (document.hidden) trimMemory();
          }, 2500);
        }
      };

      this.visibilityListener = syncVisibility;
      document.addEventListener('visibilitychange', syncVisibility);
      syncVisibility();

      this.trackChangeCount = 0;
      this.trackListener = () => {
        if (!document.hidden) return;
        this.trackChangeCount += 1;
        if (this.trackChangeCount >= TRACK_CHANGES_BEFORE_TRIM) {
          this.trackChangeCount = 0;
          trimMemory();
        }
      };
      document.addEventListener('peard:src-changed', this.trackListener, true);

      this.trimTimer = setInterval(() => {
        if (document.hidden) trimMemory();
      }, CACHE_TRIM_INTERVAL_MS);
    },

    stop() {
      if (this.trimTimer) {
        clearInterval(this.trimTimer);
        this.trimTimer = null;
      }
      if (this.hiddenTrimTimer) {
        clearTimeout(this.hiddenTrimTimer);
        this.hiddenTrimTimer = null;
      }
      if (this.visibilityListener) {
        document.removeEventListener('visibilitychange', this.visibilityListener);
        this.visibilityListener = null;
      }
      if (this.trackListener) {
        document.removeEventListener(
          'peard:src-changed',
          this.trackListener,
          true,
        );
        this.trackListener = null;
      }
      document.documentElement.removeAttribute('data-tempo-hidden');
      document.getElementById(HIDDEN_STYLE_ID)?.remove();
    },
  },
});
