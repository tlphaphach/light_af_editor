const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const ffmpegPath = require('ffmpeg-static');

const {
  probeMedia,
  estimateWindowsCommandLength,
  exportTimeline,
} = require('../ffmpeg-helper');

function listLightafTempFiles() {
  return new Set(
    fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('lightaf_filter_') || f.startsWith('lightaf_txt_'))
  );
}

describe('ffmpeg-helper.js ENAMETOOLONG prevention (issue #8)', () => {
  let tmpRoot;
  let libraryDir;
  let outDir;
  let libraryMap;

  before(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lightaf-export-test-'));
    libraryDir = path.join(tmpRoot, 'library');
    outDir = path.join(tmpRoot, 'exports');
    fs.mkdirSync(libraryDir, { recursive: true });
    fs.mkdirSync(outDir, { recursive: true });

    const videoPath = path.join(libraryDir, 'sample.mp4');
    execFileSync(
      ffmpegPath,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=blue:s=160x90:r=15:d=0.5',
        '-f',
        'lavfi',
        '-i',
        'anullsrc=r=44100:cl=stereo',
        '-t',
        '0.5',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        videoPath,
      ],
      { windowsHide: true }
    );

    const imagePath = path.join(libraryDir, 'overlay.png');
    execFileSync(
      ffmpegPath,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=red:s=80x45:d=0.1',
        '-frames:v',
        '1',
        imagePath,
      ],
      { windowsHide: true }
    );

    libraryMap = new Map([
      [
        'vid-1',
        {
          id: 'vid-1',
          filename: 'sample.mp4',
          mediaType: 'video',
          width: 160,
          height: 90,
          fps: 15,
          hasVideo: true,
          hasAudio: true,
        },
      ],
      [
        'img-1',
        {
          id: 'img-1',
          filename: 'overlay.png',
          mediaType: 'image',
          width: 80,
          height: 45,
          hasVideo: true,
          hasAudio: false,
        },
      ],
    ]);
  });

  after(() => {
    if (tmpRoot && fs.existsSync(tmpRoot)) {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('estimates Windows command-line length including quoting', () => {
    const len = estimateWindowsCommandLength('ffmpeg.exe', ['-y', '-i', 'my file.mp4', 'out.mp4']);
    // "ffmpeg.exe"(10) + 1 + "-y"(2) + 1 + "-i"(2) + 1 + '"my file.mp4"'(13) + 1 + "out.mp4"(7) = 38
    assert.equal(len, 38);
  });

  it('exports a high-clip-count timeline (>32KB inline filtergraph) without ENAMETOOLONG and cleans temp files', async () => {
    const beforeTemp = listLightafTempFiles();

    const clips = [];
    // 65 video clips + 65 text clips = 130 clips (~40KB+ if passed inline to -filter_complex)
    for (let i = 0; i < 65; i++) {
      const start = Number((i * 0.05).toFixed(3));
      clips.push({
        id: `v-${i}`,
        libraryId: 'vid-1',
        track: 'V1',
        start,
        duration: 0.05,
        inPoint: 0,
        volume: 50,
      });
      clips.push({
        id: `t-${i}`,
        clipType: 'text',
        track: 'V2',
        start,
        duration: 0.05,
        text: `Caption ${i}`,
        fontSize: 24,
      });
    }

    const project = {
      width: 320,
      height: 180,
      fps: 15,
      tracks: [
        { id: 'V2', type: 'visual', muted: false },
        { id: 'V1', type: 'visual', muted: false },
      ],
      clips,
    };

    const outPath = path.join(outDir, 'high_clip_count.mp4');
    const result = await exportTimeline(project, libraryMap, libraryDir, outPath);
    assert.equal(result, outPath);
    assert.ok(fs.existsSync(outPath));

    const probed = await probeMedia(outPath);
    assert.equal(probed.hasVideo, true);
    assert.equal(probed.hasAudio, true);
    assert.ok(probed.duration > 2.5);

    const afterTemp = listLightafTempFiles();
    for (const f of afterTemp) {
      assert.ok(beforeTemp.has(f), `Leaked temp file: ${f}`);
    }
  });

  it('falls back to deduplicated inputs via split/asplit when command length exceeds threshold', async () => {
    const beforeTemp = listLightafTempFiles();

    const project = {
      width: 320,
      height: 180,
      fps: 15,
      tracks: [
        { id: 'V2', type: 'visual', muted: false },
        { id: 'V1', type: 'visual', muted: false },
      ],
      clips: [
        { id: 'v1', libraryId: 'vid-1', track: 'V1', start: 0, duration: 0.3, inPoint: 0, volume: 80 },
        { id: 'v2', libraryId: 'vid-1', track: 'V1', start: 0.3, duration: 0.3, inPoint: 0.1, volume: 80 },
        { id: 'i1', libraryId: 'img-1', track: 'V2', start: 0, duration: 0.25, scale: 50 },
        { id: 'i2', libraryId: 'img-1', track: 'V2', start: 0.3, duration: 0.3, scale: 50 },
      ],
    };

    const outPath = path.join(outDir, 'dedup_fallback.mp4');
    const result = await exportTimeline(project, libraryMap, libraryDir, outPath, null, {
      maxCmdLength: 100,
    });
    assert.equal(result, outPath);
    assert.ok(fs.existsSync(outPath));

    const probed = await probeMedia(outPath);
    assert.equal(probed.hasVideo, true);
    assert.equal(probed.hasAudio, true);
    assert.ok(probed.duration >= 0.5);

    const afterTemp = listLightafTempFiles();
    for (const f of afterTemp) {
      assert.ok(beforeTemp.has(f), `Leaked temp file: ${f}`);
    }
  });
});
