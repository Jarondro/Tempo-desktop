import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import semver from 'semver';

export const GITHUB_OWNER = 'Jarondro';
export const GITHUB_REPO = 'Tempo-desktop';
export const RELEASES_API_URL = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;
export const RELEASES_PAGE_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;

export type InstallKind = 'portable' | 'nsis' | 'unpacked';

export interface GitHubReleaseAsset {
  name: string;
  browser_download_url: string;
  size: number;
}

export interface GitHubRelease {
  tag_name: string;
  name?: string | null;
  body?: string | null;
  html_url: string;
  draft?: boolean;
  prerelease?: boolean;
  assets: GitHubReleaseAsset[];
}

export interface ReleaseAssetSelection {
  asset: GitHubReleaseAsset | null;
  latestYmlAsset: GitHubReleaseAsset | null;
  checksumAsset: GitHubReleaseAsset | null;
}

export interface ExpectedSha512 {
  encoding: 'base64' | 'hex';
  digest: string;
}

export interface DetectInstallKindOptions {
  platform: NodeJS.Platform;
  isPackaged: boolean;
  portableFile?: string;
  execPath: string;
  fileExists?: (filePath: string) => boolean;
  listDir?: (dirPath: string) => string[];
}

const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
]);

export function normalizeVersion(
  raw: string | null | undefined,
): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const stripped = trimmed.replace(/^v(?=\d)/i, '');
  const exact = semver.valid(stripped);
  if (exact) return exact;
  return semver.coerce(trimmed)?.version ?? null;
}

export function isNewerVersion(
  latestRaw: string | null | undefined,
  currentRaw: string | null | undefined,
): boolean {
  const latest = normalizeVersion(latestRaw);
  const current = normalizeVersion(currentRaw);
  if (!latest || !current) return false;
  return semver.gt(latest, current);
}

export function detectInstallKind(
  options: DetectInstallKindOptions,
): InstallKind {
  if (options.platform !== 'win32') {
    return 'unpacked';
  }

  if (options.portableFile && options.portableFile.trim().length > 0) {
    return 'portable';
  }

  if (!options.isPackaged) {
    return 'unpacked';
  }

  const fileExists = options.fileExists ?? fs.existsSync;
  const execDir = path.dirname(options.execPath);
  const expectedUninstaller = path.join(execDir, 'Uninstall Tempo Desktop.exe');
  if (fileExists(expectedUninstaller)) {
    return 'nsis';
  }

  try {
    const entries =
      options.listDir?.(execDir) ?? fs.readdirSync(execDir);
    if (entries.some((name) => /^uninstall.*\.exe$/i.test(name))) {
      return 'nsis';
    }
  } catch {
    // Ignore directory read errors and fall back to unpacked.
  }

  return 'unpacked';
}

export function isAllowedDownloadUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      ALLOWED_DOWNLOAD_HOSTS.has(host) ||
      host.endsWith('.githubusercontent.com')
    );
  } catch {
    return false;
  }
}

export function selectReleaseAssets(
  assets: readonly GitHubReleaseAsset[],
  installKind: InstallKind,
): ReleaseAssetSelection {
  const validAssets = assets.filter(
    (item) =>
      typeof item.name === 'string' &&
      item.name.length > 0 &&
      typeof item.browser_download_url === 'string' &&
      isAllowedDownloadUrl(item.browser_download_url),
  );

  let asset: GitHubReleaseAsset | null;

  if (installKind === 'portable') {
    asset =
      validAssets.find((item) => /portable.*x64.*\.exe$/i.test(item.name)) ??
      validAssets.find((item) => /portable.*\.exe$/i.test(item.name)) ??
      null;
  } else if (installKind === 'nsis') {
    asset =
      validAssets.find((item) => /setup.*x64.*\.exe$/i.test(item.name)) ??
      validAssets.find((item) => /setup.*\.exe$/i.test(item.name)) ??
      validAssets.find(
        (item) =>
          /\.exe$/i.test(item.name) &&
          !/portable/i.test(item.name) &&
          !/blockmap/i.test(item.name),
      ) ??
      null;
  } else {
    asset =
      validAssets.find((item) => /win.*x64.*\.zip$/i.test(item.name)) ??
      validAssets.find(
        (item) =>
          /\.zip$/i.test(item.name) && !/source/i.test(item.name),
      ) ??
      null;
  }

  const latestYmlAsset =
    validAssets.find((item) => item.name.toLowerCase() === 'latest.yml') ??
    null;

  const targetLower = asset?.name.toLowerCase() ?? '';
  const checksumAsset =
    (targetLower
      ? validAssets.find(
          (item) => item.name.toLowerCase() === `${targetLower}.sha512`,
        )
      : undefined) ??
    validAssets.find((item) =>
      /^(portable-latest\.yml|sha512sums(\.txt)?|checksums\.txt)$/i.test(
        item.name,
      ),
    ) ??
    null;

  return {
    asset,
    latestYmlAsset,
    checksumAsset,
  };
}

