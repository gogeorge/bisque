import type { Row } from "@bisquejs/ir";

/**
 * CSV of the rows a view shows, built in the browser. Text that a
 * spreadsheet would run as a formula (=, +, -, @, tab, carriage return at
 * the start) is prefixed with a quote, so opening the file cannot run
 * anything a record contains.
 */
export function toCsv(rows: Row[], columns: { field: string; label: string }[]): string {
  const cell = (v: unknown): string => {
    if (v == null) return "";
    if (typeof v === "number" || typeof v === "boolean") return String(v);
    let s = typeof v === "object" ? JSON.stringify(v) : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [columns.map((c) => cell(c.label)).join(","), ...rows.map((r) => columns.map((c) => cell(r[c.field])).join(","))];
  return `${lines.join("\r\n")}\r\n`;
}

/** A file name from a title: letters, digits, spaces and dashes only. */
export function fileName(title: string, ext: string): string {
  const base = title
    .replace(/[^\p{L}\p{N} _-]+/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  return `${base || "export"}.${ext}`;
}

/** Saves text as a download. The browser shows its own save prompt or downloads bar. */
export function download(text: string, name: string, type = "text/csv;charset=utf-8") {
  const url = URL.createObjectURL(new Blob(["\ufeff", text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
