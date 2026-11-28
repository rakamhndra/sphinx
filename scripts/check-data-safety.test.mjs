/**
 * Tests for `check-data-safety.mjs`.
 *
 * The scanner is a regression guard: if a future change adds a destructive
 * filesystem call to application code, the suite must fail before the change can
 * ship next to real user data.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { runDataSafetyCheck, scanSources } from "./check-data-safety.mjs";

describe("scanSources", () => {
  test("flags a Rust recursive delete", () => {
    const { findings } = scanSources({
      files: {
        "src-tauri/src/updater.rs":
          "fn purge(user_data: &Path) { std::fs::remove_dir_all(user_data).unwrap(); }",
      },
    });

    assert.equal(findings.length, 1);
    assert.equal(findings[0].file, "src-tauri/src/updater.rs");
    assert.match(findings[0].label, /remove_dir_all/);
  });

  test("flags a Node recursive delete of user data", () => {
    const { findings } = scanSources({
      files: {
        "src/sidecar/cleanup.ts":
          "fs.rmSync(path.join(env.paths.userData, 'hydra-db'), { recursive: true });",
      },
    });

    assert.equal(findings.length, 1);
    assert.match(findings[0].label, /rmSync/);
  });

  test("ignores destructive calls that target game or temporary files", () => {
    const { findings } = scanSources({
      files: {
        "src/main/services/lock.ts":
          "fs.unlink(this.lockFilePath, (err) => {});",
        "src/main/events/library/transfer-game-files.ts":
          "await fs.rm(src, { recursive: true, force: true });",
        "src/main/events/misc/delete-temp-file.ts": "fs.unlinkSync(filePath);",
      },
    });

    assert.deepEqual(findings, []);
  });

  test("flags a destructive call on user data in any module", () => {
    const { findings } = scanSources({
      files: {
        "src/main/services/anything.ts":
          "fs.rm(path.join(paths.userData, 'hydra-db'), { recursive: true });",
      },
    });

    assert.equal(findings.length, 1);
    assert.match(findings[0].label, /fs\.rm/);
  });

  test("flags any destructive call inside the update module", () => {
    const { findings } = scanSources({
      files: {
        "src-tauri/src/updater.rs":
          "fn clean(tmp: &Path) { std::fs::remove_file(tmp).unwrap(); }",
      },
    });

    assert.equal(findings.length, 1);
    assert.equal(findings[0].file, "src-tauri/src/updater.rs");
  });

  test("ignores reads and writes", () => {
    const { findings } = scanSources({
      files: {
        "src/sidecar/store.ts":
          "const raw = fs.readFileSync(path.join(env.paths.userData, 'db'));\nfs.writeFileSync(out, raw);",
      },
    });

    assert.deepEqual(findings, []);
  });

  test("ignores test files", () => {
    const { findings } = scanSources({
      files: {
        "src/sidecar/thing.test.ts": "fs.rmSync(tmp, { recursive: true });",
      },
    });

    assert.deepEqual(findings, []);
  });

  test("reports the line number", () => {
    const { findings } = scanSources({
      files: {
        "src/x.ts":
          "const a = 1;\nfs.unlinkSync(path.join(paths.userData, a));\n",
      },
    });

    assert.equal(findings.length, 1);
    assert.equal(findings[0].line, 2);
  });
});

describe("runDataSafetyCheck", () => {
  test("the repository application code has no destructive filesystem calls", () => {
    const { findings, files } = runDataSafetyCheck();

    assert.ok(files.length > 30, `scanned only ${files.length} files`);
    assert.deepEqual(findings, [], JSON.stringify(findings, null, 2));
  });
});
