import { type Contract, defineBisque, ref, z } from "@crasi/bisque-contract";
import { pkg } from "@crasi/bisque-core";

/**
 * The contract as a form fills it in: plain, serializable state with no zod
 * in it. `buildContract` turns it into a real contract with the real
 * `defineBisque`, so every rule the CLI enforces is enforced here too, and
 * `contractCode` writes the same contract as the `bisque.config.ts` a team
 * would commit.
 */

export const FIELD_TYPES = [
  { value: "text", label: "Text" },
  { value: "number", label: "Number" },
  { value: "date", label: "Date" },
  { value: "datetime", label: "Date and time" },
  { value: "month", label: "Month" },
  { value: "choice", label: "One of a list" },
  { value: "yesno", label: "Yes or no" },
  { value: "link", label: "Link" },
] as const;
export type FieldType = (typeof FIELD_TYPES)[number]["value"];

export const ARG_TYPES = [
  { value: "text", label: "Text" },
  { value: "number", label: "Number" },
  { value: "date", label: "Date" },
  { value: "choice", label: "One of a list" },
  { value: "link", label: "A record's id" },
] as const;
export type ArgType = (typeof ARG_TYPES)[number]["value"];

export const POLICIES = [
  { value: "toast-undo", label: "Run, then offer undo", hint: "For small, reversible writes." },
  { value: "confirm", label: "Ask first", hint: "Your app shows its own confirm. Needed for money and deletes." },
  { value: "silent", label: "Run without telling the user", hint: "The review sheet flags this." },
] as const;

/** Every row gets a React key, so reordering and deleting keep focus and state where they belong. */
type Keyed = { key: string };

export type FieldModel = Keyed & {
  name: string;
  type: FieldType;
  label: string;
  describe: string;
  /** Number fields: "USD", "kg", "units". */
  unit: string;
  /** Choice fields: one option per comma. */
  options: string;
  /** Link fields: the resource this points at. */
  to: string;
  /** Text and choice fields: the model may see this field's values (account names, say). */
  share: boolean;
};

export type ResourceModel = Keyed & { name: string; label: string; describe: string; cap: number; fields: FieldModel[] };

export type ArgModel = Keyed & { name: string; type: ArgType; options: string; max: number };

export type IntentModel = Keyed & {
  name: string;
  label: string;
  describe: string;
  policy: (typeof POLICIES)[number]["value"];
  money: boolean;
  destructive: boolean;
  batch: number;
  args: ArgModel[];
};

export type ContextModel = Keyed & { name: string; label: string; describe: string };

export type SlotModel = Keyed & { name: string; label: string; size: "wide" | "narrow"; context: string[] };

export type GlossaryModel = Keyed & { term: string; meaning: string };

export type ContractModel = {
  app: string;
  version: string;
  resources: ResourceModel[];
  intents: IntentModel[];
  context: ContextModel[];
  slots: SlotModel[];
  glossary: GlossaryModel[];
};

/** An end-user role in the host app, and what it may do (the contract's `roles`). */
export type RoleModel = { name: string; reads: "*" | string[]; intents: "*" | string[]; workspace: boolean };

/** Ways an app can reach a user from an automation. Always the automation's owner. */
export const CHANNELS = [
  { value: "email", label: "email", describe: "an email to the member's own sign-in address" },
  { value: "inbox", label: "in-app inbox", describe: "a message in the app's own inbox" },
  { value: "push", label: "push notification", describe: "a push notification on the member's own devices" },
] as const;

export type AutomationsModel = {
  cadence: "day" | "hour";
  channels: string[];
  /** Roles that may create automations, or every role. */
  roles: "*" | string[];
  maxPerUser: number;
  timeZone: string;
  /** Intents an automation may run with nobody clicking. */
  intents: string[];
};

/** What an app's dashboard settings add to the contract the form describes. */
export type Extras = {
  /** Off: the contract declares no intents, so views can only read. */
  actions?: boolean;
  /** Off: no theme tokens, so views keep the app's own look. */
  themes?: boolean;
  roles?: RoleModel[];
  automations?: AutomationsModel | null;
};

