import { readFileSync } from "node:fs";
import * as cheerio from "cheerio";
import { htmlToJsx } from "./html-to-jsx.js";

/**
 * "Exact look" output: instead of translating Elementor settings to new CSS,
 * the rendered page markup and the original stylesheets are packaged into the
 * Next.js project. Network access (fetching pages, CSS, images) is the
 * caller's job; this module only turns the result into project files.
 */
export interface FaithfulPage {
  slug: string;
  title: string;
  description?: string;
  /** Sanitized inner HTML of <body> (scripts removed, URLs already rewritten). */
  html: string;
  /** Classes found on <body> in the source page. */
  bodyClasses: string[];
}

export interface FaithfulSite {
  pages: FaithfulPage[];
  /** Stylesheets in document order: local file under public/ or an external URL. */
  styles: { file?: string; href?: string }[];
  /** Optional shared header markup extracted into components/Header.tsx. */
  headerHtml?: string;
  /** Optional shared footer markup extracted into components/Footer.tsx. */
  footerHtml?: string;
}

const q = (v: unknown) => JSON.stringify(String(v ?? ""));
const safeClass = (c: string) => /^[\w-]+$/.test(c);

/** Classes present on every page go on <body>; the rest on a per-page wrapper. */
export function splitBodyClasses(pages: FaithfulPage[]) {
  const sets = pages.map((p) => p.bodyClasses.filter(safeClass));
  const common = sets.length ? sets[0].filter((c) => sets.every((s) => s.includes(c))) : [];
  return { common, perPage: sets.map((s) => s.filter((c) => !common.includes(c))) };
}

const HEADER_SEL =
  'header#site-header, header#masthead, [data-elementor-type="header"], .et-l--header, header.wp-block-template-part, header[role="banner"], header.site-header, body > header, #masthead';
const FOOTER_SEL =
  'footer#site-footer, footer#colophon, [data-elementor-type="footer"], .et-l--footer, footer.wp-block-template-part, footer[role="contentinfo"], footer.site-footer, body > footer, #colophon';

const normHtml = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * Extracts a shared <header> and <footer> into reusable Next.js components
 * (components/Header.tsx & components/Footer.tsx) when present across all pages,
 * removing duplicates from individual page.tsx files.
 */
export function extractSharedHeaderFooter(pages: FaithfulPage[]): {
  headerHtml?: string;
  footerHtml?: string;
  pages: FaithfulPage[];
} {
  if (!pages.length) return { pages };

  const docs = pages.map((p) => cheerio.load(p.html, null, false));
  const pickOne = ($: cheerio.CheerioAPI, sel: string) => {
    for (const part of sel.split(",").map((s) => s.trim())) {
      const cleanedPart = part.replace(/^body\s*>\s*/, "");
      const el = part.startsWith("body >")
        ? $.root().children(cleanedPart).first()
        : $(cleanedPart).first();
      if (el.length) return el;
    }
    return null;
  };

  const headers = docs.map(($) => pickOne($, HEADER_SEL));
  const footers = docs.map(($) => pickOne($, FOOTER_SEL));

  let headerHtml: string | undefined;
  let footerHtml: string | undefined;

  if (headers.every((h) => h && h.length)) {
    const htmls = headers.map((h) => cheerio.load("").html(h!));
    const ref = normHtml(htmls[0]);
    if (ref && htmls.every((x) => normHtml(x) === ref)) {
      headerHtml = htmls[0];
      headers.forEach((h) => h!.remove());
    }
  }

  if (footers.every((f) => f && f.length)) {
    const htmls = footers.map((f) => cheerio.load("").html(f!));
    const ref = normHtml(htmls[0]);
    if (ref && htmls.every((x) => normHtml(x) === ref)) {
      footerHtml = htmls[0];
      footers.forEach((f) => f!.remove());
    }
  }

  return {
    headerHtml,
    footerHtml,
    pages: pages.map((p, i) => ({ ...p, html: docs[i].html().trim() })),
  };
}

export function faithfulComponentTsx(name: "Header" | "Footer", html: string): string {
  const jsxBody = htmlToJsx(html, 2);
  return `export default function ${name}() {\n  return (\n${jsxBody}\n  );\n}\n`;
}

export function faithfulLayout(f: FaithfulSite, defaultTitle: string): string {
  const { common } = splitBodyClasses(f.pages);
  const links = f.styles
    .map((s) => (s.file ? `/${s.file}` : s.href))
    .filter((h): h is string => !!h && /^(\/|https:\/\/|http:\/\/)/.test(h))
    .map((h) => `        <link rel="stylesheet" href=${q(h)} />`)
    .join("\n");
  const headerImport = f.headerHtml ? `import Header from "../components/Header";\n` : "";
  const footerImport = f.footerHtml ? `import Footer from "../components/Footer";\n` : "";
  const headerTag = f.headerHtml ? `        <Header />\n` : "";
  const footerTag = f.footerHtml ? `        <Footer />\n` : "";
  return `import type { Metadata } from "next";
import ExactRuntime from "../components/ExactRuntime";
${headerImport}${footerImport}
export const metadata: Metadata = { title: ${q(defaultTitle)} };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
${links}
      </head>
      <body className=${q(common.join(" "))}>
${headerTag}        {children}
${footerTag}        <ExactRuntime />
      </body>
    </html>
  );
}
`;
}

export function faithfulPageTsx(p: FaithfulPage, wrapperClasses: string[]): string {
  const jsxBody = htmlToJsx(p.html, 3);
  const cls = wrapperClasses.length ? ` className=${q(wrapperClasses.join(" "))}` : "";
  return `import type { Metadata } from "next";

export const metadata: Metadata = {
  title: ${q(p.title)},${p.description ? `\n  description: ${q(p.description)},` : ""}
};

export default function Page() {
  return (
    <div${cls}>
${jsxBody}
    </div>
  );
}
`;
}

/** Runtime that brings captured Elementor widgets to life (kept as .txt so tsc does not compile it here). */
export function runtimeFiles(): Map<string, string> {
  const read = (n: string) => readFileSync(new URL(`./runtime/${n}`, import.meta.url), "utf8");
  return new Map([
    ["lib/elementor-runtime.ts", read("elementor-runtime.ts.txt")],
    ["components/ExactRuntime.tsx", read("ExactRuntime.tsx.txt")],
  ]);
}
