const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile, spawn } = require('child_process');

const DEFAULT_RELEASES_URL = 'https://api.github.com/repos/tlphaphach/light_af_editor/releases/latest';

function getCurrentVersion(baseDir) {
  try {
    const pkgPath = path.join(baseDir, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    return String(pkg.version || '0.0.0').trim();
  } catch {
    return '0.0.0';
  }
}

function parseSemver(ver) {
  const cleaned = String(ver || '')
    .trim()
    .replace(/^v/i, '')
    .split('-')[0];
  const parts = cleaned.split('.').map((n) => parseInt(n, 10));
  return [
    Number.isFinite(parts[0]) ? parts[0] : 0,
    Number.isFinite(parts[1]) ? parts[1] : 0,
    Number.isFinite(parts[2]) ? parts[2] : 0,
  ];
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

function isGitCheckout(baseDir) {
  return fs.existsSync(path.join(baseDir, '.git'));
}

function requestWithRedirects(urlStr, headers = {}, maxRedirects = 5, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    const doRequest = (currentUrl, redirectsLeft) => {
      let urlObj;
      try {
        urlObj = new URL(currentUrl);
      } catch (e) {
        return reject(new Error(`Invalid URL: ${currentUrl}`));
      }

      const client = urlObj.protocol === 'http:' ? http : https;
      const req = client.get(
        urlObj,
        {
          headers,
          timeout: timeoutMs,
        },
        (res) => {
          const status = res.statusCode || 0;
          if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
            res.resume();
            if (redirectsLeft <= 0) {
              return reject(new Error('Too many redirects'));
            }
            const nextUrl = new URL(res.headers.location, urlObj).toString();
            return doRequest(nextUrl, redirectsLeft - 1);
          }
          resolve(res);
        }
      );

      req.on('timeout', () => {
        req.destroy(new Error('Request timed out'));
      });
      req.on('error', reject);
    };

    doRequest(urlStr, maxRedirects);
  });
}

async function fetchJson(urlStr, userAgent) {
  const res = await requestWithRedirects(
    urlStr,
    {
      'User-Agent': userAgent,
      Accept: 'application/vnd.github+json',
    },
    5,
    10000
  );

  return new Promise((resolve, reject) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
        return reject(new Error(`Update server returned HTTP ${res.statusCode}`));
      }
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error('Invalid JSON response from update server'));
      }
    });
    res.on('error', reject);
  });
}

/**
 * Check GitHub Releases (or LIGHTAF_UPDATE_URL override) for a newer stable release.
 */
async function checkForUpdate(baseDir, options = {}) {
  const currentVersion = getCurrentVersion(baseDir);
  const isGitRepo = isGitCheckout(baseDir);
  const apiUrl = options.apiUrl || process.env.LIGHTAF_UPDATE_URL || DEFAULT_RELEASES_URL;
  const userAgent = `LightAF-Editor/${currentVersion}`;

  const release = await fetchJson(apiUrl, userAgent).catch((err) => {
    err.stage = err.stage || 'check';
    throw err;
  });

  if (release.draft || release.prerelease) {
    return {
      currentVersion,
      latestVersion: currentVersion,
      updateAvailable: false,
      releaseName: '',
      releaseNotes: '',
      releaseUrl: release.html_url || '',
      publishedAt: release.published_at || '',
      assetName: '',
      assetSize: 0,
      downloadUrl: '',
      canSelfUpdate: false,
      isGitRepo,
    };
  }

  const rawTag = String(release.tag_name || release.name || '').trim();
  const latestVersion = rawTag.replace(/^v/i, '') || currentVersion;
  const updateAvailable = compareSemver(latestVersion, currentVersion) > 0;

  const assets = Array.isArray(release.assets) ? release.assets : [];
  const portableAsset =
    assets.find((a) => /LightAFEditor.*Portable.*\.zip$/i.test(a.name || '')) ||
    assets.find((a) => /\.zip$/i.test(a.name || '')) ||
    null;

  const downloadUrl = portableAsset ? portableAsset.browser_download_url || '' : '';
  const assetName = portableAsset ? portableAsset.name || '' : '';
  const assetSize = portableAsset ? Number(portableAsset.size || 0) : 0;

  return {
    currentVersion,
    latestVersion,
    updateAvailable,
    releaseName: String(release.name || `v${latestVersion}`),
    releaseNotes: String(release.body || '').trim(),
    releaseUrl: String(release.html_url || 'https://github.com/tlphaphach/light_af_editor/releases'),
    publishedAt: String(release.published_at || ''),
    assetName,
    assetSize,
    downloadUrl,
    canSelfUpdate: !isGitRepo && Boolean(downloadUrl) && process.platform === 'win32',
    isGitRepo,
  };
}

async function downloadFileWithProgress(urlStr, destPath, userAgent, onProgress) {
  const res = await requestWithRedirects(
    urlStr,
    {
      'User-Agent': userAgent,
      Accept: 'application/octet-stream',
    },
    6,
    60000
  );

  if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
    res.resume();
    throw new Error(`Failed to download update (HTTP ${res.statusCode})`);
  }

  const totalBytes = parseInt(res.headers['content-length'] || '0', 10) || 0;
  let downloaded = 0;

  await new Promise((resolve, reject) => {
    const ws = fs.createWriteStream(destPath);
    res.on('data', (chunk) => {
      downloaded += chunk.length;
      if (onProgress && totalBytes > 0) {
        const pct = Math.min(100, Math.round((downloaded / totalBytes) * 100));
        onProgress(pct, downloaded, totalBytes);
      }
    });
    res.pipe(ws);
    ws.on('finish', resolve);
    ws.on('error', reject);
    res.on('error', reject);
  });
}