const THEME = { accent: "color", surface: "color", ink: "color", radius: "length", font: ["sans", "mono"] } as const;
const THEME_CODE = '{ accent: "color", surface: "color", ink: "color", radius: "length", font: ["sans", "mono"] }';

/** Whether an intent can run unattended at all: `defineBisque` refuses `automate` on the rest. */
export const automatable = (it: IntentModel) => it.policy !== "confirm" && !it.money && !it.destructive;

function rolesInput(m: ContractModel, x: Extras) {
  if (!x.roles?.length) return undefined;
  const resources = new Set(m.resources.map((r) => r.name));
  const intents = new Set(x.actions === false ? [] : m.intents.map((i) => i.name));
  return Object.fromEntries(
    x.roles.map((r) => [
      r.name,
      {
        reads: r.reads === "*" ? ("*" as const) : r.reads.filter((n) => resources.has(n)),
        intents: r.intents === "*" ? ("*" as const) : r.intents.filter((n) => intents.has(n)),
        workspace: r.workspace,
      },
    ]),
  );
}

function automationsInput(x: Extras) {
  const a = x.automations;
  if (!a) return undefined;
  return {
    cadence: a.cadence,
    channels: Object.fromEntries(
      a.channels.flatMap((c) => {
        const ch = CHANNELS.find((x) => x.value === c);
        return ch ? [[c, { label: ch.label, describe: ch.describe }]] : [];
      }),
    ),
    ...(a.roles === "*" ? {} : { roles: a.roles }),
    maxPerUser: a.maxPerUser,
    timeZone: a.timeZone,
  };
}

let seq = 0;
export const newKey = () => `k${Date.now().toString(36)}${(seq++).toString(36)}`;

export const blankField = (over: Partial<FieldModel> = {}): FieldModel => ({
  key: newKey(),
  name: "",
  type: "text",
  label: "",
  describe: "",
  unit: "",
  options: "",
  to: "",
  share: false,
  ...over,
});
export const blankResource = (over: Partial<ResourceModel> = {}): ResourceModel => ({
  key: newKey(),
  name: "",
  label: "",
  describe: "",
  cap: 5000,
  fields: [blankField({ name: "name" })],
  ...over,
});
export const blankArg = (over: Partial<ArgModel> = {}): ArgModel => ({ key: newKey(), name: "", type: "text", options: "", max: 200, ...over });
export const blankIntent = (over: Partial<IntentModel> = {}): IntentModel => ({
  key: newKey(),
  name: "",
  label: "",
  describe: "",
  policy: "toast-undo",
  money: false,
  destructive: false,
  batch: 1,
  args: [blankArg()],
  ...over,
});
export const blankContext = (over: Partial<ContextModel> = {}): ContextModel => ({ key: newKey(), name: "", label: "", describe: "", ...over });
export const blankSlot = (over: Partial<SlotModel> = {}): SlotModel => ({ key: newKey(), name: "", label: "", size: "wide", context: [], ...over });
export const blankTerm = (over: Partial<GlossaryModel> = {}): GlossaryModel => ({ key: newKey(), term: "", meaning: "", ...over });

