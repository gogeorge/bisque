import { z } from "zod";
import { DraftSchema } from "./schema";
import { AutomationSchema } from "./automation";
import { CodeDraftSchema, type CodeDraft } from "./code";
import { PatchDraftSchema, type PatchDraft } from "./patch";

/**
 * Wire protocol between the composer (host origin) and the conductor
 * (Bisque cloud). Every field here crosses the custody boundary, so each one
 * is listed in Table 1b of the paper and nothing else may be added casually.
 */
const ContextValue = z.union([z.string().max(64), z.number(), z.boolean(), z.null()]);

export const ProposeRequestSchema = z
  .object({
    /** What the user typed: their own disclosure (§3.4). */
    prompt: z.string().min(1).max(4000),
    context: z
      .object({
        page: z.string().max(200).optional(),
        slot: z.string().max(80).optional(),
        locale: z.string().max(10),
        /** Only keys the contract declares in `context`; the conductor rejects others. */
        values: z.record(z.string().max(40), ContextValue).default({}),
      })
      .strict(),
    contract: z.object({ app: z.string().max(80), version: z.string().max(40), hash: z.string().regex(/^[0-9a-f]{64}$/) }).strict(),
    /** Prior turns as text the user typed and short assistant replies; no data. */
    history: z
      .array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(4000) }).strict())
      .max(20)
      .default([]),
    /** The draft being refined, when the user is revising a proposal or a saved artifact: a spec, a patch, or code under Bisque Turbo. */
    current: z.union([DraftSchema, PatchDraftSchema, CodeDraftSchema]).optional(),
    /** Values of fields the host marks `values: "share"` (P1 exception a), keyed `resource.field`. */
    sharedValues: z.record(z.string().max(80), z.array(z.string().max(120)).max(500)).optional(),
    /**
     * Current values of the contract's theme tokens, sent only when the host
     * lets users change the theme by asking. Host settings, not records:
     * typed colours, lengths and options.
     */
    theme: z.record(z.string().max(40), z.string().max(64)).optional(),
    /**
     * True when the host takes automation proposals here and this user may
     * make them. Absent or false: the conductor answers schedule and
     * delivery requests with explain_limit.
     */
    automations: z.boolean().optional(),
    /** The automation being refined, when the user is revising one. */
    currentAutomation: AutomationSchema.optional(),
    /**
     * True when the user turned Bisque Turbo on for this request, the host
     * takes code here and this role may make it. Absent or false: the
     * conductor answers with specs only.
     */
    turbo: z.boolean().optional(),
  })
  .strict();
export type ProposeRequest = z.input<typeof ProposeRequestSchema>;

export type ProposeResponse =
  | { type: "proposal"; proposalId: string; draft: z.infer<typeof DraftSchema>; repaired: boolean; note?: string }
  | { type: "theme"; proposalId: string; tokens: Record<string, string>; repaired: boolean; note?: string }
  | { type: "code"; proposalId: string; draft: CodeDraft; repaired: boolean; note?: string }
  | { type: "patch"; proposalId: string; draft: PatchDraft; repaired: boolean; note?: string }
  | { type: "automation"; proposalId: string; automation: z.infer<typeof AutomationSchema>; repaired: boolean; note?: string }
  | { type: "ask"; question: string; options: string[] }
  | { type: "answer"; text: string }
  | { type: "limit"; message: string; capability: string; nearest?: string }
  | { type: "error"; message: string; problems?: { path: string; message: string }[] };

export type DiagnosticsResponse = { type: "ok"; note?: string } | Extract<ProposeResponse, { type: "proposal" | "code" | "error" }>;

export const PushRequestSchema = z
  .object({
    manifest: z.record(z.string(), z.unknown()),
    review: z.object({ contractHash: z.string().regex(/^[0-9a-f]{64}$/), signer: z.string().min(1).max(200), signedAt: z.string() }).passthrough(),
  })
  .strict();
export type PushRequest = z.infer<typeof PushRequestSchema>;
