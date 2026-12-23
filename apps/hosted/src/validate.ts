import { z } from "zod";
import { MODEL_OPTIONS } from "@bisquejs/core";
import type { AppSettings } from "@bisquejs/site/rules";

const names = z.array(z.string().max(100)).max(500);
const some = z.union([z.literal("*"), names]);
const model = z.string().max(100);

export const SettingsSchema = z
  .object({
    environment: z.enum(["development", "production"]),
    features: z.object({ actions: z.boolean(), themes: z.boolean(), automations: z.boolean() }).strict(),
    roles: z
      .array(z.object({ name: z.string().regex(/^[a-z][a-z0-9_]{0,40}$/), reads: some, intents: some, workspace: z.boolean() }).strict())
      .min(1)
      .max(50),
    automations: z
      .object({ cadence: z.enum(["day", "hour"]), channels: names, roles: some, maxPerUser: z.number().int().min(1).max(10_000), timeZone: z.string().max(60), intents: names })
      .strict(),
    requireSignature: z.boolean(),
    tokenMinutes: z.number().int().min(1).max(60),
    // The service calls the model with its own key, and only for models whose price it knows.
    providers: z.tuple([z.literal("anthropic")]),
    models: z.object({ anthropic: z.enum(MODEL_OPTIONS.map((o) => o.id)), openai: model, gemini: model }).strict(),
    limits: z
      .object({
        userPerMinute: z.number().int().min(1).max(10_000),
        tenantPerMinute: z.number().int().min(1).max(100_000),
        tokensPerDay: z.number().int().min(1).max(10_000_000_000),
      })
      .strict(),
  })
  .strict() satisfies z.ZodType<AppSettings>;

/** The dashboard's form of a contract. Only the team's own dashboard reads it, and rebuilds the contract from it with every check. */
export const ContractModelSchema = z.looseObject({
  app: z.string().max(100),
  version: z.string().max(40),
  resources: z.array(z.looseObject({ name: z.string() })).max(500),
  intents: z.array(z.looseObject({ name: z.string() })).max(500),
  slots: z.array(z.looseObject({ name: z.string() })).max(500),
});

export const text = (max: number) => z.string().trim().max(max);
export const PushSchema = z.object({ manifest: z.looseObject({ app: z.string(), version: z.string().max(40), resources: z.record(z.string(), z.unknown()) }) });
