import { ENV, PRODUCT, pkg } from "@bisquejs/core";
import { type AppSettings, DEFAULT_LIMITS, type HostApp, PROVIDERS } from "../account";
import { type Built, buildContract, contractCode, type Extras } from "../builder/model";

/**
 * What an app's settings write: the contract additions, the environment
 * and the two server routes. The dashboard shows these beside each setting,
 * so every switch maps to code a team would commit.
 */

export function appExtras(s: AppSettings): Extras {
  return {
    actions: s.features.actions,
    themes: s.features.themes,
    roles: s.roles,
    automations: s.features.automations ? { ...s.automations, intents: s.features.actions ? s.automations.intents : [] } : null,
  };
}

/** The app's contract with its settings applied, through the real `defineBisque`. Null without a contract. */
export const appContract = (app: HostApp): Built | null => (app.contract ? buildContract(app.contract.model, appExtras(app.settings)) : null);
export const appContractCode = (app: HostApp) => (app.contract ? contractCode(app.contract.model, appExtras(app.settings)) : "");

const provider = (p: AppSettings["providers"][number]) => PROVIDERS.find((x) => x.value === p) ?? PROVIDERS[0];

/** `conductorUrl` is set for an app on the hosted service, which holds the model keys and the limits itself. */
export function envFile(app: HostApp, conductorUrl?: string): string {
  const s = app.settings;
  if (conductorUrl)
    return `${[
      `# ${app.name} (${s.environment})`,
      `${PRODUCT.envPrefix}APP=${app.id}`,
      `${ENV.conductorUrl}=${conductorUrl}`,
      `${ENV.publishableKey}=${app.publishableKey}`,
      `${ENV.secretKey}=${app.secretKey || "your-secret-key"}`,
    ].join("\n")}\n`;
  const L = [
    `# ${app.name} (${s.environment})`,
    `${PRODUCT.envPrefix}APP=${app.id}`,
    `${ENV.publishableKey}=${app.publishableKey}`,
    `${ENV.secretKey}=${app.secretKey}`,
    `${PRODUCT.envPrefix}ALLOWED_ORIGINS=${app.origins.join(",")}`,
    "",
    "# Model providers, tried in this order",
    ...s.providers.map((p) => `${provider(p).key}=your-${p}-key`),
    `${ENV.model}=${s.models[s.providers[0] ?? "anthropic"]}`,
  ];
  const limits = [
    ["USER_PER_MINUTE", s.limits.userPerMinute, DEFAULT_LIMITS.userPerMinute],
    ["TENANT_PER_MINUTE", s.limits.tenantPerMinute, DEFAULT_LIMITS.tenantPerMinute],
    ["TENANT_TOKENS_PER_DAY", s.limits.tokensPerDay, DEFAULT_LIMITS.tokensPerDay],
  ] as const;
  L.push("", "# Limits");
  for (const [name, v, d] of limits) L.push(`${v === d ? "# " : ""}${PRODUCT.envPrefix}LIMIT_${name}=${v}${v === d ? " (the default)" : ""}`);
  return `${L.join("\n")}\n`;
}

export function tokenRouteCode(app: HostApp): string {
  const roles = app.settings.roles.map((r) => r.name);
  return [
    `// app/api/${PRODUCT.slug}/token/route.ts`,
    `import { mintBisqueToken } from "${pkg("next/server")}";`,
    "",
    "export async function POST() {",
    "  const session = await getSession();",
    "  if (!session) return new Response(null, { status: 401 });",
    `  // One of: ${roles.join(", ")}. Any other role can't use views.`,
    "  return mintBisqueToken({",
    `    secret: process.env.${ENV.secretKey}!,`,
    `    app: ${JSON.stringify(app.id)},`,
    "    tenant: session.workspaceId,",
    "    user: session.userId,",
    "    role: session.role,",
    `    ttl: ${app.settings.tokenMinutes * 60}, // ${app.settings.tokenMinutes} minutes`,
    "  });",
    "}",
  ].join("\n");
}

export function conductorCode(app: HostApp): string {
  const s = app.settings;
  const used = s.providers.map(provider);
  const one = (p: (typeof used)[number]) => `new ${p.className}({ model: ${JSON.stringify(s.models[p.value])} })`;
  const model = used.length > 1 ? `fallbackProvider([\n    ${used.map(one).join(",\n    ")},\n  ])` : one(used[0] ?? PROVIDERS[0]);
  const imports = [...new Set(used.map((p) => p.className)), ...(used.length > 1 ? ["fallbackProvider"] : []), "memoryLimiter", "staticRegistry"].sort();
  return [
    `// app/api/${PRODUCT.slug}/[...path]/route.ts`,
    `import { conductorRoute } from "${pkg("next/conductor")}";`,
    `import { ${imports.join(", ")} } from "${pkg("conductor")}";`,
    `import { toManifest } from "${pkg("contract")}";`,
    `import contract from "@/${PRODUCT.configFile.replace(/\.ts$/, "")}";`,
    `import review from "@/${PRODUCT.reviewFile}";`,
    "",
    "export const { GET, POST, OPTIONS } = conductorRoute(async () => ({",
    `  basePath: "/api/${PRODUCT.slug}",`,
    "  registry: staticRegistry(",
    `    [{ app: ${JSON.stringify(app.id)}, secretKey: process.env.${ENV.secretKey}!, allowedOrigins: ${JSON.stringify(app.origins)} }],`,
    "    [{ manifest: toManifest(contract), review }],",
    `    { requireSignature: ${s.requireSignature} },`,
    "  ),",
    `  model: ${model},`,
    `  limiter: memoryLimiter({ userPerMinute: ${s.limits.userPerMinute}, tenantPerMinute: ${s.limits.tenantPerMinute}, tenantTokensPerDay: ${s.limits.tokensPerDay} }),`,
    "}));",
  ].join("\n");
}
