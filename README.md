# Tempo Desktop

**Version `0.0.4` (`v0.0.4`)** · A custom **YouTube Music** and **Spotify** desktop client for **Windows x64**, built on Electron and forked from [Pear Desktop](https://github.com/pear-devs/pear-desktop) (revision `3337446`) under the [MIT License](license).

> [!IMPORTANT]
> **Disclaimer:** This is an independent, unofficial open-source project and is not affiliated with, endorsed by, or connected to Google LLC, YouTube, or Spotify AB. Product names, logos, and trademarks belong to their respective owners and are used for identification purposes only. You use this software at your own risk.

---

## Features

- **Custom Player Layout:** Centered playback bar with smooth drag-and-scrub progress slider, horizontal volume slider, **Song / Video** capsule switcher, draggable + click-to-play queue ordering, and segmented sidebar navigation slider.
- **Built-in Spotify Mode:** Switch between YouTube Music and the official Spotify Web Player inside the same window from the left sidebar (powered by Microsoft Edge WebView2 Runtime), unloading YouTube Music while Spotify is active to save RAM and automatically restoring the last used mode on startup.
- **Synced Lyrics:** Preconfigured with **LRCLib** (default) and **YTMusic** providers, with lazy on-demand romanization.
- **In-App Settings:** Open via the **Settings** button below Library or with `Ctrl+,`, showing the active app version (`Tempo Desktop · Version 0.0.4`), custom CSS theme loading, automatic update checking, and selectable app icons (`Tempo`, `Automatic` matching active YTM/Spotify mode, `Spotify`, `YouTube Music`).

---

## What's New in Version 0.0.4 (Auto-Update Test Release)

- **Automatic GitHub Releases Updater (Setup & Portable):** Checks GitHub Releases on startup (configurable in **Settings → Options → Updates**) and asks before downloading, verifying SHA-512 checksums, updating Setup or Portable automatically, and relaunching Tempo Desktop.
- **Isolated Native Spotify Runtime:** Runs Spotify inside Tempo's private runtime and cache directory without modifying the installed Spotify app, with tactile animated progress bar scrubbing/click-to-seek and clear Microsoft Store detection guidance.

## What's New in Version 0.0.3

- **Major Memory & GPU Optimization:**
  - Shrunk the renderer bundle by **92%** (`3.61 MB → 286 KB`) by removing unused `mdui` / `@mdui/icons` / `lit` web components and moving `synced-lyrics` CJK/Thai/Indic romanization dictionaries to lazy on-demand backend imports.
  - Rewrote **Ambient Mode** to pre-blur artwork and video on a tiny low-resolution canvas (~30 KB) instead of allocating massive full-viewport CSS `filter: blur(100px)` GPU surfaces and 30 FPS `getImageData` readbacks; fixed video pause/hidden pausing and observer cleanup.
  - Replaced `performance-improvement` DOM-pooling / WebGL-leaking userscripts (`rm3`, `cpu-tamer`) with lightweight hidden-window animation pausing and idle/minimized Blink + V8 cache reclamation.
  - Added lazy `AudioContext` initialization, skipped unused full-res thumbnail `NativeImage` decoding when no backend consumer is active, capped lyrics cache size, paused hidden lyrics polling, and throttled `MutationObserver`s across UI scripts with visibility recovery.
  - Added safe Chromium & WebView2 memory optimizations (disabled unused WebGL/3D/SkiaGraphite/WebGPU/BackForwardCache/background services, V8 heap tuning & idle GC) while preserving full GPU rasterization and native compositor tile memory budgets for artifact-free high-DPI rendering.
  - Unloaded YouTube Music to a lightweight static backdrop page while **Spotify Mode** is active and added `MemoryUsageTargetLevel.Low` when Spotify is minimized/hidden.
  - Removed unused `@ffmpeg.wasm/core-mt` from packaged Windows builds.
- **Faster Startup:**
  - Showed the window immediately with its dark `#131315` surface, added `session.preconnect()` for YouTube Music hosts, loaded main plugins reliably before `loadURL()`, deferred menu/icon building and Windows shortcut/protocol/login-item registration, and removed `node-html-parser` from main startup (`dist/main/index.js` shrunk by 37%).
  - Preserved V8 disk code caches & GPU shader disk caches for fast warm starts and overlapped `i18n` loading with HTML parsing in the renderer.
  - Optimized Spotify WebView2 launch by lazily registering adblock filters per domain (0 COM calls when disabled, 30 vs 167 when enabled) and loading scripts/assets in parallel.
- **Smooth Player Open / Close Animation & Visual Polish (YouTube Music):**
  - Added GPU-composited (`transform` + `opacity`) open/close sheet choreography with exponential easing, subtle background depth recession, staggered artwork/switcher/side-panel motion, smooth ambient-mode fade-in, springy chevron flip, and an in-place corner miniplayer bloom (with full `prefers-reduced-motion` support).
  - Redesigned the **Song / Video** switcher (above the player and in the player bar), right-panel tabs, station header card with dark **Save** button, and filter chips (with soft horizontal edge fade), plus hid the empty search suggestion box when no suggestions are present.
  - Added **Dynamic Album Color Accent** (`Options → Visual Tweaks → Dynamic album color accent`, enabled by default), extracting the dominant vibrant hue from the active track artwork on a tiny 24×24 canvas to smoothly re-theme active pills, tabs, glows, search focus, and the mini-player (falling back to classic Tempo rose for monochrome art).
  - Unified remaining YouTube Music UI elements into Tempo's dark-glass aesthetic: Home/Browse mood chips with right-edge fade, elevated context menus with pop-in animation, shelf *Play all / More* pills & carousel arrows, card artwork hover polish, and dark-glass toast notifications.
  - Added **Compact Floating Mini-Player (Always on Top)** (`Ctrl+Shift+M`, player-bar toggle button, or *View* menu): a sleek `408×148` always-on-top widget with album art, scrubbable timeline, Play/Pause/Prev/Next/Like controls, dynamic album glow, drag strip, and one-click/`Esc` restore that preserves normal window size and maximized state.
  - Added **Interactive Transport, Volume, Track Transitions & Queue Equalizer**: springy hover/press feedback, play/pause ring ripple, directional prev/next icon recoil, 360° repeat spin, shuffle hop, like/dislike pop, smooth 60fps progress interpolation, dynamic-accent glowing progress & always-accessible volume sliders with mouse-wheel control and floating glass tooltips, directional track-change choreography on artwork/title/artist (in both the main bar and mini-player), and animated dynamic-accent equalizer bars on the active queue item (with full `prefers-reduced-motion` support).

---

## Download & Run (Windows x64)

Depending on the release format in **Releases**, choose one of the following:

- **`Tempo-Desktop-Portable-0.0.4-x64.exe`** — Single standalone executable that launches directly without installation.
- **`Tempo-Desktop-Setup-0.0.4-x64.exe`** — Standard Windows installer with Start Menu shortcut and uninstaller.
- **`Tempo-Desktop-win-x64.zip`** — Portable archive; extract the entire folder and run `Tempo Desktop.exe`.

> [!NOTE]
> **Windows Defender SmartScreen:** Executables are not signed with a commercial code-signing certificate. On first launch, Windows may display *"Windows protected your PC"* — click **More info → Run anyway**.

---

## Build from Source (Windows x64)

### Prerequisites
- **Node.js 22+** (Node 24 recommended)
- **pnpm 11+**
- **Windows 10 / 11 x64** (uses the built-in .NET Framework 4 `csc.exe` compiler to build `SpotifyHost.exe`; Spotify mode requires Microsoft Edge WebView2 Runtime)

### Commands

```powershell
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck

# Unpacked folder build -> pack/win-unpacked/Tempo Desktop.exe
pnpm dist:win:dir

# Single executables for GitHub Releases -> pack/
pnpm dist:win:installer   # -> pack/Tempo-Desktop-Setup-0.0.4-x64.exe
pnpm dist:win:portable    # -> pack/Tempo-Desktop-Portable-0.0.4-x64.exe
pnpm dist:win             # -> both installer and portable executables
```

Additional implementation notes are available in [TEMPO.md](TEMPO.md).

---

## License

Based on **Pear Desktop** (`Copyright (c) th-ch`, https://github.com/pear-devs/pear-desktop) under the [MIT License](license).
On Windows, `SpotifyHost.exe` bundles Microsoft Edge WebView2 SDK assemblies (see `LICENSE-WebView2.txt` in the distribution package).
