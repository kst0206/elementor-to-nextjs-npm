import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { verifyStaticOutput } from "../src/verify.js";

test("verifyStaticOutput catches broken local assets and passes valid exports", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "e2n-verify-"));
  try {
    await mkdir(path.join(dir, "assets"), { recursive: true });
    await mkdir(path.join(dir, "wp"), { recursive: true });
    await writeFile(path.join(dir, "assets/ok.png"), "png");
    await writeFile(path.join(dir, "robots.txt"), "User-agent: *\nAllow: /\n");
    await writeFile(
      path.join(dir, "wp/style.css"),
      `.a{background:url("/assets/ok.png")} .b{background:url("/assets/missing.woff2")}`,
    );
    await writeFile(
      path.join(dir, "index.html"),
      `<!doctype html><html><head><link rel="stylesheet" href="/wp/style.css"></head><body><img src="/assets/ok.png"><img src="/assets/missing.png"><p>Content padding to ensure page length exceeds empty threshold.</p></body></html>`,
    );

    const res = await verifyStaticOutput(dir);
    assert.equal(res.pagesChecked, 1);
    assert.equal(res.brokenRefs.length, 2);
    assert.ok(res.brokenRefs.some((b) => b.ref === "/assets/missing.png"));
    assert.ok(res.brokenRefs.some((b) => b.ref === "/assets/missing.woff2"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
