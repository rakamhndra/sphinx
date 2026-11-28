# Updater end-to-end validation — Sphinx Launcher

- **Date:** 29 November 2026
- **Phase:** Track A, Phase 4 (Tahap 4) — focus of the phase
- **Status:** **BLOCKED** for the real `0.1.0 → next` upgrade. No disposable Windows
  machine exists, and no non-publishing update channel exists yet. The parts that
  could be proven without either are recorded below and marked separately.
- **Issue:** [#2](https://github.com/Raka-Mahendra/sphinx/issues/2) remains open.

The rule for this document: an `Actual Result` is only written after it was
observed. Everything not executed is `NOT TESTED`, not "expected to pass".

---

## 1. Implementation audit (what the app actually does)

| Layer          | File                                             | Behaviour                                                                                                                                                                                      |
| -------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shell commands | `src-tauri/src/updater.rs`                       | `check` → `download` → `install`, plus a phase snapshot. Only the shell may install.                                                                                                           |
| Plugin         | `tauri-plugin-updater` **2.14.1** (`Cargo.lock`) | Reads `plugins.updater.endpoints`, compares manifest `version`, verifies the minisign signature and downloads the artifact.                                                                    |
| Endpoint       | `src-tauri/tauri.conf.json`                      | `https://github.com/Raka-Mahendra/sphinx/releases/latest/download/latest.json` — a single, hard-coded HTTPS endpoint. There is **no** runtime/env override in this codebase.                   |
| Trust anchor   | same file                                        | `plugins.updater.pubkey` (key ID `96C5E41CD0651543`). Rotating it breaks existing installs.                                                                                                    |
| Sidecar client | `src/main/services/update-manager.ts`            | `checkForUpdates()` calls `updater.check`, emits `update-available`, then **immediately** calls `updater.download` and emits `update-downloaded`. The user only clicks "restart to install".   |
| Install        | `updater.rs::install`                            | Calls `Update::install(bytes)`. On Windows the plugin spawns the NSIS installer and exits the process.                                                                                         |
| Pre-exit hook  | `updater.rs::build_updater`                      | `on_before_exit` runs `supervisor.shutdown(12 s)` on a short-lived thread, so `node.exe` / `hydra-native.node` are not locked when the installer replaces files.                               |
| Check timeout  | `updater.rs`                                     | 30 s on the manifest request only; the download itself is not cut off.                                                                                                                         |
| Manifest       | `scripts/make-update-manifest.mjs`               | `version`, `pub_date`, `platforms.windows-x86_64.{signature,url}`. The signature is the **content** of the `.sig`. `SHA256SUMS` is generated for humans and is **not** checked by the updater. |
| Rollback       | —                                                | **No rollback mechanism exists.** The plugin runs the new installer; there is no backup copy, no A/B slot, no post-install health check.                                                       |

Implications:

- The updater's integrity guarantee is the **minisign signature**, not
  `SHA256SUMS`. A modified `SHA256SUMS` changes nothing for the updater.
- Update application is delegated to the NSIS installer in `passive` mode
  (`plugins.updater.windows.installMode`), running per-user
  (`bundle.windows.nsis.installMode = currentUser`).
- Because the manifest is fetched from `releases/latest`, a published `v0.1.1`
  becomes visible to `0.1.0` installs automatically. The check compares semver, so
  `0.1.0 → 0.1.1` is an upgrade and `0.1.0 → 0.1.0` is not.

---

## 2. Baseline and candidate

|                    | Baseline                                                           | Candidate                                                          |
| ------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| Version            | `0.1.0` (published)                                                | CI Smoke Run B artifact, **also `0.1.0`**                          |
| Source             | `releases/latest` → `v0.1.0`                                       | `signing-smoke-evidence`, run `46140835609`                        |
| Installer          | 63,244,484 B                                                       | 61,811,503 B                                                       |
| SHA-256            | `380b4706973a4644d8114a4e166e03e985c4a2862116031985a0fd0e1379b751` | `e00e6fe6d9539d628d605c524bce65d3a5cd092ae7332a8bb279a2ed7e2e0802` |
| Node runtime       | v24.22.1 (host-built)                                              | v22.21.0 (CI pin)                                                  |
| Google credentials | compiled in (release build)                                        | **absent** (smoke workflow passes none)                            |
| Signature          | valid, key ID `96C5E41CD0651543`                                   | valid, same key ID                                                 |

**There is no candidate newer than the baseline.** The smoke workflow derives the
version from `package.json` (`0.1.0`), so its artifact cannot be an update target.
Producing a real `0.1.1` candidate requires a version bump and a non-publishing
build; see §5.

---

## 3. What was executed (and what was not)

### 3.1 Executed — live production channel

| Test                                     | Expected                         | Actual                                                           | Status   | Evidence                                            |
| ---------------------------------------- | -------------------------------- | ---------------------------------------------------------------- | -------- | --------------------------------------------------- |
| Resolve updater endpoint                 | `200`, `latest.json` for `0.1.0` | `200`, version `0.1.0`, `pub_date` 2026-11-27T10:23:44Z          | VERIFIED | `curl -L` to `releases/latest/download/latest.json` |
| Manifest URL points at the real artifact | basename matches installer       | `.../v0.1.0/sphinx-launcher_0.1.0_x64-setup.exe`                 | VERIFIED | verifier `url_basename_matches: true`               |
| Published installer matches `SHA256SUMS` | equal                            | `380b4706…b751` in both                                          | VERIFIED | downloaded artifact + release `SHA256SUMS`          |
| Signature over published installer       | valid, trusted key               | `signature_ok`, `global_signature_ok`, key ID `96C5E41CD0651543` | VERIFIED | `scripts/verify-updater-signature.mjs`              |
| Manifest signature matches the file      | match                            | `signature_matches_file: true`                                   | VERIFIED | verifier JSON                                       |

### 3.2 Executed — negative tests against the real CI candidate

These exercise the **same verification algorithm** the plugin uses (key ID,
Ed25519 over the BLAKE2b-512 prehash, global signature, manifest URL/version), but
they are **verifier-level**, not the running app. The app-level rows in §3.3 are
not implied by these.

| Test                                          | Expected | Actual                                     | Status   | Evidence                             |
| --------------------------------------------- | -------- | ------------------------------------------ | -------- | ------------------------------------ |
| Valid signature                               | accepted | `ok: true`, exit 0                         | VERIFIED | `phase4-neg` baseline                |
| Tampered artifact (byte flipped)              | rejected | `signature_ok: false`, `ok: false`, exit 1 | VERIFIED | verifier JSON                        |
| Valid signature from another build (same key) | rejected | `signature_matches_file: false`, exit 1    | VERIFIED | Run A `.sig` against Run B installer |
| Malformed signature text                      | rejected | parse error, exit 2                        | VERIFIED | verifier stderr                      |
| Manifest version mismatch (`9.9.9`)           | rejected | `version_ok: false`, exit 1                | VERIFIED | verifier JSON                        |
| Manifest URL basename mismatch                | rejected | `url_basename_matches: false`, exit 1      | VERIFIED | verifier JSON                        |
| Wrong expected key ID                         | rejected | exit 1                                     | VERIFIED | verifier CLI                         |

### 3.3 Not executed — requires a disposable machine + staging channel

Every row below is `NOT TESTED`. No `Actual Result` is claimed.

| Test                         | Expected Result                  | Actual Result | Status     | Evidence |
| ---------------------------- | -------------------------------- | ------------- | ---------- | -------- |
| Detect update in the app     | Candidate detected               | —             | NOT TESTED | —        |
| Download update in the app   | Download succeeds                | —             | NOT TESTED | —        |
| Valid signature in the app   | Update accepted                  | —             | NOT TESTED | —        |
| Invalid signature in the app | Update rejected                  | —             | NOT TESTED | —        |
| Modified artifact in the app | Update rejected                  | —             | NOT TESTED | —        |
| Upgrade 0.1.0 → candidate    | New version runs                 | —             | NOT TESTED | —        |
| Data preservation            | User data remains                | —             | NOT TESTED | —        |
| Network interruption         | Safe failure                     | —             | NOT TESTED | —        |
| Unreachable URL / 404        | Understandable error, no install | —             | NOT TESTED | —        |
| Truncated/corrupt download   | Rejected, old install intact     | —             | NOT TESTED | —        |
| Public key mismatch          | Rejected                         | —             | NOT TESTED | —        |

---

## 4. Data preservation and recovery analysis

**Data preservation (design, not observed):** user data lives in
`%APPDATA%\com.sphinxlauncher.app` (`app_data_dir`), while the app installs per-user
under `%LOCALAPPDATA%`. An NSIS upgrade replaces program files; it does not
touch `%APPDATA%` by default. That is the _expected_ outcome, but the whole point of
the E2E is to observe it — a migration bug in `hydra-db` (LevelDB) would only show
up in a real upgrade.

**Rollback:** not implemented. If the new build fails to start after install, the
user has no in-app way back. Recommended options, in order of cost:

1. Document a manual recovery: keep the previous installer + `.sig` available and
   reinstall it (works because the old installer is still signed and NSIS
   downgrades are allowed).
2. Add a post-install health check in a later release (start sidecar, verify IPC,
   otherwise re-run the previous installer).
3. Signing/notarisation does not solve rollback; do not claim it does.

---

## 5. Blocker: no staging channel

The production endpoint is baked into the binary. A real E2E therefore needs a
candidate the _installed baseline_ can reach. Publishing a temporary tag/release is
forbidden by this phase's rules. Two safe designs:

**A. Test build with an overridden endpoint (recommended, no production impact).**
Build both a baseline test binary and a `0.1.1` candidate from a throwaway worktree,
using `tauri build --config <override>.json` where the override only replaces
`plugins.updater.endpoints` with `http://127.0.0.1:<port>/latest.json`. Serve
`latest.json` + installer + `.sig` from a local HTTP server. The public key stays
**exactly** the production key, so signature verification is the real path. This
tests the plugin download/install/restart, not the GitHub hosting.

> **Phase 4.1: design A is implemented and guarded.** The override is
> `scripts/updater-staging/tauri.updater-test.conf.json`, the server is
> `scripts/updater-test-server.mjs`, and `scripts/check-release-config.mjs`
> prevents the override from reaching a release build. The automated matrix
> (`scripts/updater-matrix.mjs`) covers the verification half (15/15 VERIFIED);
> the plugin download/install/restart half still needs the disposable machine.
> See `docs/testing/updater-staging.md`.

**B. Extend the smoke workflow with a `candidate_version` input and a
non-publishing manifest upload (no GitHub Release).** This needs a public URL for the
manifest; an Actions artifact is not reachable by the app without authentication, so
it still requires a local relay. This is more work and changes CI, so it needs owner
authorisation.

Both designs require a disposable Windows machine. Neither publishes anything.

**Candidate version bump:** `package.json`, `src-tauri/Cargo.toml` and
`src-tauri/tauri.conf.json` must agree (enforced by `scripts/bump-version.mjs
--check`). Do this on a throwaway branch/worktree, never on `sphinx/main` without an
explicit decision, because the tag release derives its version from these files.

---

## 6. Required access (owner action)

To convert §3.3 from `NOT TESTED` to `VERIFIED`, the owner must provide:

1. A disposable Windows 11 (and ideally 10) VM/sandbox, snapshot-able; and
2. Authorisation for design **A** (endpoint-override test builds served over
   localhost), including permission to install the baseline on that VM; and
3. A decision on the candidate version (`0.1.1`) and where the version bump lives.

Until then, Issue #2 stays open and this phase cannot be classified as
`UPDATER E2E VERIFIED`.
