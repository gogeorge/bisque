import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { LimitReason } from "./limits";
import type { CallType, ModelUsage } from "./model";

/**
 * Usage events (decision D4: no billing code in v1, log tokens per tenant
 * and call type). Ceiling hits are logged too, as the raw material for
 * demand analytics (Flow D), along with refused requests and failed model
 * calls. None of them carries the user's prompt.
 */
export type UsageEvent =
  | ({
      kind: "model_call";
      at: string;
      app: string;
      tenant: string;
      callType: CallType;
      model: string;
      /** Set when a fallback chain answered: which provider it was. */
      provider?: string;
      latencyMs: number;
      outcome: "proposal" | "code" | "patch" | "theme" | "automation" | "ask" | "answer" | "limit" | "invalid" | "error";
    } & ModelUsage)
  | { kind: "ceiling"; at: string; app: string; tenant: string; capability: string }
  | { kind: "limited"; at: string; app: string; tenant: string; reason: LimitReason }
  | { kind: "model_error"; at: string; app: string; tenant: string; callType: CallType; provider: string; latencyMs: number; status: number | null; error: string };

export interface UsageSink {
  record(e: UsageEvent): void | Promise<void>;
}

export function memoryUsage(): UsageSink & { events: UsageEvent[] } {
  const events: UsageEvent[] = [];
  return { events, record: (e) => void events.push(e) };
}

export function jsonlUsage(path: string): UsageSink {
  let ready: Promise<unknown> | null = null;
  return {
    async record(e) {
      ready ??= mkdir(dirname(path), { recursive: true });
      await ready;
      await appendFile(path, `${JSON.stringify(e)}\n`);
    },
  };
}
