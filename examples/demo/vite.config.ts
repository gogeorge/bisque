import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { mintBisqueToken } from "@crasi/bisque-next/server";

/**
 * The host's token route (Listing 2), served by the dev server: it reads
 * the signed-in user (here, a demo cookie) and mints a 15-minute token with
 * the secret key, which never reaches the browser.
 */
const USERS: Record<string, { role: string; locale: string }> = { ana: { role: "member", locale: "en" }, mihai: { role: "admin", locale: "ro" } };

function tokenRoute(): Plugin {
  return {
    name: "bisque-token-route",
    configureServer(server) {
      server.middlewares.use("/api/bisque/token", async (req, res) => {
        if (req.method !== "POST") {
          res.statusCode = 405;
          return res.end();
        }
        const user = /(?:^|;\s*)demo_user=(\w+)/.exec(req.headers.cookie ?? "")?.[1] ?? "ana";
        const u = USERS[user];
        if (!u) {
          res.statusCode = 401;
          return res.end();
        }
        const r = await mintBisqueToken({ secret: process.env.BISQUE_SECRET_KEY!, tenant: "stv-foods", user, role: u.role, locale: u.locale });
        res.setHeader("content-type", "application/json");
        res.setHeader("cache-control", "no-store");
        res.end(await r.text());
      });
    },
  };
}

const stub = (name: string) => fileURLToPath(new URL(`./src/hosted-stubs/${name}`, import.meta.url));

export default defineConfig(({ mode }) => {
  // Two pages: the 4caster-shaped host and the playground.
  const input = { demo: "index.html", playground: "playground.html" };
  if (mode !== "hosted")
    return {
      plugins: [react(), tokenRoute()],
      build: { rollupOptions: { input } },
      define: {
        __CONDUCTOR_URL__: JSON.stringify("http://localhost:8787"),
        __MODEL_LABEL__: JSON.stringify("scripted stand-in"),
        __IN_PAGE__: "false",
      },
    };
  // `vite build --mode hosted`: a static copy for the website at /demo/, with the
  // conductor and token route inside the page (src/inpage.ts) and no server at all.
  return {
    base: "/demo/",
    plugins: [react()],
    build: { rollupOptions: { input }, outDir: "../../apps/site/dist/demo", emptyOutDir: true, chunkSizeWarningLimit: 1500 },
    define: {
      __CONDUCTOR_URL__: JSON.stringify("/demo/conductor"),
      __MODEL_LABEL__: JSON.stringify("scripted stand-in, in this page"),
      __IN_PAGE__: "true",
    },
    resolve: {
      // The conductor's file-backed stores and the Anthropic SDK are never called in the page.
      alias: { "node:fs/promises": stub("fs.ts"), "node:path": stub("path.ts"), "@anthropic-ai/sdk": stub("anthropic.ts") },
    },
  };
});
