import { extensionPoint, type ContractManifest, type FieldDescriptor } from "./manifest";

export type ContractChange =
  | { kind: "resource.added"; resource: string }
  | { kind: "resource.removed"; resource: string }
  | { kind: "field.added"; resource: string; field: string }
  | { kind: "field.removed"; resource: string; field: string }
  | { kind: "field.renamed"; resource: string; from: string; to: string }
  | { kind: "field.retyped"; resource: string; field: string; from: string; to: string }
  | { kind: "intent.added"; intent: string }
  | { kind: "intent.removed"; intent: string }
  | { kind: "intent.changed"; intent: string; what: "args" | "policy" | "roles" }
  | { kind: "slot.removed"; slot: string }
  | { kind: "slot.added"; slot: string }
  | { kind: "context.removed"; key: string }
  | { kind: "share.added"; resource: string; field: string }
  | { kind: "disclose.added"; resource: string; field: string }
  | { kind: "disclose.removed"; resource: string; field: string }
  | { kind: "disclose.changed"; resource: string }
  | { kind: "surface.added"; surface: string }
  | { kind: "surface.removed"; surface: string }
  | { kind: "surface.narrowed"; surface: string; what: string }
  | { kind: "point.added"; point: string }
  | { kind: "point.removed"; point: string }
  | { kind: "point.changed"; point: string };

export type ContractDiff = {
  from: string;
  to: string;
  changes: ContractChange[];
  /** `resource.old_field` → `new_field`, from renamedFrom hints. Applied to artifacts without a model. */
  renames: Record<string, Record<string, string>>;
};

const typeKey = (d: FieldDescriptor) => `${d.type}${d.nullable ? "?" : ""}${d.ref ? `->${d.ref}` : ""}`;

export function contractDiff(prev: ContractManifest, next: ContractManifest): ContractDiff {
  const changes: ContractChange[] = [];
  const renames: ContractDiff["renames"] = {};
  for (const r of Object.keys(next.resources)) if (!prev.resources[r]) changes.push({ kind: "resource.added", resource: r });
  for (const [r, pr] of Object.entries(prev.resources)) {
    const nr = next.resources[r];
    if (!nr) {
      changes.push({ kind: "resource.removed", resource: r });
      continue;
    }
    const renamedTo = new Map<string, string>();
    for (const [f, d] of Object.entries(nr.fields)) if (d.renamedFrom && pr.fields[d.renamedFrom] && !nr.fields[d.renamedFrom]) renamedTo.set(d.renamedFrom, f);
    for (const [f, d] of Object.entries(pr.fields)) {
      const nd = nr.fields[f];
      if (nd) {
        if (typeKey(nd) !== typeKey(d)) changes.push({ kind: "field.retyped", resource: r, field: f, from: typeKey(d), to: typeKey(nd) });
      } else if (renamedTo.has(f)) {
        changes.push({ kind: "field.renamed", resource: r, from: f, to: renamedTo.get(f)! });
        (renames[r] ??= {})[f] = renamedTo.get(f)!;
      } else changes.push({ kind: "field.removed", resource: r, field: f });
    }
    const renamedTargets = new Set(renamedTo.values());
    for (const f of Object.keys(nr.fields)) if (!pr.fields[f] && !renamedTargets.has(f)) changes.push({ kind: "field.added", resource: r, field: f });
    // Followed through renames, so a renamed field cannot quietly lose its protection.
    for (const [f, d] of Object.entries(pr.fields)) {
      const now = renamedTo.get(f) ?? f;
      const nd = nr.fields[now];
      if (nd && d.disclose !== nd.disclose) changes.push({ kind: nd.disclose ? "disclose.added" : "disclose.removed", resource: r, field: now });
    }
    if (pr.discloseOver && nr.discloseOver && (pr.discloseOver.min !== nr.discloseOver.min || pr.discloseOver.per !== nr.discloseOver.per))
      changes.push({ kind: "disclose.changed", resource: r });
    for (const f of nr.share) if (!pr.share.includes(f)) changes.push({ kind: "share.added", resource: r, field: f });
  }
  for (const i of Object.keys(next.intents)) if (!prev.intents[i]) changes.push({ kind: "intent.added", intent: i });
  for (const [i, pi] of Object.entries(prev.intents)) {
    const ni = next.intents[i];
    if (!ni) changes.push({ kind: "intent.removed", intent: i });
    else {
      if (JSON.stringify(ni.args) !== JSON.stringify(pi.args)) changes.push({ kind: "intent.changed", intent: i, what: "args" });
      if (ni.policy !== pi.policy) changes.push({ kind: "intent.changed", intent: i, what: "policy" });
      if (JSON.stringify(ni.roles) !== JSON.stringify(pi.roles)) changes.push({ kind: "intent.changed", intent: i, what: "roles" });
    }
  }
  for (const s of Object.keys(prev.slots)) if (!next.slots[s]) changes.push({ kind: "slot.removed", slot: s });
  for (const s of Object.keys(next.slots)) if (!prev.slots[s]) changes.push({ kind: "slot.added", slot: s });
  for (const k of Object.keys(prev.context)) if (!next.context[k]) changes.push({ kind: "context.removed", key: k });
  for (const [id, ps] of Object.entries(prev.surfaces ?? {})) {
    const ns = next.surfaces?.[id];
    if (!ns) {
      changes.push({ kind: "surface.removed", surface: id });
      continue;
    }
    const narrow = (what: string) => changes.push({ kind: "surface.narrowed", surface: id, what });
    for (const [item, i] of Object.entries(ps.items)) {
      if (!ns.items[item]) narrow(`item ${item} removed`);
      else if (ns.items[item].required && !i.required) narrow(`item ${item} can no longer be hidden`);
    }
    for (const op of ps.allow) if (!ns.allow.includes(op)) narrow(`users can no longer ${op} items`);
  }
  for (const id of Object.keys(next.surfaces ?? {})) if (!prev.surfaces?.[id]) changes.push({ kind: "surface.added", surface: id });
  // Points that were never offered to users (see extensionPoint) hold no patches, so they cannot break any.
  for (const id of Object.keys(prev.extensionPoints)) {
    const pp = extensionPoint(prev, id);
    const np = extensionPoint(next, id);
    if (pp && !np) changes.push({ kind: "point.removed", point: id });
    else if (pp && np && (pp.row !== np.row || pp.returns !== np.returns)) changes.push({ kind: "point.changed", point: id });
  }
  for (const id of Object.keys(next.extensionPoints)) if (extensionPoint(next, id) && !extensionPoint(prev, id)) changes.push({ kind: "point.added", point: id });
  return { from: prev.version, to: next.version, changes, renames };
}