/** Fernhill, the made-up wholesale app the rest of the site uses. */
export function sampleModel(): ContractModel {
  return {
    app: "fernhill",
    version: "1.0.0",
    resources: [
      blankResource({
        name: "accounts",
        label: "accounts",
        describe: "Shops and restaurants Fernhill delivers to.",
        cap: 500,
        fields: [blankField({ name: "name", label: "account", share: true }), blankField({ name: "region", type: "choice", options: "North, South, Coast", label: "region" })],
      }),
      blankResource({ name: "products", label: "products", cap: 500, fields: [blankField({ name: "name", label: "product" })] }),
      blankResource({
        name: "orders",
        label: "orders",
        describe: "One delivered order line.",
        cap: 5000,
        fields: [
          blankField({ name: "account_id", type: "link", to: "accounts" }),
          blankField({ name: "product_id", type: "link", to: "products" }),
          blankField({ name: "month", type: "month", describe: "The month the order was delivered." }),
          blankField({ name: "units", type: "number", label: "units", unit: "units" }),
          blankField({ name: "revenue", type: "number", label: "revenue", unit: "USD" }),
        ],
      }),
    ],
    intents: [
      blankIntent({
        name: "note.add",
        label: "Add note",
        describe: "Add a note to an account",
        policy: "toast-undo",
        batch: 1,
        args: [blankArg({ name: "account_id", type: "link" }), blankArg({ name: "body", type: "text", max: 500 })],
      }),
      blankIntent({
        name: "price.set",
        label: "Set price",
        describe: "Set a product's list price",
        policy: "confirm",
        money: true,
        args: [blankArg({ name: "product_id", type: "link" }), blankArg({ name: "price", type: "number", max: 10000 })],
      }),
    ],
    context: [blankContext({ name: "month", label: "the month in view", describe: "YYYY-MM-01 of the month in view" })],
    slots: [blankSlot({ name: "home.main", label: "on the home page", size: "wide", context: ["month"] })],
    glossary: [blankTerm({ term: "revenue", meaning: "Invoiced value of an order line in USD, excluding tax." })],
  };
}

export const emptyModel = (): ContractModel => ({
  app: "my-app",
  version: "0.1.0",
  resources: [blankResource({ name: "items", label: "items" })],
  intents: [],
  context: [],
  slots: [blankSlot({ name: "home.main", label: "on the home page" })],
  glossary: [],
});

// ── Checks the form shows next to each input ─────────────────────────────

export const NAME = /^[a-z][a-z0-9_]*$/;
export const DOTTED = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/;
const VERSION = /^\d+\.\d+\.\d+$/;

/** Problems keyed by a path the form can point at ("resources.0.fields.1.name"). */
export type Issues = Record<string, string>;

export function checkModel(m: ContractModel): Issues {
  const out: Issues = {};
  const put = (k: string, msg: string) => {
    out[k] ??= msg;
  };
  if (!DOTTED.test(m.app.replace(/-/g, "_"))) put("app", "Lowercase letters, digits, - and _ only.");
  if (!VERSION.test(m.version)) put("version", "Use three numbers, like 1.0.0.");
  if (!m.resources.length) put("resources", "Add at least one resource.");
  const resourceNames = new Set<string>();
  m.resources.forEach((r, i) => {
    if (!NAME.test(r.name)) put(`resources.${i}.name`, "Lowercase letters, digits and _, starting with a letter.");
    else if (resourceNames.has(r.name)) put(`resources.${i}.name`, `There's already a resource called ${r.name}.`);
    resourceNames.add(r.name);
    if (!(r.cap >= 1 && r.cap <= 100_000)) put(`resources.${i}.cap`, "Between 1 and 100,000.");
    const fieldNames = new Set<string>(["id"]);
    if (!r.fields.length) put(`resources.${i}.fields`, "Add at least one field besides id.");
    r.fields.forEach((f, j) => {
      const at = `resources.${i}.fields.${j}`;
      if (!NAME.test(f.name)) put(`${at}.name`, "Lowercase letters, digits and _.");
      else if (fieldNames.has(f.name)) put(`${at}.name`, f.name === "id" ? "Every resource has id already." : `${f.name} is listed twice.`);
      fieldNames.add(f.name);
      if (f.type === "choice" && options(f.options).length < 2) put(`${at}.options`, "List at least two options, separated by commas.");
      if (f.type === "link" && !f.to) put(`${at}.to`, "Pick the resource this links to.");
    });
  });
  m.resources.forEach((r, i) =>
    r.fields.forEach((f, j) => {
      if (f.type === "link" && f.to && !resourceNames.has(f.to)) put(`resources.${i}.fields.${j}.to`, `There's no resource called ${f.to}.`);
    }),
  );
  const intentNames = new Set<string>();
  m.intents.forEach((it, i) => {
    if (!DOTTED.test(it.name)) put(`intents.${i}.name`, "Like note.add: lowercase words joined by dots.");
    else if (intentNames.has(it.name)) put(`intents.${i}.name`, `${it.name} is listed twice.`);
    intentNames.add(it.name);
    if ((it.money || it.destructive) && it.policy !== "confirm")
      put(`intents.${i}.policy`, `${it.money ? "Writes money" : "Deletes data"}, so it has to ask first. The review sheet won't sign otherwise.`);
    if (!(it.batch >= 1 && it.batch <= 500)) put(`intents.${i}.batch`, "Between 1 and 500.");
    const argNames = new Set<string>();
    it.args.forEach((a, j) => {
      if (!NAME.test(a.name)) put(`intents.${i}.args.${j}.name`, "Lowercase letters, digits and _.");
      else if (argNames.has(a.name)) put(`intents.${i}.args.${j}.name`, `${a.name} is listed twice.`);
      argNames.add(a.name);
      if (a.type === "choice" && options(a.options).length < 2) put(`intents.${i}.args.${j}.options`, "At least two options, separated by commas.");
    });
  });
  const contextNames = new Set<string>();
  m.context.forEach((c, i) => {
    if (!NAME.test(c.name)) put(`context.${i}.name`, "Lowercase letters, digits and _.");
    else if (contextNames.has(c.name)) put(`context.${i}.name`, `${c.name} is listed twice.`);
    contextNames.add(c.name);
  });
  if (!m.slots.length) put("slots", "Add at least one slot, or views have nowhere to go.");
  const slotNames = new Set<string>();
  m.slots.forEach((s, i) => {
    if (!DOTTED.test(s.name)) put(`slots.${i}.name`, "Like home.main: lowercase words joined by dots.");
    else if (slotNames.has(s.name)) put(`slots.${i}.name`, `${s.name} is listed twice.`);
    slotNames.add(s.name);
  });
  m.glossary.forEach((g, i) => {
    if (!g.term.trim()) put(`glossary.${i}.term`, "Name the term.");
    if (!g.meaning.trim()) put(`glossary.${i}.meaning`, "Say what it means here.");
  });
  return out;
}

