# LightAF Editor — User Guide

Welcome to **LightAF Editor**, a lightweight, portable Windows video & meme editor designed for quick edits and instant access to your favorite memes, sound effects, and footage.

---

## 1. Installation & Portable Setup

### Requirements
- **Windows 10 or Windows 11** (opens in a standalone Microsoft Edge app window, or your default browser as fallback).
- **No extra software required** when using the portable release zip (`releases/LightAFEditor-v<version>-Portable.zip`)—both Node.js and FFmpeg are already bundled inside.

### Setup Steps (Portable Release)
1. Download `LightAFEditor-v2.0.1-beta.2-Portable.zip` from the [**GitHub Releases**](../../releases) page (or from `releases/`).
2. Right-click the `.zip` file → **Extract All...** and extract the `LightAFEditor` folder anywhere you like (Desktop, Documents, or a USB drive).
3. Open the extracted folder and double-click **`LightAFEditor.exe`** to launch the editor.

*(If running from raw source code instead of a release zip, run `npm install` once in PowerShell first.)*

> **Tip:** All your saved memes, sound effects, projects, and exported videos live inside `data/` and `exports/` right next to `LightAFEditor.exe`. You can copy or back up the entire folder and your Library moves with you.

---

## 2. The Persistent Library (Memes, SFX & Footage)

The **Library** on the left panel is permanent—anything you add stays there even when you close the app or start a new video.

### Adding Media to Your Library
- **Drag & Drop**: Drag video files (`.mp4`, `.mov`, `.webm`, `.mkv`), audio/SFX (`.mp3`, `.wav`, `.ogg`, `.m4a`), or images (`.png`, `.jpg`, `.webp`, `.gif`) from Windows Explorer directly into the Library drop zone.
- **File Picker**: Click **`+ Add Media`** at the top of the Library panel to select one or more files.
- **Direct-to-Timeline Drop**: Dropping a file from Windows Explorer straight onto a timeline track automatically saves it to your Library *and* adds it to the timeline.

### Organizing & Quick Preview
- **Filter Tabs**: Switch between **All**, **★ Fav**, **Memes**, **SFX**, **Footage**, and **Images**.
- **Search**: Type in the search box to filter by name or category.
- **Favorite (`★`)**: Click the star on any card to pin your go-to memes and sounds.
- **Quick Preview (▶)**: Hover over any card and click the play icon to preview the meme or sound effect right inside the Library without adding it to the timeline (the preview bar automatically hides once playback finishes).
- **Edit / Properties (✎)**: Hover over a card and click the edit icon to rename a clip, change its category (`Meme`, `SFX`, `Footage`, `Image`), view its **Media Properties** (format, resolution, frame rate, duration, size, streams), or delete it from the Library.
- **Multi-Select & Bulk Delete**:
  1. Hover over any Library card and check its bottom-left checkbox, or use **`Ctrl + Click`** (toggle) / **`Shift + Click`** (range) to select multiple items.
  2. Use the selection bar at the top of the Library to click **All**, **Clear**, or **Delete** to remove all selected items at once.

---

## 3. Editing on the Timeline

### Adding Clips
- **Drag & Drop** any card from the Library onto a timeline track:
  - **`V2` (Overlay / Meme)**: Top visual layer—ideal for meme cutaways, reaction clips, and image overlays.
  - **`V1` (Main Video)**: Base video layer.
  - **`A1` (SFX / Sound)**: Sound effects and meme audio.
  - **`A2` (Music / Audio)**: Background music or secondary audio.
- Or hover over a Library card and click its **`+`** quick-action button (or double-click a Library card) to insert it at the current red playhead position.

### Custom Layers (Rename, Recolor, Resize, Mute/Hide & Delete)
- Click **`New Video Layer`** or **`New Audio Layer`** in the timeline toolbar to add extra visual (`V3`, `V4`, …) or audio (`A3`, `A4`, …) layers—each new layer automatically receives a unique color.
- **Resize Track Header Column**: Drag the right border of the **`TRACKS`** column (`140px–380px`) to widen or narrow track names; your width is saved automatically.
- **Rename a Layer**: Double-click the layer's name or hover over the track header and click its edit (**`✎`**) button, type a new name, and press **`Enter`**.
- **Recolor a Layer**: Hover over the track header and click the color swatch to pick a custom color for the layer indicator.
- **Mute / Hide or Delete**: Hover over the track header and click the eye/speaker icon to hide a visual layer or mute an audio track, or click **`✕`** to delete a layer *(at least 1 visual and 1 audio layer must remain)*.

