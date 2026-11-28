# Updater verification (Issue #2)

Issue #2 tracks the one thing this migration cannot prove offline: the in-app
update path has never run against a **published** release, because v0.1.0 was
the first release. This document records what _was_ verified in the tree, so
the remaining manual steps are the only unknown left.

It is a companion to `docs/release.md` — §7 explains what "restart = install"
means, §8 is the clean-machine test plan, and §9 is where the keypair lives.

## What was verified statically

The whole chain was read end to end. Every hop below exists and is wired; no
step is stubbed or TODO.

| Hop               | File                                                                                | What it does                                                                                                                                                                                                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Renderer asks  | `src/renderer/src/components/header/auto-update-sub-header.tsx`                     | On mount, calls `window.electron.checkForUpdates()`; on click, `window.electron.restartAndInstallUpdate()`.                                                                                                                                                                    |
| 2. Preload        | `src/preload/index.ts`                                                              | Forwards both to `ipcRenderer.invoke("checkForUpdates" / "restartAndInstallUpdate")`.                                                                                                                                                                                          |
| 3. Main handlers  | `src/main/events/autoupdater/check-for-updates.ts`, `restart-and-install-update.ts` | Both call `UpdateManager`.                                                                                                                                                                                                                                                     |
| 4. Updater client | `src/main/services/update-manager.ts`                                               | RPC `updater.check` → emits `autoUpdaterEvent {type:"update-available"}` → RPC `updater.download` → emits `{type:"update-downloaded"}`; `restartAndInstallUpdate` → RPC `updater.install`. The renderer contract matches the Electron baseline (`src/types/index.ts:160-162`). |
| 5. RPC allowlist  | `src-tauri/src/sidecar/protocol.rs:280-283`                                         | `updater.check`, `updater.download`, `updater.install`, `updater.state` are all permitted.                                                                                                                                                                                     |
| 6. Shell dispatch | `src-tauri/src/sidecar/rpc.rs:91-112`                                               | Routes each to `updater.rs`.                                                                                                                                                                                                                                                   |
| 7. Rust updater   | `src-tauri/src/updater.rs`                                                          | See below.                                                                                                                                                                                                                                                                     |

### The shutdown ordering (the risky part)

`updater.rs` builds every updater through `build_updater()`, which attaches
`on_before_exit` (`updater.rs:104-125`). `check()` stores the returned `Update`
in `state.pending` (`updater.rs:177-179`), and `download()`/`install()` reuse
that same `Update` (`updater.rs:191-196`, `251-256`). Because it was built by
`build_updater`, its exit hook is attached.

On Windows `Update::install` spawns the installer and then calls
`std::process::exit(0)`. Just before that, `on_before_exit` runs
`shutdown_before_install()` on a short-lived thread (the hook is `Fn()`, and a
blocking shutdown on the runtime thread would panic). That calls
`supervisor.shutdown(SHUTDOWN_TIMEOUT_MS)` with a 12 s budget
(`updater.rs:36-40`), the same sequence a user quit runs — including
`torrentShutdown`, which flushes `.resume` data. Only after `node.exe` is reaped
does the installer replace files, so LevelDB and the torrent resume files are
never locked.

The ordinary exit path is also covered: `src-tauri/src/lib.rs:162-174` blocks on
the same `supervisor.shutdown` for `RunEvent::ExitRequested | Exit`.

### What the timeout buys

The 12 s budget is deliberate: a running torrent needs to flush resume data, and
a half-written `.resume` file costs the user a full re-check on the next start.
A `node.exe` that survives it is the failure mode §8's "Processes left behind"
row checks for.

## What was **not** verified

Nothing in this document has run against `releases/latest/download/latest.json`.
The following remain open until a release is published:

1. `updater.check()` actually resolving an `Update` from the published manifest.
2. The `.exe.sig` verifying against the committed `plugins.updater.pubkey`.
3. The installer running, the app exiting, the sidecar stopping first, and the
   version in the UI reading the new one after relaunch.
4. A second update (roll forward, roll back, roll forward again).