function unquoteYamlValue(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function classifySha512Digest(raw: string): ExpectedSha512 | null {
  const cleaned = unquoteYamlValue(raw);
  if (/^[a-f0-9]{128}$/i.test(cleaned)) {
    return { encoding: 'hex', digest: cleaned.toLowerCase() };
  }
  if (/^[A-Za-z0-9+/]{86}==$/.test(cleaned)) {
    return { encoding: 'base64', digest: cleaned };
  }
  return null;
}

export function parseExpectedSha512(
  content: string,
  assetName: string,
): ExpectedSha512 | null {
  const target = assetName.trim().toLowerCase();
  const lines = content.split(/\r?\n/);

  // 1. electron-builder latest.yml files list entries:
  //    - url: Tempo-Desktop-Setup-0.0.4-x64.exe
  //      sha512: <base64>
  let matchedFileBlock = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const urlMatch = /^-\s*url:\s*(.+)$/i.exec(line);
    if (urlMatch) {
      const candidate = unquoteYamlValue(urlMatch[1]).toLowerCase();
      matchedFileBlock =
        candidate === target || candidate.endsWith(`/${target}`);
      continue;
    }

    if (matchedFileBlock) {
      const shaMatch = /^sha512:\s*(.+)$/i.exec(line);
      if (shaMatch) {
        const classified = classifySha512Digest(shaMatch[1]);
        if (classified) return classified;
      }
      if (/^-\s/.test(line) || (!rawLine.startsWith(' ') && !rawLine.startsWith('\t'))) {
        matchedFileBlock = false;
      }
    }
  }

  // 2. Top-level path + sha512 in latest.yml
  let topPathMatches = false;
  let topSha: ExpectedSha512 | null = null;
  for (const rawLine of lines) {
    if (rawLine.startsWith(' ') || rawLine.startsWith('\t')) continue;
    const line = rawLine.trim();
    const pathMatch = /^path:\s*(.+)$/i.exec(line);
    if (pathMatch) {
      const candidate = unquoteYamlValue(pathMatch[1]).toLowerCase();
      topPathMatches =
        candidate === target || candidate.endsWith(`/${target}`);
    }
    const shaMatch = /^sha512:\s*(.+)$/i.exec(line);
    if (shaMatch) {
      topSha = classifySha512Digest(shaMatch[1]);
    }
  }
  if (topPathMatches && topSha) {
    return topSha;
  }

  // 3. Standard checksum lines: "<hex|base64>  <filename>"
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    if (parts.length >= 2) {
      const filePart = parts
        .slice(1)
        .join(' ')
        .replace(/^\*/, '')
        .trim()
        .toLowerCase();
      if (filePart === target || filePart.endsWith(`/${target}`)) {
        const classified = classifySha512Digest(parts[0]);
        if (classified) return classified;
      }
    }
  }

  // 4. Single-value .sha512 file containing only the digest
  const nonEmptyLines = lines
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
  if (nonEmptyLines.length === 1) {
    const firstToken = nonEmptyLines[0].split(/\s+/)[0];
    const classified = classifySha512Digest(firstToken);
    if (classified) return classified;
  }

  return null;
}

export function verifyPeMagicHeader(filePath: string): boolean {
  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, 'r');
    const header = Buffer.alloc(2);
    const bytesRead = fs.readSync(fd, header, 0, 2, 0);
    return bytesRead === 2 && header[0] === 0x4d && header[1] === 0x5a;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close errors.
      }
    }
  }
}

export async function computeFileSha512(
  filePath: string,
  encoding: 'base64' | 'hex',
): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash('sha512');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => {
      hash.update(chunk);
    });
    stream.on('error', reject);
    stream.on('end', () => {
      resolve(hash.digest(encoding));
    });
  });
}

