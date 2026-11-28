/**
 * Enforces the boundary between the production updater configuration and the
 * isolated staging build.
 *
 * The updater endpoint is compiled into the binary, so a test override that
 * reached a release build would point real users at a localhost server. This
 * check makes that class of mistake fail CI instead of shipping.
 *
 * Design (see `docs/testing/updater-staging.md`):
 *
 * - Production lives only in `src-tauri/tauri.conf.json` and is pinned here.
 * - The staging override lives outside `src-tauri/` and is passed only through
 *   `tauri build --config`. Tauri auto-merges `tauri.<platform>.conf.json`, so a
 *   platform file that touches `plugins.updater` is a hard error.
 * - No workflow may pass `--config`/`TAURI_CONFIG` or mention a loopback host.
 *
 * Usage:
 *   node scripts/check-release-config.mjs
 */
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The single production trust anchor and update source. */
export const PRODUCTION = {
  identifier: "com.sphinxlauncher.app",
  endpoint:
    "https://github.com/Raka-Mahendra/sphinx/releases/latest/download/latest.json",
  pubkey:
    "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDk2QzVFNDFDRDA2NTE1NDMKUldSREZXWFFIT1RGbGg1ZDVHMkc5WGVvNEN3Mlk4dFZySGhZNURSMklpcGppdzZYa0hycmp0cVMK",
};

/** A disposable identity so a test build cannot read or write production data. */
export const STAGING_IDENTIFIER = "com.sphinxlauncher.app.updatertest";

/** Loopback-only manifest source used by the local harness. */
export const STAGING_ENDPOINT = "http://127.0.0.1:8787/latest.json";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