These are the steps listed in Issue #2 itself. Run them on a clean Windows 10
and Windows 11 machine using `docs/release.md` §8, then record the result on the
issue and close it.

## Related: Issue #5 (the signing secrets)

Issue #2 cannot be exercised end to end until a second release is published. The
workflow requires only `TAURI_SIGNING_PRIVATE_KEY`, and the key is passwordless,
so `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` is intentionally unset (an unset GitHub
secret is an empty string, which Tauri accepts for this key). The secret's
presence is now **verified by name, in the environment scope only**:
`release-signing` holds `TAURI_SIGNING_PRIVATE_KEY`, the repository-level secret
of the same name has been deleted, and Smoke Run B signed with the environment
copy alone (`docs/release.md` §11).

`tauri-release.yml` still fails the build **before** it compiles anything when
the key secret is missing, with a pointer to `docs/release.md` §§1, 3 and 9,
instead of the previous cryptic "Signing updater artifacts requires a private
key" after ~15 minutes. That preflight checks presence only; the first real
proof of the secret is a signed build.

The one release run that exists,
[45978830327](https://github.com/Raka-Mahendra/sphinx/actions/runs/45978830327)
(tag `v0.1.0`, commit `e4239c55`), failed at `Build the bundle` — the step that
signs the updater artefact — which is **consistent with** a signing failure but
not proof of one: the job's sole failure annotation is
`Command "yarn tauri build" failed with exit code 1`, and the full log needs
repository authentication. That commit predates the `Require the updater signing
key` preflight, so the run proves nothing about the secret's presence. The
`v0.1.0` assets exist anyway, so they were uploaded outside that run; the
workflow's own signing path has still not succeeded. The published installer
bundles `node.exe` v24.22.1, not the CI-pinned v22.21.0, which corroborates that
the public 0.1.0 was built on the developer machine rather than by the workflow.

A non-publishing proof path is prepared:
`.github/workflows/tauri-signing-smoke.yml` (manual only, `contents: read`,
`environment: release-signing`, `workflow_dispatch` on `sphinx/main`) builds the
real Windows package and signs it with the existing key, then verifies the
result with `scripts/verify-updater-signature.mjs`. The verifier mirrors
`tauri-plugin-updater` (key ID, Ed25519 over the BLAKE2b-512 prehash or legacy
bytes, and the global signature) and was run against the published `v0.1.0`
installer: `signature_ok`, `global_signature_ok` and `manifest.ok` are all
`true`, with key ID `96C5E41CD0651543`. That validated the algorithm and the keypair. The smoke workflow has now **run twice**:

- [Run 46136034410](https://github.com/Raka-Mahendra/sphinx/actions/runs/46136034410)
  (Smoke Run A) on `7e911a7b1` built and signed the real 61,810,811-byte
  installer; its `signature-verification.json` reports `signature_ok`,
  `global_signature_ok` and `manifest.ok` all `true` with key ID
  `96C5E41CD0651543`; the artifact re-verifies independently. At that point
  `release-signing` had no reviewer and a repository-level secret still existed.
- [Run 46140835609](https://github.com/Raka-Mahendra/sphinx/actions/runs/46140835609)
  (Smoke Run B) on the same commit stayed `waiting` ~38 minutes for the owner's
  approval, then built and signed a 61,811,503-byte installer that independently
  re-verifies (`ok: true`, key ID `96C5E41CD0651543`). With the repository secret
  already deleted, this proves the approval gate works and the environment secret
  alone is sufficient. See `docs/release.md` §§11–12.

The build itself no longer needs a developer `.env`: `scripts/build-sidecar.mjs`
defines every `MAIN_VITE_*` key the sources read and defaults it to `""` (see
`docs/release.md` §2). Before that fix a clean build produced a sidecar with no
IPC handlers at all, which would have made the update silently useless.

## Phase 4 (29 November 2026): live channel and rejection tests

Phase 4 added evidence that does not depend on a second release:

| Check                                             | Result                                                              |
| ------------------------------------------------- | ------------------------------------------------------------------- |
| `releases/latest/download/latest.json`            | HTTP 200, version `0.1.0`, correct artifact URL                     |
| Published installer                               | 63,244,484 B, SHA-256 `380b4706…b751`, matches release `SHA256SUMS` |
| Signature of the published installer              | `ok: true`, key ID `96C5E41CD0651543`                               |
| Tampered installer (one byte)                     | rejected (`signature_ok: false`)                                    |
| Valid signature from a different build (same key) | rejected (`signature_matches_file: false`)                          |
| Manifest version mismatch                         | rejected (`version_ok: false`)                                      |
| Manifest URL basename mismatch                    | rejected (`url_basename_matches: false`)                            |
| Wrong expected key ID                             | rejected                                                            |
| Malformed signature text                          | rejected at parse time                                              |

These are **verifier-level** tests of the same algorithm `tauri-plugin-updater`
2.14.1 uses. They are not a substitute for the app-level E2E: detection,
download, install, restart and data preservation were **not** executed because
there is no disposable Windows machine and no non-publishing update channel. The
only candidate artifact is also version `0.1.0`, so it cannot be an update target.

Implementation details confirmed in code: the sidecar calls `updater.check` and
then immediately `updater.download`; the user only triggers `install`; the
`on_before_exit` hook stops the sidecar with a 12 s budget before the NSIS
installer runs; and **no rollback mechanism exists**. The full plan and runbook are
in `docs/testing/updater-e2e.md`. Issue #2 stays open.

## Phase 4.1 (29 November 2026): staging harness and automated failure matrix

Phase 4.1 built the non-publishing update channel that Phase 4 lacked, so the
failure modes can be exercised repeatedly without a release of any kind.

- **Staging build.** `scripts/updater-staging/tauri.updater-test.conf.json` is a
  `--config` override that changes the app `identifier`, points the updater at
  `http://127.0.0.1:8787/latest.json`, and keeps the **production public key**.
  It never signs anything and never touches production data.
- **Config guard.** `scripts/check-release-config.mjs` pins the production
  identifier/endpoint/pubkey and fails if the staging override could reach a
  release (workflow `--config` path, `TAURI_CONFIG`, loopback host, or a platform
  config that sets `plugins.updater`). 19 unit cases; VERIFIED on the repo.
- **Failure matrix.** `scripts/updater-matrix.mjs` runs the loopback harness plus
  `verify-updater-signature.mjs` through 15 outcomes against the real CI-signed
  Smoke Run B artifact: **15/15 VERIFIED**. Positive row accepted; corrupt byte,
  wrong key ID, manifest signature/URL/version mismatch, 404/500, invalid JSON,
  truncation and disconnect all rejected/failed safely.
- **Data-safety guard.** `scripts/check-data-safety.mjs` scans application code
  and fails on any destructive filesystem call near user data or in the
  update/lifecycle modules: STATICALLY VERIFIED, 0 findings in 2,005 files.

What this proves: the harness reproduces every transport and integrity failure
mode, and the verification algorithm rejects each bad payload. What it does
**not** prove: the running app detecting, downloading, installing and restarting.
That still needs a disposable Windows machine and a signed `0.1.1` candidate.

| Check                                   | Result                            |
| --------------------------------------- | --------------------------------- |
| Config guard (unit)                     | AUTOMATED TEST PASSED (19/19)     |
| Harness server (unit)                   | AUTOMATED TEST PASSED (16/16)     |
| Matrix (unit, incl. wrong-key negative) | AUTOMATED TEST PASSED (3/3)       |
| Data-safety (unit)                      | AUTOMATED TEST PASSED (9/9)       |
| Matrix against real CI artifact         | VERIFIED (15/15)                  |
| Data-safety scan on permissions repo    | STATICALLY VERIFIED (2,005 files) |
| App-level install / restart / preserve  | BLOCKED (no disposable machine)   |

Details: `docs/testing/updater-staging.md`, `docs/testing/updater-failure-matrix.md`.
