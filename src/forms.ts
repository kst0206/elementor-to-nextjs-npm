/**
 * Forms, Comments & On-Demand ISR Revalidation SDK for Next.js.
 */

export interface WpComment {
  id: number;
  postId: number;
  parent: number;
  authorName: string;
  content: string;
  date: string;
}

export interface SubmitFormInput {
  formId?: string;
  fields: Record<string, string | number | boolean>;
  honeypot?: string;
}

export interface PostCommentInput {
  postId: number;
  authorName: string;
  authorEmail: string;
  content: string;
}

export function createWpFormsClient(cfg: { url: string }) {
  const base = cfg.url.trim().replace(/\/+$/, "");

  return {
    async submitForm(input: SubmitFormInput): Promise<{ ok: boolean; formId?: string; mailed?: boolean }> {
      const res = await fetch(`${base}/wp-json/e2n/v1/forms`, {
        method: "POST",
        headers: { "content-type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          formId: input.formId ?? "contact",
          fields: input.fields,
          honeypot: input.honeypot ?? "",
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.message ?? `Form submission failed (HTTP ${res.status})`);
      }
      return data as { ok: boolean; formId?: string; mailed?: boolean };
    },

    async getComments(postId: number): Promise<WpComment[]> {
      const res = await fetch(`${base}/wp-json/e2n/v1/comments?post_id=${encodeURIComponent(String(postId))}`, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`Comments fetch failed (HTTP ${res.status})`);
      const data = await res.json().catch(() => null);
      return Array.isArray(data?.comments) ? (data.comments as WpComment[]) : [];
    },

    async postComment(input: PostCommentInput): Promise<{ ok: boolean; id: number; approved: boolean }> {
      const res = await fetch(`${base}/wp-json/e2n/v1/comments`, {
        method: "POST",
        headers: { "content-type": "application/json", Accept: "application/json" },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(15_000),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.message ?? `Comment submission failed (HTTP ${res.status})`);
      }
      return data as { ok: boolean; id: number; approved: boolean };
    },
  };
}

/** Triggers Next.js on-demand ISR revalidation at POST /api/revalidate. */
export async function triggerRevalidate(opts: {
  appUrl: string;
  secret: string;
  paths: string[];
}): Promise<{ revalidated: string[]; now: number }> {
  const base = opts.appUrl.trim().replace(/\/+$/, "");
  const res = await fetch(`${base}/api/revalidate`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      Authorization: `Bearer ${opts.secret}`,
    },
    body: JSON.stringify({ paths: opts.paths }),
    signal: AbortSignal.timeout(10_000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(data?.error ?? `Revalidate failed (HTTP ${res.status})`);
  }
  return data as { revalidated: string[]; now: number };
}
