import { z } from "zod";

/** Display strings, per locale. Length caps are part of P6 (chrome integrity). */
export const Title = z.record(z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/), z.string().min(1).max(80));
export const Label = z.record(z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/), z.string().min(1).max(40));

export const FORMATS = ["number", "money", "percent", "date", "month", "text"] as const;
export const Format = z.enum(FORMATS);

/** The text for `locale`, else the fallback locale's, else any. */
export function localize(text: Record<string, string> | undefined, locale: string, fallback: string): string {
  if (!text) return "";
  return text[locale] ?? text[fallback] ?? Object.values(text)[0] ?? "";
}
