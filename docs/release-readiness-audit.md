# Release-readiness audit — Sphinx Launcher

- **Date:** 28 November 2026 (live re-verification: 18 December 2026, §10)
- **Repository:** `rakamhndra/sphinx`
- **Branch / commit:** `sphinx/main` @ `6528c80dfc8c10c8e980e69fa118a836e5d9e2be`
  (Phase 5 snapshot: `a81c1ad936363fb6794bf2ee777c2de336f117e1`; Phase 3
  snapshot: `7e911a7b174179930c388970cc73407a79765936`)
- **Auditor:** automated agent. Phase 3 verified the first real
  `workflow_dispatch` signing run (Smoke Run A). **Phase 3.1** verifies the
  owner's environment hardening and the second run (Smoke Run B), in which the
  approval gate engaged and the repository-level secret was already removed. The
  owner performed the push, environment changes, secret deletion and approvals;
  this revision independently re-verifies each run, artifact and setting.
  **Phase 5** (§10) re-verifies live protection, secret scopes and CI runs on
  18 December 2026, including the published `v0.1.1` release (B2 resolved).
- **Scope:** updater signing key, Windows build/release workflow, `v0.1.0` and
  `v0.1.1` artifacts, installer payload, updater code path, security and recovery,
  non-publishing CI signing proof, signing-environment protection and
  environment-only secret isolation.
- **Explicitly out of scope / not performed:** creating tags, publishing
  releases, replacing assets, reading or changing secret values, changing the
  environment or branch protection, running a clean-VM install, or running the
  `0.1.0 → next` update end to end.

