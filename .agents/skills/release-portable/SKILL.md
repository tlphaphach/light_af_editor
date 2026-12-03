---
name: release-portable
description: >-
  Cut a LightAF Editor portable release: clean up, bump semver version across
  package files and docs, build the portable zip, run tests, commit/push for a
  PR targeting origin/beta (or main), and output copy-pasteable raw Markdown
  release notes. Use when the user asks to bump version, build a release, or
  publish a beta/stable package.
---

# Release Portable Package

## Steps
1. **Bump Version**: Update `"version"` (semver without `v.` prefix, e.g. `2.0.1-beta.2`) in `package.json` and both root + `packages[""]` entries in `package-lock.json`.
2. **Sync Docs (per `rule.md`)**:
   - Add a new top section `## [<version>] - YYYY-MM-DD` to `CHANGELOG.md`.
   - Update the portable zip filename (`LightAFEditor-v<version>-Portable.zip`) in `README.md` and `USER_GUIDE.md`, and verify the `README.md` project tree matches actual files.
3. **Build & Clean Up**:
   - Run `npm run build:portable` and confirm `releases/LightAFEditor-v<version>-Portable.zip` is created.
   - If `launcher.cs` and `public/logo.ico` were not modified, restore `LightAFEditor.exe` (`git checkout -- LightAFEditor.exe`) so the commit has no unnecessary binary diff.
4. **Verify Tests**:
   - Run `node --test test/export-enametoolong.test.js test/diagnostics.test.js` and ensure all tests pass.
5. **Commit, Push & PR**:
   - Commit the code, tests, package files, and docs, and push the branch to `origin`.
   - Create a PR targeting `origin/beta` (or `origin/main` if requested) using `gh` / GitHub API if configured; otherwise provide the direct 1-click GitHub compare URL (`https://github.com/tlphaphach/light_af_editor/compare/<base>...<branch>?expand=1`).
6. **Release Notes**:
   - Output ready-to-copy raw Markdown release notes inside a fenced ```` ```markdown ```` block including the zip filename and key fixes/additions.