export function formatReleaseNotes(
  body: string | null | undefined,
  maxLength = 900,
): string {
  if (!body) return '';
  const cleaned = body
    .replace(/\r\n/g, '\n')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (cleaned.length <= maxLength) {
    return cleaned;
  }

  return `${cleaned.slice(0, maxLength).trimEnd()}\n...`;
}

export function formatDownloadSize(bytes: number, lang: 'cs' | 'en'): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  const mb = bytes / (1024 * 1024);
  const formatted = mb >= 100 ? mb.toFixed(0) : mb.toFixed(1);
  return lang === 'cs' ? `${formatted.replace('.', ',')} MB` : `${formatted} MB`;
}

export function formatSpeed(bytesPerSec: number, lang: 'cs' | 'en'): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '—';
  const mb = bytesPerSec / (1024 * 1024);
  if (mb >= 1) {
    const val = mb >= 10 ? mb.toFixed(1) : mb.toFixed(2);
    return lang === 'cs' ? `${val.replace('.', ',')} MB/s` : `${val} MB/s`;
  }
  const kb = Math.max(1, Math.round(bytesPerSec / 1024));
  return `${kb} KB/s`;
}

export function formatEta(seconds: number, lang: 'cs' | 'en'): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—';
  const s = Math.max(1, Math.round(seconds));
  if (s < 60) {
    return lang === 'cs' ? `~${s} s` : `~${s}s`;
  }
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  if (lang === 'cs') {
    return rem > 0 ? `~${mins} min ${rem} s` : `~${mins} min`;
  }
  return rem > 0 ? `~${mins}m ${rem}s` : `~${mins}m`;
}

