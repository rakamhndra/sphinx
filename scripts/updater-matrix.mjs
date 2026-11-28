/**
 * Automated updater failure matrix.
 *
 * It serves the update payload over the loopback harness
 * (`updater-test-server.mjs`) and verifies downloads with the same algorithm the
 * updater plugin uses (`verify-updater-signature.mjs`). Every case reports what
 * the harness observed; nothing is installed and nothing is published.
 *
 * This is *harness-level* evidence. It proves detection and rejection of bad
 * payloads, not that the Tauri app installs an update — that needs a disposable
 * Windows machine, see `docs/testing/updater-e2e.md`.
 *
 * Usage:
 *   node scripts/updater-matrix.mjs \
 *     --artifact ./staging/app.exe --signature ./staging/app.exe.sig \
 *     --current-version 0.1.0 --candidate-version 0.1.1 \
 *     --json-out ./staging/matrix.json --md-out ./staging/matrix.md
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { createUpdaterTestServer } from "./updater-test-server.mjs";
import {
  parsePublicKey,
  parseSignature,
  verifyManifest,
  verifyUpdaterSignature,
} from "./verify-updater-signature.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLATFORM = "windows-x86_64";

/** Compares two `X.Y.Z` versions: negative, zero or positive. */
export const compareSemver = (left, right) => {
  const a = String(left).replace(/^v/, "").split(".").map(Number);
  const b = String(right).replace(/^v/, "").split(".").map(Number);

  for (let index = 0; index < 3; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);

    if (difference !== 0) {
      return difference;
    }
  }

  return 0;
};

const readPublicKey = (value) => {
  if (value) {
    return parsePublicKey(value);
  }

  const config = JSON.parse(
    fs.readFileSync(path.join(ROOT, "src-tauri", "tauri.conf.json"), "utf8")
  );

  return parsePublicKey(config.plugins.updater.pubkey);
};

/** Fetches a URL and returns a small, uniform result. */
const tryFetch = async (url) => {
  const started = Date.now();

  try {
    const response = await fetch(url);
    let body = null;

    if (response.ok) {
      body = await response.arrayBuffer();
    }

    return {
      ok: response.ok,
      status: response.status,
      body: body === null ? null : Buffer.from(body),
      latencyMs: Date.now() - started,
    };
  } catch (error) {
    return {
      ok: false,
      status: null,
      body: null,
      latencyMs: Date.now() - started,
      error: error.message,
    };
  }
};

const makeManifest = ({ version, signatureText, url }) => ({
  version,
  notes: null,
  pub_date: "2026-11-29T00:00:00.000Z",
  platforms: {
    [PLATFORM]: { signature: signatureText, url },
  },
});

/**
 * Runs the full matrix against one artifact.
 *
 * @param {object} input
 * @param {string} input.artifact Path to the signed installer fixture.
 * @param {string} input.signature Path to its `.sig`.
 * @param {string} input.currentVersion Version of the installed baseline.
 * @param {string} input.candidateVersion Version the manifest advertises.
 * @param {string} [input.publicKey] Minisign public key; defaults to production.
 * @param {number} [input.latencyMs] Latency for the `slow` scenario.
 */
