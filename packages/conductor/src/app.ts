import { Hono } from "hono";
import { cors } from "hono/cors";
import { Conductor, ConductorError, type ConductorOptions } from "./conductor";

/**
 * HTTP surface of the conductor. A separate service, never inside the host's
 * process, so the custody boundary is real and testable (Appendix C.4).
 */
export function createConductorApp(opts: ConductorOptions & { conductor?: Conductor; /** e.g. "/api/bisque" when mounted in a host route. */ basePath?: string }) {
  const conductor = opts.conductor ?? new Conductor(opts);
  const app = opts.basePath ? new Hono().basePath(opts.basePath.replace(/\/$/, "")) : new Hono();

  app.use(
    "/v1/*",
    cors({
      // Preflights carry no credentials, so allow any origin some registered app lists.
      origin: (origin) => (opts.registry.apps().some((a) => a.allowedOrigins.includes(origin)) ? origin : null),
      allowHeaders: ["authorization", "content-type"],
      allowMethods: ["POST", "GET", "OPTIONS"],
      maxAge: 600,
    }),
  );

  app.onError((err, c) => {
    if (err instanceof ConductorError) return c.json({ error: err.message, problems: err.problems }, err.status);
    console.error(err);
    return c.json({ error: "internal error" }, 500);
  });

  app.get("/health", (c) => c.json({ ok: true, model: opts.model.name }));

  app.post("/v1/apps/:app/contracts", async (c) => c.json(await conductor.push(c.req.param("app"), c.req.header("authorization"), await c.req.json())));

  app.post("/v1/propose", async (c) => {
    const claims = await conductor.authenticate(c.req.header("authorization"));
    return c.json(await conductor.propose(claims, await c.req.json()));
  });

  app.post("/v1/proposals/:id/diagnostics", async (c) => {
    const claims = await conductor.authenticate(c.req.header("authorization"));
    return c.json(await conductor.diagnostics(claims, c.req.param("id"), await c.req.json()));
  });

  return app;
}
