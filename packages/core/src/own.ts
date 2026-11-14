/**
 * A map lookup that sees only the map's own entries. Resource, field, slot,
 * intent, channel and role names arrive from requests, drafts, tokens and the
 * model, and on a plain object `m.resources["constructor"]` or
 * `fields["toString"]` finds `Object.prototype`, not `undefined`: a validator
 * then crashes, or worse, accepts a name the contract never declared.
 */
export function own<V>(map: Readonly<Record<string, V>> | null | undefined, key: string): V | undefined {
  return map != null && Object.hasOwn(map, key) ? map[key] : undefined;
}
