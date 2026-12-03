# Changelog

All notable changes to **LightAF Editor** are documented in this file.

## [2.0.1-beta.2] - 2026-12-04

### Fixed
- **FFmpeg Memory Overload & PC Freeze on Large/Zoomed Timelines (`ffmpeg-helper.js`)**: Added viewport-aware crop-before-scale (`computeViewportCropAndScale`) so heavily zoomed clips (`scale > 100%`, e.g. `500%`) crop off-screen pixels before scaling, skipped unnecessary `format=rgba` conversions on opaque clips, switched to input-side `-ss`/`-t` seeking, and added frame-aligned chunked video rendering (`<= 16` visual inputs per chunk) with a single `-vn` audio pass and lossless `-c:v copy` concatenation for timelines exceeding 20 active visual media clips.
- **Duplicate Concurrent Exports & Uncancellable Modal (`server.js`, `public/index.html`, `public/app.js`)**: Enforced a single active export job on `POST /api/export` (`409 Conflict` if already running), added `POST /api/export/:jobId/cancel` to terminate `ffmpeg.exe` and clean up partial files, disabled **`Start Export`** and hid the config footer as soon as rendering starts, and added a **`Cancel Export`** button in the progress view.

### Added
- **Chunked Export, Crop-Before-Scale & Cancellation Tests (`test/export-enametoolong.test.js`)**: Added automated `node --test` coverage for `computeViewportCropAndScale`, chunked video + single audio pass exports, and `AbortController` export cancellation.

## [2.0.1-beta.1] - 2026-12-04

