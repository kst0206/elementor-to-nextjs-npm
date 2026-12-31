import { mkdir, readFile, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import type { IRPage, SiteInput } from "./types.js";
import { generateCss, generatePageTsx } from "./generator.js";
import {
  extractSharedHeaderFooter,
  faithfulComponentTsx,
  faithfulLayout,
  faithfulPageTsx,
  runtimeFiles,
  splitBodyClasses,
  type FaithfulSite,
} from "./faithful.js";

const W = async (root: string, rel: string, content: string | Buffer) => {
  const f = path.join(root, rel);
  await mkdir(path.dirname(f), { recursive: true });
  await writeFile(f, content);
};

function globalsCss(kit: SiteInput["kit"]): string {
  const vars: string[] = [];
  kit?.colors?.forEach((c, i) => {
    if (/^#[0-9a-f]{3,8}$/i.test(c.color)) vars.push(`  --color-${(c.id ?? "c" + i).replace(/[^\w-]/g, "")}: ${c.color};`);
  });
  kit?.fonts?.forEach((f, i) => {
    if (/^[\w\s-]+$/.test(f.family)) vars.push(`  --font-${(f.id ?? "f" + i).replace(/[^\w-]/g, "")}: "${f.family}", sans-serif;`);
  });
  return `:root {\n${vars.join("\n")}\n}\n
*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
img { max-width: 100%; height: auto; }
h1, h2, h3, h4, h5, h6, p { margin: 0; }
`;
}

export interface ProjectExtras {
  faithful?: FaithfulSite;
  /** Extra files to write (e.g. public/wp/0.css, public/assets/x.png), keyed by project-relative path. */
  files?: Map<string, Buffer | string>;
  /** Optional site origin/URL used for generating sitemap.xml and robots.txt. */
  siteUrl?: string;
  /** Non-destructive update mode: keep existing user files and only replace/clean generated files tracked in .e2n-manifest.json. */
  merge?: boolean;
  /** Generate an SSR/ISR-ready Next.js project (no output: "export") with /api/revalidate endpoint and .env.example. */
  ssr?: boolean;
}

const REVALIDATE_ROUTE_TS = `import { timingSafeEqual } from "node:crypto";
import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";

function isAuthorized(req: Request): boolean {
  const secret = process.env.E2N_REVALIDATE_SECRET ?? "";
  if (!secret) return false;
  const auth = req.headers.get("authorization") ?? "";
  const match = /^Bearer\\s+(\\S+)$/i.exec(auth);
  if (!match) return false;
  const a = Buffer.from(match[1]);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(req: Request) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  let body: { path?: string; paths?: string[] } = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const targets = Array.isArray(body.paths) ? body.paths : body.path ? [body.path] : ["/"];
  const revalidated: string[] = [];
  for (const p of targets) {
    if (typeof p === "string" && p.startsWith("/")) {
      revalidatePath(p);
      revalidated.push(p);
    }
  }
  return NextResponse.json({ revalidated, now: Date.now() });
}
`;

const ENV_EXAMPLE = `# WordPress origin (server-side only — never prefix secrets with NEXT_PUBLIC_)
WORDPRESS_URL=https://your-wordpress-site.com
E2N_BRIDGE_TOKEN=e2n_br_replace_me

# Secret used by POST /api/revalidate for on-demand ISR updates from WordPress
E2N_REVALIDATE_SECRET=replace_with_a_long_random_secret
`;

async function fileExists(p: string): Promise<boolean> {
  try {
    await readFile(p);
    return true;
  } catch {
    return false;
  }
}

const xmlEscape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

function normalizeOrigin(raw?: string): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return /^https?:$/.test(u.protocol) ? u.origin : null;
  } catch {
    return null;
  }
}

