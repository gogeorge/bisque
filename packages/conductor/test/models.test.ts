import { describe, expect, it } from "vitest";
import { MODEL_OPTIONS, modelCost, resolveModel, type ModelOption } from "@bisquejs/core";
import { AnthropicProvider, DEFAULT_MODEL } from "../src";

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

describe("model options", () => {
  it("offers no two models at the same price", () => {
    const prices = (MODEL_OPTIONS as readonly ModelOption[]).map((o) => JSON.stringify([o.price, o.longPrompt?.price]));
    expect(new Set(prices).size).toBe(prices.length);
    expect(MODEL_OPTIONS.some((o) => o.id === DEFAULT_MODEL)).toBe(true);
  });

  it("takes an alias, any model id, or nothing", () => {
    expect(resolveModel("Sonnet")).toBe("claude-sonnet-5-6");
    expect(resolveModel("claude-opus-5-5")).toBe("claude-opus-5-5");
    // An unset workflow input reaches BISQUE_MODEL as an empty string.
    expect(resolveModel("")).toBe(DEFAULT_MODEL);
    expect(resolveModel(undefined)).toBe(DEFAULT_MODEL);
    expect(new AnthropicProvider({ apiKey: "x", model: "haiku" }).model).toBe("claude-haiku-5-5");
  });

  it("prices a call from its tokens", () => {
    expect(modelCost("claude-opus-5-6", { input: 1_000_000, output: 100_000, cacheRead: 1_000_000, cacheWrite: 0 })).toBeCloseTo(4 + 2 + 0.2, 10);
  });

  it("charges Haiku's higher price once the whole prompt, cache included, is long", () => {
    expect(modelCost("claude-haiku-5-5", { ...usage, input: 1_000, cacheRead: 99_000 })).toBeCloseTo((1_000 * 0.1 + 99_000 * 0.01) / 1e6, 12);
    expect(modelCost("claude-haiku-5-5", { ...usage, input: 1_001, cacheRead: 99_000 })).toBeCloseTo((1_001 * 0.5 + 99_000 * 0.05) / 1e6, 12);
  });

  it("says it does not know a price rather than calling it free", () => {
    expect(modelCost("some-other-model", { ...usage, input: 5 })).toBeNull();
  });
});
