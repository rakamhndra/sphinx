/**
 * Loopback-only HTTP server for updater staging tests.
 *
 * It serves a directory containing `latest.json`, the installer and its `.sig`,
 * and can reproduce the failure modes the updater must survive (404, 500,
 * corrupt bytes, truncation, disconnection, latency).
 *
 * It intentionally has no "serve arbitrary directory" or "bind any interface"
 * option: the updater test surface must stay local and disposable.
 *
 * Usage:
 *   node scripts/updater-test-server.mjs --root ./staging --port 8787
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const SCENARIOS = [
  "valid",
  "manifest-404",
  "manifest-500",
  "manifest-invalid-json",
  "artifact-404",
  "artifact-500",
  "corrupt",
  "truncate",
  "disconnect",
  "slow",
];

const MIME = {
  ".json": "application/json; charset=utf-8",
  ".sig": "text/plain; charset=utf-8",
  ".exe": "application/octet-stream",
  ".msi": "application/octet-stream",
};

const delay = (milliseconds) =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

/**
 * Resolves a request path inside `root`, or `null` when it escapes.
 *
 * Rejects traversal, encoded traversal, absolute Windows paths and NUL bytes
 * before touching the filesystem.
 */
const resolveInsideRoot = (root, requestPath) => {
  let decoded;

  try {
    decoded = decodeURIComponent(requestPath.split("?")[0]);
  } catch {
    return null;
  }

  if (decoded.includes("\0")) {
    return null;
  }

  const segments = decoded.split(/[\\/]/);

  if (segments.includes("..")) {
    return null;
  }

  const withoutLeadingSlashes = decoded.replace(/^[/\\]+/, "");

  if (/^[a-zA-Z]:/.test(withoutLeadingSlashes)) {
    return null;
  }

  const base = path.resolve(root);
  const candidate = path.resolve(base, withoutLeadingSlashes);

  if (candidate !== base && !candidate.startsWith(`${base}${path.sep}`)) {
    return null;
  }

  return candidate;
};

/**
 * Starts the harness server.
 *
 * @param {object} options
 * @param {string} options.root Directory to serve.
 * @param {string} [options.scenario] One of `SCENARIOS`.
 * @param {number} [options.port] 0 picks a free port.
 * @param {number} [options.latencyMs] Delay used by the `slow` scenario.
 */
export const createUpdaterTestServer = async ({
  root,
  scenario = "valid",
  port = 0,
  latencyMs = 250,
}) => {
  if (!root) {
    throw new Error("createUpdaterTestServer requires a root directory");
  }

  if (!SCENARIOS.includes(scenario)) {
    throw new Error(`unknown scenario "${scenario}"`);
  }

  let activeScenario = scenario;
  const counts = new Map();

  const fail = (response, status) => {
    response.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
    response.end(`${status}\n`);
  };

  const serveFile = async (request, response, file) => {
    const extension = path.extname(file).toLowerCase();
    const contentType = MIME[extension] ?? "application/octet-stream";
    const isManifest = path.basename(file) === "latest.json";

    if (isManifest && activeScenario === "manifest-404") {
      return fail(response, 404);
    }

    if (isManifest && activeScenario === "manifest-500") {
      return fail(response, 500);
    }

    if (!isManifest && activeScenario === "artifact-404") {
      return fail(response, 404);
    }

    if (!isManifest && activeScenario === "artifact-500") {
      return fail(response, 500);
    }

    if (isManifest && activeScenario === "manifest-invalid-json") {
      response.writeHead(200, {
        "Content-Type": contentType,
        "Cache-Control": "no-store",
      });
      response.end("not json");
      return;
    }

    let body;

    try {
      body = fs.readFileSync(file);
    } catch {
      return fail(response, 404);
    }

    if (activeScenario === "slow") {
      await delay(latencyMs);
    }

    if (!isManifest && activeScenario === "corrupt") {
      const copy = Buffer.from(body);
      const index = Math.floor(copy.length / 2);

      if (copy.length > 0) {
        copy[index] ^= 0xff;
      }

      response.writeHead(200, {
        "Content-Type": contentType,
        "Content-Length": String(copy.length),
        "Cache-Control": "no-store",
      });
      response.end(copy);
      return;
    }

    if (!isManifest && activeScenario === "truncate") {
      const half = Math.floor(body.length / 2);

      response.writeHead(200, {
        "Content-Type": contentType,
        "Content-Length": String(body.length),
        "Cache-Control": "no-store",
      });
      response.write(body.subarray(0, half));
      setImmediate(() => response.destroy());
      return;
    }

    if (!isManifest && activeScenario === "disconnect") {
      response.writeHead(200, {
        "Content-Type": contentType,
        "Cache-Control": "no-store",
      });
      response.write(body.subarray(0, Math.min(1024, body.length)));
      setImmediate(() => response.destroy());
      return;
    }

    response.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": String(body.length),
      "Cache-Control": "no-store",
    });
    response.end(body);
  };

  const server = http.createServer(async (request, response) => {
    response.on("error", () => {});

    const requestPath = request.url ?? "/";
    const pathname = requestPath.split("?")[0];
    counts.set(pathname, (counts.get(pathname) ?? 0) + 1);

    if (pathname === "/health") {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(`${JSON.stringify({ ok: true })}\n`);
      return;
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      fail(response, 405);
      return;
    }

    const file = resolveInsideRoot(root, pathname);

    if (!file) {
      fail(response, 404);
      return;
    }

    await serveFile(request, response, file);
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });

  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;

  return {
    origin,
    port: address.port,
    scenario: () => activeScenario,
    setScenario: (next) => {
      if (!SCENARIOS.includes(next)) {
        throw new Error(`unknown scenario "${next}"`);
      }

      activeScenario = next;
    },
    stats: () => Object.fromEntries(counts),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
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
  const root = path.resolve(options.root ?? ".");
  const server = await createUpdaterTestServer({
    root,
    scenario: options.scenario ?? "valid",
    port: Number(options.port ?? 8787),
    latencyMs: Number(options.latency ?? 250),
  });

  process.stdout.write(
    `serving ${root} at ${server.origin} (scenario: ${server.scenario()})\n`
  );
};

// Run only when executed as a script, never when imported by a test.
if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  await main();
}
