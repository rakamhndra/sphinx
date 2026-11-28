/**
 * Static data-preservation guard.
 *
 * Sphinx keeps user data (the LevelDB library, settings, saves metadata) under
 * the identifier-derived app data directory (`%APPDATA%\com.sphinxlauncher.app`
 * on Windows). Nothing in the runtime code should ever delete from there — not
 * on update, not on shutdown, not on sidecar crash recovery. This check fails the
 * build if a destructive filesystem call appears in application code.
 *
 * It is deliberately a static scan, not a proof: the real upgrade and uninstall
 * behaviour can only be observed on a disposable machine (see
 * `docs/testing/clean-machine-installation.md`). What it proves is that this
 * repository added no code that removes user data.
 *
 * Usage:
 *   node scripts/check-data-safety.mjs
 */
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Application source roots; build scripts are intentionally excluded. */
export const SOURCE_ROOTS = [path.join("src-tauri", "src"), "src"];

const SOURCE_EXTENSIONS = new Set([
  ".rs",
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".mjs",
  ".cjs",
]);

/** Destructive operations that must not appear in runtime code. */
export const DESTRUCTIVE_PATTERNS = [
  { label: "remove_dir_all", regex: /\bremove_dir_all\s*\(/ },
  { label: "remove_file", regex: /\bremove_file\s*\(/ },
  { label: "fs::remove_dir", regex: /\bfs::remove_dir\s*\(/ },
  { label: "fs::remove_file", regex: /\bfs::remove_file\s*\(/ },
  { label: "rmSync", regex: /\brmSync\s*\(/ },
  { label: "rmdirSync", regex: /\brmdirSync\s*\(/ },
  { label: "unlinkSync", regex: /\bunlinkSync\s*\(/ },
  { label: "fs.rm", regex: /\bfs\.rm\s*\(/ },
  { label: "fs.rmdir", regex: /\bfs\.rmdir\s*\(/ },
  { label: "fs.unlink", regex: /\bfs\.unlink\s*\(/ },
  { label: "fsp.rm", regex: /\bfsp\.rm\s*\(/ },
  { label: "fsp.rmdir", regex: /\bfsp\.rmdir\s*\(/ },
  { label: "fsp.unlink", regex: /\bfsp\.unlink\s*\(/ },
  { label: "rimraf", regex: /\brimraf\s*\(/ },
  { label: "RemoveDirectory", regex: /\bRemoveDirectoryW?\s*\(/ },
];

/**
 * Tokens that identify the user data directory. A destructive call that names
 * one of these is deleting the library, settings or saves — never acceptable.
 */
export const USER_DATA_TOKENS = [
  /\buserData\b/,
  /\bapp_data_dir\b/,
  /\bappDataDir\b/,
  /\bappConfigDir\b/,
  /\bpaths\.appData\b/,
  /\bpaths\.appConfig\b/,
  /\bpaths\.userData\b/,
  /\bhydra-db\b/,
];

/**
 * The update, startup and shutdown paths. A destructive call anywhere in these
 * modules is a rollback/data-loss risk regardless of its target.
 */
export const RUNTIME_GUARD_FILES = [
  "src-tauri/src/updater.rs",
  "src-tauri/src/lib.rs",
  "src-tauri/src/sidecar/mod.rs",
  "src-tauri/src/sidecar/config.rs",
];

const isTestFile = (name) => /\.(test|spec)\./.test(path.basename(name));

const isSkippedDirectory = (name) =>
  name === "node_modules" || name === "target" || name === "__tests__";

/**
 * Scans an in-memory map of file name to contents.
 *
 * @param {object} input
 * @param {Record<string,string>} input.files
 * @returns {{findings: Array<{file: string, line: number, label: string, text: string}>}}
 */
export const scanSources = ({ files }) => {
  const findings = [];

  for (const [file, contents] of Object.entries(files)) {
    if (isTestFile(file)) {
      continue;
    }

    const normalizedFile = file.split("\\").join("/");
    const guardedModule = RUNTIME_GUARD_FILES.includes(normalizedFile);

    contents.split(/\r?\n/).forEach((text, index) => {
      for (const { label, regex } of DESTRUCTIVE_PATTERNS) {
        if (!regex.test(text)) {
          continue;
        }

        const touchesUserData = USER_DATA_TOKENS.some((token) =>
          token.test(text)
        );

        if (touchesUserData || guardedModule) {
          // One finding per line: several patterns can match the same call
          // (`remove_file` and `fs::remove_file`), and duplicate rows add noise.
          findings.push({ file, line: index + 1, label, text: text.trim() });
          break;
        }
      }
    });
  }

  return { findings };
};

const walk = (directory, collected) => {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!isSkippedDirectory(entry.name)) {
        walk(path.join(directory, entry.name), collected);
      }
      continue;
    }

    if (SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
      collected.push(path.join(directory, entry.name));
    }
  }
};

/**
 * Reads the repository's runtime sources and scans them.
 *
 * @param {object} [options]
 * @param {string} [options.root]
 */
export const runDataSafetyCheck = ({ root = ROOT } = {}) => {
  const absoluteFiles = [];

  for (const relative of SOURCE_ROOTS) {
    const directory = path.join(root, relative);

    if (fs.existsSync(directory)) {
      walk(directory, absoluteFiles);
    }
  }

  const files = Object.fromEntries(
    absoluteFiles.map((file) => [
      path.relative(root, file).split(path.sep).join("/"),
      fs.readFileSync(file, "utf8"),
    ])
  );

  return { files: Object.keys(files), ...scanSources({ files }) };
};

const main = () => {
  const { files, findings } = runDataSafetyCheck();

  if (findings.length > 0) {
    for (const finding of findings) {
      process.stderr.write(
        `error: ${finding.file}:${finding.line}: ${finding.label} — ${finding.text}\n`
      );
    }

    process.exit(1);
  }

  process.stdout.write(
    `no destructive filesystem calls in ${files.length} application source files\n`
  );
};

// Run only when executed as a script, never when imported by a test.
if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  main();
}
