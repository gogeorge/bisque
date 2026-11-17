import { describe, expect, it } from "vitest";
import { answerMatches } from "../src";

describe("answerMatches", () => {
  const ref = [
    { k: "a", v: 10 },
    { k: "b", v: 0.1 + 0.2 },
  ];
  it("ignores names, row order and extra columns, but not values", () => {
    expect(
      answerMatches(ref, [
        { name: "b", value: 0.3, extra: 1 },
        { name: "a", value: 10, extra: 2 },
      ]).ok,
    ).toBe(true);
    expect(
      answerMatches(ref, [
        { name: "b", value: 0.3 },
        { name: "a", value: 11 },
      ]),
    ).toEqual({ ok: false, why: "no column has the values of v" });
  });
  it("checks only the columns asked for, and the number of rows", () => {
    expect(
      answerMatches(
        ref,
        [
          { id: 1, value: 10 },
          { id: 2, value: 0.3 },
        ],
        ["v"],
      ).ok,
    ).toBe(true);
    expect(answerMatches(ref, [{ value: 10 }], ["v"])).toEqual({ ok: false, why: "1 rows, expected 2" });
  });
  it("does not let one proposal column stand for two reference columns", () => {
    expect(answerMatches([{ a: 1, b: 1 }], [{ x: 1 }]).ok).toBe(false);
  });
});
