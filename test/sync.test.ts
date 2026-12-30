import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { computeExportHash, syncFromWordPress } from "../src/sync.js";

const TOKEN = "e2n_br_testtoken1234567890";
let server: http.Server;
let baseUrl = "";
let title = "Hello";

before(async () => {
  server = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: "Unauthorized" }));
      return;
    }
    const payload = {
      format: "e2n/1",
      site: { name: "Test WP", url: baseUrl + "/" },
      kit: { colors: [{ id: "primary", color: "#111111" }], fonts: [] },
      menus: [],
      pages: [
        {
          id: 1,
          slug: "home",
          title,
          elements: [{ id: "h1", elType: "widget", widgetType: "heading", settings: { title } }],
        },
      ],
    };
    const hash = computeExportHash(payload);
    if (req.url === "/wp-json/e2n/v1/manifest") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ format: "e2n/1", pages: [{ slug: "home", hash }] }));
      return;
    }
    if (req.url === "/wp-json/e2n/v1/export") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

test("syncFromWordPress fetches full structure, writes project, and skips unchanged syncs", async () => {
  const outDir = await mkdtemp(path.join(os.tmpdir(), "e2n-sync-"));
  try {
    const first = await syncFromWordPress({ url: baseUrl, token: TOKEN, outDir });
    assert.equal(first.skipped, false);
    assert.equal(first.pages, 1);
    const pageTsx = await readFile(path.join(outDir, "app/page.tsx"), "utf8");
    assert.match(pageTsx, /Hello/);
    const robots = await readFile(path.join(outDir, "public/robots.txt"), "utf8");
    assert.match(robots, /Sitemap:/);

    const second = await syncFromWordPress({ url: baseUrl, token: TOKEN, outDir });
    assert.equal(second.skipped, true);

    title = "Updated";
    const check = await syncFromWordPress({ url: baseUrl, token: TOKEN, outDir, checkOnly: true });
    assert.equal(check.skipped, false);
    assert.deepEqual(check.changedPages, ["home"]);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
