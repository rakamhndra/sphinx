# Feature status

Inventory of what Sphinx Launcher ships today, what is in the tree but not
finished, and what is not built at all. Based on the v0.1.0 build
(commit `e4239c55c`) and the migration log; the current `sphinx/main` is
`6528c80dfc8c10c8e980e69fa118a836e5d9e2be` (18 December 2026).

Three words, used consistently:

- **Shipped**: in the code and exercised in a running build, or covered by
  automated tests that run in CI.
- **Unfinished**: the code is there, but something is missing, disabled, or
  never run end to end. The gap is named.
- **Not built**: deliberately out of scope (PRD §2), or backlog (PRD §11).

When a row says "tested", it means a test exists and passes. A clean-machine run
is a separate column, because most of this build was never installed on a
machine that did not have Node, Rust, and Visual Studio.

## 1. Core

| Feature                                                       | State      | Evidence / gap                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Catalogue: Home shelves, genre rows, search, sort             | Shipped    | CDP run on v0.1.0; `docs/screenshots/home.png`, `catalogue.png`                                                                                                                                                                                                          |
| Catalogue: Steam developer/publisher filter lists (24h cache) | Shipped    | `getCatalogueNames` handler + LevelDB cache; renderer falls back for old preloads                                                                                                                                                                                        |
| Game page: screenshots, rating, genres, times to beat, specs  | Shipped    | CDP run; `game-detail.png`                                                                                                                                                                                                                                               |
| Library: add, remove, covers, playtime, All/PC/Classics, sort | Shipped    | CDP run (add and remove GTA V); `library.png`                                                                                                                                                                                                                            |
| Playtime tracking with a recovery scan after a sidecar crash  | Shipped    | `yarn test:crash` 34/34                                                                                                                                                                                                                                                  |
| Big Picture in a second window (`#/big-picture`)              | Shipped    | CDP run; `docs/screenshots/big-picture.png`                                                                                                                                                                                                                              |
| Interface languages (more than 30) picked from the locale     | Shipped    | `src/locales/`, no test per language                                                                                                                                                                                                                                     |
| Themes: create, import, edit, delete                          | Shipped    | `src/renderer/src/pages/settings/appearance/`, no end-to-end test                                                                                                                                                                                                        |
| Tray icon and menu                                            | Unfinished | `src-tauri/src/tray.rs` builds it; the sidecar now calls `WindowManager.createSystemTray` at boot and seeds the Windows menu so `tray.create` runs (`src/sidecar/entry.ts`, `src/main/services/window-manager.ts`). Menu clicks still never exercised in a running build |
| Single instance, `sphinx://run`, `--hidden`, `--big-picture`  | Unfinished | `src-tauri/src/platform.rs`; cold-start deep links and `--big-picture` now queue in the supervisor until the sidecar reports `ready` (`src-tauri/src/sidecar/mod.rs`). A real deep-link click never tested                                                               |
| Autostart at login, start minimised                           | Unfinished | `compute_startup` and the autostart plugin; clean-machine behaviour not verified                                                                                                                                                                                         |
| In-app updater: check, download, install                      | Unfinished | Code path verified offline (`docs/updater-verification.md`); Phase 4.1 adds a staging harness and a 15/15 failure matrix, but the real `0.1.0 → 0.1.1` install never ran (issue #2)                                                                                      |
| OS integration: dialogs, clipboard, open URL/folder, keychain | Shipped    | `src-tauri/src/{dialogs,clipboard,shell,keychain}.rs`, unit tests                                                                                                                                                                                                        |
| IPC allowlist, strict CSP, restricted `local:` scheme         | Shipped    | `src-tauri/src/ipc/`, `docs/tauri-security.md`                                                                                                                                                                                                                           |

## 2. Behind feature flags

All five flags in `src/shared/feature-flags.json` are `false`, and their 83 IPC
channels are stripped from the allowlist at build time. The code is still in the
tree so a future phase can turn it back on; in this build the features are not
reachable.

| Flag                     | Channels | What it hides                                                     |
| ------------------------ | -------: | ----------------------------------------------------------------- |
| `HYDRA_ACCOUNT_FEATURES` |       28 | Login, profile, friends, chat, reviews, collections, library sync |
| `ACHIEVEMENTS`           |       20 | Achievements, souvenirs, overlay, watcher, RetroAchievements      |
| `STEAM_INTEGRATION`      |        7 | Steam login, library sync, Steam playtime                         |
| `EPIC_INTEGRATION`       |       16 | Epic login, Legendary runtime, Epic downloads (assets removed)    |
| `HYDRA_CLOUD_LEGACY`     |       12 | Hydra cloud saves, legacy tar and v2 snapshots                    |

A renderer call to a gated channel fails with `feature_unavailable`, and a Rust
call is rejected with `channel_not_allowed` before it reaches the sidecar. See
`docs/feature-flags.md` for the enforcement points.

## 3. Unfinished

### 3.1 Torrent downloads

The engine, the queue, and the queue persistence are wired. No download has ever
been run through a packaged build. Locally the 14-file `hydra-native/` folder
passes `yarn check:torrent-resources`, the two unit suites pass 11/11, and
`yarn test:torrent` passes 4/4 with port 5881 released on exit. From
`docs/torrent-tauri.md` §6:

| Criterion                                           | State                                                             |
| --------------------------------------------------- | ----------------------------------------------------------------- |
| Magnet and `.torrent` download to a folder          | Unfinished, never run                                             |
| Progress, speed, peers and seeds                    | Unfinished, never run                                             |
| Pause, resume, cancel, delete with or without files | Unfinished, never run                                             |
| Select part of the files                            | Unfinished, never run                                             |
| Resume after restart without duplicates             | Partial: proven at process and queue level, not with real traffic |
| One engine per machine, port 5881 exclusive         | Shipped, `torrent-engine.test.ts` 4/4                             |
| No orphan process when the app quits                | Shipped, integration tests                                        |

The Downloads page in v0.1.0 only shows the empty state.

### 3.2 Cloud saves (Google Drive)

| Part                                              | State                                                             |
| ------------------------------------------------- | ----------------------------------------------------------------- |
| Provider, commit protocol, dedupe, retention, GC  | Shipped, 43 tests in `src/main/services/google-drive/`            |
| OAuth with PKCE and refresh token in the keychain | Shipped, unit tests only                                          |
| Real login, upload, and restore against Drive     | Unfinished, never run                                             |
| v0.1.0 binary                                     | Disabled: built without `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` |

A build with both variables set turns it back on without code changes. A fork
with a different OAuth client does not share save data with this one.

### 3.3 Settings that look finished but were never exercised

These panels come from Hydra and compile. None of them has an end-to-end test in
this build.

- Debrid services: Real-Debrid, AllDebrid, TorBox, Premiumize
- Download sources: add a `.json` URL, sync, remove
- Emulation: console setup, ROM folders, BIOS, firmware, RetroArch, RPCS3,
  memory cards, local saves
- Common redistributables downloaded at boot from the Hydra CDN
- Network interface, max download speed, global trackers
- Proton and Wine prefix, default compatibility settings
- Automatic shortcuts after a download, extract by default, seed after download

### 3.4 Platform gaps

- Playtime is under-counted when the sidecar crashes mid-session. The recovery
  scan resumes the session but cannot rebuild the gap.
- Closing the app or running an update while a game is running was designed
  (job object, detached spawn) but not re-tested with this build.
- Closing the main window does not hide it to the tray. The shell has no
  `WindowEvent::CloseRequested` hook, and the `preferQuitInsteadOfHiding`
  preference that decides this lives in the sidecar's LevelDB, so hiding on
  close needs a sidecar-to-shell state sync (or a new host RPC); left unbuilt
  rather than widening the fixed four-command IPC surface.

### 3.5 Release and quality

- CI was green at the `a81c1ad93` snapshot on the repository's default branch
  (`sphinx/main`): `Lint` run
  [50209527764](https://github.com/rakamhndra/sphinx/actions/runs/50209527764)
  (`lint` full `yarn test` on Ubuntu, `rust (ubuntu-latest)`,
  `rust (windows-latest)`, `js-windows`) and `Text Integrity` run
  [50209527766](https://github.com/rakamhndra/sphinx/actions/runs/50209527766)
  both succeed. Earlier, no workflow had ever executed for a push to
  `sphinx/main`: `lint.yml` and `text-integrity.yml` only matched `main`, which
  does not exist in this repo.
- `v0.1.1` is now a CI-built, CI-signed, CI-published release: `Tauri Release`
  run
  [50235951292](https://github.com/rakamhndra/sphinx/actions/runs/50235951292)
  succeeded on `6528c80dfc8c10c8e980e69fa118a836e5d9e2be` — `build` (11m21s,
  owner approved `release-signing`; Authenticode skipped), `draft` (23s) and
  `publish` (5s). The release is published (not draft, not prerelease) and
  `releases/latest` resolves to `v0.1.1`. Assets verify: installer
  `sphinx-launcher_0.1.1_x64-setup.exe` 61,807,454 B (SHA-256
  `e33317aa6ca5c407b134939e50665f87cd28516ab35c3c44199f1a7b286d64a3`),
  `latest.json` 720 B (SHA-256
  `23e64a8686614139f31ad09f8534b8f8d72f8ba27cf8b1e5c793224db419bf9b`),
  `SHA256SUMS` 180 B (verified with `certutil`), and
  `scripts/verify-updater-signature.mjs` returns `ok: true`,
  `signature_ok: true`, `global_signature_ok: true`, key ID
  `96C5E41CD0651543`, manifest `ok: true`, version `0.1.1`. **B2 resolved.**
  The release uses only `TAURI_SIGNING_PRIVATE_KEY`, scoped to the
  `release-signing` environment; the key is passwordless, so
  `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` is intentionally unset (issue #5 is ready
  to close). The earlier `v0.1.0` release remains historical: its public assets
  were uploaded outside the failed workflow run, and its bundled `node.exe` is
  v24.22.1, not the CI-pinned v22.21.0.
- A manual, non-publishing signing smoke workflow
  (`.github/workflows/tauri-signing-smoke.yml`) and a verifier
  (`scripts/verify-updater-signature.mjs`) exist. The verifier reproduces the
  updater's checks and passes against the published `v0.1.0` and `v0.1.1` assets
  and both CI-signed installers. The workflow **has now run three times**: Smoke
  Run A
  built and signed without pausing, Smoke Run B stayed `waiting` ~38 minutes for
  the owner's approval before signing, and Smoke Run #3
  ([50218397679](https://github.com/rakamhndra/sphinx/actions/runs/50218397679))
  succeeded on `a81c1ad93` on 18 December 2026 (evidence artifact `17194221076`
  expires `2026-12-21T04:09:13Z`). "GitHub Actions can sign" is proven.
- Both signing jobs run in the `release-signing` GitHub Environment. The
  environment has deployment branches/tags `sphinx/main` and `v*` **and a
  required reviewer** (`rakamhndra`, `prevent_self_review: false`), and Smoke
  Run B proved the gate engages. The repository-level secret is gone, so the
  environment secret is the proven key source. `can_admins_bypass` is `false`,
  and `sphinx/main` is protected by active ruleset `29865441` (pull request,
  required linear history, required checks `lint` / `rust (ubuntu-latest)` /
  `rust (windows-latest)` / `js-windows` / `text-integrity`, no force-push, no
  deletion, no bypass actors); `v*` tags are protected by active ruleset
  `29865537` (`docs/release.md` §§11–12).
- The release action was migrated from the end-of-life
  `softprops/action-gh-release@v2` (Node 20, no longer maintained) to `@v3`
  (Node 24). The inputs and draft/finalize code paths used here are unchanged;
  the live publish is now validated by the `v0.1.1` run `50235951292`, where
  `draft` and `publish` succeeded.
- The `0.1.0 → 0.1.1` update path has not been run (issue #2). The code path is
  verified offline in `docs/updater-verification.md`. **Phase 4** verified the
  live channel (then `releases/latest` → `v0.1.0`, signature valid,
  `SHA256SUMS` match) and that tampered/mismatched fixtures are rejected by the
  verifier; the live channel now resolves to `v0.1.1` and still verifies
  (`ok: true`, key ID `96C5E41CD0651543`). The real upgrade remains **BLOCKED**:
  no disposable Windows machine (`docs/testing/updater-e2e.md`), although
  Phase 4.1 supplied the staging channel.
- **Phase 4.1** built that missing channel: a test-only staging build
  (`scripts/updater-staging/tauri.updater-test.conf.json`), a loopback harness
  (`scripts/updater-test-server.mjs`), a failure-matrix runner
  (`scripts/updater-matrix.mjs`, 15/15 VERIFIED against the real CI artifact), a
  config guard (`scripts/check-release-config.mjs`) and a data-safety scanner
  (`scripts/check-data-safety.mjs`). It proves the config boundary and every
  rejection path, and adds no destructive filesystem call (0 findings in 2,005
  files). Installing and upgrading still need a disposable machine
  (`docs/testing/updater-staging.md`, `docs/testing/updater-failure-matrix.md`).
- The **clean-machine install** test is **BLOCKED** (Phase 4): no VM/Sandbox, no
  admin rights, and the only host already has Sphinx user data. No install or
  uninstall was performed (`docs/testing/clean-machine-installation.md`).
- Builds are not bit-reproducible: two CI runs of the same commit produced
  different `sphinx-launcher.exe` hashes (all other bundled files identical).
  Integrity rests on the minisign signature, not run-to-run hash equality.
- The smoke artifact is **not** a release candidate: it is compiled without
  `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` (cloud saves disabled) and its version
  is `0.1.0`, so it cannot be an update target. Only the release workflow produces
  a complete binary; its `v0.1.1` build is now the published update target.
- `yarn test` without a filter hangs on the Epic suites on Windows. CI runs the
  full suite on `ubuntu-latest` and the Windows-safe subset plus the sidecar
  suites on `windows-latest`; locally use `yarn test:crash` and
  `yarn test:torrent`.
- The Windows-environmental test failures are fixed and pass on a real Windows
  runner (issue #4); see `docs/windows-environmental-test-failures.md`.
- The sidecar logs response summaries by default and only logs full bodies when
  asked to (issue #3), so `info.txt` no longer grows with every catalogue body.
- A sidecar built without a developer `.env` used to boot with **no IPC
  handlers**: `import.meta.env.MAIN_VITE_API_URL` was undefined,
  `src/main/constants.ts` threw at module load and the event registration never
  ran, so every invoke answered `No handler registered`. The bundle now defines
  every referenced key (`""` when unset), which also makes the release build
  correct without a `.env`.
- The Sphinx logo has not had a human sign-off yet (phase 2 gate).

## 4. Not built

### 4.1 Cut by the PRD

- Local achievements. Achievement definitions come from Hydra's server.
- Epic without Hydra's server (backlog item 2).
- Hydra login, Sentry, analytics, and `workwonders-sdk`. Removed, not flagged.
- Python at runtime, in the build, or in CI. No `.py` file in the repo.

### 4.2 Platforms

- Linux has no build. Planned for phase 9, and `latest.json` has no Linux entry.
- macOS and mobile are out of scope.
- No portable build. On Windows the updater installs and exits, so "restart"
  means relaunch after the installer finishes.

### 4.3 Distribution

- The installer is not Authenticode signed. SmartScreen, Smart App Control, and
  Defender may warn.
- SmartScreen, Smart App Control, and Defender false positives were never tested
  on a clean machine.
- The PRD §6.1 checklist has not been run on clean Windows 10 and 11.
- No local minidump or crash dump for the Rust shell and the sidecar (backlog 6).

### 4.4 Backlog (PRD §11)

1. A source of local achievement definitions.
2. Epic with its own authentication, without Hydra's server.
3. Retire the sidecar: move the torrent engine to Rust over the same C++ bridge.
4. Authenticode signing, if SmartScreen blocks a release.
5. Linux (phase 9).
6. Local crash dumps for Rust and the sidecar.

## 5. Numbers

| Item                                  | Count                                                    |
| ------------------------------------- | -------------------------------------------------------- |
| Feature flags off                     | 5, covering 83 IPC channels                              |
| Rust tests                            | 39 pass                                                  |
| Sidecar tests (`yarn test:crash`)     | 34 pass                                                  |
| Torrent process tests                 | 4 pass                                                   |
| Google Drive tests                    | 43 pass                                                  |
| Windows test failures (environmental) | 21                                                       |
| Open issues                           | 2 open (#2, #5 — #5 ready to close); closed (#1, #3, #4) |
| Releases                              | 2 (`v0.1.0`, `v0.1.1`; 4 assets each)                    |

## Keeping this current

Update a row when the evidence changes, not when the code changes. A feature
moves to **Shipped** only after a test or a run on the installed build, and the
nickname of that evidence goes in the third column.
