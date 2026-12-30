/** Raw Elementor element as stored in _elementor_data. */
export interface ElementorElement {
  id: string;
  elType: "container" | "section" | "column" | "widget" | string;
  widgetType?: string;
  settings?: Record<string, any>;
  elements?: ElementorElement[];
}

/** Input file: either a bare _elementor_data array, or a multi-page export. */
export interface SiteInput {
  kit?: {
    colors?: { id?: string; title?: string; color: string }[];
    fonts?: { id?: string; title?: string; family: string }[];
  };
  pages: { slug: string; title: string; description?: string; elements: ElementorElement[] }[];
}

export type CSSMap = Record<string, string>;

export type IRType =
  | "container" | "heading" | "text" | "image" | "button"
  | "spacer" | "divider" | "icon" | "unsupported";

/** Intermediate representation: framework-neutral description of a page. */
export interface IRNode {
  id: string;
  type: IRType;
  props: Record<string, any>;
  styles: CSSMap;
  responsive: { tablet?: CSSMap; mobile?: CSSMap };
  children: IRNode[];
}

export interface IRPage {
  slug: string;
  title: string;
  description?: string;
  root: IRNode[];
}

export interface Report {
  supported: Record<string, number>;
  unsupported: Record<string, number>;
  warnings: string[];
}
