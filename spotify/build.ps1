$ErrorActionPreference = 'Stop'
$output = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../assets/spotify-host'))
New-Item -ItemType Directory -Path $output -Force | Out-Null

$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$compilerArgs = @(
    '/nologo', '/target:exe', '/platform:x64', '/optimize+', '/codepage:65001',
    '/reference:System.Drawing.dll', '/reference:System.Windows.Forms.dll',
    '/reference:System.IO.Compression.dll', '/reference:System.IO.Compression.FileSystem.dll',
    "/win32manifest:$(Join-Path $PSScriptRoot 'SpotifyHost.manifest')",
    "/out:$(Join-Path $output 'SpotifyHost.exe')",
    (Join-Path $PSScriptRoot 'SpotifyHost.cs'),
    (Join-Path $PSScriptRoot 'NativeSpotifyController.cs'),
    (Join-Path $PSScriptRoot 'NativeSpotifyPatcher.cs')
)
& $compiler @compilerArgs
if ($LASTEXITCODE -ne 0) { throw 'SpotifyHost.exe compilation failed.' }

Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'spotify.png') -Destination $output -Force

$pkgPath = Join-Path $PSScriptRoot '../package.json'
$pkgVersion = (Get-Content -LiteralPath $pkgPath -Raw -Encoding UTF8 | ConvertFrom-Json).version
$uiSrcPath = Join-Path $PSScriptRoot 'spotify-native-ui.js'
$uiDstPath = Join-Path $output 'spotify-native-ui.js'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$uiContent = [IO.File]::ReadAllText($uiSrcPath, $utf8NoBom)
if ($pkgVersion) {
    $uiContent = $uiContent.Replace('__TEMPO_VERSION__', [string]$pkgVersion)
}
[IO.File]::WriteAllText($uiDstPath, $uiContent, $utf8NoBom)
