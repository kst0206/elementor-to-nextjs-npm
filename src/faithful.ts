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
}

const q = (v: unknown) => JSON.stringify(String(v ?? ""));
const safeClass = (c: string) => /^[\w-]+$/.test(c);

/** Classes present on every page go on <body>; the rest on a per-page wrapper. */
export function splitBodyClasses(pages: FaithfulPage[]) {
  const sets = pages.map((p) => p.bodyClasses.filter(safeClass));
  const common = sets.length ? sets[0].filter((c) => sets.every((s) => s.includes(c))) : [];
  return { common, perPage: sets.map((s) => s.filter((c) => !common.includes(c))) };
}

export function faithfulLayout(f: FaithfulSite, defaultTitle: string): string {
  const { common } = splitBodyClasses(f.pages);
  const links = f.styles
    .map((s) => (s.file ? `/${s.file}` : s.href))
    .filter((h): h is string => !!h && /^(\/|https:\/\/|http:\/\/)/.test(h))
    .map((h) => `        <link rel="stylesheet" href=${q(h)} />`)
    .join("\n");
  return `import type { Metadata } from "next";
import ExactRuntime from "../components/ExactRuntime";

export const metadata: Metadata = { title: ${q(defaultTitle)} };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
${links}
      </head>
      <body className=${q(common.join(" "))}>
        {children}
        <ExactRuntime />
      </body>
    </html>
  );
}
`;
}

import { readFileSync } from "node:fs";
import { htmlToJsx } from "./html-to-jsx.js";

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
