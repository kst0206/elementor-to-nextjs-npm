/**
 * Zero-dependency HTML-to-React-JSX compiler for Exact look mode.
 * Turns sanitized Elementor HTML into real TSX components (no content.html,
 * no dangerouslySetInnerHTML) while preserving classes, data-*, aria-*, SVGs,
 * and inline styles so the rendered page looks identical.
 */

const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input",
  "link", "meta", "param", "source", "track", "wbr",
]);

const SKIP_CONTENT_TAGS = new Set(["script", "style", "template", "noscript"]);

const ATTR_MAP: Record<string, string> = {
  class: "className",
  for: "htmlFor",
  tabindex: "tabIndex",
  readonly: "readOnly",
  maxlength: "maxLength",
  minlength: "minLength",
  colspan: "colSpan",
  rowspan: "rowSpan",
  srcset: "srcSet",
  crossorigin: "crossOrigin",
  autocomplete: "autoComplete",
  autofocus: "autoFocus",
  autoplay: "autoPlay",
  frameborder: "frameBorder",
  allowfullscreen: "allowFullScreen",
  referrerpolicy: "referrerPolicy",
  fetchpriority: "fetchPriority",
  playsinline: "playsInline",
  contenteditable: "contentEditable",
  spellcheck: "spellCheck",
  novalidate: "noValidate",
  enctype: "encType",
  inputmode: "inputMode",
  usemap: "useMap",
  datetime: "dateTime",
  cellpadding: "cellPadding",
  cellspacing: "cellSpacing",
  // SVG camelCase props
  viewbox: "viewBox",
  preserveaspectratio: "preserveAspectRatio",
  "fill-rule": "fillRule",
  "clip-rule": "clipRule",
  "clip-path": "clipPath",
  "stroke-width": "strokeWidth",
  "stroke-linecap": "strokeLinecap",
  "stroke-linejoin": "strokeLinejoin",
  "stroke-dasharray": "strokeDasharray",
  "stroke-dashoffset": "strokeDashoffset",
  "stroke-miterlimit": "strokeMiterlimit",
  "stroke-opacity": "strokeOpacity",
  "fill-opacity": "fillOpacity",
  "stop-color": "stopColor",
  "stop-opacity": "stopOpacity",
  "font-size": "fontSize",
  "font-family": "fontFamily",
  "font-weight": "fontWeight",
  "font-style": "fontStyle",
  "text-anchor": "textAnchor",
  "dominant-baseline": "dominantBaseline",
  "alignment-baseline": "alignmentBaseline",
  "vector-effect": "vectorEffect",
  "shape-rendering": "shapeRendering",
  "color-interpolation-filters": "colorInterpolationFilters",
  "xmlns:xlink": "xmlnsXlink",
  "xlink:href": "xlinkHref",
  "xml:space": "xmlSpace",
  "gradientunits": "gradientUnits",
  "gradienttransform": "gradientTransform",
  "patternunits": "patternUnits",
  "spreadmethod": "spreadMethod",
  "marker-start": "markerStart",
  "marker-mid": "markerMid",
  "marker-end": "markerEnd",
};

const BOOL_ATTRS = new Set([
  "hidden", "disabled", "checked", "open", "required", "multiple",
  "loop", "muted", "controls", "autoPlay", "playsInline", "allowFullScreen",
  "noValidate", "readOnly", "autoFocus", "inert", "defer", "async",
  "reversed", "default", "formNoValidate", "disableRemotePlayback", "itemScope",
]);

const NUMERIC_ATTRS = new Set(["tabIndex", "colSpan", "rowSpan", "maxLength", "minLength"]);

const DROPPED_ATTRS = new Set(["srcdoc", "selected", "value", "xmlns:v", "formaction"]);

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex) => {
      const n = parseInt(hex, 16);
      return Number.isFinite(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
    })
    .replace(/&#(\d+);?/g, (_, dec) => {
      const n = parseInt(dec, 10);
      return Number.isFinite(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
    })
    .replace(/&nbsp;/gi, "\u00a0")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'");
}

