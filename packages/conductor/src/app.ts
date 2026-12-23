import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { Conductor, ConductorError, type ConductorOptions } from "./conductor";

/** A push carries a whole manifest; a proposal, at most 500 shared values per field and one draft. */
const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;

async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch (e) {
    // The size limit surfaces while the body is read, so it has to pass through.
    if (e instanceof HTTPException) throw e;
    throw new ConductorError(400, "the request body is not valid JSON");
  }
}

/**
 * HTTP surface of the conductor. A separate service, never inside the host's
 * process, so the custody boundary is real and testable (Appendix C.4).
 */
export function createConductorApp(
  opts: ConductorOptions & { conductor?: Conductor; maxBodyBytes?: number /** e.g. "/api/bisque" when mounted in a host route. */; basePath?: string },
) {
  const conductor = opts.conductor ?? new Conductor(opts);
  const app = opts.basePath ? new Hono().basePath(opts.basePath.replace(/\/$/, "")) : new Hono();

  app.use(
    "/v1/*",
    cors({
      // Preflights carry no credentials, so allow any origin some registered app lists.
      origin: async (origin) => {
        const known = opts.registry.allowsOrigin ? await opts.registry.allowsOrigin(origin) : (await opts.registry.apps()).some((a) => a.allowedOrigins.includes(origin));
        return known ? origin : null;
      },
      allowHeaders: ["authorization", "content-type"],
      allowMethods: ["POST", "GET", "OPTIONS"],
      maxAge: 600,
    }),
  );
  app.use("/v1/*", bodyLimit({ maxSize: opts.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES, onError: (c) => c.json({ error: "the request body is too large" }, 413) }));

  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse();
    if (err instanceof ConductorError) {
      if (err.retryAfterSeconds) c.header("retry-after", String(err.retryAfterSeconds));
      return c.json({ error: err.message, problems: err.problems }, err.status);
    }
    console.error(err);
    return c.json({ error: "internal error" }, 500);
  });

  app.get("/health", (c) => c.json({ ok: true, model: opts.model.name }));

  app.post("/v1/apps/:app/contracts", async (c) => c.json(await conductor.push(c.req.param("app"), c.req.header("authorization"), await readJson(c))));

  app.post("/v1/propose", async (c) => {
    const claims = await conductor.authenticate(c.req.header("authorization"));
    return c.json(await conductor.propose(claims, await readJson(c)));
  });

  app.post("/v1/proposals/:id/diagnostics", async (c) => {
    const claims = await conductor.authenticate(c.req.header("authorization"));
    return c.json(await conductor.diagnostics(claims, c.req.param("id"), await readJson(c)));
  });

  return app;
}
