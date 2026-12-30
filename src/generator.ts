import type { CSSMap, IRNode, IRPage } from "./types.js";

const q = (v: unknown) => JSON.stringify(String(v ?? ""));
const cls = (n: IRNode) => `s.n${n.id}`;
const rule = (sel: string, m: CSSMap) =>
  Object.keys(m).length ? `${sel} {\n${Object.entries(m).map(([k, v]) => `  ${k}: ${v};`).join("\n")}\n}\n` : "";

export const BREAKPOINTS = { tablet: 1024, mobile: 767 };

function cssFor(n: IRNode, sel: string, out: { base: string; tablet: string; mobile: string }) {
  out.base += rule(sel, n.styles);
  out.tablet += rule(sel, n.responsive.tablet ?? {});
  out.mobile += rule(sel, n.responsive.mobile ?? {});
}

/** Collects the CSS Module for a page by walking the IR. */
export function generateCss(page: IRPage): string {
  const out = { base: "", tablet: "", mobile: "" };
  const walk = (n: IRNode) => {
    cssFor(n, `.n${n.id}`, out);
    if (n.props.wrapper) {
      const w = n.props.wrapper as { styles: CSSMap; responsive: IRNode["responsive"] };
      cssFor({ ...n, styles: w.styles, responsive: w.responsive }, `.w${n.id}`, out);
    }
    n.children.forEach(walk);
  };
  page.root.forEach(walk);
  let css = out.base;
  if (out.tablet) css += `\n@media (max-width: ${BREAKPOINTS.tablet}px) {\n${indent(out.tablet)}}\n`;
  if (out.mobile) css += `\n@media (max-width: ${BREAKPOINTS.mobile}px) {\n${indent(out.mobile)}}\n`;
  return css;
}
const indent = (t: string) => t.split("\n").map((l) => (l ? "  " + l : l)).join("\n");

function hasWrapperStyles(n: IRNode): boolean {
  const w = n.props.wrapper as { styles: CSSMap; responsive: IRNode["responsive"] } | undefined;
  if (!w) return false;
  return (
    Object.keys(w.styles).length > 0 ||
    Object.keys(w.responsive.tablet ?? {}).length > 0 ||
    Object.keys(w.responsive.mobile ?? {}).length > 0
  );
}

function jsx(n: IRNode, d: number): string {
  const pad = "  ".repeat(d);
  const needsWrap = hasWrapperStyles(n);
  const wrap = (inner: string) =>
    needsWrap
      ? `${pad}<div className={s.w${n.id}}>\n${inner}\n${pad}</div>`
      : inner;
  const p2 = needsWrap ? pad + "  " : pad;

  switch (n.type) {
    case "container": {
      const tag = n.props.tag;
      const kids = n.children.map((c) => jsx(c, d + 1)).join("\n");
      return `${pad}<${tag} className={${cls(n)}}>\n${kids}\n${pad}</${tag}>`;
    }
    case "heading": {
      const h = `<${n.props.tag} className={${cls(n)}} dangerouslySetInnerHTML={{ __html: ${q(n.props.html)} }} />`;
      return n.props.href ? `${pad}<a href=${q(n.props.href)}>${h}</a>` : `${pad}${h}`;
    }
    case "text":
      return `${pad}<div className={${cls(n)}} dangerouslySetInnerHTML={{ __html: ${q(n.props.html)} }} />`;
    case "image": {
      if (!n.props.src) return `${pad}{/* image ${n.id}: missing source */}`;
      const img = `<img className={${cls(n)}} src=${q(n.props.src)} alt=${q(n.props.alt)} loading="lazy" />`;
      return wrap(`${p2}${n.props.href ? `<a href=${q(n.props.href)}>${img}</a>` : img}`);
    }
    case "button": {
      const ext = n.props.external ? ` target="_blank" rel="noopener noreferrer"` : "";
      return wrap(`${p2}<a className={${cls(n)}} href=${q(n.props.href)}${ext}>{${q(n.props.text)}}</a>`);
    }
    case "spacer": return `${pad}<div className={${cls(n)}} aria-hidden="true" />`;
    case "divider": return `${pad}<hr className={${cls(n)}} />`;
    case "icon": return `${pad}<span className={${cls(n)}} data-icon=${q(n.props.icon)} aria-hidden="true" />`;
    default: return `${pad}{/* unsupported widget: ${String(n.props.widget).replace(/[^\w-]/g, "")} */}`;
  }
}

export function generatePageTsx(page: IRPage): string {
  const body = page.root.map((n) => jsx(n, 2)).join("\n");
  return `import s from "./page.module.css";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: ${q(page.title)},${page.description ? `\n  description: ${q(page.description)},` : ""}
};

export default function Page() {
  return (
    <main>
${body}
    </main>
  );
}
`;
}
