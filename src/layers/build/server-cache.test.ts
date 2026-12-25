import { mkdirSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { dirname, join } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { tempProject } from "../../gate/testkit.ts";
import {
  handleRequest,
  startStaticServer,
  type BrotliCache,
  type StaticResponse,
} from "./server.ts";

const cleanups: (() => void | Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function makeDist(files: Record<string, string>): string {
  const project = tempProject();
  cleanups.push(project.cleanup);
  for (const [rel, body] of Object.entries(files)) {
    const target = join(project.dir, "dist", rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, body);
  }
  return join(project.dir, "dist");
}

function capture() {
  let status = 0;
  let body: Buffer = Buffer.alloc(0);
  const res: StaticResponse = {
    writeHead: (code) => {
      status = code;
    },
    end: (chunk) => {
      body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk ?? "");
    },
  };
  return { res, status: () => status, body: () => body };
}

function httpGet(url: string, headers: Record<string, string>): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        resolve(Buffer.concat(chunks));
      });
    });
    req.on("error", reject);
    req.end();
  });
}

describe("G1 static server brotli cache", () => {
  it("reuses cached brotli without re-compressing and invalidates on mtime or size change", () => {
    const dist = makeDist({ "index.html": "<h1>Cached brotli</h1>" });
    const file = join(dist, "index.html");
    const realRoot = realpathSync(dist);
    const resolved = realpathSync(file);
    const cache: BrotliCache = new Map();
    const req = { url: "/", headers: { "accept-encoding": "br" } };

    const first = capture();
    handleRequest(realRoot, req, first.res, undefined, cache);
    expect(first.status()).toBe(200);
    const stored = cache.get(resolved);
    expect(stored).toBeDefined();
    expect(first.body()).toBe(stored?.body);
    expect(brotliDecompressSync(first.body()).toString("utf8")).toBe("<h1>Cached brotli</h1>");

    const sentinel = Buffer.from("sentinel-cached");
    if (stored !== undefined) cache.set(resolved, { ...stored, body: sentinel });
    const hit = capture();
    handleRequest(realRoot, req, hit.res, undefined, cache);
    expect(hit.body()).toBe(sentinel);

    writeFileSync(file, "<h1>Fresh! brotli</h1>");
    const bumped = new Date(Date.now() + 5_000);
    utimesSync(file, bumped, bumped);
    const staleMtime = capture();
    handleRequest(realRoot, req, staleMtime.res, undefined, cache);
    expect(brotliDecompressSync(staleMtime.body()).toString("utf8")).toBe("<h1>Fresh! brotli</h1>");

    writeFileSync(file, "<h1>Updated longer body</h1>");
    utimesSync(file, bumped, bumped);
    const staleSize = capture();
    handleRequest(realRoot, req, staleSize.res, undefined, cache);
    expect(brotliDecompressSync(staleSize.body()).toString("utf8")).toBe(
      "<h1>Updated longer body</h1>",
    );

    const plain = capture();
    handleRequest(realRoot, { url: "/", headers: {} }, plain.res, undefined, cache);
    expect(plain.body().toString("utf8")).toBe("<h1>Updated longer body</h1>");

    const uncached = capture();
    handleRequest(realRoot, req, uncached.res);
    expect(brotliDecompressSync(uncached.body()).toString("utf8")).toBe(
      "<h1>Updated longer body</h1>",
    );
  });

  it("keeps repeated HTTP responses byte-identical with independent caches per server", async () => {
    const dist = makeDist({ "index.html": "<h1>Per-server cache</h1>" });
    const serverA = await startStaticServer(dist);
    const serverB = await startStaticServer(dist);
    cleanups.push(async () => {
      await serverA.close();
      await serverB.close();
    });
    const raw = await httpGet(`${serverA.origin}/`, { "accept-encoding": "identity" });
    expect(raw.toString("utf8")).toBe("<h1>Per-server cache</h1>");
    const first = await httpGet(`${serverA.origin}/`, { "accept-encoding": "br" });
    const second = await httpGet(`${serverA.origin}/`, { "accept-encoding": "br" });
    const other = await httpGet(`${serverB.origin}/`, { "accept-encoding": "br" });
    expect(second.equals(first)).toBe(true);
    expect(other.equals(first)).toBe(true);
  });
});
