import * as cheerio from "cheerio";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { verifyWordPressAuth, type AuthOptions } from "./auth.js";
import { guardedFetch } from "./net.js";
import { snapshotSite, type SnapshotInput } from "./snapshot.js";
import { writeProject } from "./project.js";
import { newReport } from "./parser.js";

export interface PullOptions extends AuthOptions {
  /** WordPress site URL (e.g. https://mysite.com or http://elementor-to-nextjs.local). */
  url: string;
  /** Output directory for the generated Next.js project. */
  outDir: string;
  /** Maximum pages to discover and convert (default: 50). */
  maxPages?: number;
  /** Allow fetching localhost / private / .local hosts (default: true for local CLI usage). */
  allowPrivate?: boolean;
  /** Optional explicit page paths/URLs to convert instead of auto-discovery. */
  pages?: string[];
  /** Non-destructive merge mode: preserve existing user files and only update generated files. */
  merge?: boolean;
  /** Generate SSR/ISR-ready Next.js config (no output: "export") with /api/revalidate and .env.example. */
  ssr?: boolean;
}

export interface PullResult {
  origin: string;
  authMethod: "bridge-token" | "wp-app-password";
  discovery: "bridge" | "wp-rest" | "sitemap" | "crawl" | "explicit";
  pages: { slug: string; title: string; url: string }[];
  postsCount: number;
  menusCount: number;
  failed: { slug: string; reason: string }[];
  warnings: string[];
}

const SKIP_EXT = /\.(?:png|jpe?g|gif|webp|svg|avif|ico|css|js|json|xml|pdf|zip|mp4|webm|mp3|woff2?|ttf|otf|eot)$/i;
const SKIP_PATH = /^\/(?:wp-admin|wp-login\.php|wp-json|wp-content\/|wp-includes\/|xmlrpc\.php|feed\/?)/i;

function slugFromUrl(u: URL, origin: string): string {
  if (u.origin !== origin) return "home";
  const cleaned = u.pathname.replace(/^\/+|\/+$/g, "").replace(/[^a-zA-Z0-9/_-]/g, "");
  return cleaned || "home";
}

