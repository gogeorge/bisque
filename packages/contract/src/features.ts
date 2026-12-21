import type { ContractManifest } from "./manifest";

/**
 * Where each code capability lives: in the main product, behind Bisque
 * Turbo (`/turbo` in a chat), or off.
 *
 * - `main`: any chat may get it; nobody types `/turbo`.
 * - `turbo`: a chat gets it only after the user types `/turbo`.
 * - `off`: nobody gets it; the validator and the runtime refuse it.
 *
 * The tier decides what a chat may *propose*. Once saved, an artifact keeps
 * running wherever its features are not `off`, whichever chat made it.
 *
 * {@link FEATURE_TIERS} is Bisque's own choice for every app, and the one
 * place to change it: moving a feature to `main` releases it from Turbo,
 * and setting every feature to `main` retires Turbo altogether (the
 * composer then hides `/turbo`). A contract may override it per app with
 * `features`; `turbo: false` turns every code feature off.
 */
export const FEATURES = {
  code: { label: "views and tools written as code", dependsOn: null },
  memory: { label: "remembering settings and notes for the user", dependsOn: "code" },
  timers: { label: "refreshing on a timer", dependsOn: "code" },
  plans: { label: "several changes under one confirmation", dependsOn: "code" },
  context: { label: "setting the page context for the views around it", dependsOn: "code" },
  files: { label: "reading a file the user picks", dependsOn: "code" },
  exports: { label: "downloading, copying and printing", dependsOn: "code" },
  canvas: { label: "canvas drawing", dependsOn: "code" },
  icons: { label: "icons", dependsOn: "code" },
  addons: { label: "add-ons that work across the app", dependsOn: "code" },
  hooks: { label: "extra columns and colours in the app's own tables", dependsOn: "addons" },
  layouts: { label: "rearranging the app's own pages", dependsOn: "addons" },
  commands: { label: "commands and keyboard shortcuts", dependsOn: "addons" },
  dialogs: { label: "panels that open over the app", dependsOn: "addons" },
  automationScripts: { label: "code in automations", dependsOn: null },
  codeEditing: { label: "editing code by hand, and converting views to code", dependsOn: "code" },
  codeTemplates: { label: "sharing code as templates", dependsOn: "code" },
} as const satisfies Record<string, { label: string; dependsOn: string | null }>;

export type Feature = keyof typeof FEATURES;
export type Tier = "main" | "turbo" | "off";
export type FeatureTiers = Record<Feature, Tier>;

export const FEATURE_IDS = Object.keys(FEATURES) as Feature[];
export const TIERS: readonly Tier[] = ["off", "turbo", "main"];

/**
 * Bisque's choice, for every app that does not override it. Today all of
 * Turbo is behind `/turbo`. Edit this table to move features to the main
 * product (or switch them off) in a release.
 */
export const FEATURE_TIERS: FeatureTiers = {
  code: "turbo",
  memory: "turbo",
  timers: "turbo",
  plans: "turbo",
  context: "turbo",
  files: "turbo",
  exports: "turbo",
  canvas: "turbo",
  icons: "turbo",
  addons: "turbo",
  hooks: "turbo",
  layouts: "turbo",
  commands: "turbo",
  dialogs: "turbo",
  automationScripts: "turbo",
  codeEditing: "turbo",
  codeTemplates: "turbo",
};

const rank = (t: Tier) => TIERS.indexOf(t);
const lower = (a: Tier, b: Tier): Tier => (rank(a) <= rank(b) ? a : b);

/** Whether a code artifact has anywhere to go: a slot that takes code, an extension point or a layout. */
function hasPlaceForCode(m: ContractManifest): boolean {
  return (
    Object.values(m.slots).some((s) => s.accepts.includes("code") || s.accepts.includes("spec") || s.accepts.includes("page")) ||
    Object.keys(m.extensionPoints).length > 0 ||
    Object.keys(m.layouts ?? {}).length > 0
  );
}

/**
 * The tiers in force for one app: Bisque's {@link FEATURE_TIERS} (or
 * `base`), then the contract's `features`, then `turbo: false` (all off).
 * A feature is never more available than the feature it depends on, and
 * code is off in an app that has nowhere to put it.
 */
export function resolveFeatures(m: Pick<ContractManifest, "turbo" | "features" | "slots" | "extensionPoints" | "layouts">, base: FeatureTiers = FEATURE_TIERS): FeatureTiers {
  const out = {} as FeatureTiers;
  const wanted = (f: Feature): Tier => (m.turbo === false ? "off" : (m.features?.[f] ?? base[f]));
  const resolve = (f: Feature): Tier => {
    if (out[f]) return out[f];
    let t = wanted(f);
    if (f === "code" && !hasPlaceForCode(m as ContractManifest)) t = "off";
    const dep = FEATURES[f].dependsOn as Feature | null;
    if (dep) t = lower(t, resolve(dep));
    out[f] = t;
    return t;
  };
  for (const f of FEATURE_IDS) resolve(f);
  return out;
}

/** Whether a chat may use a feature now: `main` always, `turbo` once the user typed `/turbo`. */
export function featureOn(tiers: FeatureTiers, f: Feature, chatTurbo: boolean): boolean {
  const t = tiers[f];
  return t === "main" || (t === "turbo" && chatTurbo);
}

/** Features a chat may use now. */
export function featuresOn(tiers: FeatureTiers, chatTurbo: boolean): Feature[] {
  return FEATURE_IDS.filter((f) => featureOn(tiers, f, chatTurbo));
}

/** Features that typing `/turbo` would add to this chat. Empty when Turbo has nothing left to unlock. */
export function featuresBehindTurbo(tiers: FeatureTiers): Feature[] {
  return FEATURE_IDS.filter((f) => tiers[f] === "turbo");
}

/** Whether `/turbo` means anything in this app: some feature is still behind it. */
export function turboMatters(tiers: FeatureTiers): boolean {
  return featuresBehindTurbo(tiers).length > 0;
}

/** Problems with a contract's `features` override. */
export function featureProblems(features: unknown): string[] {
  if (features === undefined) return [];
  if (!features || typeof features !== "object" || Array.isArray(features)) return ["features must be an object of feature: tier"];
  const out: string[] = [];
  for (const [k, v] of Object.entries(features)) {
    if (!(k in FEATURES)) out.push(`features: unknown feature "${k}" (features: ${FEATURE_IDS.join(", ")})`);
    else if (!TIERS.includes(v as Tier)) out.push(`features.${k}: tier must be main, turbo or off`);
  }
  return out;
}
