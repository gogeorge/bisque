/**
 * Every place the product name, package scope, CLI binary or a domain appears
 * reads it from here (decision D5: "Bisque" is a working name pending
 * trademark clearance, so a rename must stay mechanical). Domains use the
 * reserved `.example` TLD until real ones are registered.
 */
// Note for the rename: the unscoped npm name "bisque" belongs to an unrelated
// package, so `npx bisque` without a local install runs someone else's code.
// Docs and printed hints use `npx --no bisque`; a final CLI name should be
// one nobody else holds on the registry.
export const PRODUCT = {
  name: "Bisque",
  slug: "bisque",
  scope: "@crasi",
  /** Published names are the scope, this prefix and the short name: `@crasi/bisque-react`. */
  pkgPrefix: "bisque-",
  cli: "bisque",
  envPrefix: "BISQUE_",
  cloudDomain: "bisque.example",
  /** Each host gets `<host>.run.bisque.example` as its sandbox runtime origin (L3, after v1). */
  runtimeDomainSuffix: "run.bisque.example",
  conductorUrl: "https://api.bisque.example",
  configFile: "bisque.config.ts",
  reviewFile: "bisque.review.json",
  lockFile: ".bisque/contract.lock.json",
  artifactsTable: "bisque_artifacts",
  usageTable: "bisque_usage",
} as const;

/**
 * The published name of a package, or one of its subpaths:
 * `pkg("react")` is `@crasi/bisque-react`, `pkg("next/server")` is
 * `@crasi/bisque-next/server`. Nothing spells a package name any other way.
 */
export function pkg(path: string): string {
  return `${PRODUCT.scope}/${PRODUCT.pkgPrefix}${path}`;
}

export const ENV = {
  publishableKey: `${PRODUCT.envPrefix}PUBLISHABLE_KEY`,
  secretKey: `${PRODUCT.envPrefix}SECRET_KEY`,
  conductorUrl: `${PRODUCT.envPrefix}CONDUCTOR_URL`,
  model: `${PRODUCT.envPrefix}MODEL`,
} as const;

/** Version of the artifact body format. Independent of SDK semver (§7.6). */
export const ARTIFACT_FORMAT_VERSION = 1;

/** Hard ceiling on rows any query may return, whatever a resource's cap says. */
export const MAX_ROWS = 5_000;

export function runtimeOrigin(hostSlug: string): string {
  return `https://${hostSlug}.${PRODUCT.runtimeDomainSuffix}`;
}
