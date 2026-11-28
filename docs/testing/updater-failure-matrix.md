# Updater failure matrix — Sphinx Launcher

- **Date:** 29 November 2026
- **Phase:** Track A, Phase 4.1 (Tahap 4.1)
- **Status:** **UPDATER VALIDATION VERIFIED** at the harness/verifier level.
  App-level install/restart remains **BLOCKED** (see §4).
- **Issue:** [#2](https://github.com/Raka-Mahendra/sphinx/issues/2) remains open.
- **Runner:** `scripts/updater-matrix.mjs` against the signed Smoke Run B
  artifact (`sphinx-launcher_0.1.0_x64-setup.exe`, run `46140835609`).

The rule for this document: an `Actual Result` is only written after it was
observed by the runner. Every row is automated (`node scripts/updater-matrix.mjs`);
the classifier is `VERIFIED` (harness + verifier) or `NOT TESTED` (needs the app).

---

## 1. What the matrix does

For each scenario the runner:

1. starts the loopback harness (`scripts/updater-test-server.mjs`) with the
   scenario under test;
2. writes a `latest.json` whose platform signature/URL point at the served
   artifact;
3. fetches the manifest and artifact exactly as the plugin would;
4. runs `scripts/verify-updater-signature.mjs` — key ID, Ed25519 over the
   BLAKE2b-512 prehash, global signature, and manifest URL/version checks.

It never installs anything and never publishes anything. It is a faithful model
of the plugin's verification, not the plugin itself.

Reproduce:

```powershell
node scripts/updater-matrix.mjs `
  --artifact "$env:TEMP\opencode\phase3b-evidence\sphinx-launcher_0.1.0_x64-setup.exe" `
  --signature "$env:TEMP\opencode\phase3b-evidence\sphinx-launcher_0.1.0_x64-setup.exe.sig" `
  --current-version 0.1.0 --candidate-version 0.1.1 `
  --json-out "$env:TEMP\opencode\phase41-matrix\matrix.json" `
  --md-out "$env:TEMP\opencode\phase41-matrix\matrix.md"
```

---

## 2. Results (real CI-signed artifact, production public key)

**15/15 VERIFIED.** The manifest advertises `0.1.1` over a `0.1.0` baseline; the
artifact itself is the signed `0.1.0` smoke installer, so the positive row proves
the verification chain, not a version upgrade.

| #   | Test                          | Scenario                          | Expected               | Actual                                              | Automated | Result   |
| --- | ----------------------------- | --------------------------------- | ---------------------- | --------------------------------------------------- | --------- | -------- |
| 1   | `no-update`                   | manifest version equals installed | no update offered      | `compareSemver(0.1.0, 0.1.0) <= 0 => true`          | yes       | VERIFIED |
| 2   | `valid-update`                | valid signature over download     | accepted               | `signature_ok=true global_ok=true manifest_ok=true` | yes       | VERIFIED |
| 3   | `manifest-signature-mismatch` | manifest signature ≠ `.sig` file  | rejected               | `signature_matches_file=false`                      | yes       | VERIFIED |
| 4   | `corrupt-artifact`            | one byte flipped in transit       | rejected               | `signature_ok=false`                                | yes       | VERIFIED |
| 5   | `wrong-expected-key-id`       | configured key ID ≠ signature     | rejected               | `key_id_ok=false ok=false`                          | yes       | VERIFIED |
| 6   | `wrong-url-basename`          | manifest URL names another file   | rejected               | `url_basename_matches=false`                        | yes       | VERIFIED |
| 7   | `wrong-manifest-version`      | manifest version ≠ candidate      | rejected               | `version_ok=false`                                  | yes       | VERIFIED |
| 8   | `manifest-404`                | manifest endpoint 404             | no update, no download | `manifest HTTP 404`                                 | yes       | VERIFIED |
| 9   | `manifest-500`                | manifest endpoint 500             | no update, no download | `manifest HTTP 500`                                 | yes       | VERIFIED |
| 10  | `manifest-invalid-json`       | manifest body is not JSON         | manifest rejected      | `JSON.parse -> threw`                               | yes       | VERIFIED |
| 11  | `artifact-404`                | artifact URL 404                  | download fails         | `artifact HTTP 404`                                 | yes       | VERIFIED |
| 12  | `artifact-500`                | artifact URL 500                  | download fails         | `artifact HTTP 500`                                 | yes       | VERIFIED |
| 13  | `truncated-download`          | body cut, length announced        | transfer fails         | `transfer error: terminated`                        | yes       | VERIFIED |
| 14  | `interrupted-download`        | connection dropped mid-body       | transfer fails         | `transfer error: terminated`                        | yes       | VERIFIED |
| 15  | `slow-download`               | artifact delayed 150 ms           | download completes     | `completed in 382 ms`                               | yes       | VERIFIED |

Evidence file: `%TEMP%\opencode\phase41-matrix\matrix.json` (kept outside the
repository; not committed).

---

## 3. Companion automated suites

| Suite                             | Command                                             | Cases | Result                |
| --------------------------------- | --------------------------------------------------- | ----- | --------------------- |
| Config guard                      | `node --test scripts/check-release-config.test.mjs` | 19    | AUTOMATED TEST PASSED |
| Harness server                    | `node --test scripts/updater-test-server.test.mjs`  | 16    | AUTOMATED TEST PASSED |
| Matrix (incl. wrong-key negative) | `node --test scripts/updater-matrix.test.mjs`       | 3     | AUTOMATED TEST PASSED |
| Data safety                       | `node --test scripts/check-data-safety.test.mjs`    | 9     | AUTOMATED TEST PASSED |

The matrix test suite additionally proves the matrix is not vacuous: with a
non-matching public key, `valid-update` is reported `FAILED`
(`signature_ok=false`).

---

## 4. Boundary and blockers

| Test                          | Expected                       | Actual | Status     | Evidence                                           |
| ----------------------------- | ------------------------------ | ------ | ---------- | -------------------------------------------------- |
| App detects the update        | Update surfaced in UI          | —      | NOT TESTED | needs installed app                                |
| App downloads and verifies    | Update accepted in-process     | —      | NOT TESTED | needs installed app                                |
| App installs and restarts     | New version runs               | —      | NOT TESTED | needs disposable machine                           |
| Real `0.1.0 → 0.1.1` upgrade  | Version increases, data intact | —      | BLOCKED    | no disposable machine, no signed `0.1.1` candidate |
| Data preserved across upgrade | `%APPDATA%` retained           | —      | BLOCKED    | same as above                                      |
| Uninstall preserves user data | `%APPDATA%` retained           | —      | BLOCKED    | same as above                                      |

The harness removes every environmental excuse except the one that cannot be
automated: there is no disposable Windows machine, and producing a genuinely
signed `0.1.1` candidate requires CI signing, which is out of scope for this
phase. See [updater-e2e.md](./updater-e2e.md) §5–6 and
[clean-machine-installation.md](./clean-machine-installation.md) §5.
