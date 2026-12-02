const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

const {
  REPO_ISSUE_URL,
  createLogger,
  sanitizeText,
  sanitizeValue,
  computeFingerprint,
  buildGithubIssueUrl,
} = require('../logger');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'lightaf-diag-test-'));
}

describe('logger.js diagnostics & resilience', () => {
  it('masks Windows/macOS/Linux user paths and tokens', () => {
    assert.equal(
      sanitizeText('Failed reading C:\\Users\\Alice\\Videos\\secret.mp4'),
      'Failed reading C:\\Users\\<USER>\\Videos\\secret.mp4'
    );
    assert.equal(
      sanitizeText('Path C:/Users/Bob/Desktop/file.png'),
      'Path C:/Users/<USER>/Desktop/file.png'
    );
    assert.equal(
      sanitizeText('Unix /Users/charlie/Movies/a.mov and /home/dave/x.mp4'),
      'Unix /Users/<USER>/Movies/a.mov and /home/<USER>/x.mp4'
    );
    assert.equal(
      sanitizeText('Authorization: Bearer abc.123_XYZ and ghp_1234567890abcdef'),
      'Authorization: Bearer <REDACTED> and <REDACTED>'
    );

    const obj = sanitizeValue({
      token: 'secret-value',
      nested: { path: 'C:\\Users\\Eve\\clip.mp4' },
    });
    assert.equal(obj.token, '<REDACTED>');
    assert.equal(obj.nested.path, 'C:\\Users\\<USER>\\clip.mp4');
  });

  it('computes deterministic 8-char fingerprints', () => {
    const fp1 = computeFingerprint('backend', 'export.failed', 'FFmpeg exited with code 1 at 123ms', 'Error\n  at run (server.js:10:5)');
    const fp2 = computeFingerprint('backend', 'export.failed', 'FFmpeg exited with code 2 at 999ms', 'Error\n  at run (server.js:42:9)');
    const fp3 = computeFingerprint('frontend', 'window.error', 'Different error', '');

    assert.match(fp1, /^[0-9a-f]{8}$/);
    assert.equal(fp1, fp2);
    assert.notEqual(fp1, fp3);
  });

  it('writes structured JSONL logs and rotates when maxFileBytes is exceeded', () => {
    const tmp = makeTempDir();
    try {
      const logger = createLogger({ baseDir: tmp, version: '1.4.1', maxFileBytes: 400, maxFiles: 5 });
      for (let i = 0; i < 8; i++) {
        logger.error('backend', 'test.event', new Error(`Boom #${i} at C:\\Users\\Tester\\file.mp4`), { idx: i });
      }

      const files = fs.readdirSync(logger.logsDir).filter((f) => f.endsWith('.jsonl'));
      assert.equal(files.length, 5, `Expected 5 retained log files, got: ${files.join(', ')}`);

      const entries = logger.readRecentLogs({ limit: 20 });
      assert.equal(entries.length, 5);
      assert.equal(entries[0].level, 'ERROR');
      assert.ok(entries[0].message.includes('C:\\Users\\<USER>\\file.mp4'));
      assert.equal(logger.getRecentErrorCount(), 8);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('detects unclean exits and fatal crashes across sessions', () => {
    const tmp = makeTempDir();
    try {
      // Session 1: start without clean exit
      const logger1 = createLogger({ baseDir: tmp, version: '1.4.1' });
      assert.equal(logger1.markSessionStart(), null);
      logger1.recordCrash(new Error('Simulated fatal crash'), 'backend');

      // Session 2: detects previous crash, then dismisses it and exits cleanly
      const logger2 = createLogger({ baseDir: tmp, version: '1.4.1' });
      const prev = logger2.markSessionStart();
      assert.ok(prev, 'Expected previousCrash to be detected');
      assert.equal(prev.message, 'Simulated fatal crash');
      logger2.dismissPreviousCrash();
      assert.equal(logger2.getPreviousCrash(), null);
      logger2.markSessionCleanExit('normal');

      // Session 3: clean previous exit -> no crash detected
      const logger3 = createLogger({ baseDir: tmp, version: '1.4.1' });
      assert.equal(logger3.markSessionStart(), null);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('builds sanitized diagnostic reports and bounded pre-filled GitHub Issue URLs', () => {
    const tmp = makeTempDir();
    try {
      const logger = createLogger({ baseDir: tmp, version: '1.4.1' });
      logger.markSessionStart();
      logger.error('frontend', 'window.error', new Error('Cannot read C:\\Users\\Alice\\vid.mp4'));

      const report = logger.buildDiagnosticReport({
        userNote: 'Exported from C:\\Users\\Alice\\Desktop',
        projectSummary: { clipCount: 3, trackCount: 4, width: 1920, height: 1080 },
      });

      assert.ok(report.reportText.includes('LightAF Editor — Diagnostic Report'));
      assert.ok(report.reportText.includes('C:\\Users\\<USER>\\Desktop'));
      assert.ok(!report.reportText.includes('Alice'));

      const { issueUrl, markdownReport } = buildGithubIssueUrl({
        title: 'Crash on export',
        userNote: 'Happened at C:\\Users\\Alice\\Desktop',
        report,
        includeLogs: true,
      });

      assert.ok(issueUrl.startsWith(REPO_ISSUE_URL));
      assert.ok(issueUrl.length <= 6500);
      assert.ok(markdownReport.includes('C:\\Users\\<USER>\\Desktop'));
      assert.ok(markdownReport.includes('LightAFEditor-diagnostic-'));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
