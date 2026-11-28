# Isolated updater staging infrastructure — Sphinx Launcher

- **Date:** 29 November 2026
- **Phase:** Track A, Phase 4.1 (Tahap 4.1)
- **Status:** **STAGING INFRASTRUCTURE READY** — the harness exists and is
  automated. It does **not** by itself perform an upgrade; the real
  `0.1.0 → 0.1.1` upgrade stays **BLOCKED** (see
  [updater-e2e.md](./updater-e2e.md)).
- **Issue:** [#2](https://github.com/Raka-Mahendra/sphinx/issues/2) remains open.

This document describes the test-only infrastructure added in Phase 4.1. The rule
for every claim here: `VERIFIED` means an automated run produced the output shown;
`BLOCKED` means the environment to observe it does not exist.

---

## 1. Why this exists

The updater endpoint is compiled into the binary
(`src-tauri/tauri.conf.json` → `plugins.updater.endpoints`). There is no runtime
override. So testing an update flow without touching production requires a build
that was configured to point somewhere else, plus a server to point it at.

Two hazards had to be neutralised at once:

1. A test override leaking into a release build (real users pointed at
   `localhost`), and
2. A test build reading or writing the **real** user data directory.

The infrastructure below addresses both, and a static guard
(`scripts/check-release-config.mjs`) fails CI if either boundary is crossed.

---

## 2. Components

| Component             | Path                                                   | Role                                                                                                            |
| --------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| Staging override      | `scripts/updater-staging/tauri.updater-test.conf.json` | `--config` patch: disposable identifier, loopback endpoint, insecure-transport opt-in, no local signing.        |
| Config guard          | `scripts/check-release-config.mjs`                     | Fails if production is altered, the staging override escapes, or a workflow names a loopback host.              |
| Guard tests           | `scripts/check-release-config.test.mjs`                | 19 cases covering production invariants and leakage paths.                                                      |
| Harness server        | `scripts/updater-test-server.mjs`                      | Loopback-only HTTP server that can serve a valid payload or any failure mode; path-traversal safe.              |
| Server tests          | `scripts/updater-test-server.test.mjs`                 | 16 cases: serving, traversal rejection, and each failure scenario.                                              |
| Failure-matrix runner | `scripts/updater-matrix.mjs`                           | Drives the server + verifier through 15 update outcomes and writes JSON/Markdown evidence.                      |
| Matrix tests          | `scripts/updater-matrix.test.mjs`                      | Proves the matrix actually verifies (a wrong key fails the valid case).                                         |
| Data-safety scanner   | `scripts/check-data-safety.mjs`                        | Fails if application code adds a destructive filesystem call near user data or in the update/lifecycle modules. |

Run everything:

```powershell
node scripts/check-release-config.mjs
node scripts/check-data-safety.mjs
node --test scripts/check-release-config.test.mjs scripts/updater-test-server.test.mjs scripts/updater-matrix.test.mjs scripts/check-data-safety.test.mjs
```

---

## 3. The staging override

`scripts/updater-staging/tauri.updater-test.conf.json` is a partial Tauri config
passed only through `tauri build --config <path>`. Tauri deep-merges it over
`src-tauri/tauri.conf.json` with JSON Merge Patch (RFC 7396).

It differs from production in exactly the ways the test needs, and in no others:

| Key                                                  | Production               | Staging                              | Reason                                                              |
| ---------------------------------------------------- | ------------------------ | ------------------------------------ | ------------------------------------------------------------------- |
| `identifier`                                         | `com.sphinxlauncher.app` | `com.sphinxlauncher.app.updatertest` | Isolates `app_data_dir`, so a test build cannot see real user data. |
| `plugins.updater.endpoints`                          | GitHub release URL       | `http://127.0.0.1:8787/latest.json`  | Points the build at the harness.                                    |
| `plugins.updater.dangerousInsecureTransportProtocol` | absent                   | `true`                               | Release builds reject plain HTTP without this opt-in.               |
| `bundle.createUpdaterArtifacts`                      | `true`                   | `false`                              | The harness serves an already-signed artifact; no local signing.    |
| `plugins.updater.pubkey`                             | production key           | **unchanged**                        | Verification must run the real path, against the real trust anchor. |

The staging file lives **outside** `src-tauri/` on purpose: Tauri auto-merges
`src-tauri/tauri.windows.conf.json` and friends, so a stray platform file there
could quietly reach a release build. The guard treats any platform config that
sets `plugins.updater` as an error.

The production identifier, endpoint and public key are pinned as constants in
`scripts/check-release-config.mjs`. Changing any of them is a deliberate edit to
the guard, not an accident.

---

## 4. The config guard

`node scripts/check-release-config.mjs` (exit 0 = pass) enforces:

**Production must not drift**

- `identifier` is `com.sphinxlauncher.app`;
- `bundle.createUpdaterArtifacts` is `true`;
- `plugins.updater.endpoints` is exactly the one production URL;
- `plugins.updater.pubkey` equals the pinned key;
- `plugins.updater.dangerousInsecureTransportProtocol` is not set.

**Staging must stay isolated**

- `identifier` differs from production and equals the disposable value;
- the endpoint is a single loopback HTTP URL;
- the pubkey equals production (real verification path);
- `dangerousInsecureTransportProtocol` is `true`;
- `createUpdaterArtifacts` is `false`.

**No leakage through CI or platform files**

- no workflow passes `--config <repository-path>` or sets `TAURI_CONFIG`;
- no workflow names a loopback host or `dangerousInsecureTransportProtocol`;
- no `src-tauri/tauri.*.conf.json` defines `plugins.updater`.

A `--config` whose argument is a variable generated inside the workflow (the
Authenticode signing config in `$RUNNER_TEMP`) is allowed; a literal repository
path is not. Comments are ignored.

Latest run: **VERIFIED** — `release configuration is isolated and pinned`
(19/19 unit cases green).

---

## 5. Using the harness

Serve a directory that contains `latest.json`, the installer, and its `.sig`:

```powershell
node scripts/updater-test-server.mjs --root .\staging --port 8787 --scenario valid
```

Scenarios: `valid`, `manifest-404`, `manifest-500`, `manifest-invalid-json`,
`artifact-404`, `artifact-500`, `corrupt`, `truncate`, `disconnect`, `slow`.
`GET /health` returns `{"ok":true}`. The server binds `127.0.0.1` only and serves
only files under `--root`; traversal, encoded traversal, absolute paths and NUL
bytes are rejected with `404`.

Build a staging binary (the only place `--config` is used):

```powershell
yarn stage:node
yarn tauri build --config scripts/updater-staging/tauri.updater-test.conf.json
```

That binary installs under a different identifier and reads its data from
`%APPDATA%\com.sphinxlauncher.app.updatertest`, never the real directory. It is
never published and its installer is never signed locally.

---

## 6. Boundary of what this proves

**Proven (automated):** the configuration boundary holds, the harness reproduces
every transport/integrity failure mode, and the verifier rejects each bad payload.

**Not proven (blocked):** that the running Tauri app detects, downloads, installs
and restarts through a real upgrade. That needs a disposable Windows machine and
a signed candidate; see [updater-e2e.md](./updater-e2e.md) and
[clean-machine-installation.md](./clean-machine-installation.md). The harness
makes that run repeatable; it does not replace it.
