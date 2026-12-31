import { guardedFetch } from "./net.js";

export interface AuthOptions {
  /** WordPress Bridge Plugin read-only token (e2n_br_...). */
  token?: string;
  /** WordPress username (for Application Password auth). */
  wpUser?: string;
  /** WordPress Application Password (generated in WP Admin → Users → Profile). */
  wpAppPassword?: string;
}

export interface VerifiedAuth {
  method: "bridge-token" | "wp-app-password";
  headers: Record<string, string>;
  manifest?: any;
  user?: { id: number; name: string; slug: string };
}

async function fetchWpEndpoint(baseUrl: string, route: string, init: RequestInit): Promise<Response> {
  const base = baseUrl.replace(/\/+$/, "");
  const cleanRoute = route.startsWith("/") ? route : "/" + route;
  const res = await fetch(`${base}/wp-json${cleanRoute}`, init);
  if (res.status !== 404) return res;
  // Fallback for WordPress sites using Plain permalinks (e.g. sandboxes / Playground).
  const [pathname, qs] = cleanRoute.split("?");
  const sep = qs ? `&${qs}` : "";
  return fetch(`${base}/?rest_route=${pathname}${sep}`, init);
}

/**
 * Verifies that the caller owns / administers the target WordPress site
 * before any pages, styles, or assets are downloaded.
 * Supports root installs, subdirectory installs, and Plain permalinks (?rest_route=).
 *
 * Accepts either:
 *  1. Bridge Plugin read-only token (`e2n_br_...`) -> GET /wp-json/e2n/v1/manifest
 *  2. WordPress Application Password (`wpUser` + `wpAppPassword`) -> GET /wp-json/wp/v2/users/me?context=edit
 */
export async function verifyWordPressAuth(
  siteBaseUrl: string,
  auth: AuthOptions,
  allowPrivate = true,
): Promise<VerifiedAuth> {
  if (auth.token && auth.token.trim()) {
    const token = auth.token.trim();
    const res = await fetchWpEndpoint(siteBaseUrl, "/e2n/v1/manifest", {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      throw new Error(
        res.status === 401 || res.status === 403
          ? "Ownership verification failed: invalid Bridge token."
          : `Ownership verification failed: Bridge API returned HTTP ${res.status}.`,
      );
    }
    const manifest = await res.json();
    if (!manifest || manifest.format !== "e2n/1") {
      throw new Error("Ownership verification failed: unexpected response from /wp-json/e2n/v1/manifest.");
    }
    return {
      method: "bridge-token",
      headers: { Authorization: `Bearer ${token}` },
      manifest,
    };
  }

  if (auth.wpUser && auth.wpAppPassword) {
    const basic = Buffer.from(`${auth.wpUser.trim()}:${auth.wpAppPassword.trim()}`).toString("base64");
    const res = await fetchWpEndpoint(siteBaseUrl, "/wp/v2/users/me?context=edit", {
      headers: { Authorization: `Basic ${basic}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      throw new Error(
        res.status === 401 || res.status === 403
          ? "Ownership verification failed: invalid WordPress username or Application Password."
          : `Ownership verification failed: WordPress REST API returned HTTP ${res.status}.`,
      );
    }
    const user = (await res.json()) as any;
    const caps = user?.capabilities ?? {};
    const canEdit =
      caps.manage_options || caps.administrator || caps.edit_pages || user?.roles?.includes("administrator") || user?.roles?.includes("editor");
    if (!canEdit && Object.keys(caps).length > 0) {
      throw new Error("Ownership verification failed: WordPress user must have Editor or Administrator permissions.");
    }
    return {
      method: "wp-app-password",
      headers: { Authorization: `Basic ${basic}` },
      user: { id: Number(user?.id ?? 0), name: String(user?.name ?? ""), slug: String(user?.slug ?? "") },
    };
  }

  // Keep guardedFetch referenced only when checking non-auth reachability is avoided intentionally.
  void guardedFetch;
  throw new Error(
    "Authorization required: you can only convert WordPress sites you own.\n" +
      "Provide either:\n" +
      "  --token <e2n_br_...>                              (from WP Admin → Next.js Export → Settings → Developer Bridge API)\n" +
      "  --user <wp-user> --app-password <app-password>    (from WP Admin → Users → Profile → Application Passwords)\n" +
      "Or set E2N_BRIDGE_TOKEN or WP_USER + WP_APP_PASSWORD in your environment.",
  );
}
