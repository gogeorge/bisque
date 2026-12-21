import type { Role } from "@bisquejs/core";
import { canExport, type ContractManifest } from "@bisquejs/contract";
import { validateIR, type Executor } from "@bisquejs/ir";
import { TurboRefusal, type TurboExportKind, type TurboFile, type TurboHost, type TurboPlanStep } from "./runtime";

/** What a code draft declared beyond reads and acts: the page context it may set, files, exports. */
export type TurboProvides = { context?: string[]; files?: boolean; exports?: TurboExportKind[] };

export type ContractHostOptions = {
  manifest: ContractManifest;
  /** The acting user's role: every query is checked against it, as a spec's would be. */
  role: Role;
  /** The artifact's declared reads and acts. Nothing outside them runs. */
  reads: string[];
  acts: string[];
  executor: Executor;
  today?: string;
  /** In the composer's preview, writes and navigation do nothing. */
  preview: boolean;
  /** The host's intent runner, bound to this artifact: declared intent, role, batch, schema-checked args, rate, host confirm. */
  act: (intent: string, calls: Record<string, unknown>[]) => Promise<{ ok: boolean; message?: string }>;
  /** The host's declared navigations, argument-checked. */
  navigate: (name: string, args: Record<string, unknown>) => boolean;
  /** What the draft declared it may do besides reading and writing. Anything it did not declare is refused. */
  provides?: TurboProvides;
  /** The host's runner for a plan of several intents under one confirm. */
  actAll?: (plan: TurboPlanStep[]) => Promise<{ ok: boolean; message?: string }>;
  /** Saves the artifact's memory for this user. Not called in a preview: a preview's memory is thrown away. */
  store?: (memory: Record<string, unknown>) => void;
  /** Sets a page-context key; called only for declared keys, outside previews. */
  emit?: (key: string, value: unknown) => boolean;
  /** Lets the user choose a file (see `chooseFile`). */
  pickFile?: (accept: string) => Promise<TurboFile | null>;
  /** Builds and saves the file, copies, or prints; called only for exports the draft declared and the contract allows this role. */
  exportData?: (kind: TurboExportKind, payload: { name?: string; rows?: Record<string, unknown>[]; text?: string }) => boolean;
  /** Opens the artifact in a host dialog. */
  open?: () => boolean;
};

/**
 * The bridge policy: the same checks a spec gets, applied to each call the
 * code makes at run time. A query must pass the query validator for this
 * contract, role and the artifact's declared reads (Proposition 1: declared
 * resources, joins along references, a limit within the cap) and runs on
 * the host's executor in this browser. Writes go only through the host's
 * intent runner. Rows go into the interpreter, which has no way out.
 */
export function contractHost(o: ContractHostOptions): TurboHost {
  return {
    async query(ir) {
      const v = validateIR(ir, o.manifest, { reads: o.reads, role: o.role, params: {} });
      if (!v.ok || !v.ir)
        throw new TurboRefusal(`The app refused this query: ${v.problems.map((p) => `${p.path || "query"}: ${p.message}`).join("; ")}`, [
          ...new Set(v.problems.map((p) => p.code)),
        ]);
      const res = await o.executor.run(v.ir, { manifest: o.manifest, ...(o.today ? { today: o.today } : {}) });
      return res.rows;
    },
    async act(intent, calls) {
      if (!o.acts.includes(intent)) return { ok: false, message: `${intent} is not in this artifact's declared changes` };
      if (o.preview) return { ok: false, message: "preview" };
      return o.act(intent, calls);
    },
    navigate(name, args) {
      if (o.preview || !o.manifest.navigation[name]) return false;
      return o.navigate(name, args);
    },
    async actAll(plan) {
      const bad = plan.find((s) => !o.acts.includes(s.intent));
      if (bad) return { ok: false, message: `${bad.intent} is not in this artifact's declared changes` };
      if (o.preview) return { ok: false, message: "preview" };
      if (!o.actAll) return { ok: false, message: "this app runs one change at a time" };
      return o.actAll(plan);
    },
    store(memory) {
      if (!o.preview) o.store?.(memory);
    },
    emit(key, value) {
      if (o.preview || !o.provides?.context?.includes(key) || !o.manifest.context[key]) return false;
      return o.emit?.(key, value) ?? false;
    },
    pickFile(accept) {
      if (!o.provides?.files || !o.pickFile) return Promise.reject(new TurboRefusal("this artifact did not declare that it reads files", ["undeclared"]));
      return o.pickFile(accept);
    },
    exportData(kind, payload) {
      if (!o.provides?.exports?.includes(kind) || !o.exportData) return false;
      // Copying takes data out of the app as a CSV file would; printing is its own export.
      if (!canExport(o.manifest, o.role, kind === "print" ? "print" : "csv")) return false;
      return o.exportData(kind, payload);
    },
    open() {
      return !o.preview && (o.open?.() ?? false);
    },
  };
}

