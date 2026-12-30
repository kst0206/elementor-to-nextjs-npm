import type { CSSMap } from "./types.js";

type Settings = Record<string, any>;
export type Device = "desktop" | "tablet" | "mobile";

const suffix = (d: Device) => (d === "desktop" ? "" : `_${d}`);
const isNum = (v: unknown) => v !== "" && v !== undefined && v !== null && !isNaN(Number(v));

/** Reads a setting for a device, e.g. get(s,"padding","tablet") -> s.padding_tablet. */
const get = (s: Settings, key: string, d: Device) => s[key + suffix(d)];

function size(v: any): string | undefined {
  if (!v || typeof v !== "object" || !isNum(v.size)) return undefined;
  return `${v.size}${v.unit && v.unit !== "custom" ? v.unit : "px"}`;
}

/** Elementor dimensions {top,right,bottom,left,unit} -> CSS shorthand. */
function box(v: any): string | undefined {
  if (!v || typeof v !== "object" || v.top === undefined) return undefined;
  if ([v.top, v.right, v.bottom, v.left].every((x) => x === "" || x === undefined)) return undefined;
  const u = v.unit || "px";
  const p = (x: any) => `${isNum(x) ? Number(x) : 0}${u}`;
  return `${p(v.top)} ${p(v.right)} ${p(v.bottom)} ${p(v.left)}`;
}

const SAFE_COLOR = /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\)|hsla?\([\d\s.,%]+\)|[a-z]+|var\(--[\w-]+\))$/i;
export const color = (v: any): string | undefined =>
  typeof v === "string" && SAFE_COLOR.test(v.trim()) ? v.trim() : undefined;

