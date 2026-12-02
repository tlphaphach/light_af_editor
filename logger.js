const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const REPO_ISSUE_URL = 'https://github.com/tlphaphach/light_af_editor/issues/new';
const MAX_URL_LENGTH = 6500;

/**
 * Mask local user home directories and sensitive tokens from text.
 */
function sanitizeText(input) {
  if (input === null || input === undefined) return '';
  let text = String(input);
  // Windows user paths (both backslash and forward slash)
  text = text.replace(/([A-Za-z]:\\Users\\)([^\\/\s"']+)/gi, '$1<USER>');
  text = text.replace(/([A-Za-z]:\/Users\/)([^/\s"']+)/gi, '$1<USER>');
  // macOS / Linux home paths
  text = text.replace(/(\/Users\/|\/home\/)([^/\s"']+)/g, '$1<USER>');
  // Common auth tokens / GitHub PATs
  text = text.replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, 'Bearer <REDACTED>');
  text = text.replace(/gh[pousr]_[A-Za-z0-9_]{10,}/g, '<REDACTED>');
  text = text.replace(/github_pat_[A-Za-z0-9_]{10,}/g, '<REDACTED>');
  return text;
}

/**
 * Recursively sanitize strings inside objects and arrays.
 */
function sanitizeValue(val, depth = 0) {
  if (depth > 5) return '[Truncated]';
  if (val === null || val === undefined) return val;
  if (typeof val === 'string') return sanitizeText(val);
  if (typeof val === 'number' || typeof val === 'boolean') return val;
  if (val instanceof Error) {
    return {
      name: val.name,
      message: sanitizeText(val.message),
      stack: sanitizeText(val.stack || ''),
    };
  }
  if (Array.isArray(val)) {
    return val.slice(0, 50).map((item) => sanitizeValue(item, depth + 1));
  }
  if (typeof val === 'object') {
    const out = {};
    const keys = Object.keys(val).slice(0, 50);
    for (const k of keys) {
      if (/token|password|secret|authorization|cookie/i.test(k)) {
        out[k] = '<REDACTED>';
      } else {
        out[k] = sanitizeValue(val[k], depth + 1);
      }
    }
    return out;
  }
  return sanitizeText(String(val));
}

/**
 * Compute a stable 8-char fingerprint for deduplicating similar errors.
 */
function computeFingerprint(source, event, message, stack = '') {
  const normMsg = sanitizeText(message || '')
    .replace(/\b0x[0-9a-f]+\b/gi, '<HEX>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<UUID>')
    .replace(/\d+/g, '<N>');

  const firstFrame =
    sanitizeText(stack || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.startsWith('at ')) || '';
  const normFrame = firstFrame.replace(/:\d+:\d+/g, ':N:N');

  const raw = `${source || ''}|${event || ''}|${normMsg}|${normFrame}`;
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 8);
}

function formatDateStamp(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function writeJsonSafe(filePath, obj) {
  try {
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  } catch {
    try {
      fs.writeFileSync(filePath, JSON.stringify(obj, null, 2), 'utf8');
    } catch {}
  }
}

/**
 * Create a structured JSONL logger with rotation, retention, crash detection, and diagnostic reporting.
 */
function createLogger(options = {}) {
  const baseDir = options.baseDir || process.cwd();
  const version = options.version || '0.0.0';
  const maxFileBytes = options.maxFileBytes || 5 * 1024 * 1024;
  const maxFiles = options.maxFiles || 10;
  const maxAgeDays = options.maxAgeDays || 7;
  const logsDir = path.join(baseDir, 'data', 'logs');

  try {
    fs.mkdirSync(logsDir, { recursive: true });
  } catch {}

  const sessionStatePath = path.join(logsDir, 'session-state.json');
  const lastCrashPath = path.join(logsDir, 'last-crash.json');
  const sessionId = `s_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;

  let previousCrash = null;
  let recentErrorCount = 0;

  function listLogFiles() {
    try {
      return fs
        .readdirSync(logsDir)
        .filter((f) => /^app-\d{4}-\d{2}-\d{2}(?:\.\d+)?\.jsonl$/.test(f))
        .map((name) => {
          const full = path.join(logsDir, name);
          const stat = fs.statSync(full);
          return { name, full, mtimeMs: stat.mtimeMs, size: stat.size };
        })
        .sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));
    } catch {
      return [];
    }
  }

  function pruneOldLogs() {
    try {
      const files = listLogFiles();
      const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;

      const remaining = [];
      for (const f of files) {
        if (f.mtimeMs < cutoff) {
          try {
            fs.unlinkSync(f.full);
          } catch {}
        } else {
          remaining.push(f);
        }
      }

      while (remaining.length > maxFiles) {
        const oldest = remaining.shift();
        if (oldest) {
          try {
            fs.unlinkSync(oldest.full);
          } catch {}
        }
      }
    } catch {}
  }

  function getActiveLogPath() {
    const stamp = formatDateStamp();
    const baseName = `app-${stamp}.jsonl`;
    const basePath = path.join(logsDir, baseName);

    try {
      if (!fs.existsSync(basePath)) {
        return basePath;
      }
      const stat = fs.statSync(basePath);
      if (stat.size < maxFileBytes) {
        return basePath;
      }
      // Roll over numbered files
      let idx = 1;
      while (idx < 1000) {
        const candidate = path.join(logsDir, `app-${stamp}.${idx}.jsonl`);
        if (!fs.existsSync(candidate) || fs.statSync(candidate).size < maxFileBytes) {
          return candidate;
        }
        idx++;
      }
      return path.join(logsDir, `app-${stamp}.${Date.now()}.jsonl`);
    } catch {
      return basePath;
    }
  }

  function writeEntry(level, source, event, errOrMsg, context = {}) {
    try {
      const isErr = errOrMsg instanceof Error;
      const rawMsg = isErr ? errOrMsg.message || errOrMsg.name : String(errOrMsg || '');
      const rawStack = isErr ? errOrMsg.stack || '' : (context && context.stack) || '';

      const message = sanitizeText(rawMsg);
      const stack = sanitizeText(rawStack);
      const cleanContext = sanitizeValue(context || {});
      if (cleanContext && typeof cleanContext === 'object' && 'stack' in cleanContext) {
        delete cleanContext.stack;
      }

      const fingerprint = computeFingerprint(source, event, message, stack);
      const entry = {
        ts: new Date().toISOString(),
        level,
        source: String(source || 'backend'),
        event: String(event || 'log'),
        message,
        ...(stack ? { stack } : {}),
        ...(cleanContext && Object.keys(cleanContext).length > 0 ? { context: cleanContext } : {}),
        fingerprint,
        sessionId,
        version,
      };

      if (level === 'ERROR' || level === 'FATAL') {
        recentErrorCount++;
      }

      const targetPath = getActiveLogPath();
      const existed = fs.existsSync(targetPath);
      fs.appendFileSync(targetPath, JSON.stringify(entry) + '\n', 'utf8');
      if (!existed) {
        pruneOldLogs();
      }
      return entry;
    } catch (err) {
      try {
        console.error('Logger write failed:', err.message);
      } catch {}
      return null;
    }
  }

  function markSessionStart() {
    pruneOldLogs();

    const existingCrash = readJsonSafe(lastCrashPath);
    const prevSession = readJsonSafe(sessionStatePath);

    if (existingCrash) {
      previousCrash = existingCrash;
    } else if (prevSession && prevSession.cleanExit === false) {
      previousCrash = {
        ts: prevSession.startedAt || new Date().toISOString(),
        detectedAt: new Date().toISOString(),
        source: 'backend',
        reason: 'unclean_exit',
        message: 'Previous session did not exit cleanly (unexpected termination or crash).',
        fingerprint: computeFingerprint('backend', 'unclean_exit', 'unexpected termination', ''),
        version: prevSession.version || version,
        previousSession: prevSession,
      };
      writeJsonSafe(lastCrashPath, previousCrash);
    }

    writeJsonSafe(sessionStatePath, {
      sessionId,
      pid: process.pid,
      version,
      startedAt: new Date().toISOString(),
      cleanExit: false,
    });

    return previousCrash;
  }

  function recordCrash(err, source = 'backend', context = {}) {
    const entry = writeEntry('FATAL', source, context.event || 'crash', err, context);
    const crashRecord = {
      ts: entry ? entry.ts : new Date().toISOString(),
      source,
      reason: 'fatal_error',
      message: entry ? entry.message : sanitizeText(err && err.message ? err.message : String(err)),
      stack: entry && entry.stack ? entry.stack : sanitizeText(err && err.stack ? err.stack : ''),
      fingerprint: entry ? entry.fingerprint : computeFingerprint(source, 'crash', String(err), ''),
      version,
      sessionId,
      context: sanitizeValue(context),
    };
    writeJsonSafe(lastCrashPath, crashRecord);
    return crashRecord;
  }

  function markSessionCleanExit(reason = 'normal') {
    const current = readJsonSafe(sessionStatePath) || {};
    writeJsonSafe(sessionStatePath, {
      ...current,
      sessionId,
      pid: process.pid,
      version,
      cleanExit: true,
      exitedAt: new Date().toISOString(),
      reason,
    });
  }

  function getPreviousCrash() {
    return previousCrash;
  }

  function dismissPreviousCrash() {
    previousCrash = null;
    try {
      if (fs.existsSync(lastCrashPath)) {
        fs.unlinkSync(lastCrashPath);
      }
    } catch {}
  }

  function readRecentLogs({ limit = 60, levels = null } = {}) {
    const files = listLogFiles();
    const entries = [];
    // Read from newest to oldest until we have enough
    for (let i = files.length - 1; i >= 0; i--) {
      try {
        const raw = fs.readFileSync(files[i].full, 'utf8');
        const lines = raw.split(/\r?\n/).filter(Boolean);
        for (let j = lines.length - 1; j >= 0; j--) {
          try {
            const parsed = JSON.parse(lines[j]);
            if (levels && !levels.includes(parsed.level)) continue;
            entries.push(parsed);
            if (entries.length >= limit) {
              return entries.reverse();
            }
          } catch {}
        }
      } catch {}
    }
    return entries.reverse();
  }

  function getSystemInfo() {
    return {
      appVersion: version,
      nodeVersion: process.version,
      platform: process.platform,
      release: os.release(),
      arch: os.arch(),
      cpus: os.cpus().length,
      totalMemMB: Math.round(os.totalmem() / (1024 * 1024)),
      freeMemMB: Math.round(os.freemem() / (1024 * 1024)),
    };
  }

  function buildDiagnosticReport({ userNote = '', projectSummary = null, limit = 60, includeLogs = true } = {}) {
    const system = getSystemInfo();
    const entries = includeLogs ? readRecentLogs({ limit }) : [];
    const errorEntries = entries.filter((e) => e.level === 'ERROR' || e.level === 'FATAL');
    const latestError = errorEntries[errorEntries.length - 1] || null;
    const fingerprint =
      (previousCrash && previousCrash.fingerprint) ||
      (latestError && latestError.fingerprint) ||
      'none';

    const generatedAt = new Date().toISOString();
    const cleanNote = sanitizeText(userNote || '').trim();
    const cleanProj = projectSummary ? sanitizeValue(projectSummary) : null;

    const lines = [
      '============================================================',
      'LightAF Editor — Diagnostic Report',
      '============================================================',
      `Generated:    ${generatedAt}`,
      `App Version:  v${system.appVersion}`,
      `Node.js:      ${system.nodeVersion}`,
      `OS:           ${system.platform} ${system.release} (${system.arch})`,
      `Hardware:     ${system.cpus} CPUs | ${system.freeMemMB} MB free / ${system.totalMemMB} MB total`,
      `Fingerprint:  ${fingerprint}`,
      '',
    ];

    if (cleanNote) {
      lines.push('--- User Description ---', cleanNote, '');
    }

    if (cleanProj) {
      lines.push(
        '--- Project Summary ---',
        `Clips: ${cleanProj.clipCount ?? 0} | Tracks: ${cleanProj.trackCount ?? 0} | Resolution: ${cleanProj.width || '?'}x${cleanProj.height || '?'}`,
        ''
      );
    }

    if (previousCrash) {
      lines.push(
        '--- Previous Unclean Exit / Crash ---',
        `Time:        ${previousCrash.ts || previousCrash.detectedAt || 'unknown'}`,
        `Reason:      ${previousCrash.reason || 'unknown'}`,
        `Source:      ${previousCrash.source || 'backend'}`,
        `Message:     ${previousCrash.message || ''}`,
        ...(previousCrash.stack ? [`Stack:\n${previousCrash.stack}`] : []),
        ''
      );
    }

    if (includeLogs) {
      lines.push(`--- Recent Logs (${entries.length} entries) ---`);
      if (entries.length === 0) {
        lines.push('(No log entries recorded)');
      } else {
        for (const e of entries) {
          lines.push(`[${e.ts}] [${e.level}] [${e.source}/${e.event}] ${e.message}`);
          if (e.context && Object.keys(e.context).length > 0) {
            lines.push(`  context: ${JSON.stringify(e.context)}`);
          }
          if (e.stack) {
            lines.push(
              ...e.stack
                .split(/\r?\n/)
                .slice(0, 6)
                .map((l) => `  ${l}`)
            );
          }
        }
      }
    }

    return {
      generatedAt,
      system,
      previousCrash,
      fingerprint,
      entries,
      reportText: lines.join('\n'),
    };
  }

  return {
    logsDir,
    sessionId,
    info: (source, event, msg, ctx) => writeEntry('INFO', source, event, msg, ctx),
    warn: (source, event, msg, ctx) => writeEntry('WARN', source, event, msg, ctx),
    error: (source, event, errOrMsg, ctx) => writeEntry('ERROR', source, event, errOrMsg, ctx),
    fatal: (source, event, errOrMsg, ctx) => writeEntry('FATAL', source, event, errOrMsg, ctx),
    log: (level, source, event, errOrMsg, ctx) => {
      const normalized = ['INFO', 'WARN', 'ERROR', 'FATAL'].includes(String(level || '').toUpperCase())
        ? String(level).toUpperCase()
        : 'INFO';
      return writeEntry(normalized, source, event, errOrMsg, ctx);
    },
    markSessionStart,
    recordCrash,
    markSessionCleanExit,
    getPreviousCrash,
    dismissPreviousCrash,
    getRecentErrorCount: () => recentErrorCount,
    readRecentLogs,
    getSystemInfo,
    buildDiagnosticReport,
  };
}

/**
 * Build a pre-filled GitHub New Issue URL + Markdown body from a diagnostic report.
 */
function buildGithubIssueUrl({ title = '', userNote = '', report, includeLogs = true } = {}) {
  const sys = (report && report.system) || {};
  const fp = (report && report.fingerprint) || 'none';
  const cleanTitle = sanitizeText(title || '').trim() || `Bug Report (v${sys.appVersion || 'unknown'})`;
  const cleanNote = sanitizeText(userNote || '').trim() || '_No additional description provided._';

  const errorEntries = ((report && report.entries) || []).filter(
    (e) => e.level === 'ERROR' || e.level === 'FATAL'
  );
  const topErrors = errorEntries.slice(-5);

  const mdParts = [
    '### Description',
    cleanNote,
    '',
    '### Environment',
    `| Key | Value |`,
    `| --- | --- |`,
    `| App Version | \`v${sys.appVersion || 'unknown'}\` |`,
    `| OS | \`${sys.platform || 'unknown'} ${sys.release || ''} (${sys.arch || ''})\` |`,
    `| Node.js | \`${sys.nodeVersion || 'unknown'}\` |`,
    `| Fingerprint | \`${fp}\` |`,
    '',
  ];

  if (report && report.previousCrash) {
    mdParts.push(
      '### Previous Crash / Unclean Exit',
      '```',
      `${report.previousCrash.message || 'Unclean exit'}`,
      ...(report.previousCrash.stack ? [report.previousCrash.stack.split(/\r?\n/).slice(0, 6).join('\n')] : []),
      '```',
      ''
    );
  }

  if (includeLogs && topErrors.length > 0) {
    mdParts.push('### Recent Errors', '```');
    for (const e of topErrors) {
      mdParts.push(`[${e.ts}] [${e.level}] [${e.source}/${e.event}] ${e.message}`);
      if (e.stack) {
        mdParts.push(e.stack.split(/\r?\n/).slice(0, 3).join('\n'));
      }
    }
    mdParts.push('```', '');
  }

  mdParts.push('> **Note:** Please attach the downloaded `LightAFEditor-diagnostic-*.log` file by dragging and dropping it here.');

  const markdownReport = mdParts.join('\n');

  const buildUrl = (bodyText) => {
    const params = new URLSearchParams({
      title: cleanTitle,
      labels: 'bug',
      body: bodyText,
    });
    return `${REPO_ISSUE_URL}?${params.toString()}`;
  };

  let issueUrl = buildUrl(markdownReport);
  if (issueUrl.length > MAX_URL_LENGTH) {
    // Trim body while keeping instructions intact
    const suffix = '\n\n...(truncated — please attach the downloaded `.log` file)';
    let low = 200;
    let high = markdownReport.length;
    let best = markdownReport.slice(0, 400) + suffix;
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      const candidate = markdownReport.slice(0, mid) + suffix;
      if (buildUrl(candidate).length <= MAX_URL_LENGTH) {
        best = candidate;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    issueUrl = buildUrl(best);
  }

  return { issueUrl, markdownReport };
}

module.exports = {
  REPO_ISSUE_URL,
  createLogger,
  sanitizeText,
  sanitizeValue,
  computeFingerprint,
  buildGithubIssueUrl,
};