// ── Files ────────────────────────────────────────────────────────────────────

/** Limits on a chosen file: its size, and the rows and columns parsed from it. */
export const MAX_FILE_BYTES = 5_000_000;
export const MAX_FILE_ROWS = 50_000;
export const MAX_FILE_COLUMNS = 200;

/** CSV or TSV text as rows keyed by the header; plain numbers become numbers. */
export function parseDelimited(
  text: string,
  sep = text.slice(0, 2000).split("\t").length > text.slice(0, 2000).split(",").length ? "\t" : ",",
): { columns: string[]; rows: Record<string, unknown>[] } {
  const records: string[][] = [];
  let field = "";
  let record: string[] = [];
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === sep) {
      record.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      record.push(field);
      field = "";
      if (record.some((f) => f !== "")) records.push(record);
      record = [];
      if (records.length > MAX_FILE_ROWS) break;
    } else field += ch;
  }
  if (field !== "" || record.length) {
    record.push(field);
    if (record.some((f) => f !== "")) records.push(record);
  }
  const header = (records.shift() ?? []).slice(0, MAX_FILE_COLUMNS).map((h, i) => h.replace(/^\ufeff/, "").trim() || `column${i + 1}`);
  const value = (s: string) => (/^-?\d+(\.\d+)?$/.test(s.trim()) ? Number(s) : s);
  const rows = records.slice(0, MAX_FILE_ROWS).map((r) => Object.fromEntries(header.map((h, i) => [h, value(r[i] ?? "")])));
  return { columns: header, rows };
}

/** Reads a chosen file in the browser: CSV and TSV as rows, JSON parsed, anything else as text. */
export async function readTurboFile(file: { name: string; size: number; text(): Promise<string> }): Promise<TurboFile> {
  if (file.size > MAX_FILE_BYTES) throw new TurboRefusal(`files may be at most ${MAX_FILE_BYTES / 1_000_000} MB`, ["limit"]);
  const text = await file.text();
  const name = file.name.slice(0, 200);
  if (/\.(csv|tsv|txt)$/i.test(name) && /[,\t]/.test(text.slice(0, 2000))) return { name, size: file.size, ...parseDelimited(text) };
  if (/\.json$/i.test(name)) {
    try {
      return { name, size: file.size, json: JSON.parse(text) };
    } catch {
      throw new TurboRefusal("the file is not valid JSON", ["schema"]);
    }
  }
  return { name, size: file.size, text };
}

const ACCEPT: Record<string, string> = { csv: ".csv,.tsv,.txt,text/csv", json: ".json,application/json", text: ".txt,.csv,.tsv,.json,text/plain" };

/** Opens the browser's file chooser (call it during the user's click) and reads what they pick. Resolves null when they cancel. */
export function chooseFile(accept: string): Promise<TurboFile | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ACCEPT[accept] ?? ACCEPT.csv;
    input.style.display = "none";
    const done = () => input.remove();
    input.addEventListener("change", () => {
      const f = input.files?.[0];
      done();
      if (!f) resolve(null);
      else readTurboFile(f).then(resolve, reject);
    });
    input.addEventListener("cancel", () => {
      done();
      resolve(null);
    });
    document.body.appendChild(input);
    input.click();
  });
}
