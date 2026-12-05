#!/usr/bin/env -S npx tsx
import { resolve } from "node:path";
import { PRODUCT } from "@crasi/bisque-core";
import { check, init, introspect, push, review, type Result } from "./commands";

const USAGE = `${PRODUCT.cli} <command> [options]

  init [--agent] [--dry-run]            scaffold config, token route, env keys, artifacts table
  introspect --from supabase [--out f]  draft the contract from supabase/migrations/*.sql
  review [--sign "<name>"] [--json]     print the review sheet; sign it to unblock push
  check [--artifacts f.json] [--accept-breaking] [--write-lock]
                                        CI gate: contract diff, breaking artifacts, intents, derived totals
  push [--url u] [--dry-run]            publish names and schemas (requires a signed review)

  --cwd <dir>       run against another directory
  --config <file>   path to ${PRODUCT.configFile}`;

function parse(argv: string[]) {
  const [cmd, ...rest] = argv;
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith("--")) continue;
    const k = a.slice(2);
    const v = rest[i + 1];
    if (v !== undefined && !v.startsWith("--")) {
      flags[k] = v;
      i++;
    } else flags[k] = true;
  }
  return { cmd, flags };
}

async function main(): Promise<number> {
  const { cmd, flags } = parse(process.argv.slice(2));
  const root = resolve(typeof flags.cwd === "string" ? flags.cwd : process.cwd());
  const s = (k: string) => (typeof flags[k] === "string" ? (flags[k] as string) : undefined);
  const config = s("config");
  let r: Result;
  switch (cmd) {
    case "init":
      r = init(root, { agent: !!flags.agent, dryRun: !!flags["dry-run"] });
      break;
    case "introspect":
      r = introspect(root, { from: s("from") ?? "supabase", out: s("out"), dryRun: !!flags["dry-run"], force: !!flags.force });
      break;
    case "review":
      r = await review(root, { sign: s("sign") ?? (flags.sign === true ? "" : undefined), config, json: !!flags.json });
      break;
    case "check":
      r = await check(root, { config, artifacts: s("artifacts"), acceptBreaking: !!flags["accept-breaking"], writeLock: !!flags["write-lock"], role: s("role") });
      break;
    case "push":
      r = await push(root, { config, url: s("url"), dryRun: !!flags["dry-run"] });
      break;
    default:
      console.log(USAGE);
      return cmd && cmd !== "help" && cmd !== "--help" ? 1 : 0;
  }
  for (const line of r.out) (r.code ? console.error : console.log)(line);
  return r.code;
}

main().then(
  (c) => process.exit(c),
  (e) => {
    console.error(`✗ ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  },
);
