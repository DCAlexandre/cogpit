# Capacitor 7+ migration plan

Status: **planned** (closes the last item of #43). Not started.

## Why

The mobile companion (`/mobile`) runs on **Capacitor 6.1.2**. Two pressures:

1. **Dependency hygiene.** The two dismissed Dependabot alerts (`tar`, `uuid`) live
   under `@capacitor/cli@6`, which crashes on `tar` 7/8 — we pin `tar ^6.2.1` via a
   pnpm override as a documented workaround. Newer CLI majors ship fixed deps; the
   migration closes those alerts for good and removes the override.
2. **Staying upgradable.** Dependabot majors are ignored by config since PR #44 was
   closed for jumping five majors at once (Capacitor 6→9, React 19, Tailwind 4,
   TypeScript 7, Vite 8). The longer we sit on 6, the wider the jump gets.

**Lesson from #44, now the rule: one major at a time, each with its own device
validation.** This plan covers 6 → 7. A follow-up assessment (same template) covers
7 → 8 → 9 once 7 is stable on the Pixel.

## Current inventory (mobile/package.json)

| Package | Current | Cap-7-ready version | To verify before starting |
|---|---|---|---|
| @capacitor/core, android, ios, cli | ^6.1.2 | 7.x | — |
| @capacitor/app, camera, filesystem, local-notifications, status-bar | 6.x | 7.x (official plugins track core) | changelogs for API renames |
| @aparajita/capacitor-biometric-auth | 9.0.0 | check — majors track Cap majors loosely | which major targets Cap 7 |
| @capacitor-community/speech-recognition | ^6.0.1 | 7.x expected | release exists? |
| @capacitor-mlkit/barcode-scanning | ^6.0.0 | 7.x (capawesome publishes per-major) | release exists? |
| send-intent | 6.0.3 | **risk** — small community plugin | Cap 7 release or fork/patch needed |
| @capacitor/assets | ^3.0.5 | independent of core major | — |

Platform requirements to absorb (Android side only — iOS is not built here):
newer **AGP/Gradle**, **Java 21**, `compileSdk`/`targetSdk` bumps in
`mobile/android/` (variables.gradle, build.gradle, gradle-wrapper).

## Steps

1. **Preflight (no code change).** For every row above, confirm a Cap-7 release
   exists and skim its breaking changes. If `send-intent` has no Cap-7 release,
   decide: pin-and-patch (pnpm patch), fork, or replace with a manifest-level
   share-target + App plugin listener. **Gate: every plugin has a named target
   version before any upgrade starts.**
2. **Branch + worktree** (`.claude/worktrees/cap7`), junction-free install.
3. **Core bump**: `@capacitor/{core,cli,android}` → 7, run `npx cap migrate`
   (official migrator handles the Android project edits), then plugin bumps from
   the preflight table. Remove the `tar ^6.2.1` pnpm override; `pnpm audit` must
   come back clean, and the dismissed tar/uuid alerts must show as resolved.
4. **Toolchain**: ensure JDK 21 available for gradle; update wrapper as `cap
   migrate` prescribes. `assembleDebug` + `assembleRelease` green.
5. **On-device smoke on the Pixel** (the real gate — emulators don't cover these):
   - pairing + Noise handshake, browse + drive a session, markdown render;
   - biometric lock (plugin major = highest risk);
   - Android share target (send-intent path) with text and image;
   - camera attachment, local notifications (turn-end), speech dictation;
   - app icon/splash still correct (re-run `pnpm assets` only if needed).
6. **CI + e2e**: desktop e2e unaffected; mobile typecheck + `pnpm build:web` in CI
   as today. PR with the usual report; squash-merge.
7. **Post-merge**: rebuild + reinstall the APK, bump `versionCode`/`versionName`
   patch, update the dependabot ignore config to re-allow Capacitor majors up to 7.

## Rollback

The branch is the rollback: Cap 6 lockfile + `mobile/android/` stay untouched on
`main` until the device smoke passes. If a plugin blocks at step 1, the migration
waits (or the plugin is replaced) — no partial upgrades on `main`.

## Acceptance

- APK builds and all step-5 smoke items pass on the Pixel.
- `pnpm audit` clean with the tar override removed; tar/uuid alerts closed.
- No regression in desktop e2e; mobile typecheck green.

## After 7: the 8/9 assessment

Re-run this exact template against Capacitor 8, then 9 (dependabot had proposed 9
in PR #44). Expected to be mostly toolchain bumps once the plugin table is known,
but each stays its own PR + device validation.
