# LightAF Editor — Project Rules

## Git & Branching
- Before implementing a fix or feature, create and check out a new branch from clean `origin/main` (confirm with the user before dropping or stashing any uncommitted local changes).
- After running `npm run build:portable`, restore `LightAFEditor.exe` (`git checkout -- LightAFEditor.exe`) if neither `launcher.cs` nor `public/logo.ico` was modified.

## Windows FFmpeg Export Guardrails (`ffmpeg-helper.js`)
- Never pass `-filter_complex` inline on the Windows CLI (32,767-char `CreateProcessW` `ENAMETOOLONG` limit); always use `-filter_complex_script` with `cwd: libraryDir` relative `-i` paths and automatic input-deduplication fallback (`split` / `asplit`).
- Always crop zoomed clips (`scale > 100%`) to the visible canvas viewport before scaling so FFmpeg never allocates huge off-screen frame buffers (e.g., `7200×12800`).
- Only emit `format=rgba` when a clip needs alpha (`opacity < 1`, fades, or PNG/WebP/GIF); keep opaque clips in `yuv420p`.
- Use input-side `-ss` / `-t` seeking (when not deduplicating) and chunked video rendering (≤16 visual inputs per segment) + single `-vn` audio pass for timelines exceeding 20 active visual media clips.

## Export Lifecycle & UI (`server.js`, `public/app.js`, `public/index.html`)
- Enforce a single active export job on `POST /api/export` (`409 Conflict` if already running).
- Disable **`Start Export`** and hide the export config footer immediately when an export starts, and always provide a working **`Cancel Export`** action that terminates `ffmpeg.exe` (`SIGTERM` + Windows `taskkill` fallback) and cleans up partial/temp files.

## Documentation
- Follow `rule.md` for all doc updates; keep version numbers synchronized across `package.json`, `package-lock.json`, `CHANGELOG.md`, `README.md`, and `USER_GUIDE.md`.