function cssPropToJsx(prop: string): string {
  const p = prop.trim();
  if (p.startsWith("--")) return p; // CSS custom property
  if (p.startsWith("-ms-")) return "ms" + p.slice(4).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  return p.toLowerCase().replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

/** Splits CSS declarations by `;` while respecting quotes and parentheses (e.g. url(...)). */
function splitStyle(raw: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let depth = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === quote && raw[i - 1] !== "\\") quote = null;
      cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === "(") {
      depth++;
      cur += ch;
    } else if (ch === ")" && depth > 0) {
      depth--;
      cur += ch;
    } else if (ch === ";" && depth === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function styleToJsxObject(rawStyle: string): string | null {
  const entries: string[] = [];
  for (const decl of splitStyle(decodeEntities(rawStyle))) {
    const colon = decl.indexOf(":");
    if (colon === -1) continue;
    const key = cssPropToJsx(decl.slice(0, colon));
    const val = decl.slice(colon + 1).trim();
    if (!key || !val) continue;
    const keyLiteral = /^[a-zA-Z_$][\w$]*$/.test(key) ? key : JSON.stringify(key);
    entries.push(`${keyLiteral}: ${JSON.stringify(val)}`);
  }
  return entries.length ? `{{ ${entries.join(", ")} }}` : null;
}

function jsxAttrValue(raw: string): string {
  const decoded = decodeEntities(raw);
  // JSX string literals ("...") do not interpret backslash escapes like \",
  // so use a JS string expression whenever quotes, backslashes, or newlines appear.
  if (/["\\\r\n]/.test(decoded)) {
    return `{${JSON.stringify(decoded)}}`;
  }
  return `"${decoded}"`;
}

function formatAttrs(tag: string, rawAttrs: string): string {
  const props: string[] = [];
  const attrRe = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(rawAttrs)) !== null) {
    const rawName = m[1].toLowerCase();
    const rawVal = m[2] ?? m[3] ?? m[4];
    // Strip event handlers, Alpine.js directives, and unsafe attrs.
    if (rawName.startsWith("on") || rawName.startsWith("x-") || DROPPED_ATTRS.has(rawName)) continue;

    if (rawName === "style") {
      if (rawVal) {
        const obj = styleToJsxObject(rawVal);
        if (obj) props.push(`style=${obj}`);
      }
      continue;
    }

    // Use defaultValue instead of value on form inputs so inputs stay editable without onChange.
    if (rawName === "value" && (tag === "input" || tag === "textarea")) {
      props.push(`defaultValue=${JSON.stringify(decodeEntities(rawVal ?? ""))}`);
      continue;
    }

    const jsxName = rawName.startsWith("data-") || rawName.startsWith("aria-")
      ? rawName
      : (ATTR_MAP[rawName] ?? rawName);

    if (!/^[a-zA-Z_][\w-]*$/.test(jsxName)) continue;

    if (BOOL_ATTRS.has(jsxName)) {
      props.push(`${jsxName}={true}`);
      continue;
    }

    if (NUMERIC_ATTRS.has(jsxName)) {
      const n = Number(rawVal);
      if (Number.isFinite(n)) props.push(`${jsxName}={${n}}`);
      continue;
    }

    // Convert SVG xlink/xml colons safely already mapped above; drop any remaining colons.
    if (rawVal === undefined) {
      props.push(`${jsxName}=""`);
    } else {
      props.push(`${jsxName}=${jsxAttrValue(rawVal)}`);
    }
  }
  return props.length ? " " + props.join(" ") : "";
}

