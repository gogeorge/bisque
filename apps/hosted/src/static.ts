import { relative } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import type { Hono } from "hono";

/** Serves the built site from the same origin as its API, so the session cookie never crosses sites. */
export function site(app: Hono, dir: string) {
  const root = relative(process.cwd(), dir) || ".";
  app.get("*", serveStatic({ root }));
  // Pages have no file of their own: the site's router draws them.
  app.get("/demo", (c) => c.redirect("/demo/"));
  app.get("*", async (c, next) => (/^\/(api|v1|assets)\//.test(c.req.path) ? c.notFound() : serveStatic({ root, path: "index.html" })(c, next)));
}
