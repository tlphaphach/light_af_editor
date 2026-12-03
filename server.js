const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { probeMedia, generateThumbnail, cancelProcess, exportTimeline } = require('./ffmpeg-helper');
const { checkForUpdate, prepareAndLaunchUpdate } = require('./updater');
const { createLogger, buildGithubIssueUrl } = require('./logger');

const PORT = parseInt(process.env.PORT || '4173', 10);
const BASE_DIR = __dirname;
const DATA_DIR = path.join(BASE_DIR, 'data');
const LIBRARY_DIR = path.join(DATA_DIR, 'library');
const THUMBS_DIR = path.join(DATA_DIR, 'thumbs');
const PROJECTS_DIR = path.join(DATA_DIR, 'projects');
const EXPORTS_DIR = path.join(BASE_DIR, 'exports');
const PUBLIC_DIR = path.join(BASE_DIR, 'public');
const LIBRARY_JSON = path.join(DATA_DIR, 'library.json');

let APP_VERSION = '0.0.0';
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(BASE_DIR, 'package.json'), 'utf8'));
  APP_VERSION = String(pkg.version || '0.0.0').trim();
} catch {}

// Ensure portable directories exist
for (const dir of [DATA_DIR, LIBRARY_DIR, THUMBS_DIR, PROJECTS_DIR, EXPORTS_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}
if (!fs.existsSync(LIBRARY_JSON)) {
  fs.writeFileSync(LIBRARY_JSON, '[]', 'utf8');
}

const logger = createLogger({ baseDir: BASE_DIR, version: APP_VERSION });
logger.markSessionStart();
logger.info('backend', 'server.starting', `LightAF Editor v${APP_VERSION} initializing`, {
  port: PORT,
  platform: process.platform,
  nodeVersion: process.version,
});

process.on('uncaughtException', (err) => {
  logger.recordCrash(err, 'backend', { event: 'uncaughtException', fatal: true });
  console.error('Uncaught exception:', err);
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  logger.error(
    'backend',
    'unhandledRejection',
    reason instanceof Error ? reason : String(reason || 'Unhandled rejection')
  );
  console.error('Unhandled rejection:', reason);
});

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
};

function writeJsonAtomic(filePath, data) {
  const json = JSON.stringify(data, null, 2);
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, json, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function backupCorruptFile(filePath, err) {
  try {
    if (fs.existsSync(filePath)) {
      const backupPath = `${filePath}.corrupt-${Date.now()}.json`;
      fs.copyFileSync(filePath, backupPath);
      logger.error('backend', 'json.corrupt', err, { filePath, backupPath });
    }
  } catch (backupErr) {
    logger.error('backend', 'json.corrupt', backupErr, { filePath });
  }
}

function readLibrary() {
  try {
    const raw = fs.readFileSync(LIBRARY_JSON, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    backupCorruptFile(LIBRARY_JSON, err);
    return [];
  }
}

function writeLibrary(items) {
  writeJsonAtomic(LIBRARY_JSON, items);
}

async function ensureVideoFpsMetadata(items) {
  let changed = false;
  for (const item of items) {
    if (item && item.mediaType === 'video' && item.fps === undefined) {
      const filePath = path.join(LIBRARY_DIR, item.filename || '');
      if (filePath && fs.existsSync(filePath)) {
        try {
          const probe = await probeMedia(filePath);
          item.fps = probe.fps || 0;
          changed = true;
        } catch {
          item.fps = 0;
          changed = true;
        }
      } else {
        item.fps = 0;
        changed = true;
      }
    }
  }
  if (changed) {
    writeLibrary(items);
  }
  return items;
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 20 * 1024 * 1024) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function serveFileWithRange(req, res, filePath, downloadName = null) {
  if (!fs.existsSync(filePath)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }

  const stat = fs.statSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const headers = {
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
  };
  if (downloadName) {
    headers['Content-Disposition'] = `attachment; filename="${downloadName.replace(/"/g, '')}"`;
  }

  const pipeStream = (stream) => {
    stream.on('error', (err) => {
      logger.error('backend', 'stream.error', err, { filePath });
      if (!res.headersSent) {
        res.writeHead(500);
        res.end('Stream error');
      } else if (!res.destroyed) {
        res.destroy();
      }
    });
    res.on('close', () => {
      if (!stream.destroyed) stream.destroy();
    });
    stream.pipe(res);
  };

  const range = req.headers.range;
  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;
    if (isNaN(start) || isNaN(end) || start > end || end >= stat.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }
    const chunkSize = end - start + 1;
    res.writeHead(206, {
      ...headers,
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Content-Length': chunkSize,
    });
    pipeStream(fs.createReadStream(filePath, { start, end }));
  } else {
    res.writeHead(200, {
      ...headers,
      'Content-Length': stat.size,
    });
    pipeStream(fs.createReadStream(filePath));
  }
}

function detectMediaType(ext, probe) {
  const audioExts = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.flac', '.aac', '.wma']);
  const imageExts = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);
  if (imageExts.has(ext)) return 'image';
  if (audioExts.has(ext)) return 'audio';
  if (probe && probe.hasVideo) return 'video';
  if (probe && probe.hasAudio) return 'audio';
  return 'video';
}

