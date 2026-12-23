import Anthropic from "@anthropic-ai/sdk";
import { resolveModel } from "@bisquejs/core";
import type { ModelBlock, ModelProvider, ModelRequest, ModelResponse } from "./model";

export { DEFAULT_MODEL } from "@bisquejs/core";

export type AnthropicProviderOptions = {
  /** Defaults to ANTHROPIC_API_KEY (or another credential the SDK resolves). */
  apiKey?: string;
  /** A model id, or an alias from `MODEL_OPTIONS`: `haiku`, `sonnet`, `opus` (the default) or `fable`. */
  model?: string;
  /**
   * Server-side refusal fallback (`fallbacks: "default"`). On by default.
   * Turn it off if the host was promised zero data retention and the
   * fallback route could reach a model outside those terms (§3.4).
   */
  fallbacks?: boolean;
};

/**
 * Claude via the official SDK. Non-streaming: proposals are small (Table 2:
 * ≤1.5k output tokens for a spec), and the conductor needs the whole tool
 * call before it can validate anything.
 */
export class AnthropicProvider implements ModelProvider {
  readonly name = "anthropic";
  private readonly client: Anthropic;
  readonly model: string;
  private readonly fallbacks: boolean;

  constructor(opts: AnthropicProviderOptions = {}) {
    this.client = new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {});
    this.model = resolveModel(opts.model);
    // Haiku has no server-side refusal fallback to ask for.
    this.fallbacks = (opts.fallbacks ?? true) && !this.model.startsWith("claude-haiku-");
  }

  async complete(req: ModelRequest): Promise<ModelResponse> {
    const system: Anthropic.Beta.BetaTextBlockParam[] = req.system.map((s) => ({
      type: "text",
      text: s.text,
      ...(s.cache ? { cache_control: { type: "ephemeral" as const } } : {}),
    }));
    const messages: Anthropic.Beta.BetaMessageParam[] = req.messages.map((m) => ({
      role: m.role,
      content: m.content.map(toParam),
    }));
    const tools: Anthropic.Beta.BetaTool[] = req.tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.input_schema as Anthropic.Beta.BetaTool.InputSchema,
    }));
    const response = await this.client.beta.messages.create({
      model: this.model,
      max_tokens: req.maxTokens,
      system,
      messages,
      tools,
      // Forced tool_choice is rejected on this model family; the system prompt asks for exactly one tool call.
      tool_choice: { type: "auto", disable_parallel_tool_use: true },
      output_config: { effort: req.effort },
      ...(this.fallbacks ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
    });
    return {
      content: response.content.map(fromBlock),
      stopReason: response.stop_reason ?? "end_turn",
      usage: {
        input: response.usage.input_tokens,
        output: response.usage.output_tokens,
        cacheRead: response.usage.cache_read_input_tokens ?? 0,
        cacheWrite: response.usage.cache_creation_input_tokens ?? 0,
      },
      model: response.model,
      provider: this.name,
    };
  }
}

function toParam(b: ModelBlock): Anthropic.Beta.BetaContentBlockParam {
  switch (b.type) {
    case "text":
      return { type: "text", text: b.text };
    case "tool_use":
      return { type: "tool_use", id: b.id, name: b.name, input: b.input as Record<string, unknown> };
    case "tool_result":
      return { type: "tool_result", tool_use_id: b.tool_use_id, content: b.content, is_error: b.is_error };
    case "opaque":
      return b.raw as Anthropic.Beta.BetaContentBlockParam;
  }
}

function fromBlock(b: Anthropic.Beta.BetaContentBlock): ModelBlock {
  if (b.type === "text") return { type: "text", text: b.text };
  if (b.type === "tool_use") return { type: "tool_use", id: b.id, name: b.name, input: b.input };
  // Thinking blocks and fallback markers go back to the API exactly as received.
  return { type: "opaque", raw: b };
}
