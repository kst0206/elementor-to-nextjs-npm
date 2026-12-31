import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createWpFormsClient, triggerRevalidate } from "../src/forms.js";

let server: http.Server;
let origin = "";

before(async () => {
  server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url === "/wp-json/e2n/v1/forms" && req.method === "POST") {
      res.end(JSON.stringify({ ok: true, formId: "contact", mailed: true }));
      return;
    }
    if (req.url?.startsWith("/wp-json/e2n/v1/comments?post_id=7")) {
      res.end(JSON.stringify({
        comments: [{ id: 1, postId: 7, parent: 0, authorName: "Ada", content: "Great post!", date: "2026-12-31T00:00:00Z" }],
      }));
      return;
    }
    if (req.url === "/wp-json/e2n/v1/comments" && req.method === "POST") {
      res.end(JSON.stringify({ ok: true, id: 2, approved: false }));
      return;
    }
    if (req.url === "/api/revalidate" && req.headers.authorization === "Bearer sec_123") {
      res.end(JSON.stringify({ revalidated: ["/blog/"], now: 12345 }));
      return;
    }
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Unauthorized" }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

test("createWpFormsClient submits forms, fetches/posts comments, and triggerRevalidate calls ISR", async () => {
  const client = createWpFormsClient({ url: origin });
  const form = await client.submitForm({ formId: "contact", fields: { name: "Ada", email: "ada@example.com" } });
  assert.equal(form.ok, true);
  assert.equal(form.mailed, true);

  const comments = await client.getComments(7);
  assert.equal(comments.length, 1);
  assert.equal(comments[0].authorName, "Ada");

  const posted = await client.postComment({ postId: 7, authorName: "Bob", authorEmail: "bob@example.com", content: "Nice" });
  assert.equal(posted.ok, true);
  assert.equal(posted.approved, false);

  const rev = await triggerRevalidate({ appUrl: origin, secret: "sec_123", paths: ["/blog/"] });
  assert.deepEqual(rev.revalidated, ["/blog/"]);
});
