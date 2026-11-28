/**
 * Tests for `updater-test-server.mjs`.
 *
 * The harness is security-relevant: it is the only thing in this repository that
 * serves update payloads over plain HTTP. It must bind loopback only, serve only
 * files from its root, and be able to reproduce every failure mode the updater
 * has to survive.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";

import { createUpdaterTestServer } from "./updater-test-server.mjs";

const ARTIFACT = "sphinx-launcher_0.1.0_x64-setup.exe";
const SIGNATURE = `${ARTIFACT}.sig`;

let root;

/** Starts a server and closes it when the test ends. */
const withServer = async (options, run) => {
  const server = await createUpdaterTestServer({ root, ...options });

  try {
    return await run(server);
  } finally {
    await server.close();
  }
};

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "sphinx-updater-server-"));

  fs.writeFileSync(
    path.join(root, "latest.json"),
    `${JSON.stringify({ version: "0.1.1", platforms: {} }, null, 2)}\n`
  );
  // A deterministic body large enough to truncate mid-stream.
  fs.writeFileSync(path.join(root, ARTIFACT), Buffer.alloc(64 * 1024, 0x41));
  fs.writeFileSync(path.join(root, SIGNATURE), "trusted comment: fixture\n");
});

after(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("updater-test-server: serving", () => {
  test("binds loopback only", async () => {
    await withServer({}, async (server) => {
      assert.match(server.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    });
  });

  test("serves the health probe", async () => {
    await withServer({}, async (server) => {
      const response = await fetch(`${server.origin}/health`);

      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { ok: true });
    });
  });

  test("serves the manifest byte-for-byte", async () => {
    await withServer({}, async (server) => {
      const response = await fetch(`${server.origin}/latest.json`);

      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-type"), /application\/json/);
      assert.equal(
        await response.text(),
        fs.readFileSync(path.join(root, "latest.json"), "utf8")
      );
    });
  });

  test("serves the artifact byte-for-byte with a content length", async () => {
    await withServer({}, async (server) => {
      const response = await fetch(`${server.origin}/${ARTIFACT}`);
      const body = Buffer.from(await response.arrayBuffer());

      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-length"), String(64 * 1024));
      assert.equal(body.length, 64 * 1024);
      assert.equal(body[0], 0x41);
    });
  });

  test("serves the signature as text", async () => {
    await withServer({}, async (server) => {
      const response = await fetch(`${server.origin}/${SIGNATURE}`);

      assert.equal(response.status, 200);
      assert.equal(await response.text(), "trusted comment: fixture\n");
    });
  });

  test("rejects unknown files", async () => {
    await withServer({}, async (server) => {
      const response = await fetch(`${server.origin}/not-in-the-fixture.txt`);

      assert.equal(response.status, 404);
    });
  });

  test("rejects path traversal", async () => {
    await withServer({}, async (server) => {
      for (const attempt of [
        "/../package.json",
        "/..%2Fpackage.json",
        "/%2e%2e/package.json",
        "/C:/Windows/win.ini",
      ]) {
        const response = await fetch(`${server.origin}${attempt}`);

        assert.equal(response.status, 404, attempt);
      }
    });
  });
});

describe("updater-test-server: failure scenarios", () => {
  const statusScenarios = [
    ["manifest-404", "latest.json", 404],
    ["manifest-500", "latest.json", 500],
    ["artifact-404", ARTIFACT, 404],
    ["artifact-500", ARTIFACT, 500],
  ];

  for (const [scenario, file, status] of statusScenarios) {
    test(`${scenario} answers ${status} for ${file}`, async () => {
      await withServer({ scenario }, async (server) => {
        const response = await fetch(`${server.origin}/${file}`);

        assert.equal(response.status, status);
      });
    });
  }

  test("manifest-invalid-json serves JSON that cannot be parsed", async () => {
    await withServer({ scenario: "manifest-invalid-json" }, async (server) => {
      const response = await fetch(`${server.origin}/latest.json`);

      assert.equal(response.status, 200);
      assert.throws(() => JSON.parse("not json"));
      assert.equal(await response.text(), "not json");
    });
  });

  test("corrupt flips one byte of the artifact", async () => {
    await withServer({ scenario: "corrupt" }, async (server) => {
      const response = await fetch(`${server.origin}/${ARTIFACT}`);
      const body = Buffer.from(await response.arrayBuffer());
      const original = fs.readFileSync(path.join(root, ARTIFACT));

      assert.equal(body.length, original.length);
      const differences = body.findIndex(
        (byte, index) => byte !== original[index]
      );
      assert.ok(differences >= 0, "expected the served bytes to differ");
    });
  });

  test("truncate announces the full length then cuts the body", async () => {
    await withServer({ scenario: "truncate" }, async (server) => {
      const response = await fetch(`${server.origin}/${ARTIFACT}`);

      assert.equal(response.headers.get("content-length"), String(64 * 1024));
      await assert.rejects(response.arrayBuffer());
    });
  });

  test("disconnect drops the connection before the body is complete", async () => {
    await withServer({ scenario: "disconnect" }, async (server) => {
      const response = await fetch(`${server.origin}/${ARTIFACT}`);

      await assert.rejects(response.arrayBuffer());
    });
  });

  test("slow delays the body", async () => {
    await withServer({ scenario: "slow", latencyMs: 120 }, async (server) => {
      const started = Date.now();
      const response = await fetch(`${server.origin}/${ARTIFACT}`);
      await response.arrayBuffer();

      assert.ok(
        Date.now() - started >= 100,
        "expected the response to be delayed"
      );
    });
  });

  test("setScenario switches behaviour without a restart", async () => {
    await withServer({}, async (server) => {
      assert.equal((await fetch(`${server.origin}/latest.json`)).status, 200);

      server.setScenario("manifest-500");
      assert.equal((await fetch(`${server.origin}/latest.json`)).status, 500);

      server.setScenario("valid");
      assert.equal((await fetch(`${server.origin}/latest.json`)).status, 200);
    });
  });

  test("counts requests per path", async () => {
    await withServer({}, async (server) => {
      await fetch(`${server.origin}/latest.json`);
      await fetch(`${server.origin}/latest.json`);
      await fetch(`${server.origin}/${ARTIFACT}`);

      assert.deepEqual(server.stats(), {
        "/latest.json": 2,
        [`/${ARTIFACT}`]: 1,
      });
    });
  });
});
