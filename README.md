# Tempo Desktop

**Version `0.0.7` (`v0.0.7`)** · A custom **YouTube Music** and **Spotify** desktop client for **Windows x64**, built on Electron and forked from [Pear Desktop](https://github.com/pear-devs/pear-desktop) (revision `3337446`) under the [MIT License](license).

> [!IMPORTANT]
> **Disclaimer:** This is an independent, unofficial open-source project and is not affiliated with, endorsed by, or connected to Google LLC, YouTube, or Spotify AB. Product names, logos, and trademarks belong to their respective owners and are used for identification purposes only. You use this software at your own risk.

---

## Features

- **Custom Player Layout:** Centered playback bar with smooth drag-and-scrub progress slider, horizontal volume slider, **Song / Video** capsule switcher, draggable + click-to-play queue ordering, and segmented sidebar navigation slider.
- **Built-in Native Spotify Mode:** Switch between YouTube Music and the native Windows Spotify desktop app inside the same window from the left sidebar using a 100% isolated Tempo runtime and private cache (never modifying your installed Spotify), unloading YouTube Music while Spotify is active to save RAM and automatically restoring the last used mode on startup.
- **Synced Lyrics:** Preconfigured with **LRCLib** (default) and **YTMusic** providers, with lazy on-demand romanization.
- **In-App Settings & Auto-Updates:** Open via the **Settings** button below Library or with `Ctrl+,`, showing the active app version (`Tempo Desktop · Version 0.0.7`), automatic GitHub Releases update checking for both Setup and Portable builds, custom CSS theme loading, and selectable app icons (`Tempo`, `Automatic` matching active YTM/Spotify mode, `Spotify`, `YouTube Music`).

---

## What's New in Version 0.0.7

- **Safe In-App Spotify Updater (`Update Spotify` / `Aktualizovat Spotify`):**
  - Intercepts clicks on Spotify's in-app update button (top navigation bar and About dialog) before Spotify's built-in updater can collide with Tempo's isolated runtime.
  - Displays a clean in-Tempo **Updating Spotify…** screen, shuts down all `Spotify.exe` processes to eliminate file locks and Error 24, runs the official installer silently (`/silent /skip-app-launch`), re-syncs and re-patches Tempo's private runtime, and seamlessly reopens updated Spotify inside Tempo.
- **4K / High-DPI Spotify Scrolling & Artist Banner Stability:**
  - Removed overly restrictive Chromium/CEF GPU tile memory (`192 MB`) and raster-thread caps that caused checkerboard tile corruption during fast 4K scrolling.
  - Scoped `content-visibility` strictly to Home shelves, stopped stripping `will-change` from carousel cards, and prevented artist/album grid containers from re-animating during scroll so artist banners stay rock-solid.
- **Hardened Top-Edge Window Dragging (Spotify Mode):**
  - Added invisible layered edge guards (`EdgeGuardStrip`) above the embedded Spotify child window and Windows 8/10/11 compatibility manifest declarations so dragging downward from Spotify's top header edge always moves Tempo smoothly without child resize hijacks or flickering titlebars.
- **Faster Application Startup (YouTube Music & Spotify):**
  - Lazy-loaded non-critical main-process modules, overlapped initial `loadURL` with window presentation, and prelaunched `SpotifyHost` plus isolated runtime verification in parallel with Electron boot.
- **Silky GPU Song-to-Player Cover Flight (YouTube Music):**
  - Rebuilt the track-click cover-art transition into the player bar as a native GPU-composited CSS arc and removed root `:has()` style recalculations.
  - Hid the broken empty player-bar thumbnail placeholder during playback launch and handed off cached cover artwork cleanly on flight landing.

## What's New in Version 0.0.6

- **Integrated Top-Bar Window Controls & Seamless Window Dragging (Spotify Mode):**
  - Integrated Tempo Desktop's native Windows minimize, maximize, and close controls directly into Spotify's `64px` top navigation bar — removing the extra black strip above the header.
  - Fixed dragging and double-click maximize/restore from Spotify's top header bar so dragging always moves Tempo's outer window smoothly — including directly from a maximized state without having to unmaximize first.
- **Overhauled Spotify Ad-Blocker (`1.3.12+`):**
  - Updated ad interception and audio/banner blocking to work reliably with Spotify Desktop `1.3.12+` (Esperanto, ProductState, AdManagers, and DOM ad-card filtering).
- **180 Hz Native GPU Scrolling, Zero Pop-In & Faster Navigation:**
  - Restored Chromium's multi-threaded GPU compositor scrolling with zero global non-passive `wheel` listeners for buttery 180 Hz scrolling without frame jumps.
  - Eliminated fast-scroll shelf and cover-art pop-in in both Spotify and YouTube Music (disabled off-screen `content-visibility` skipping, promoted lazy covers to eager decoding, and removed the 250ms cover fade-in delay).
  - Sped up artist/playlist loads and interactions across both modes via in-place preload pruning (zero `contextBridge` cloning), narrowed `MutationObserver`s, `<link rel="preconnect">` hints, and a zero-clone Pathfinder fetch fast-path.
- **180 FPS Real-Time Spotify Volume Slider:**
  - Eliminated severe volume-slider drag stutter caused by Spotify's per-pixel `<svg id="volume-icon">` React remounts and global `:has()` style invalidation — dropping drag frame time from `77.8 ms` (~13 FPS) to **`5.6 ms` (180 FPS)** with real-time 40 Hz audio updates, zero-layout GPU tooltips, accurate ±5 % wheel stepping, and zero `:has()` CSS selectors left in Tempo's Spotify stylesheet.
- **Clean Mount-Triggered Page & Return-to-Home Animations (Spotify & YouTube Music):**
  - Added restrained GPU-composited entrance animations when opening Artist, Playlist, Album, Mix, and Search pages (including same-node phase replay across consecutive artist pages) plus a clean staggered cascade when returning to Home.
- **Lower RAM Footprint (~43 % Less Private Working Set):**
  - Added selective cold-process working-set trimming for Spotify helper processes (`browser`, `CdmServiceBroker`, `NetworkService`, `StorageService`, `crashpad`) while keeping active `renderer`, `gpu-process`, and `audio` 100 % hot in RAM so scrolling and playback never stutter.
  - Deferred YouTube Music main plugins and YTM preconnect sockets when starting in Spotify mode, cleared 400+ permanently promoted idle `will-change` GPU layers, added quiet idle V8 GC, and tuned Electron/CEF heap and cache budgets (`~810 MB → 460 MB` Private WS; `1,271 MB → 710 MB` total Working Set).

## What's New in Version 0.0.5

- **Unified Ambient Obsidian Chrome for Spotify (Top Bar, Search, Your Library, Queue & Now Playing View):**
  - **Top Navigation Bar & Search Pill:** Subtle crossfading album-color ambient wash in `#global-nav-bar`, optically aligned `44px` controls, modern smoked obsidian search pill with dynamic-accent focus state, and matching dark search suggestions dropdown floating cleanly above the main view.
  - **Left Sidebar (`Your Library` / `Tvoje knihovna`):** Quiet top-down album ambient wash, smoked `+ Create` pill and filter chips, rounded inline library search input with dynamic focus ring, refined hover/selected row surfaces, `7px` cover rounding preserving circular `50%` artist avatars, smoked placeholder tiles for empty playlists, and full collapsed icon-rail support.
  - **Right Sidebar (`Queue` / `Fronta` & `Recently Played`):** Subtle top-down album ambient wash, dynamic-accent active tab indicator, editorial uppercase section headers, smoked `Now Playing` spotlight card without loud borders, calm upcoming rows, unified `7px` artwork & hover scrim rounding, and thin scrollbar.
  - **Right Sidebar (`Now Playing View` / `Právě hraje`):** Matching obsidian panel with top album ambient wash, transparent-to-frosted-glass header on scroll, crisp `12px` media framing for both video and Canvas/audio modes, frosted `Switch to Audio / Video` pill, smoked `About the Artist` card with seamless photo-to-bio fade, and unified `14px` elevation for Credits, Merch, Lyrics Preview, and Next-in-Queue cards.
  - **Reliable Right-Panel Detection:** Tracks Spotify's `right-sidebar` grid container directly so switching between Queue and Now Playing View stays responsive after startup.
- **Spotify Audio Quality Refinements:**
  - Set **Automatic** (`Automaticky`) as the first option and first-launch default, removed the redundant auto-adjust quality toggle, added immediate track reload when upgrading or playing uncached tracks, and added cache-aware quality pill & telemetry reporting when a track plays from local cache.

## What's New in Version 0.0.4

- **GitHub Releases Auto-Updater (Setup & Portable):** Automatically checks GitHub Releases on startup (configurable in **Settings → Options → Updates** or triggered manually anytime), prompts the user with release notes, downloads with live progress, verifies file size, PE header, and SHA-512 checksums (`latest.yml` / `SHA512SUMS.txt`), atomically replaces Portable executables in-place or runs silent in-place NSIS Setup upgrades (`--updated /S /D=...`), and relaunches Tempo Desktop.
- **100% Isolated Native Spotify Runtime:** Copies the installed classic Spotify desktop app into Tempo's private runtime and cache (`%LOCALAPPDATA%\Tempo Desktop\spotify-runtime` and `spotify-cache`) without hardlinks or touching `%APPDATA%\Spotify`, preventing Spotify self-updater conflicts.
- **Tactile Animated Spotify Progress Bar:** Smooth height expansion, spring-blooming knob, velocity-reactive drag tilt, smooth click-to-seek glide with expanding target ring, hover caret, floating time/delta tooltip, and volume bar glide.
- **Clean Missing-Spotify & Microsoft Store Detection:** Automatically detects when Spotify is missing or installed from the Microsoft Store and guides the user directly to download the classic Windows desktop build from `spotify.com/cz/download/windows/`, auto-retrying as soon as Spotify is installed.
- **Additional RAM & Startup Refinements:** Lazy `ElectronStore` initialization, post-startup settle V8 GC & cold working-set trimming (excluding AudioService), safe Chromium/CEF cache caps, and narrowed `MutationObserver` scopes.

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

- **`Tempo-Desktop-Portable-0.0.7-x64.exe`** — Single standalone executable that launches directly without installation.
- **`Tempo-Desktop-Setup-0.0.7-x64.exe`** — Standard Windows installer with Start Menu shortcut and uninstaller.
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
pnpm dist:win:installer   # -> pack/Tempo-Desktop-Setup-0.0.7-x64.exe
pnpm dist:win:portable    # -> pack/Tempo-Desktop-Portable-0.0.7-x64.exe
pnpm dist:win             # -> both installer and portable executables
```

Additional implementation notes are available in [TEMPO.md](TEMPO.md).

---

## License

Based on **Pear Desktop** (`Copyright (c) th-ch`, https://github.com/pear-devs/pear-desktop) under the [MIT License](license).
On Windows, `SpotifyHost.exe` bundles Microsoft Edge WebView2 SDK assemblies (see `LICENSE-WebView2.txt` in the distribution package).
