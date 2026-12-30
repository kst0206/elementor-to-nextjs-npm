import { mkdir, writeFile, rm } from "node:fs/promises";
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
  await rm(outDir, { recursive: true, force: true });
  await W(outDir, "package.json", JSON.stringify({
    name: "converted-site", version: "0.1.0", private: true,
    scripts: { dev: "next dev", build: "next build", start: "next start" },
    dependencies: { next: "^15.0.0", react: "^19.0.0", "react-dom": "^19.0.0", ...(faithful ? { swiper: "^11.1.0" } : {}) },
    devDependencies: { typescript: "^5.6.0", "@types/node": "^22.0.0", "@types/react": "^19.0.0", "@types/react-dom": "^19.0.0" },
  }, null, 2) + "\n");
  await W(outDir, "tsconfig.json", JSON.stringify({
    compilerOptions: {
      target: "ES2017", lib: ["dom", "dom.iterable", "esnext"], allowJs: false, skipLibCheck: true,
      strict: true, noEmit: true, esModuleInterop: true, module: "esnext", moduleResolution: "bundler",
      resolveJsonModule: true, isolatedModules: true, jsx: "preserve", incremental: true,
      plugins: [{ name: "next" }],
    },
    include: ["next-env.d.ts", "**/*.ts", "**/*.tsx", ".next/types/**/*.ts"],
    exclude: ["node_modules"],
  }, null, 2) + "\n");
  await W(outDir, "next.config.mjs", `/** Static export: output is plain HTML/CSS/JS in ./out */
const nextConfig = { output: "export", images: { unoptimized: true }, trailingSlash: true };
export default nextConfig;
`);
  await W(outDir, ".gitignore", "node_modules\n.next\nout\n");
  if (!faithful) await W(outDir, "app/globals.css", globalsCss(site.kit));
  const firstTitle = pages[0]?.title ?? faithful?.pages[0]?.title ?? "Site";
  if (faithful) {
    await W(outDir, "app/layout.tsx", faithfulLayout(faithful, firstTitle));
  } else {
    await W(outDir, "app/layout.tsx", `import "./globals.css";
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
    await W(outDir, `${dir}/page.tsx`, generatePageTsx(p));
    await W(outDir, `${dir}/page.module.css`, generateCss(p));
  }
  if (faithful) {
    for (const [rel, src] of runtimeFiles()) await W(outDir, rel, src);
    if (faithful.headerHtml) await W(outDir, "components/Header.tsx", faithfulComponentTsx("Header", faithful.headerHtml));
    if (faithful.footerHtml) await W(outDir, "components/Footer.tsx", faithfulComponentTsx("Footer", faithful.footerHtml));
    const { perPage } = splitBodyClasses(faithful.pages);
    for (const [i, p] of faithful.pages.entries()) {
      const dir = p.slug === "home" ? "app" : `app/${p.slug}`;
      await W(outDir, `${dir}/page.tsx`, faithfulPageTsx(p, perPage[i]));
    }
  }
  const allSlugs = [
    ...pages.map((p) => p.slug),
    ...(faithful?.pages.map((p) => p.slug) ?? []),
  ];
  const sitemap = generateSitemap(allSlugs, extras.siteUrl);
  if (sitemap) await W(outDir, "public/sitemap.xml", sitemap);
  await W(outDir, "public/robots.txt", generateRobotsTxt(extras.siteUrl));
  for (const [rel, data] of extras.files ?? []) {
    if (rel.includes("..") || path.isAbsolute(rel)) continue; // never write outside the project
    await W(outDir, rel, data);
  }
}