export const runUpdaterMatrix = async ({
  artifact,
  signature,
  currentVersion,
  candidateVersion,
  publicKey,
  latencyMs = 150,
}) => {
  const artifactBytes = fs.readFileSync(artifact);
  const signatureText = fs.readFileSync(signature, "utf8").trim();
  const basename = path.basename(artifact);
  const key = readPublicKey(publicKey);
  const parsedSignature = parseSignature(signatureText);
  const expectedKeyId = publicKey ? undefined : "96C5E41CD0651543";

  const workspace = fs.mkdtempSync(
    path.join(os.tmpdir(), "sphinx-updater-matrix-")
  );
  fs.writeFileSync(path.join(workspace, basename), artifactBytes);
  fs.writeFileSync(
    path.join(workspace, `${basename}.sig`),
    `${signatureText}\n`
  );

  const validManifest = makeManifest({
    version: candidateVersion,
    signatureText,
    url: `http://127.0.0.1:0/${basename}`,
  });

  const results = [];

  const record = ({ id, scenario, expected, actual, ok, evidence }) => {
    results.push({
      id,
      scenario,
      expected,
      actual,
      status: ok ? "VERIFIED" : "FAILED",
      automated: true,
      evidence,
    });
  };

  const withHarness = async (scenario, run) => {
    const server = await createUpdaterTestServer({
      root: workspace,
      scenario,
      latencyMs,
    });

    try {
      return await run(server);
    } finally {
      await server.close();
    }
  };

  const writeManifest = (manifest) => {
    fs.writeFileSync(
      path.join(workspace, "latest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`
    );
  };

  // 1. No update available: the manifest matches the installed version.
  await withHarness("valid", async (server) => {
    writeManifest(
      makeManifest({
        version: currentVersion,
        signatureText,
        url: `${server.origin}/${basename}`,
      })
    );

    const fetched = await tryFetch(`${server.origin}/latest.json`);
    const manifest = JSON.parse(fetched.body.toString("utf8"));
    const noUpdate = compareSemver(manifest.version, currentVersion) <= 0;

    record({
      id: "no-update",
      scenario: "manifest version equals the installed version",
      expected: "no update offered",
      actual: `compareSemver(${manifest.version}, ${currentVersion}) <= 0 => ${noUpdate}`,
      ok: fetched.ok && noUpdate,
      evidence: `HTTP ${fetched.status}`,
    });
  });

  // 2. Valid update: signature verifies against the production public key.
  await withHarness("valid", async (server) => {
    writeManifest(
      makeManifest({
        version: candidateVersion,
        signatureText,
        url: `${server.origin}/${basename}`,
      })
    );

    const manifest = JSON.parse(
      (await tryFetch(`${server.origin}/latest.json`)).body.toString("utf8")
    );
    const download = await tryFetch(manifest.platforms[PLATFORM].url);
    const verification = verifyUpdaterSignature({
      file: download.body ?? Buffer.alloc(0),
      publicKey: key,
      signature: parsedSignature,
      expectedKeyId,
    });
    const manifestCheck = verifyManifest({
      manifest,
      fileBasename: basename,
      signatureText,
      expectedVersion: candidateVersion,
    });

    record({
      id: "valid-update",
      scenario: "valid signature over the downloaded artifact",
      expected: "signature and manifest accepted",
      actual: `signature_ok=${verification.signature_ok} global_ok=${verification.global_signature_ok} manifest_ok=${manifestCheck.ok}`,
      ok: download.ok && verification.ok && manifestCheck.ok,
      evidence: `downloaded ${download.body?.length ?? 0} bytes, key ${verification.key_id}`,
    });
  });

  // 3. A valid signature that belongs to different bytes is rejected.
  await withHarness("valid", async (server) => {
    const tampered = signatureText.replace(/.$/m, (character) =>
      character === "A" ? "B" : "A"
    );
    writeManifest(
      makeManifest({
        version: candidateVersion,
        signatureText: tampered,
        url: `${server.origin}/${basename}`,
      })
    );

    const manifest = JSON.parse(
      (await tryFetch(`${server.origin}/latest.json`)).body.toString("utf8")
    );
    const download = await tryFetch(manifest.platforms[PLATFORM].url);
    const manifestCheck = verifyManifest({
      manifest,
      fileBasename: basename,
      signatureText,
      expectedVersion: candidateVersion,
    });

    record({
      id: "manifest-signature-mismatch",
      scenario: "manifest signature differs from the .sig file",
      expected: "rejected",
      actual: `signature_matches_file=${manifestCheck.signature_matches_file}`,
      ok: download.ok && manifestCheck.signature_matches_file === false,
      evidence: "verifyManifest",
    });
  });

  // 4. Corrupt artifact: the bytes no longer match the signature.
  await withHarness("corrupt", async (server) => {
    writeManifest(
      makeManifest({
        version: candidateVersion,
        signatureText,
        url: `${server.origin}/${basename}`,
      })
    );

    const manifest = JSON.parse(
      (await tryFetch(`${server.origin}/latest.json`)).body.toString("utf8")
    );
    const download = await tryFetch(manifest.platforms[PLATFORM].url);
    const verification = verifyUpdaterSignature({
      file: download.body ?? Buffer.alloc(0),
      publicKey: key,
      signature: parsedSignature,
      expectedKeyId,
    });

    record({
      id: "corrupt-artifact",
      scenario: "one byte flipped in transit",
      expected: "signature rejected",
      actual: `signature_ok=${verification.signature_ok}`,
      ok: download.ok && verification.signature_ok === false,
      evidence: `downloaded ${download.body?.length ?? 0} bytes`,
    });
  });

  // 5. Wrong public key.
  await withHarness("valid", async (server) => {
    writeManifest(
      makeManifest({
        version: candidateVersion,
        signatureText,
        url: `${server.origin}/${basename}`,
      })
    );

    const manifest = JSON.parse(
      (await tryFetch(`${server.origin}/latest.json`)).body.toString("utf8")
    );
    const download = await tryFetch(manifest.platforms[PLATFORM].url);
    const verification = verifyUpdaterSignature({
      file: download.body ?? Buffer.alloc(0),
      publicKey: key,
      signature: parsedSignature,
      expectedKeyId: "DEADBEEFDEADBEEF",
    });

    record({
      id: "wrong-expected-key-id",
      scenario: "configured key ID does not match the signature",
      expected: "rejected",
      actual: `key_id_ok=${verification.key_id_ok} ok=${verification.ok}`,
      ok: verification.ok === false,
      evidence: `key ${verification.key_id}`,
    });
  });

  // 6. Manifest URL points at a different file name.
  await withHarness("valid", async (server) => {
    writeManifest(
      makeManifest({
        version: candidateVersion,
        signatureText,
        url: `${server.origin}/other-setup.exe`,
      })
    );

    const manifest = JSON.parse(
      (await tryFetch(`${server.origin}/latest.json`)).body.toString("utf8")
    );
    const manifestCheck = verifyManifest({
      manifest,
      fileBasename: basename,
      signatureText,
      expectedVersion: candidateVersion,
    });

    record({
      id: "wrong-url-basename",
      scenario: "manifest URL names another artifact",
      expected: "rejected",
      actual: `url_basename_matches=${manifestCheck.url_basename_matches}`,
      ok: manifestCheck.url_basename_matches === false,
      evidence: "verifyManifest",
    });
  });

  // 7. Manifest version below the candidate expectation.
  await withHarness("valid", async (server) => {
    writeManifest(
      makeManifest({
        version: "0.0.9",
        signatureText,
        url: `${server.origin}/${basename}`,
      })
    );

    const manifest = JSON.parse(
      (await tryFetch(`${server.origin}/latest.json`)).body.toString("utf8")
    );
    const manifestCheck = verifyManifest({
      manifest,
      fileBasename: basename,
      signatureText,
      expectedVersion: candidateVersion,
    });

    record({
      id: "wrong-manifest-version",
      scenario: "manifest version does not match the expected candidate",
      expected: "rejected",
      actual: `version_ok=${manifestCheck.version_ok}`,
      ok: manifestCheck.version_ok === false,
      evidence: "verifyManifest",
    });
  });

  // 8-13. HTTP and transport failures.
  const failureCases = [
    {
      id: "manifest-404",
      scenario: "manifest-404",
      expected: "no update offered, no download",
    },
    {
      id: "manifest-500",
      scenario: "manifest-500",
      expected: "no update offered, no download",
    },
    {
      id: "manifest-invalid-json",
      scenario: "manifest-invalid-json",
      expected: "manifest rejected",
    },
    {
      id: "artifact-404",
      scenario: "artifact-404",
      expected: "download fails",
    },
    {
      id: "artifact-500",
      scenario: "artifact-500",
      expected: "download fails",
    },
  ];

  for (const failure of failureCases) {
    await withHarness(failure.scenario, async (server) => {
      writeManifest(validManifest);
      const manifestFetch = await tryFetch(`${server.origin}/latest.json`);

      if (failure.id === "manifest-invalid-json") {
        let parsed = null;

        try {
          parsed = JSON.parse(manifestFetch.body.toString("utf8"));
        } catch {
          parsed = null;
        }

        record({
          id: failure.id,
          scenario: failure.scenario,
          expected: failure.expected,
          actual: `JSON.parse -> ${parsed === null ? "threw" : "ok"}`,
          ok: parsed === null,
          evidence: `HTTP ${manifestFetch.status}`,
        });
        return;
      }

      if (failure.id.startsWith("manifest-")) {
        record({
          id: failure.id,
          scenario: failure.scenario,
          expected: failure.expected,
          actual: `manifest HTTP ${manifestFetch.status}`,
          ok: manifestFetch.ok === false,
          evidence: `status ${manifestFetch.status}`,
        });
        return;
      }

      writeManifest(
        makeManifest({
          version: candidateVersion,
          signatureText,
          url: `${server.origin}/${basename}`,
        })
      );
      const manifest = JSON.parse(
        (await tryFetch(`${server.origin}/latest.json`)).body.toString("utf8")
      );
      const download = await tryFetch(manifest.platforms[PLATFORM].url);

      record({
        id: failure.id,
        scenario: failure.scenario,
        expected: failure.expected,
        actual: `artifact HTTP ${download.status ?? "error"}`,
        ok: download.ok === false,
        evidence: download.error ?? `status ${download.status}`,
      });
    });
  }

  // 14-15. Truncated and disconnected downloads.
  for (const scenario of ["truncate", "disconnect"]) {
    await withHarness(scenario, async (server) => {
      writeManifest(
        makeManifest({
          version: candidateVersion,
          signatureText,
          url: `${server.origin}/${basename}`,
        })
      );
      const manifest = JSON.parse(
        (await tryFetch(`${server.origin}/latest.json`)).body.toString("utf8")
      );
      const download = await tryFetch(manifest.platforms[PLATFORM].url);

      record({
        id:
          scenario === "truncate"
            ? "truncated-download"
            : "interrupted-download",
        scenario,
        expected: "download fails, nothing installed",
        actual: download.ok
          ? `received ${download.body?.length ?? 0} bytes`
          : `transfer error: ${download.error}`,
        ok: download.ok === false,
        evidence: download.error ?? "no error raised",
      });
    });
  }

  // 16. Latency: the download still completes.
  await withHarness("slow", async (server) => {
    writeManifest(
      makeManifest({
        version: candidateVersion,
        signatureText,
        url: `${server.origin}/${basename}`,
      })
    );
    const manifest = JSON.parse(
      (await tryFetch(`${server.origin}/latest.json`)).body.toString("utf8")
    );
    const download = await tryFetch(manifest.platforms[PLATFORM].url);

    record({
      id: "slow-download",
      scenario: `artifact delayed by ${latencyMs} ms`,
      expected: "download completes",
      actual: `completed in ${download.latencyMs} ms`,
      ok: download.ok && download.latencyMs >= latencyMs / 2,
      evidence: `${download.body?.length ?? 0} bytes`,
    });
  });

  fs.rmSync(workspace, { recursive: true, force: true });

  const verified = results.filter(
    (result) => result.status === "VERIFIED"
  ).length;

  return {
    results,
    summary: {
      total: results.length,
      verified,
      failed: results.length - verified,
    },
    artifact: { basename, bytes: artifactBytes.length },
    currentVersion,
    candidateVersion,
  };
};

const renderMarkdown = (report) => {
  const lines = [
    "# Automated updater failure matrix",
    "",
    `- Artifact: \`${report.artifact.basename}\` (${report.artifact.bytes} bytes)`,
    `- Baseline: \`${report.currentVersion}\`, candidate: \`${report.candidateVersion}\``,
    `- Result: ${report.summary.verified}/${report.summary.total} verified, ${report.summary.failed} failed`,
    "",
    "| Test | Scenario | Expected | Actual | Automated | Result |",
    "| --- | --- | --- | --- | --- | --- |",
  ];

  for (const result of report.results) {
    lines.push(
      `| ${result.id} | ${result.scenario} | ${result.expected} | ${result.actual} | automated | ${result.status} |`
    );
  }

  lines.push("");
  return `${lines.join("\n")}\n`;
};

const parseArgs = (argv) => {
  const options = {};

  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index]?.replace(/^--/, "");
    const value = argv[index + 1];

    if (!key || value === undefined) {
      throw new Error(`usage error near ${argv[index]}`);
    }

    options[key] = value;
  }

  return options;
};

const main = async () => {
  const options = parseArgs(process.argv.slice(2));

  const report = await runUpdaterMatrix({
    artifact: options.artifact,
    signature: options.signature,
    currentVersion: options["current-version"] ?? "0.1.0",
    candidateVersion: options["candidate-version"] ?? "0.1.1",
    publicKey: options["public-key"],
    latencyMs: Number(options.latency ?? 150),
  });

  for (const result of report.results) {
    process.stdout.write(
      `${result.status.padEnd(8)} ${result.id.padEnd(26)} ${result.actual}\n`
    );
  }

  process.stdout.write(
    `${report.summary.verified}/${report.summary.total} verified\n`
  );

  if (options["json-out"]) {
    fs.writeFileSync(
      options["json-out"],
      `${JSON.stringify(report, null, 2)}\n`
    );
  }

  if (options["md-out"]) {
    fs.writeFileSync(options["md-out"], renderMarkdown(report));
  }

  process.exitCode = report.summary.failed === 0 ? 0 : 1;
};

// Run only when executed as a script, never when imported by a test.
if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  await main();
}
