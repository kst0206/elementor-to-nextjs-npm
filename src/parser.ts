import type { ElementorElement, IRNode, IRPage, Report, SiteInput } from "./types.js";
import * as S from "./styles.js";
import { sanitizeHtml } from "./sanitize.js";

const HEADING_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "div", "span", "p"]);

export function newReport(): Report {
  return { supported: {}, unsupported: {}, warnings: [] };
}
const bump = (o: Record<string, number>, k: string) => (o[k] = (o[k] ?? 0) + 1);
const cleanId = (id: string) => id.replace(/[^a-zA-Z0-9]/g, "");

/** Accepts a bare _elementor_data array or a full SiteInput. */
export function normalizeInput(raw: unknown): SiteInput {
  if (Array.isArray(raw)) return { pages: [{ slug: "home", title: "Home", elements: raw }] };
  const o = raw as any;
  if (o && Array.isArray(o.pages)) {
    if (o.pages.length === 0)
      throw new Error("The export contains 0 pages. In WordPress, make sure the page has Elementor content (open it in Elementor, add widgets, click Update), then export again.");
    return o as SiteInput;
  }
  if (o && Array.isArray(o.content)) {
    // Elementor template export: { title, type, content: [...] }
    return { pages: [{ slug: "home", title: o.title ?? "Home", elements: o.content }] };
  }
  throw new Error("Unrecognized input: expected an Elementor element array, a template export, or { pages: [...] }");
}

function node(el: ElementorElement, type: IRNode["type"], props: IRNode["props"], fn: Parameters<typeof S.collect>[0], children: IRNode[] = []): IRNode {
  const { styles, responsive } = S.collect(fn, el.settings ?? {});
  return { id: cleanId(el.id), type, props, styles, responsive, children };
}

export function parseElement(el: ElementorElement, report: Report): IRNode | null {
  // PHP encodes an empty settings array as [] instead of {}
  if (Array.isArray(el.settings)) el = { ...el, settings: {} };
  const s = el.settings ?? {};
  const kids = () => (el.elements ?? []).map((c) => parseElement(c, report)).filter((x): x is IRNode => !!x);

  // Legacy section/column are mapped onto flex containers.
  if (el.elType === "container" || el.elType === "section" || el.elType === "column") {
    bump(report.supported, el.elType);
    if (el.elType === "section") {
      const n = node(el, "container", { tag: "section" }, (st, d) => {
        const m = S.containerStyles({ ...st, flex_direction: "row", content_width: undefined }, d);
        m["flex-direction"] = "row";
        return m;
      }, kids());
      n.styles["flex-wrap"] = "wrap";
      return n;
    }
    if (el.elType === "column") {
      const pct = Number(s._column_size);
      const n = node(el, "container", { tag: "div" }, S.containerStyles, kids());
      n.styles["flex"] = pct > 0 ? `0 0 ${pct}%` : "1 1 0";
      n.styles["flex-direction"] = "column";
      return n;
    }
    return node(el, "container", { tag: s.html_tag && /^(div|section|header|footer|main|article|aside|nav)$/.test(s.html_tag) ? s.html_tag : "div" }, S.containerStyles, kids());
  }

  if (el.elType !== "widget") {
    bump(report.unsupported, el.elType);
    return null;
  }

  const w = el.widgetType ?? "unknown";
  switch (w) {
    case "heading": {
      bump(report.supported, w);
      const tag = HEADING_TAGS.has(s.header_size) ? s.header_size : "h2";
      return node(el, "heading", { tag, html: sanitizeHtml(s.title ?? ""), href: s.link?.url ? S.safeUrl(s.link.url) : undefined }, S.headingStyles);
    }
    case "text-editor": {
      bump(report.supported, w);
      return node(el, "text", { html: sanitizeHtml(s.editor ?? "") }, S.textStyles);
    }
    case "image": {
      bump(report.supported, w);
      const url = s.image?.url;
      if (!url) { report.warnings.push(`image ${el.id}: no URL`); }
      const n = node(el, "image", {
        src: url ? S.safeUrl(url) : "", alt: String(s.image?.alt ?? ""),
        href: s.link?.url ? S.safeUrl(s.link.url) : undefined,
      }, S.imageStyles);
      n.props.wrapper = S.collect(S.wrapperStyles, s);
      return n;
    }
    case "button": {
      bump(report.supported, w);
      const n = node(el, "button", {
        text: String(s.text ?? "Click here"), href: S.safeUrl(s.link?.url),
        external: !!s.link?.is_external,
      }, S.buttonStyles);
      n.props.wrapper = S.collect(S.wrapperStyles, s);
      return n;
    }
    case "spacer": bump(report.supported, w); return node(el, "spacer", {}, S.spacerStyles);
    case "divider": bump(report.supported, w); return node(el, "divider", {}, S.dividerStyles);
    case "icon": {
      bump(report.supported, w);
      report.warnings.push(`icon ${el.id}: icon fonts are not converted yet (placeholder emitted)`);
      return node(el, "icon", { icon: String(s.selected_icon?.value ?? "") }, S.iconStyles);
    }
    default:
      bump(report.unsupported, w);
      report.warnings.push(`widget "${w}" (${el.id}) is not supported; emitted placeholder`);
      return node(el, "unsupported", { widget: w }, () => ({}));
  }
}

export function parseSite(input: SiteInput, report = newReport()): IRPage[] {
  return input.pages.map((p) => ({
    slug: p.slug.replace(/^\/+|\/+$/g, "").replace(/[^a-zA-Z0-9/_-]/g, "") || "home",
    title: p.title, description: p.description,
    root: p.elements.map((e) => parseElement(e, report)).filter((x): x is IRNode => !!x),
  }));
}