function stripTags(s: string): string {
  return s.replace(/<[^>]+>/g, "").replace(/&#8211;|&ndash;/g, "–").replace(/&#8217;|&rsquo;/g, "’").replace(/&amp;/g, "&").trim();
}

async function fetchJsonAuth(url: string, headers: Record<string, string>): Promise<any | null> {
  try {
    const res = await fetch(url, {
      headers: { ...headers, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function discoverViaWpRest(origin: string, allowPrivate: boolean, maxPages: number, headers: Record<string, string>): Promise<SnapshotInput[] | null> {
  try {
    const list = await fetchJsonAuth(
      `${origin}/wp-json/wp/v2/pages?per_page=${Math.min(100, maxPages)}&status=publish&_fields=slug,title,link,excerpt`,
      headers,
    );
    if (!Array.isArray(list) || list.length === 0) return null;

    const homeUrl = origin + "/";
    const out: SnapshotInput[] = [];
    const seen = new Set<string>();
    for (const p of list) {
      if (typeof p?.link !== "string") continue;
      let u: URL;
      try { u = new URL(p.link); } catch { continue; }
      if (u.origin !== origin) continue;
      const isHome = u.pathname.replace(/\/+$/, "") === "";
      const slug = isHome ? "home" : (slugFromUrl(u, origin) || String(p.slug || "page"));
      if (seen.has(slug)) continue;
      seen.add(slug);
      out.push({
        slug,
        title: stripTags(String(p?.title?.rendered ?? slug)) || slug,
        description: stripTags(String(p?.excerpt?.rendered ?? "")) || undefined,
        url: u.toString(),
      });
    }
    if (!seen.has("home")) out.unshift({ slug: "home", title: "Home", url: homeUrl });
    return out.slice(0, maxPages);
  } catch {
    void allowPrivate;
    return null;
  }
}

async function discoverViaSitemap(origin: string, allowPrivate: boolean, maxPages: number): Promise<SnapshotInput[] | null> {
  for (const candidate of ["/sitemap_index.xml", "/wp-sitemap.xml", "/sitemap.xml"]) {
    try {
      const r = await guardedFetch(origin + candidate, { origin, allowPrivate, maxBytes: 4 * 1024 * 1024, timeoutMs: 8_000 });
      const xml = r.buf.toString("utf8");
      const locs = [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)].map((m) => m[1].trim());
      if (!locs.length) continue;
      const urls = new Set<string>();
      for (const loc of locs) {
        if (loc.endsWith(".xml") && urls.size < maxPages) {
          try {
            const sub = await guardedFetch(loc, { origin, allowPrivate, maxBytes: 4 * 1024 * 1024, timeoutMs: 8_000 });
            for (const m of sub.buf.toString("utf8").matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)) {
              const s = m[1].trim();
              if (!s.endsWith(".xml")) urls.add(s);
            }
          } catch { /* ignore */ }
        } else if (!loc.endsWith(".xml")) {
          urls.add(loc);
        }
      }
      const out: SnapshotInput[] = [];
      const seen = new Set<string>();
      for (const raw of urls) {
        if (out.length >= maxPages) break;
        let u: URL;
        try { u = new URL(raw); } catch { continue; }
        if (u.origin !== origin || SKIP_EXT.test(u.pathname) || SKIP_PATH.test(u.pathname)) continue;
        const slug = slugFromUrl(u, origin);
        if (seen.has(slug)) continue;
        seen.add(slug);
        out.push({ slug, title: slug === "home" ? "Home" : slug, url: u.toString() });
      }
      if (out.length) return out;
    } catch { /* try next */ }
  }
  return null;
}

async function discoverViaCrawl(startUrl: URL, origin: string, allowPrivate: boolean, maxPages: number): Promise<SnapshotInput[]> {
  const queue: string[] = [startUrl.toString()];
  const visited = new Set<string>();
  const out: SnapshotInput[] = [];

  while (queue.length && out.length < maxPages) {
    const current = queue.shift()!;
    let u: URL;
    try { u = new URL(current); } catch { continue; }
    u.hash = "";
    const key = u.origin + u.pathname.replace(/\/+$/, "");
    if (visited.has(key)) continue;
    visited.add(key);

    if (u.origin !== origin || SKIP_EXT.test(u.pathname) || SKIP_PATH.test(u.pathname)) continue;

    try {
      const r = await guardedFetch(u.toString(), { origin, allowPrivate, maxBytes: 8 * 1024 * 1024, timeoutMs: 12_000 });
      if (!r.contentType.toLowerCase().includes("text/html")) continue;
      const $ = cheerio.load(r.buf.toString("utf8"));
      const slug = slugFromUrl(u, origin);
      const title = $("title").first().text().trim() || (slug === "home" ? "Home" : slug);
      const description = $('meta[name="description"]').attr("content")?.trim() || undefined;
      out.push({ slug, title, description, url: r.url });

      $("a[href]").each((_, el) => {
        const href = $(el).attr("href") || "";
        if (!href || /^(#|mailto:|tel:|javascript:)/i.test(href)) return;
        try {
          const next = new URL(href, r.url);
          next.hash = "";
          if (next.origin === origin && !SKIP_EXT.test(next.pathname) && !SKIP_PATH.test(next.pathname)) {
            const nk = next.origin + next.pathname.replace(/\/+$/, "");
            if (!visited.has(nk)) queue.push(next.toString());
          }
        } catch { /* ignore */ }
      });
    } catch { /* ignore broken links */ }
  }
  return out;
}

const WP_HELPER_TS = `import siteData from "../data/site.json";
import kitData from "../data/kit.json";
import menusData from "../data/menus.json";
import postsData from "../data/posts.json";

export const wpSite = siteData;
export const wpKit = kitData;
export const wpMenus = menusData;
export const wpPosts = postsData;

export function getMenuBySlug(slug: string) {
  return (wpMenus as any[]).find((m) => m.slug === slug) ?? null;
}
`;

/**
 * Verifies ownership via Bridge token OR WordPress Application Password, then
 * converts the full WordPress/Elementor site (pages, posts, menus, kit, theme CSS,
 * assets) into a standalone Next.js 15 App Router project with pure React TSX.
 */
export async function pullSiteToNextjs(opts: PullOptions): Promise<PullResult> {
  const startUrl = new URL(opts.url.trim());
  if (!/^https?:$/.test(startUrl.protocol)) {
    throw new Error("Site URL must start with http:// or https://");
  }
  const origin = startUrl.origin;
  const maxPages = opts.maxPages ?? 50;
  const allowPrivate = opts.allowPrivate ?? true;

  // MANDATORY OWNERSHIP CHECK: prevents converting unauthorized third-party websites.
  const verified = await verifyWordPressAuth(origin, opts, allowPrivate);

  let discovery: PullResult["discovery"] = "explicit";
  let inputs: SnapshotInput[] = [];

  if (opts.pages && opts.pages.length > 0) {
    inputs = opts.pages.map((p) => {
      const u = new URL(p, origin);
      const slug = slugFromUrl(u, origin);
      return { slug, title: slug === "home" ? "Home" : slug, url: u.toString() };
    });
  } else if (verified.method === "bridge-token" && Array.isArray(verified.manifest?.pages)) {
    const publicPages = verified.manifest.pages.filter((p: any) => typeof p?.url === "string" && p.url.startsWith("http"));
    if (publicPages.length > 0) {
      discovery = "bridge";
      inputs = publicPages.slice(0, maxPages).map((p: any) => ({
        slug: String(p.slug || "home"),
        title: String(p.title || p.slug || "Page"),
        url: String(p.url),
      }));
    }
  }

  if (inputs.length === 0) {
    const viaWp = await discoverViaWpRest(origin, allowPrivate, maxPages, verified.headers);
    if (viaWp && viaWp.length > 0) {
      discovery = "wp-rest";
      inputs = viaWp;
    } else {
      const viaMap = await discoverViaSitemap(origin, allowPrivate, maxPages);
      if (viaMap && viaMap.length > 0) {
        discovery = "sitemap";
        inputs = viaMap;
      } else {
        discovery = "crawl";
        inputs = await discoverViaCrawl(startUrl, origin, allowPrivate, maxPages);
      }
    }
  }

  if (inputs.length === 0) {
    throw new Error(`No HTML pages could be discovered at ${origin}`);
  }

  // Pull full rendered HTML, theme + Elementor CSS, images, and fonts.
  const snap = await snapshotSite(inputs, { policy: { origin, allowPrivate } });

  // Pull structured WordPress data (site metadata, Elementor kit, menus, blog posts)
  const extraFiles = new Map(snap.files);
  const bridgeExport =
    verified.method === "bridge-token" ? await fetchJsonAuth(`${origin}/wp-json/e2n/v1/export`, verified.headers) : null;
  const wpPostsRaw = await fetchJsonAuth(
    `${origin}/wp-json/wp/v2/posts?per_page=100&_fields=id,slug,title,excerpt,content,date,modified,link`,
    verified.headers,
  );
  const posts = Array.isArray(wpPostsRaw) ? wpPostsRaw : [];
  const menus = Array.isArray(bridgeExport?.menus) ? bridgeExport.menus : [];
  const kit = bridgeExport?.kit ?? { colors: [], fonts: [] };
  const siteInfo = verified.manifest?.site ?? { url: origin + "/", authMethod: verified.method };

  extraFiles.set("data/site.json", JSON.stringify(siteInfo, null, 2) + "\n");
  extraFiles.set("data/kit.json", JSON.stringify(kit, null, 2) + "\n");
  extraFiles.set("data/menus.json", JSON.stringify(menus, null, 2) + "\n");
  extraFiles.set("data/posts.json", JSON.stringify(posts, null, 2) + "\n");
  extraFiles.set("lib/wordpress.ts", WP_HELPER_TS);

  const report = newReport();
  for (const [w, n] of Object.entries(snap.widgets)) report.supported[`exact:${w}`] = n;
  report.warnings.push(...snap.warnings);
  for (const f of snap.failed) report.warnings.push(`Page "${f.slug}" skipped: ${f.reason}`);

  const outDir = path.resolve(opts.outDir);
  await writeProject(outDir, [], { pages: [], kit }, {
    faithful: snap.site,
    files: extraFiles,
    siteUrl: origin,
    merge: opts.merge,
    ssr: opts.ssr,
  });
  await writeFile(path.join(outDir, "conversion-report.json"), JSON.stringify(report, null, 2) + "\n");

  return {
    origin,
    authMethod: verified.method,
    discovery,
    pages: snap.site.pages.map((p) => ({
      slug: p.slug,
      title: p.title,
      url: inputs.find((i) => i.slug === p.slug)?.url ?? origin,
    })),
    postsCount: posts.length,
    menusCount: menus.length,
    failed: snap.failed,
    warnings: report.warnings,
  };
}
