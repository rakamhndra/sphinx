/**
 * Tests for `check-release-config.mjs`.
 *
 * The staging build must never be able to leak into a production release. These
 * tests pin the invariants that make that true: the production endpoint, key and
 * identifier are exact, the staging override is loopback-only and uses a
 * disposable identifier, and no production workflow can pass a config override.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  PRODUCTION,
  STAGING_ENDPOINT,
  STAGING_IDENTIFIER,
  validateReleaseConfig,
} from "./check-release-config.mjs";

/** A minimal, valid production config for the validator. */
const productionConfig = () => ({
  identifier: PRODUCTION.identifier,
  bundle: { createUpdaterArtifacts: true },
  plugins: {
    updater: {
      endpoints: [PRODUCTION.endpoint],
      pubkey: PRODUCTION.pubkey,
    },
  },
});

/** A minimal, valid staging override for the validator. */
const stagingConfig = () => ({
  identifier: STAGING_IDENTIFIER,
  bundle: { createUpdaterArtifacts: false },
  plugins: {
    updater: {
      endpoints: [STAGING_ENDPOINT],
      pubkey: PRODUCTION.pubkey,
      dangerousInsecureTransportProtocol: true,
    },
  },
});

const baseInput = () => ({
  production: productionConfig(),
  staging: stagingConfig(),
  workflows: {
    "tauri-release.yml": "name: Release\non:\n  push:\n    tags: ['v*']\n",
    "tauri-signing-smoke.yml": "name: Smoke\non:\n  workflow_dispatch:\n",
  },
  platformConfigFiles: {},
});

describe("validateReleaseConfig: production invariants", () => {
  test("accepts the documented production configuration", () => {
    const { errors } = validateReleaseConfig(baseInput());

    assert.deepEqual(errors, []);
  });

  test("rejects a changed production updater endpoint", () => {
    const input = baseInput();
    input.production.plugins.updater.endpoints = [
      "https://evil.example/latest.json",
    ];

    const { errors } = validateReleaseConfig(input);

    assert.ok(
      errors.some((error) => error.includes("production updater endpoint"))
    );
  });

  test("rejects a changed production public key", () => {
    const input = baseInput();
    input.production.plugins.updater.pubkey =
      "dW50cnVzdGVkIGNvbW1lbnQ6IG90aGVy";

    const { errors } = validateReleaseConfig(input);

    assert.ok(
      errors.some((error) => error.includes("production updater public key"))
    );
  });

  test("rejects insecure transport in the production config", () => {
    const input = baseInput();
    input.production.plugins.updater.dangerousInsecureTransportProtocol = true;

    const { errors } = validateReleaseConfig(input);

    assert.ok(
      errors.some((error) =>
        error.includes("dangerousInsecureTransportProtocol")
      )
    );
  });

  test("rejects a changed production identifier", () => {
    const input = baseInput();
    input.production.identifier = "com.example.other";

    const { errors } = validateReleaseConfig(input);

    assert.ok(errors.some((error) => error.includes("production identifier")));
  });

  test("rejects disabling production updater artifacts", () => {
    const input = baseInput();
    input.production.bundle.createUpdaterArtifacts = false;

    const { errors } = validateReleaseConfig(input);

    assert.ok(errors.some((error) => error.includes("createUpdaterArtifacts")));
  });
});

describe("validateReleaseConfig: staging isolation", () => {
  test("requires a staging override", () => {
    const input = baseInput();
    delete input.staging;

    const { errors } = validateReleaseConfig(input);

    assert.ok(
      errors.some((error) => error.includes("staging override is missing"))
    );
  });

  test("rejects a staging identifier equal to production", () => {
    const input = baseInput();
    input.staging.identifier = PRODUCTION.identifier;

    const { errors } = validateReleaseConfig(input);

    assert.ok(errors.some((error) => error.includes("staging identifier")));
  });

  test("rejects a staging endpoint that is not loopback HTTP", () => {
    const input = baseInput();
    input.staging.plugins.updater.endpoints = [
      "https://updates.example/latest.json",
    ];

    const { errors } = validateReleaseConfig(input);

    assert.ok(errors.some((error) => error.includes("staging endpoint")));
  });

  test("rejects a staging key that differs from production", () => {
    const input = baseInput();
    input.staging.plugins.updater.pubkey = "dW50cnVzdGVkIGNvbW1lbnQ6IHRlc3Q=";

    const { errors } = validateReleaseConfig(input);

    assert.ok(errors.some((error) => error.includes("staging public key")));
  });

  test("rejects enabling updater artifacts in the staging build", () => {
    const input = baseInput();
    input.staging.bundle.createUpdaterArtifacts = true;

    const { errors } = validateReleaseConfig(input);

    assert.ok(errors.some((error) => error.includes("createUpdaterArtifacts")));
  });

  test("requires the insecure-transport opt-in for the loopback endpoint", () => {
    const input = baseInput();
    delete input.staging.plugins.updater.dangerousInsecureTransportProtocol;

    const { errors } = validateReleaseConfig(input);

    assert.ok(
      errors.some((error) =>
        error.includes("dangerousInsecureTransportProtocol")
      )
    );
  });
});

describe("validateReleaseConfig: workflow and platform-file isolation", () => {
  test("rejects a --config path inside the repository", () => {
    const input = baseInput();
    input.workflows["tauri-release.yml"] =
      "run: yarn tauri build --config scripts/updater-staging/tauri.updater-test.conf.json\n";

    const { errors } = validateReleaseConfig(input);

    assert.ok(errors.some((error) => error.includes("--config")));
  });

  test("allows an in-workflow signing config variable", () => {
    const input = baseInput();
    input.workflows["tauri-release.yml"] =
      'run: echo "args=--config $signConfigPath" >> $env:GITHUB_OUTPUT\n';

    const { errors } = validateReleaseConfig(input);

    assert.deepEqual(errors, []);
  });

  test("allows the verifier reading the base config", () => {
    const input = baseInput();
    input.workflows["tauri-signing-smoke.yml"] =
      'run: node scripts/verify-updater-signature.mjs --config "src-tauri/tauri.conf.json"\n';

    const { errors } = validateReleaseConfig(input);

    assert.deepEqual(errors, []);
  });

  test("rejects TAURI_CONFIG in any workflow", () => {
    const input = baseInput();
    input.workflows["tauri-signing-smoke.yml"] = "env:\n  TAURI_CONFIG: '{}'\n";

    const { errors } = validateReleaseConfig(input);

    assert.ok(errors.some((error) => error.includes("TAURI_CONFIG")));
  });

  test("rejects a loopback endpoint anywhere in a workflow", () => {
    const input = baseInput();
    input.workflows["tauri-release.yml"] =
      "run: echo http://127.0.0.1:8787/latest.json\n";

    const { errors } = validateReleaseConfig(input);

    assert.ok(errors.some((error) => error.includes("loopback")));
  });

  test("rejects a platform config that overrides the updater", () => {
    const input = baseInput();
    input.platformConfigFiles = {
      "tauri.windows.conf.json": JSON.stringify({
        plugins: {
          updater: { endpoints: ["http://127.0.0.1:8787/latest.json"] },
        },
      }),
    };

    const { errors } = validateReleaseConfig(input);

    assert.ok(errors.some((error) => error.includes("platform config")));
  });

  test("accepts a platform config that does not touch the updater", () => {
    const input = baseInput();
    input.platformConfigFiles = {
      "tauri.windows.conf.json": JSON.stringify({
        bundle: { windows: { nsis: {} } },
      }),
    };

    const { errors } = validateReleaseConfig(input);

    assert.deepEqual(errors, []);
  });
});