This document separates **verified** facts (reproducible from the evidence
below) from **asserted** facts (statements that can only be confirmed by the
repository owner or an authenticated CI run). The final sign-off list is in
[§7](#7-sign-off-checklist).

---

## 1. Verdict summary

| Area                                           | Status                              | Basis                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Updater key identity and passwordless behavior | **Verified**                        | Signature produced with an empty password, wrong password rejected, `.sig` cryptographically verified against the committed public key                                                                                                                                                                                                                                                                                                                         |
| `v0.1.0` release integrity                     | **Verified (historical)**           | Installer, `latest.json`, `.sig` and `SHA256SUMS` all match and verify                                                                                                                                                                                                                                                                                                                                                                                         |
| `v0.1.1` release integrity                     | **Verified (CI-published)**         | Installer 61,807,454 B (SHA-256 `e33317aa6ca5c407b134939e50665f87cd28516ab35c3c44199f1a7b286d64a3`), `.sig` 448 B, `latest.json` 720 B (SHA-256 `23e64a8686614139f31ad09f8534b8f8d72f8ba27cf8b1e5c793224db419bf9b`), `SHA256SUMS` 180 B verified; `ok: true`, key ID `96C5E41CD0651543`, `version: "0.1.1"`                                                                                                                                                    |
| Installer payload completeness                 | **Verified**                        | Torrent engine, VC++ runtime, Node runtime, ludusavi, sidecar and resources all present                                                                                                                                                                                                                                                                                                                                                                        |
| Release workflow correctness (static)          | **Mostly verified**                 | Reviewed end to end; a few unproven assumptions listed in [§4](#4-findings)                                                                                                                                                                                                                                                                                                                                                                                    |
| Release action maintenance                     | **Migrated**                        | `softprops/action-gh-release` v2 is EOL (Node 20); moved to v3 (Node 24), inputs and used code paths unchanged                                                                                                                                                                                                                                                                                                                                                 |
| Non-publishing CI signing smoke workflow       | **Verified (Runs A, B, #3)**        | Run [46136034410](https://github.com/rakamhndra/sphinx/actions/runs/46136034410), gated Run [46140835609](https://github.com/rakamhndra/sphinx/actions/runs/46140835609) and Run [#3 `50218397679`](https://github.com/rakamhndra/sphinx/actions/runs/50218397679) on `a81c1ad93` (18 December 2026; evidence artifact `17194221076` expires `2026-12-21T04:09:13Z`) all built and signed the real installer; Runs A and B re-verify locally (§2.7, §2.8, §10) |
| Updater signature verifier                     | **Verified locally**                | `scripts/verify-updater-signature.mjs` passes the published `v0.1.0` and `v0.1.1` assets and both fresh CI-signed installers                                                                                                                                                                                                                                                                                                                                   |
| GitHub Actions secret scope                    | **Verified — environment only**     | `release-signing` has `TAURI_SIGNING_PRIVATE_KEY`; the repository-level secret of the same name was **removed** before Run B, leaving the environment scope as the only source (values unreadable)                                                                                                                                                                                                                                                             |
| Signing environment protection                 | **Active — gate proven**            | `release-signing` now has `required_reviewers` (`rakamhndra`, self-review allowed) plus the `sphinx/main` + `v*` policy; Run B waited ~38 min in `waiting` before approval (B5 resolved)                                                                                                                                                                                                                                                                       |
| Environment-only secret isolation              | **Verified (Smoke Run B)**          | With the repository secret gone, Run B still signed and verified (`ok: true`, key ID `96C5E41CD0651543`), so the environment secret alone is sufficient (B1 resolved)                                                                                                                                                                                                                                                                                          |
| CI-built signed release                        | **Verified — published (`v0.1.1`)** | `Tauri Release` run [50235951292](https://github.com/rakamhndra/sphinx/actions/runs/50235951292) completed `build`, `draft` and `publish` on tag `v0.1.1` (owner approved `release-signing`; Authenticode skipped); published assets verify `ok: true` with key ID `96C5E41CD0651543` (§10)                                                                                                                                                                    |
| Clean-machine install / SmartScreen / SAC      | **BLOCKED (Phase 4)**               | No disposable Windows VM/Sandbox and no admin rights on the only host; the host already has Sphinx user data. See `docs/testing/clean-machine-installation.md`                                                                                                                                                                                                                                                                                                 |
| `0.1.0 → 0.1.1` updater end to end (issue #2)  | **BLOCKED (Phase 4)**               | No disposable Windows machine; the published `v0.1.1` candidate now exists but the real upgrade has not run. Staging harness + 15/15 failure matrix are ready. See `docs/testing/updater-e2e.md`                                                                                                                                                                                                                                                               |
| Authenticode signing                           | **Not configured**                  | No certificate; installer is unsigned by design (skipped in `v0.1.1`)                                                                                                                                                                                                                                                                                                                                                                                          |

**Bottom line:** protected, environment-only signing is proven, and **B2 is
resolved (18 December 2026)**: `Tauri Release` run
[50235951292](https://github.com/rakamhndra/sphinx/actions/runs/50235951292)
built, drafted and published `v0.1.1` from tag `v0.1.1` on
`6528c80dfc8c10c8e980e69fa118a836e5d9e2be` after the owner approved the
`release-signing` environment (Authenticode skipped). The published installer
(61,807,454 B), `.sig` (448 B), `latest.json` (720 B) and `SHA256SUMS` (180 B)
verify with `ok: true`, key ID `96C5E41CD0651543`, and `releases/latest` resolves
to `v0.1.1`. Only **B3** (clean-machine install) and **B4** (`0.1.0 → 0.1.1`
updater end to end, issue #2) remain open/blocked; M3/M4/M6/M7 remain deferred.
`sphinx/main` is protected by active ruleset `29865441` (pull request, linear
history, required checks, no bypass actors) and `v*` tags by active ruleset
`29865537` (no deletion or non-fast-forward); see §10.

---

## 2. Evidence

### 2.1 Repository and CI state

| Check                                                                                             | Result                                                                                                                                   |
| ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| HEAD                                                                                              | `a81c1ad936363fb6794bf2ee777c2de336f117e1` on `sphinx/main` (18 December 2026; Phase 3 snapshot `7e911a7b1`)                             |
| Working tree                                                                                      | Clean apart from the five untracked local `v0.1.0` release artifacts, left untouched                                                     |
| `Lint` run [50209527764](https://github.com/rakamhndra/sphinx/actions/runs/50209527764)           | success — `lint`, `rust (ubuntu-latest)`, `rust (windows-latest)`, `js-windows`                                                          |
| `Text Integrity` run [50209527766](https://github.com/rakamhndra/sphinx/actions/runs/50209527766) | success                                                                                                                                  |
| `Tauri Release` run [45978830327](https://github.com/rakamhndra/sphinx/actions/runs/45978830327)  | failure at `Build the bundle`; `Draft the release` and `Publish the release` skipped (historical: the only release run, on tag `v0.1.0`) |
| Release run failure annotation                                                                    | `Command "yarn tauri build" failed with exit code 1`                                                                                     |
| Release run commit                                                                                | `e4239c55` (tag `v0.1.0`); predates the signing preflight                                                                                |
| Lockfiles tracked                                                                                 | `yarn.lock` and `src-tauri/Cargo.lock` both tracked                                                                                      |
| CI Node pin                                                                                       | `22.21.0` (exists; LTS _Jod_, released 2025-10-20)                                                                                       |

### 2.2 Updater key

The private key is at `%USERPROFILE%\.sphinx-updater\sphinx-updater.key`
(348 bytes) with `sphinx-updater.key.pub` (152 bytes). Its contents were never
printed.

| Check                                                                                         | Result                                                                                                                    |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `plugins.updater.pubkey` vs `sphinx-updater.key.pub`                                          | **exact match**                                                                                                           |
| Public-key ID (reversed byte display)                                                         | `96C5E41CD0651543`                                                                                                        |
| Public-key blob                                                                               | `Ed` (Ed25519), 42-byte blob, 10-byte prefix + 32-byte key                                                                |
| Signing with **no** password variable                                                         | success, exit 0, “assuming an empty password”                                                                             |
| Signing with `TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""` (what GitHub passes for an unset secret) | success, exit 0                                                                                                           |
| Signing with a wrong password                                                                 | fails, exit 1, `Wrong password for that key`                                                                              |
| Signature verification vs committed public key                                                | `signature_ok = true`, `global_signature_ok = true` (Ed25519 over BLAKE2b-512 prehash, as Tauri's `minisign-verify` does) |
| Key file ACL                                                                                  | `SYSTEM`, `Administrators`, and the current user account only                                                             |
| Private key in git or working tree                                                            | not found (the only history hit for the path is the documentation text)                                                   |

> Tauri's CLI has no `verify` subcommand. Verification was done with a local
> Node script using `node:crypto` Ed25519 + BLAKE2b-512, following the algorithm
> in `minisign-verify`. The library also **ignores** the trusted comment's
> `file:` field, which is why renaming the installer (see §3.1) does not break
> verification.

### 2.3 `v0.1.0` release integrity

Assets (from the GitHub API): `latest.json` (720 B), `SHA256SUMS` (180 B),
`sphinx-launcher_0.1.0_x64-setup.exe` (63,244,484 B) and its `.sig` (448 B).

| Check                           | Result                                                                                                            |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Installer SHA-256               | `380B4706973A4644D8114A4E166E03E985C4A2862116031985A0FD0E1379B751` — matches `SHA256SUMS` **and** the local build |
| `latest.json` SHA-256           | `535AFD4C34960B876DD4DDA410906B8C66FC9F3F4FDC5AABC419A86D4EE08EA4` — matches `SHA256SUMS`                         |
| `.sig` SHA-256                  | `06004BC0008640C00B3475AFEA4F1317E14332172F712B2CBD2CD8C7C46256A1` — identical to the local `.sig`                |
| `latest.json` `signature` field | byte-identical to the `.sig` content (not a path)                                                                 |
| `latest.json` `version`         | `0.1.0`                                                                                                           |
| `latest.json` URL               | `…/releases/download/v0.1.0/sphinx-launcher_0.1.0_x64-setup.exe` — matches the real asset name                    |
| Signature key ID in `.sig`      | `96C5E41CD0651543` (same key)                                                                                     |
| Release state                   | not draft, not prerelease                                                                                         |
| Live `latest.json` endpoint     | HTTP 200, `version = 0.1.0`                                                                                       |
| Live installer URL in manifest  | HTTP 200, `content-length = 63,244,484`                                                                           |

### 2.4 Installer payload

Extracted and inspected with 7-Zip (NSIS 3, LZMA, 9,863 entries).

| Item                                                                                            | Present | Size (bytes)                           |
| ----------------------------------------------------------------------------------------------- | ------- | -------------------------------------- |
| `sphinx-launcher.exe`                                                                           | yes     | 14,466,048                             |
| `node.exe` (externalBin)                                                                        | yes     | 93,915,464                             |
| `ludusavi/ludusavi.exe` + `config.yaml`                                                         | yes     | 29,811,712                             |
| `hydra-native/hydra-native.node`                                                                | yes     | 10,252,800                             |
| `hydra-native/hydra_torrent_bridge.dll`                                                         | yes     | 11,809,280                             |
| VC++ runtime DLLs (`msvcp140*`, `vcruntime140*`, `concrt140`, `vccorlib140`)                    | yes     | —                                      |
| `hydra-native/THIRD_PARTY_NOTICES.txt`, `torrent-dependencies.json`                             | yes     | —                                      |
| `sidecar/index.mjs` + `sidecar/node_modules/**`                                                 | yes     | 9,833 files, 97,168,520 B uncompressed |
| `tray-icon.png`, `tray-icon-dark.png`, `icon.png`, `achievement.wav`, `linux-game-capture.html` | yes     | —                                      |
| `uninstall.exe`                                                                                 | yes     | —                                      |

| Hygiene check                                          | Result                                                                      |
| ------------------------------------------------------ | --------------------------------------------------------------------------- |
| `.env`, `.pdb`, `.key`, `.pem`, credential/token files | none found in the payload                                                   |
| Source map shipped                                     | `sidecar/index.mjs.map` (11,592,431 B)                                      |
| Non-empty secret inlined by the sidecar build          | none (`import.meta.env` object contains only public URLs and empty strings) |

### 2.5 Version and toolchain consistency

| Source                                         | Value                                                |
| ---------------------------------------------- | ---------------------------------------------------- |
| `package.json`                                 | `0.1.0`                                              |
| `src-tauri/Cargo.toml`                         | `0.1.0`                                              |
| `src-tauri/tauri.conf.json`                    | `0.1.0`                                              |
| `node scripts/bump-version.mjs --check v0.1.0` | all three sources agree                              |
| Yarn                                           | `1.22.22` (pinned in `packageManager` + `yarn.lock`) |
| Tauri CLI                                      | `2.12.4`                                             |
| CI Node                                        | `22.21.0`                                            |
| Node inside the published 0.1.0 installer      | **`24.22.1`**                                        |

### 2.6 Phase 2: non-publishing signing proof

A manual workflow and a verifier were added so the owner can prove CI signing
without a tag:

| Item                                        | Evidence                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `.github/workflows/tauri-signing-smoke.yml` | `workflow_dispatch`; repository/ref guards (`sphinx/main` only); `environment: release-signing` (required reviewer + `sphinx/main`/`v*` policy, gate proven in Run B §2.8); Windows runner; `permissions: contents: read`; real `yarn tauri build`; only `TAURI_SIGNING_PRIVATE_KEY`; evidence-only artifact (3-day retention) |
| `scripts/verify-updater-signature.mjs`      | Mirrors `tauri-plugin-updater`: key ID, Ed25519 over the BLAKE2b-512 prehash (legacy raw bytes allowed), global signature over signature + trusted comment, manifest consistency                                                                                                                                               |
| `scripts/verify-updater-signature.test.mjs` | 18 tests: prehashed and legacy paths, tampered file, wrong key, wrong key ID, tampered trusted comment, manifest URL/signature/version mismatch                                                                                                                                                                                |
| Published `v0.1.0` run                      | `ok: true`, `signature_ok: true`, `global_signature_ok: true`, `manifest.ok: true`, key ID `96C5E41CD0651543`                                                                                                                                                                                                                  |
| GitHub Actions run (Smoke Run A)            | **run 46136034410, success** — real build + sign on `windows-latest`, `ok: true`, key ID `96C5E41CD0651543` (evidence in §2.7)                                                                                                                                                                                                 |

Both signing jobs run in the `release-signing` GitHub Environment, so a smoke run
and a tag build stop for a required reviewer before any checkout, install,
build or signing step executes. At the time of Smoke Run A the reviewer rule
was not yet added (§2.7, blocker B5); the environment now has a required
reviewer, the `sphinx/main` and `v*` policy, and administrator bypass disabled
(`can_admins_bypass: false`), and Run B proved the gate (§2.8). See
`docs/release.md` §12.

The verifier reads the public key from `src-tauri/tauri.conf.json` by default and
never reads `TAURI_SIGNING_PRIVATE_KEY`. The workflow uploads only five files
(installer, `.sig`, `latest.json`, `SHA256SUMS`, verification JSON) and fails
before uploading if anything else appears in the evidence directory.

### 2.7 Phase 3: the first real CI signing run (Smoke Run A)

The owner pushed `7e911a7b1` to `sphinx/main`, created `release-signing`, added
the environment secret and ran the smoke workflow once. This section is the
**read-only** re-verification of that run.

| Field             | Value                                                                                                                        |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Workflow          | `Tauri Signing Smoke` (`workflow_dispatch`)                                                                                  |
| Run ID / URL      | `46136034410` — <https://github.com/rakamhndra/sphinx/actions/runs/46136034410>                                              |
| Commit SHA        | `7e911a7b174179930c388970cc73407a79765936`                                                                                   |
| Event / branch    | `workflow_dispatch` / `sphinx/main`                                                                                          |
| Result / duration | `success` / 15m14s (10:37:10Z → 10:52:24Z)                                                                                   |
| Job               | `Build and sign (no publish)` — every step succeeded through signing, manifest and upload                                    |
| Runner            | `windows-latest`; Node `v22.21.0`; Rust `stable`                                                                             |
| Installer         | `sphinx-launcher_0.1.0_x64-setup.exe`, **61,810,811** bytes                                                                  |
| Installer SHA-256 | `2cee531415aafaf3e1a1bbfede03a7e51c8fdf1009542bcea1dde75c84f59630`                                                           |
| Artifact          | `signing-smoke-evidence` — exactly five files: installer, `.sig`, `latest.json`, `SHA256SUMS`, `signature-verification.json` |
| Signature         | `signature_ok: true`, `global_signature_ok: true`, `algorithm: blake2b512-prehashed`, `ok: true`                             |
| Key ID            | `96C5E41CD0651543` (matches the committed public key)                                                                        |

The evidence artifact was downloaded again in this phase and independently
re-verified with `scripts/verify-updater-signature.mjs` (not just re-read from the
workflow's own JSON): `key_id_ok`, `signature_ok`, `global_signature_ok` and
`manifest.ok` are all `true`, with key ID `96C5E41CD0651543`. Every downloaded
file is byte-identical to the workflow's copy (SHA-256 match).

**It is a different artifact from the published 0.1.0.** The CI build is
61,810,811 bytes and bundles `node.exe` **v22.21.0** (SHA-256
`47cd67453da180a39cdf5daedb89862667b8e627e60c116607874633450cd30d`); the public
`v0.1.0` asset is 63,244,484 bytes and bundles v24.22.1. The CI-signed installer
was extracted and inspected: it contains `sphinx-launcher.exe` (14,489,600 B),
`node.exe`, `hydra-native\hydra_torrent_bridge.dll` (11,809,280 B) with its VC++
runtime (`msvcp140*`, `vccorlib140`, `concrt140`, `vcruntime140*`),
`ludusavi\ludusavi.exe` + `config.yaml`, `sidecar\index.mjs` (+ `node_modules`,
`.map`) and the app resources. This is a **real build**, not a placeholder.

**The approval gate did not fire.** The environment records only a
`branch_policy` rule — no `required_reviewers` — and `can_admins_bypass: true`.
There was no pending deployment and the logs contain no "Review pending
deployments" text: the run went straight from `waiting` to `queued` on the branch
policy and built immediately. So Smoke Run A proves "CI can build and sign", but
it does **not** yet prove the human approval gate. That is blocker B5.

**Secret source is not isolated.** The runtime scopes contain _both_ an
environment secret and a repository secret named `TAURI_SIGNING_PRIVATE_KEY`. An
environment secret takes precedence, so the run almost certainly used the
environment copy, but this cannot be proven while the repository copy exists.
Smoke Run B (after the owner deletes the repository secret) is what proves the
environment-scoped secret is sufficient on its own.

**No secret leakage.** The run log shows `TAURI_SIGNING_PRIVATE_KEY: ***` on the
two steps that receive it, an empty `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, no
long base64 blobs anywhere, and no key material in the artifact (which is the
allowlisted five-file evidence set only).

### 2.8 Phase 3.1: gated, environment-only signing (Smoke Run B)

Between Phase 3 and this run the owner made two changes, both verified through the
API:

| Change                    | Evidence                                                                                                                                   |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Required reviewer added   | `release-signing.protection_rules` now includes `required_reviewers`; reviewer `rakamhndra` (id `182520473`), `prevent_self_review: false` |
| Repository secret removed | `actions/secrets` lists only `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` — no `TAURI_SIGNING_PRIVATE_KEY`                                |
| Environment secret kept   | `release-signing/secrets` still lists `TAURI_SIGNING_PRIVATE_KEY`                                                                          |
| Deployment policy kept    | custom branch `sphinx/main` + tag `v*`                                                                                                     |

The repository secret was confirmed absent **before** Run B was triggered, so the
only possible key source during the run was the `release-signing` environment
secret. `tauri-signing-smoke.yml` was dispatched on `sphinx/main` at `7e911a7b1`.

| Field                      | Value                                                                                                                                                            |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Run ID / URL               | `46140835609` — <https://github.com/rakamhndra/sphinx/actions/runs/46140835609>                                                                                  |
| Commit SHA                 | `7e911a7b174179930c388970cc73407a79765936`                                                                                                                       |
| **Gate behaviour**         | Deployment `8128805177`: `waiting` 11:38:35Z → `queued` 12:16:45Z → `in_progress` 12:16:48Z → `success` 12:32:23Z                                                |
| **Time awaiting approval** | **~38 minutes** (11:38:35Z → 12:16:45Z), with `pending_deployments` reporting the run and the job in `waiting`                                                   |
| Result / duration          | `success` / 53m52s wall-clock (includes the 38-minute approval wait)                                                                                             |
| Runner / Node / Rust       | `windows-latest`; Node `v22.21.0`; Rust `stable`                                                                                                                 |
| Installer                  | `sphinx-launcher_0.1.0_x64-setup.exe`, **61,811,503** bytes                                                                                                      |
| Installer SHA-256          | `e00e6fe6d9539d628d605c524bce65d3a5cd092ae7332a8bb279a2ed7e2e0802`                                                                                               |
| Artifact                   | `signing-smoke-evidence` — exactly five files, 61,813,288 bytes, expires 2026-12-01 (expired; Run #3 artifact `17194221076` expires `2026-12-21T04:09:13Z`, §10) |
| Signature                  | `signature_ok: true`, `global_signature_ok: true`, `algorithm: blake2b512-prehashed`, `ok: true`                                                                 |
| Key ID                     | `96C5E41CD0651543` (unchanged)                                                                                                                                   |

Unlike Run A, Run B **did not execute any step before approval**: the job stayed
`waiting`, then the whole 18-step pipeline ran only after the deployment moved to
`queued`. Every step — including `Build and sign the Windows bundle` and `Verify
the signature and the manifest` — succeeded.

The artifact was downloaded again and re-verified independently with
`scripts/verify-updater-signature.mjs`: `key_id_ok`, `signature_ok`,
`global_signature_ok` and `manifest.ok` are all `true` against the committed
public key. The payload was extracted: `node.exe` is v22.21.0 (SHA-256
`47cd6745...d30d`), with `sphinx-launcher.exe`, `hydra-native\hydra_torrent_bridge.dll`,
the VC++ runtime, `ludusavi`, `sidecar` and the app resources present.

**Isolation conclusion:** with no repository secret in existence, a successful
signature can only have come from the `release-signing` environment secret.
Environment-only signing is therefore proven, and the key ID is unchanged.

---

## 3. Workflow review (`.github/workflows/tauri-release.yml`)

### 3.1 Structure

- Tag-only trigger (`v*`); `permissions: {}` at the top level.
- `build` job: runs in the `release-signing` environment (required reviewer plus
  `sphinx/main`/`v*` policy; gate proven in Run B §2.8, blocker B5 resolved), so
  a tag build waits for approval before any step; `contents: read`; version
  preflight; install deps (`--ignore-scripts`); download ludusavi; build renderer
  - sidecar + `stage:sidecar-deps`; stage Node; build native addon; check torrent
    resources; optional Authenticode config; `tauri-action` build-only; upload
    `nsis/*.exe(.sig)`.
- `draft` job: `contents: write`; no signing secret; rename the installer to
  `sphinx-launcher_<version>_x64-setup.exe`; generate `latest.json` +
  `SHA256SUMS`; create a **draft** release.
- `publish` job: `contents: write`; no signing secret; re-invokes the same
  action (v3) to finalize (un-draft) the release.

The signing secret is scoped to the `build` job only, and that job has no
release permission. The two `contents: write` jobs (`draft`, `publish`) never
receive it, so approval to sign and permission to publish stay separate. A draft
is never visible under `releases/latest`, so the updater cannot see a
half-uploaded release.

### 3.2 Static checks that passed

- Version preflight runs **before** the ~15-minute build.
- The signing preflight fails fast, naming the secret and the doc section.
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` is now
  `${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD || '' }}`, so Tauri always
  receives an explicit empty string for this passwordless key.
- All actions in the two signing workflows are pinned to immutable commit SHAs
  with the version in a trailing comment, matching `torrent-bridge-prebuilt.yml`:
  `actions/checkout@11d5960…` (v4.4.0), `actions/setup-node@49933ea…` (v4.4.0),
  `actions/upload-artifact@ea165f8…` (v4.6.2),
  `actions/download-artifact@d3f86a1…` (v4.3.0),
  `softprops/action-gh-release@8a0cd651…` (v3.0.4) and
  `tauri-apps/tauri-action@1deb371…` (v1.0.0). `dtolnay/rust-toolchain@stable`
  is intentionally **not** pinned: the ref after `@` selects the toolchain, so a
  commit pin would change which toolchain is installed.
- Both signing jobs declare `environment: release-signing`. The environment has
  a required reviewer (`rakamhndra`), the `sphinx/main` and `v*` deployment
  policy, and administrator bypass disabled (`can_admins_bypass: false`); the
  approval gate is proven in Run B (§2.8). Each job keeps its own
  `github.repository` and `github.ref` guards as well.
- The signing secret is only ever passed through step `env:`, never echoed and
  never placed on a command line; `actions/setup-node`'s yarn cache stores
  dependencies, not secrets; the smoke artifact is an explicit five-file
  allowlist with a short retention.
- The draft-job rename handles the space in `Sphinx Launcher_…`, and the
  updater ignores the signature's `file:` field, so the rename is safe.
- `softprops/action-gh-release@v3` keeps the existing release name and body on
  update (`name = input_name || existing.name || tag`;
  `body = input_body || existing.body`) and finalizes the draft. The `publish`
  job therefore does not clobber the notes or name, and it now sets
  `make_latest: true` so `releases/latest/download/latest.json` resolves to the
  new release instead of relying on the API default. v2.6.2 is the final v2
  release, is no longer maintained, and runs on the Node 20 runtime GitHub
  deprecated; v3 runs on Node 24. The input set and the `uploadOrUpdate` /
  `finalizeRelease` code paths this workflow uses are unchanged between the two
  versions. The live publish behaviour is now validated by the `v0.1.1` tag run
  (`50235951292`), which completed `draft` and `publish` (§10.1).
- `latest.json` embeds the verbatim `.sig` content, and `SHA256SUMS` is
  generated from the renamed files, so names and URLs stay consistent.
- `actions/setup-node` uses `cache: yarn` with a tracked `yarn.lock`;
  `corepack enable` honours the pinned `packageManager`.

### 3.3 Unproven assumptions

1. **The secret is present, in the environment scope.** The preflight checks
   non-emptiness only, and a secret value cannot be read back. Names _are_
   confirmed: `release-signing` has a `TAURI_SIGNING_PRIVATE_KEY` environment
   secret, the repository-level secret of the same name is gone, and Run B signed
   with it (§2.8). The environment now has a required reviewer (§2.8).
2. **`signtool.exe` is on `PATH`.** The Authenticode step calls it without a
   full path. It is skipped while no certificate secret exists, so this has
   never been exercised.
3. **The action pins resolve.** Every action in both signing workflows is now
   pinned to the commit that `v4`/`v3`/`v1` pointed to at audit time
   (`actions/checkout@11d5960…`, `actions/setup-node@49933ea…`,
   `actions/upload-artifact@ea165f8…`, `actions/download-artifact@d3f86a1…`,
   `softprops/action-gh-release@8a0cd651…` v3.0.4,
   `tauri-apps/tauri-action@1deb371…` v1.0.0), following the existing pattern in
   `torrent-bridge-prebuilt.yml`. The pins were resolved through the GitHub API,
   and the `actions/checkout`, `actions/setup-node` and `actions/upload-artifact`
   pins have since **executed successfully** in Smoke Run A (§2.7). The
   `tauri-apps/tauri-action`, `softprops/action-gh-release` and
   `actions/download-artifact` pins are exercised by the release workflow; the
   `v0.1.1` run (`50235951292`) completed `build`, `draft` and `publish` with them
   (§10.1).
4. **`dtolnay/rust-toolchain@stable`** tracks the latest stable Rust rather than
   a repository-pinned version, so a future Rust release can change the build
   without any repository change.
5. **Workflow YAML is only validated at run time.** CI has no `actionlint`
   (or equivalent) job.

---

## 4. Findings

Severity reflects release impact, not exploitability alone.

### Blockers (must be cleared before calling this a release candidate)

| #   | Finding                                               | Why it blocks                                                                                                                                                                                                                                                                               | How to clear                                                                             |
| --- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| B1  | ~~Environment-scoped secret not proven sufficient~~   | **Resolved in Phase 3.1.** The repository-level secret was deleted before Run B, and Run B signed successfully — so the environment secret is the proven source (§2.8).                                                                                                                     | Done                                                                                     |
| B2  | ~~No CI-published signed release has ever succeeded~~ | **Resolved (18 Dec 2026).** `Tauri Release` run [50235951292](https://github.com/rakamhndra/sphinx/actions/runs/50235951292) completed `build`, `draft` and `publish` on tag `v0.1.1`; the published `.sig`, `latest.json` and `SHA256SUMS` verify (`ok: true`, key ID `96C5E41CD0651543`). | Done                                                                                     |
| B3  | Clean-machine install not tested                      | SmartScreen and Windows 11 Smart App Control can hard-block an unsigned installer; the PRD makes this a decision gate.                                                                                                                                                                      | Run the §8 plan on clean Windows 10 + 11 VMs, Defender at defaults                       |
| B4  | `0.1.0 → 0.1.1` update never run (issue #2)           | The updater contract (download, install, sidecar shutdown, resume data) is untested.                                                                                                                                                                                                        | Run the upgrade against the published `v0.1.1` and follow `docs/updater-verification.md` |
| B5  | ~~Signing environment has no required reviewer~~      | **Resolved in Phase 3.1.** `required_reviewers` was added (`rakamhndra`); Run B stayed `waiting` ~38 min and only ran after approval (§2.8). Administrator bypass is disabled (`can_admins_bypass: false`).                                                                                 | Done                                                                                     |

### Medium

| #   | Finding                                                                         | Impact                                                                                                                                                  | Suggestion                                                                              |
| --- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| M1  | The published 0.1.0 was not built by the pinned toolchain                       | The shipped runtime differs from what CI tests; reproducibility is not established                                                                      | Let CI own the next release; record the built runtime in release notes                  |
| M2  | Installer and binaries are unsigned                                             | SmartScreen warning on download; possible Smart App Control block                                                                                       | Documented; buy/configure Authenticode when it becomes a gate (§6 of `docs/release.md`) |
| M3  | `sidecar/index.mjs.map` (11.6 MB) and full package sources ship                 | Larger installer; exposes source (already open under Apache-2.0)                                                                                        | Exclude `*.map` from `bundle.resources` if size matters                                 |
| M4  | `stage-sidecar-deps.mjs` copies whole packages                                  | `classic-level` ships `binding.cc`, `binding.gyp` and `deps/leveldb` C++ sources, plus prebuilds for every platform; ~97 MB uncompressed sidecar        | Copy only runtime files (allowlist)                                                     |
| M5  | Google OAuth client secret is embedded in `sphinx-launcher.exe`                 | Anyone can extract it                                                                                                                                   | Inherent to installed-app OAuth; keep scopes minimal and note it in the security docs   |
| M6  | Signing jobs are SHA-pinned; other workflows still float, Rust is `@stable`     | Residual supply-chain drift in non-signing workflows and the Rust toolchain (checkout/setup-node/upload-artifact pins are now exercised by Smoke Run A) | Pin the remaining actions; consider a Rust toolchain file                               |
| M7  | No CI YAML linting                                                              | A syntax error is only found on a tag                                                                                                                   | Add `actionlint` to `lint.yml`                                                          |
| M8  | ~~Smoke Run A proved CI signing but not the approval gate or secret isolation~~ | **Resolved in Phase 3.1** — reviewer added and repository secret deleted; Run B was gated (~38 min) and signed with the environment secret only (§2.8)  | Done (kept for history)                                                                 |

Deferred to post-`v0.1.1` under the PRD's minimal-change rule (accepted for the
first CI-published release): M3 (source map in the bundle), M4 (whole package
sources in `node_modules`), M6 (remaining action pins / Rust toolchain pin) and
M7 (`actionlint` in CI). Changing the bundle payload or CI workflows before the
release would require re-running clean-machine validation for no security gain.
`scripts/check-release-config.mjs` and `scripts/check-data-safety.mjs` are
exercised through `scripts/*.test.mjs` (run by `yarn test` on Linux and by the
`scripts/*.test.mjs` glob in `js-windows`), not as explicit steps in
`tauri-release.yml`.

### Low

| #   | Finding                                                                     | Note                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | `SHA256SUMS` covers the installer and `latest.json`, not the `.sig`         | `.sig` is content-addressed by `latest.json`; optional                                                                                                                                                                                                                                                                                                                                                                                                     |
| L2  | `latest.json` `pub_date` uses runner wall-clock                             | Informational only                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| L3  | Installer `CompanyName` is empty                                            | `publisher` is set in config; cosmetic                                                                                                                                                                                                                                                                                                                                                                                                                     |
| L4  | `webviewInstallMode: downloadBootstrapper` needs internet                   | Offline clean-machine install fails; expected for NSIS                                                                                                                                                                                                                                                                                                                                                                                                     |
| L5  | ~~`sphinx/main` is **not** protected in effect~~ **Resolved (18 Dec 2026)** | Repository ruleset `29865441` is **active** on `refs/heads/sphinx/main` with deletion, non-fast-forward, required linear history, pull request and required checks (`lint`, `rust (ubuntu-latest)`, `rust (windows-latest)`, `js-windows`, `text-integrity`); ruleset `29865537` is **active** on `refs/tags/v*` with deletion and non-fast-forward. Both have `bypass_actors: []` (`current_user_can_bypass: never`) and correct ref conditions. See §10. |

---

## 5. Security boundaries (as configured)

- **Updater trust anchor:** the Ed25519 public key baked into
  `plugins.updater.pubkey`. Every update is verified against it; there is no
  revocation list.
- **Secret scope:** the signing secret lives in the `release-signing` environment
  (§12 of `docs/release.md`), and only the two signing jobs declare that
  environment — `tauri-release.yml`'s `build` job and `tauri-signing-smoke.yml`'s
  `sign` job. The `build` job has `contents: read`; only `draft`/`publish` can
  write to releases, and neither receives the key. The repository-level secret
  has been removed, and Run B proved the environment copy alone is sufficient
  (§2.8). The environment has a required reviewer and administrator bypass is
  disabled (`can_admins_bypass: false`).
- **Webview capabilities:** `src-tauri/capabilities/default.json` grants only
  `core:*` events and the four Sphinx IPC commands — no filesystem, shell or
  dialog permission. The renderer reaches the OS only through the sidecar RPC.
- **Command gating:** `src-tauri/build.rs` lists every shell command in the app
  manifest, so unlisted windows are rejected by Tauri core before the command
  body runs.
- **User data:** lives in `%APPDATA%\com.sphinxlauncher.app` (`app_data_dir`),
  separate from the install directory (`%LOCALAPPDATA%\Sphinx Launcher` in
  `currentUser` mode). Tauri’s NSIS uninstaller offers a _Delete app data_
  checkbox that is **unchecked by default**, and passive updates do not pass
  `/DELETEAPPDATA`, so uninstall/reinstall and updates preserve saves and
  settings — to be confirmed on a clean machine.
- **Known limits:** passwordless key (no second factor); the secret is usable by
  any workflow that receives it; the Google client secret ships in the binary;
  the installer is unsigned.
- **Smoke workflow:** `.github/workflows/tauri-signing-smoke.yml` runs in the
  `release-signing` environment, has `contents: read`, creates no tag/release,
  and uploads only an allowlisted five-file evidence directory (3-day retention).
  It is additionally anchored to `sphinx/main` in this repository. Run A (§2.7)
  built and signed immediately because no reviewer was configured; Run B (§2.8)
  stayed in `waiting` for ~38 minutes and only ran after the owner approved, then
  signed with the environment secret alone.

Recovery for a lost or compromised key is in `docs/release.md` §10.

---

## 6. What was _not_ done (and why)

Phase 3.1 created, changed or deleted nothing in the repository settings:

- No tag, release, asset, secret value, or environment setting was created,
  changed or deleted by the agent. Secret _names_ are read-only metadata; secret
  values were never requested, read or printed. The owner added the reviewer and
  deleted the repository secret.
- No push: the local documentation commits remain unpushed; the remote still
  carries `7e911a7b1`.
- No approval: the agent triggered Run B but **did not approve** it; the owner
  approved the pending deployment (recorded in the deployment status timeline).
- No clean-VM install: no Windows Sandbox/VM tooling was available without
  elevation.
- No updater E2E: it needs a second published release.
- No Authenticode: no certificate exists; nothing was stubbed.
- What **was** done: re-verification of Run B (`46140835609`), its artifact,
  the approval timeline, the environment protection rules and the secret scope
  (§2.8).

---

## 7. Sign-off checklist

Before the next public release, in order:

1. ✅ **Done (Phase 3.1).** `release-signing` has a **required reviewer**
   (`rakamhndra`, `prevent_self_review: false`) plus deployment branches/tags
   `sphinx/main` and `v*`, holds the environment secret, and has administrator
   bypass disabled (`can_admins_bypass: false`). Turn on prevent-self-review
   once a second reviewer exists.
2. **Owner** confirms a real offline backup exists and verifies _that backup
   file_ — not the original key — by signing a throwaway file with it and
   checking the key ID is `96C5E41CD0651543` (`docs/release.md` §3). A copy that
   has never signed is an unverified copy.
3. ✅ **Done (Phase 3.1).** The repository-level `TAURI_SIGNING_PRIVATE_KEY` was
   deleted; the environment secret is the only remaining source (§2.8).
4. ✅ **Done (Phase 3.1).** Smoke Run B (`46140835609`) stayed `waiting` ~38 min,
   was approved by the owner, then succeeded with `ok: true` and key ID
   `96C5E41CD0651543`. Environment-only signing is proven (§2.8).
5. ✅ **Done (18 December 2026).** `v0.1.1` was built, drafted and published by
   `Tauri Release` run
   [50235951292](https://github.com/rakamhndra/sphinx/actions/runs/50235951292)
   after owner approval on `release-signing`. The published `.sig`, `latest.json`
   and `SHA256SUMS` verify (`ok: true`, key ID `96C5E41CD0651543`), and
   `releases/latest` resolves to `v0.1.1`. B2 resolved.
6. Run the `docs/release.md` §8 clean-machine plan on Windows 10 and 11 with
   `v0.1.1`.
7. Run the `0.1.0 → 0.1.1` update end to end using the published `v0.1.1`. This
   closes issue #2.
8. ✅ **Done (18 December 2026).** Protect `sphinx/main`: active branch
   ruleset `29865441` (pull request, required linear history, required checks
   `lint` / `rust (ubuntu-latest)` / `rust (windows-latest)` / `js-windows` /
   `text-integrity`, no force-push, no deletion, no bypass actors) and active
   tag ruleset `29865537` for `v*` (no deletion, no non-fast-forward). See §10.

Protected, environment-only signing is **proven** (steps 1, 3, 4), the
CI-published `v0.1.1` release is verified (step 5), and branch protection is
active (step 8). What remains is product validation (steps 6–7): the
clean-machine install (B3) and the `0.1.0 → 0.1.1` updater end to end (B4,
issue #2). M3/M4/M6/M7 remain deferred.

---

## 8. Phase 4 — release-candidate validation attempt (29 November 2026)

Phase 4 audited the release path again and tried to reach the two remaining
product gates. The audit and the live-channel checks passed; the install/upgrade
gates are **BLOCKED** for lack of a disposable Windows machine.

### 8.1 Re-verified live (not inherited from Phase 3)

| Check                                  | Result                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `release-signing` protection           | `required_reviewers` (`rakamhndra`, rule `74346483`, `prevent_self_review: false`) **plus** `branch_policy`; `can_admins_bypass: false` (18 Dec 2026)                                                                                                                                                                                                                     |
| Environment secret scope               | only `TAURI_SIGNING_PRIVATE_KEY` (created 10:26:21Z); repository secrets are only `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`                                                                                                                                                                                                                                             |
| Smoke Run B                            | run `46140835609` `success`, deployment `8128805177` went `waiting` 11:38:35Z → `queued` 12:16:45Z → `success` 12:32:23Z                                                                                                                                                                                                                                                  |
| `sphinx/main` protection               | **Active** — ruleset `29865441` on `refs/heads/sphinx/main`: deletion, non-fast-forward, required linear history, pull request, required checks `lint` / `rust (ubuntu-latest)` / `rust (windows-latest)` / `js-windows` / `text-integrity`, `bypass_actors: []`; tag ruleset `29865537` on `refs/tags/v*`: deletion, non-fast-forward, `bypass_actors: []` (18 Dec 2026) |
| `releases/latest/download/latest.json` | resolves to `v0.1.0`, version `0.1.0`, valid manifest                                                                                                                                                                                                                                                                                                                     |
| Published `v0.1.0` installer           | 63,244,484 B, SHA-256 `380b4706…b751`, matches `SHA256SUMS`, signature `ok`, key ID `96C5E41CD0651543`, bundles `node.exe` v24.22.1                                                                                                                                                                                                                                       |

### 8.2 Pipeline audit results

- The release path is: `v*` tag → `build` (environment-gated, `contents: read`,
  signs) → `draft` (draft release, `contents: write`) → `publish`
  (`make_latest: true`). A non-tag push cannot publish; the workflow has no
  `workflow_dispatch`.
- Version sources (`package.json`, `Cargo.toml`, `tauri.conf.json`) are enforced
  against the tag by `scripts/bump-version.mjs --check`.
- `latest.json` is generated from the final renamed installer, so the SHA-256 and
  signature references are computed from the shipped bytes.
- **Not bit-reproducible:** Smoke Runs A and B built the same commit, yet
  `sphinx-launcher.exe` differs (`81dd5453…` vs `b8e9cab8…`) while every bundled
  asset (`node.exe`, sidecar, DLL, ludusavi, icons) is byte-identical. The trust
  anchor is the signature, not hash equality between runs.
- **Smoke ≠ release binary:** the smoke workflow does not pass
  `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`, which are baked in via `option_env!`;
  cloud saves are compiled out of every smoke artifact. A release candidate must
  come from the release workflow.
- **No candidate newer than 0.1.0:** the smoke workflow derives the version from
  `package.json`, so its artifact is `0.1.0` and cannot serve as an update target.
- **No staging channel:** the endpoint is hard-coded to
  `releases/latest/download/latest.json`; a real E2E needs a version bump plus
  either a test build with an overridden endpoint or a new non-publishing channel.
- Minor: `lint.yml` / `text-integrity.yml` use unpinned action tags while the
  signing workflows are SHA-pinned; `text-integrity.yml` has no explicit
  `permissions:` block.

### 8.3 Outcome

| Gate                                 | Status                        | Reason                                                |
| ------------------------------------ | ----------------------------- | ----------------------------------------------------- |
| Candidate build (CI, non-publishing) | **VERIFIED**                  | Smoke Run B artifact, independently re-verified       |
| Candidate **newer than baseline**    | **BLOCKED**                   | No version bump / non-publishing channel              |
| Clean-machine install                | **BLOCKED**                   | No VM/Sandbox, no admin, host has existing app data   |
| App startup / sidecar / uninstall    | **BLOCKED**                   | Depends on the clean install                          |
| Updater E2E (`0.1.0 → next`)         | **BLOCKED**                   | Depends on the two rows above                         |
| Updater detection + rejection logic  | **VERIFIED (verifier level)** | Live manifest + tampered/mismatched fixtures rejected |
| Data preservation                    | **NOT TESTED**                | No upgrade executed                                   |

See `docs/testing/clean-machine-installation.md` and
`docs/testing/updater-e2e.md` for the environment inventory and the exact runbook.

---

## 9. Phase 4.1 — isolated staging infrastructure (29 November 2026)

Phase 4.1 attacked the parts of the §8 blockers that do **not** need a disposable
machine: the absent non-publishing update channel, and the absence of an
automated data-preservation guard. It added a test-only staging build, a
loopback harness and two automated guards. It published nothing and installed
nothing.

### 9.1 What was added

| Artifact                      | Path                                                                        | Purpose                                                                                        |
| ----------------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Staging override              | `scripts/updater-staging/tauri.updater-test.conf.json`                      | Disposable identifier, loopback endpoint, insecure-transport opt-in, no local signing.         |
| Config guard + tests          | `scripts/check-release-config.mjs` (`.test.mjs`)                            | Pins production; blocks staging leakage through CI or platform config.                         |
| Harness server + tests        | `scripts/updater-test-server.mjs` (`.test.mjs`)                             | Loopback-only server that reproduces every transport/integrity failure mode.                   |
| Failure-matrix runner + tests | `scripts/updater-matrix.mjs` (`.test.mjs`)                                  | Drives server + verifier through 15 outcomes; writes JSON/Markdown evidence.                   |
| Data-safety scanner + tests   | `scripts/check-data-safety.mjs` (`.test.mjs`)                               | Fails if a destructive filesystem call appears near user data or in the update/lifecycle code. |
| Test documentation            | `docs/testing/updater-staging.md`, `docs/testing/updater-failure-matrix.md` | How to build and run the staging harness; the matrix results.                                  |

The design keeps the production trust anchor and never uses the private key: the
staging build keeps the production `pubkey`, sets `createUpdaterArtifacts:
false`, and serves the **already CI-signed** Smoke Run B artifact.

### 9.2 Guard results (automated)

| Check                                       | Command                                             | Result                                         |
| ------------------------------------------- | --------------------------------------------------- | ---------------------------------------------- |
| Production config pinned, staging isolated  | `node scripts/check-release-config.mjs`             | VERIFIED (exit 0)                              |
| Config guard unit cases                     | `node --test scripts/check-release-config.test.mjs` | AUTOMATED TEST PASSED (19/19)                  |
| Harness server, incl. path traversal        | `node --test scripts/updater-test-server.test.mjs`  | AUTOMATED TEST PASSED (16/16)                  |
| Matrix is not vacuous (wrong key fails)     | `node --test scripts/updater-matrix.test.mjs`       | AUTOMATED TEST PASSED (3/3)                    |
| Application code has no destructive FS call | `node scripts/check-data-safety.mjs`                | STATICALLY VERIFIED (0 findings / 2,005 files) |
| Data-safety unit cases                      | `node --test scripts/check-data-safety.test.mjs`    | AUTOMATED TEST PASSED (9/9)                    |

### 9.3 Automated failure matrix

`node scripts/updater-matrix.mjs` ran against the real CI-signed artifact (Smoke
Run B, production public key) with the manifest advertising `0.1.1` over a
`0.1.0` baseline: **15/15 VERIFIED**. Positive (valid signature accepted), and
negatives (corrupt byte, wrong key ID, manifest signature/URL/version mismatch,
404/500, invalid JSON, truncation, disconnect) all behaved as required. Full
table in `docs/testing/updater-failure-matrix.md`.

This closes "no non-publishing update channel": a staging build can now be
pointed at the harness with `--config`, and the harness + verifier observe every
outcome the plugin would. What it does **not** close is running the actual app.

### 9.4 Data preservation

| Evidence                                                                                      | Result                                                                                   |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Static scan: no `remove_dir_all`/`remove_file`/`fs.rm`/… in application code                  | STATICALLY VERIFIED (2,005 files, 0 hits)                                                |
| Tauri NSIS template: uninstaller deletes `%APPDATA%\<id>` only with `/DELETEAPPDATA`/checkbox | STATICALLY VERIFIED (official template)                                                  |
| Updater passes `/UPDATE`, which skips that block                                              | STATICALLY VERIFIED (plugin source)                                                      |
| Staging build identifier differs, so test data is isolated                                    | VERIFIED (config guard)                                                                  |
| Data survives a **real** `0.1.0 → 0.1.1` upgrade                                              | **BLOCKED** (no disposable machine; `v0.1.1` published 18 Dec 2026, upgrade not yet run) |

The regression guard proves this repository adds no code that deletes user data.
It is not an observation of an upgrade, so `DATA PRESERVATION` is **statically**
verified, not observed.

### 9.5 Candidate preparation

A detached worktree (`git worktree add --detach <tmp> HEAD`, no branch, no tag)
bumped the three version sources `0.1.0 → 0.1.1` with `scripts/bump-version.mjs`.
The change is exactly three one-line edits; `bump-version --check 0.1.1` passes.
The bump exposed and fixed a real defect: the writer re-stringified JSON and
expanded inline arrays (which would have failed `prettier --check`); it now
replaces only the version token, with a regression test. `sphinx/main` was not
touched and the candidate is not publishable (no CI signing in this phase).

### 9.6 Phase 4.1 classifications

| Classification               | Status                                                                |
| ---------------------------- | --------------------------------------------------------------------- |
| STAGING INFRASTRUCTURE READY | **Yes**                                                               |
| UPDATER VALIDATION VERIFIED  | **Yes** (harness + verifier level)                                    |
| DATA PRESERVATION VERIFIED   | **No** — STATICALLY VERIFIED only                                     |
| CLEAN INSTALL VERIFIED       | **No** — BLOCKED                                                      |
| PRODUCTION RELEASE READY     | **No** — B3/B4 remain (B2 resolved 18 Dec 2026; M3/M4/M6/M7 deferred) |

Blockers **B3** (clean-machine install) and **B4** (`0.1.0 → 0.1.1` E2E, issue
#2) remain open/blocked. **B2** was resolved on 18 December 2026 by the
CI-published, CI-signed `v0.1.1` release (run `50235951292`). The staging work
removes the _channel_ excuse; the disposable machine remains owner-gated.
M3/M4/M6/M7 remain deferred.

---

## 10. Phase 5 — live re-verification (18 December 2026)

Read-only re-check of the live GitHub state against this document and the
published `v0.1.1` release. Secret names only; no secret value was requested,
read or printed.

| Check                       | Result                                                                                                                                                                                                                                                                                                                         |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Repository / HEAD           | `rakamhndra/sphinx`, default branch `sphinx/main` @ `6528c80dfc8c10c8e980e69fa118a836e5d9e2be` (PR #8 squash-merged; tag `v0.1.1` on this commit)                                                                                                                                                                              |
| Branch ruleset              | `29865441` **active**, `refs/heads/sphinx/main`: deletion, non-fast-forward, required linear history, pull request (0 required approvals, merge/squash/rebase), required checks `lint`, `rust (ubuntu-latest)`, `rust (windows-latest)`, `js-windows`, `text-integrity`; `bypass_actors: []`, `current_user_can_bypass: never` |
| Tag ruleset                 | `29865537` **active**, `refs/tags/v*`: deletion, non-fast-forward; `bypass_actors: []`, `current_user_can_bypass: never`                                                                                                                                                                                                       |
| `release-signing`           | `can_admins_bypass: false`; protection rules `branch_policy` + `required_reviewers` (`rakamhndra`, `prevent_self_review: false`); custom branch/tag policy `sphinx/main` + `v*`; updated `2026-12-18T01:25:09Z`                                                                                                                |
| Secret names (env)          | `release-signing`: `TAURI_SIGNING_PRIVATE_KEY` only                                                                                                                                                                                                                                                                            |
| Secret names (repo)         | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` only; no repository-level `TAURI_SIGNING_PRIVATE_KEY` and no `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`                                                                                                                                                                                   |
| Latest `Lint` run           | `50209527764` success (6m48s) on `a81c1ad93` (pre-release snapshot)                                                                                                                                                                                                                                                            |
| Latest `Text Integrity` run | `50209527766` success (13s) on `a81c1ad93` (pre-release snapshot)                                                                                                                                                                                                                                                              |
| Latest signing smoke        | Run #3 `50218397679` success (33m54s) on `a81c1ad93`; artifact `signing-smoke-evidence` id `17194221076`, not expired, expires `2026-12-21T04:09:13Z`. Earlier Run B artifact expired `2026-12-01`                                                                                                                             |
| Latest release (`v0.1.1`)   | published `2026-12-18T06:10:03Z`, not draft, not prerelease, `releases/latest` → `v0.1.1`; `Tauri Release` run `50235951292` succeeded (`build`, `draft`, `publish`); installer 61,807,454 B, `latest.json` 720 B, `SHA256SUMS` 180 B; verifier `ok: true`, key ID `96C5E41CD0651543` (§10.1)                                  |
| Previous release (`v0.1.0`) | historical: not draft, not prerelease; `latest.json` 720 B (SHA-256 `535afd4c34960b876dd4dda410906b8c66fc9f3f4fdc5aabc419a86d4ee08ea4`), `SHA256SUMS` 180 B, installer 63,244,484 B, `.sig` 448 B                                                                                                                              |
| Issues                      | `#2` (updater E2E) open; `#5` (release workflow) still open, ready to close; `#1`, `#3`, `#4` closed                                                                                                                                                                                                                           |
| Open blockers               | **B3** clean-machine install **BLOCKED**; **B4** `0.1.0 → 0.1.1` updater E2E **BLOCKED** (issue #2); **B2 resolved 18 Dec 2026**                                                                                                                                                                                               |
| Deferred (post-`v0.1.1`)    | M3 (source map in bundle), M4 (`stage-sidecar-deps.mjs` allowlist), M6 (remaining action pins / Rust toolchain pin), M7 (`actionlint`)                                                                                                                                                                                         |

The tag ruleset forbids deletion and non-fast-forward with no bypass actors;
`v0.1.1` was created on the merged `sphinx/main` commit and is immutable.
**B2 is resolved:** the tag-triggered `Tauri Release` run published the release
and the published `.sig`, `latest.json` and `SHA256SUMS` verify. Only B3 and B4
remain open/blocked; M3/M4/M6/M7 remain deferred.

### 10.1 `v0.1.1` release verification (B2 resolved, 18 December 2026)

| Field               | Verified value                                                                                                                                                                                                                                                                                       |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Release             | [`v0.1.1`](https://github.com/rakamhndra/sphinx/releases/tag/v0.1.1), published `2026-12-18T06:10:03Z`, `isDraft: false`, `isPrerelease: false`; `releases/latest` → `v0.1.1`                                                                                                                        |
| Tag / commit        | `v0.1.1` on `6528c80dfc8c10c8e980e69fa118a836e5d9e2be` (`sphinx/main`, PR #8 squash-merged), immutable via ruleset `29865537`                                                                                                                                                                        |
| `Tauri Release` run | [Run `50235951292`](https://github.com/rakamhndra/sphinx/actions/runs/50235951292) — `build` (x86_64-pc-windows-msvc) success 11m21s, job `154936880973` (owner approved `release-signing`; Authenticode skipped); `draft` success 23s, job `154942518538`; `publish` success 5s, job `154942730926` |
| Installer           | `sphinx-launcher_0.1.1_x64-setup.exe` — 61,807,454 B — SHA-256 `e33317aa6ca5c407b134939e50665f87cd28516ab35c3c44199f1a7b286d64a3`                                                                                                                                                                    |
| Signature           | `sphinx-launcher_0.1.1_x64-setup.exe.sig` — 448 B — SHA-256 `39855bcf79f9391be3f4c1a491a321891f9d76624e1ef964142d71f764e46604`                                                                                                                                                                       |
| Manifest            | `latest.json` — 720 B — SHA-256 `23e64a8686614139f31ad09f8534b8f8d72f8ba27cf8b1e5c793224db419bf9b`                                                                                                                                                                                                   |
| Checksums           | `SHA256SUMS` — 180 B — `certutil` verified match for the installer and `latest.json`                                                                                                                                                                                                                 |
| Verifier            | `scripts/verify-updater-signature.mjs`: `ok: true`, `signature_ok: true`, `global_signature_ok: true`, `algorithm: "blake2b512-prehashed"`, `key_id: "96C5E41CD0651543"`, `manifest.ok: true`, `version: "0.1.1"`                                                                                    |
