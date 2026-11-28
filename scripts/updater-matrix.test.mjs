/**
 * Tests for `updater-matrix.mjs`.
 *
 * The matrix is the automated evidence for the updater failure modes. These
 * tests prove it actually verifies (a valid fixture passes, a wrong public key
 * fails) instead of reporting a green table unconditionally.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";

import { formatKeyId } from "./verify-updater-signature.mjs";
import { compareSemver, runUpdaterMatrix } from "./updater-matrix.mjs";

const KEY_ID = Buffer.from("431565D01CE4C596", "hex");

/** Builds a valid minisign keypair and signature for arbitrary bytes. */
const makeFixture = (data) => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const rawPublicKey = publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32);
  const algorithm = "ED";
  const publicKeyText =
    `untrusted comment: minisign public key ${formatKeyId(KEY_ID)}\n` +
    Buffer.concat([
      Buffer.from(algorithm, "latin1"),
      KEY_ID,
      rawPublicKey,
    ]).toString("base64");

  const signedData = crypto.createHash("blake2b512").update(data).digest();
  const signature = crypto.sign(null, signedData, privateKey);
  const trustedComment = "timestamp:1795774964 file:fixture.exe version:0.1.1";
  const globalSignature = crypto.sign(
    null,
    Buffer.concat([signature, Buffer.from(trustedComment, "utf8")]),
    privateKey
  );
  const signatureText =
    "untrusted comment: signature from minisign secret key\n" +
    `${Buffer.concat([Buffer.from(algorithm, "latin1"), KEY_ID, signature]).toString("base64")}\n` +
    `trusted comment: ${trustedComment}\n` +
    globalSignature.toString("base64");

  return {
    publicKeyText,
    wrappedPublicKey: Buffer.from(publicKeyText, "utf8").toString("base64"),
    signatureText,
  };
};

let workspace;
let artifact;
let signature;
let fixture;

before(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "sphinx-matrix-test-"));
  const bytes = crypto.randomBytes(4096);

  fixture = makeFixture(bytes);
  artifact = path.join(workspace, "sphinx-launcher_0.1.1_x64-setup.exe");
  signature = `${artifact}.sig`;
  fs.writeFileSync(artifact, bytes);
  fs.writeFileSync(signature, `${fixture.signatureText}\n`);
});

after(() => {
  fs.rmSync(workspace, { recursive: true, force: true });
});

describe("compareSemver", () => {
  test("orders plain X.Y.Z versions", () => {
    assert.ok(compareSemver("0.1.1", "0.1.0") > 0);
    assert.ok(compareSemver("0.1.0", "0.1.1") < 0);
    assert.equal(compareSemver("v0.1.0", "0.1.0"), 0);
  });
});

describe("runUpdaterMatrix", () => {
  test("verifies every scenario with a matching key", async () => {
    const report = await runUpdaterMatrix({
      artifact,
      signature,
      publicKey: fixture.wrappedPublicKey,
      currentVersion: "0.1.0",
      candidateVersion: "0.1.1",
      latencyMs: 100,
    });

    assert.equal(
      report.summary.failed,
      0,
      JSON.stringify(report.results, null, 2)
    );
    assert.ok(report.summary.total >= 14);

    const byId = Object.fromEntries(
      report.results.map((result) => [result.id, result])
    );

    assert.equal(byId["valid-update"].status, "VERIFIED");
    assert.match(byId["valid-update"].actual, /signature_ok=true/);
    assert.equal(byId["no-update"].status, "VERIFIED");
    assert.match(byId["corrupt-artifact"].actual, /signature_ok=false/);
    assert.equal(byId["wrong-expected-key-id"].status, "VERIFIED");
    assert.equal(byId["truncated-download"].status, "VERIFIED");
    assert.equal(byId["interrupted-download"].status, "VERIFIED");
    assert.equal(byId["manifest-404"].status, "VERIFIED");
    assert.equal(byId["artifact-500"].status, "VERIFIED");
    assert.equal(byId["slow-download"].status, "VERIFIED");
  });

  test("fails the valid-update case when the key does not match", async () => {
    const other = makeFixture(Buffer.from("another artifact"));
    const report = await runUpdaterMatrix({
      artifact,
      signature,
      publicKey: other.wrappedPublicKey,
      currentVersion: "0.1.0",
      candidateVersion: "0.1.1",
      latencyMs: 100,
    });

    const valid = report.results.find((result) => result.id === "valid-update");

    assert.equal(valid.status, "FAILED");
    assert.match(valid.actual, /signature_ok=false/);
    assert.ok(report.summary.failed >= 1);
  });
});
