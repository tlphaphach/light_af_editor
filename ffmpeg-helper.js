const { spawn, execFile } = require('child_process');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const os = require('os');
const ffmpegPath = require('ffmpeg-static');

const WIN_CMD_SAFE_LIMIT = 28000;
const CHUNK_VISUAL_INPUT_THRESHOLD = 20;
const MAX_INPUTS_PER_CHUNK = 16;
const MAX_CHUNK_DURATION_SEC = 15;

function cancelProcess(proc) {
  if (!proc) return;
  proc._lightafCancelled = true;
  const forceTaskkill = () => {
    if (process.platform === 'win32' && proc.pid) {
      execFile('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true }, () => {});
    }
  };

  let killFailed = false;
  try {
    if (proc.exitCode === null && proc.signalCode === null && !proc.killed) {
      proc.kill('SIGTERM');
    }
  } catch {
    killFailed = true;
  }

  if (process.platform === 'win32' && proc.pid) {
    if (killFailed) {
      forceTaskkill();
    } else if (proc.exitCode === null && proc.signalCode === null) {
      const timer = setTimeout(() => {
        if (proc.exitCode === null && proc.signalCode === null) {
          forceTaskkill();
        }
      }, 250);
      if (typeof timer.unref === 'function') timer.unref();
      proc.once('close', () => clearTimeout(timer));
    }
  }
}

/**
 * Compute viewport-aware crop-before-scale parameters so zoomed clips (e.g. scale=500%)
 * crop off-screen source pixels before scaling instead of allocating huge RGBA buffers.
 */
function computeViewportCropAndScale(srcW, srcH, canvasW, canvasH, scalePct, posX, posY) {
  const targetW = Math.max(2, Math.round((canvasW * scalePct) / 100 / 2) * 2);
  const targetH = Math.max(2, Math.round((canvasH * scalePct) / 100 / 2) * 2);
  const defaultOverlayX = `(W-w)/2+(W*${(posX / 100).toFixed(3)})`;
  const defaultOverlayY = `(H-h)/2+(H*${(posY / 100).toFixed(3)})`;

  if (!srcW || !srcH || srcW <= 0 || srcH <= 0) {
    return {
      skip: false,
      crop: null,
      targetW,
      targetH,
      exactScale: false,
      overlayX: defaultOverlayX,
      overlayY: defaultOverlayY,
      upscaled: false,
    };
  }

  const fitScale = Math.min(targetW / srcW, targetH / srcH);
  const dispW = srcW * fitScale;
  const dispH = srcH * fitScale;

  if (dispW <= canvasW && dispH <= canvasH) {
    return {
      skip: false,
      crop: null,
      targetW,
      targetH,
      exactScale: false,
      overlayX: defaultOverlayX,
      overlayY: defaultOverlayY,
      upscaled: dispW > srcW || dispH > srcH,
    };
  }

  const left = (canvasW - dispW) / 2 + canvasW * (posX / 100);
  const top = (canvasH - dispH) / 2 + canvasH * (posY / 100);
  const visLeft = Math.max(0, left);
  const visTop = Math.max(0, top);
  const visRight = Math.min(canvasW, left + dispW);
  const visBottom = Math.min(canvasH, top + dispH);

  if (visRight - visLeft < 1 || visBottom - visTop < 1) {
    return { skip: true };
  }

  let cropX = Math.max(0, Math.floor((visLeft - left) / fitScale));
  let cropY = Math.max(0, Math.floor((visTop - top) / fitScale));
  let cropRight = Math.min(srcW, Math.ceil((visRight - left) / fitScale));
  let cropBottom = Math.min(srcH, Math.ceil((visBottom - top) / fitScale));

  let cropW = cropRight - cropX;
  let cropH = cropBottom - cropY;
  if (cropW < 2) {
    cropW = Math.min(2, srcW);
    cropX = Math.max(0, Math.min(cropX, srcW - cropW));
  }
  if (cropH < 2) {
    cropH = Math.min(2, srcH);
    cropY = Math.max(0, Math.min(cropY, srcH - cropH));
  }

  const outW = Math.max(2, Math.min(canvasW, Math.round((cropW * fitScale) / 2) * 2));
  const outH = Math.max(2, Math.min(canvasH, Math.round((cropH * fitScale) / 2) * 2));
  const ovX = Math.round(left + cropX * fitScale);
  const ovY = Math.round(top + cropY * fitScale);

  return {
    skip: false,
    crop: { x: cropX, y: cropY, w: cropW, h: cropH },
    targetW: outW,
    targetH: outH,
    exactScale: true,
    overlayX: String(ovX),
    overlayY: String(ovY),
    upscaled: outW > cropW || outH > cropH,
  };
}

/**
 * Estimate the Windows CreateProcessW command-line length for a command + args array.
 */
function estimateWindowsCommandLength(command, args) {
  const tokens = [command, ...(Array.isArray(args) ? args : [])];
  let len = 0;
  for (let i = 0; i < tokens.length; i++) {
    const s = String(tokens[i] ?? '');
    const needsQuotes = s.length === 0 || /[\s"]/.test(s);
    len += s.length + (needsQuotes ? 2 : 0);
    if (i > 0) len += 1;
  }
  return len;
}

function toSafeRelativeInput(filename) {
  const normalized = String(filename || '');
  return normalized.startsWith('-') ? `./${normalized}` : normalized;
}

function resolveWindowsFont(fontFamily, bold, italic) {
  const fontsDir = 'C:/Windows/Fonts';
  const fam = (fontFamily || 'Arial').toLowerCase();
  const candidates = [];

  if (fam.includes('impact')) candidates.push('impact.ttf');
  else if (fam.includes('verdana')) {
    if (bold && italic) candidates.push('verdanaz.ttf');
    else if (bold) candidates.push('verdanab.ttf');
    else if (italic) candidates.push('verdanai.ttf');
    candidates.push('verdana.ttf');
  } else if (fam.includes('georgia')) {
    if (bold && italic) candidates.push('georgiaz.ttf');
    else if (bold) candidates.push('georgiab.ttf');
    else if (italic) candidates.push('georgiai.ttf');
    candidates.push('georgia.ttf');
  } else if (fam.includes('times')) {
    if (bold && italic) candidates.push('timesbi.ttf');
    else if (bold) candidates.push('timesbd.ttf');
    else if (italic) candidates.push('timesi.ttf');
    candidates.push('times.ttf');
  } else if (fam.includes('courier')) {
    if (bold && italic) candidates.push('courbi.ttf');
    else if (bold) candidates.push('courbd.ttf');
    else if (italic) candidates.push('couri.ttf');
    candidates.push('cour.ttf');
  } else if (fam.includes('comic')) {
    if (bold) candidates.push('comicbd.ttf');
    candidates.push('comic.ttf');
  } else if (fam.includes('tahoma')) {
    if (bold) candidates.push('tahomabd.ttf');
    candidates.push('tahoma.ttf');
  } else if (fam.includes('trebuchet')) {
    if (bold && italic) candidates.push('trebucbi.ttf');
    else if (bold) candidates.push('trebucbd.ttf');
    else if (italic) candidates.push('trebuci.ttf');
    candidates.push('trebuc.ttf');
  }

  if (bold && italic) candidates.push('arialbi.ttf');
  else if (bold) candidates.push('arialbd.ttf');
  else if (italic) candidates.push('ariali.ttf');
  candidates.push('arial.ttf');

  for (const file of candidates) {
    const full = path.join(fontsDir, file);
    if (fs.existsSync(full)) {
      return full.replace(/\\/g, '/').replace(/^([A-Za-z]):/, '$1\\:');
    }
  }
  return null;
}

/**
 * Probe media file using `ffmpeg -i` (avoids needing a separate ffprobe binary).
 * Returns { duration, width, height, fps, hasVideo, hasAudio }.
 */
function probeMedia(filePath) {
  return new Promise((resolve) => {
    execFile(ffmpegPath, ['-hide_banner', '-i', filePath], { windowsHide: true }, (_err, _stdout, stderr) => {
      const text = stderr || '';
      let duration = 0;
      const durMatch = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
      if (durMatch) {
        duration =
          parseInt(durMatch[1], 10) * 3600 +
          parseInt(durMatch[2], 10) * 60 +
          parseFloat(durMatch[3]);
      }

      const hasVideo = /Stream\s+#\d+:\d+.*Video:/i.test(text);
      const hasAudio = /Stream\s+#\d+:\d+.*Audio:/i.test(text);

      let width = 0;
      let height = 0;
      const resMatch = text.match(/Video:.*?,\s*(\d{2,5})x(\d{2,5})[\s,]/);
      if (resMatch) {
        width = parseInt(resMatch[1], 10);
        height = parseInt(resMatch[2], 10);
      }

      let fps = 0;
      const videoLine = text.split(/\r?\n/).find((l) => /Stream\s+#\d+:\d+.*Video:/i.test(l)) || '';
      const fpsMatch = videoLine.match(/(\d+(?:\.\d+)?)\s*fps\b/i) || videoLine.match(/(\d+(?:\.\d+)?)\s*tbr\b/i);
      if (fpsMatch) {
        const parsedFps = parseFloat(fpsMatch[1]);
        if (Number.isFinite(parsedFps) && parsedFps > 0 && parsedFps <= 240) {
          fps = Math.round(parsedFps * 100) / 100;
        }
      }

      resolve({
        duration: Number.isFinite(duration) ? duration : 0,
        width,
        height,
        fps,
        hasVideo,
        hasAudio,
      });
    });
  });
}

/**
 * Generate a JPEG thumbnail for video or image files.
 */
function generateThumbnail(filePath, outThumbPath, mediaType) {
  return new Promise((resolve) => {
    const args =
      mediaType === 'image'
        ? ['-y', '-hide_banner', '-loglevel', 'error', '-i', filePath, '-vf', 'scale=320:-1', '-frames:v', '1', outThumbPath]
        : ['-y', '-hide_banner', '-loglevel', 'error', '-ss', '0.5', '-i', filePath, '-vf', 'scale=320:-1', '-frames:v', '1', outThumbPath];

    execFile(ffmpegPath, args, { windowsHide: true }, (err) => {
      if (err && mediaType === 'video') {
        // Retry at 0s in case video is shorter than 0.5s
        execFile(
          ffmpegPath,
          ['-y', '-hide_banner', '-loglevel', 'error', '-i', filePath, '-vf', 'scale=320:-1', '-frames:v', '1', outThumbPath],
          { windowsHide: true },
          (err2) => resolve(!err2 && fs.existsSync(outThumbPath))
        );
        return;
      }
      resolve(!err && fs.existsSync(outThumbPath));
    });
  });
}

/**
 * Chain FFmpeg atempo filters (each in [0.5, 2.0]) for any speed in [0.1, 100].
 */
function buildAtempoFilters(speed) {
  const filters = [];
  let rem = speed;
  while (rem > 2.0) {
    filters.push('atempo=2.0');
    rem /= 2.0;
  }
  while (rem < 0.5) {
    filters.push('atempo=0.5');
    rem /= 0.5;
  }
  if (Math.abs(rem - 1.0) > 0.0001) {
    filters.push(`atempo=${rem.toFixed(4)}`);
  }
  return filters;
}

function roundEven(val) {
  return Math.max(2, Math.round(val / 2) * 2);
}

/**
 * Resolve the target export frame rate.
 * Retains 60fps when `exportFps` is 'auto' and any active visual video clip is >= 50fps.
 */
function resolveExportFps(project, libraryMap) {
  const requested = project.exportFps !== undefined ? project.exportFps : project.fps;
  if (requested !== undefined && requested !== null && requested !== 'auto') {
    const num = Number(requested);
    if (Number.isFinite(num) && num >= 10 && num <= 120) {
      return Math.round(num);
    }
  }

  const tracks = Array.isArray(project.tracks) ? project.tracks : [];
  const mutedTracks = new Set(tracks.filter((t) => t.muted).map((t) => t.id));
  const clips = Array.isArray(project.clips) ? project.clips : [];

  let maxSourceFps = 0;
  for (const c of clips) {
    if (c.clipType === 'text') continue;
    if (!c.track || mutedTracks.has(c.track) || !c.track.startsWith('V')) continue;
    const item = libraryMap.get(c.libraryId);
    if (!item || item.mediaType !== 'video') continue;
    const f = Number(item.fps || 0);
    if (Number.isFinite(f) && f > maxSourceFps) maxSourceFps = f;
  }

  return maxSourceFps >= 50 ? 60 : 30;
}

/**
 * Resolve final output dimensions for a given upscale mode while preserving aspect ratio.
 * Caps the longest edge at 4096px to keep CPU encoding practical.
 */
function resolveExportDimensions(baseW, baseH, upscaleMode) {
  const w = Math.max(2, Number(baseW) || 1280);
  const h = Math.max(2, Number(baseH) || 720);
  const mode = String(upscaleMode || 'off').toLowerCase();

  if (mode === 'off' || mode === 'none' || mode === '1x') {
    return { width: roundEven(w), height: roundEven(h), scaleFactor: 1, upscaled: false, capped: false };
  }

  const MAX_DIM = 4096;
  let mult = 1;
  if (mode === '1.5x') {
    mult = 1.5;
  } else if (mode === '2x') {
    mult = 2;
  } else if (mode === '1080p') {
    mult = Math.max(1, 1080 / Math.min(w, h));
  } else if (mode === '1440p' || mode === '2k') {
    mult = Math.max(1, 1440 / Math.min(w, h));
  } else if (mode === '2160p' || mode === '4k') {
    mult = Math.max(1, 2160 / Math.min(w, h));
  }

  let targetW = w * mult;
  let targetH = h * mult;
  let capped = false;
  const maxEdge = Math.max(targetW, targetH);
  if (maxEdge > MAX_DIM) {
    const capRatio = MAX_DIM / maxEdge;
    targetW *= capRatio;
    targetH *= capRatio;
    capped = true;
  }

  const outW = roundEven(targetW);
  const outH = roundEven(targetH);
  return {
    width: outW,
    height: outH,
    scaleFactor: outW / w,
    upscaled: outW > w || outH > h,
    capped,
  };
}

function buildFfmpegGraph({
  width,
  height,
  fps,
  totalDuration,
  dims,
  upscaleMode,
  upscaleSharpen,
  scaleFactor,
  clips,
  visualClips,
  audioClips,
  usedClipIds,
  libraryMap,
  resolvedLibraryDir,
  textFileByClip,
  deduplicateInputs,
  audioOnly = false,
}) {
  const inputArgs = ['-y', '-hide_banner'];
  let inputCount = 0;

  if (!audioOnly) {
    // Input 0: base black canvas
    inputArgs.push('-f', 'lavfi', '-i', `color=c=black:s=${width}x${height}:r=${fps}:d=${totalDuration.toFixed(3)}`);
  }

  const clipInputIdx = new Map();

  if (!deduplicateInputs) {
    for (const c of clips) {
      if (c.clipType === 'text') continue;
      if (!usedClipIds.has(c.id) || clipInputIdx.has(c.id)) continue;
      const item = libraryMap.get(c.libraryId);
      if (!item) continue;
      const filePath = path.join(resolvedLibraryDir, item.filename);
      if (!fs.existsSync(filePath)) continue;

      const idx = audioOnly ? inputCount : inputCount + 1;
      inputCount++;
      clipInputIdx.set(c.id, idx);

      const relInput = toSafeRelativeInput(item.filename);
      if (item.mediaType === 'image') {
        inputArgs.push('-loop', '1', '-t', Math.max(0.05, c.duration || 3).toFixed(3), '-i', relInput);
      } else {
        const dur = Math.max(0.05, c.duration || 1);
        const speed = Math.max(0.1, Math.min(100, c.speed || 1));
        const srcDur = dur * speed;
        const inPt = Math.max(0, c.inPoint || 0);
        if (audioOnly) inputArgs.push('-vn');
        if (inPt > 0) inputArgs.push('-ss', inPt.toFixed(3));
        inputArgs.push('-t', srcDur.toFixed(3), '-i', relInput);
      }
    }
  } else {
    const libInputIdx = new Map();
    const maxImageDurationByLib = new Map();

    if (!audioOnly) {
      for (const c of clips) {
        if (c.clipType === 'text' || !usedClipIds.has(c.id)) continue;
        const item = libraryMap.get(c.libraryId);
        if (!item || item.mediaType !== 'image') continue;
        const d = Math.max(0.05, c.duration || 3);
        const prev = maxImageDurationByLib.get(c.libraryId) || 0;
        if (d > prev) maxImageDurationByLib.set(c.libraryId, d);
      }
    }

    for (const c of clips) {
      if (c.clipType === 'text' || !usedClipIds.has(c.id)) continue;
      const item = libraryMap.get(c.libraryId);
      if (!item) continue;
      const filePath = path.join(resolvedLibraryDir, item.filename);
      if (!fs.existsSync(filePath)) continue;

      let idx = libInputIdx.get(c.libraryId);
      if (idx === undefined) {
        idx = audioOnly ? inputCount : inputCount + 1;
        inputCount++;
        libInputIdx.set(c.libraryId, idx);

        const relInput = toSafeRelativeInput(item.filename);
        if (item.mediaType === 'image') {
          const maxDur = maxImageDurationByLib.get(c.libraryId) || 3;
          inputArgs.push('-loop', '1', '-t', maxDur.toFixed(3), '-i', relInput);
        } else {
          if (audioOnly) inputArgs.push('-vn');
          inputArgs.push('-i', relInput);
        }
      }
      clipInputIdx.set(c.id, idx);
    }
  }

  const filterParts = [];
  const vPadQueue = new Map();
  const aPadQueue = new Map();

  if (deduplicateInputs) {
    const vCounts = new Map();
    for (const c of visualClips) {
      if (c.clipType === 'text') continue;
      const idx = clipInputIdx.get(c.id);
      if (idx !== undefined) vCounts.set(idx, (vCounts.get(idx) || 0) + 1);
    }
    for (const [idx, count] of vCounts.entries()) {
      if (count > 1) {
        const pads = [];
        for (let i = 0; i < count; i++) pads.push(`[in_${idx}_v_${i}]`);
        filterParts.push(`[${idx}:v]split=${count}${pads.join('')}`);
        vPadQueue.set(idx, pads);
      }
    }

    const aCounts = new Map();
    for (const c of audioClips) {
      const idx = clipInputIdx.get(c.id);
      if (idx !== undefined) aCounts.set(idx, (aCounts.get(idx) || 0) + 1);
    }
    for (const [idx, count] of aCounts.entries()) {
      if (count > 1) {
        const pads = [];
        for (let i = 0; i < count; i++) pads.push(`[in_${idx}_a_${i}]`);
        filterParts.push(`[${idx}:a]asplit=${count}${pads.join('')}`);
        aPadQueue.set(idx, pads);
      }
    }
  }

  const nextVideoPad = (idx) => {
    const q = vPadQueue.get(idx);
    return q && q.length > 0 ? q.shift() : `[${idx}:v]`;
  };
  const nextAudioPad = (idx) => {
    const q = aPadQueue.get(idx);
    return q && q.length > 0 ? q.shift() : `[${idx}:a]`;
  };

  let currentVideoLabel = '[0:v]';
  let vStep = 0;

  if (!audioOnly) {
    for (const c of visualClips) {
      const start = Math.max(0, c.start || 0);
      const dur = Math.max(0.05, c.duration || 1);
      const end = start + dur;
      const posX = c.x !== undefined ? c.x : 0; // offset from center in %
      const posY = c.y !== undefined ? c.y : 0;
      const opacity = Math.max(0, Math.min(1, (c.opacity !== undefined ? c.opacity : 100) / 100));
      const clipOffset = Math.max(0, c._clipOffset || 0);
      const origDur = Math.max(dur, c._origDur || dur);
      const origFadeIn = Math.min(origDur, Math.max(0, c.fadeIn || 0));
      const origFadeOut = Math.min(origDur, Math.max(0, c.fadeOut || 0));

      if (c.clipType === 'text') {
        const escapedTxtPath = textFileByClip.get(c._origClip || c);
        if (!escapedTxtPath) continue;

        const origStart = c._origStart !== undefined ? c._origStart : start;
        const origEnd = origStart + origDur;

        const fontFile = resolveWindowsFont(c.fontFamily, c.bold !== false, !!c.italic);
        const fontSize = Math.max(10, Math.round((c.fontSize || 64) * scaleFactor));
        const fontColor = (c.color || '#ffffff').replace('#', '0x');
        const strokeColor = (c.strokeColor || '#000000').replace('#', '0x');
        const strokeW = Math.round((c.strokeWidth !== undefined ? c.strokeWidth : 3) * scaleFactor);
        const boxBorderW = Math.max(4, Math.round(12 * scaleFactor));
        const bgOpacity = Math.max(0, Math.min(1, (c.bgOpacity || 0) / 100));
        const bgColor = (c.bgColor || '#000000').replace('#', '0x');

        let alphaExpr = opacity.toFixed(3);
        if (origFadeIn > 0 && origFadeOut > 0) {
          alphaExpr = `${opacity.toFixed(3)}*min(min((t-${origStart.toFixed(3)})/${origFadeIn.toFixed(3)},(${origEnd.toFixed(3)}-t)/${origFadeOut.toFixed(3)}),1)`;
        } else if (origFadeIn > 0) {
          alphaExpr = `${opacity.toFixed(3)}*min((t-${origStart.toFixed(3)})/${origFadeIn.toFixed(3)},1)`;
        } else if (origFadeOut > 0) {
          alphaExpr = `${opacity.toFixed(3)}*min((${origEnd.toFixed(3)}-t)/${origFadeOut.toFixed(3)},1)`;
        }

        const dtParts = [];
        if (fontFile) dtParts.push(`fontfile='${fontFile}'`);
        dtParts.push(`textfile='${escapedTxtPath}'`);
        dtParts.push(`fontsize=${fontSize}`);
        dtParts.push(`fontcolor=${fontColor}`);
        if (strokeW > 0) {
          dtParts.push(`borderw=${strokeW}`);
          dtParts.push(`bordercolor=${strokeColor}`);
        }
        if (bgOpacity > 0) {
          dtParts.push('box=1');
          dtParts.push(`boxcolor=${bgColor}@${bgOpacity.toFixed(2)}`);
          dtParts.push(`boxborderw=${boxBorderW}`);
        }
        dtParts.push(`x=(w-text_w)/2+(w*${(posX / 100).toFixed(4)})`);
        dtParts.push(`y=(h-text_h)/2+(h*${(posY / 100).toFixed(4)})`);
        dtParts.push(`alpha='${alphaExpr}'`);
        dtParts.push(`enable='between(t,${start.toFixed(3)},${end.toFixed(3)})'`);

        const nextLabel = `[v_out_${vStep}]`;
        filterParts.push(`${currentVideoLabel}drawtext=${dtParts.join(':')}${nextLabel}`);
        currentVideoLabel = nextLabel;
        vStep++;
        continue;
      }

      const idx = clipInputIdx.get(c.id);
      if (idx === undefined) continue;
      const item = libraryMap.get(c.libraryId);
      const speed = Math.max(0.1, Math.min(100, c.speed || 1));
      const srcDur = dur * speed;
      const inPt = Math.max(0, c.inPoint || 0);

      // Overlay transform (defaults to full fit) with viewport crop-before-scale
      const scalePct = c.scale !== undefined ? Number(c.scale) : 100;
      const cropPlan = computeViewportCropAndScale(item.width, item.height, width, height, scalePct, posX, posY);
      if (cropPlan.skip) continue;

      const rawLabel = `[v_raw_${vStep}]`;
      const nextLabel = `[v_out_${vStep}]`;

      const scaleFlags = 'lanczos+accurate_rnd+full_chroma_int';
      const isClipUpscaled = dims.upscaled || cropPlan.upscaled;
      const casStrength =
        upscaleMode !== 'off' && isClipUpscaled
          ? upscaleSharpen === 'cas-strong'
            ? 0.7
            : upscaleSharpen === 'cas'
            ? 0.4
            : 0
          : 0;

      const isAlphaImage = item.mediaType === 'image' && /\.(png|webp|gif)$/i.test(item.filename || '');
      const needsAlpha = opacity < 1 || origFadeIn > 0 || origFadeOut > 0 || isAlphaImage;
      const canSkipScale =
        !cropPlan.crop &&
        scalePct === 100 &&
        item.width > 0 &&
        item.height > 0 &&
        item.width === cropPlan.targetW &&
        item.height === cropPlan.targetH;

      const vFilters = [];
      if (item.mediaType === 'image') {
        if (deduplicateInputs) {
          vFilters.push(`trim=duration=${dur.toFixed(3)}`, 'setpts=PTS-STARTPTS');
        }
        if (cropPlan.crop) {
          vFilters.push(`crop=${cropPlan.crop.w}:${cropPlan.crop.h}:${cropPlan.crop.x}:${cropPlan.crop.y}`);
        }
        if (!canSkipScale) {
          vFilters.push(
            cropPlan.exactScale
              ? `scale=${cropPlan.targetW}:${cropPlan.targetH}:flags=${scaleFlags}`
              : `scale=${cropPlan.targetW}:${cropPlan.targetH}:force_original_aspect_ratio=decrease:flags=${scaleFlags}`
          );
        }
      } else {
        if (deduplicateInputs) {
          vFilters.push(`trim=start=${inPt.toFixed(3)}:duration=${srcDur.toFixed(3)}`);
        }
        vFilters.push(speed !== 1 ? `setpts=(PTS-STARTPTS)/${speed.toFixed(4)}` : 'setpts=PTS-STARTPTS');
        if (cropPlan.crop) {
          vFilters.push(`crop=${cropPlan.crop.w}:${cropPlan.crop.h}:${cropPlan.crop.x}:${cropPlan.crop.y}`);
        }
        if (!canSkipScale) {
          vFilters.push(
            cropPlan.exactScale
              ? `scale=${cropPlan.targetW}:${cropPlan.targetH}:flags=${scaleFlags}`
              : `scale=${cropPlan.targetW}:${cropPlan.targetH}:force_original_aspect_ratio=decrease:flags=${scaleFlags}`
          );
        }
      }

      if (casStrength > 0) vFilters.push(`cas=strength=${casStrength}`);
      if (needsAlpha) vFilters.push('format=rgba');
      if (opacity < 1) vFilters.push(`colorchannelmixer=aa=${opacity.toFixed(3)}`);

      if (origFadeIn > 0 || origFadeOut > 0) {
        if (clipOffset > 0) {
          vFilters.push(`setpts=PTS-STARTPTS+${clipOffset.toFixed(3)}/TB`);
        }
        if (origFadeIn > 0) {
          vFilters.push(`fade=t=in:st=0:d=${origFadeIn.toFixed(3)}:alpha=1`);
        }
        if (origFadeOut > 0) {
          vFilters.push(`fade=t=out:st=${Math.max(0, origDur - origFadeOut).toFixed(3)}:d=${origFadeOut.toFixed(3)}:alpha=1`);
        }
      }
      vFilters.push(`setpts=PTS-STARTPTS+${start.toFixed(3)}/TB`);

      filterParts.push(`${nextVideoPad(idx)}${vFilters.join(',')}${rawLabel}`);

      filterParts.push(
        `${currentVideoLabel}${rawLabel}overlay=x=${cropPlan.overlayX}:y=${cropPlan.overlayY}:eof_action=pass:enable='between(t,${start.toFixed(3)},${end.toFixed(3)})'${nextLabel}`
      );

      currentVideoLabel = nextLabel;
      vStep++;
    }
  }

  // Ensure final video format is yuv420p
  const finalVideoLabel = '[v_final]';
  if (!audioOnly) {
    filterParts.push(`${currentVideoLabel}format=yuv420p${finalVideoLabel}`);
  }

  // Audio chain
  const audioLabels = [];
  let aStep = 0;
  for (const c of audioClips) {
    const idx = clipInputIdx.get(c.id);
    if (idx === undefined) continue;
    const start = Math.max(0, c.start || 0);
    const dur = Math.max(0.05, c.duration || 1);
    const speed = Math.max(0.1, Math.min(100, c.speed || 1));
    const srcDur = dur * speed;
    const inPt = Math.max(0, c.inPoint || 0);
    const vol = c.volume !== undefined ? c.volume / 100 : 1;
    const delayMs = Math.round(start * 1000);
    const fadeIn = Math.min(dur, Math.max(0, c.fadeIn || 0));
    const fadeOut = Math.min(dur, Math.max(0, c.fadeOut || 0));

    const aFilters = [];
    if (deduplicateInputs) {
      aFilters.push(`atrim=start=${inPt.toFixed(3)}:duration=${srcDur.toFixed(3)}`);
    }
    aFilters.push(
      'asetpts=PTS-STARTPTS',
      ...buildAtempoFilters(speed),
      `volume=${vol.toFixed(3)}`
    );
    if (fadeIn > 0) {
      aFilters.push(`afade=t=in:st=0:d=${fadeIn.toFixed(3)}`);
    }
    if (fadeOut > 0) {
      aFilters.push(`afade=t=out:st=${Math.max(0, dur - fadeOut).toFixed(3)}:d=${fadeOut.toFixed(3)}`);
    }
    aFilters.push(`adelay=${delayMs}|${delayMs}`);

    const aLabel = `[a_${aStep}]`;
    filterParts.push(`${nextAudioPad(idx)}${aFilters.join(',')}${aLabel}`);
    audioLabels.push(aLabel);
    aStep++;
  }

  if (audioLabels.length > 0) {
    filterParts.push(
      `${audioLabels.join('')}amix=inputs=${audioLabels.length}:duration=longest:dropout_transition=0:normalize=0[a_final]`
    );
  }

  return {
    inputArgs,
    filterParts,
    audioLabels,
    finalVideoLabel,
    inputCount,
  };
}

function makeCancelledError() {
  return Object.assign(new Error('Export cancelled'), { code: 'CANCELLED', cancelled: true });
}

function spawnFfmpegPass({ args, cwd, totalDuration, onProgressFraction, signal, onSpawn, exportMeta }) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      return reject(makeCancelledError());
    }

    let settled = false;
    let abortedBySignal = false;
    const proc = spawn(ffmpegPath, args, { windowsHide: true, cwd });
    if (typeof onSpawn === 'function') {
      try {
        onSpawn(proc);
      } catch {}
    }

    const onAbort = () => {
      abortedBySignal = true;
      cancelProcess(proc);
    };

    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const detachAbort = () => {
      if (signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const isCancelled = () =>
      abortedBySignal || Boolean(proc._lightafCancelled) || Boolean(signal && signal.aborted);

    let stderrLog = '';

    proc.stdout.on('data', (chunk) => {
      const str = chunk.toString();
      const match = str.match(/out_time_ms=(\d+)/);
      if (match && totalDuration > 0 && typeof onProgressFraction === 'function' && !isCancelled()) {
        const outSec = parseInt(match[1], 10) / 1_000_000;
        const frac = Math.min(1, Math.max(0, outSec / totalDuration));
        onProgressFraction(frac);
      }
    });

    proc.stderr.on('data', (chunk) => {
      stderrLog += chunk.toString();
      if (stderrLog.length > 8000) stderrLog = stderrLog.slice(-8000);
    });

    proc.on('close', (code) => {
      if (settled) return;
      settled = true;
      detachAbort();
      if (isCancelled()) {
        return reject(makeCancelledError());
      }
      if (code === 0) {
        return resolve();
      }
      const exportErr = new Error(`FFmpeg exited with code ${code}: ${stderrLog.slice(-600)}`);
      exportErr.code = code;
      exportErr.stderrTail = stderrLog.slice(-1500);
      if (exportMeta) exportErr.exportMeta = exportMeta;
      return reject(exportErr);
    });

    proc.on('error', (err) => {
      if (settled) return;
      settled = true;
      detachAbort();
      if (isCancelled()) {
        return reject(makeCancelledError());
      }
      err.code = err.code || 'SPAWN_ERROR';
      err.stderrTail = stderrLog.slice(-1500);
      if (exportMeta) err.exportMeta = exportMeta;
      return reject(err);
    });
  });
}

function partitionTimelineIntoChunks(visualMediaClips, totalDuration, fps) {
  const totalFrames = Math.max(1, Math.round(totalDuration * fps));
  const minChunkFrames = Math.max(1, Math.round(fps * 0.5));
  const maxChunkFrames = Math.max(minChunkFrames, Math.round(fps * MAX_CHUNK_DURATION_SEC));

  const chunks = [];
  let startFrame = 0;

  while (startFrame < totalFrames) {
    let endFrame = Math.min(totalFrames, startFrame + maxChunkFrames);
    const chunkStart = startFrame / fps;

    // Collect clip end times inside (chunkStart, endFrame / fps] and cap active visual inputs
    const overlapping = visualMediaClips
      .filter((c) => {
        const cs = Math.max(0, c.start || 0);
        const ce = cs + Math.max(0.05, c.duration || 1);
        return ce > chunkStart && cs < endFrame / fps;
      })
      .sort((a, b) => Math.max(0, a.start || 0) - Math.max(0, b.start || 0));

    if (overlapping.length > MAX_INPUTS_PER_CHUNK) {
      // Find the start frame of the (MAX_INPUTS_PER_CHUNK + 1)-th clip that starts after chunkStart
      const candidateEnd = Math.round(Math.max(0, overlapping[MAX_INPUTS_PER_CHUNK].start || 0) * fps);
      endFrame = Math.max(startFrame + minChunkFrames, Math.min(endFrame, candidateEnd));
    }

    const chunkFrames = Math.max(1, endFrame - startFrame);
    chunks.push({
      startFrame,
      endFrame,
      chunkFrames,
      chunkStart: startFrame / fps,
      chunkEnd: endFrame / fps,
      chunkDur: chunkFrames / fps,
    });
    startFrame = endFrame;
  }

  return chunks;
}

/**
 * Render the timeline project to an MP4 file using FFmpeg.
 * @param {Object} project - { width, height, fps, exportFps, upscaleMode, upscaleSharpen, clips: [...] }
 * @param {Map<string, Object>} libraryMap - id -> library item
 * @param {string} libraryDir - path to data/library
 * @param {string} outputPath - destination mp4 path
 * @param {Function} onProgress - callback(percent: number, statusText: string)
 * @param {Object} [options] - optional overrides ({ maxCmdLength, chunkThreshold, signal, onSpawn })
 */
async function exportTimeline(project, libraryMap, libraryDir, outputPath, onProgress, options = {}) {
  const opts = options || {};
  if (opts.signal && opts.signal.aborted) {
    throw makeCancelledError();
  }

  const baseWidth = project.width || 1280;
  const baseHeight = project.height || 720;
  const upscaleMode = project.upscaleMode || 'off';
  const upscaleSharpen = project.upscaleSharpen || 'cas';
  const dims = resolveExportDimensions(baseWidth, baseHeight, upscaleMode);
  const width = dims.width;
  const height = dims.height;
  const scaleFactor = dims.scaleFactor;
  const fps = resolveExportFps(project, libraryMap);
  const clips = Array.isArray(project.clips) ? project.clips : [];

  if (clips.length === 0) {
    throw new Error('Timeline has no clips to export.');
  }

  // Compute total duration
  let totalDuration = 0;
  for (const c of clips) {
    const end = (c.start || 0) + (c.duration || 0);
    if (end > totalDuration) totalDuration = end;
  }
  if (totalDuration <= 0.05) {
    throw new Error('Timeline duration is too short.');
  }

  // Track order & muted tracks from project.tracks
  const tracks = Array.isArray(project.tracks) ? project.tracks : [];
  const mutedTracks = new Set(tracks.filter((t) => t.muted).map((t) => t.id));
  const trackOrder = {};
  const visualTracks = tracks.filter((t) => t.type === 'visual');
  visualTracks.forEach((t, idx) => {
    trackOrder[t.id] = visualTracks.length - idx;
  });

  const getTrackZ = (trackId) => {
    if (trackOrder[trackId] !== undefined) return trackOrder[trackId];
    const n = parseInt(String(trackId || '').replace(/^\D+/, ''), 10);
    return Number.isFinite(n) ? n : 1;
  };

  const visualClips = clips
    .filter((c) => {
      if (!c.track || mutedTracks.has(c.track)) return false;
      if (c.clipType === 'text') return true;
      const item = libraryMap.get(c.libraryId);
      return item && (item.mediaType === 'video' || item.mediaType === 'image') && c.track.startsWith('V');
    })
    .sort((a, b) => getTrackZ(a.track) - getTrackZ(b.track) || a.start - b.start);

  const audioClips = clips.filter((c) => {
    if (c.clipType === 'text') return false;
    if (c.track && mutedTracks.has(c.track)) return false;
    const item = libraryMap.get(c.libraryId);
    if (!item) return false;
    if (c.muted || (c.volume !== undefined && c.volume <= 0)) return false;
    if (item.mediaType === 'audio') return true;
    if (item.mediaType === 'video' && item.hasAudio) return true;
    return false;
  });

  const resolvedLibraryDir = path.resolve(libraryDir);
  const resolvedOutputPath = path.resolve(outputPath);
  const maxCmdLength = Number.isFinite(opts.maxCmdLength) ? opts.maxCmdLength : WIN_CMD_SAFE_LIMIT;
  const chunkThreshold = Number.isFinite(opts.chunkThreshold)
    ? opts.chunkThreshold
    : CHUNK_VISUAL_INPUT_THRESHOLD;

  const tempFiles = [];
  const cleanupTempFiles = () => {
    for (const f of tempFiles) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch {}
    }
  };
  const cleanupPartialOutput = () => {
    try {
      if (fs.existsSync(resolvedOutputPath)) fs.unlinkSync(resolvedOutputPath);
    } catch {}
  };

  const textFileByClip = new Map();
  try {
    let textIdx = 0;
    for (const c of visualClips) {
      if (c.clipType !== 'text') continue;
      const opacity = Math.max(0, Math.min(1, (c.opacity !== undefined ? c.opacity : 100) / 100));
      const textStr = c.text !== undefined ? String(c.text) : '';
      if (!textStr.trim() || opacity <= 0) continue;

      const txtPath = path.join(
        os.tmpdir(),
        `lightaf_txt_${Date.now()}_${crypto.randomUUID().slice(0, 8)}_${textIdx++}.txt`
      );
      fs.writeFileSync(txtPath, textStr, 'utf8');
      tempFiles.push(txtPath);
      textFileByClip.set(c, txtPath.replace(/\\/g, '/').replace(/^([A-Za-z]):/, '$1\\:'));
    }

    const activeVisualMediaClips = visualClips.filter((c) => {
      if (c.clipType === 'text') return false;
      const item = libraryMap.get(c.libraryId);
      return item && fs.existsSync(path.join(resolvedLibraryDir, item.filename));
    });

    if (activeVisualMediaClips.length <= chunkThreshold) {
      // --- Single-pass export ---
      const usedClipIds = new Set();
      for (const c of visualClips) {
        if (c.clipType !== 'text') usedClipIds.add(c.id);
      }
      for (const c of audioClips) {
        usedClipIds.add(c.id);
      }

      const filterScriptPath = path.join(
        os.tmpdir(),
        `lightaf_filter_${Date.now()}_${crypto.randomUUID().slice(0, 8)}.ffscript`
      );

      const buildAttemptArgs = (graph) => {
        const attemptArgs = [...graph.inputArgs];
        attemptArgs.push('-filter_complex_script', filterScriptPath);
        attemptArgs.push('-map', graph.finalVideoLabel);

        if (graph.audioLabels.length > 0) {
          attemptArgs.push('-map', '[a_final]');
          attemptArgs.push('-c:a', 'aac', '-b:a', '192k');
        } else {
          attemptArgs.push('-an');
        }

        attemptArgs.push(
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          dims.upscaled ? '18' : '20',
          '-pix_fmt',
          'yuv420p',
          '-r',
          String(fps),
          '-t',
          totalDuration.toFixed(3),
          '-movflags',
          '+faststart',
          '-progress',
          'pipe:1',
          '-nostats',
          resolvedOutputPath
        );
        return attemptArgs;
      };

      let deduplicatedInputs = false;
      let graph = buildFfmpegGraph({
        width,
        height,
        fps,
        totalDuration,
        dims,
        upscaleMode,
        upscaleSharpen,
        scaleFactor,
        clips,
        visualClips,
        audioClips,
        usedClipIds,
        libraryMap,
        resolvedLibraryDir,
        textFileByClip,
        deduplicateInputs: false,
      });
      let args = buildAttemptArgs(graph);
      let cmdLength = estimateWindowsCommandLength(ffmpegPath, args);

      if (cmdLength > maxCmdLength) {
        deduplicatedInputs = true;
        graph = buildFfmpegGraph({
          width,
          height,
          fps,
          totalDuration,
          dims,
          upscaleMode,
          upscaleSharpen,
          scaleFactor,
          clips,
          visualClips,
          audioClips,
          usedClipIds,
          libraryMap,
          resolvedLibraryDir,
          textFileByClip,
          deduplicateInputs: true,
        });
        args = buildAttemptArgs(graph);
        cmdLength = estimateWindowsCommandLength(ffmpegPath, args);
      }

      const filterScriptContent = graph.filterParts.join(';\n');
      const exportMeta = {
        clipCount: clips.length,
        inputCount: graph.inputCount,
        cmdLength,
        filterScriptLength: filterScriptContent.length,
        deduplicatedInputs,
        chunked: false,
      };

      fs.writeFileSync(filterScriptPath, filterScriptContent, 'utf8');
      tempFiles.push(filterScriptPath);

      await spawnFfmpegPass({
        args,
        cwd: resolvedLibraryDir,
        totalDuration,
        signal: opts.signal,
        onSpawn: opts.onSpawn,
        exportMeta,
        onProgressFraction: (frac) => {
          const pct = Math.min(99, Math.max(1, Math.round(frac * 100)));
          if (onProgress) onProgress(pct, `Rendering ${width}×${height} @ ${fps}fps... ${pct}%`);
        },
      });

      if (!fs.existsSync(resolvedOutputPath)) {
        throw new Error('FFmpeg completed without producing output file.');
      }
      if (onProgress) onProgress(100, 'Export complete!');
      return outputPath;
    }

    // --- Chunked video rendering + single audio pass ---
    const chunks = partitionTimelineIntoChunks(activeVisualMediaClips, totalDuration, fps);
    const chunkFiles = [];
    const batchId = `${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;

    for (let i = 0; i < chunks.length; i++) {
      if (opts.signal && opts.signal.aborted) {
        throw makeCancelledError();
      }
      const ch = chunks[i];
      const chunkPath = path.join(os.tmpdir(), `lightaf_chunk_${batchId}_${i}.mp4`);
      const chunkScriptPath = path.join(os.tmpdir(), `lightaf_filter_${batchId}_c${i}.ffscript`);
      tempFiles.push(chunkPath, chunkScriptPath);
      chunkFiles.push(chunkPath);

      const chunkVisualClips = [];
      const chunkUsedIds = new Set();

      for (const c of visualClips) {
        const origStart = Math.max(0, c.start || 0);
        const origDur = Math.max(0.05, c.duration || 1);
        const origEnd = origStart + origDur;
        if (origEnd <= ch.chunkStart || origStart >= ch.chunkEnd) continue;

        const segStart = Math.max(origStart, ch.chunkStart);
        const segEnd = Math.min(origEnd, ch.chunkEnd);
        const segDur = segEnd - segStart;
        if (segDur < 0.005) continue;

        const clipOffset = segStart - origStart;
        const localStart = segStart - ch.chunkStart;
        const speed = Math.max(0.1, Math.min(100, c.speed || 1));

        if (c.clipType === 'text') {
          chunkVisualClips.push({
            ...c,
            start: localStart,
            duration: segDur,
            _origClip: c,
            _origStart: origStart - ch.chunkStart,
            _origDur: origDur,
          });
        } else {
          const segClip = {
            ...c,
            start: localStart,
            duration: segDur,
            inPoint: Math.max(0, c.inPoint || 0) + clipOffset * speed,
            _clipOffset: clipOffset,
            _origDur: origDur,
          };
          chunkVisualClips.push(segClip);
          chunkUsedIds.add(segClip.id);
        }
      }

      const buildChunkArgs = (graph) => [
        ...graph.inputArgs,
        '-filter_complex_script',
        chunkScriptPath,
        '-map',
        graph.finalVideoLabel,
        '-an',
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        dims.upscaled ? '18' : '20',
        '-pix_fmt',
        'yuv420p',
        '-r',
        String(fps),
        '-frames:v',
        String(ch.chunkFrames),
        '-video_track_timescale',
        '90000',
        '-progress',
        'pipe:1',
        '-nostats',
        chunkPath,
      ];

      let deduplicatedInputs = false;
      let graph = buildFfmpegGraph({
        width,
        height,
        fps,
        totalDuration: ch.chunkDur,
        dims,
        upscaleMode,
        upscaleSharpen,
        scaleFactor,
        clips: chunkVisualClips,
        visualClips: chunkVisualClips,
        audioClips: [],
        usedClipIds: chunkUsedIds,
        libraryMap,
        resolvedLibraryDir,
        textFileByClip,
        deduplicateInputs: false,
      });
      let chunkArgs = buildChunkArgs(graph);
      let cmdLength = estimateWindowsCommandLength(ffmpegPath, chunkArgs);

      if (cmdLength > maxCmdLength) {
        deduplicatedInputs = true;
        graph = buildFfmpegGraph({
          width,
          height,
          fps,
          totalDuration: ch.chunkDur,
          dims,
          upscaleMode,
          upscaleSharpen,
          scaleFactor,
          clips: chunkVisualClips,
          visualClips: chunkVisualClips,
          audioClips: [],
          usedClipIds: chunkUsedIds,
          libraryMap,
          resolvedLibraryDir,
          textFileByClip,
          deduplicateInputs: true,
        });
        chunkArgs = buildChunkArgs(graph);
        cmdLength = estimateWindowsCommandLength(ffmpegPath, chunkArgs);
      }

      const filterScriptContent = graph.filterParts.join(';\n');
      fs.writeFileSync(chunkScriptPath, filterScriptContent, 'utf8');

      await spawnFfmpegPass({
        args: chunkArgs,
        cwd: resolvedLibraryDir,
        totalDuration: ch.chunkDur,
        signal: opts.signal,
        onSpawn: opts.onSpawn,
        exportMeta: {
          clipCount: clips.length,
          chunkIndex: i + 1,
          chunkTotal: chunks.length,
          inputCount: graph.inputCount,
          cmdLength,
          filterScriptLength: filterScriptContent.length,
          deduplicatedInputs,
          chunked: true,
        },
        onProgressFraction: (frac) => {
          const overall = (i + frac) / chunks.length;
          const pct = Math.min(88, Math.max(1, Math.round(overall * 88)));
          if (onProgress) {
            onProgress(
              pct,
              `Rendering ${width}×${height} @ ${fps}fps (segment ${i + 1}/${chunks.length})... ${pct}%`
            );
          }
        },
      });
    }

    // Single audio pass (when timeline has audio)
    let audioTempPath = null;
    if (audioClips.length > 0) {
      if (opts.signal && opts.signal.aborted) {
        throw makeCancelledError();
      }
      audioTempPath = path.join(os.tmpdir(), `lightaf_audio_${batchId}.m4a`);
      const audioScriptPath = path.join(os.tmpdir(), `lightaf_filter_${batchId}_audio.ffscript`);
      tempFiles.push(audioTempPath, audioScriptPath);

      const audioUsedIds = new Set(audioClips.map((c) => c.id));
      const buildAudioArgs = (graph) => [
        ...graph.inputArgs,
        '-filter_complex_script',
        audioScriptPath,
        '-map',
        '[a_final]',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-ar',
        '48000',
        '-ac',
        '2',
        '-t',
        totalDuration.toFixed(3),
        '-progress',
        'pipe:1',
        '-nostats',
        audioTempPath,
      ];

      let deduplicatedInputs = false;
      let audioGraph = buildFfmpegGraph({
        width,
        height,
        fps,
        totalDuration,
        dims,
        upscaleMode,
        upscaleSharpen,
        scaleFactor,
        clips: audioClips,
        visualClips: [],
        audioClips,
        usedClipIds: audioUsedIds,
        libraryMap,
        resolvedLibraryDir,
        textFileByClip,
        deduplicateInputs: false,
        audioOnly: true,
      });
      let audioArgs = buildAudioArgs(audioGraph);
      let cmdLength = estimateWindowsCommandLength(ffmpegPath, audioArgs);

      if (cmdLength > maxCmdLength) {
        deduplicatedInputs = true;
        audioGraph = buildFfmpegGraph({
          width,
          height,
          fps,
          totalDuration,
          dims,
          upscaleMode,
          upscaleSharpen,
          scaleFactor,
          clips: audioClips,
          visualClips: [],
          audioClips,
          usedClipIds: audioUsedIds,
          libraryMap,
          resolvedLibraryDir,
          textFileByClip,
          deduplicateInputs: true,
          audioOnly: true,
        });
        audioArgs = buildAudioArgs(audioGraph);
        cmdLength = estimateWindowsCommandLength(ffmpegPath, audioArgs);
      }

      const audioScriptContent = audioGraph.filterParts.join(';\n');
      fs.writeFileSync(audioScriptPath, audioScriptContent, 'utf8');

      if (onProgress) onProgress(89, 'Mixing audio...');
      await spawnFfmpegPass({
        args: audioArgs,
        cwd: resolvedLibraryDir,
        totalDuration,
        signal: opts.signal,
        onSpawn: opts.onSpawn,
        exportMeta: {
          clipCount: clips.length,
          phase: 'audio',
          inputCount: audioGraph.inputCount,
          cmdLength,
          deduplicatedInputs,
          chunked: true,
        },
        onProgressFraction: (frac) => {
          const pct = Math.min(95, Math.max(89, 89 + Math.round(frac * 6)));
          if (onProgress) onProgress(pct, `Mixing audio... ${pct}%`);
        },
      });
    }

    // Finalize: lossless concat of video chunks + mux audio
    if (opts.signal && opts.signal.aborted) {
      throw makeCancelledError();
    }
    const concatListPath = path.join(os.tmpdir(), `lightaf_concat_${batchId}.txt`);
    tempFiles.push(concatListPath);
    const concatContent = chunkFiles
      .map((f) => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`)
      .join('\n');
    fs.writeFileSync(concatListPath, concatContent, 'utf8');

    const concatArgs = ['-y', '-hide_banner', '-f', 'concat', '-safe', '0', '-i', concatListPath];
    if (audioTempPath && fs.existsSync(audioTempPath)) {
      concatArgs.push('-i', audioTempPath, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'copy');
    } else {
      concatArgs.push('-map', '0:v', '-c:v', 'copy', '-an');
    }
    concatArgs.push('-movflags', '+faststart', '-progress', 'pipe:1', '-nostats', resolvedOutputPath);

    if (onProgress) onProgress(96, 'Finalizing MP4...');
    await spawnFfmpegPass({
      args: concatArgs,
      cwd: resolvedLibraryDir,
      totalDuration,
      signal: opts.signal,
      onSpawn: opts.onSpawn,
      exportMeta: {
        clipCount: clips.length,
        phase: 'concat',
        chunkTotal: chunks.length,
        chunked: true,
      },
      onProgressFraction: (frac) => {
        const pct = Math.min(99, Math.max(96, 96 + Math.round(frac * 3)));
        if (onProgress) onProgress(pct, `Finalizing MP4... ${pct}%`);
      },
    });

    if (!fs.existsSync(resolvedOutputPath)) {
      throw new Error('FFmpeg completed without producing output file.');
    }
    if (onProgress) onProgress(100, 'Export complete!');
    return outputPath;
  } catch (err) {
    cleanupPartialOutput();
    throw err;
  } finally {
    cleanupTempFiles();
  }
}

module.exports = {
  probeMedia,
  generateThumbnail,
  resolveExportFps,
  resolveExportDimensions,
  estimateWindowsCommandLength,
  computeViewportCropAndScale,
  cancelProcess,
  exportTimeline,
};
