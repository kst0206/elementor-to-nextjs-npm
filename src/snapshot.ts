import { createHash } from "node:crypto";
import * as cheerio from "cheerio";
import { guardedFetch, type FetchPolicy } from "./net.js";
import type { FaithfulPage, FaithfulSite } from "./faithful.js";

export interface SnapshotInput { slug: string; title: string; description?: string; url: string }
export interface SnapshotResult {
  site: FaithfulSite;
  files: Map<string, Buffer | string>;
  /** slugs that could not be captured (fall back to the clean conversion) */
  failed: { slug: string; reason: string }[];
  widgets: Record<string, number>;
  warnings: string[];
}

const ASSET_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "ico", "woff", "woff2", "ttf", "otf", "eot"]);
const CT_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg", "image/avif": "avif", "font/woff": "woff", "font/woff2": "woff2", "font/ttf": "ttf", "font/otf": "otf" };
/** Widgets whose behaviour needs JavaScript that the generated runtime does not provide yet. */
const INTERACTIVE = ["slides", "nav-menu", "form", "testimonial-carousel", "media-carousel", "reviews", "countdown", "lottie", "popup", "search-form", "login", "image-gallery", "woocommerce"];

const ALLOWED_IFRAME_HOSTS = new Set(["www.youtube.com", "youtube.com", "www.youtube-nocookie.com", "player.vimeo.com"]);

const h = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 10);
const stripHash = (u: string) => u.split("#")[0];

export interface SnapshotOptions {
  policy: Omit<FetchPolicy, "maxBytes">;
  maxAssets?: number;
  maxAssetBytes?: number;
  maxCssBytes?: number;
}

