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

Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'youtube.png'), (Join-Path $PSScriptRoot 'spotify.png'), (Join-Path $PSScriptRoot 'spotify-native-ui.js') -Destination $output -Force
