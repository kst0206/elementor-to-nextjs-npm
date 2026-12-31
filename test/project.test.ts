import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { writeProject } from "../src/project.js";
import { runtimeFiles } from "../src/faithful.js";

test("writeProject merge mode preserves custom files and cleans stale generated routes", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "e2n-merge-"));
  try {
    await mkdir(path.join(dir, "custom"), { recursive: true });
    await writeFile(path.join(dir, "custom/keep.ts"), "export const keep = true;\n");
    await writeFile(path.join(dir, ".env"), "SECRET=123\n");

    await writeProject(dir, [], { pages: [] }, {
      merge: true,
      faithful: {
        pages: [
          { slug: "home", title: "Home", html: "<main><h1>Home</h1></main>", bodyClasses: [] },
          { slug: "old-page", title: "Old", html: "<main><h1>Old</h1></main>", bodyClasses: [] },
        ],
        styles: [],
      },
    });

    assert.equal(await readFile(path.join(dir, "custom/keep.ts"), "utf8"), "export const keep = true;\n");
    assert.equal(await readFile(path.join(dir, ".env"), "utf8"), "SECRET=123\n");
    assert.match(await readFile(path.join(dir, "app/old-page/page.tsx"), "utf8"), /Old/);

    // Second merge without old-page removes stale route while preserving custom files.
    await writeProject(dir, [], { pages: [] }, {
      merge: true,
      faithful: {
        pages: [{ slug: "home", title: "Home", html: "<main><h1>Updated</h1></main>", bodyClasses: [] }],
        styles: [],
      },
    });

    assert.match(await readFile(path.join(dir, "app/page.tsx"), "utf8"), /Updated/);
    await assert.rejects(readFile(path.join(dir, "app/old-page/page.tsx"), "utf8"));
    assert.equal(await readFile(path.join(dir, "custom/keep.ts"), "utf8"), "export const keep = true;\n");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("writeProject ssr mode emits SSR next.config, /api/revalidate route, and .env.example", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "e2n-ssr-"));
  try {
    await writeProject(dir, [], { pages: [] }, {
      ssr: true,
      faithful: {
        pages: [{ slug: "home", title: "Home", html: "<main><h1>SSR</h1></main>", bodyClasses: [] }],
        styles: [],
      },
    });
    const nextCfg = await readFile(path.join(dir, "next.config.mjs"), "utf8");
    assert.ok(!nextCfg.includes('output: "export"'));
    const route = await readFile(path.join(dir, "app/api/revalidate/route.ts"), "utf8");
    assert.match(route, /revalidatePath/);
    assert.match(route, /timingSafeEqual/);
    const envEx = await readFile(path.join(dir, ".env.example"), "utf8");
    assert.match(envEx, /E2N_REVALIDATE_SECRET/);
    assert.match(await readFile(path.join(dir, "app/api/auth/login/route.ts"), "utf8"), /e2n_session/);
    assert.match(await readFile(path.join(dir, "app/api/auth/logout/route.ts"), "utf8"), /maxAge:\s*0/);
    assert.match(await readFile(path.join(dir, "app/api/auth/me/route.ts"), "utf8"), /\/auth\/me/);
    assert.match(await readFile(path.join(dir, "app/api/forms/route.ts"), "utf8"), /\/e2n\/v1\/forms/);
    assert.match(await readFile(path.join(dir, "app/login/page.tsx"), "utf8"), /\/api\/auth\/login/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("runtime includes theme-agnostic mobile menu toggle and form auto-wiring", () => {
  const rt = runtimeFiles().get("lib/elementor-runtime.ts")!;
  assert.ok(rt.includes("initMobileMenus"));
  assert.ok(rt.includes("initForms"));
  assert.ok(rt.includes("site-navigation-toggle"));
  assert.ok(rt.includes("elementor-menu-toggle"));
  assert.ok(rt.includes("main-header-menu-toggle"));
  assert.ok(rt.includes("aria-controls"));
});
