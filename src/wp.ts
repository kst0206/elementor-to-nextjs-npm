/**
 * Typed Headless WordPress SDK for Next.js (App Router SSR / ISR / static builds).
 * Keeps WordPress as the live source of truth and database — no direct MySQL exposure.
 */

export interface WpClientConfig {
  /** WordPress site URL (e.g. https://example.com). */
  url: string;
  /** Optional read-only Bridge token (server-side only — never use NEXT_PUBLIC_). */
  token?: string;
  /** Default Next.js ISR revalidation interval in seconds (default: 60). */
  revalidate?: number;
}

export interface WpPostType {
  slug: string;
  name: string;
  singular: string;
  rest_base: string;
  hierarchical: boolean;
  has_archive: boolean;
}

export interface WpTerm {
  id: number;
  slug: string;
  name: string;
  count: number;
  parent: number;
}

export interface WpTaxonomy {
  slug: string;
  name: string;
  object_types: string[];
  hierarchical: boolean;
  terms: WpTerm[];
}

export interface WpPostItem {
  id: number;
  type: string;
  slug: string;
  title: string;
  excerpt: string;
  content: string;
  date: string;
  modified: string;
  link: string;
  author?: string;
  featured_image?: string | null;
}

function stripTrailing(u: string): string {
  return u.trim().replace(/\/+$/, "");
}

function normalizeWpRestPost(raw: any, fallbackType = "post"): WpPostItem {
  return {
    id: Number(raw?.id ?? 0),
    type: String(raw?.type ?? fallbackType),
    slug: String(raw?.slug ?? ""),
    title: typeof raw?.title === "string" ? raw.title : String(raw?.title?.rendered ?? ""),
    excerpt: typeof raw?.excerpt === "string" ? raw.excerpt : String(raw?.excerpt?.rendered ?? "").replace(/<[^>]+>/g, "").trim(),
    content: typeof raw?.content === "string" ? raw.content : String(raw?.content?.rendered ?? ""),
    date: String(raw?.date ?? ""),
    modified: String(raw?.modified ?? ""),
    link: String(raw?.link ?? ""),
    author: typeof raw?.author === "string" ? raw.author : undefined,
    featured_image: typeof raw?.featured_image === "string" ? raw.featured_image : null,
  };
}

export function createWpClient(cfg: WpClientConfig) {
  const base = stripTrailing(cfg.url);
  const headers: Record<string, string> = { Accept: "application/json" };
  if (cfg.token) headers.Authorization = `Bearer ${cfg.token}`;
  const defaultRevalidate = cfg.revalidate ?? 60;

  async function request<T>(route: string, revalidate = defaultRevalidate): Promise<T> {
    const res = await fetch(`${base}${route}`, {
      headers,
      signal: AbortSignal.timeout(15_000),
      // Passed through cleanly in Next.js fetch; ignored by standard Node fetch.
      ...({ next: { revalidate } } as Record<string, unknown>),
    });
    if (!res.ok) {
      throw new Error(`WordPress API HTTP ${res.status} at ${route}`);
    }
    return (await res.json()) as T;
  }

  return {
    async getPostTypes(): Promise<WpPostType[]> {
      if (cfg.token) {
        const data = await request<{ types?: WpPostType[] }>("/wp-json/e2n/v1/types");
        if (Array.isArray(data?.types)) return data.types;
      }
      const raw = await request<Record<string, any>>("/wp-json/wp/v2/types");
      const skip = new Set(["attachment", "nav_menu_item", "wp_block", "wp_template", "wp_template_part", "wp_navigation", "wp_global_styles", "wp_font_family", "wp_font_face", "elementor_library", "e-landing-page", "e-floating-buttons"]);
      return Object.values(raw ?? {})
        .filter((t: any) => t?.slug && !skip.has(t.slug))
        .map((t: any) => ({
          slug: String(t.slug),
          name: String(t.name ?? t.slug),
          singular: String(t.name ?? t.slug),
          rest_base: String(t.rest_base ?? t.slug),
          hierarchical: !!t.hierarchical,
          has_archive: true,
        }));
    },

    async getTaxonomies(): Promise<WpTaxonomy[]> {
      if (cfg.token) {
        const data = await request<{ taxonomies?: WpTaxonomy[] }>("/wp-json/e2n/v1/taxonomies");
        if (Array.isArray(data?.taxonomies)) return data.taxonomies;
      }
      const raw = await request<Record<string, any>>("/wp-json/wp/v2/taxonomies");
      return Object.values(raw ?? {}).map((t: any) => ({
        slug: String(t.slug ?? ""),
        name: String(t.name ?? t.slug ?? ""),
        object_types: Array.isArray(t.types) ? t.types : [],
        hierarchical: !!t.hierarchical,
        terms: [],
      }));
    },

    async getPosts(type = "post", perPage = 100): Promise<WpPostItem[]> {
      const limit = Math.max(1, Math.min(100, perPage));
      if (cfg.token) {
        try {
          const data = await request<{ items?: any[] }>(`/wp-json/e2n/v1/posts?type=${encodeURIComponent(type)}&per_page=${limit}`);
          if (Array.isArray(data?.items)) return data.items.map((x) => normalizeWpRestPost(x, type));
        } catch { /* fall back to standard WP REST */ }
      }
      const restBase = type === "post" ? "posts" : type === "page" ? "pages" : type;
      const list = await request<any[]>(`/wp-json/wp/v2/${encodeURIComponent(restBase)}?per_page=${limit}&status=publish`);
      return Array.isArray(list) ? list.map((x) => normalizeWpRestPost(x, type)) : [];
    },

    async getPostBySlug(slug: string, type = "post"): Promise<WpPostItem | null> {
      const items = await this.getPosts(type, 100);
      return items.find((p) => p.slug === slug) ?? null;
    },

    async getMenus(): Promise<any[]> {
      if (!cfg.token) return [];
      const data = await request<{ menus?: any[] }>("/wp-json/e2n/v1/menus");
      return Array.isArray(data?.menus) ? data.menus : [];
    },

    async search(query: string, perPage = 20): Promise<{ id: number; title: string; url: string; type: string }[]> {
      const limit = Math.max(1, Math.min(100, perPage));
      const raw = await request<any[]>(`/wp-json/wp/v2/search?search=${encodeURIComponent(query)}&per_page=${limit}`);
      return Array.isArray(raw)
        ? raw.map((r) => ({ id: Number(r.id), title: String(r.title ?? ""), url: String(r.url ?? ""), type: String(r.subtype ?? r.type ?? "post") }))
        : [];
    },
  };
}