export const options = (raw: string) => [
  ...new Set(
    raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  ),
];

// ── Building the real contract ────────────────────────────────────────────

function fieldSchema(f: FieldModel): z.ZodType {
  let s: z.ZodType;
  switch (f.type) {
    case "number":
      s = z.number();
      break;
    case "date":
      s = z.iso.date();
      break;
    case "datetime":
      s = z.iso.datetime();
      break;
    case "month":
      s = z.string();
      break;
    case "choice":
      s = z.enum(options(f.options) as [string, ...string[]]);
      break;
    case "yesno":
      s = z.boolean();
      break;
    case "link":
      return ref(f.to);
    default:
      s = z.string();
  }
  const meta: Record<string, string> = {};
  if (f.label.trim()) meta.label = f.label.trim();
  if (f.type === "number" && f.unit.trim()) meta.unit = f.unit.trim();
  if (Object.keys(meta).length) s = s.meta(meta);
  const describe = f.describe.trim() || (f.type === "month" ? "YYYY-MM-01" : "");
  return describe ? s.describe(f.type === "month" && !describe.includes("YYYY") ? `${describe} (YYYY-MM-01)` : describe) : s;
}

function argSchema(a: ArgModel): z.ZodType {
  switch (a.type) {
    case "number":
      return z.number().max(a.max);
    case "date":
      return z.iso.date();
    case "choice":
      return z.enum(options(a.options) as [string, ...string[]]);
    case "link":
      return z.string().max(80);
    default:
      return z.string().max(a.max);
  }
}

export type Built = { ok: true; contract: Contract } | { ok: false; message: string };