// Track active export jobs, pending Explorer imports, and app update state
const exportJobs = new Map();
const pendingImports = [];
const updateState = {
  lastCheck: null,
  status: 'idle', // idle | downloading | extracting | restarting | error
  progress: 0,
  message: '',
  error: null,
};

async function finalizeLibraryFile(destPath, id, rawName, category = 'auto') {
  const ext = path.extname(rawName).toLowerCase() || '.mp4';
  const baseName = path.basename(rawName, ext).replace(/[^\w\s\-.()\[\]]+/g, '_').trim() || 'clip';
  const stat = fs.statSync(destPath);
  const probe = await probeMedia(destPath);
  const mediaType = detectMediaType(ext, probe);
  const resolvedCategory =
    category === 'auto'
      ? mediaType === 'audio'
        ? 'sfx'
        : mediaType === 'image'
        ? 'image'
        : 'footage'
      : category;

  let thumbFilename = null;
  if (mediaType === 'video' || mediaType === 'image') {
    const tName = `${id}.jpg`;
    const tPath = path.join(THUMBS_DIR, tName);
    const ok = await generateThumbnail(destPath, tPath, mediaType);
    if (ok) thumbFilename = tName;
  }

  const item = {
    id,
    name: baseName,
    originalName: rawName,
    filename: path.basename(destPath),
    thumb: thumbFilename,
    mediaType,
    category: resolvedCategory,
    duration: mediaType === 'image' ? 5 : probe.duration || 5,
    width: probe.width || 0,
    height: probe.height || 0,
    fps: probe.fps || 0,
    hasAudio: probe.hasAudio,
    hasVideo: probe.hasVideo,
    size: stat.size,
    favorite: false,
    createdAt: new Date().toISOString(),
  };

  const items = readLibrary();
  items.unshift(item);
  writeLibrary(items);
  return item;
}

function runReg(args) {
  return new Promise((resolve, reject) => {
    execFile('reg.exe', args, { windowsHide: true }, (err, stdout, stderr) => {
      if (err) return reject(new Error(stderr || err.message));
      resolve(stdout);
    });
  });
}

// Optional auto-shutdown when launched in app mode
const AUTO_EXIT = process.argv.includes('--auto-exit');
let shutdownTimer = null;

