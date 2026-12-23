import { constantTimeEqual, formatProblems, verifyToken, type Problem, type TokenClaims } from "@bisquejs/core";
import { canTurbo, contractHash, sharedFieldKeys, type ContractManifest } from "@bisquejs/contract";
import {
  codeRepairReason,
  CodeDiagnosticsSchema,
  DiagnosticsSchema,
  isBoard,
  isCodeDraft,
  patchTargets,
  pipelineNames,
  PushRequestSchema,
  ProposeRequestSchema,
  repairReason,
  validateAutomation,
  validateCodeDraft,
  validateDraft,
  validatePatchDraft,
  validateThemeTokens,
  type DiagnosticsResponse,
  type ProposeResponse,
} from "@bisquejs/spec";
import { memoryLimiter, type LimitReason, type Limiter } from "./limits";
import type { CallType, Effort, ModelBlock, ModelMessage, ModelProvider, ModelRequest, ModelResponse } from "./model";
import { systemBlocks, toolsFor } from "./prompt";
import { memoryProposals, type OpenProposal, type ProposalStore } from "./proposals";
import type { ContractRegistry } from "./registry";
import type { UsageSink } from "./usage";

export type ConductorOptions = {
  registry: ContractRegistry;
  model: ModelProvider;
  usage?: UsageSink;
  /**
   * Called before every user-initiated model call (not repairs). Return a
   * message to refuse it, e.g. a plan without the feature or a daily cap.
   */
  /** The model for this app or workspace, e.g. one an app's team chose. `model` answers when it returns nothing. */
  modelFor?: (claims: TokenClaims) => ModelProvider | undefined | Promise<ModelProvider | undefined>;
  admit?: (claims: TokenClaims, callType: CallType) => Promise<string | null> | string | null;
  maxTokens?: number;
  effort?: Partial<Record<CallType, Effort>>;
  /** How long a proposal stays open for its diagnostics repair. */
  proposalTtlMs?: number;
  /** Where open proposals wait for diagnostics. Defaults to one process's memory; use a shared store on serverless hosts. See {@link ProposalStore}. */
  proposals?: ProposalStore;
  /** Rate limits and token budgets. Defaults to `memoryLimiter()`; `false` turns them off. */
  limiter?: Limiter | false;
  now?: () => number;
};

export class ConductorError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 422 | 429 | 503,
    message: string,
    readonly problems?: { path: string; message: string }[],
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

function limitMessage(reason: LimitReason, retryAfterSeconds: number): string {
  if (reason === "tenant_budget") return "This workspace has reached today's limit for the assistant. Try again tomorrow.";
  return `Too many requests. Try again in ${retryAfterSeconds} seconds.`;
}

// Unguessable, so a proposal id alone gives nothing; ownership is still checked.
const proposalId = () => `p_${crypto.randomUUID()}`;

type Outcome = "proposal" | "code" | "patch" | "theme" | "automation" | "ask" | "answer" | "limit" | "invalid" | "error";

type TurnCtx = { claims: TokenClaims; m: ContractManifest; hash: string; system: ModelRequest["system"]; automations: boolean; turbo: boolean };

/**
 * The conductor (Fig. 3). Propose-only: it has no tool that writes host data
 * or saves an artifact (Invariant 2). It validates every proposal with the
 * same validator the host runs, gives the model one repair turn, and returns
 * the result for the host to re-validate and preview.
 */
export class Conductor {
  private readonly o: Required<Omit<ConductorOptions, "usage" | "effort" | "limiter" | "admit" | "modelFor">> &
    Pick<ConductorOptions, "usage" | "admit" | "modelFor"> & { effort: Record<CallType, Effort>; limiter: Limiter | false };

  constructor(opts: ConductorOptions) {
    this.o = {
      maxTokens: 16_000,
      proposalTtlMs: 30 * 60_000,
      now: Date.now,
      ...opts,
      proposals: opts.proposals ?? memoryProposals(),
      limiter: opts.limiter ?? memoryLimiter(),
      effort: { spec: "medium", refine: "low", repair: "medium", ...opts.effort },
    };
  }

