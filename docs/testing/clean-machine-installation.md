# Clean-machine installation validation — Sphinx Launcher

- **Date:** 29 November 2026
- **Phase:** Track A, Phase 4 (Tahap 3)
- **Status:** **BLOCKED** — no disposable Windows machine or sandbox is available, and
  installing on the developer host would not be a clean baseline (it already has
  Sphinx user data). Nothing was installed and nothing was uninstalled.
- **Owner of the gate:** repository owner (must provide a VM/sandbox or authorise a
  host install, see [Required access](#required-access)).

This document records (a) what the test environment inventory actually is, (b) why
the test could not run, (c) what _was_ verified without a clean machine, and (d)
the exact runbook to execute once a disposable machine exists. Do **not** treat the
blocked status as a pass.

---

## 1. Candidate under test

| Field          | Value                                                                                 |
| -------------- | ------------------------------------------------------------------------------------- |
| Installer      | `sphinx-launcher_0.1.0_x64-setup.exe`                                                 |
| Source         | Smoke Run B artifact `signing-smoke-evidence`                                         |
| Run            | [`46140835609`](https://github.com/Raka-Mahendra/sphinx/actions/runs/46140835609)     |
| Commit         | `7e911a7b174179930c388970cc73407a79765936`                                            |
| Size / SHA-256 | 61,811,503 bytes / `e00e6fe6d9539d628d605c524bce65d3a5cd092ae7332a8bb279a2ed7e2e0802` |
| Signature      | `ok: true`, key ID `96C5E41CD0651543` (independently re-verified)                     |

Caveat: the smoke build is **not** a byte-for-byte release candidate. It is compiled
without `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` (the release workflow passes both),
so `option_env!` bakes in empty values and Google Drive cloud saves are disabled in
that binary (`src-tauri/src/sidecar/config.rs:198`). A clean-machine pass on the
smoke artifact proves the app shell, sidecar and installer, **not** the cloud-save
path. A production candidate must be built by the release workflow with the secrets.

The published `v0.1.0` installer (what a current user actually has) was also
downloaded and verified live: 63,244,484 bytes, SHA-256
`380b4706973a4644d8114a4e166e03e985c4a2862116031985a0fd0e1379b751`, signature valid,
key ID `96C5E41CD0651543`, bundled `node.exe` **v24.22.1** (host-built, not the CI
pin of 22.21.0).

---

## 2. Test environment inventory (why it is blocked)

Probed 29 November 2026 on the only available Windows host:

| Capability                                     | Result                                                                                                                                      |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| OS                                             | Windows 10 Pro, build 19045 (22H2), x64                                                                                                     |
| Windows 11 machine                             | **None**                                                                                                                                    |
| Administrator rights                           | **No** (`IsInRole(Administrator) == False`) — cannot enable optional features                                                               |
| Windows Sandbox                                | `WindowsSandbox.exe` absent; DISM query refused (needs elevation)                                                                           |
| Hyper-V / Virtual Machine Platform             | Cannot be queried or enabled without elevation                                                                                              |
| Second hypervisor (VirtualBox / VMware / QEMU) | Not installed                                                                                                                               |
| WSL                                            | `wsl.exe` present but **no distribution installed**; Linux cannot run a Windows NSIS install anyway                                         |
| Docker                                         | Not installed                                                                                                                               |
| Existing Sphinx install                        | None (`%LOCALAPPDATA%\Programs\sphinx-launcher` absent, no uninstall entry)                                                                 |
| Existing Sphinx **user data**                  | **Present** — `%APPDATA%\com.sphinxlauncher.app` already contains `hydra-db`, `logs`, `ludusavi`, `CommonRedist`, `gofile-guest-token.json` |

Consequences:

- There is **no disposable environment**, so "clean machine" cannot be claimed.
- The developer host is **not** a clean baseline: pre-existing `%APPDATA%` data would
  contaminate the start-state and the data-preservation measurement. Wiping it is
  forbidden (it is the user's data), and renaming it would itself alter the user's
  environment.
- Testing on the host without isolation would also make the developer machine the
  _only_ evidence, which `docs/release.md` §8 explicitly rules out.

Requirements to unblock are in §5.

---

## 3. What was verified _without_ a clean machine (static + artifact level)

| Check                                          | Result                                   | Evidence                                                                                                                                                   |
| ---------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Installer is a real NSIS package and non-empty | VERIFIED                                 | 61,811,503 B; 7-Zip extracts 9,863 files, 252,224,257 B uncompressed                                                                                       |
| Updater payload completeness                   | VERIFIED                                 | `sphinx-launcher.exe`, `node.exe` (v22.21.0), `hydra-native\hydra_torrent_bridge.dll` + VC++ runtime, `ludusavi`, `sidecar`, icons/resources present       |
| Install mode                                   | INFERRED (from config, untested)         | `bundle.windows.nsis.installMode = "currentUser"` → per-user install, no elevation prompt (`src-tauri/tauri.conf.json`)                                    |
| WebView2 bootstrap                             | INFERRED (from config, untested)         | `webviewInstallMode = downloadBootstrapper, silent` → needs network; downloads WebView2 if missing                                                         |
| Install directory                              | INFERRED (from Tauri defaults, untested) | Per-user, under `%LOCALAPPDATA%`; user data is separate in `%APPDATA%\com.sphinxlauncher.app`                                                              |
| Uninstall data policy                          | NOT TESTED                               | Tauri's NSIS uninstaller removes program files/shortcuts; it does not delete `%APPDATA%` app data by default. This must be confirmed on a VM, not assumed. |
| Signature / integrity                          | VERIFIED                                 | `scripts/verify-updater-signature.mjs` → `ok: true`                                                                                                        |
| Sidecar can stop before install                | VERIFIED (unit)                          | `updater.rs` `on_before_exit` → `supervisor.shutdown(12_000 ms)`; `cargo test` covers the supervisor path                                                  |

These do not substitute for the install/startup/uninstall observations below.

---

## 4. Runbook to execute on a disposable Windows VM/sandbox

Run on **Windows 11 x64** (primary) and **Windows 10 x64** (secondary). Use a
snapshot before installing so the machine can be reverted.

**Preconditions**

- Fresh snapshot, no prior Sphinx install, no `%APPDATA%\com.sphinxlauncher.app`.
- A **non-administrator** user account.
- Microsoft Defender at defaults; note Smart App Control state (Win11) before starting.
- Network available (WebView2 bootstrap + Google sign-in for the cloud-save pass).

**Install**

1. Record OS edition/build, architecture, user account type, date, and the
   installer SHA-256 before running anything.
2. Run the installer by double-clicking (do **not** bypass SmartScreen silently).
   Record whether SmartScreen appears and its exact wording.
3. Confirm installation completes and the app launches.
4. Confirm the process list shows the app and a `node.exe` sidecar; capture a
   screenshot of the main window.
5. Open a config-independent screen (e.g. the library), then close the app.
6. Inspect `%APPDATA%\com.sphinxlauncher.app\logs` for errors and record them.

**Signals to record separately** (from `docs/release.md` §8): SmartScreen on the
browser download, SmartScreen on self-update, Smart App Control, Defender
false-positives on `node.exe`/`hydra-native.node`, files locked during update,
surviving `node.exe` processes.

**Uninstall**

7. Snapshot before uninstalling. Uninstall via Settings → Apps.
8. Record: program files removed? shortcuts removed? `node.exe` still running?
   `%APPDATA%\com.sphinxlauncher.app` kept or deleted? Compare with §3.
9. Do **not** delete user data by hand before recording the observation.

**Output:** fill the results table below and the log excerpts; keep screenshots
as evidence referenced by filename.

| Scenario                    | Expected                       | Actual | Status     | Evidence |
| --------------------------- | ------------------------------ | ------ | ---------- | -------- |
| Installer runs (Win11)      | Installs without elevation     | —      | NOT TESTED | —        |
| Installer runs (Win10)      | Installs without elevation     | —      | NOT TESTED | —        |
| App launches                | Window appears, no crash       | —      | NOT TESTED | —        |
| Sidecar runs                | `node.exe` present and healthy | —      | NOT TESTED | —        |
| Basic feature works offline | UI usable                      | —      | NOT TESTED | —        |
| SmartScreen (download)      | Warning shown, bypassable      | —      | NOT TESTED | —        |
| Smart App Control (Win11)   | Not a hard block               | —      | NOT TESTED | —        |
| Uninstall removes program   | Files/shortcuts gone           | —      | NOT TESTED | —        |
| Uninstall keeps user data   | `%APPDATA%` retained           | —      | NOT TESTED | —        |
| No leftover processes       | No `node.exe` after uninstall  | —      | NOT TESTED | —        |

---

## 5. Required access (owner action)

The owner must provide **one** of:

1. A disposable Windows 11 (and ideally Windows 10) VM or a Windows Sandbox
   session, reachable from this agent, resettable to a snapshot; or
2. Authorisation to run the same runbook on the developer host, explicitly
   accepting that (a) it is not a clean Windows baseline and (b) the pre-existing
   `%APPDATA%\com.sphinxlauncher.app` data must be preserved or temporarily moved
   with the owner's consent.

Until one of these exists, this document stays **BLOCKED**, and the Definition of
Done rows "Clean installation", "Application startup" and the uninstall checks
cannot be marked complete.