function extractZipWindows(zipPath, extractDir) {
  return new Promise((resolve, reject) => {
    const psCmd = `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`;
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCmd],
      { windowsHide: true },
      (err, _stdout, stderr) => {
        if (err) {
          return reject(new Error(stderr || err.message || 'Failed to extract update archive'));
        }
        resolve();
      }
    );
  });
}

function resolveExtractedAppRoot(extractDir) {
  if (fs.existsSync(path.join(extractDir, 'server.js')) && fs.existsSync(path.join(extractDir, 'package.json'))) {
    return extractDir;
  }
  const entries = fs.readdirSync(extractDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  for (const dir of entries) {
    const candidate = path.join(extractDir, dir.name);
    if (fs.existsSync(path.join(candidate, 'server.js')) && fs.existsSync(path.join(candidate, 'package.json'))) {
      return candidate;
    }
  }
  throw new Error('Downloaded update archive does not contain a valid LightAF Editor package.');
}

/**
 * Write and launch a detached PowerShell script that waits for the running server
 * process to exit, copies all updated files while preserving `data/` and `exports/`,
 * cleans up temporary staging files, and relaunches LightAFEditor.exe.
 */
function buildApplyUpdateScript({ sourceDir, targetDir, stagingDir, serverPid, skipRelaunch = false }) {
  const esc = (s) => String(s).replace(/'/g, "''");
  const relaunchBlock = skipRelaunch
    ? '# Relaunch skipped for testing'
    : `
$exePath = Join-Path $TargetDir 'LightAFEditor.exe'
if (Test-Path -LiteralPath $exePath) {
  Start-Process -FilePath $exePath -WorkingDirectory $TargetDir
} else {
  $localNode = Join-Path $TargetDir 'bin\\node.exe'
  $nodeCmd = if (Test-Path -LiteralPath $localNode) { $localNode } else { 'node' }
  Start-Process -FilePath $nodeCmd -ArgumentList '"server.js"' -WorkingDirectory $TargetDir -WindowStyle Hidden
}`;

  return `$ErrorActionPreference = 'Stop'
$SourceDir = '${esc(sourceDir)}'
$TargetDir = '${esc(targetDir)}'
$StagingDir = '${esc(stagingDir)}'
$ServerPid = ${Number(serverPid) || 0}

if ($ServerPid -gt 0) {
  for ($i = 0; $i -lt 60; $i++) {
    $proc = Get-Process -Id $ServerPid -ErrorAction SilentlyContinue
    if (-not $proc) { break }
    Start-Sleep -Milliseconds 250
  }
  Start-Sleep -Milliseconds 300
}

$Preserve = @('data', 'exports')
$items = Get-ChildItem -LiteralPath $SourceDir -Force
foreach ($item in $items) {
  if ($Preserve -contains $item.Name.ToLowerInvariant()) {
    continue
  }
  $dest = Join-Path $TargetDir $item.Name
  for ($attempt = 1; $attempt -le 5; $attempt++) {
    try {
      if ($item.PSIsContainer) {
        Copy-Item -LiteralPath $item.FullName -Destination $TargetDir -Recurse -Force
      } else {
        Copy-Item -LiteralPath $item.FullName -Destination $dest -Force
      }
      break
    } catch {
      if ($attempt -eq 5) { throw }
      Start-Sleep -Milliseconds 400
    }
  }
}

${relaunchBlock}

try {
  Remove-Item -LiteralPath $StagingDir -Recurse -Force -ErrorAction SilentlyContinue
} catch {}
`;
}

async function prepareAndLaunchUpdate({ baseDir, downloadUrl, currentVersion, onProgress, skipRelaunch = false }) {
  const stagingDir = path.join(os.tmpdir(), `lightaf_update_${Date.now()}`);
  const zipPath = path.join(stagingDir, 'update.zip');
  const extractDir = path.join(stagingDir, 'extracted');
  fs.mkdirSync(extractDir, { recursive: true });

  const userAgent = `LightAF-Editor/${currentVersion || '1.0.0'}`;

  if (onProgress) onProgress('downloading', 5, 'Downloading update package...');
  await downloadFileWithProgress(downloadUrl, zipPath, userAgent, (pct) => {
    const scaled = Math.max(5, Math.min(80, Math.round(5 + pct * 0.75)));
    if (onProgress) onProgress('downloading', scaled, `Downloading update... ${pct}%`);
  }).catch((err) => {
    err.stage = 'download';
    throw err;
  });

  if (onProgress) onProgress('extracting', 85, 'Extracting update package...');
  await extractZipWindows(zipPath, extractDir).catch((err) => {
    err.stage = 'extract';
    throw err;
  });

  const sourceDir = resolveExtractedAppRoot(extractDir);
  if (onProgress) onProgress('restarting', 96, 'Applying update and restarting...');

  const scriptPath = path.join(stagingDir, 'apply-update.ps1');
  const scriptContent = buildApplyUpdateScript({
    sourceDir,
    targetDir: baseDir,
    stagingDir,
    serverPid: skipRelaunch ? 0 : process.pid,
    skipRelaunch,
  });
  fs.writeFileSync(scriptPath, scriptContent, 'utf8');

  if (skipRelaunch) {
    // Synchronous execution for automated tests
    await new Promise((resolve, reject) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
        { windowsHide: true },
        (err, _stdout, stderr) => {
          if (err) return reject(new Error(stderr || err.message));
          resolve();
        }
      );
    });
    return { scriptPath, stagingDir };
  }

  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath],
    {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    }
  );
  child.unref();

  return { scriptPath, stagingDir };
}

module.exports = {
  DEFAULT_RELEASES_URL,
  getCurrentVersion,
  compareSemver,
  isGitCheckout,
  checkForUpdate,
  prepareAndLaunchUpdate,
};