  /** Verifies a session token minted by the host's token route. */
  async authenticate(authorization: string | undefined): Promise<TokenClaims> {
    const token = authorization?.replace(/^Bearer\s+/i, "");
    if (!token) throw new ConductorError(401, "missing session token");
    const unverified = decodeApp(token);
    const app = unverified ? await this.o.registry.app(unverified) : undefined;
    if (!app) throw new ConductorError(401, "unknown app");
    const v = await verifyToken(token, app.secretKey, this.o.now());
    if (!v.ok) throw new ConductorError(401, `session token ${v.error}`);
    return v.claims;
  }

  /** `bisque push`: stores a contract manifest, only with a review signed for exactly this hash. */
  async push(app: string, secret: string | undefined, body: unknown): Promise<{ hash: string; version: string }> {
    const cfg = await this.o.registry.app(app);
    if (!cfg || !secret || !constantTimeEqual(secret.replace(/^Bearer\s+/i, ""), cfg.secretKey)) throw new ConductorError(401, "bad secret key");
    const parsed = PushRequestSchema.safeParse(body);
    if (!parsed.success) throw new ConductorError(400, "bad push body");
    const manifest = parsed.data.manifest as unknown as ContractManifest;
    if (manifest.app !== app) throw new ConductorError(400, "manifest is for another app");
    const hash = await contractHash(manifest);
    if (parsed.data.review.contractHash !== hash) throw new ConductorError(422, "the review sheet was signed for a different contract; run bisque review --sign again");
    await this.o.registry.put({ manifest, hash, review: parsed.data.review, pushedAt: new Date(this.o.now()).toISOString() });
    return { hash, version: manifest.version };
  }

  async propose(claims: TokenClaims, body: unknown): Promise<ProposeResponse> {
    const parsed = ProposeRequestSchema.safeParse(body);
    if (!parsed.success)
      throw new ConductorError(
        400,
        "bad request",
        parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      );
    const req = parsed.data;
    if (req.contract.app !== claims.app) throw new ConductorError(403, "token is for another app");
    await this.enforceLimits(claims);
    const stored = await this.o.registry.get(req.contract.app, req.contract.hash);
    if (!stored) throw new ConductorError(409, "contract not pushed; run bisque push");
    const m = stored.manifest;

    // Custody guard, defence in depth behind the provider (P1): only declared
    // context keys, only host-shared fields, only declared theme tokens,
    // nothing else from the page.
    for (const k of Object.keys(req.context.values)) if (!m.context[k]) throw new ConductorError(400, `context "${k}" is not declared by the contract`);
    const shareable = new Set(sharedFieldKeys(m));
    for (const k of Object.keys(req.sharedValues ?? {})) if (!shareable.has(k)) throw new ConductorError(400, `${k} is not a shared field`);
    for (const k of Object.keys(req.theme ?? {})) if (!m.theme?.[k]) throw new ConductorError(400, `theme token "${k}" is not declared by the contract`);
    if (req.context.slot && !m.slots[req.context.slot] && !patchTargets(m).includes(req.context.slot)) throw new ConductorError(400, `unknown slot ${req.context.slot}`);

    const callType: CallType = req.current || req.currentAutomation ? "refine" : "spec";
    const automations = !!req.automations && !!m.automations;
    // Turbo is any user's choice per chat (`/turbo` in the composer), in every app that has not turned it off.
    const turbo = !!req.turbo && canTurbo(m);
    if (req.current?.kind === "code" && !canTurbo(m)) throw new ConductorError(403, "this app does not take code artifacts");
    const refused = await this.o.admit?.(claims, callType);
    if (refused) return { type: "error", message: refused };

    const system = systemBlocks(m, req.sharedValues, { turbo });
    const messages: ModelMessage[] = [];
    for (const h of req.history) messages.push({ role: h.role, content: [{ type: "text", text: h.text }] });
    if (messages[0]?.role === "assistant") messages.unshift({ role: "user", content: [{ type: "text", text: "(earlier conversation)" }] });
    const turn = [
      `Context: ${JSON.stringify({
        page: req.context.page ?? null,
        slot: req.context.slot ?? null,
        locale: req.context.locale,
        role: claims.role,
        ...(m.automations ? { automations: automations ? "on" : "off" } : {}),
        ...(canTurbo(m) ? { turbo: turbo ? "on" : "off" } : {}),
        ...req.context.values,
      })}`,
      req.theme ? `Current theme: ${JSON.stringify(req.theme)}` : "",
      req.current
        ? req.current.kind === "code"
          ? `Current code draft (revise this; return the whole draft with the complete source):\n${JSON.stringify(req.current)}`
          : req.current.kind === "patch"
            ? `Current patch (revise this; return the whole patch):\n${JSON.stringify(req.current)}`
            : `Current draft (revise this${turbo ? ", or rewrite it as code if the user asks for what a spec cannot do" : ""}):\n${JSON.stringify(req.current)}`
        : "",
      req.currentAutomation ? `Current automation (revise this):\n${JSON.stringify(req.currentAutomation)}` : "",
      `User: ${req.prompt}`,
    ]
      .filter(Boolean)
      .join("\n\n");
    messages.push({ role: "user", content: [{ type: "text", text: turn }] });
    return this.turn({ claims, m, hash: stored.hash, system, automations, turbo }, messages, callType, 1);
  }