### Adding & Positioning Text
1. Move the playhead to where you want the text to appear and click **`New Text`** in the timeline toolbar.
2. In the **Clip Inspector** on the right, customize **Text Content** (supports multiple lines), **Font**, **Size (`16px–220px`)**, **Bold / Italic**, **Text Color**, **Outline Color & Width (`0px–16px`)**, and **Box Color & Opacity (`0%–100%`)**.
3. **Position the Text**: Drag the text directly on the preview canvas, or fine-tune **Position X** and **Position Y** (`-50%` to `50%`) in the Inspector (click **Center** to reset).

### Multi-Track & Multi-Clip Selection
- **Select Multiple Tracks**: **`Click`**, **`Ctrl + Click`**, or **`Shift + Click`** on track headers to select multiple tracks, then use the toolbar bar to **Select Clips**, **Rename** (single track), **Recolor**, **Mute/Hide**, or **Delete**.
- **Select Multiple Clips**: **`Ctrl + Click`** clips or drag a selection box across empty timeline space. Drag any selected clip to move all selected clips together, or use the Inspector to bulk-adjust **Volume**, **Mute**, **Opacity**, **Duplicate All**, or **Delete All**.

### Moving, Trimming & Splitting
- **Move**: Drag a clip left or right along its track (or drag between `V1 ↔ V2` / `A1 ↔ A2`). Enable **Snap** to align cleanly with the playhead and other clip edges.
- **Trim**: Hover over the left or right edge of a clip and drag the trim handle inward/outward.
- **Split (`S`)**:
  1. Click a clip to select it.
  2. Click or drag on the **Time** ruler to place the red playhead where you want to cut.
  3. Press **`S`** (or click **`✂ Split`**).
- **Duplicate (`Ctrl+D`)**: Select a clip and press **`Ctrl+D`** (or click **`⧉ Dup`**) to clone it.
- **Delete (`Del`)**: Select a clip and press **`Del`** or **`Backspace`** (or click **`🗑 Delete`**).
- **Undo / Redo (`Ctrl+Z` / `Ctrl+Y`)**: Click **`↶ Undo`** or **`↷ Redo`** in the transport bar (or press **`Ctrl+Z`** / **`Ctrl+Y`** / **`Ctrl+Shift+Z`**) to step backward or forward through timeline, inspector, and aspect-ratio changes.

### Zooming & Scrolling
- **Zoom Timeline**: Hold **`Ctrl` + Scroll Up / Down** over the timeline to zoom in/out without zooming the app UI, or use the **Zoom** slider and **`-` / `+`** buttons.
- **Always-Visible Ruler & Headers**: The **Time** timestamp ruler and red playhead scrubber stay pinned at the top when scrolling vertically through tracks, while track headers stay pinned on the left when scrolling horizontally.
- **Auto-Scroll**: During playback or stepping, the timeline automatically scrolls to keep the red playhead in view.

---

## 4. Clip Inspector & Media Properties

Click any clip on the timeline to open its settings in the right-hand **Clip Inspector**:
- **Start (s) / Duration (s)**: Fine-tune exact timing.
- **Fade In (s) / Fade Out (s)**: Smoothly fade visual opacity and/or audio volume in and out at the start and end of any clip.
- **Speed (`0.1x–100x`)**: Adjust playback speed for video and audio clips using the logarithmic speed bar (or click **`1x`** to reset). Changing speed automatically scales the clip's duration on the timeline.
- **Volume (`0%–200%`) & Mute**: Boost quiet sound effects or mute a video's original audio.
- **Overlay Transform & Opacity (Video/Image clips)**: Adjust **Scale (`10%–500%`)**, **Position X**, **Position Y**, and **Opacity (`0%–100%`)** (or click **Reset**) to resize, position, and blend images or meme overlays anywhere on screen.
- **Media Properties**: View the source file's format, resolution, frame rate, duration, file size, and audio/video streams.

---

## 5. Themes, Projects & Exporting

### Dark / Light Theme
- Click the contrast icon button in the top-right bar to switch between **Dark Mode** (Warm Graphite + Signal Vermilion) and **Light Mode** (Drafting Paper Alabaster + Deep Vermilion). Your preference is saved automatically, and the app logo adapts to match.

### Windows File Explorer Right-Click Menu
1. Click **`Explorer Menu`** in the top-right bar to turn it **ON** (click again anytime to remove it—no administrator privileges required).
2. Right-click any video, audio, or image file in Windows File Explorer:
   - Choose **Open with → LightAF Editor** directly from the first menu, **or**
   - Hold **`Shift` + Right-Click** (or click **Show more options**) and select **Edit with LightAF Editor** at the top of the menu.
