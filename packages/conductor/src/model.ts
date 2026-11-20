/**
 * The model seam (decision D2). The conductor talks to this interface; the
 * Anthropic implementation is the v1 default, and a host-key or other
 * provider can replace it without touching the conductor.
 */
export type ModelTool = { name: string; description: string; input_schema: Record<string, unknown> };

export type ModelBlock =
  | { type: "text"; text: string }
  /** `provider` holds provider-specific data (e.g. Gemini's thought signature) that must go back unchanged. */
  | { type: "tool_use"; id: string; name: string; input: unknown; provider?: unknown }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean }
  /** Provider-specific blocks (thinking, fallback markers) passed back unchanged. */
  | { type: "opaque"; raw: unknown };

export type ModelMessage = { role: "user" | "assistant"; content: ModelBlock[] };

export type Effort = "low" | "medium" | "high";

export type CallType = "spec" | "refine" | "repair";

export type ModelRequest = {
  /** System blocks in order. `cache: true` puts a prompt-cache breakpoint after the block. */
  system: { text: string; cache?: boolean }[];
  messages: ModelMessage[];
  tools: ModelTool[];
  effort: Effort;
  maxTokens: number;
  callType: CallType;
};

/**
 * Tokens one call used. `input` is uncached input only, for every provider:
 * Anthropic reports it that way, while OpenAI and Gemini count cached
 * tokens inside their prompt totals, so their adapters subtract them. Budgets
 * and the usage log then mean the same thing whichever model answered.
 */
export type ModelUsage = { input: number; output: number; cacheRead: number; cacheWrite: number };

export type ModelResponse = {
  content: ModelBlock[];
  stopReason: "end_turn" | "tool_use" | "max_tokens" | "refusal" | string;
  usage: ModelUsage;
  model: string;
  /** Which provider answered, when a fallback chain is in front of several. */
  provider?: string;
};

/**
 * A failed provider call with its HTTP status, so a fallback chain can tell
 * a rate limit (try the next provider) from a bad request (stop).
 */
export class ProviderError extends Error {
  constructor(
    readonly provider: string,
    readonly status: number,
    message: string,
  ) {
    super(`${provider} ${status}: ${message}`);
    this.name = "ProviderError";
  }
}

export interface ModelProvider {
  readonly name: string;
  complete(req: ModelRequest): Promise<ModelResponse>;
}

/**
 * A provider that answers from a function, for tests and for running the
 * demo without a model key. It records every request it receives, which is
 * what the H3 custody test inspects.
 */
export class ScriptedProvider implements ModelProvider {
  readonly name = "scripted";
  readonly requests: ModelRequest[] = [];
  constructor(private readonly respond: (req: ModelRequest, call: number) => ModelBlock[] | Promise<ModelBlock[]>) {}
  async complete(req: ModelRequest): Promise<ModelResponse> {
    this.requests.push(structuredClone(req));
    const content = await this.respond(req, this.requests.length - 1);
    const text = JSON.stringify(req);
    return {
      content,
      stopReason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn",
      usage: { input: Math.ceil(text.length / 4), output: Math.ceil(JSON.stringify(content).length / 4), cacheRead: 0, cacheWrite: 0 },
      model: "scripted",
    };
  }
}

let toolSeq = 0;
export function toolUse(name: string, input: unknown): ModelBlock {
  return { type: "tool_use", id: `toolu_scripted_${++toolSeq}`, name, input };
}