/** Changes that can break a saved artifact (renames are migrated automatically and are not breaking). */
export function breakingChanges(d: ContractDiff): ContractChange[] {
  return d.changes.filter(
    (c) =>
      [
        "resource.removed",
        "field.removed",
        "field.retyped",
        "intent.removed",
        "slot.removed",
        "context.removed",
        "disclose.added",
        "surface.removed",
        "surface.narrowed",
        "point.removed",
        "point.changed",
      ].includes(c.kind) ||
      (c.kind === "intent.changed" && c.what === "args"),
  );
}

export function describeChange(c: ContractChange): string {
  switch (c.kind) {
    case "resource.added":
      return `+ resource ${c.resource}`;
    case "resource.removed":
      return `- resource ${c.resource} removed`;
    case "field.added":
      return `+ ${c.resource}.${c.field}`;
    case "field.removed":
      return `- ${c.resource}.${c.field} removed`;
    case "field.renamed":
      return `~ ${c.resource}.${c.from} renamed to ${c.to} (renamedFrom hint found)`;
    case "field.retyped":
      return `~ ${c.resource}.${c.field} type ${c.from} -> ${c.to}`;
    case "intent.added":
      return `+ intent ${c.intent}`;
    case "intent.removed":
      return `- intent ${c.intent} removed`;
    case "intent.changed":
      return `~ intent ${c.intent} ${c.what} changed`;
    case "slot.removed":
      return `- slot ${c.slot} removed`;
    case "slot.added":
      return `+ slot ${c.slot}`;
    case "context.removed":
      return `- context ${c.key} removed`;
    case "share.added":
      return `! ${c.resource}.${c.field} is now shared with the model`;
    case "disclose.added":
      return `~ ${c.resource}.${c.field} is now aggregate only: views that list, group or filter by it break`;
    case "disclose.removed":
      return `! ${c.resource}.${c.field} is no longer aggregate only: single values can be read`;
    case "disclose.changed":
      return `! ${c.resource}: how many records an aggregate-only result needs has changed`;
    case "surface.added":
      return `+ surface ${c.surface}`;
    case "surface.removed":
      return `- surface ${c.surface} removed`;
    case "surface.narrowed":
      return `~ surface ${c.surface}: ${c.what}`;
    case "point.added":
      return `+ extension point ${c.point}`;
    case "point.removed":
      return `- extension point ${c.point} removed`;
    case "point.changed":
      return `~ extension point ${c.point} takes different rows or values`;
  }
}