const isLoopbackUrl = (value) => {
  try {
    const url = new URL(value);
    return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
};

/**
 * Validates the resolved configuration set.
 *
 * Pure: takes already-parsed values so tests can exercise every branch without
 * touching the filesystem.
 *
 * @param {object} input
 * @param {object} [input.production] Parsed `src-tauri/tauri.conf.json`.
 * @param {object|null} [input.staging] Parsed staging override.
 * @param {Record<string,string>} [input.workflows] Workflow file name -> text.
 * @param {Record<string,string>} [input.platformConfigFiles] File name -> text.
 * @returns {{errors: string[], warnings: string[]}}
 */
export const validateReleaseConfig = ({
  production,
  staging,
  workflows = {},
  platformConfigFiles = {},
}) => {
  const errors = [];
  const warnings = [];

  const updater = production?.plugins?.updater;

  if (production?.identifier !== PRODUCTION.identifier) {
    errors.push(
      `production identifier must stay "${PRODUCTION.identifier}" (got "${production?.identifier}")`
    );
  }

  if (production?.bundle?.createUpdaterArtifacts !== true) {
    errors.push(
      "production bundle.createUpdaterArtifacts must be true so releases stay signed and updatable"
    );
  }

  const endpoints = Array.isArray(updater?.endpoints) ? updater.endpoints : [];
  if (endpoints.length !== 1 || endpoints[0] !== PRODUCTION.endpoint) {
    errors.push(
      `production updater endpoint must be exactly ${PRODUCTION.endpoint} (got ${JSON.stringify(endpoints)})`
    );
  }

  if (updater?.pubkey !== PRODUCTION.pubkey) {
    errors.push("production updater public key does not match the pinned key");
  }

  if (updater?.dangerousInsecureTransportProtocol === true) {
    errors.push(
      "production config must never set plugins.updater.dangerousInsecureTransportProtocol"
    );
  }

  if (!staging) {
    errors.push("staging override is missing");
  } else {
    if (staging.identifier === PRODUCTION.identifier) {
      errors.push(
        "staging identifier must differ from production so test data is isolated"
      );
    }

    if (staging.identifier !== STAGING_IDENTIFIER) {
      errors.push(
        `staging identifier must be "${STAGING_IDENTIFIER}" (got "${staging.identifier}")`
      );
    }

    const stagingEndpoints = Array.isArray(staging?.plugins?.updater?.endpoints)
      ? staging.plugins.updater.endpoints
      : [];

    if (stagingEndpoints.length !== 1 || !isLoopbackUrl(stagingEndpoints[0])) {
      errors.push(
        `staging endpoint must be a single loopback HTTP URL (got ${JSON.stringify(stagingEndpoints)})`
      );
    }

    if (staging?.plugins?.updater?.pubkey !== PRODUCTION.pubkey) {
      errors.push(
        "staging public key must equal the production key so the verification path is real"
      );
    }

    if (
      staging?.plugins?.updater?.dangerousInsecureTransportProtocol !== true
    ) {
      errors.push(
        "staging config must set dangerousInsecureTransportProtocol: true for the loopback endpoint"
      );
    }

    if (staging?.bundle?.createUpdaterArtifacts !== false) {
      errors.push(
        "staging bundle.createUpdaterArtifacts must be false: the harness serves an already-signed artifact"
      );
    }
  }

  for (const [name, text] of Object.entries(workflows)) {
    for (const line of text.split(/\r?\n/)) {
      // Comments cannot execute; `tauri-release.yml` documents the flag in one.
      if (line.trim().startsWith("#") || !line.includes("--config")) {
        continue;
      }

      const afterFlag = line.slice(
        line.indexOf("--config") + "--config".length
      );
      const token = (afterFlag.trim().split(/\s+/)[0] ?? "").replace(
        /^["']|["']$/g,
        ""
      );

      // A variable is generated in-workflow (for example the Authenticode
      // signing config in `$RUNNER_TEMP`); only a literal repository path is a
      // way to select the staging override.
      const isVariable =
        token.startsWith("$") ||
        token.startsWith("%") ||
        token.startsWith("{{");
      const isBaseConfig = token === "src-tauri/tauri.conf.json";

      if (!isVariable && !isBaseConfig) {
        errors.push(
          `${name} passes --config ${token || "<empty>"}, which could select the staging override`
        );
      }
    }

    if (text.includes("TAURI_CONFIG")) {
      errors.push(
        `${name} sets TAURI_CONFIG, which could select the staging override`
      );
    }

    if (/127\.0\.0\.1|\[::1\]|localhost/i.test(text)) {
      errors.push(`${name} mentions a loopback host`);
    }

    if (text.includes("dangerousInsecureTransportProtocol")) {
      errors.push(`${name} mentions dangerousInsecureTransportProtocol`);
    }

    if (text.includes("updater-test")) {
      errors.push(`${name} references the staging config`);
    }
  }

  for (const [name, text] of Object.entries(platformConfigFiles)) {
    let parsed;

    try {
      parsed = JSON.parse(text);
    } catch (error) {
      errors.push(
        `platform config ${name} is not valid JSON: ${error.message}`
      );
      continue;
    }

    if (parsed?.plugins?.updater !== undefined) {
      errors.push(
        `platform config ${name} must not define plugins.updater: Tauri auto-merges it into production builds`
      );
    }
  }

  return { errors, warnings };
};

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

const readWorkflows = () => {
  const directory = path.join(ROOT, ".github", "workflows");

  if (!fs.existsSync(directory)) {
    return {};
  }

  return Object.fromEntries(
    fs
      .readdirSync(directory)
      .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
      .map((name) => [
        name,
        fs.readFileSync(path.join(directory, name), "utf8"),
      ])
  );
};

const readPlatformConfigs = () => {
  const directory = path.join(ROOT, "src-tauri");

  return Object.fromEntries(
    fs
      .readdirSync(directory)
      .filter(
        (name) =>
          /^tauri\..+\.conf\.json$/.test(name) && name !== "tauri.conf.json"
      )
      .map((name) => [
        name,
        fs.readFileSync(path.join(directory, name), "utf8"),
      ])
  );
};

const main = () => {
  const result = validateReleaseConfig({
    production: readJson(path.join(ROOT, "src-tauri", "tauri.conf.json")),
    staging: readJson(
      path.join(
        ROOT,
        "scripts",
        "updater-staging",
        "tauri.updater-test.conf.json"
      )
    ),
    workflows: readWorkflows(),
    platformConfigFiles: readPlatformConfigs(),
  });

  for (const warning of result.warnings) {
    process.stderr.write(`warning: ${warning}\n`);
  }

  if (result.errors.length > 0) {
    for (const error of result.errors) {
      process.stderr.write(`error: ${error}\n`);
    }

    process.exit(1);
  }

  process.stdout.write("release configuration is isolated and pinned\n");
};

// Run only when executed as a script, never when imported by a test.
if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  main();
}
