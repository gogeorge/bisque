import type { Dialect } from "./dialect";

/** Around a value's number while the statement is being written. No contract name or host SQL has reason to hold it. */
const MARK = "\u0001";

/**
 * Collects values while a statement is being written. The text holds inert
 * marks until `finish` turns them into the dialect's placeholders, because
 * with `?` the values must follow the order of the finished text.
 */
export function binder(d: Dialect) {
  const bound: unknown[] = [];
  return {
    bind(v: unknown): string {
      bound.push(v);
      return MARK + bound.length + MARK;
    },
    finish(text: string): { text: string; values: unknown[] } {
      const numbered = d.placeholders === "numbered";
      const values: unknown[] = numbered ? bound : [];
      // Every other piece is a value's number.
      const pieces = text.split(MARK).map((piece, i) => {
        if (i % 2 === 0) return piece;
        if (numbered) return `$${piece}`;
        values.push(bound[Number(piece) - 1]);
        return "?";
      });
      return { text: pieces.join(""), values };
    },
  };
}