// Simple sliding-window rate limiter for client error log ingestion
const clientLogTimestamps = [];
function allowClientLog() {
  const now = Date.now();
  while (clientLogTimestamps.length > 0 && now - clientLogTimestamps[0] > 60_000) {
    clientLogTimestamps.shift();
  }
  if (clientLogTimestamps.length >= 30) return false;
  clientLogTimestamps.push(now);
  return true;
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(urlObj.pathname);

  try {
    // --- API: Health / Shutdown ---
    if (req.method === 'POST' && pathname === '/api/ping') {
      if (shutdownTimer) {
        clearTimeout(shutdownTimer);
        shutdownTimer = null;
      }
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && pathname === '/api/shutdown') {
      sendJson(res, 200, { ok: true });
      if (AUTO_EXIT) {
        if (shutdownTimer) clearTimeout(shutdownTimer);
        shutdownTimer = setTimeout(() => {
          logger.markSessionCleanExit('auto_exit');
          process.exit(0);
        }, 1500);
      }
      return;
    }

    // --- API: Diagnostics & Logs ---
    if (req.method === 'GET' && pathname === '/api/diagnostics/status') {
      return sendJson(res, 200, {
        previousCrash: logger.getPreviousCrash(),
        recentErrorCount: logger.getRecentErrorCount(),
        version: APP_VERSION,
        logDir: logger.logsDir,
      });
    }

    if (req.method === 'POST' && pathname === '/api/diagnostics/dismiss-crash') {
      logger.dismissPreviousCrash();
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && pathname === '/api/logs/client') {
      if (!allowClientLog()) {
        return sendJson(res, 429, { error: 'Too many client log events' });
      }
      const body = await readJsonBody(req);
      const level = body.level || 'ERROR';
      const event = String(body.event || 'client.error').slice(0, 80);
      const message = String(body.message || 'Client error').slice(0, 2000);
      const context = {
        ...(body.context && typeof body.context === 'object' ? body.context : {}),
        ...(body.stack ? { stack: String(body.stack).slice(0, 4000) } : {}),
      };
      logger.log(level, 'frontend', event, message, context);
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'GET' && pathname === '/api/diagnostics/logs') {
      const limitParam = parseInt(urlObj.searchParams.get('limit') || '60', 10);
      const limit = Number.isFinite(limitParam) ? Math.min(200, Math.max(1, limitParam)) : 60;
      const includeLogs = urlObj.searchParams.get('includeLogs') !== '0';
      const report = logger.buildDiagnosticReport({ limit, includeLogs });

      if (urlObj.searchParams.get('download') === '1') {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const fname = `LightAFEditor-diagnostic-${stamp}.log`;
        const body = report.reportText;
        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Length': Buffer.byteLength(body),
          'Content-Disposition': `attachment; filename="${fname}"`,
          'Cache-Control': 'no-store',
        });
        res.end(body);
        return;
      }

      return sendJson(res, 200, report);
    }

    if (req.method === 'POST' && pathname === '/api/diagnostics/open-logs') {
      if (process.platform === 'win32') {
        execFile('explorer.exe', [logger.logsDir], { windowsHide: false }, () => {});
      }
      return sendJson(res, 200, { ok: true, path: logger.logsDir });
    }

    if (req.method === 'POST' && pathname === '/api/diagnostics/issue-url') {
      const body = await readJsonBody(req);
      const includeLogs = body.includeLogs !== false;
      const report = logger.buildDiagnosticReport({
        userNote: body.userNote || '',
        projectSummary: body.projectSummary || null,
        includeLogs,
      });
      const { issueUrl, markdownReport } = buildGithubIssueUrl({
        title: body.title || '',
        userNote: body.userNote || '',
        report,
        includeLogs,
      });
      return sendJson(res, 200, {
        issueUrl,
        markdownReport,
        reportText: report.reportText,
        fingerprint: report.fingerprint,
      });
    }

    // --- API: App Updates ---
    if (req.method === 'GET' && pathname === '/api/update/check') {
      try {
        const info = await checkForUpdate(BASE_DIR);
        updateState.lastCheck = info;
        return sendJson(res, 200, info);
      } catch (err) {
        logger.warn('backend', 'update.check_failed', err, { stage: err.stage || 'check' });
        return sendJson(res, 502, { error: err.message || 'Failed to check for updates' });
      }
    }

    if (req.method === 'GET' && pathname === '/api/update/status') {
      return sendJson(res, 200, {
        status: updateState.status,
        progress: updateState.progress,
        message: updateState.message,
        error: updateState.error,
      });
    }

    if (req.method === 'POST' && pathname === '/api/update/install') {
      if (['downloading', 'extracting', 'restarting'].includes(updateState.status)) {
        return sendJson(res, 409, { error: 'An update is already in progress.' });
      }

      let info = updateState.lastCheck;
      if (!info) {
        try {
          info = await checkForUpdate(BASE_DIR);
          updateState.lastCheck = info;
        } catch (err) {
          return sendJson(res, 502, { error: err.message || 'Failed to verify latest release.' });
        }
      }

      if (!info.updateAvailable) {
        return sendJson(res, 400, { error: 'App is already up to date.' });
      }
      if (info.isGitRepo) {
        return sendJson(res, 400, {
          error: 'In-place update is disabled in a git repository checkout. Download the release manually or use git pull.',
        });
      }
      if (!info.canSelfUpdate || !info.downloadUrl) {
        return sendJson(res, 400, { error: 'No portable release package is available for automatic install.' });
      }

      updateState.status = 'downloading';
      updateState.progress = 3;
      updateState.message = 'Starting update download...';
      updateState.error = null;

      prepareAndLaunchUpdate({
        baseDir: BASE_DIR,
        downloadUrl: info.downloadUrl,
        currentVersion: info.currentVersion,
        onProgress: (st, pct, msg) => {
          updateState.status = st;
          updateState.progress = pct;
          updateState.message = msg;
        },
      })
        .then(() => {
          updateState.status = 'restarting';
          updateState.progress = 100;
          updateState.message = 'Restarting LightAF Editor to finish installing...';
          setTimeout(() => {
            logger.markSessionCleanExit('update_restart');
            try {
              server.close(() => process.exit(0));
            } catch {
              process.exit(0);
            }
            setTimeout(() => process.exit(0), 1000);
          }, 700);
        })
        .catch((err) => {
          logger.error('backend', 'update.install_failed', err, { stage: err.stage || 'install' });
          updateState.status = 'error';
          updateState.error = err.message || 'Update failed';
          updateState.message = 'Update failed';
        });

      return sendJson(res, 202, { ok: true });
    }

    // --- API: Library ---
    if (req.method === 'GET' && pathname === '/api/library') {
      const items = await ensureVideoFpsMetadata(readLibrary());
      return sendJson(res, 200, { items });
    }

    if (req.method === 'POST' && pathname === '/api/library/upload') {
      const rawName = decodeURIComponent(req.headers['x-filename'] || 'media.bin');
      const category = (req.headers['x-category'] || 'auto').toLowerCase();
      const ext = path.extname(rawName).toLowerCase() || '.mp4';
      const id = crypto.randomUUID().slice(0, 12);
      const storedFilename = `${id}${ext}`;
      const destPath = path.join(LIBRARY_DIR, storedFilename);

      try {
        await new Promise((resolve, reject) => {
          const ws = fs.createWriteStream(destPath);
          req.pipe(ws);
          ws.on('finish', resolve);
          ws.on('error', reject);
          req.on('error', reject);
        });
      } catch (uploadErr) {
        try {
          if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
        } catch {}
        throw uploadErr;
      }

      const item = await finalizeLibraryFile(destPath, id, rawName, category);
      return sendJson(res, 201, { item });
    }

    if (req.method === 'POST' && pathname === '/api/import-path') {
      const body = await readJsonBody(req);
      const srcPath = body.filePath;
      if (!srcPath || !fs.existsSync(srcPath)) {
        return sendJson(res, 400, { error: 'Source file does not exist' });
      }
      const rawName = path.basename(srcPath);
      const ext = path.extname(rawName).toLowerCase() || '.mp4';
      const id = crypto.randomUUID().slice(0, 12);
      const destPath = path.join(LIBRARY_DIR, `${id}${ext}`);
      fs.copyFileSync(srcPath, destPath);

      const item = await finalizeLibraryFile(destPath, id, rawName, 'auto');
      if (body.queue !== false) {
        pendingImports.push(item.id);
      }
      return sendJson(res, 201, { item });
    }

    if (req.method === 'GET' && pathname === '/api/pending-imports') {
      const ids = pendingImports.splice(0, pendingImports.length);
      return sendJson(res, 200, { ids });
    }

    if (req.method === 'GET' && pathname === '/api/context-menu') {
      if (process.platform !== 'win32') {
        return sendJson(res, 200, { installed: false });
      }
      try {
        await runReg(['query', 'HKCU\\Software\\Classes\\*\\shell\\LightAFEditor']);
        return sendJson(res, 200, { installed: true });
      } catch {
        return sendJson(res, 200, { installed: false });
      }
    }

    if (req.method === 'POST' && pathname === '/api/context-menu') {
      if (process.platform !== 'win32') {
        return sendJson(res, 400, { error: 'Windows only' });
      }
      const body = await readJsonBody(req);
      const exePath = path.join(BASE_DIR, 'LightAFEditor.exe');
      const iconPath = path.join(PUBLIC_DIR, 'logo.ico');
      const starKey = 'HKCU\\Software\\Classes\\*\\shell\\LightAFEditor';
      const appKey = 'HKCU\\Software\\Classes\\Applications\\LightAFEditor.exe';
      const oldKinds = ['video', 'audio', 'image'];

      if (body.action === 'uninstall') {
        await runReg(['delete', starKey, '/f']).catch(() => {});
        await runReg(['delete', appKey, '/f']).catch(() => {});
        for (const k of oldKinds) {
          await runReg(['delete', `HKCU\\Software\\Classes\\SystemFileAssociations\\${k}\\shell\\LightAFEditor`, '/f']).catch(() => {});
        }
        return sendJson(res, 200, { ok: true, installed: false });
      }

      const exts = ['.mp4', '.mov', '.mkv', '.webm', '.avi', '.mp3', '.wav', '.ogg', '.m4a', '.flac', '.png', '.jpg', '.jpeg', '.webp', '.gif'];
      const appliesTo = exts.map((e) => `System.FileExtension:="${e}"`).join(' OR ');

      await runReg(['add', starKey, '/ve', '/d', 'Edit with LightAF Editor', '/f']);
      await runReg(['add', starKey, '/v', 'Icon', '/d', iconPath, '/f']);
      await runReg(['add', starKey, '/v', 'Position', '/d', 'Top', '/f']);
      await runReg(['add', starKey, '/v', 'AppliesTo', '/d', appliesTo, '/f']);
      await runReg(['add', `${starKey}\\command`, '/ve', '/d', `"${exePath}" "%1"`, '/f']);

      // Register in "Open with ->"
      await runReg(['add', appKey, '/v', 'FriendlyAppName', '/d', 'LightAF Editor', '/f']);
      await runReg(['add', `${appKey}\\DefaultIcon`, '/ve', '/d', iconPath, '/f']);
      await runReg(['add', `${appKey}\\shell\\open\\command`, '/ve', '/d', `"${exePath}" "%1"`, '/f']);
      for (const ext of exts) {
        await runReg(['add', `${appKey}\\SupportedTypes`, '/v', ext, '/d', '', '/f']);
      }
      return sendJson(res, 200, { ok: true, installed: true });
    }

    if (req.method === 'PATCH' && pathname.startsWith('/api/library/')) {
      const id = pathname.slice('/api/library/'.length);
      const body = await readJsonBody(req);
      const items = readLibrary();
      const idx = items.findIndex((i) => i.id === id);
      if (idx === -1) return sendJson(res, 404, { error: 'Item not found' });

      if (typeof body.name === 'string' && body.name.trim()) {
        items[idx].name = body.name.trim();
      }
      if (typeof body.category === 'string') {
        items[idx].category = body.category;
      }
      if (typeof body.favorite === 'boolean') {
        items[idx].favorite = body.favorite;
      }
      writeLibrary(items);
      return sendJson(res, 200, { item: items[idx] });
    }

    if (req.method === 'DELETE' && pathname.startsWith('/api/library/')) {
      const id = pathname.slice('/api/library/'.length);
      const items = readLibrary();
      const idx = items.findIndex((i) => i.id === id);
      if (idx === -1) return sendJson(res, 404, { error: 'Item not found' });

      const [removed] = items.splice(idx, 1);
      writeLibrary(items);

      const mediaPath = path.join(LIBRARY_DIR, removed.filename);
      if (fs.existsSync(mediaPath)) fs.unlinkSync(mediaPath);
      if (removed.thumb) {
        const thumbPath = path.join(THUMBS_DIR, removed.thumb);
        if (fs.existsSync(thumbPath)) fs.unlinkSync(thumbPath);
      }

      return sendJson(res, 200, { ok: true });
    }

    // --- API: Projects ---
    if (req.method === 'GET' && pathname === '/api/projects') {
      const files = fs.readdirSync(PROJECTS_DIR).filter((f) => f.endsWith('.json'));
      const projects = files
        .map((f) => {
          try {
            const p = JSON.parse(fs.readFileSync(path.join(PROJECTS_DIR, f), 'utf8'));
            return {
              id: p.id || f.replace(/\.json$/, ''),
              name: p.name || f.replace(/\.json$/, ''),
              updatedAt: p.updatedAt || '',
              clipCount: Array.isArray(p.clips) ? p.clips.length : 0,
            };
          } catch {
            return null;
          }
        })
        .filter(Boolean)
        .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
      return sendJson(res, 200, { projects });
    }

    if (req.method === 'GET' && pathname.startsWith('/api/projects/')) {
      const id = pathname.slice('/api/projects/'.length).replace(/[^\w\-]/g, '');
      const filePath = path.join(PROJECTS_DIR, `${id}.json`);
      if (!fs.existsSync(filePath)) return sendJson(res, 404, { error: 'Project not found' });
      try {
        const project = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        return sendJson(res, 200, { project });
      } catch (err) {
        backupCorruptFile(filePath, err);
        return sendJson(res, 500, { error: 'Project file is corrupted. A backup was saved.' });
      }
    }

    if (req.method === 'POST' && pathname === '/api/projects') {
      const body = await readJsonBody(req);
      const id = (body.id || crypto.randomUUID().slice(0, 10)).replace(/[^\w\-]/g, '');
      const project = {
        ...body,
        id,
        name: (body.name || 'Untitled Project').trim(),
        updatedAt: new Date().toISOString(),
      };
      writeJsonAtomic(path.join(PROJECTS_DIR, `${id}.json`), project);
      return sendJson(res, 200, { project });
    }

    if (req.method === 'DELETE' && pathname.startsWith('/api/projects/')) {
      const id = pathname.slice('/api/projects/'.length).replace(/[^\w\-]/g, '');
      const filePath = path.join(PROJECTS_DIR, `${id}.json`);
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      return sendJson(res, 200, { ok: true });
    }

    // --- API: Export ---
    if (req.method === 'POST' && pathname === '/api/export') {
      for (const [runningId, entry] of exportJobs.entries()) {
        if (entry && entry.job && entry.job.status === 'running') {
          return sendJson(res, 409, {
            error: 'An export is already in progress.',
            activeJobId: runningId,
          });
        }
      }

      const body = await readJsonBody(req);
      const items = await ensureVideoFpsMetadata(readLibrary());
      const libraryMap = new Map(items.map((i) => [i.id, i]));

      const safeName = (body.name || 'export')
        .replace(/[^\w\s\-]+/g, '_')
        .trim()
        .replace(/\s+/g, '_') || 'export';
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const outFilename = `${safeName}_${stamp}.mp4`;
      const outPath = path.join(EXPORTS_DIR, outFilename);
      const jobId = crypto.randomUUID().slice(0, 10);

      const job = {
        id: jobId,
        status: 'running',
        progress: 0,
        message: 'Starting FFmpeg...',
        filename: outFilename,
        downloadUrl: `/exports/${encodeURIComponent(outFilename)}`,
        error: null,
      };
      const runtime = {
        proc: null,
        outPath,
        abortController: new AbortController(),
        cancelled: false,
      };
      exportJobs.set(jobId, { job, runtime });

      exportTimeline(
        body,
        libraryMap,
        LIBRARY_DIR,
        outPath,
        (pct, msg) => {
          if (!runtime.cancelled) {
            job.progress = pct;
            job.message = msg;
          }
        },
        {
          signal: runtime.abortController.signal,
          onSpawn: (proc) => {
            runtime.proc = proc;
            if (runtime.cancelled) {
              cancelProcess(proc);
            }
          },
        }
      )
        .then(() => {
          if (runtime.cancelled) return;
          job.status = 'done';
          job.progress = 100;
          job.message = 'Export complete!';
        })
        .catch((err) => {
          if (runtime.cancelled || (err && (err.cancelled || err.code === 'CANCELLED'))) {
            job.status = 'cancelled';
            job.message = 'Export cancelled';
            try {
              if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
            } catch {}
            return;
          }
          logger.error('backend', 'export.failed', err, {
            jobId,
            code: err.code,
            stderrTail: err.stderrTail,
            width: body.width,
            height: body.height,
            clipCount: Array.isArray(body.clips) ? body.clips.length : 0,
            inputCount: err.exportMeta ? err.exportMeta.inputCount : undefined,
            cmdLength: err.exportMeta ? err.exportMeta.cmdLength : undefined,
            deduplicatedInputs: err.exportMeta ? err.exportMeta.deduplicatedInputs : undefined,
          });
          job.status = 'error';
          job.error = err.message || 'Export failed';
          job.message = 'Export failed';
        });

      return sendJson(res, 202, { jobId });
    }

    if (req.method === 'POST' && pathname.startsWith('/api/export/') && pathname.endsWith('/cancel')) {
      const jobId = pathname.slice('/api/export/'.length, -'/cancel'.length);
      const entry = exportJobs.get(jobId);
      if (!entry) return sendJson(res, 404, { error: 'Job not found' });

      const { job, runtime } = entry;
      if (job.status !== 'running') {
        return sendJson(res, 200, { ok: true, status: job.status, alreadyFinished: true });
      }

      runtime.cancelled = true;
      job.status = 'cancelled';
      job.message = 'Export cancelled';
      logger.info('backend', 'export.cancelled', `Export job ${jobId} cancelled by user`, { jobId });

      runtime.abortController.abort();
      if (runtime.proc) {
        cancelProcess(runtime.proc);
      }
      try {
        if (fs.existsSync(runtime.outPath)) fs.unlinkSync(runtime.outPath);
      } catch {}

      return sendJson(res, 200, { ok: true, status: 'cancelled' });
    }

    if (req.method === 'GET' && pathname.startsWith('/api/export/')) {
      const jobId = pathname.slice('/api/export/'.length);
      const entry = exportJobs.get(jobId);
      if (!entry) return sendJson(res, 404, { error: 'Job not found' });
      return sendJson(res, 200, entry.job);
    }

    if (req.method === 'POST' && pathname === '/api/open-exports') {
      if (process.platform === 'win32') {
        execFile('explorer.exe', [EXPORTS_DIR], { windowsHide: false }, () => {});
      }
      return sendJson(res, 200, { ok: true, path: EXPORTS_DIR });
    }

    // --- Media / Thumbs / Exports ---
    if (req.method === 'GET' && pathname.startsWith('/media/')) {
      const fname = path.basename(pathname.slice('/media/'.length));
      return serveFileWithRange(req, res, path.join(LIBRARY_DIR, fname));
    }

    if (req.method === 'GET' && pathname.startsWith('/thumbs/')) {
      const fname = path.basename(pathname.slice('/thumbs/'.length));
      return serveFileWithRange(req, res, path.join(THUMBS_DIR, fname));
    }

    if (req.method === 'GET' && pathname.startsWith('/exports/')) {
      const fname = path.basename(pathname.slice('/exports/'.length));
      return serveFileWithRange(req, res, path.join(EXPORTS_DIR, fname), fname);
    }

    // --- Static Public UI ---
    let relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const filePath = path.join(PUBLIC_DIR, relPath);
    if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    const staticStream = fs.createReadStream(filePath);
    staticStream.on('error', (err) => {
      logger.error('backend', 'static.stream_error', err, { filePath });
      if (!res.destroyed) res.destroy();
    });
    res.on('close', () => {
      if (!staticStream.destroyed) staticStream.destroy();
    });
    staticStream.pipe(res);
  } catch (err) {
    logger.error('backend', 'http.error', err, { method: req.method, pathname });
    console.error(err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: err.message || 'Internal Server Error' });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
});

server.on('error', (err) => {
  logger.recordCrash(err, 'backend', { event: 'server.error', port: PORT });
  console.error('Server error:', err);
  process.exit(1);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    logger.markSessionCleanExit(`signal_${sig.toLowerCase()}`);
    try {
      server.close(() => process.exit(0));
    } catch {
      process.exit(0);
    }
    setTimeout(() => process.exit(0), 1000);
  });
}

server.listen(PORT, '127.0.0.1', () => {
  logger.info('backend', 'server.listening', `Listening on http://127.0.0.1:${PORT}`);
  console.log(`LightAF Editor running at http://127.0.0.1:${PORT}`);
});
