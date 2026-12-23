import { randomBytes, timingSafeEqual } from "node:crypto";
import { resolve, sep } from "node:path";

import { Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { IMAGE_ID, type Person } from "../shared/messages";
import { UPLOAD_ID } from "../shared/refs";
import type { Runner } from "./comments";
import { type Env, only } from "./guards";
import type { Permissions } from "./permissions";
import type { Review } from "./review";
import type { Reviewers } from "./reviewers";
import { attachmentsRoutes } from "./routes/attachments";
import { commentsRoutes } from "./routes/comments";
import { fontsRoutes } from "./routes/fonts";
import { githubRoutes } from "./routes/github";
import { linearRoutes } from "./routes/linear";
import { messagesRoutes } from "./routes/messages";
import { permissionsRoutes } from "./routes/permissions";
import { reviewRoutes } from "./routes/review";
import { reviewsRoutes } from "./routes/reviews";
import { sourceRoutes } from "./routes/source";
import { ticksRoutes } from "./routes/ticks";
import { usagesRoutes } from "./routes/usages";
import type { Store } from "./store";

export type AppDeps = {
  store: Store;
  review: Review;
  // Three secrets, so each holder can only be what it is: the session's bearer token, the code in the link it
  // gives the user, which the page sends with every call, and a cookie that by itself only gets the page's files.
  token: string;
  linkCode: string;
  // The code in the --host link, separate from linkCode because each owner link opens only once.
  lanCode?: string;
  cookieSecret: string;
  // The user's GitHub account, read with gh at start; null when gh couldn't say.
  owner: Person | null;
  permissions: Permissions;
  // Runs reviews in the background; without it every review goes to the session.
  reviewers?: Reviewers;
  port: () => number;
  // Started with --host: an address of this machine the page may also be reached on, such as its Wi-Fi address for a phone.
  host?: string;
  repo: string;
  // Where Claude Code keeps the user's skills and plugins, read for the owner's `/` menu; none in tests unless given.
  claudeDir?: string;
  staticDir: string;
  // Where screenshots dropped into the chat are kept.
  attachments: string;
  // Where the files diagrams link to are kept once read, so a link outlives its commit; nothing is kept without it.
  sources?: string;
  linearKey?: string;
  fetcher?: typeof fetch;
  // gh and git go through this, so tests can stand in for them.
  runner?: Runner;
  // On unless started with --no-github-comments: the owner's page may post comments and reviews to the pull request.
  githubComments?: boolean;
  onActivity?: () => void;
  onShutdown?: () => void;
};

// What a cookie gets with no key: pictures and font files, which an <img> or a stylesheet asks for and can't put a header on.
// A screenshot's name is the hash of its content, so it can't be guessed.
const PICTURE = new RegExp(
  `^/api/(?:(?:github|linear/[^/]+|layers/\\d+/comments)/avatar/[^/]+|github/upload/${UPLOAD_ID.source.slice(1, -1)}|fonts/file/[\\w/.-]+|attachments/${IMAGE_ID.source.slice(1, -1)})$`,
);

function safeEqual(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

// What a used owner link answers, since a second opening could be anyone holding the code.
const USED =
  "unauthorised: this owner link has been opened already. Use the browser that opened it, or make a new one there under Open on another device.\n";
const OWNER_DAYS = 30;

export function createApp(deps: AppDeps) {
  const app = new Hono<Env>();
  // Each owner link sets the owner cookie once, so a copy of its code, the session's included, can't make another
  // owner. Its code stays the key of the browser that opened it.
  const ownerKeys = new Set([deps.linkCode, ...(deps.lanCode ? [deps.lanCode] : [])]);
  const unopened = new Set(ownerKeys);
  const isOwnerKey = (value: string) => [...ownerKeys].some(k => safeEqual(value, k));

  app.use("*", async (c, next) => {
    const port = deps.port();
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`, ...(deps.host ? [`${deps.host}:${port}`] : [])];
    const origins = hosts.map(h => `http://${h}`);
    c.header("Cache-Control", "no-store");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header(
      "Content-Security-Policy",
      `default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ${origins.map(o => o.replace("http", "ws")).join(" ")}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    );

    // A page on another site can reach a loopback port, so the name it used and the page it came from are both checked.
    const host = c.req.header("host") ?? "";
    if (!hosts.includes(host)) {
      return c.text("forbidden\n", 403);
    }
    const origin = c.req.header("origin");
    if (origin && !origins.includes(origin)) {
      return c.text("forbidden\n", 403);
    }

    const url = new URL(c.req.url);
    // The path as the router decodes it: /%61pi/review routes to /api/review, so the raw one can't decide who may call.
    const path = c.req.path;
    const code = url.searchParams.get("t");
    const cookieName = `prg_${port}`;
    const cookie = getCookie(c, cookieName);
    const hasOwnerCookie = Boolean(cookie && safeEqual(cookie, deps.cookieSecret));
    const opening = c.req.method === "GET" && path === "/" && code !== null;
    let opened = false;
    if (opening) {
      const known = [...unopened].find(k => safeEqual(code, k));
      if (known) {
        unopened.delete(known);
        opened = true;
        setCookie(c, cookieName, deps.cookieSecret, {
          httpOnly: true,
          sameSite: "Strict",
          path: "/",
          maxAge: OWNER_DAYS * 86_400,
        });
      } else if (!isOwnerKey(code)) {
        return c.text("unauthorised\n", 401);
      } else if (!hasOwnerCookie) {
        return c.text(USED, 401);
      }
    }

    // Monitor's ws source and the browser's WebSocket can't set a header, so those two sockets alone carry theirs in the query.
    const bearer = c.req.header("authorization")?.replace(/^Bearer /, "") ?? (path === "/api/session/ws" ? code : null);
    const key = c.req.header("x-prg-key") ?? (path === "/api/ws" ? url.searchParams.get("k") : null);
    const owner = opened || hasOwnerCookie;
    if (bearer && safeEqual(bearer, deps.token)) {
      c.set("who", "session");
      c.set("author", null);
    } else if (owner) {
      // Browsers send Origin on every write and every socket, so a cookie request without one isn't from the page.
      const needsOrigin = !["GET", "HEAD"].includes(c.req.method) || path === "/api/ws";
      if (needsOrigin && !origin) {
        return c.text("forbidden\n", 403);
      }
      // A cookie goes to every port on this host, so another local server can end up holding it. The key lives in
      // the page's own storage, which is per port, and the API wants both.
      const open = c.req.method === "GET" && (!path.startsWith("/api/") || PICTURE.test(path));
      if (!open && !(key && isOwnerKey(key))) {
        return c.text("unauthorised: open the link your Claude session gave you\n", 401);
      }
      c.set("who", "owner");
      c.set("author", deps.owner);
    } else {
      return c.text("unauthorised: open the link your Claude session gave you\n", 401);
    }
    // Only a caller with a credential keeps the server from stopping when idle.
    deps.onActivity?.();
    await next();
  });

  // A single-use owner link for each address the page can be reached on, to open it on another device of the owner's.
  app.post("/api/owner-link", only("owner"), c => {
    const port = deps.port();
    const places = [
      { label: "This computer", origin: `http://127.0.0.1:${port}` },
      ...(deps.host ? [{ label: "Your network (plain http)", origin: `http://${deps.host}:${port}` }] : []),
    ];
    const links = places.map(({ label, origin }) => {
      const code = randomBytes(24).toString("hex");
      ownerKeys.add(code);
      unopened.add(code);
      return { label, url: `${origin}/?t=${code}` };
    });
    return c.json({ links });
  });

  app.route("/api", reviewRoutes(deps));
  app.route("/api", githubRoutes(deps));
  app.route("/api", linearRoutes(deps));
  app.route("/api", messagesRoutes(deps));
  app.route("/api", ticksRoutes(deps));
  app.route("/api", reviewsRoutes(deps));
  app.route("/api", usagesRoutes(deps));
  app.route("/api", sourceRoutes(deps));
  app.route("/api", commentsRoutes(deps));
  app.route("/api", fontsRoutes(deps));
  app.route("/api", attachmentsRoutes(deps));
  app.route("/api", permissionsRoutes(deps));
  deps.review.onChange(() => deps.store.notify("review"));

  app.all("/api/*", c => c.json({ error: "not found" }, 404));

  app.get("*", async c => {
    const path = resolve(deps.staticDir, c.req.path === "/" ? "index.html" : `.${c.req.path}`);
    const file = path.startsWith(deps.staticDir + sep) ? Bun.file(path) : null;
    if (!file || !(await file.exists())) {
      return c.text("not found\n", 404);
    }
    return c.body(await file.arrayBuffer(), 200, { "Content-Type": file.type });
  });

  return app;
}
