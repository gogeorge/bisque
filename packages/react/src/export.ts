import type { Column, Row } from "@bisque/ir";

/**
 * Downloads of a view, built in the browser from rows the user already sees:
 * nothing is fetched and nothing leaves for the conductor.
 */

/**
 * A spreadsheet runs a cell that starts with =, +, -, @, tab or carriage
 * return as a formula (CSV injection), and a record value can start that
 * way. Such text gets a leading apostrophe; numbers stay numbers.
 */
export function csvCell(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  if (typeof v === "boolean") return v ? "true" : "false";
  let s = typeof v === "object" ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** RFC 4180 text, a header row of column labels first, CRLF line ends. */
export function toCsv(rows: Row[], columns: { key: string; label: string }[]): string {
  const lines = [columns.map((c) => csvCell(c.label)), ...rows.map((r) => columns.map((c) => csvCell(r[c.key])))];
  return `${lines.map((l) => l.join(",")).join("\r\n")}\r\n`;
}

/** The query's output columns, in order, with their readable labels. */
export function csvColumns(rows: Row[], columns: Record<string, Column>): { key: string; label: string }[] {
  const keys = Object.keys(columns).length ? Object.keys(columns) : Object.keys(rows[0] ?? {});
  return keys.map((k) => ({ key: k, label: columns[k]?.label ?? (columns[k]?.measure ? k : k.split(".").pop()!.replace(/_/g, " ")) }));
}

/** A file name from a view title: letters, digits and dashes only. */
export function fileName(title: string, ext: string): string {
  const base = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${base || "view"}.${ext}`;
}

/** A chart as a standalone SVG file: the rendered markup, with its namespace and the text colours resolved. */
export function svgFile(svg: SVGSVGElement): string {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  copy.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  const box = svg.viewBox?.baseVal;
  if (box?.width) {
    copy.setAttribute("width", String(box.width));
    copy.setAttribute("height", String(box.height));
  }
  // CSS variables do not travel with the file, so the page's computed colours are written in.
  const live = svg.querySelectorAll("*");
  copy.querySelectorAll("*").forEach((el, i) => {
    const cs = globalThis.getComputedStyle?.(live[i]);
    if (!cs) return;
    for (const prop of ["fill", "stroke"] as const) {
      const v = cs.getPropertyValue(prop);
      if (v && !el.getAttribute(prop)?.startsWith("#") && v !== "none") el.setAttribute(prop, v);
    }
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(copy)}`;
}

export function download(name: string, mime: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
