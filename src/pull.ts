import { createHash } from "node:crypto";
import * as cheerio from "cheerio";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { verifyWordPressAuth, type AuthOptions } from "./auth.js";
import { guardedFetch } from "./net.js";
import { snapshotSite, type SnapshotInput } from "./snapshot.js";
import { writeProject } from "./project.js";
import { newReport } from "./parser.js";
import { htmlToJsx } from "./html-to-jsx.js";
import { sanitizeHtml } from "./sanitize.js";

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
    let res = await fetch(url, {
      headers: { ...headers, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 404 && url.includes("/wp-json/")) {
      const [prefix, rest] = url.split("/wp-json/");
      const [pathname, qs] = rest.split("?");
      const sep = qs ? `&${qs}` : "";
      res = await fetch(`${prefix}/?rest_route=/${pathname}${sep}`, {
        headers: { ...headers, Accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
      });
    }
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
import typesData from "../data/types.json";
import taxonomiesData from "../data/taxonomies.json";

export const wpSite = siteData;
export const wpKit = kitData;
export const wpMenus = menusData;
export const wpPosts = postsData;
export const wpTypes = typesData;
export const wpTaxonomies = taxonomiesData;

export function getMenuBySlug(slug: string) {
  return (wpMenus as any[]).find((m) => m.slug === slug) ?? null;
}

export function getPostBySlug(slug: string) {
  return (wpPosts as any[]).find((p) => p.slug === slug) ?? null;
}
`;

function safeRouteSegment(slug: string): string {
  return slug.toLowerCase().replace(/[^a-z0-9-]/g, "") || "items";
}

function makeArchivePageTsx(routeSeg: string, title: string, dataImportPath: string, ssr: boolean): string {
  const revLine = ssr ? `export const revalidate = 60;\n\n` : "";
  return `import Link from "next/link";
import type { Metadata } from "next";
import items from ${JSON.stringify(dataImportPath)};

export const metadata: Metadata = {
  title: ${JSON.stringify(title)},
};

${revLine}export default function Page() {
  const list: any[] = Array.isArray(items) ? items : [];
  return (
    <main style={{ maxWidth: "1100px", margin: "0 auto", padding: "48px 20px" }}>
      <h1>${title.replace(/[<>]/g, "")}</h1>
      <div style={{ display: "grid", gap: "24px", marginTop: "24px" }}>
        {list.map((item: any) => (
          <article key={String(item.id ?? item.slug)} style={{ border: "1px solid #e5e7eb", borderRadius: "8px", padding: "20px" }}>
            <h2 style={{ margin: "0 0 8px" }}>
              <Link href={\`/${routeSeg}/\${item.slug}/\`}>
                {typeof item.title === "string" ? item.title : item.title?.rendered ?? item.slug}
              </Link>
            </h2>
            {item.excerpt ? (
              <p style={{ margin: 0, color: "#4b5563" }}>
                {typeof item.excerpt === "string" ? item.excerpt : String(item.excerpt?.rendered ?? "").replace(/<[^>]+>/g, "").trim()}
              </p>
            ) : null}
          </article>
        ))}
      </div>
    </main>
  );
}
`;
}

const RICH_CONTENT_TSX = `import React from "react";

const ALLOWED = new Set([
  "p", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6",
  "strong", "b", "em", "i", "u", "s", "small", "code", "pre",
  "ul", "ol", "li", "blockquote", "a", "img", "figure", "figcaption", "span", "div",
]);
const VOID = new Set(["br", "hr", "img"]);
const SAFE_URL = /^(https?:\\/\\/|\\/(?!\\/)|#|mailto:|tel:)/i;

function decode(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function parseProps(tag: string, raw: string, key: number): Record<string, any> {
  const props: Record<string, any> = { key };
  const re = /([a-zA-Z_:][\\w:.-]*)(?:\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const k = m[1].toLowerCase();
    const v = decode(m[2] ?? m[3] ?? m[4] ?? "");
    if (k === "class") props.className = v;
    else if (k === "href" && tag === "a" && SAFE_URL.test(v)) props.href = v;
    else if (k === "src" && tag === "img" && SAFE_URL.test(v)) props.src = v;
    else if (k === "alt" && tag === "img") props.alt = v;
    else if (k === "title") props.title = v;
    else if (k === "target" && tag === "a" && v === "_blank") {
      props.target = "_blank";
      props.rel = "noopener noreferrer";
    }
  }
  return props;
}

function renderHtml(html: string): React.ReactNode[] {
  const clean = html.replace(/<!--([\\s\\S]*?)-->/g, "").replace(/<(script|style|iframe|object|embed)[^>]*>[\\s\\S]*?<\\/\\1>/gi, "");
  const root: { tag: string; props: Record<string, any>; children: any[] } = { tag: "root", props: {}, children: [] };
  const stack = [root];
  let key = 0;
  let i = 0;
  while (i < clean.length) {
    const lt = clean.indexOf("<", i);
    if (lt === -1) {
      const txt = decode(clean.slice(i));
      if (txt) stack[stack.length - 1].children.push(txt);
      break;
    }
    if (lt > i) {
      const txt = decode(clean.slice(i, lt));
      if (txt) stack[stack.length - 1].children.push(txt);
    }
    const gt = clean.indexOf(">", lt + 1);
    if (gt === -1) break;
    const token = clean.slice(lt + 1, gt);
    i = gt + 1;
    const m = /^\\s*(\\/)?\\s*([a-zA-Z][a-zA-Z0-9:-]*)([\\s\\S]*?)\\s*(\\/)?\\s*$/.exec(token);
    if (!m) continue;
    const isClose = m[1] === "/";
    const tag = m[2].toLowerCase();
    if (!ALLOWED.has(tag)) continue;
    if (isClose) {
      for (let s = stack.length - 1; s >= 1; s--) {
        if (stack[s].tag === tag) { stack.length = s; break; }
      }
      continue;
    }
    const node = { tag, props: parseProps(tag, m[3] ?? "", key++), children: [] as any[] };
    stack[stack.length - 1].children.push(node);
    if (!VOID.has(tag) && m[4] !== "/") stack.push(node);
  }
  const toEl = (n: any): React.ReactNode => {
    if (typeof n === "string") return n;
    if (VOID.has(n.tag)) return React.createElement(n.tag, n.props);
    return React.createElement(n.tag, n.props, ...n.children.map(toEl));
  };
  return root.children.map(toEl);
}

/** Renders sanitized WordPress post/CPT HTML as real React elements (zero dangerouslySetInnerHTML). */
export default function RichContent({ html }: { html: string }) {
  return <div className="e2n-rich-content">{renderHtml(html)}</div>;
}
`;

function makeDetailPageTsx(routeSeg: string, label: string, dataImportPath: string, ssr: boolean): string {
  const revLine = ssr ? `export const revalidate = 60;\n\n` : "";
  return `import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import RichContent from "../../../components/RichContent";
import items from ${JSON.stringify(dataImportPath)};

${revLine}function findItem(slug: string): any {
  const list: any[] = Array.isArray(items) ? items : [];
  return list.find((item: any) => item.slug === slug) ?? null;
}

export async function generateStaticParams() {
  const list: any[] = Array.isArray(items) ? items : [];
  return list.filter((i: any) => typeof i.slug === "string" && i.slug).map((i: any) => ({ slug: i.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const item = findItem(slug);
  if (!item) return { title: "Not Found" };
  return {
    title: typeof item.title === "string" ? item.title : item.title?.rendered ?? slug,
  };
}

export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const item = findItem(slug);
  if (!item) notFound();
  const title = typeof item.title === "string" ? item.title : item.title?.rendered ?? slug;
  const htmlContent = typeof item.content === "string"
    ? item.content
    : String(item.content?.rendered ?? "");
  return (
    <main style={{ maxWidth: "820px", margin: "0 auto", padding: "48px 20px" }}>
      <p><Link href="/${routeSeg}/">← Back to ${label.replace(/[<>]/g, "")}</Link></p>
      <h1>{title}</h1>
      {item.date ? <p style={{ color: "#6b7280" }}>{String(item.date).slice(0, 10)}</p> : null}
      <article style={{ marginTop: "24px", lineHeight: 1.7 }}>
        <RichContent html={htmlContent} />
      </article>
    </main>
  );
}
`;
}

// Keep htmlToJsx imported for future per-post rich JSX rendering.
void htmlToJsx;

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
  // Preserve subdirectory path (e.g. https://wpsandbox.wordpress.net/scope:abc) for WP REST API calls.
  const baseUrl = origin + startUrl.pathname.replace(/\/+$/, "");
  const maxPages = opts.maxPages ?? 50;
  const allowPrivate = opts.allowPrivate ?? true;

  // MANDATORY OWNERSHIP CHECK: prevents converting unauthorized third-party websites.
  const verified = await verifyWordPressAuth(baseUrl, opts, allowPrivate);

  let discovery: PullResult["discovery"] = "explicit";
  let inputs: SnapshotInput[] = [];

  // Merge Bridge Elementor pages with standard WP REST pages so non-Elementor pages (Gutenberg/Classic/Divi/etc.) are never skipped.
  if (opts.pages && opts.pages.length > 0) {
    inputs = opts.pages.map((p) => {
      const u = new URL(p, origin);
      const slug = slugFromUrl(u, origin);
      return { slug, title: slug === "home" ? "Home" : slug, url: u.toString() };
    });
  } else {
    const merged = new Map<string, SnapshotInput>();
    if (verified.method === "bridge-token" && Array.isArray(verified.manifest?.pages)) {
      for (const p of verified.manifest.pages) {
        if (typeof p?.url === "string" && p.url.startsWith("http")) {
          const slug = String(p.slug || "home");
          merged.set(slug, { slug, title: String(p.title || slug), url: String(p.url) });
        }
      }
      if (merged.size > 0) discovery = "bridge";
    }
    const viaWp = await discoverViaWpRest(baseUrl, allowPrivate, maxPages, verified.headers);
    if (viaWp && viaWp.length > 0) {
      if (merged.size === 0) discovery = "wp-rest";
      for (const p of viaWp) {
        if (!merged.has(p.slug)) merged.set(p.slug, p);
      }
    }
    inputs = [...merged.values()].slice(0, maxPages);

    if (inputs.length === 0) {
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

  // Authenticated fallback: when a site's WAF/CDN blocks direct HTML fetches (e.g. HTTP 403),
  // fetch the rendered markup over the authenticated Bridge REST API instead.
  if (snap.failed.length > 0 && verified.method === "bridge-token") {
    const stillFailed: typeof snap.failed = [];
    const seenStyleHrefs = new Set(snap.site.styles.map((s) => s.href).filter(Boolean));
    for (const f of snap.failed) {
      const rendered = await fetchJsonAuth(
        `${baseUrl}/wp-json/e2n/v1/rendered?slug=${encodeURIComponent(f.slug)}`,
        verified.headers,
      );
      if (rendered && typeof rendered.html === "string" && rendered.html.trim().length > 0) {
        if (Array.isArray(rendered.inlineStyles)) {
          for (const css of rendered.inlineStyles) {
            if (typeof css === "string" && css.trim()) {
              const hash = createHash("sha1").update(css).digest("hex").slice(0, 10);
              const file = `wp/bridge-${hash}.css`;
              if (!snap.files.has(`public/${file}`)) {
                snap.files.set(`public/${file}`, css);
                snap.site.styles.push({ file });
              }
            }
          }
        }
        if (Array.isArray(rendered.styles)) {
          for (const href of rendered.styles) {
            if (typeof href === "string" && /^https?:\/\//.test(href) && !seenStyleHrefs.has(href)) {
              seenStyleHrefs.add(href);
              snap.site.styles.push({ href });
            }
          }
        }
        snap.site.pages.push({
          slug: String(rendered.slug || f.slug),
          title: String(rendered.title || f.slug),
          description: rendered.description ? String(rendered.description) : undefined,
          html: sanitizeHtml(rendered.html),
          bodyClasses: Array.isArray(rendered.bodyClasses) ? rendered.bodyClasses.map(String) : [],
        });
        snap.warnings.push(`Page "${f.slug}" was fetched via authenticated Bridge /rendered API (direct HTML returned ${f.reason}).`);
      } else if (f.slug === "home") {
        // Sites without a static front page ("Your latest posts") have no single page_on_front ID.
        snap.site.pages.push({
          slug: "home",
          title: String(verified.manifest?.site?.name || "Home"),
          html: "",
          bodyClasses: ["home"],
        });
        snap.warnings.push(`No static front page configured for "home"; generated starter home route.`);
      } else {
        stillFailed.push(f);
      }
    }
    snap.failed = stillFailed;
  }

  // Pull structured WordPress data (site metadata, Elementor kit, menus, blog posts, CPTs, taxonomies)
  const extraFiles = new Map(snap.files);
  const bridgeExport =
    verified.method === "bridge-token" ? await fetchJsonAuth(`${baseUrl}/wp-json/e2n/v1/export`, verified.headers) : null;
  const bridgePostsRes =
    verified.method === "bridge-token" ? await fetchJsonAuth(`${baseUrl}/wp-json/e2n/v1/posts?type=post&per_page=100`, verified.headers) : null;
  const wpPostsRaw = Array.isArray(bridgePostsRes?.items)
    ? bridgePostsRes.items
    : await fetchJsonAuth(
        `${baseUrl}/wp-json/wp/v2/posts?per_page=100&_fields=id,slug,title,excerpt,content,date,modified,link`,
        verified.headers,
      );
  const posts = Array.isArray(wpPostsRaw) ? wpPostsRaw : [];
  const menus = Array.isArray(bridgeExport?.menus) ? bridgeExport.menus : [];
  const kit = bridgeExport?.kit ?? { colors: [], fonts: [] };
  const siteInfo = verified.manifest?.site ?? { url: baseUrl + "/", authMethod: verified.method };

  const skipTypes = new Set([
    "attachment", "nav_menu_item", "wp_block", "wp_template", "wp_template_part",
    "wp_navigation", "wp_global_styles", "wp_font_family", "wp_font_face",
    "elementor_library", "e-landing-page", "e-floating-buttons",
  ]);
  const bridgeTypesRes =
    verified.method === "bridge-token" ? await fetchJsonAuth(`${baseUrl}/wp-json/e2n/v1/types`, verified.headers) : null;
  let types: any[] = Array.isArray(bridgeTypesRes?.types) ? bridgeTypesRes.types : [];
  if (types.length === 0) {
    const wpTypesRaw = await fetchJsonAuth(`${baseUrl}/wp-json/wp/v2/types`, verified.headers);
    if (wpTypesRaw && typeof wpTypesRaw === "object") {
      types = Object.values(wpTypesRaw)
        .filter((t: any) => t?.slug && !skipTypes.has(t.slug))
        .map((t: any) => ({
          slug: String(t.slug),
          name: String(t.name ?? t.slug),
          singular: String(t.name ?? t.slug),
          rest_base: String(t.rest_base ?? t.slug),
          hierarchical: !!t.hierarchical,
          has_archive: true,
        }));
    }
  }

  const bridgeTaxRes =
    verified.method === "bridge-token" ? await fetchJsonAuth(`${baseUrl}/wp-json/e2n/v1/taxonomies`, verified.headers) : null;
  let taxonomies: any[] = Array.isArray(bridgeTaxRes?.taxonomies) ? bridgeTaxRes.taxonomies : [];
  if (taxonomies.length === 0) {
    const wpTaxRaw = await fetchJsonAuth(`${baseUrl}/wp-json/wp/v2/taxonomies`, verified.headers);
    if (wpTaxRaw && typeof wpTaxRaw === "object") {
      taxonomies = Object.values(wpTaxRaw)
        .filter((t: any) => t?.slug && t.slug !== "post_format")
        .map((t: any) => ({
          slug: String(t.slug),
          name: String(t.name ?? t.slug),
          object_types: Array.isArray(t.types) ? t.types : [],
          hierarchical: !!t.hierarchical,
          terms: [],
        }));
    }
  }

  extraFiles.set("data/site.json", JSON.stringify(siteInfo, null, 2) + "\n");
  extraFiles.set("data/kit.json", JSON.stringify(kit, null, 2) + "\n");
  extraFiles.set("data/menus.json", JSON.stringify(menus, null, 2) + "\n");
  extraFiles.set("data/posts.json", JSON.stringify(posts, null, 2) + "\n");
  extraFiles.set("data/types.json", JSON.stringify(types, null, 2) + "\n");
  extraFiles.set("data/taxonomies.json", JSON.stringify(taxonomies, null, 2) + "\n");
  extraFiles.set("lib/wordpress.ts", WP_HELPER_TS);
  extraFiles.set("components/RichContent.tsx", RICH_CONTENT_TSX);

  // Auto-generate dynamic Next.js App Router blog routes when posts exist.
  const pageSlugs = new Set(snap.site.pages.map((p) => p.slug));
  if (posts.length > 0 && !pageSlugs.has("blog")) {
    extraFiles.set("app/blog/page.tsx", makeArchivePageTsx("blog", "Blog", "../../data/posts.json", !!opts.ssr));
    extraFiles.set("app/blog/[slug]/page.tsx", makeDetailPageTsx("blog", "Blog", "../../../data/posts.json", !!opts.ssr));
  }

  // Discover & generate routes for any public custom post types (works with or without Bridge plugin).
  for (const t of types) {
    const slug = String(t?.slug ?? "");
    if (!slug || slug === "post" || slug === "page" || pageSlugs.has(slug) || skipTypes.has(slug)) continue;
    const restBase = String(t?.rest_base || slug);
    const cptRes =
      verified.method === "bridge-token"
        ? await fetchJsonAuth(`${baseUrl}/wp-json/e2n/v1/posts?type=${encodeURIComponent(slug)}&per_page=100`, verified.headers)
        : null;
    let items: any[] = Array.isArray(cptRes?.items) ? cptRes.items : [];
    if (items.length === 0) {
      const wpCptRaw = await fetchJsonAuth(
        `${baseUrl}/wp-json/wp/v2/${encodeURIComponent(restBase)}?per_page=100&status=publish`,
        verified.headers,
      );
      if (Array.isArray(wpCptRaw)) items = wpCptRaw;
    }
    if (items.length === 0) continue;
    const routeSeg = safeRouteSegment(slug);
    const label = String(t?.name ?? slug);
    const dataFile = `data/cpt/${routeSeg}.json`;
    extraFiles.set(dataFile, JSON.stringify(items, null, 2) + "\n");
    extraFiles.set(`app/${routeSeg}/page.tsx`, makeArchivePageTsx(routeSeg, label, `../../${dataFile}`, !!opts.ssr));
    extraFiles.set(`app/${routeSeg}/[slug]/page.tsx`, makeDetailPageTsx(routeSeg, label, `../../../${dataFile}`, !!opts.ssr));
  }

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