export function buildPortableUpdaterScript(): string {
  return [
    'param(',
    '  [switch]$ElevatedSwapOnly',
    ')',
    "$ErrorActionPreference = 'Stop'",
    '$scriptPath = $MyInvocation.MyCommand.Path',
    '$scriptDir = Split-Path -Parent $scriptPath',
    "$jobPath = Join-Path $scriptDir 'update-job.json'",
    '$job = [System.IO.File]::ReadAllText($jobPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json',
    '',
    '$target = [string]$job.targetExe',
    '$newFile = [string]$job.downloadedExe',
    '$appPid = [int]$job.pid',
    '$elevate = [bool]$job.elevate',
    '$logPath = [string]$job.logPath',
    '$skipLaunch = [bool]$job.skipLaunch',
    '',
    'function Write-Log([string]$msg) {',
    '  if ([string]::IsNullOrWhiteSpace($logPath)) { return }',
    '  try {',
    '    $stamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"',
    '    $line = "$stamp [portable] $msg"',
    '    [System.IO.File]::AppendAllText($logPath, $line + [Environment]::NewLine, [System.Text.Encoding]::UTF8)',
    '  } catch {}',
    '}',
    '',
    'function Test-FileUnlocked([string]$path) {',
    '  if (-not (Test-Path -LiteralPath $path)) { return $true }',
    '  try {',
    '    $fs = [System.IO.File]::Open($path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)',
    '    $fs.Close()',
    '    $fs.Dispose()',
    '    return $true',
    '  } catch {',
    '    return $false',
    '  }',
    '}',
    '',
    'function Start-Executable([string]$filePath, [string]$workDir, [string]$arguments, [bool]$asAdmin, [bool]$waitExit) {',
    '  $psi = New-Object System.Diagnostics.ProcessStartInfo',
    '  $psi.FileName = $filePath',
    '  if (-not [string]::IsNullOrWhiteSpace($workDir)) {',
    '    $psi.WorkingDirectory = $workDir',
    '  }',
    '  if (-not [string]::IsNullOrWhiteSpace($arguments)) {',
    '    $psi.Arguments = $arguments',
    '  }',
    '  $psi.UseShellExecute = $true',
    '  if ($asAdmin) {',
    "    $psi.Verb = 'runas'",
    '    $psi.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden',
    '  }',
    '  $proc = [System.Diagnostics.Process]::Start($psi)',
    '  if ($waitExit -and ($null -ne $proc)) {',
    '    $proc.WaitForExit()',
    '    return $proc.ExitCode',
    '  }',
    '  return 0',
    '}',
    '',
    'function Invoke-PortableSwap {',
    '  $lockDeadline = (Get-Date).AddSeconds(45)',
    '  $unlocked = $false',
    '  while ((Get-Date) -lt $lockDeadline) {',
    '    if (Test-FileUnlocked $target) {',
    '      $unlocked = $true',
    '      break',
    '    }',
    '    Start-Sleep -Milliseconds 300',
    '  }',
    '  if (-not $unlocked) {',
    '    throw "Target file remained locked after timeout: $target"',
    '  }',
    '  Start-Sleep -Milliseconds 250',
    '  if (-not (Test-Path -LiteralPath $newFile)) {',
    '    throw "Downloaded executable is missing: $newFile"',
    '  }',
    '  $expectedSize = (Get-Item -LiteralPath $newFile).Length',
    '  $backup = "$target.tempo-update-bak"',
    '  if (Test-Path -LiteralPath $backup) {',
    '    Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue',
    '  }',
    '  try {',
    '    if (Test-Path -LiteralPath $target) {',
    '      Move-Item -LiteralPath $target -Destination $backup -Force',
    '    }',
    '    Copy-Item -LiteralPath $newFile -Destination $target -Force',
    '    $actualSize = (Get-Item -LiteralPath $target).Length',
    '    if ($actualSize -ne $expectedSize) {',
    '      throw "Size mismatch after copy: expected=$expectedSize actual=$actualSize"',
    '    }',
    '    Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue',
    '    Remove-Item -LiteralPath $newFile -Force -ErrorAction SilentlyContinue',
    '    Write-Log "Portable executable replaced successfully ($actualSize bytes)."',
    '  } catch {',
    '    Write-Log "Portable swap failed: $($_.Exception.Message)"',
    '    if ((Test-Path -LiteralPath $backup) -and (-not (Test-Path -LiteralPath $target))) {',
    '      try {',
    '        Move-Item -LiteralPath $backup -Destination $target -Force',
    '        Write-Log "Restored previous portable executable from backup."',
    '      } catch {',
    '        Write-Log "Failed to restore backup: $($_.Exception.Message)"',
    '      }',
    '    }',
    '    throw',
    '  }',
    '}',
    '',
    'if ($ElevatedSwapOnly) {',
    '  Write-Log "Running elevated portable swap for $target"',
    '  try {',
    '    Invoke-PortableSwap',
    '    exit 0',
    '  } catch {',
    '    Write-Log "Elevated swap error: $($_.Exception.Message)"',
    '    exit 1',
    '  }',
    '}',
    '',
    'Write-Log "Starting portable update. pid=$appPid target=$target new=$newFile elevate=$elevate"',
    '',
    'if ($appPid -gt 0) {',
    '  $deadline = (Get-Date).AddSeconds(30)',
    '  while ((Get-Date) -lt $deadline) {',
    '    $proc = Get-Process -Id $appPid -ErrorAction SilentlyContinue',
    '    if (-not $proc) { break }',
    '    Start-Sleep -Milliseconds 250',
    '  }',
    '}',
    '',
    'try {',
    '  if ($elevate) {',
    '    $psExe = Join-Path $env:SystemRoot "System32\\WindowsPowerShell\\v1.0\\powershell.exe"',
    '    $elevArgs = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$scriptPath`" -ElevatedSwapOnly"',
    '    $code = Start-Executable $psExe $scriptDir $elevArgs $true $true',
    '    Write-Log "Elevated swap helper exited with code $code"',
    '  } else {',
    '    Invoke-PortableSwap',
    '  }',
    '} catch {',
    '  Write-Log "Portable update error: $($_.Exception.Message)"',
    '}',
    '',
    'Start-Sleep -Milliseconds 250',
    'if ((-not $skipLaunch) -and (Test-Path -LiteralPath $target)) {',
    '  try {',
    '    $targetDir = [System.IO.Path]::GetDirectoryName($target)',
    '    Start-Executable $target $targetDir "" $false $false | Out-Null',
    '    Write-Log "Relaunched portable executable: $target"',
    '  } catch {',
    '    Write-Log "Failed to relaunch portable executable: $($_.Exception.Message)"',
    '  }',
    '}',
    '',
    'Remove-Item -LiteralPath $jobPath -Force -ErrorAction SilentlyContinue',
    'Remove-Item -LiteralPath $scriptPath -Force -ErrorAction SilentlyContinue',
    '',
  ].join('\r\n');
}

