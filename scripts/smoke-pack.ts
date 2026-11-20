import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Proves the built packages work outside this repo: packs each one, installs
 * the tarballs into an empty project, then typechecks a consumer against the
 * packed declarations and runs it on plain Node with no TypeScript loader.
 * Run `pnpm build` first.
 */
const root = fileURLToPath(new URL("..", import.meta.url));
const packagesDir = join(root, "packages");
const { packageManager } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { packageManager: string };
const work = mkdtempSync(join(tmpdir(), "bisque-pack-"));

const run = (cmd: string, args: string[], cwd: string) => execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

const CONSUMER = `
import { signToken, verifyToken, PRODUCT } from "@bisque/core";
import { defineBisque, contractHash, toManifest, z } from "@bisque/contract";
import { compileSql, memoryExecutor, scopedTable, validateIR } from "@bisque/ir";
import { validateDraft, type Draft } from "@bisque/spec";
import { createConductorApp, memoryRegistry, ScriptedProvider } from "@bisque/conductor";
import { BisqueProvider, memoryArtifactStore } from "@bisque/react";
import { createTokenRoute, bisqueCsp } from "@bisque/next/server";
import { createQueryRoute } from "@bisque/next/query";
import { agentsMd } from "@bisque/agent-kit";

const contract = defineBisque({
  app: "smoke",
  version: "0.1.0",
  resources: { items: { label: "items", fields: { id: z.string(), name: z.string() } } },
  slots: { main: { accepts: ["spec"], label: "main" } },
});
const manifest = toManifest(contract);
const secret = "sk_smoke";

const token = await signToken({ app: "smoke", tenant: "t", sub: "u", role: "member" }, secret);
const verified = await verifyToken(token, secret);
if (!verified.ok) throw new Error("token did not verify");

const app = createConductorApp({ registry: memoryRegistry([{ app: "smoke", secretKey: secret, allowedOrigins: [] }]), model: new ScriptedProvider(() => []) });
const health = await app.request("/health");
if (health.status !== 200) throw new Error("conductor did not answer");

const sql = compileSql({ scan: "items", select: ["name"], limit: 5 }, { manifest, from: (r) => scopedTable(r, { tenant_id: "t" }) });
if (!sql.text.startsWith("select")) throw new Error("compileSql did not compile");

const draft: Draft | undefined = undefined;
const results = [PRODUCT.name, await contractHash(manifest), validateIR({}, manifest).ok, validateDraft(draft, manifest, { role: "member" }).ok, typeof memoryExecutor, typeof BisqueProvider, typeof memoryArtifactStore, typeof createTokenRoute, typeof createQueryRoute, bisqueCsp({ conductorUrl: "https://c.example" }), agentsMd];
console.log("consumer ok", results.length);
`;

try {
  const tarballs: string[] = [];
  for (const dir of readdirSync(packagesDir)) {
    const out = run("npx", ["-y", packageManager, "pack", "--pack-destination", work], join(packagesDir, dir));
    tarballs.push(out.trim().split("\n").at(-1)!);
  }
  writeFileSync(join(work, "package.json"), JSON.stringify({ name: "consumer", private: true, type: "module" }));
  run("npm", ["install", "--no-audit", "--no-fund", "--silent", ...tarballs, "react@19", "react-dom@19", "@types/react@19", "@types/node"], work);

  writeFileSync(join(work, "consumer.ts"), CONSUMER);
  writeFileSync(
    join(work, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        noEmit: true,
        skipLibCheck: false,
        types: ["node"],
        lib: ["ES2023", "DOM", "DOM.Iterable"],
      },
      include: ["consumer.ts"],
    }),
  );
  run(join(root, "node_modules/.bin/tsc"), ["-p", "."], work);
  console.log("✓ declarations typecheck under NodeNext");

  // Node strips the types itself; only erasable syntax is used above.
  console.log(run("node", ["--experimental-strip-types", "--no-warnings", "consumer.ts"], work).trim());
  console.log("✓ every package imports and runs on plain Node");

  const help = run(join(work, "node_modules/.bin/bisque"), ["--help"], work);
  if (!help.includes("review")) throw new Error(`unexpected CLI output: ${help}`);
  console.log("✓ the bisque command runs from a packed install");

  // The service refuses to start unconfigured, which is enough to show it loads.
  const started = spawnSync(join(work, "node_modules/.bin/bisque-conductor"), [], { cwd: work, encoding: "utf8", env: { PATH: process.env.PATH } });
  if (started.status === 0 || !started.stderr.includes("Set BISQUE_APPS")) throw new Error(`unexpected conductor output: ${started.stderr}`);
  console.log("✓ the bisque-conductor command runs from a packed install");
} finally {
  rmSync(work, { recursive: true, force: true });
}