### Fixed
- **Windows Large-Timeline Export (`spawn ENAMETOOLONG`, #8)**: Moved FFmpeg export filtergraphs from inline `-filter_complex` CLI arguments to temporary `-filter_complex_script` files (cleaned up automatically after export), shortened per-clip `-i` arguments by spawning FFmpeg with `cwd` set to `data/library`, and added an automatic input-deduplication fallback (`split` / `asplit`) when estimated command-line length approaches Windows's 32,767-character limit.

### Added
- **Export Failure Diagnostics & Regression Tests (`test/export-enametoolong.test.js`)**: Enriched `backend/export.failed` log entries with `clipCount`, `inputCount`, `cmdLength`, and `deduplicatedInputs` metadata, and added automated `node --test` coverage for high-clip-count (>32 KB inline filtergraph) exports and deduplicated-input fallback.

## [2.0.0] - 2026-12-03

### Added
- **LightAF Studio Hardware UI Redesign (Dark & Light Themes)**: Rebuilt the editor UI around a hardware-tactile studio design with **Warm Graphite + Signal Vermilion (`#FF4D2D`)** Dark Mode and **Drafting Paper Alabaster + Deep Vermilion (`#E03E1F`)** Light Mode, `4px` corners, `1px` structural hairlines, `Space Grotesk` / `Plus Jakarta Sans` / `JetBrains Mono` tabular typography, offline-safe inline SVG icons, a de-cluttered borderless topbar, grouped Clip Inspector cards with vermilion-filled sliders, viewfinder preview corner guides + active layer HUD badge, diamond-head timeline playhead, studio-styled modals, and a bottom studio status bar.
- **New High-Resolution App Logo (Viewfinder & Timeline Playhead)**: Replaced the app icons with a crisp `512×512` Dark Graphite icon (`public/logo.png`), matching `512×512` Light Alabaster icon (`public/logo-light.png`), and multi-size Windows executable icon (`public/logo.ico`).
- **Resizable Timeline Track Headers**: Added a draggable resize handle on the `TRACKS` column (`140px–380px`, persisted in `localStorage`) with widened `6px` track color indicators and monospace layer-type prefixes (`V1`, `V2`, `A1`, `A2`, …).
- **Unique Random Layer Colors**: Newly added layers via **`New Video Layer`** or **`New Audio Layer`** automatically receive a distinct color not currently used by any existing track.

### Changed
- **Renamed Timeline Add Buttons**: Updated **`+ Text`**, **`+ Video Layer`**, and **`+ Audio Layer`** to **`New Text`**, **`New Video Layer`**, and **`New Audio Layer`**.
- **Cleaner Library Cards & Auto-Hiding Preview Bar**: Replaced emoji icons on audio/SFX cards with multi-bar SVG waveforms, moved card actions into a hover overlay (`Preview`, `Add`, `Edit`), hid the dropzone hint automatically once media is present, and wired the Library preview bar to hide automatically when playback finishes.
- **Start-Aligned Repeating Clip Labels**: Long timeline clips now align their title to the left edge and repeat cleanly at regular intervals across the clip.

### Fixed
- **Multi-Aspect Preview Containment**: Fixed `9:16` vertical preview canvas overflow using `container-type: size` bounds on `.preview-stage` so vertical and square canvases remain strictly framed without occluding the topbar, transport bar, or timeline.

## [1.5.0] - 2026-12-03

### Added
- **Structured Local Logging & Crash Detection (`logger.js`)**: Added daily rotating JSONL logs in `data/logs/` (5 MB cap, 7-day / 10-file retention), automatic masking of local user paths and tokens, deterministic error fingerprinting, and unclean-exit / fatal crash detection across sessions.
- **Crash Recovery & Report Issue UI**: Added a top-bar **`Report Issue`** button (with error indicator dot), automatic crash recovery and connection-lost banners with **`Recover Timeline`** / **`Download Snapshot`** from `localStorage`, a **`Report Issue`** button on export failures, and a **Report Issue & Diagnostics** modal with **`Open Logs Folder`**, **`Copy Report`**, **`Download Log`**, and **`Download Log & Open GitHub Issue`**.
- **Launcher Startup Diagnostics (`launcher.cs`)**: Added `data/logs/launcher.log` logging and early-exit / timeout detection in `LightAFEditor.exe` with a prompt to open the logs folder instead of opening an empty browser window.
- **Diagnostics Test Suite (`test/diagnostics.test.js`)**: Added automated `node --test` coverage for PII sanitization, log rotation, fingerprinting, crash detection, and pre-filled GitHub Issue URL generation.

### Fixed
- **Backend Stream & JSON Resilience (`server.js`)**: Added stream error guards on media/static file responses, `res.headersSent` guards in the global error handler, cleanup of failed library uploads, atomic `.tmp` + rename writes for `library.json` and project saves, and automatic `.corrupt-<timestamp>.json` backups on malformed JSON.

## [1.4.1] - 2026-12-03

### Changed
- **Always-Visible Sticky Timeline Ruler**: Unified the timeline into a single 2D scroll container so the **Time** timestamp ruler, corner header, and red playhead scrubber handle remain pinned at the top while scrolling vertically through tracks, while track headers remain pinned on the left when scrolling horizontally.

## [1.4.0] - 2026-12-02

### Added
- **In-App Update Checker & Portable Self-Updater**: Added automatic startup update checks against GitHub Releases (`releases/latest`), a 4-state top-bar button (**`Check for update`**, **`Checking for update`**, **`Up to date`**, **`Update available`**), and an Update modal with release notes, unsaved timeline warnings (**`Save & Update`** / **`Update Anyway`**), developer `.git` repo protection, and safe in-place portable updating that preserves `data/` and `exports/` before restarting.
- **60fps Source Retention & Frame Rate Export**: Automatically probes and stores video `fps` in `data/library.json` (with automatic backfill for existing library videos), displays **Frame Rate** in **Media Properties**, and automatically retains and exports at **60 fps** when timeline footage is 60fps (≥ 50 fps), alongside manual `60 fps`, `30 fps`, and `24 fps` overrides.
- **Output Upscaling & Export Settings Modal**: Clicking **`Export MP4`** now opens an **Export Settings** modal with **Frame Rate**, **Output Upscale** (`Off`, `1.5x`, `2x`, `1080p`, `2K`, `4K`, capped at `4096px`), **Upscale Quality** (`Lanczos + Detail Sharpen (CAS)`, `Lanczos + Strong Sharpen (CAS)`, `Lanczos Only`), and a live output summary before rendering. Text overlays scale natively at the upscaled output resolution while video/image clips use FFmpeg `scale` with `lanczos` flags and optional `cas` sharpening.

### Changed
- **Higher-Quality Scaling & Export Detail**: Upgraded FFmpeg clip scaling to `lanczos+accurate_rnd+full_chroma_int` and tuned upscaled exports to CRF `18` for sharper output.

## [1.3.0] - 2026-11-14

### Added
- **Multiple Custom Layers**: Added **`+ Video Layer`** and **`+ Audio Layer`** buttons in the timeline toolbar to create unlimited custom visual (`V3`, `V4`, …) and audio (`A3`, `A4`, …) tracks with per-layer mute/hide toggles, inline renaming (double-click or **`✎`** button), custom layer colors, and layer deletion.
- **Text Overlays & Direct Canvas Positioning**: Added **`+ Text`** to insert multi-line text clips at the playhead with font family, size (`16px–220px`), bold/italic, text color, outline color & width (`0px–16px`), background box color & opacity (`0%–100%`), fade in/out, opacity, and Position X/Y (`-50%` to `50%`) — plus direct click-and-drag positioning on the preview canvas and FFmpeg `drawtext` export.
- **Multi-Track & Multi-Clip Selection**: Added **`Click`**, **`Ctrl+Click`**, and **`Shift+Click`** multi-selection on track headers (with **Select Clips**, **Rename**, **Recolor**, **Mute/Hide**, and **Delete** actions) as well as **`Ctrl+Click`** / marquee box selection across timeline clips with synchronized multi-clip dragging, bulk volume/mute/opacity inspector controls, duplicate, split, and delete.
- **Library Multi-Select Delete**: Added selection checkboxes, **`Ctrl+Click`**, **`Shift+Click`**, **All**, **Clear**, and **🗑 Delete** actions in the Library panel to delete multiple media items at once.
- **Documentation Rules (`rule.md`)**: Added standardized guidelines for maintaining `USER_GUIDE.md`, `README.md`, and `CHANGELOG.md`.

## [1.2.0] - 2026-11-14

### Added
- **Undo & Redo**: Added `↶ Undo` and `↷ Redo` buttons to the transport bar along with `Ctrl+Z` and `Ctrl+Y` / `Ctrl+Shift+Z` shortcuts, tracking clip edits, trims, splits, inspector adjustments, and aspect ratio changes (up to 100 steps).
- **Clip Speed Adjustment (`0.1x–100x`)**: Added a logarithmic **Speed** slider (`0.1x` to `100x`) and `1x` reset button in the Clip Inspector for video and audio clips, automatically scaling clip duration on the timeline and exporting via FFmpeg `setpts` and chained `atempo` filters.

### Changed
- **Expanded Scale Range**: Increased the maximum Clip Inspector **Scale** from `200%` to `500%` (`10%–500%`).

## [1.1.0] - 2026-11-14

### Added
- **Fade In & Fade Out**: Added `Fade In (s)` and `Fade Out (s)` controls in the Clip Inspector for both visual (video/image alpha) and audio (volume) clips, with real-time canvas/audio preview and matching FFmpeg `fade`/`afade` export filters.
- **Image & Visual Opacity**: Added an `Opacity (0%–100%)` slider in the Clip Inspector's transform section (included in **Reset**), rendered in real-time on `<canvas>` and exported via FFmpeg `colorchannelmixer`.
- **Smart Split Fade Handling**: Splitting a clip (`S`) preserves `Fade In` on the left segment and `Fade Out` on the right segment while carrying over `Opacity` to both.

## [1.0.0] - 2026-11-13

### Added
- **Portable Windows Launcher (`LightAFEditor.exe`)**: Compiled native C# launcher with embedded app icon (`logo.ico`), automatic `bin\node.exe` detection, and standalone Microsoft Edge app window launch.
- **Persistent Meme & Sound Library**: Drag-and-drop or browse videos, memes, sound effects, and images into `data/library/` with auto-generated thumbnails (`data/thumbs/`), favorites (`★`), categories (`Meme`, `SFX`, `Footage`, `Image`), search, and in-place quick preview.
- **Multi-Track Timeline & Compositor**: 4 tracks (`V2` Overlay/Meme, `V1` Main Video, `A1` SFX/Sound, `A2` Music/Audio), real-time `<canvas>` preview, clip move/trim, Split (`S`), Duplicate (`Ctrl+D`), Delete (`Del`), edge snapping, `Ctrl + Scroll` timeline zoom, and automatic playhead scrolling.
- **Clip Inspector & Media Properties**: Volume (`0%–200%`), Mute, `V2` overlay Scale/Position X/Y controls, and Media Properties viewer (format, resolution, duration, file size, and audio/video streams) in both the Clip Inspector and Library modal.
- **MP4 Export up to 4K**: FFmpeg (`ffmpeg-static`) export supporting `720p`, `1080p`, `2K (1440p)`, `4K (2160p)`, `9:16` Vertical (`1080p`/`2K`/`4K`), and `1:1` Square.
- **Dark & Light Themes**: Pill toggle switch in the top bar that switches UI theme, topbar logo, and favicon between Dark (`/logo.png`) and Light (`/logo-light.png`).
- **Windows File Explorer Integration**: Pill toggle switch (**Explorer Menu**) to register/unregister `Edit with LightAF Editor` (top of classic / `Shift + Right-Click` menu) and `Open with → LightAF Editor`, with automatic import on launch or into an already-open window.
- **Portable Release Builder (`build_portable.ps1`)**: Packages a clean, self-contained `releases/LightAFEditor-v<version>-Portable.zip` with bundled `bin/node.exe` and `ffmpeg.exe`.
