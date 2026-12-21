<div align="center">

# Tempo Desktop

**A refined, high-refresh-rate Windows x64 desktop wrapper & UI enhancement layer for native Spotify.**

[![Latest Release](https://img.shields.io/github/v/release/Jarondro/Tempo-desktop?style=flat-square&color=1ed760&label=Release)](https://github.com/Jarondro/Tempo-desktop/releases/latest)
[![Platform](https://img.shields.io/badge/Platform-Windows%20x64-0078d4?style=flat-square)](https://github.com/Jarondro/Tempo-desktop/releases)
[![Electron](https://img.shields.io/badge/Electron-42-47848f?style=flat-square)](https://www.electronjs.org/)
[![License](https://img.shields.io/badge/License-MIT-white?style=flat-square)](./license)

*Native Spotify playback & hardware-accelerated DRM video — paired with an obsidian interface, dynamic album-art ambient lighting, live synced lyrics, built-in ad blocking, 144/180 Hz GPU motion, and a live auto-updater.*

</div>

---

## What is Tempo Desktop?

**Tempo Desktop** embeds the official **Spotify for Windows** desktop client inside a lightweight Electron shell (`SpotifyHost.exe`) and runs an **isolated private copy** of Spotify's runtime (`%LOCALAPPDATA%\Tempo Desktop\spotify-runtime`).

Your original `%APPDATA%\Spotify` installation is **never modified or locked**, native playback (including Widevine DRM music videos, Canvas loops, Spotify Connect, and offline cache) works natively at full quality, and Tempo layers a cohesive dark obsidian design, smooth GPU choreography, ad blocking, and quality-of-life controls directly on top.

---

## Key Features

### Refined Obsidian Interface & Dynamic Ambient
- **Unified dark obsidian theme** across the top bar, library sidebar, player bar, redesigned profile dropdown menu, and modal dialogs — with clean thin scrollbars and hidden onboarding clutter.
- **Dynamic album-art ambient glow** extracted live from the active track's artwork, with options for **Album art**, **Classic**, or **Custom** accent colors.
- **Integrated frameless titlebar** with reliable top-edge dragging, double-click maximize, and edge-resize guards that prevent native child-window resize glitches.

### Redesigned "Now Playing" Panel
- **Full-bleed artwork & live Canvas stage** with smooth GPU scrolling and Canvas loops that keep playing gracefully even when playback is paused.
- **In-panel Music Videos:** seamlessly toggle between **Switch to video / Switch to audio** right inside the Now Playing panel (with Picture-in-Picture, Fullscreen, and Cinema Mode controls), plus click-to-play **Related Music Videos**.
- **Live time-synced Lyrics Preview:** real-time lyric highlighting with smooth GPU sliding and click-any-line to seek.
- **Interactive Credits & Queue:** click contributors directly to open artist profiles (with `↗` indicators for external songwriter links), plus an always-accurate **Next in Queue** card.

### 144/180 Hz GPU Motion & Smoothness
- **Stutter-free Fullscreen Lyrics choreography:** replaces Spotify's heavy multi-snapshot `cinema-npv` view transition with an off-main-thread Web Animations API (`transform` / `opacity`) card-to-fullscreen expansion and reverse collapse.
- **Animated transport controls:** spring-choreographed Play/Pause (including Spacebar), Previous/Next, Shuffle, and Repeat animations without layout thrashing.
- **4K & high-DPI scroll stability:** tuned GPU memory and scroll rules to prevent tile dropouts and flickering artist banners during fast scrolling.
- Full support for **`prefers-reduced-motion`** and an instant **Animations toggle** in Tempo Settings.

### Built-in Ad Blocker & Audio Quality Controls
- **Multi-layer Ad Blocker:** blocks audio/video ads, ad banners, sponsored UI slots, and ad-tracking requests, with an automatic **Audio Guard** fallback that mutes and skips any slip-through ad.
- **Hide Premium prompts:** cleans up upgrade buttons and banners when enabled.
- **Audio Quality pill:** quick **Auto / Low / Normal / High / Very High (320 kbps) / Lossless (FLAC)** switcher with live stream telemetry right in the bottom bar.

### Tempo Settings, Languages & Safe In-App Updates
- **Tempo Settings modal** (gear icon next to Home) showing the current Tempo version, ad-blocker status, appearance options, audio quality pill toggle, and **Czech / English** localization (auto-detected from your device language by default).
- **Safe Spotify updates:** intercepts Spotify's in-app *"Update Spotify"* button, updates your native Spotify silently without file-lock errors (Error 24), and automatically resyncs Tempo's isolated runtime.
- **Advanced Tempo Auto-Updater:** dedicated obsidian updater window with a 4-stage live pipeline (**Check → Download → Verify → Install**), real-time progress bar, download speed (`MB/s`) & ETA, live activity log, Windows PE + **SHA-512** integrity verification, download cancellation, and one-click manual check (**Check updates** in Tempo Settings).

---

## Installation (Windows x64)

### Prerequisites
- **Windows 10 / 11 (x64)**
- **Official Spotify for Windows** downloaded directly from [spotify.com/download/windows](https://www.spotify.com/download/windows/)  
  > **Note:** The Microsoft Store version of Spotify cannot be embedded and is not supported.

### Download & Run
Grab the latest package from [**GitHub Releases**](https://github.com/Jarondro/Tempo-desktop/releases/latest):

| Package | Best for | Auto-Update |
| --- | --- | --- |
| **`Tempo-Desktop-Setup-*-x64.exe`** | Standard Windows installation with Start Menu shortcuts & uninstaller | Fully automatic (silent reinstall & relaunch) |
| **`Tempo-Desktop-Portable-*-x64.exe`** | Single-file executable, no installation required | Fully automatic (verified self-swap & relaunch) |
| **`Tempo-Desktop-win-x64.zip`** | Manual unpacked folder (`Tempo Desktop.exe`) | Notifies & links to GitHub Releases |

All release artifacts include **`SHA512SUMS.txt`** and **`latest.yml`** for integrity verification.

### Quick Tips
- Open **Tempo Settings** via the gear icon next to the Home button in the top bar.
- Adjust **volume** by scrolling over the bottom player bar or volume slider.
- Preferences are stored cleanly in `%APPDATA%\Tempo Desktop\spotify-desktop.json` without touching your native Spotify installation.

---

## Building from Source

### Requirements
- **Windows x64**
- **Node.js 22+** (tested on Node.js 24)
- **pnpm 11+**
- Built-in Windows **.NET Framework 4** (`csc.exe`, included with Windows)

### Commands

```powershell
# Install dependencies
pnpm install --frozen-lockfile

# Run lint, TypeScript typecheck, and automated Electron tests
pnpm check

# Build SpotifyHost.exe + TypeScript and launch locally
pnpm start

# Build unpacked app -> pack\win-unpacked\Tempo Desktop.exe
pnpm dist:win:dir

# Build full Windows x64 Setup installer & Portable executable -> pack\
pnpm dist:win
```

---

## Project Architecture

| Path | Role |
| --- | --- |
| `src/index.ts` | Electron main process, single-instance lock, window geometry, tray menu, and startup orchestration. |
| `src/tempo-spotify.ts` | Locates native Spotify, spawns and monitors `SpotifyHost.exe`, and manages recovery/backdrop states. |
| `src/tempo-updater.ts` & `src/tempo-updater-core.ts` | GitHub Releases auto-updater engine, streaming download telemetry, SHA-512/PE verification, and NSIS/Portable apply scripts. |
| `src/updater-preload.ts` & `assets/tempo-updater.html` | Sandboxed preload and frameless obsidian UI window for the Advanced Updater. |
| `src/tempo-memory.ts` | Chromium memory switches and idle working-set reclamation. |
| `spotify/SpotifyHost.cs` & `spotify/NativeSpotifyController.cs` | Native Win32 host embedding Spotify, focus sync, frameless top-bar drag bridge, edge guards, and safe Spotify updating. |
| `spotify/NativeSpotifyPatcher.cs` | Maintains the isolated runtime copy in `%LOCALAPPDATA%\Tempo Desktop\spotify-runtime` and injects `spotify-native-ui.js`. |
| `spotify/spotify-native-ui.js` | Custom Spotify UI layer: obsidian styling, Now Playing card, synced lyrics, in-panel video, ad blocker, GPU animations, and Tempo Settings. |
| `spotify/build.ps1` | Compiles `SpotifyHost.exe` via `.NET 4 csc.exe` and injects the app version from `package.json`. |

For more architectural notes, see [TEMPO.md](./TEMPO.md).

---

## License & Disclaimer

- **Tempo Desktop** is an independent open-source project released under the **MIT License** — see [license](./license).
- **Disclaimer:** Tempo Desktop is not affiliated with, endorsed by, or supported by **Spotify AB**. All Spotify trademarks, service marks, and logos belong to their respective owners.