export function generateSitemap(slugs: string[], siteUrl?: string): string | null {
  const origin = normalizeOrigin(siteUrl);
  if (!origin) return null;
  const unique = [...new Set(slugs)];
  const urls = unique
    .map((slug) => {
      const route = slug === "home" ? "/" : `/${slug.replace(/^\/+|\/+$/g, "")}/`;
      return `  <url><loc>${xmlEscape(origin + route)}</loc></url>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

export function generateRobotsTxt(siteUrl?: string): string {
  const origin = normalizeOrigin(siteUrl);
  const lines = ["User-agent: *", "Allow: /"];
  if (origin) lines.push(`Sitemap: ${origin}/sitemap.xml`);
  return lines.join("\n") + "\n";
}

export async function writeProject(outDir: string, pages: IRPage[], site: SiteInput, extras: ProjectExtras = {}) {
  const rawFaithful = extras.faithful && extras.faithful.pages.length ? extras.faithful : undefined;
  const extracted = rawFaithful ? extractSharedHeaderFooter(rawFaithful.pages) : undefined;
  const faithful: FaithfulSite | undefined = rawFaithful
    ? {
        ...rawFaithful,
        pages: extracted!.pages,
        headerHtml: rawFaithful.headerHtml ?? extracted!.headerHtml,
        footerHtml: rawFaithful.footerHtml ?? extracted!.footerHtml,
      }
    : undefined;

  const merge = !!extras.merge;
  const ssr = !!extras.ssr;
  const manifestPath = path.join(outDir, ".e2n-manifest.json");
  let prevGenerated: string[] = [];
  if (merge) {
    try {
      const m = JSON.parse(await readFile(manifestPath, "utf8"));
      if (Array.isArray(m?.generatedFiles)) prevGenerated = m.generatedFiles.filter((x: unknown) => typeof x === "string");
    } catch { /* first merge */ }
    await mkdir(outDir, { recursive: true });
  } else {
    await rm(outDir, { recursive: true, force: true });
  }

  const written: string[] = [];
  const writeTracked = async (rel: string, content: string | Buffer, onlyIfMissing = false) => {
    if (rel.includes("..") || path.isAbsolute(rel)) return;
    if (onlyIfMissing && merge && (await fileExists(path.join(outDir, rel)))) return;
    await W(outDir, rel, content);
    written.push(rel);
  };

  await writeTracked("package.json", JSON.stringify({
    name: "converted-site", version: "0.1.0", private: true,
    scripts: { dev: "next dev", build: "next build", start: "next start" },
    dependencies: { next: "^15.0.0", react: "^19.0.0", "react-dom": "^19.0.0", ...(faithful ? { swiper: "^11.1.0" } : {}) },
    devDependencies: { typescript: "^5.6.0", "@types/node": "^22.0.0", "@types/react": "^19.0.0", "@types/react-dom": "^22.0.0" },
  }, null, 2) + "\n", true);
  await writeTracked("tsconfig.json", JSON.stringify({
    compilerOptions: {
      target: "ES2017", lib: ["dom", "dom.iterable", "esnext"], allowJs: false, skipLibCheck: true,
      strict: true, noEmit: true, esModuleInterop: true, module: "esnext", moduleResolution: "bundler",
      resolveJsonModule: true, isolatedModules: true, jsx: "preserve", incremental: true,
      plugins: [{ name: "next" }],
    },
    include: ["next-env.d.ts", "**/*.ts", "**/*.tsx", ".next/types/**/*.ts"],
    exclude: ["node_modules"],
  }, null, 2) + "\n", true);

  const nextConfig = ssr
    ? `/** SSR/ISR mode: supports live WordPress APIs, auth sessions, RBAC middleware, and /api/revalidate */
const nextConfig = { images: { unoptimized: true }, trailingSlash: true };
export default nextConfig;
`
    : `/** Static export: output is plain HTML/CSS/JS in ./out */
const nextConfig = { output: "export", images: { unoptimized: true }, trailingSlash: true };
export default nextConfig;
`;
  await writeTracked("next.config.mjs", nextConfig, true);
  await writeTracked(".gitignore", "node_modules\n.next\nout\n.env\n.env.local\n", true);

  if (ssr) {
    await writeTracked("app/api/revalidate/route.ts", REVALIDATE_ROUTE_TS, true);
    await writeTracked(".env.example", ENV_EXAMPLE, true);
  }

  if (!faithful) await writeTracked("app/globals.css", globalsCss(site.kit));
  const firstTitle = pages[0]?.title ?? faithful?.pages[0]?.title ?? "Site";
  if (faithful) {
    await writeTracked("app/layout.tsx", faithfulLayout(faithful, firstTitle));
  } else {
    await writeTracked("app/layout.tsx", `import "./globals.css";
import type { Metadata } from "next";

export const metadata: Metadata = { title: ${JSON.stringify(firstTitle)} };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
`);
  }
  for (const p of pages) {
    const dir = p.slug === "home" ? "app" : `app/${p.slug}`;
    await writeTracked(`${dir}/page.tsx`, generatePageTsx(p));
    await writeTracked(`${dir}/page.module.css`, generateCss(p));
  }
  if (faithful) {
    for (const [rel, src] of runtimeFiles()) await writeTracked(rel, src);
    if (faithful.headerHtml) await writeTracked("components/Header.tsx", faithfulComponentTsx("Header", faithful.headerHtml));
    if (faithful.footerHtml) await writeTracked("components/Footer.tsx", faithfulComponentTsx("Footer", faithful.footerHtml));
    const { perPage } = splitBodyClasses(faithful.pages);
    for (const [i, p] of faithful.pages.entries()) {
      const dir = p.slug === "home" ? "app" : `app/${p.slug}`;
      await writeTracked(`${dir}/page.tsx`, faithfulPageTsx(p, perPage[i]));
    }
  }
  const allSlugs = [
    ...pages.map((p) => p.slug),
    ...(faithful?.pages.map((p) => p.slug) ?? []),
  ];
  const sitemap = generateSitemap(allSlugs, extras.siteUrl);
  if (sitemap) await writeTracked("public/sitemap.xml", sitemap);
  await writeTracked("public/robots.txt", generateRobotsTxt(extras.siteUrl));
  for (const [rel, data] of extras.files ?? []) {
    await writeTracked(rel, data);
  }

  // Clean up previously generated files that are no longer emitted (safe: never touches user files).
  if (merge) {
    const currentSet = new Set(written);
    for (const oldRel of prevGenerated) {
      if (oldRel.includes("..") || path.isAbsolute(oldRel)) continue;
      if (["package.json", "tsconfig.json", "next.config.mjs", ".gitignore", ".env.example"].includes(oldRel)) continue;
      if (!currentSet.has(oldRel)) {
        await rm(path.join(outDir, oldRel), { force: true });
      }
    }
    await W(
      outDir,
      ".e2n-manifest.json",
      JSON.stringify({ updatedAt: new Date().toISOString(), ssr, generatedFiles: written }, null, 2) + "\n",
    );
  }
}
