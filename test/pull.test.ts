import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pullSiteToNextjs } from "../src/pull.js";

const TOKEN = "e2n_br_validtoken1234567890";
const WP_USER = "admin";
const WP_APP_PASS = "xxxx xxxx xxxx xxxx";
const BASIC = "Basic " + Buffer.from(`${WP_USER}:${WP_APP_PASS}`).toString("base64");
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==", "base64");

let server: http.Server;
let origin = "";

before(async () => {
  server = http.createServer((req, res) => {
    const auth = req.headers.authorization;
    if (req.url === "/wp-json/e2n/v1/manifest") {
      if (auth !== `Bearer ${TOKEN}`) { res.writeHead(401); res.end(); return; }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        format: "e2n/1",
        site: { name: "Demo WP", url: origin + "/", theme: "Hello Elementor" },
        pages: [
          { id: 1, slug: "home", title: "Home Page", url: `${origin}/` },
          { id: 2, slug: "about", title: "About", url: `${origin}/about/` },
        ],
      }));
      return;
    }
    if (req.url === "/wp-json/e2n/v1/export") {
      if (auth !== `Bearer ${TOKEN}`) { res.writeHead(401); res.end(); return; }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        kit: { colors: [{ id: "primary", color: "#111111" }], fonts: [{ id: "body", family: "Inter" }] },
        menus: [{ id: 1, slug: "main", name: "Main", items: [{ id: 10, title: "About", url: `${origin}/about/` }] }],
      }));
      return;
    }
    if (req.url === "/wp-json/wp/v2/users/me?context=edit") {
      if (auth !== BASIC) { res.writeHead(401); res.end(); return; }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: 1, name: "Admin", slug: "admin", roles: ["administrator"], capabilities: { manage_options: true } }));
      return;
    }
    if (req.url?.startsWith("/wp-json/wp/v2/pages")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([
        { slug: "home", title: { rendered: "Home Page" }, link: `${origin}/`, excerpt: { rendered: "<p>Welcome</p>" } },
        { slug: "about", title: { rendered: "About" }, link: `${origin}/about/`, excerpt: { rendered: "" } },
      ]));
      return;
    }
    if (req.url?.startsWith("/wp-json/wp/v2/posts")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([{ id: 99, slug: "hello-world", title: { rendered: "Hello World" } }]));
      return;
    }
    if (req.url === "/" || req.url === "/about/") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<html><head><link rel="stylesheet" href="/site.css"></head><body class="wp-site"><main><h1>${req.url === "/" ? "Welcome Home" : "About Us"}</h1><img src="/logo.png" alt="logo"></main></body></html>`);
      return;
    }
    if (req.url === "/site.css") { res.writeHead(200, { "content-type": "text/css" }); res.end(`body{margin:0;color:#222}`); return; }
    if (req.url === "/logo.png") { res.writeHead(200, { "content-type": "image/png" }); res.end(PNG); return; }
    res.writeHead(404); res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

test("pullSiteToNextjs rejects unauthenticated requests", async () => {
  const outDir = await mkdtemp(path.join(os.tmpdir(), "e2n-pull-noauth-"));
  try {
    await assert.rejects(pullSiteToNextjs({ url: origin, outDir, allowPrivate: true }), /Authorization required/);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test("pullSiteToNextjs verifies Bridge token and exports full site data + pure React TSX", async () => {
  const outDir = await mkdtemp(path.join(os.tmpdir(), "e2n-pull-bridge-"));
  try {
    const res = await pullSiteToNextjs({ url: origin, token: TOKEN, outDir, allowPrivate: true });
    assert.equal(res.authMethod, "bridge-token");
    assert.equal(res.discovery, "bridge");
    assert.equal(res.pages.length, 2);
    assert.equal(res.postsCount, 1);
    assert.equal(res.menusCount, 1);
    const homeTsx = await readFile(path.join(outDir, "app/page.tsx"), "utf8");
    assert.match(homeTsx, /Welcome Home/);
    assert.ok(!homeTsx.includes("dangerouslySetInnerHTML") && !homeTsx.includes("content.html"));
    const menus = JSON.parse(await readFile(path.join(outDir, "data/menus.json"), "utf8"));
    assert.equal(menus[0].slug, "main");
    const helper = await readFile(path.join(outDir, "lib/wordpress.ts"), "utf8");
    assert.match(helper, /wpPosts/);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test("pullSiteToNextjs verifies WordPress Application Password auth", async () => {
  const outDir = await mkdtemp(path.join(os.tmpdir(), "e2n-pull-wpauth-"));
  try {
    const res = await pullSiteToNextjs({ url: origin, wpUser: WP_USER, wpAppPassword: WP_APP_PASS, outDir, allowPrivate: true });
    assert.equal(res.authMethod, "wp-app-password");
    assert.equal(res.discovery, "wp-rest");
    assert.equal(res.pages.length, 2);
    assert.equal(res.postsCount, 1);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
