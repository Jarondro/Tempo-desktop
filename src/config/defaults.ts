import type { AppIconChoice } from '@/tempo-app-icon';

export interface WindowSizeConfig {
  width: number;
  height: number;
}

export interface WindowPositionConfig {
  x: number;
  y: number;
}

export interface DefaultConfig {
  'window-size': WindowSizeConfig;
  'window-maximized': boolean;
  'window-position': WindowPositionConfig;
  'url': string;
  'options': {
    language?: string;
    appIcon: AppIconChoice;
    tray: boolean;
    appVisible: boolean;
    alwaysOnTop: boolean;
    hideMenu: boolean;
    hideMenuWarned: boolean;
    startAtLogin: boolean;
    disableHardwareAcceleration: boolean;
    removeUpgradeButton: boolean;
    dynamicAccent: boolean;
    audioQuality: 'high' | 'normal' | 'low';
    restartOnConfigChanges: boolean;
    trayClickPlayPause: boolean;
    autoResetAppCache: boolean;
    resumeOnStart: boolean;
    autoCheckUpdates: boolean;
    skippedUpdateVersion: string;
    lastMode: 'youtube-music' | 'spotify';
    spotifyNativeUi: boolean;
    spotifyAdBlock: boolean;
    spotifyHideUpgrade: boolean;
    spotifyAdBlockSyncRev: number;
    likeButtons: string;
    swapLikeButtonsOrder: boolean;
    proxy: string;
    startingPage: string;
    overrideUserAgent: boolean;
    usePodcastParticipantAsArtist: boolean;
    themes: string[];
    customWindowTitle?: string;
  };
  'plugins': Record<string, unknown>;
}

export const defaultConfig: DefaultConfig = {
  'window-size': {
    width: 1100,
    height: 550,
  },
  'window-maximized': false,
  'window-position': {
    x: -1,
    y: -1,
  },
  'url': 'https://music.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com',
  'options': {
    language: 'en',
    appIcon: 'auto',
    tray: false,
    appVisible: true,
    alwaysOnTop: false,
    hideMenu: false,
    hideMenuWarned: false,
    startAtLogin: false,
    disableHardwareAcceleration: false,
    removeUpgradeButton: true,
    dynamicAccent: true,
    audioQuality: 'high',
    restartOnConfigChanges: false,
    trayClickPlayPause: false,
    autoResetAppCache: false,
    resumeOnStart: true,
    autoCheckUpdates: true,
    skippedUpdateVersion: '',
    lastMode: 'youtube-music',
    spotifyNativeUi: true,
    spotifyAdBlock: true,
    spotifyHideUpgrade: true,
    spotifyAdBlockSyncRev: 0,
    likeButtons: '',
    swapLikeButtonsOrder: false,
    proxy: '',
    startingPage: '',
    overrideUserAgent: false,
    usePodcastParticipantAsArtist: false,
    themes: [],
  },
  'plugins': {},
};