3. The file is automatically imported into your persistent Library and added to the timeline (whether LightAF Editor was closed or already open).

### Checking for Updates & Updating the App
- **Automatic Startup Check**: Every time LightAF Editor starts, it automatically checks GitHub Releases for a newer stable version.
- **Top-Bar Update Button**: The update button in the top-right bar shows one of four states:
  - **`Check for update`**: Click anytime to check manually (also shown if you are offline).
  - **`Checking for update`**: Currently checking for a newer version.
  - **`Up to date`**: You are on the latest release (click to check again).
  - **`Update available`**: Highlighted with a green indicator when a newer release is found.
- **Installing an Update**:
  1. Click **`Update available`** to view the new version number and release notes.
  2. Click **`Install & Restart`** (or **`Save & Update`** / **`Update Anyway`** if you have clips on your timeline) to download and apply the update automatically.
  3. LightAF Editor restarts into the new version while keeping your entire portable Library (`data/`) and exported videos (`exports/`) intact.

### Saving & Loading Projects
- Click **Save** to store your current timeline in `data/projects/`.
- Click **Projects** to load or delete saved projects.
- Click **New** to clear the timeline for a fresh video *(your Library is always kept intact)*.

### Exporting Your Video (60fps & Upscaling up to 4K)
1. Choose your canvas aspect ratio and base resolution from the dropdown next to the project name:
   - `16:9` — **720p HD**, **1080p FHD**, **2K QHD (`2560×1440`)**, or **4K UHD (`3840×2160`)**
   - `9:16` — **1080p Shorts/TikTok**, **2K Vertical**, or **4K Vertical**
   - `1:1` — **Square (`1080×1080`)**
2. Click **`Export MP4`** to open the **Export Settings** dialog:
   - **Frame Rate**: Defaults to **Auto (Match Source)**, which automatically retains and exports at **60 fps** whenever your timeline contains 60fps footage (and **30 fps** otherwise). You can also manually pick **60 fps**, **30 fps**, or **24 fps**.
   - **Output Upscale**: Keep **Off (Canvas Resolution)** or upscale your output using **1.5x Upscale**, **2x Upscale**, **1080p (Full HD)**, **2K (1440p QHD)**, or **4K (2160p UHD)** while preserving your aspect ratio (capped at `4096px` max edge).
   - **Upscale Quality**: When upscaling is enabled, choose **Lanczos + Detail Sharpen (CAS)** (default), **Lanczos + Strong Sharpen (CAS)**, or **Lanczos Only (Smooth)**. Text overlays render natively crisp at the final upscaled resolution.
3. Review the live **Output Resolution** and **Output Frame Rate** summary, then click **`Start Export`** and wait for FFmpeg to render.
4. Once complete, click **`Download MP4`**, **`Open Exports Folder`** (saved in `exports/`), or **`Export Again`** to render with different settings.

---

## 6. Crash Recovery, Logs & Reporting Issues

LightAF Editor automatically records diagnostic logs locally inside `data/logs/` and protects your timeline if an unexpected error occurs.

### Automatic Crash Recovery
- If the app closes unexpectedly, the next launch displays a recovery banner at the top of the window:
  - Click **`Recover Timeline`** to restore your unsaved timeline snapshot.
  - Click **`Report Issue`** to inspect the diagnostic log and open a GitHub issue.
  - Click **`Dismiss`** to clear the notice.
- If the local engine disconnects while you are editing, a warning banner lets you click **`Download Snapshot`** to save your timeline to a JSON file.

### Reporting an Issue
1. Click **`Report Issue`** in the top-right bar (a red dot appears if errors were detected), or click **`Report Issue`** inside the **Export Failed** dialog.
2. Enter a short **Summary** and describe what you were doing when the issue occurred.
3. Review the **Diagnostic Log Preview** (local Windows usernames and paths are automatically masked).
4. Click **`Download Log & Open GitHub Issue`** to save a `.log` file and open a pre-filled GitHub issue page—then drag and drop the downloaded `.log` file into the issue description.
   - You can also click **`Open Logs Folder`**, **`Copy Report`**, or **`Download Log`** individually.

---

## 7. Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Space` | Play / Pause |
| `S` | Split selected clip at playhead |
| `Del` / `Backspace` | Delete selected clip |
| `Ctrl + D` | Duplicate selected clip |
| `Ctrl + Z` | Undo |
| `Ctrl + Y` / `Ctrl + Shift + Z` | Redo |
| `←` / `→` | Step playhead backward / forward (`0.5s`) |
| `Home` | Jump playhead to start (`00:00.0`) |
| `Ctrl + Scroll` | Zoom timeline in / out |
