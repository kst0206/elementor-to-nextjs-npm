import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createWpClient } from "../src/wp.js";

let server: http.Server;
let origin = "";

before(async () => {
  server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url === "/wp-json/e2n/v1/types") {
      res.end(JSON.stringify({ types: [{ slug: "portfolio", name: "Portfolio", singular: "Project", rest_base: "portfolio", hierarchical: false, has_archive: true }] }));
      return;
    }
    if (req.url === "/wp-json/e2n/v1/taxonomies") {
      res.end(JSON.stringify({ taxonomies: [{ slug: "category", name: "Categories", object_types: ["post"], hierarchical: true, terms: [{ id: 1, slug: "news", name: "News", count: 2, parent: 0 }] }] }));
      return;
    }
    if (req.url?.startsWith("/wp-json/e2n/v1/posts?type=portfolio")) {
      res.end(JSON.stringify({
        type: "portfolio",
        items: [{ id: 9, type: "portfolio", slug: "site-redesign", title: "Site Redesign", excerpt: "Case study", content: "<p>Done</p>", date: "2026-12-31", modified: "2026-12-31", link: `${origin}/portfolio/site-redesign/` }],
      }));
      return;
    }
    if (req.url?.startsWith("/wp-json/wp/v2/search")) {
      res.end(JSON.stringify([{ id: 9, title: "Site Redesign", url: `${origin}/portfolio/site-redesign/`, subtype: "portfolio" }]));
      return;
    }
    res.end(JSON.stringify([]));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

test("createWpClient fetches custom post types, taxonomies, items, and search results", async () => {
  const wp = createWpClient({ url: origin, token: "e2n_br_test" });
  const types = await wp.getPostTypes();
  assert.equal(types[0].slug, "portfolio");

  const tax = await wp.getTaxonomies();
  assert.equal(tax[0].terms[0].slug, "news");

  const items = await wp.getPosts("portfolio");
  assert.equal(items.length, 1);
  assert.equal(items[0].slug, "site-redesign");

  const one = await wp.getPostBySlug("site-redesign", "portfolio");
  assert.equal(one?.title, "Site Redesign");

  const results = await wp.search("redesign");
  assert.equal(results[0].type, "portfolio");
});