export async function snapshotSite(inputs: SnapshotInput[], opts: SnapshotOptions): Promise<SnapshotResult> {
  const files = new Map<string, Buffer | string>();
  const warnings: string[] = [];
  const failed: SnapshotResult["failed"] = [];
  const widgets: Record<string, number> = {};
  const styles: FaithfulSite["styles"] = [];
  const seenStyle = new Set<string>();
  const assetMap = new Map<string, Promise<string | null>>(); // absolute URL -> "/assets/x.ext"
  const maxAssets = opts.maxAssets ?? 300;
  const origin = opts.policy.origin;

  // slug lookup so links between converted pages stay inside the new site
  const routes = new Map<string, string>();
  for (const p of inputs) { try { routes.set(new URL(p.url).pathname.replace(/\/+$/, "") || "/", p.slug); } catch { /* ignore */ } }
  const localHref = (abs: URL): string | null => {
    if (abs.origin !== origin) return null;
    const slug = routes.get(abs.pathname.replace(/\/+$/, "") || "/");
    if (!slug) return null;
    return (slug === "home" ? "/" : `/${slug}/`) + abs.search + abs.hash;
  };

  let active = 0; const waiters: (() => void)[] = [];
  const limit = async <T>(fn: () => Promise<T>): Promise<T> => {
    while (active >= 6) await new Promise<void>((r) => waiters.push(r));
    active++;
    try { return await fn(); } finally { active--; waiters.shift()?.(); }
  };

  /** Downloads a same-origin image/font once and returns its new site path. */
  const asset = (abs: string): Promise<string | null> => {
    const key = stripHash(abs);
    let p = assetMap.get(key);
    if (!p) {
      if (assetMap.size >= maxAssets) {
        warnings.push("Asset limit reached; some files still point to the original site");
        return Promise.resolve(null);
      }
      p = (async () => {
        try {
          const r = await limit(() => guardedFetch(key, { ...opts.policy, maxBytes: opts.maxAssetBytes ?? 15 * 1024 * 1024 }));
          const pathExt = (new URL(key).pathname.split(".").pop() ?? "").toLowerCase();
          const ext = ASSET_EXT.has(pathExt) ? pathExt : CT_EXT[r.contentType.split(";")[0].trim()];
          if (!ext) return null; // not an image/font: leave the original URL in place
          const rel = `public/assets/${h(key)}.${ext}`;
          files.set(rel, r.buf);
          return `/assets/${h(key)}.${ext}`;
        } catch (e: any) { warnings.push(`Asset not copied (${new URL(key).pathname}): ${e.message}`); return null; }
      })();
      assetMap.set(key, p);
    }
    return p;
  };

  /** Rewrites url(...) references in CSS: same-origin files are copied in parallel, the rest made absolute. */
  const rewriteCss = async (css: string, base: string): Promise<string> => {
    const re = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g;
    const tasks = new Map<string, Promise<string>>();
    for (const m of css.matchAll(re)) {
      const ref = m[2].trim();
      if (tasks.has(ref) || /^(data:|#|about:)/i.test(ref)) continue;
      let abs: URL; try { abs = new URL(ref, base); } catch { continue; }
      if (!/^https?:$/.test(abs.protocol)) continue;
      const absStr = abs.toString();
      tasks.set(ref, abs.origin === origin ? asset(absStr).then((l) => l ?? absStr) : Promise.resolve(absStr));
    }
    const found = new Map<string, string>(
      await Promise.all([...tasks.entries()].map(async ([ref, p]) => [ref, await p] as const)),
    );
    return css.replace(re, (all, q, ref) => (found.has(ref.trim()) ? `url(${q}${found.get(ref.trim())}${q})` : all));
  };

  const addStyleFile = async (name: string, css: string, base: string) => {
    const out = await rewriteCss(css, base);
    const file = `wp/${h(name)}.css`;
    files.set(`public/${file}`, out);
    styles.push({ file });
  };

  const pages: FaithfulPage[] = [];
  for (const input of inputs) {
    try {
      const page = await guardedFetch(input.url, { ...opts.policy, maxBytes: 8 * 1024 * 1024 });
      const $ = cheerio.load(page.buf.toString("utf8"));
      const base = page.url;

      // 1. stylesheets in document order
      for (const node of $("link[rel~='stylesheet'], style").toArray()) {
        const $n = $(node);
        const id = $n.attr("id") ?? "";
        if (/^(admin-bar|dashicons)/.test(id)) continue;
        if (node.tagName === "style") {
          const css = $n.text();
          if (!css.trim()) continue;
          const key = "inline:" + h(css);
          if (!seenStyle.has(key)) { seenStyle.add(key); await addStyleFile(key, css, base); }
          continue;
        }
        const href = $n.attr("href"); if (!href) continue;
        let abs: URL; try { abs = new URL(href, base); } catch { continue; }
        const key = stripHash(abs.toString());
        if (seenStyle.has(key)) continue;
        seenStyle.add(key);
        if (abs.origin !== origin) { if (/^https?:$/.test(abs.protocol)) styles.push({ href: abs.toString() }); continue; } // e.g. Google Fonts
        try {
          const r = await guardedFetch(key, { ...opts.policy, maxBytes: opts.maxCssBytes ?? 6 * 1024 * 1024 });
          await addStyleFile(key, r.buf.toString("utf8"), r.url);
        } catch (e: any) { warnings.push(`Stylesheet skipped (${abs.pathname}): ${e.message}`); }
      }

      // 2. markup cleanup
      $("script, noscript, link, style, template, object, embed, applet, base, meta, foreignObject, #wpadminbar").remove();
      $("iframe").each((_, el) => {
        const src = $(el).attr("src") ?? "";
        try {
          const u = new URL(src, base);
          if (u.protocol === "https:" && ALLOWED_IFRAME_HOSTS.has(u.hostname.toLowerCase())) {
            $(el).attr("sandbox", "allow-scripts allow-same-origin allow-presentation");
            return;
          }
        } catch { /* drop invalid iframe */ }
        $(el).remove();
      });
      $("*").each((_, el) => {
        for (const name of Object.keys((el as any).attribs ?? {})) {
          if (/^on/i.test(name) || name.toLowerCase() === "formaction") $(el).removeAttr(name);
        }
      });
      $("[href], [src], [xlink\\:href], [action]").each((_, el) => {
        for (const attr of ["href", "src", "xlink:href", "action"]) {
          const val = $(el).attr(attr);
          if (!val) continue;
          const compact = val.replace(/[\u0000-\u0020\u007f]+/g, "");
          if (/^(javascript|vbscript):/i.test(compact) || /^data:\s*text\/html/i.test(compact)) {
            $(el).removeAttr(attr);
          }
        }
      });
      // Elementor reveals these with JavaScript; without it they would stay hidden
      $(".e-con, .e-parent").addClass("e-lazyloaded");
      $(".elementor-invisible").removeClass("elementor-invisible");

      // 3. widgets report
      $("[data-widget_type]").each((_, el) => {
        const t = ($(el).attr("data-widget_type") ?? "").split(".")[0];
        if (t) widgets[t] = (widgets[t] ?? 0) + 1;
      });

      // 4. URLs: internal links, images, srcset, inline background images
      $("a[href]").each((_, el) => {
        const href = $(el).attr("href")!;
        if (/^(#|mailto:|tel:)/i.test(href)) return;
        try { const l = localHref(new URL(href, base)); l ? $(el).attr("href", l) : $(el).attr("href", new URL(href, base).toString()); } catch { /* keep */ }
      });
      const srcAttrs: [string, string][] = [["img", "src"], ["source", "src"], ["video", "poster"], ["video", "src"], ["audio", "src"], ["img", "data-src"]];
      for (const [tag, attr] of srcAttrs) {
        for (const el of $(`${tag}[${attr}]`).toArray()) {
          const v = $(el).attr(attr)!; if (/^data:/i.test(v)) continue;
          try { const abs = new URL(v, base); const local = abs.origin === origin ? await asset(abs.toString()) : null; $(el).attr(attr, local ?? abs.toString()); } catch { /* keep */ }
        }
      }
      for (const el of $("[srcset]").toArray()) {
        const parts = $(el).attr("srcset")!.split(",").map((s) => s.trim()).filter(Boolean);
        const out: string[] = [];
        for (const part of parts) {
          const [u, ...d] = part.split(/\s+/);
          try { const abs = new URL(u, base); const local = abs.origin === origin ? await asset(abs.toString()) : null; out.push([local ?? abs.toString(), ...d].join(" ")); } catch { out.push(part); }
        }
        $(el).attr("srcset", out.join(", "));
      }
      for (const el of $("[style*='url(']").toArray()) $(el).attr("style", await rewriteCss($(el).attr("style")!, base));

      const bodyClasses = ($("body").attr("class") ?? "").split(/\s+/).filter(Boolean);
      pages.push({ slug: input.slug, title: input.title, description: input.description, html: ($("body").html() ?? "").trim(), bodyClasses });
    } catch (e: any) {
      failed.push({ slug: input.slug, reason: String(e?.message ?? e) });
    }
  }

  const interactive = Object.keys(widgets).filter((w) => INTERACTIVE.some((i) => w === i || w.startsWith(i)));
  if (interactive.length) warnings.push(`Exact look keeps these widgets static (no JavaScript behaviour yet): ${interactive.join(", ")}`);
  return { site: { pages, styles }, files, failed, widgets, warnings };
}
