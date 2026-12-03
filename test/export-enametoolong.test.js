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
  computeViewportCropAndScale,
  exportTimeline,
} = require('../ffmpeg-helper');

function listLightafTempFiles() {
  return new Set(
    fs
      .readdirSync(os.tmpdir())
      .filter(
        (f) =>
          f.startsWith('lightaf_filter_') ||
          f.startsWith('lightaf_txt_') ||
          f.startsWith('lightaf_chunk_') ||
          f.startsWith('lightaf_audio_') ||
          f.startsWith('lightaf_concat_')
      )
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

  it('computes viewport crop-before-scale for zoomed clips and culls off-screen clips', () => {
    // 1920x1080 source on 1440x2560 canvas at scale=500% (Tokyo project pattern)
    const zoomed = computeViewportCropAndScale(1920, 1080, 1440, 2560, 500, 0, 0);
    assert.equal(zoomed.skip, false);
    assert.ok(zoomed.crop);
    assert.ok(zoomed.crop.w < 1920);
    assert.ok(zoomed.crop.h < 1080);
    assert.ok(zoomed.targetW <= 1440);
    assert.ok(zoomed.targetH <= 2560);
    assert.equal(zoomed.exactScale, true);

    // Off-screen clip should be skipped
    const offscreen = computeViewportCropAndScale(1920, 1080, 1440, 2560, 500, 500, 0);
    assert.equal(offscreen.skip, true);

    // Normal scale=100% fits inside canvas without cropping
    const normal = computeViewportCropAndScale(1920, 1080, 1440, 2560, 100, 0, 0);
    assert.equal(normal.skip, false);
    assert.equal(normal.crop, null);
  });

  it('exports chunked video + single audio pass cleanly and cleans temp files', async () => {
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
        { id: 'v1', libraryId: 'vid-1', track: 'V1', start: 0, duration: 0.4, inPoint: 0, volume: 80, fadeIn: 0.1 },
        { id: 'v2', libraryId: 'vid-1', track: 'V1', start: 0.4, duration: 0.4, inPoint: 0, volume: 80 },
        { id: 'v3', libraryId: 'vid-1', track: 'V1', start: 0.8, duration: 0.4, inPoint: 0, volume: 80, fadeOut: 0.1 },
        { id: 'i1', libraryId: 'img-1', track: 'V2', start: 0.2, duration: 0.5, scale: 50 },
      ],
    };

    const outPath = path.join(outDir, 'chunked_export.mp4');
    const result = await exportTimeline(project, libraryMap, libraryDir, outPath, null, {
      chunkThreshold: 2,
    });
    assert.equal(result, outPath);
    assert.ok(fs.existsSync(outPath));

    const probed = await probeMedia(outPath);
    assert.equal(probed.hasVideo, true);
    assert.equal(probed.hasAudio, true);
    assert.ok(probed.duration >= 1.0);

    const afterTemp = listLightafTempFiles();
    for (const f of afterTemp) {
      assert.ok(beforeTemp.has(f), `Leaked temp file: ${f}`);
    }
  });

  it('cancels an active export via AbortController and cleans up partial/temp files', async () => {
    const beforeTemp = listLightafTempFiles();
    const ac = new AbortController();

    const project = {
      width: 320,
      height: 180,
      fps: 15,
      tracks: [{ id: 'V1', type: 'visual', muted: false }],
      clips: [
        { id: 'v1', libraryId: 'vid-1', track: 'V1', start: 0, duration: 0.5, inPoint: 0, volume: 80 },
      ],
    };

    const outPath = path.join(outDir, 'cancelled_export.mp4');
    await assert.rejects(
      () =>
        exportTimeline(project, libraryMap, libraryDir, outPath, null, {
          signal: ac.signal,
          onSpawn: () => {
            setTimeout(() => ac.abort(), 10);
          },
        }),
      (err) => err && (err.cancelled === true || err.code === 'CANCELLED')
    );

    assert.equal(fs.existsSync(outPath), false);
    const afterTemp = listLightafTempFiles();
    for (const f of afterTemp) {
      assert.ok(beforeTemp.has(f), `Leaked temp file: ${f}`);
    }
  });
});
