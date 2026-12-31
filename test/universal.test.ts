import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pullSiteToNextjs } from "../src/pull.js";

let server: http.Server;
let origin = "";
const BASIC = "Basic " + Buffer.from("admin:app-pass").toString("base64");

before(async () => {
  server = http.createServer((req, res) => {
    const auth = req.headers.authorization;
    if (req.url?.startsWith("/wp-json/wp/v2/users/me")) {
      if (auth !== BASIC) { res.writeHead(401); res.end(); return; }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: 1, name: "Admin", slug: "admin", roles: ["administrator"], capabilities: { manage_options: true } }));
      return;
    }
    if (req.url?.startsWith("/wp-json/wp/v2/pages")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([
        { slug: "home", title: { rendered: "Home" }, link: `${origin}/`, excerpt: { rendered: "" } },
        { slug: "about", title: { rendered: "About" }, link: `${origin}/about/`, excerpt: { rendered: "" } },
      ]));
      return;
    }
    if (req.url?.startsWith("/wp-json/wp/v2/types")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        post: { slug: "post", name: "Posts", rest_base: "posts" },
        page: { slug: "page", name: "Pages", rest_base: "pages" },
        portfolio: { slug: "portfolio", name: "Portfolio", rest_base: "portfolio" },
      }));
      return;
    }
    if (req.url?.startsWith("/wp-json/wp/v2/taxonomies")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        category: { slug: "category", name: "Categories", types: ["post"], hierarchical: true },
      }));
      return;
    }
    if (req.url?.startsWith("/wp-json/wp/v2/portfolio")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([
        { id: 5, slug: "demo-work", title: { rendered: "Demo Work" }, excerpt: { rendered: "<p>Nice</p>" }, content: { rendered: "<p><strong>Rich</strong> body</p>" }, date: "2026-12-31" },
      ]));
      return;
    }
    if (req.url?.startsWith("/wp-json/wp/v2/posts")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([]));
      return;
    }
    if (req.url === "/" || req.url === "/about/") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(
        `<html><head><link rel="stylesheet" href="/theme.css"></head>` +
        `<body class="wp-theme-twentytwentyfive">` +
        `<header class="wp-block-template-part"><a href="/">BlockBrand</a></header>` +
        `<main><h1>${req.url === "/" ? "Block Home" : "Block About"}</h1></main>` +
        `<footer class="wp-block-template-part"><p>Footer Text</p></footer>` +
        `</body></html>`,
      );
      return;
    }
    if (req.url === "/theme.css") {
      res.writeHead(200, { "content-type": "text/css" });
      res.end("body{margin:0}");
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

test("pullSiteToNextjs converts a non-Elementor block-theme WordPress site with CPTs and no Bridge plugin", async () => {
  const outDir = await mkdtemp(path.join(os.tmpdir(), "e2n-universal-"));
  try {
    const res = await pullSiteToNextjs({ url: origin, wpUser: "admin", wpAppPassword: "app-pass", outDir, ssr: true });
    assert.equal(res.authMethod, "wp-app-password");
    assert.equal(res.pages.length, 2);

    // Block theme header & footer extracted cleanly into shared components
    const header = await readFile(path.join(outDir, "components/Header.tsx"), "utf8");
    const footer = await readFile(path.join(outDir, "components/Footer.tsx"), "utf8");
    assert.match(header, /BlockBrand/);
    assert.match(footer, /Footer Text/);

    // Custom post type discovered & generated via standard WP REST API (no Bridge plugin needed!)
    const cptDetail = await readFile(path.join(outDir, "app/portfolio/[slug]/page.tsx"), "utf8");
    assert.match(cptDetail, /RichContent/);
    const cptData = JSON.parse(await readFile(path.join(outDir, "data/cpt/portfolio.json"), "utf8"));
    assert.equal(cptData[0].slug, "demo-work");

    // RichContent component emits real React elements (zero dangerouslySetInnerHTML prop)
    const rich = await readFile(path.join(outDir, "components/RichContent.tsx"), "utf8");
    assert.ok(!rich.includes("dangerouslySetInnerHTML="));
    assert.ok(!rich.includes("dangerouslySetInnerHTML:"));
    assert.match(rich, /React\.createElement/);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
