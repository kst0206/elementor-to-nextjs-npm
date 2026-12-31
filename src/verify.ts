import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";

export interface BrokenRef {
  file: string;
  ref: string;
}

export interface VerifyResult {
  pagesChecked: number;
  assetsChecked: number;
  brokenRefs: BrokenRef[];
  warnings: string[];
}

async function* walk(dir: string, rel = ""): AsyncGenerator<string> {
  const full = path.join(dir, rel);
  for (const e of await readdir(full, { withFileTypes: true })) {
    const r = rel ? path.posix.join(rel, e.name) : e.name;
    if (e.isDirectory()) yield* walk(dir, r);
    else if (e.isFile()) yield r;
  }
}

async function exists(p: string): Promise<boolean> {
  try { return (await stat(p)).isFile(); } catch { return false; }
}

function extractHtmlAssetRefs(html: string): string[] {
  const refs = new Set<string>();
  const srcRe = /\b(?:src|poster)\s*=\s*["'](\/[^"'#?]+)(?:[?#][^"']*)?["']/gi;
  for (const m of html.matchAll(srcRe)) {
    if (!m[1].startsWith("//")) refs.add(m[1]);
  }
  const linkRe = /<link\b[^>]*\brel\s*=\s*["'][^"']*stylesheet[^"']*["'][^>]*\bhref\s*=\s*["'](\/[^"'#?]+)(?:[?#][^"']*)?["']/gi;
  for (const m of html.matchAll(linkRe)) {
    if (!m[1].startsWith("//")) refs.add(m[1]);
  }
  return [...refs];
}

function extractCssAssetRefs(css: string): string[] {
  const refs = new Set<string>();
  const re = /url\(\s*['"]?(\/[^'")#?]+)(?:[?#][^'")]*)?['"]?\s*\)/gi;
  for (const m of css.matchAll(re)) {
    if (!m[1].startsWith("//")) refs.add(m[1]);
  }
  return [...refs];
}

/** Verifies a Next.js static export directory for broken local assets, empty pages, and robots.txt. */
export async function verifyStaticOutput(outDir: string): Promise<VerifyResult> {
  const brokenRefs: BrokenRef[] = [];
  const warnings: string[] = [];
  let pagesChecked = 0;
  let assetsChecked = 0;

  for await (const rel of walk(outDir)) {
    if (rel.startsWith("_next/")) continue;
    const isHtml = rel.endsWith(".html");
    const isCss = rel.endsWith(".css");
    if (!isHtml && !isCss) continue;
    if (isHtml && (rel === "404.html" || rel === "404/index.html")) continue;

    const full = path.join(outDir, rel);
    const text = await readFile(full, "utf8");
    const refs = isHtml ? extractHtmlAssetRefs(text) : extractCssAssetRefs(text);

    if (isHtml) {
      pagesChecked++;
      if (!text.trim() || text.length < 100) {
        warnings.push(`Page "${rel}" appears nearly empty.`);
      }
    }

    for (const ref of refs) {
      let decoded = ref;
      try { decoded = decodeURIComponent(ref); } catch { /* keep raw */ }
      const target = path.resolve(outDir, "." + decoded);
      if (!target.startsWith(path.resolve(outDir) + path.sep)) continue;
      assetsChecked++;
      if (!(await exists(target))) {
        brokenRefs.push({ file: rel, ref });
      }
    }
  }

  if (!(await exists(path.join(outDir, "robots.txt")))) {
    warnings.push("Missing public/robots.txt in static export.");
  }
  if (brokenRefs.length > 0) {
    warnings.push(`Found ${brokenRefs.length} broken local asset reference(s) in built output.`);
  }
  return { pagesChecked, assetsChecked, brokenRefs, warnings };
}
