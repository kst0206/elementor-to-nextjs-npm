import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  buildSessionCookie,
  clearSessionCookie,
  createWpAuthClient,
  hasAnyRole,
  hasCapability,
  hasRole,
  readCookieValue,
} from "../src/session.js";

let server: http.Server;
let origin = "";

before(async () => {
  server = http.createServer((req, res) => {
    res.writeHead(req.url === "/wp-json/e2n/v1/auth/me" && req.headers.authorization !== "Bearer tok_ok" ? 401 : 200, {
      "content-type": "application/json",
    });
    if (req.url === "/wp-json/e2n/v1/auth/login") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const { username, password } = JSON.parse(body || "{}");
        if (username === "admin" && password === "secret") {
          res.end(JSON.stringify({
            token: "tok_ok",
            expiresAt: "2027-01-07T00:00:00Z",
            user: { id: 1, login: "admin", email: "a@example.com", displayName: "Admin", roles: ["administrator"], capabilities: ["manage_options", "edit_posts"] },
          }));
        } else {
          res.writeHead(401, { "content-type": "application/json" });
          res.end(JSON.stringify({ message: "Invalid username or password." }));
        }
      });
      return;
    }
    if (req.url === "/wp-json/e2n/v1/auth/me") {
      if (req.headers.authorization === "Bearer tok_ok") {
        res.end(JSON.stringify({
          user: { id: 1, login: "admin", email: "a@example.com", displayName: "Admin", roles: ["administrator"], capabilities: ["manage_options", "edit_posts"] },
        }));
      } else {
        res.end(JSON.stringify({ message: "Invalid session" }));
      }
      return;
    }
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

test("createWpAuthClient handles login, live role/capability checks, and HTTP-only cookies", async () => {
  const auth = createWpAuthClient({ url: origin });
  const session = await auth.login("admin", "secret");
  assert.equal(session.token, "tok_ok");
  assert.ok(hasRole(session.user, "administrator"));
  assert.ok(hasAnyRole(session.user, ["editor", "administrator"]));
  assert.ok(!hasRole(session.user, "subscriber"));
  assert.ok(hasCapability(session.user, "manage_options"));

  const me = await auth.getUser("tok_ok");
  assert.equal(me?.login, "admin");
  assert.equal(await auth.getUser("bad"), null);

  const cookie = buildSessionCookie("tok_ok", { secure: true });
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Secure/);
  assert.equal(readCookieValue("other=1; e2n_session=tok_ok"), "tok_ok");
  assert.match(clearSessionCookie(), /Max-Age=0/);
});
