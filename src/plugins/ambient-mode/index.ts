import { t } from '@/i18n';
import { createPlugin } from '@/utils';
import { waitForElement } from '@/utils/wait-for-element';

import { menu } from './menu';
import style from './style.css?inline';
import { type AmbientModePluginConfig } from './types';

const defaultConfig: AmbientModePluginConfig = {
  enabled: false,
  quality: 50,
  buffer: 30,
  interpolationTime: 1500,
  blur: 100,
  size: 100,
  opacity: 1,
  fullscreen: false,
};

const MAX_AMBIENT_FPS = 10;
const MAX_AMBIENT_DIM = 64;
const MIN_AMBIENT_DIM = 24;

export default createPlugin({
  name: () => t('plugins.ambient-mode.name'),
  description: () => t('plugins.ambient-mode.description'),
  restartNeeded: false,
  config: defaultConfig,
  stylesheets: [style],
  menu: menu,

  renderer: {
    interpolationTime: defaultConfig.interpolationTime,
    buffer: defaultConfig.buffer,
    qualityRatio: defaultConfig.quality,
    size: defaultConfig.size,
    blur: defaultConfig.blur,
    opacity: defaultConfig.opacity,
    isFullscreen: defaultConfig.fullscreen,

    unregister: null as (() => void) | null,
    update: null as (() => void) | null,
    interval: null as NodeJS.Timeout | null,
    observer: null as MutationObserver | null,
    visibilityHandler: null as (() => void) | null,
    lastMediaType: null as 'video' | 'image' | null,
    lastVideoSource: null as string | null,
    lastImageSource: null as string | null,

    async start({ getConfig }) {
      const config = await getConfig();
      this.interpolationTime = config.interpolationTime;
      this.buffer = config.buffer;
      this.qualityRatio = config.quality;
      this.size = config.size;
      this.blur = config.blur;
      this.opacity = config.opacity;
      this.isFullscreen = config.fullscreen;

      const songImage = document.querySelector<HTMLImageElement>('#song-image');
      const songVideo = document.querySelector<HTMLDivElement>('#song-video');
      const image = songImage?.querySelector<HTMLImageElement>(
        'yt-img-shadow > img',
      );
      const video = await waitForElement<HTMLVideoElement>(
        '.html5-video-container > video',
      );

      const videoWrapper = document.querySelector(
        '#song-video > .player-wrapper',
      );

      const getCanvasBlurPx = (dim: number) =>
        Math.max(0, Math.min(10, (this.blur / 100) * (dim * 0.14)));

      const applyCanvasStyles = (canvas: HTMLCanvasElement) => {
        if (this.isFullscreen) canvas.classList.add('fullscreen');
        else canvas.classList.remove('fullscreen');

        canvas.style.setProperty('--width', `${this.size}%`);
        canvas.style.setProperty('--height', `${this.size}%`);
        canvas.style.setProperty('--opacity', `${this.opacity}`);
      };

      // Pre-blur album artwork onto a tiny low-res canvas (~30 KB GPU texture) instead of
      // forcing Chromium to allocate a huge full-viewport CSS filter: blur(100px) surface.
      const injectBlurImage = () => {
        if (!songImage || !image) return null;

        this.lastImageSource = image.src;

        const blurCanvas = document.createElement('canvas');
        blurCanvas.classList.add('html5-blur-image', 'html5-blur-canvas');
        const context = blurCanvas.getContext('2d', { alpha: true });

        const renderImage = () => {
          if (!context) return;
          const dim = Math.max(
            MIN_AMBIENT_DIM,
            Math.min(MAX_AMBIENT_DIM, Math.round(this.qualityRatio)),
          );
          const blurPx = getCanvasBlurPx(dim);
          const pad = Math.ceil(blurPx * 2);
          const total = dim + (pad * 2);
          if (blurCanvas.width !== total || blurCanvas.height !== total) {
            blurCanvas.width = total;
            blurCanvas.height = total;
          }

          context.clearRect(0, 0, total, total);
          if (!image.complete || image.naturalWidth === 0) return;

          context.save();
          context.filter = blurPx > 0 ? `blur(${blurPx.toFixed(1)}px)` : 'none';
          context.drawImage(image, pad, pad, dim, dim);
          context.restore();
        };

        this.update = () => {
          applyCanvasStyles(blurCanvas);
          renderImage();
        };
        this.update();

        const onLoad = () => renderImage();
        image.addEventListener('load', onLoad);
        songImage.prepend(blurCanvas);

        return () => {
          image.removeEventListener('load', onLoad);
          blurCanvas.width = 0;
          blurCanvas.height = 0;
          if (blurCanvas.isConnected) blurCanvas.remove();
        };
      };

      const injectBlurVideo = () => {
        if (!songVideo || !video || !videoWrapper) return null;

        this.lastVideoSource = video.src;

        const blurCanvas = document.createElement('canvas');
        blurCanvas.classList.add('html5-blur-canvas');
        const frameCanvas = document.createElement('canvas');

        const context = blurCanvas.getContext('2d', { alpha: true });
        const frameContext = frameCanvas.getContext('2d', { alpha: false });

        let lastEffectWorkId: number | null = null;
        let canvasInterval: NodeJS.Timeout | null = null;
        let drawWidth = 48;
        let drawHeight = 27;
        let pad = 12;
        let hasFirstFrame = false;

        const drawFrame = () => {
          lastEffectWorkId = null;
          if (
            !context ||
            !frameContext ||
            document.hidden ||
            video.paused ||
            video.readyState < 2
          ) {
            return;
          }

          const effectiveFps = Math.max(1, Math.min(this.buffer, MAX_AMBIENT_FPS));
          const blendAlpha = hasFirstFrame
            ? Math.max(
                0.08,
                Math.min(1, (1000 / effectiveFps) / Math.max(200, this.interpolationTime)),
              )
            : 1;
          hasFirstFrame = true;

          // Blend temporally on an opaque tiny canvas, then draw blurred onto the padded output canvas.
          frameContext.globalAlpha = blendAlpha;
          frameContext.drawImage(video, 0, 0, drawWidth, drawHeight);

          const blurPx = getCanvasBlurPx(drawWidth);
          context.clearRect(0, 0, blurCanvas.width, blurCanvas.height);
          context.save();
          context.filter = blurPx > 0 ? `blur(${blurPx.toFixed(1)}px)` : 'none';
          context.drawImage(frameCanvas, pad, pad, drawWidth, drawHeight);
          context.restore();
        };

        const onSync = () => {
          if (document.hidden || video.paused || lastEffectWorkId !== null) {
            return;
          }
          lastEffectWorkId = requestAnimationFrame(drawFrame);
        };

        const stopLoop = () => {
          if (canvasInterval) {
            clearInterval(canvasInterval);
            canvasInterval = null;
          }
          if (lastEffectWorkId !== null) {
            cancelAnimationFrame(lastEffectWorkId);
            lastEffectWorkId = null;
          }
        };

        const startLoop = () => {
          stopLoop();
          if (document.hidden || video.paused) return;
          const effectiveFps = Math.max(1, Math.min(this.buffer, MAX_AMBIENT_FPS));
          canvasInterval = setInterval(onSync, Math.ceil(1000 / effectiveFps));
          onSync();
        };

        this.update = () => {
          const rect = video.getBoundingClientRect();
          const newWidth = Math.floor(video.videoWidth || video.width || rect.width);
          const newHeight = Math.floor(video.videoHeight || video.height || rect.height);

          if (newWidth > 0 && newHeight > 0) {
            drawWidth = Math.max(
              MIN_AMBIENT_DIM,
              Math.min(MAX_AMBIENT_DIM, Math.round(this.qualityRatio)),
            );
            drawHeight = Math.max(
              1,
              Math.min(MAX_AMBIENT_DIM, Math.round((newHeight / newWidth) * drawWidth)),
            );
            const blurPx = getCanvasBlurPx(drawWidth);
            pad = Math.ceil(blurPx * 2);
            const totalW = drawWidth + (pad * 2);
            const totalH = drawHeight + (pad * 2);
            if (frameCanvas.width !== drawWidth || frameCanvas.height !== drawHeight) {
              frameCanvas.width = drawWidth;
              frameCanvas.height = drawHeight;
              hasFirstFrame = false;
            }
            if (blurCanvas.width !== totalW || blurCanvas.height !== totalH) {
              blurCanvas.width = totalW;
              blurCanvas.height = totalH;
            }
          }

          applyCanvasStyles(blurCanvas);
          startLoop();
        };
        this.update();

        const onPause = () => stopLoop();
        const onPlay = () => startLoop();
        const onVisibility = () => {
          if (document.hidden) stopLoop();
          else startLoop();
        };

        // Attach to actual <video> element (play/pause events do not bubble to #song-video).
        video.addEventListener('pause', onPause);
        video.addEventListener('play', onPlay);
        document.addEventListener('visibilitychange', onVisibility);

        videoWrapper.prepend(blurCanvas);

        return () => {
          stopLoop();
          video.removeEventListener('pause', onPause);
          video.removeEventListener('play', onPlay);
          document.removeEventListener('visibilitychange', onVisibility);
          frameCanvas.width = 0;
          frameCanvas.height = 0;
          blurCanvas.width = 0;
          blurCanvas.height = 0;
          if (blurCanvas.isConnected) blurCanvas.remove();
        };
      };

      const isVideoMode = () => {
        const songVideoEl = document.querySelector<HTMLDivElement>('#song-video');
        if (!songVideoEl) {
          this.lastMediaType = 'image';
          return false;
        }

        const isVideo = getComputedStyle(songVideoEl).display !== 'none';
        this.lastMediaType = isVideo ? 'video' : 'image';
        return isVideo;
      };

      const playerPage = document.querySelector<HTMLElement>('#player-page');
      const ytmusicAppLayout = document.querySelector<HTMLElement>('#layout');

      const injectBlurElement = (force?: boolean): boolean | void => {
        if (document.hidden) return;
        const isPageOpen = ytmusicAppLayout?.hasAttribute('player-page-open');
        if (isPageOpen) {
          const isVideo = isVideoMode();
          if (!force) {
            if (
              this.lastMediaType === 'video' &&
              this.lastVideoSource === video?.src
            )
              return false;
            if (
              this.lastMediaType === 'image' &&
              this.lastImageSource === image?.src
            )
              return false;
          }
          this.unregister?.();
          this.unregister =
            (isVideo ? injectBlurVideo() : injectBlurImage()) ?? null;
        } else {
          this.unregister?.();
          this.unregister = null;
        }
      };

      this.observer?.disconnect();
      this.observer = new MutationObserver((mutationsList) => {
        for (const mutation of mutationsList) {
          if (mutation.type === 'attributes') {
            injectBlurElement(true);
            break;
          }
        }
      });

      this.visibilityHandler = () => {
        if (!document.hidden) {
          injectBlurElement(false);
        }
      };
      document.addEventListener('visibilitychange', this.visibilityHandler);

      if (playerPage) {
        this.observer.observe(playerPage, {
          attributes: true,
          attributeFilter: ['open', 'player-page-open', 'style', 'class'],
        });
        if (ytmusicAppLayout) {
          this.observer.observe(ytmusicAppLayout, {
            attributes: true,
            attributeFilter: ['player-page-open'],
          });
        }

        this.interval = setInterval(injectBlurElement, 1500);
        injectBlurElement(true);
      }
    },
    onConfigChange(newConfig) {
      this.interpolationTime = newConfig.interpolationTime;
      this.buffer = newConfig.buffer;
      this.qualityRatio = newConfig.quality;
      this.size = newConfig.size;
      this.blur = newConfig.blur;
      this.opacity = newConfig.opacity;
      this.isFullscreen = newConfig.fullscreen;

      this.update?.();
    },
    stop() {
      this.update = null;
      this.unregister?.();
      this.unregister = null;
      this.observer?.disconnect();
      this.observer = null;
      if (this.visibilityHandler) {
        document.removeEventListener('visibilitychange', this.visibilityHandler);
        this.visibilityHandler = null;
      }
      if (this.interval) {
        clearInterval(this.interval);
        this.interval = null;
      }
    },
  },
});
