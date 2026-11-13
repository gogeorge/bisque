import type { Draft } from "@bisque/spec";
import type { AutomationTurn } from "./automation-view";

/** One entry in the composer's conversation. */
export type Turn =
  | { kind: "user"; text: string }
  | { kind: "bot"; text: string }
  | { kind: "error"; text: string; problems?: { path: string; message: string }[] }
  | { kind: "ask"; question: string; options: string[] }
  | { kind: "limit"; message: string; nearest?: string }
  | {
      kind: "proposal";
      key: number;
      proposalId: string;
      draft: Draft;
      base?: Draft;
      status: "open" | "applied" | "discarded";
      repaired: boolean;
      note?: string;
      adjusted: boolean;
      diagnosed: boolean;
    }
  | {
      kind: "theme";
      key: number;
      tokens: Record<string, string>;
      base: Record<string, string>;
      status: "open" | "applied" | "discarded";
      repaired: boolean;
      note?: string;
      adjusted: boolean;
    }
  | AutomationTurn;

export type ProposalTurn = Extract<Turn, { kind: "proposal" }>;
export type ThemeTurn = Extract<Turn, { kind: "theme" }>;
