/**
 * Allowlist HTML sanitizer for Elementor rich text (heading / text-editor).
 * Zero-dependency parser that keeps only known-safe formatting tags and
 * attributes, strips comments/unlisted tags, and validates URL schemes after
 * decoding HTML entities.
 */
const ALLOWED_TAGS = new Set([
  "p", "br", "hr",
  "strong", "b", "em", "i", "u", "s", "del", "ins", "mark", "small", "sub", "sup",
  "span", "div", "a",
  "ul", "ol", "li", "dl", "dt", "dd",
  "h1", "h2", "h3", "h4", "h5", "h6",
  "blockquote", "code", "pre",
  "img",
]);

const VOID_TAGS = new Set(["br", "hr", "img"]);
const DROP_CONTENT_TAGS = new Set(["script", "style", "iframe", "object", "embed", "applet", "noscript", "template", "svg", "math", "form", "textarea", "title", "xmp"]);

const ALLOWED_ATTRS: Record<string, Set<string>> = {
  "*": new Set(["class", "title", "lang", "dir"]),
  a: new Set(["href", "target", "rel"]),
  img: new Set(["src", "alt", "width", "height", "loading"]),
};

const SAFE_URL = /^(https?:\/\/|\/(?!\/)|#|mailto:|tel:)/i;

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
    .replace(/&colon;/gi, ":")
    .replace(/&tab;/gi, "\t")
    .replace(/&newline;/gi, "\n")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'");
}

function escapeAttr(v: string): string {
  return v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeText(v: string): string {
  return v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function safeAttrUrl(raw: string): string | null {
  // Decode entities and remove ASCII control chars/whitespace before scheme check.
  const decoded = decodeEntities(raw);
  const compact = decoded.replace(/[\u0000-\u0020\u007f]+/g, "");
  if (compact === "") return "#";
  if (SAFE_URL.test(decoded.trim()) && !/^(javascript|vbscript|data):/i.test(compact)) {
    return decoded.trim();
  }
  return null;
}

function sanitizeAttrs(tag: string, rawAttrs: string): string {
  const tagAllowed = ALLOWED_ATTRS[tag];
  const globalAllowed = ALLOWED_ATTRS["*"];
  const out: string[] = [];
  let hasTargetBlank = false;
  let hasRel = false;
  const attrRe = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(rawAttrs)) !== null) {
    const name = m[1].toLowerCase();
    if (name.startsWith("on")) continue;
    if (!globalAllowed.has(name) && !(tagAllowed && tagAllowed.has(name))) continue;
    const rawVal = m[2] ?? m[3] ?? m[4] ?? "";
    if (name === "href" || name === "src") {
      const cleaned = safeAttrUrl(rawVal);
      if (cleaned !== null) out.push(`${name}="${escapeAttr(cleaned)}"`);
      continue;
    }
    if (name === "target") {
      const val = rawVal.toLowerCase();
      if (val === "_blank" || val === "_self" || val === "_parent" || val === "_top") {
        if (val === "_blank") hasTargetBlank = true;
        out.push(`target="${val}"`);
      }
      continue;
    }
    if (name === "rel") {
      hasRel = true;
      const safe = rawVal.toLowerCase().split(/\s+/).filter((t) => /^(noopener|noreferrer|nofollow|ugc|sponsored|external)$/.test(t));
      if (safe.length) out.push(`rel="${safe.join(" ")}"`);
      continue;
    }
    if (name === "loading") {
      if (rawVal === "lazy" || rawVal === "eager") out.push(`loading="${rawVal}"`);
      continue;
    }
    if (name === "width" || name === "height") {
      if (/^\d{1,5}$/.test(rawVal)) out.push(`${name}="${rawVal}"`);
      continue;
    }
    out.push(`${name}="${escapeAttr(decodeEntities(rawVal))}"`);
  }
  if (tag === "a" && hasTargetBlank && !hasRel) {
    out.push(`rel="noopener noreferrer"`);
  }
  return out.length ? " " + out.join(" ") : "";
}

export function sanitizeHtml(html: unknown): string {
  if (typeof html !== "string" || !html) return "";
  // Strip HTML comments first.
  const input = html.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  let out = "";
  let i = 0;
  let dropDepth = 0;
  let dropTag = "";

  while (i < input.length) {
    const lt = input.indexOf("<", i);
    if (lt === -1) {
      if (dropDepth === 0) out += escapeText(decodeEntities(input.slice(i)));
      break;
    }
    if (dropDepth === 0 && lt > i) {
      out += escapeText(decodeEntities(input.slice(i, lt)));
    }
    // Find closing ">" respecting quoted attribute values.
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
    if (gt >= input.length) {
      // Unclosed tag at end of string: drop it safely.
      break;
    }
    const token = input.slice(lt + 1, gt);
    i = gt + 1;

    const tagMatch = /^\s*(\/)?\s*([a-zA-Z][a-zA-Z0-9:-]*)([\s\S]*?)\s*(\/?)\s*$/.exec(token);
    if (!tagMatch) continue;
    const isClose = tagMatch[1] === "/";
    const tag = tagMatch[2].toLowerCase();
    const rawAttrs = tagMatch[3] ?? "";
    const selfClose = tagMatch[4] === "/";

    if (dropDepth > 0) {
      if (tag === dropTag) {
        if (isClose) dropDepth--;
        else if (!selfClose) dropDepth++;
      }
      continue;
    }

    if (DROP_CONTENT_TAGS.has(tag)) {
      if (!isClose && !selfClose) {
        dropDepth = 1;
        dropTag = tag;
      }
      continue;
    }

    if (!ALLOWED_TAGS.has(tag)) continue;

    if (isClose) {
      if (!VOID_TAGS.has(tag)) out += `</${tag}>`;
    } else {
      const attrs = sanitizeAttrs(tag, rawAttrs);
      out += VOID_TAGS.has(tag) ? `<${tag}${attrs} />` : `<${tag}${attrs}>`;
    }
  }
  return out;
}
