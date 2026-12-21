# Architektura Tempa pro Windows

- `src/index.ts` vytváří okno Electronu, spravuje jeho polohu, oznamovací oblast a jednu spuštěnou instanci.
- `src/tempo-spotify.ts` vyhledá klasickou instalaci Spotify a předá okno procesu `SpotifyHost.exe`. Při ukončení procesu přepne místní stránku do stavu pro opětovné spuštění.
- `assets/spotify-backdrop.html` ukazuje průběh startu, aktualizací a řešení chyb. Přes `src/preload.ts` má přístup jen ke stavu, opakování startu a otevření stránky pro stažení Spotify.
- `spotify/SpotifyHost.cs` a `spotify/NativeSpotifyController.cs` zajišťují vložení nativního okna, předání fokusu, práci s pamětí a aktualizaci Spotify.
- `spotify/NativeSpotifyPatcher.cs` připravuje izolovanou kopii v `%LOCALAPPDATA%\Tempo Desktop\spotify-runtime`. Vzhled, animace, nastavení a vyhledávání upravuj v `spotify/spotify-native-ui.js`.
- `pnpm build:spotify` přeloží pomocný proces a umístí jeho soubory do `assets/spotify-host`. `pnpm build` přeloží TypeScript do `dist`.
- `pnpm test` ověřuje místní stránku, převzetí nastavení, připojení a zotavení po chybě pomocí simulace nativního procesu v samostatném profilu.
