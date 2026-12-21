# Tempo Desktop pro Spotify

Verze 0.0.8 pro Windows x64. Tempo po spuštění otevře desktopové Spotify. Hudbu přehrává nativní klient a Tempo doplňuje rozhraní, nastavení a animace.

## Spuštění

1. Nainstaluj [Spotify pro Windows](https://www.spotify.com/cz/download/windows/) přímo z webu Spotify. Verzi z Microsoft Storu nelze vložit do okna Tempa.
2. V rozbalené složce spusť `Tempo Desktop.exe`. Soubory ve složce `resources` ponech vedle aplikace.
3. Nastavení Tempa otevřeš ozubeným kolečkem vedle tlačítka Domů. Pokud se Spotify zavře, klikni na **Spustit Spotify**. Při chybě připojení použij **Zkusit znovu**.

Při prvním spuštění si Tempo z původního profilu převezme nastavení Spotify a okna. Nové předvolby ukládá do `%APPDATA%\Tempo Desktop\spotify-desktop.json`.

## Vývoj

Použij Windows x64, Node.js 24, pnpm 11 nebo novější a kompilátor .NET Framework 4 v systému Windows. V adresáři se zdrojovým kódem spusť následující příkazy.

```powershell
pnpm install --frozen-lockfile
pnpm check
pnpm start
```

- `pnpm dist:win:dir` vytvoří rozbalenou aplikaci ve složce `pack/win-unpacked`.
- `pnpm dist:win` sestaví i instalační a přenosný balíček pro Windows.

## Licence

Tempo Desktop je nezávislý projekt vycházející z [Pear Desktop](https://github.com/pear-devs/pear-desktop) v revizi `3337446`. Původní kód podléhá licenci MIT. Znění licence najdeš v souboru `license` nebo `LICENSE-Pear.txt`. Spotify AB tento projekt nevyvíjí ani nepodporuje. Názvy a značky patří příslušným vlastníkům.
