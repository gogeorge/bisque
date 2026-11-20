import { ProviderError, type Effort, type ModelBlock, type ModelMessage, type ModelProvider, type ModelRequest, type ModelResponse } from "./model";

export type GeminiProviderOptions = {
  /** Defaults to GOOGLE_API_KEY, then GEMINI_API_KEY. */
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Thinking tokens per effort level. Set an entry to 0 to turn thinking off for it. */
  thinking?: Partial<Record<Effort, number>>;
};

type Part = Record<string, unknown>;

/**
 * Gemini over its REST API (no SDK dependency). Function calling with the
 * tools' JSON Schemas passed as `parametersJsonSchema`, so the same tool
 * definitions serve every provider. Prompt-cache breakpoints are ignored:
 * Gemini caches implicitly.
 */
export class GeminiProvider implements ModelProvider {
  readonly name = "gemini";
  readonly model: string;
  private readonly key: string;
  private readonly base: string;
  private readonly f: typeof fetch;
  private readonly thinking: Record<Effort, number>;

  constructor(opts: GeminiProviderOptions = {}) {
    this.key = opts.apiKey ?? globalThis.process?.env?.GOOGLE_API_KEY ?? globalThis.process?.env?.GEMINI_API_KEY ?? "";
    this.model = opts.model ?? "gemini-2.5-flash";
    this.base = (opts.baseUrl ?? "https://generativelanguage.googleapis.com").replace(/\/$/, "");
    this.f = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
    this.thinking = { low: 0, medium: 1024, high: 4096, ...opts.thinking };
  }

  async complete(req: ModelRequest): Promise<ModelResponse> {
    if (!this.key) throw new ProviderError(this.name, 401, "no API key (set GOOGLE_API_KEY)");
    const body = {
      systemInstruction: { parts: [{ text: req.system.map((s) => s.text).join("\n\n") }] },
      contents: toContents(req.messages),
      tools: [{ functionDeclarations: req.tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.input_schema })) }],
      toolConfig: { functionCallingConfig: { mode: "AUTO" } },
      generationConfig: { maxOutputTokens: req.maxTokens, thinkingConfig: { thinkingBudget: this.thinking[req.effort] } },
    };
    const res = await this.f(`${this.base}/v1beta/models/${encodeURIComponent(this.model)}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": this.key },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as GeminiResponse;
    if (!res.ok) throw new ProviderError(this.name, res.status, json.error?.message ?? res.statusText);
    const cand = json.candidates?.[0];
    const parts = cand?.content?.parts ?? [];
    const content = parts.map(fromPart).filter((b): b is ModelBlock => !!b);
    const finish = cand?.finishReason ?? "STOP";
    const stopReason =
      finish === "MAX_TOKENS"
        ? "max_tokens"
        : finish === "SAFETY" || finish === "PROHIBITED_CONTENT" || finish === "BLOCKLIST" || json.promptFeedback?.blockReason
          ? "refusal"
          : content.some((b) => b.type === "tool_use")
            ? "tool_use"
            : "end_turn";
    const u = json.usageMetadata ?? {};
    return {
      content,
      stopReason,
      // promptTokenCount includes cached content; input counts only the rest, as Anthropic's does.
      usage: {
        input: Math.max(0, (u.promptTokenCount ?? 0) - (u.cachedContentTokenCount ?? 0)),
        output: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
        cacheRead: u.cachedContentTokenCount ?? 0,
        cacheWrite: 0,
      },
      model: json.modelVersion ?? this.model,
      provider: this.name,
    };
  }
}

type GeminiResponse = {
  candidates?: { content?: { parts?: Part[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number; cachedContentTokenCount?: number };
  modelVersion?: string;
  error?: { message?: string };
};

let callSeq = 0;

function fromPart(p: Part): ModelBlock | null {
  if (p.thought === true) return { type: "opaque", raw: p };
  if (p.functionCall && typeof p.functionCall === "object") {
    const fc = p.functionCall as { id?: string; name: string; args?: unknown };
    return {
      type: "tool_use",
      id: fc.id ?? `gemini_call_${++callSeq}`,
      name: fc.name,
      input: fc.args ?? {},
      provider: p.thoughtSignature ? { thoughtSignature: p.thoughtSignature } : undefined,
    };
  }
  if (typeof p.text === "string") return { type: "text", text: p.text };
  return { type: "opaque", raw: p };
}

/** Gemini needs the function's name on a response; the conductor's tool_result carries only the call id. */
export function toContents(messages: ModelMessage[]): { role: "user" | "model"; parts: Part[] }[] {
  const names = new Map<string, string>();
  for (const m of messages) for (const b of m.content) if (b.type === "tool_use") names.set(b.id, b.name);
  return messages.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: m.content.map((b): Part => {
      switch (b.type) {
        case "text":
          return { text: b.text };
        case "tool_use": {
          const sig = (b.provider as { thoughtSignature?: string } | undefined)?.thoughtSignature;
          return { functionCall: { id: b.id, name: b.name, args: b.input ?? {} }, ...(sig ? { thoughtSignature: sig } : {}) };
        }
        case "tool_result":
          return {
            functionResponse: { id: b.tool_use_id, name: names.get(b.tool_use_id) ?? "propose_spec", response: { content: b.content, ...(b.is_error ? { error: true } : {}) } },
          };
        case "opaque":
          return (b.raw ?? {}) as Part;
      }
    }),
  }));
}
