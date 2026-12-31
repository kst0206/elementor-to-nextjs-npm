/**
 * WordPress Authentication, Sessions & Role-Based Access Control (RBAC) SDK
 * for Next.js App Router SSR applications.
 *
 * Uses the original WordPress users & roles database via the Bridge Plugin:
 *   POST /wp-json/e2n/v1/auth/login
 *   GET  /wp-json/e2n/v1/auth/me
 *   POST /wp-json/e2n/v1/auth/logout
 */

export interface WpUser {
  id: number;
  login: string;
  email: string;
  displayName: string;
  roles: string[];
  capabilities: string[];
}

export interface WpSession {
  token: string;
  expiresAt: string;
  user: WpUser;
}

export interface WpAuthClientConfig {
  /** WordPress site URL (e.g. https://example.com). */
  url: string;
  /** Session cookie name (default: "e2n_session"). */
  cookieName?: string;
}

export const hasRole = (user: WpUser | null | undefined, role: string): boolean =>
  !!user && user.roles.includes(role);

export const hasAnyRole = (user: WpUser | null | undefined, roles: string[]): boolean =>
  !!user && roles.some((r) => user.roles.includes(r));

export const hasCapability = (user: WpUser | null | undefined, capability: string): boolean =>
  !!user && user.capabilities.includes(capability);

/** Builds an HTTP-only Set-Cookie header value for a WordPress session token. */
export function buildSessionCookie(
  token: string,
  opts: { name?: string; maxAgeSec?: number; secure?: boolean } = {},
): string {
  const name = opts.name ?? "e2n_session";
  const maxAge = opts.maxAgeSec ?? 60 * 60 * 24 * 7;
  const secure = opts.secure ?? process.env.NODE_ENV === "production";
  return [
    `${name}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}

/** Builds a Set-Cookie header value that clears the WordPress session cookie. */
export function clearSessionCookie(name = "e2n_session"): string {
  return `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

/** Reads a named cookie from a standard Request Cookie header. */
export function readCookieValue(cookieHeader: string | null | undefined, name = "e2n_session"): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    if (k === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return null;
}

export function createWpAuthClient(cfg: WpAuthClientConfig) {
  const base = cfg.url.trim().replace(/\/+$/, "");
  const cookieName = cfg.cookieName ?? "e2n_session";

  return {
    cookieName,

    async login(username: string, password: string): Promise<WpSession> {
      const res = await fetch(`${base}/wp-json/e2n/v1/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ username, password }),
        signal: AbortSignal.timeout(15_000),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.token || !data?.user) {
        throw new Error(data?.message ?? `WordPress login failed (HTTP ${res.status})`);
      }
      return data as WpSession;
    },

    async getUser(token: string | null | undefined): Promise<WpUser | null> {
      if (!token) return null;
      const res = await fetch(`${base}/wp-json/e2n/v1/auth/me`, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
        cache: "no-store",
      });
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      return (data?.user as WpUser) ?? null;
    },

    async getUserFromRequest(req: Request): Promise<WpUser | null> {
      const token = readCookieValue(req.headers.get("cookie"), cookieName);
      return this.getUser(token);
    },

    async logout(): Promise<void> {
      await fetch(`${base}/wp-json/e2n/v1/auth/logout`, {
        method: "POST",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      }).catch(() => {});
    },
  };
}
