export type Role = string;
export type Locale = string;

/** What the identity adapter (ι) reports for the current session. */
export type Identity = {
  tenant: string;
  user: string;
  role: Role;
  locale: Locale;
  /** Display name for attribution on shared artifacts. Never sent to the conductor. */
  name?: string;
};

/** Localized text: one entry per host locale. The default locale is required. */
export type LocalizedText = Record<Locale, string>;

export type ArtifactLayer = "spec" | "patch" | "code";
export type Visibility = "private" | "workspace";
export type ArtifactStatus = "live" | "broken" | "disabled" | "archived";

/** Passed to every intent body: who acts, and which artifact asked (for the host's audit tag). */
export type IntentContext = { identity: Identity; artifactId: string | null };

export type IntentResult = { id?: string; undo?: () => Promise<void> | void; [k: string]: unknown } | void;

/** A host write path, shared by the host's own UI and Bisque (Listing 7). */
// biome-ignore lint/suspicious/noExplicitAny: a host's handlers each take their own argument type, and parameters are contravariant.
export type IntentHandler<A = any> = (args: A, ctx: IntentContext) => Promise<IntentResult> | IntentResult;

// biome-ignore lint/suspicious/noExplicitAny: as for IntentHandler.
export type NavigationHandler<A = any> = (args: A) => void;

export type Json = string | number | boolean | null | Json[] | { [k: string]: Json };