  private async enforceLimits(claims: TokenClaims) {
    if (!this.o.limiter) return;
    const d = await this.o.limiter.check(claims, this.o.now());
    if (d.ok) return;
    await this.o.usage?.record({ kind: "limited", at: new Date(this.o.now()).toISOString(), app: claims.app, tenant: claims.tenant, reason: d.reason });
    throw new ConductorError(429, limitMessage(d.reason, d.retryAfterSeconds), undefined, d.retryAfterSeconds);
  }

  private async call(claims: TokenClaims, m: ContractManifest, system: ModelRequest["system"], messages: ModelMessage[], callType: CallType) {
    const model = (await this.o.modelFor?.(claims)) ?? this.o.model;
    const t0 = this.o.now();
    let res: ModelResponse;
    try {
      res = await model.complete({ system, messages, tools: toolsFor(m), effort: this.o.effort[callType], maxTokens: this.o.maxTokens, callType });
    } catch (e) {
      // Status and class only: a provider's error text can echo the request.
      const status = (e as { status?: unknown }).status;
      await this.o.usage?.record({
        kind: "model_error",
        at: new Date(this.o.now()).toISOString(),
        app: claims.app,
        tenant: claims.tenant,
        callType,
        provider: model.name,
        latencyMs: this.o.now() - t0,
        status: typeof status === "number" ? status : null,
        error: e instanceof Error ? e.constructor.name : "unknown",
      });
      throw new ConductorError(503, "The assistant is unavailable right now. Try again shortly.");
    }
    if (this.o.limiter) await this.o.limiter.spend(claims, res.usage.input + res.usage.output + res.usage.cacheWrite, this.o.now());
    return { res, latencyMs: this.o.now() - t0 };
  }

  private async log(claims: TokenClaims, callType: CallType, res: ModelResponse, latencyMs: number, outcome: Outcome) {
    await this.o.usage?.record({
      kind: "model_call",
      at: new Date(this.o.now()).toISOString(),
      app: claims.app,
      tenant: claims.tenant,
      callType,
      model: res.model,
      ...(res.provider ? { provider: res.provider } : {}),
      latencyMs,
      outcome,
      ...res.usage,
    });
  }