/** The real `defineBisque`, on what the form holds. Its own checks run too, so a form that passes here is a contract the CLI would accept. */
export function buildContract(m: ContractModel, x: Extras = {}): Built {
  const issues = checkModel(m);
  const first = Object.values(issues)[0];
  if (first) return { ok: false, message: first };
  try {
    const contract = defineBisque({
      app: m.app,
      version: m.version,
      locales: ["en"],
      defaultLocale: "en",
      glossary: Object.fromEntries(m.glossary.map((g) => [g.term.trim(), g.meaning.trim()])),
      resources: Object.fromEntries(
        m.resources.map((r) => {
          const shared = r.fields.filter((f) => f.share && (f.type === "text" || f.type === "choice")).map((f) => [f.name, "share" as const]);
          return [
            r.name,
            {
              ...(r.label.trim() ? { label: r.label.trim() } : {}),
              ...(r.describe.trim() ? { describe: r.describe.trim() } : {}),
              cap: r.cap,
              fields: { id: z.string(), ...Object.fromEntries(r.fields.map((f) => [f.name, fieldSchema(f)])) },
              ...(shared.length ? { values: Object.fromEntries(shared) } : {}),
            },
          ];
        }),
      ),
      intents: Object.fromEntries(
        (x.actions === false ? [] : m.intents).map((it) => [
          it.name,
          {
            ...(it.label.trim() ? { label: it.label.trim() } : {}),
            ...(it.describe.trim() ? { describe: it.describe.trim() } : {}),
            policy: it.policy,
            ...(it.money ? { money: true } : {}),
            ...(it.destructive ? { destructive: true } : {}),
            ...(it.batch > 1 ? { batch: it.batch } : {}),
            ...(x.automations?.intents.includes(it.name) && automatable(it) ? { automate: true } : {}),
            args: z.object(Object.fromEntries(it.args.map((a) => [a.name, argSchema(a)]))),
          },
        ]),
      ),
      context: Object.fromEntries(
        m.context.map((c) => [c.name, { type: z.string().describe(c.describe.trim() || c.name), ...(c.label.trim() ? { label: c.label.trim() } : {}), pages: ["/"] }]),
      ),
      slots: Object.fromEntries(
        m.slots.map((s) => [
          s.name,
          {
            accepts: ["spec"],
            size: s.size,
            ...(s.label.trim() ? { label: s.label.trim() } : {}),
            ...(s.context.length ? { context: s.context.filter((c) => m.context.some((x) => x.name === c)) } : {}),
          },
        ]),
      ),
      theme: x.themes === false ? {} : { ...THEME, font: [...THEME.font] },
      ...(rolesInput(m, x) ? { roles: rolesInput(m, x) } : {}),
      ...(automationsInput(x) ? { automations: automationsInput(x) } : {}),
    });
    return { ok: true, contract };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

// ── The same contract, as the file a team commits ────────────────────────

const q = (s: string) => JSON.stringify(s);
const key = (s: string) => (/^[A-Za-z_$][\w$]*$/.test(s) ? s : q(s));

function fieldCode(f: FieldModel): string {
  if (f.type === "link") return `ref(${q(f.to)})`;
  const base = {
    text: "z.string()",
    number: "z.number()",
    date: "z.iso.date()",
    datetime: "z.iso.datetime()",
    month: "z.string()",
    choice: `z.enum([${options(f.options).map(q).join(", ")}])`,
    yesno: "z.boolean()",
  }[f.type];
  const meta = [f.label.trim() && `label: ${q(f.label.trim())}`, f.type === "number" && f.unit.trim() && `unit: ${q(f.unit.trim())}`].filter(Boolean);
  const describe = f.describe.trim() || (f.type === "month" ? "YYYY-MM-01" : "");
  return `${base}${meta.length ? `.meta({ ${meta.join(", ")} })` : ""}${describe ? `.describe(${q(f.type === "month" && !describe.includes("YYYY") ? `${describe} (YYYY-MM-01)` : describe)})` : ""}`;
}

function argCode(a: ArgModel): string {
  return {
    text: `z.string().max(${a.max})`,
    number: `z.number().max(${a.max})`,
    date: "z.iso.date()",
    choice: `z.enum([${options(a.options).map(q).join(", ")}])`,
    link: "z.string().max(80)",
  }[a.type];
}

export function contractCode(m: ContractModel, x: Extras = {}): string {
  const L: string[] = [`import { defineBisque, ref, z } from "${pkg("next")}";`, "", "export default defineBisque({", `  app: ${q(m.app)},`, `  version: ${q(m.version)},`];
  if (m.glossary.length) {
    L.push("  glossary: {");
    for (const g of m.glossary) L.push(`    ${key(g.term.trim())}: ${q(g.meaning.trim())},`);
    L.push("  },");
  }
  L.push("  resources: {");
  for (const r of m.resources) {
    L.push(`    ${key(r.name)}: {`);
    if (r.label.trim()) L.push(`      label: ${q(r.label.trim())},`);
    if (r.describe.trim()) L.push(`      describe: ${q(r.describe.trim())},`);
    L.push("      fields: {", "        id: z.string(),");
    for (const f of r.fields) L.push(`        ${key(f.name)}: ${fieldCode(f)},`);
    L.push("      },");
    const shared = r.fields.filter((f) => f.share && (f.type === "text" || f.type === "choice"));
    if (shared.length) L.push(`      values: { ${shared.map((f) => `${key(f.name)}: "share"`).join(", ")} },`);
    L.push(`      cap: ${r.cap},`, "    },");
  }
  L.push("  },");
  const intents = x.actions === false ? [] : m.intents;
  if (intents.length) {
    L.push("  intents: {");
    for (const it of intents) {
      L.push(`    ${q(it.name)}: {`);
      if (it.label.trim()) L.push(`      label: ${q(it.label.trim())},`);
      if (it.describe.trim()) L.push(`      describe: ${q(it.describe.trim())},`);
      L.push(`      policy: ${q(it.policy)},`);
      if (it.money) L.push("      money: true,");
      if (it.destructive) L.push("      destructive: true,");
      if (it.batch > 1) L.push(`      batch: ${it.batch},`);
      if (x.automations?.intents.includes(it.name) && automatable(it)) L.push("      automate: true,");
      L.push(`      args: z.object({ ${it.args.map((a) => `${key(a.name)}: ${argCode(a)}`).join(", ")} }),`, "    },");
    }
    L.push("  },");
  }
  if (m.context.length) {
    L.push("  context: {");
    for (const c of m.context)
      L.push(`    ${key(c.name)}: { type: z.string().describe(${q(c.describe.trim() || c.name)}),${c.label.trim() ? ` label: ${q(c.label.trim())},` : ""} pages: ["/"] },`);
    L.push("  },");
  }
  L.push("  slots: {");
  for (const s of m.slots) {
    const ctx = s.context.filter((c) => m.context.some((x) => x.name === c));
    L.push(
      `    ${q(s.name)}: { accepts: ["spec"], size: ${q(s.size)},${s.label.trim() ? ` label: ${q(s.label.trim())},` : ""}${ctx.length ? ` context: [${ctx.map(q).join(", ")}],` : ""} },`,
    );
  }
  L.push("  },", `  theme: ${x.themes === false ? "{}" : THEME_CODE},`);
  L.push(...extrasCode(m, x));
  L.push("});");
  return L.join("\n");
}

/** The `roles` and `automations` blocks the dashboard's settings add, as lines of the config file. */
export function extrasCode(m: ContractModel, x: Extras): string[] {
  const L: string[] = [];
  const roles = rolesInput(m, x);
  if (roles) {
    L.push("  roles: {");
    for (const [name, r] of Object.entries(roles))
      L.push(
        `    ${key(name)}: { reads: ${r.reads === "*" ? '"*"' : `[${r.reads.map(q).join(", ")}]`}, intents: ${r.intents === "*" ? '"*"' : `[${r.intents.map(q).join(", ")}]`}, workspace: ${r.workspace} },`,
      );
    L.push("  },");
  }
  const auto = automationsInput(x);
  if (auto) {
    L.push("  automations: {", `    cadence: ${q(auto.cadence)},`, "    channels: {");
    for (const [name, ch] of Object.entries(auto.channels)) L.push(`      ${key(name)}: { label: ${q(ch.label)}, describe: ${q(ch.describe)} },`);
    L.push("    },");
    if (auto.roles) L.push(`    roles: [${auto.roles.map(q).join(", ")}],`);
    L.push(`    maxPerUser: ${auto.maxPerUser},`, `    timeZone: ${q(auto.timeZone)},`, "  },");
  }
  return L;
}
