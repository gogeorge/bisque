import { ProviderError, type ModelBlock, type ModelMessage, type ModelProvider, type ModelRequest, type ModelResponse } from "./model";

export type OpenAIProviderOptions = {
  /** Defaults to OPENAI_API_KEY. */
  apiKey?: string;
  model?: string;
  /** Any OpenAI-compatible Chat Completions endpoint. */
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Send `reasoning_effort` (only reasoning models accept it). */
  reasoning?: boolean;
};

type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[] }
  | { role: "tool"; tool_call_id: string; content: string };

/** OpenAI Chat Completions over REST (no SDK dependency). */
export class OpenAIProvider implements ModelProvider {
  readonly name = "openai";
  readonly model: string;
  private readonly key: string;
  private readonly base: string;
  private readonly f: typeof fetch;
  private readonly reasoning: boolean;

  constructor(opts: OpenAIProviderOptions = {}) {
    this.key = opts.apiKey ?? globalThis.process?.env?.OPENAI_API_KEY ?? "";
    this.model = opts.model ?? "gpt-4o-mini";
    this.base = (opts.baseUrl ?? "https://api.openai.com/v1").replace(/\/$/, "");
    this.f = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
    this.reasoning = opts.reasoning ?? false;
  }

  async complete(req: ModelRequest): Promise<ModelResponse> {
    if (!this.key) throw new ProviderError(this.name, 401, "no API key (set OPENAI_API_KEY)");
    const body = {
      model: this.model,
      messages: toChatMessages(req),
      tools: req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema } })),
      tool_choice: "auto",
      parallel_tool_calls: false,
      max_completion_tokens: req.maxTokens,
      ...(this.reasoning ? { reasoning_effort: req.effort } : {}),
    };
    const res = await this.f(`${this.base}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.key}` },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as ChatResponse;
    if (!res.ok) throw new ProviderError(this.name, res.status, json.error?.message ?? res.statusText);
    const choice = json.choices?.[0];
    const msg = choice?.message ?? {};
    const content: ModelBlock[] = [];
    if (msg.content) content.push({ type: "text", text: msg.content });
    for (const c of msg.tool_calls ?? []) {
      let input: unknown = {};
      try {
        input = JSON.parse(c.function.arguments || "{}");
      } catch {
        input = {};
      }
      content.push({ type: "tool_use", id: c.id, name: c.function.name, input });
    }
    const finish = choice?.finish_reason;
    return {
      content,
      stopReason:
        finish === "length" ? "max_tokens" : finish === "content_filter" || msg.refusal ? "refusal" : content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn",
      // prompt_tokens includes the cached ones; input counts only the rest, as Anthropic's does.
      usage: {
        input: Math.max(0, (json.usage?.prompt_tokens ?? 0) - (json.usage?.prompt_tokens_details?.cached_tokens ?? 0)),
        output: json.usage?.completion_tokens ?? 0,
        cacheRead: json.usage?.prompt_tokens_details?.cached_tokens ?? 0,
        cacheWrite: 0,
      },
      model: json.model ?? this.model,
      provider: this.name,
    };
  }
}

type ChatResponse = {
  choices?: {
    message?: { content?: string | null; refusal?: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[] };
    finish_reason?: string;
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
  model?: string;
  error?: { message?: string };
};

export function toChatMessages(req: Pick<ModelRequest, "system" | "messages">): ChatMessage[] {
  const out: ChatMessage[] = [{ role: "system", content: req.system.map((s) => s.text).join("\n\n") }];
  for (const m of req.messages as ModelMessage[]) {
    if (m.role === "assistant") {
      const text = m.content
        .filter((b) => b.type === "text")
        .map((b) => (b as { text: string }).text)
        .join("\n");
      const calls = m.content.filter((b): b is Extract<ModelBlock, { type: "tool_use" }> => b.type === "tool_use");
      out.push({
        role: "assistant",
        content: text || null,
        ...(calls.length ? { tool_calls: calls.map((c) => ({ id: c.id, type: "function" as const, function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) } })) } : {}),
      });
      continue;
    }
    // Tool results must directly follow the assistant turn that called them.
    for (const b of m.content) if (b.type === "tool_result") out.push({ role: "tool", tool_call_id: b.tool_use_id, content: b.content });
    const text = m.content
      .filter((b) => b.type === "text")
      .map((b) => (b as { text: string }).text)
      .join("\n");
    if (text) out.push({ role: "user", content: text });
  }
  return out;
}
