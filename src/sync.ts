import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { convertToProject } from "./index.js";

export interface SyncOptions {
  /** WordPress site URL (e.g. https://example.com or http://elementor-to-nextjs.local). */
  url: string;
  /** Read-only Bridge token (e2n_br_...) from WordPress Admin → Next.js Export → Settings. */
  token: string;
  /** Target Next.js project directory. */
  outDir: string;
  /** If true, fetch manifest and report changes without writing files. */
  checkOnly?: boolean;
}

export interface SyncResult {
  skipped: boolean;
  pages: number;
  changedPages: string[];
  report?: { supported: Record<string, number>; unsupported: Record<string, number>; warnings: string[] };
}

function normalizeSiteUrl(raw: string): string {
  const u = new URL(raw.trim());
  if (!/^https?:$/.test(u.protocol)) throw new Error("WordPress URL must start with http:// or https://");
  return u.origin + u.pathname.replace(/\/+$/, "");
}

async function bridgeGet<T>(base: string, route: string, token: string): Promise<T> {
  const url = `${base}/wp-json/e2n/v1${route}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* non-json */ }
  if (!res.ok) {
    throw new Error(data?.message || `Bridge API HTTP ${res.status} at ${route}`);
  }
  return data as T;
}

export function computeExportHash(payload: any): string {
  const relevant = {
    kit: payload?.kit ?? null,
    menus: payload?.menus ?? null,
    pages: Array.isArray(payload?.pages)
      ? payload.pages.map((p: any) => ({ id: p?.id, slug: p?.slug, title: p?.title, modified: p?.modified, elements: p?.elements }))
      : [],
  };
  return createHash("sha256").update(JSON.stringify(relevant)).digest("hex");
}

/**
 * Pulls complete Elementor site structure from the WordPress Bridge Plugin REST API
 * and generates a Next.js App Router project locally (no conversion server or MySQL needed).
 */
export async function syncFromWordPress(opts: SyncOptions): Promise<SyncResult> {
  const base = normalizeSiteUrl(opts.url);
  if (!opts.token) throw new Error("Missing Bridge token (pass --token or set E2N_BRIDGE_TOKEN).");
  const outDir = path.resolve(opts.outDir);
  const manifestPath = path.join(outDir, ".e2n-manifest.json");

  let prev: { hash?: string; pages?: Record<string, string> } = {};
  try { prev = JSON.parse(await readFile(manifestPath, "utf8")); } catch { /* first sync */ }

  const manifest = await bridgeGet<{ pages?: { slug: string; hash: string }[] }>(base, "/manifest", opts.token);
  const nextPagesMap: Record<string, string> = {};
  const changedPages: string[] = [];
  for (const p of manifest.pages ?? []) {
    nextPagesMap[p.slug] = p.hash;
    if (prev.pages?.[p.slug] !== p.hash) changedPages.push(p.slug);
  }
  const removedPages = Object.keys(prev.pages ?? {}).filter((s) => !(s in nextPagesMap));
  if (removedPages.length) changedPages.push(...removedPages.map((s) => `-${s}`));

  if (opts.checkOnly) {
    return { skipped: changedPages.length === 0, pages: Object.keys(nextPagesMap).length, changedPages };
  }

  const payload = await bridgeGet<any>(base, "/export", opts.token);
  const nextHash = computeExportHash(payload);
  if (prev.hash && prev.hash === nextHash) {
    return { skipped: true, pages: Array.isArray(payload.pages) ? payload.pages.length : 0, changedPages: [] };
  }

  const { report, pages } = await convertToProject(payload, outDir, { siteUrl: base });
  await mkdir(outDir, { recursive: true });
  await writeFile(
    manifestPath,
    JSON.stringify({ syncedAt: new Date().toISOString(), source: base, hash: nextHash, pages: nextPagesMap }, null, 2) + "\n",
  );
  await writeFile(path.join(outDir, "conversion-report.json"), JSON.stringify(report, null, 2) + "\n");
  return { skipped: false, pages: pages.length, changedPages, report };
}
