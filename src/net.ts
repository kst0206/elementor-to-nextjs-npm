import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";

/** True for loopback, private, link-local, multicast and other non-public addresses. */
export function isPrivateIp(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) ip = mapped[1];
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  const l = ip.toLowerCase();
  return (
    l === "::1" ||
    l === "::" ||
    l.startsWith("fc") ||
    l.startsWith("fd") ||
    l.startsWith("fe8") ||
    l.startsWith("fe9") ||
    l.startsWith("fea") ||
    l.startsWith("feb") ||
    l.startsWith("ff") ||
    l.startsWith("2001:db8:")
  );
}

export interface FetchPolicy {
  /** Only URLs with exactly this origin may be fetched. */
  origin: string;
  /** Development only: allow loopback/private hosts (e.g. a Local by Flywheel site). */
  allowPrivate: boolean;
  maxBytes: number;
  timeoutMs?: number;
}

export interface Fetched { buf: Buffer; contentType: string; url: string }

interface ResolvedAddr { address: string; family: number }

function requestOnce(
  url: URL,
  pinned: ResolvedAddr | null,
  timeoutMs: number,
  maxBytes: number,
): Promise<{ status: number; location: string | undefined; contentType: string; buf: Buffer }> {
  const lib = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      req.destroy();
      reject(err);
    };

    const req = lib.request(
      url,
      {
        method: "GET",
        timeout: timeoutMs,
        headers: { "user-agent": "E2N-Converter/0.1 (+site snapshot)", accept: "*/*" },
        // Pin DNS resolution at the socket layer so DNS rebinding cannot bypass the SSRF check.
        ...(pinned
          ? {
              lookup: (_host, _opts, cb) => {
                cb(null, pinned.address, pinned.family);
              },
            }
          : {}),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const location = typeof res.headers.location === "string" ? res.headers.location : undefined;
        const contentType = typeof res.headers["content-type"] === "string" ? res.headers["content-type"] : "";
        if (status >= 300 && status < 400 && location) {
          res.resume();
          if (!settled) {
            settled = true;
            resolve({ status, location, contentType, buf: Buffer.alloc(0) });
          }
          return;
        }
        const len = Number(res.headers["content-length"] ?? 0);
        if (len > maxBytes) {
          res.resume();
          return fail(new Error("Response too large"));
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > maxBytes) {
            res.destroy();
            return fail(new Error("Response too large"));
          }
          chunks.push(c);
        });
        res.on("end", () => {
          if (settled) return;
          settled = true;
          resolve({ status, location, contentType, buf: Buffer.concat(chunks) });
        });
        res.on("error", (e) => fail(e instanceof Error ? e : new Error(String(e))));
      },
    );

    req.on("timeout", () => fail(new Error("Request timed out")));
    req.on("error", (e) => fail(e instanceof Error ? e : new Error(String(e))));
    req.end();
  });
}

/**
 * SSRF-guarded GET: same origin only, public IPs only (unless allowPrivate),
 * DNS pinned at the socket layer (no TOCTOU rebinding), redirects followed
 * manually and re-validated, response size capped.
 */
export async function guardedFetch(rawUrl: string, policy: FetchPolicy, redirects = 3): Promise<Fetched> {
  const url = new URL(rawUrl);
  if (!/^https?:$/.test(url.protocol)) throw new Error(`Blocked protocol: ${url.protocol}`);
  if (url.origin !== policy.origin) throw new Error(`Blocked cross-origin fetch: ${url.origin}`);

  let pinned: ResolvedAddr | null = null;
  if (!policy.allowPrivate) {
    const rawHost = url.hostname.replace(/^\[|\]$/g, "");
    const addrs = net.isIP(rawHost)
      ? [{ address: rawHost, family: net.isIP(rawHost) }]
      : await lookup(rawHost, { all: true });
    if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) {
      throw new Error("Blocked: the site resolves to a non-public address");
    }
    pinned = addrs[0];
  }

  const res = await requestOnce(url, pinned, policy.timeoutMs ?? 20_000, policy.maxBytes);
  if (res.status >= 300 && res.status < 400 && res.location) {
    if (redirects <= 0) throw new Error("Too many redirects");
    return guardedFetch(new URL(res.location, url).toString(), policy, redirects - 1);
  }
  if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`);
  return { buf: res.buf, contentType: res.contentType, url: url.toString() };
}