/** Only allow http(s), relative, anchor, mailto and tel URLs. */
export function safeUrl(u: unknown): string {
  if (typeof u !== "string") return "#";
  const t = u.trim();
  return /^(https?:\/\/|\/|#|mailto:|tel:)/i.test(t) ? t : "#";
}

const set = (m: CSSMap, k: string, v: string | undefined) => { if (v !== undefined) m[k] = v; };

const FLEX_MAP: Record<string, string> = {
  "flex-start": "flex-start", "flex-end": "flex-end", center: "center",
  "space-between": "space-between", "space-around": "space-around",
  "space-evenly": "space-evenly", stretch: "stretch",
};
const ALIGN: Record<string, string> = { left: "flex-start", center: "center", right: "flex-end" };

/** Typography shared by heading / text / button. */
function typography(s: Settings, d: Device, prefix = "typography_"): CSSMap {
  const m: CSSMap = {};
  if (d === "desktop" && s[prefix + "typography"] !== "custom" && !s[prefix + "font_size"]) return m;
  set(m, "font-size", size(get(s, prefix + "font_size", d)));
  set(m, "line-height", (() => {
    const v = get(s, prefix + "line_height", d);
    return v && isNum(v.size) ? `${v.size}${v.unit === "px" || v.unit === "em" || v.unit === "rem" ? v.unit : ""}` : undefined;
  })());
  set(m, "letter-spacing", size(get(s, prefix + "letter_spacing", d)));
  if (d === "desktop") {
    if (s[prefix + "font_family"] && /^[\w\s-]+$/.test(s[prefix + "font_family"]))
      m["font-family"] = `"${s[prefix + "font_family"]}", sans-serif`;
    if (s[prefix + "font_weight"] && /^\w+$/.test(s[prefix + "font_weight"])) m["font-weight"] = s[prefix + "font_weight"];
    if (s[prefix + "text_transform"] && /^\w+$/.test(s[prefix + "text_transform"])) m["text-transform"] = s[prefix + "text_transform"];
    if (s[prefix + "font_style"] && /^\w+$/.test(s[prefix + "font_style"])) m["font-style"] = s[prefix + "font_style"];
  }
  return m;
}

/** Styles common to every element: spacing, background, border, shadow. */
function common(s: Settings, d: Device): CSSMap {
  const m: CSSMap = {};
  set(m, "padding", box(get(s, "padding", d)));
  set(m, "margin", box(get(s, "margin", d)));
  set(m, "min-height", size(get(s, "min_height", d)));
  set(m, "width", size(get(s, "width", d)));
  set(m, "border-radius", box(get(s, "border_radius", d)));
  if (d === "desktop") {
    if (s.background_background === "classic") {
      set(m, "background-color", color(s.background_color));
      const url = s.background_image?.url;
      if (url) {
        m["background-image"] = `url("${safeUrl(url).replace(/"/g, "%22")}")`;
        m["background-size"] = s.background_size === "contain" ? "contain" : "cover";
        m["background-position"] = "center";
        m["background-repeat"] = "no-repeat";
      }
    }
    if (s.border_border && s.border_border !== "none") {
      m["border-style"] = /^\w+$/.test(s.border_border) ? s.border_border : "solid";
      set(m, "border-width", box(s.border_width));
      set(m, "border-color", color(s.border_color));
    }
    if (s.box_shadow_box_shadow_type === "yes" && s.box_shadow_box_shadow) {
      const b = s.box_shadow_box_shadow;
      const c = color(b.color) ?? "rgba(0,0,0,.5)";
      m["box-shadow"] = `${b.horizontal ?? 0}px ${b.vertical ?? 0}px ${b.blur ?? 0}px ${b.spread ?? 0}px ${c}`;
    }
    if (s.opacity && isNum(s.opacity.size)) m["opacity"] = String(s.opacity.size);
  }
  return m;
}

export function containerStyles(s: Settings, d: Device): CSSMap {
  const m = common(s, d);
  m["display"] = "flex";
  const dir = get(s, "flex_direction", d) ?? (d === "desktop" ? "column" : undefined);
  if (dir && /^[\w-]+$/.test(dir)) m["flex-direction"] = dir;
  if (d === "desktop" && s.flex_wrap === "wrap") m["flex-wrap"] = "wrap";
  const jc = get(s, "flex_justify_content", d);
  if (jc && FLEX_MAP[jc]) m["justify-content"] = FLEX_MAP[jc];
  const ai = get(s, "flex_align_items", d);
  if (ai && FLEX_MAP[ai]) m["align-items"] = FLEX_MAP[ai];
  const gap = get(s, "flex_gap", d);
  if (gap && isNum(gap.column)) m["gap"] = `${gap.row ?? gap.column}${gap.unit || "px"} ${gap.column}${gap.unit || "px"}`;
  if (d === "desktop") {
    const bw = size(s.boxed_width);
    if (s.content_width === "boxed") { m["max-width"] = bw ?? "1140px"; m["margin-left"] ??= "auto"; m["margin-right"] ??= "auto"; }
    m["box-sizing"] = "border-box";
    if (m["width"] === undefined) m["width"] = "100%";
  }
  return m;
}

export function headingStyles(s: Settings, d: Device): CSSMap {
  const m = { ...common(s, d), ...typography(s, d) };
  const a = get(s, "align", d);
  if (a && /^(left|center|right|justify)$/.test(a)) m["text-align"] = a;
  if (d === "desktop") set(m, "color", color(s.title_color));
  return m;
}

export function textStyles(s: Settings, d: Device): CSSMap {
  const m = { ...common(s, d), ...typography(s, d) };
  const a = get(s, "align", d);
  if (a && /^(left|center|right|justify)$/.test(a)) m["text-align"] = a;
  if (d === "desktop") set(m, "color", color(s.text_color));
  return m;
}

/** Wrapper alignment for widgets that are inline blocks (button, image). */
export function wrapperStyles(s: Settings, d: Device): CSSMap {
  const m: CSSMap = {};
  const a = get(s, "align", d);
  if (a && ALIGN[a]) { m["display"] = "flex"; m["justify-content"] = ALIGN[a]; }
  set(m, "margin", box(get(s, "_margin", d)));
  set(m, "padding", box(get(s, "_padding", d)));
  return m;
}

export function buttonStyles(s: Settings, d: Device): CSSMap {
  const m = { ...typography(s, d), ...common({ ...s, padding: s.text_padding, padding_tablet: s.text_padding_tablet, padding_mobile: s.text_padding_mobile }, d) };
  delete m["width"]; delete m["margin"]; delete m["min-height"];
  m["display"] = "inline-block";
  m["text-decoration"] = "none";
  if (d === "desktop") {
    set(m, "color", color(s.button_text_color));
    set(m, "background-color", color(s.background_color) ?? m["background-color"]);
    if (!m["padding"]) m["padding"] = "12px 24px";
  }
  return m;
}

export function imageStyles(s: Settings, d: Device): CSSMap {
  const m: CSSMap = {};
  set(m, "width", size(get(s, "width", d)));
  set(m, "max-width", size(get(s, "space", d)) ?? undefined);
  set(m, "border-radius", box(get(s, "image_border_radius", d)));
  m["height"] = "auto";
  if (!m["max-width"]) m["max-width"] = "100%";
  return m;
}

export function spacerStyles(s: Settings, d: Device): CSSMap {
  const m: CSSMap = {};
  const h = size(get(s, "space", d));
  if (h) m["height"] = h; else if (d === "desktop") m["height"] = "50px";
  return m;
}

export function dividerStyles(s: Settings, d: Device): CSSMap {
  const m: CSSMap = {};
  if (d === "desktop") {
    m["border-top-style"] = /^\w+$/.test(s.style ?? "") ? s.style : "solid";
    m["border-top-width"] = size(s.weight) ?? "1px";
    m["border-top-color"] = color(s.color) ?? "#999";
    m["border-bottom"] = "0"; m["border-left"] = "0"; m["border-right"] = "0";
  }
  set(m, "width", size(get(s, "width", d)));
  return m;
}

export const iconStyles = (s: Settings, d: Device): CSSMap => {
  const m: CSSMap = {};
  const a = get(s, "align", d);
  if (a && ALIGN[a]) { m["display"] = "flex"; m["justify-content"] = ALIGN[a]; }
  return m;
};

/** Merges one device's output of `fn` into IR style + responsive buckets. */
export function collect(fn: (s: Settings, d: Device) => CSSMap, s: Settings) {
  const base = fn(s, "desktop");
  const tablet = fn(s, "tablet");
  const mobile = fn(s, "mobile");
  // keep only the keys that are actually overridden per device
  const only = (m: CSSMap) => (Object.keys(m).length ? m : undefined);
  const diff = (m: CSSMap) => Object.fromEntries(Object.entries(m).filter(([k, v]) => base[k] !== v));
  return { styles: base, responsive: { tablet: only(diff(tablet)), mobile: only(diff(mobile)) } };
}
