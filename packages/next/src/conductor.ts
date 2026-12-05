import { createConductorApp, type ConductorOptions } from "@crasi/bisque-conductor";

export type ConductorRouteOptions = ConductorOptions & {
  /** The route's path prefix, e.g. "/api/bisque" for `app/api/bisque/[...path]/route.ts`. */
  basePath: string;
};

/**
 * The conductor inside a Next.js host, as route handlers:
 *
 * ```ts
 * // app/api/bisque/[...path]/route.ts
 * export const { GET, POST, OPTIONS } = conductorRoute(async () => ({ basePath: "/api/bisque", ... }));
 * ```
 *
 * Options are built on the first request, not at import, so `next build`
 * never needs the provider keys and env is read at runtime. The custody
 * boundary is the wire protocol, which is the same in and out of process:
 * the conductor only ever receives what `ProposeRequestSchema` admits.
 */
export function conductorRoute(options: ConductorRouteOptions | (() => ConductorRouteOptions | Promise<ConductorRouteOptions>)) {
  let app: Promise<ReturnType<typeof createConductorApp>> | null = null;
  const get = () =>
    (app ??= Promise.resolve(typeof options === "function" ? options() : options)
      .then((o) => createConductorApp(o))
      .catch((e) => {
        app = null;
        throw e;
      }));
  const handler = async (req: Request): Promise<Response> => (await get()).fetch(req);
  return { GET: handler, POST: handler, OPTIONS: handler };
}