export function buildNsisUpdaterScript(): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    '$scriptPath = $MyInvocation.MyCommand.Path',
    '$scriptDir = Split-Path -Parent $scriptPath',
    "$jobPath = Join-Path $scriptDir 'update-job.json'",
    '$job = [System.IO.File]::ReadAllText($jobPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json',
    '',
    '$setupExe = [string]$job.downloadedExe',
    '$appExe = [string]$job.appExe',
    '$installDir = ([string]$job.installDir).TrimEnd([char]92)',
    '$appPid = [int]$job.pid',
    '$elevate = [bool]$job.elevate',
    '$logPath = [string]$job.logPath',
    '$skipLaunch = [bool]$job.skipLaunch',
    '',
    'function Write-Log([string]$msg) {',
    '  if ([string]::IsNullOrWhiteSpace($logPath)) { return }',
    '  try {',
    '    $stamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"',
    '    $line = "$stamp [nsis] $msg"',
    '    [System.IO.File]::AppendAllText($logPath, $line + [Environment]::NewLine, [System.Text.Encoding]::UTF8)',
    '  } catch {}',
    '}',
    '',
    'Write-Log "Starting NSIS update. pid=$appPid setup=$setupExe installDir=$installDir elevate=$elevate"',
    '',
    'if ($appPid -gt 0) {',
    '  $deadline = (Get-Date).AddSeconds(30)',
    '  while ((Get-Date) -lt $deadline) {',
    '    $proc = Get-Process -Id $appPid -ErrorAction SilentlyContinue',
    '    if (-not $proc) { break }',
    '    Start-Sleep -Milliseconds 250',
    '  }',
    '}',
    '',
    'Start-Sleep -Milliseconds 400',
    '',
    '$modeFlag = if ($elevate) { "/allusers " } else { "" }',
    '$nsisArgs = "--updated /S $modeFlag/D=$installDir"',
    '$installOk = $false',
    '',
    'try {',
    '  if (-not (Test-Path -LiteralPath $setupExe)) {',
    '    throw "Setup executable missing: $setupExe"',
    '  }',
    '  $psi = New-Object System.Diagnostics.ProcessStartInfo',
    '  $psi.FileName = $setupExe',
    '  $psi.Arguments = $nsisArgs',
    '  $psi.WorkingDirectory = $scriptDir',
    '  $psi.UseShellExecute = $true',
    '  if ($elevate) {',
    "    $psi.Verb = 'runas'",
    '  }',
    '  $proc = [System.Diagnostics.Process]::Start($psi)',
    '  $exitCode = 0',
    '  if ($null -ne $proc) {',
    '    $proc.WaitForExit()',
    '    $exitCode = $proc.ExitCode',
    '  }',
    '  Write-Log "NSIS installer exited with code $exitCode"',
    '  if ($exitCode -eq 0) {',
    '    $installOk = $true',
    '  }',
    '} catch {',
    '  Write-Log "NSIS update failed: $($_.Exception.Message)"',
    '}',
    '',
    'if ($installOk) {',
    '  Remove-Item -LiteralPath $setupExe -Force -ErrorAction SilentlyContinue',
    '}',
    '',
    'Start-Sleep -Milliseconds 400',
    'if ((-not $skipLaunch) -and (Test-Path -LiteralPath $appExe)) {',
    '  $targetLower = $appExe.ToLowerInvariant()',
    '  $alreadyRunning = Get-Process -ErrorAction SilentlyContinue | Where-Object {',
    '    try { $_.Path -and ($_.Path.ToLowerInvariant() -eq $targetLower) } catch { $false }',
    '  }',
    '  if (-not $alreadyRunning) {',
    '    try {',
    '      $launchPsi = New-Object System.Diagnostics.ProcessStartInfo',
    '      $launchPsi.FileName = $appExe',
    '      $launchPsi.WorkingDirectory = $installDir',
    '      $launchPsi.UseShellExecute = $true',
    '      [System.Diagnostics.Process]::Start($launchPsi) | Out-Null',
    '      Write-Log "Relaunched installed executable: $appExe"',
    '    } catch {',
    '      Write-Log "Failed to relaunch installed executable: $($_.Exception.Message)"',
    '    }',
    '  }',
    '}',
    '',
    'Remove-Item -LiteralPath $jobPath -Force -ErrorAction SilentlyContinue',
    'Remove-Item -LiteralPath $scriptPath -Force -ErrorAction SilentlyContinue',
    '',
  ].join('\r\n');
}