  /** One repair turn: the host's problems go back to the model as the tool's error result. */
  private async repair(c: TurnCtx, history: ModelMessage[], toolId: string, tool: string, problems: Problem[], repairsLeft: number): Promise<ProposeResponse> {
    if (repairsLeft <= 0) return { type: "error", message: "The proposal did not pass validation.", problems: problems.map(({ path, message }) => ({ path, message })) };
    history.push({
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: toolId,
          is_error: true,
          content: `The host rejected this proposal:\n${formatProblems(problems)}\nFix these problems and call ${tool} again with the complete proposal, or use explain_limit if it cannot be done.`,
        },
      ],
    });
    const repaired = await this.turn(c, history, "repair", repairsLeft - 1);
    return repaired.type === "proposal" || repaired.type === "code" || repaired.type === "patch" || repaired.type === "theme" || repaired.type === "automation"
      ? { ...repaired, repaired: true }
      : repaired;
  }

  private async turn(c: TurnCtx, messages: ModelMessage[], callType: CallType, repairsLeft: number): Promise<ProposeResponse> {
    const { claims, m } = c;
    const { res, latencyMs } = await this.call(claims, m, c.system, messages, callType);
    if (res.stopReason === "refusal") {
      await this.log(claims, callType, res, latencyMs, "error");
      return { type: "error", message: "The assistant declined this request." };
    }
    const tool = res.content.find((b): b is Extract<ModelBlock, { type: "tool_use" }> => b.type === "tool_use");
    const text = res.content
      .filter((b): b is Extract<ModelBlock, { type: "text" }> => b.type === "text")
      .map((b) => b.text)
      .join("\n")
      .trim();
    if (!tool) {
      await this.log(claims, callType, res, latencyMs, "answer");
      return text ? { type: "answer", text } : { type: "error", message: "No proposal came back. Try rephrasing." };
    }
    const input = (tool.input ?? {}) as Record<string, unknown>;
    const note = typeof input.note === "string" ? input.note.slice(0, 300) : undefined;
    const history: ModelMessage[] = [...messages, { role: "assistant", content: res.content }];
    switch (tool.name) {
      case "ask":
        await this.log(claims, callType, res, latencyMs, "ask");
        return { type: "ask", question: String(input.question ?? ""), options: Array.isArray(input.options) ? input.options.map(String).slice(0, 4) : [] };
      case "explain_limit": {
        await this.log(claims, callType, res, latencyMs, "limit");
        const capability = String(input.capability ?? "unspecified").slice(0, 80);
        await this.o.usage?.record({ kind: "ceiling", at: new Date(this.o.now()).toISOString(), app: claims.app, tenant: claims.tenant, capability });
        return { type: "limit", message: String(input.message ?? ""), capability, nearest: input.nearest ? String(input.nearest) : undefined };
      }
      case "propose_theme": {
        const v = validateThemeTokens(input.tokens, m, { role: claims.role });
        if (!v.ok) {
          await this.log(claims, callType, res, latencyMs, "invalid");
          return this.repair(c, history, tool.id, tool.name, v.problems, repairsLeft);
        }
        await this.log(claims, callType, res, latencyMs, "theme");
        // Nothing to diagnose for a theme: the host previews it on its own chrome.
        return { type: "theme", proposalId: proposalId(), tokens: v.tokens, repaired: false, note };
      }
      case "propose_patch": {
        const v = validatePatchDraft(input.draft, m, { role: claims.role });
        if (!v.ok || !v.draft) {
          await this.log(claims, callType, res, latencyMs, "invalid");
          return this.repair(c, history, tool.id, tool.name, v.problems, repairsLeft);
        }
        await this.log(claims, callType, res, latencyMs, "patch");
        // Nothing to diagnose: the host previews it on its own screen, and nothing comes back.
        return { type: "patch", proposalId: proposalId(), draft: v.draft, repaired: false, note };
      }
      case "propose_automation": {
        if (!c.automations) {
          await this.log(claims, callType, res, latencyMs, "limit");
          await this.o.usage?.record({ kind: "ceiling", at: new Date(this.o.now()).toISOString(), app: claims.app, tenant: claims.tenant, capability: "automations" });
          return { type: "limit", message: "Automations are not available here.", capability: "automations" };
        }
        const v = validateAutomation(input.automation, m, { role: claims.role });
        if (!v.ok || !v.automation) {
          await this.log(claims, callType, res, latencyMs, "invalid");
          return this.repair(c, history, tool.id, tool.name, v.problems, repairsLeft);
        }
        await this.log(claims, callType, res, latencyMs, "automation");
        // No render diagnostics: the composer shows what matches today, and nothing else comes back.
        return { type: "automation", proposalId: proposalId(), automation: v.automation, repaired: false, note };
      }
      case "propose_code": {
        if (!c.turbo) {
          await this.log(claims, callType, res, latencyMs, "limit");
          await this.o.usage?.record({ kind: "ceiling", at: new Date(this.o.now()).toISOString(), app: claims.app, tenant: claims.tenant, capability: "turbo" });
          return {
            type: "limit",
            message: canTurbo(m)
              ? "That needs code. Type /turbo to turn on Bisque Turbo for this chat, then ask again."
              : "Code artifacts (Bisque Turbo) are turned off in this app.",
            capability: "turbo",
          };
        }
        const v = validateCodeDraft(input.draft, m, { role: claims.role });
        if (!v.ok || !v.draft) {
          await this.log(claims, callType, res, latencyMs, "invalid");
          return this.repair(c, history, tool.id, tool.name, v.problems, repairsLeft);
        }
        await this.log(claims, callType, res, latencyMs, "code");
        const id = proposalId();
        await this.o.proposals.put(
          id,
          {
            claims,
            contract: { app: m.app, hash: c.hash },
            system: c.system,
            messages: history,
            toolUseId: tool.id,
            draft: v.draft,
            repairsLeft,
            expires: this.o.now() + this.o.proposalTtlMs,
          },
          this.o.now(),
        );
        return { type: "code", proposalId: id, draft: v.draft, repaired: false, note };
      }
      case "propose_spec": {
        const v = validateDraft(input.draft, m, { role: claims.role });
        if (!v.ok || !v.draft) {
          await this.log(claims, callType, res, latencyMs, "invalid");
          return this.repair(c, history, tool.id, tool.name, v.problems, repairsLeft);
        }
        await this.log(claims, callType, res, latencyMs, "proposal");
        const id = proposalId();
        await this.o.proposals.put(
          id,
          {
            claims,
            contract: { app: m.app, hash: c.hash },
            system: c.system,
            messages: history,
            toolUseId: tool.id,
            draft: v.draft,
            repairsLeft,
            expires: this.o.now() + this.o.proposalTtlMs,
          },
          this.o.now(),
        );
        return { type: "proposal", proposalId: id, draft: v.draft, repaired: false, note };
      }
      default:
        await this.log(claims, callType, res, latencyMs, "error");
        return { type: "error", message: `unknown tool ${tool.name}` };
    }
  }

  /**
   * Render diagnostics from the host's preview (§6.8). Strictly bucketed; the
   * conductor rejects anything else. May spend the proposal's one repair turn.
   */
  async diagnostics(claims: TokenClaims, id: string, body: unknown): Promise<DiagnosticsResponse> {
    const p = await this.o.proposals.get(id);
    if (!p || p.expires < this.o.now()) throw new ConductorError(404, "unknown or expired proposal");
    if (p.claims.app !== claims.app || p.claims.tenant !== claims.tenant || p.claims.sub !== claims.sub) throw new ConductorError(403, "not your proposal");
    if (isCodeDraft(p.draft)) return this.codeDiagnostics(claims, id, p, body);
    const parsed = DiagnosticsSchema.safeParse(body);
    if (!parsed.success) throw new ConductorError(400, "diagnostics must be bucketed counts only");
    const d = parsed.data;
    // A board's cards are not diagnosed: the composer sends nothing for them, so anything here is refused.
    const view = p.draft.body;
    if (isBoard(view)) throw new ConductorError(400, "boards take no diagnostics");
    // Keys must be column names of this proposal's queries or computed columns: names from the spec, never values.
    const queries = [view.data, ...(view.combine ?? []).map((c) => c.data)];
    const columns = new Set([...queries.flatMap((q) => [...(q.groupBy ?? []), ...(q.select ?? []), ...(q.measures ?? []).map((x) => x.as)]), ...pipelineNames(view)]);
    for (const k of [...Object.keys(d.distinct), ...Object.keys(d.nullShare)])
      if (!columns.has(k)) throw new ConductorError(400, `diagnostics key ${k} is not a column of the proposal`);
    const reason = repairReason(d);
    if (!reason) return { type: "ok" };
    if (p.repairsLeft <= 0) return { type: "ok", note: "repair budget used" };
    const stored = await this.o.registry.get(p.contract.app, p.contract.hash);
    if (!stored) return { type: "ok", note: "contract no longer available" };
    await this.enforceLimits(claims);
    await this.o.proposals.delete(id);
    const messages: ModelMessage[] = [
      ...p.messages,
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: p.toolUseId,
            is_error: true,
            content: `The preview rendered, but: ${reason}. Shape seen: ${JSON.stringify({ rows: d.rows, distinct: d.distinct, nullShare: d.nullShare, renderErrors: d.renderErrors })}. Propose a corrected complete draft, or ask the user if you cannot tell what they meant.`,
          },
        ],
      },
    ];
    const r = await this.turn({ claims, m: stored.manifest, hash: stored.hash, system: p.system, automations: false, turbo: false }, messages, "repair", 0);
    if (r.type === "proposal") return { ...r, repaired: true };
    if (r.type === "error") return r;
    return { type: "ok", note: r.type === "answer" ? r.text : undefined };
  }

  /**
   * Diagnostics for a code preview: the kind, phase and line of its first
   * error and bucketed counts, never an error message raised after data
   * loaded (see CodeDiagnosticsSchema). May spend the one repair turn.
   */
  private async codeDiagnostics(claims: TokenClaims, id: string, p: OpenProposal, body: unknown): Promise<DiagnosticsResponse> {
    const parsed = CodeDiagnosticsSchema.safeParse(body);
    if (!parsed.success) throw new ConductorError(400, "code diagnostics must be error kinds and bucketed counts only");
    const d = parsed.data;
    if (!isCodeDraft(p.draft)) throw new ConductorError(400, "not a code proposal");
    const lines = p.draft.source.split("\n").length;
    if (d.error?.line && d.error.line > lines) throw new ConductorError(400, "error line is outside the source");
    const reason = codeRepairReason(d);
    if (!reason) return { type: "ok" };
    if (p.repairsLeft <= 0) return { type: "ok", note: "repair budget used" };
    const stored = await this.o.registry.get(p.contract.app, p.contract.hash);
    if (!stored) return { type: "ok", note: "contract no longer available" };
    if (!canTurbo(stored.manifest)) return { type: "ok", note: "turbo is off" };
    await this.enforceLimits(claims);
    await this.o.proposals.delete(id);
    const messages: ModelMessage[] = [
      ...p.messages,
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: p.toolUseId,
            is_error: true,
            content: `The preview ran, but ${reason}. Rows loaded: ${d.rows}; nodes drawn: ${d.nodes}. Propose the corrected complete code draft, or ask the user if you cannot tell what they meant.`,
          },
        ],
      },
    ];
    const r = await this.turn({ claims, m: stored.manifest, hash: stored.hash, system: p.system, automations: false, turbo: true }, messages, "repair", 0);
    if (r.type === "code") return { ...r, repaired: true };
    if (r.type === "error") return r;
    return { type: "ok", note: r.type === "answer" ? r.text : undefined };
  }
}

function decodeApp(token: string): string | undefined {
  try {
    const payload = token.split(".")[1];
    const json = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
    return typeof json.app === "string" ? json.app : undefined;
  } catch {
    return undefined;
  }
}