function formatText(raw: string): string {
  const decoded = decodeEntities(raw);
  if (!decoded) return "";
  // Preserve single whitespace between inline elements without emitting empty lines.
  if (!decoded.trim()) return decoded.includes("\n") ? "" : " ";
  // Use JSX string expression only when braces/angle brackets appear; otherwise clean text.
  if (/[{}<>]/.test(decoded)) {
    return `{${JSON.stringify(decoded)}}`;
  }
  return decoded;
}

interface Node {
  type: "el" | "text";
  tag?: string;
  attrs?: string;
  text?: string;
  children?: Node[];
}

function parseNodes(html: string): Node[] {
  const input = html.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  const root: Node = { type: "el", tag: "__root__", children: [] };
  const stack: Node[] = [root];
  let i = 0;
  let skipDepth = 0;
  let skipTag = "";

  const push = (n: Node) => {
    stack[stack.length - 1].children!.push(n);
  };

  while (i < input.length) {
    const lt = input.indexOf("<", i);
    if (lt === -1) {
      if (skipDepth === 0 && i < input.length) push({ type: "text", text: input.slice(i) });
      break;
    }
    if (skipDepth === 0 && lt > i) {
      push({ type: "text", text: input.slice(i, lt) });
    }
    let gt = lt + 1;
    let quote: string | null = null;
    while (gt < input.length) {
      const ch = input[gt];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      gt++;
    }
    if (gt >= input.length) break;

    const token = input.slice(lt + 1, gt);
    i = gt + 1;

    const tagMatch = /^\s*(\/)?\s*([a-zA-Z][a-zA-Z0-9:-]*)([\s\S]*?)\s*(\/?)\s*$/.exec(token);
    if (!tagMatch) continue;
    const isClose = tagMatch[1] === "/";
    const tag = tagMatch[2].toLowerCase();
    const rawAttrs = tagMatch[3] ?? "";
    const selfClose = tagMatch[4] === "/" || VOID_TAGS.has(tag);

    if (skipDepth > 0) {
      if (tag === skipTag) {
        if (isClose) skipDepth--;
        else if (!selfClose) skipDepth++;
      }
      continue;
    }
    if (SKIP_CONTENT_TAGS.has(tag)) {
      if (!isClose && !selfClose) {
        skipDepth = 1;
        skipTag = tag;
      }
      continue;
    }

    if (isClose) {
      // Pop up to matching open tag (handles minor malformed HTML gracefully).
      for (let s = stack.length - 1; s >= 1; s--) {
        if (stack[s].tag === tag) {
          stack.length = s;
          break;
        }
      }
      continue;
    }

    const el: Node = {
      type: "el",
      tag,
      attrs: formatAttrs(tag, rawAttrs),
      children: [],
    };
    push(el);
    if (!selfClose) {
      stack.push(el);
    }
  }

  return root.children!;
}

function renderNode(n: Node, depth: number): string {
  const pad = "  ".repeat(depth);
  if (n.type === "text") {
    const t = formatText(n.text ?? "");
    return t ? `${pad}${t}` : "";
  }
  const tag = n.tag!;
  const attrs = n.attrs ?? "";
  const kids = (n.children ?? [])
    .map((c) => renderNode(c, depth + 1))
    .filter(Boolean);
  if (VOID_TAGS.has(tag) || (kids.length === 0 && (tag === "path" || tag === "circle" || tag === "rect" || tag === "line" || tag === "polygon" || tag === "polyline" || tag === "ellipse"))) {
    return `${pad}<${tag}${attrs} />`;
  }
  if (kids.length === 0) {
    return `${pad}<${tag}${attrs}></${tag}>`;
  }
  return `${pad}<${tag}${attrs}>\n${kids.join("\n")}\n${pad}</${tag}>`;
}

/** Converts a sanitized HTML body fragment into valid React JSX source lines. */
export function htmlToJsx(html: string, baseDepth = 3): string {
  const nodes = parseNodes(html);
  const rendered = nodes.map((n) => renderNode(n, baseDepth)).filter(Boolean);
  return rendered.join("\n");
}
