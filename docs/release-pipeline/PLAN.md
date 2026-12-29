# Release pipeline

Status: **proposed**. Design doc — no implementation yet.

## Goal

A tagged release (`v0.x.y`) produces, from CI alone: a **Windows installer**, a
**signed Android APK**, and a GitHub Release with generated notes — reproducibly,
with no secrets in the repo and no manual build on the maintainer's machine.
Prerequisite for any serious distribution (open-source growth now, the #70
open-core decision later).

## What exists

- `pnpm dist:win` → electron-vite build + **electron-builder 26** (NSIS). Works
  locally; never exercised in CI.
- Mobile: `pnpm android:release` → gradle `assembleRelease` signed with the stock
  **debug keystore** ("sideload" config in `mobile/android/app/build.gradle`) —
  fine for the maintainer's own Pixel, wrong for distribution (any debug key can
  replace the app; stores reject it).
- CI: build + typecheck + Playwright e2e (xvfb) on every PR; CodeQL on main.
  Releases: nothing — versions are bumped by hand (`versionCode 3` today).

## Design

### Versioning — one source of truth

- `package.json` `version` drives everything. A tiny `scripts/bump.cjs` (called
  as `pnpm release:prep 0.5.0`) syncs `mobile/package.json`, `versionName`, and
  computes `versionCode` monotonically (e.g. `major*10000 + minor*100 + patch`),
  then commits and tags `v0.5.0`. Tags are pushed manually — tagging IS the
  release decision; nothing releases on plain pushes.

### Workflow `release.yml` (trigger: `push: tags: v*`)

| Job | Runner | Steps |
|---|---|---|
| `win` | `windows-latest` | pnpm install → typecheck → `dist:win` → upload NSIS artifact |
| `android` | `ubuntu-latest` | JDK 21 + pnpm install → `build:web` + `cap sync` → decode `ANDROID_KEYSTORE_B64` secret to a file → `assembleRelease` with `-Pcogpit.store=...` props → upload APK |
| `publish` | needs both | `gh release create` on the tag, attach artifacts, `--generate-notes` |

- e2e is NOT rerun here (the tag points at a commit that already passed PR CI +
  the required `build` check); keeps release wall-clock short.
- Artifact names carry the version: `Cogpit-Setup-0.5.0.exe`, `cogpit-0.5.0.apk`.

### Android signing — decision needed

Generate a **dedicated release keystore** once (offline), store it as GitHub
secrets (`ANDROID_KEYSTORE_B64`, `_PASS`, `_ALIAS`, `_KEYPASS`), and add a second
`signingConfigs.release` block that only activates when the props are present —
local `assembleRelease` keeps the current sideload behavior, CI produces the real
signature. ⚠ Key continuity: once users install a release-signed APK, losing the
keystore means they must uninstall/reinstall. Back it up (password manager +
offline copy).

### Windows code signing — explicitly deferred

Unsigned NSIS triggers SmartScreen "unknown publisher". An OV/EV cert costs real
money and ties into the #70 business decision. v1 ships unsigned with a README
note; revisit with #70. (Self-signing is worthless for SmartScreen — skip.)

### Changelog

`--generate-notes` (PR titles since last tag) is enough — titles are already
conventional (`feat(...)`, `fix(...)`). git-cliff can pretty them later if wanted.

## Phase 2 — auto-update (desktop)

electron-updater with the GitHub provider: the app checks the latest release,
downloads the NSIS delta, applies on quit. Needs `latest.yml` published by
electron-builder (`--publish always` in the `win` job). Worth doing only once
releases are regular; unsigned binaries + auto-update is acceptable for an
open-source tool but revisit alongside the signing decision.

## Acceptance

- Pushing `v0.5.0` yields a GitHub Release with installer + APK and notes, with
  zero local steps besides `pnpm release:prep 0.5.0 && git push --follow-tags`.
- APK installs OVER a previous CI release on the Pixel (signature continuity).
- The installer installs and launches on a clean Windows VM.
- No secret material in the repo or logs (gradle must not echo passwords).

## Effort

~1 day: bump script + workflow + keystore generation/secrets + one dry-run tag
(`v0.0.1-rc1` on a scratch branch). Phase 2 auto-update: ~0.5 day.
