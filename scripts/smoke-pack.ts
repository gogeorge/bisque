import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Proves the built packages work outside this repo: packs each one, installs
 * the tarballs into an empty project, then typechecks a consumer against the
 * packed declarations, runs it on plain Node with no TypeScript loader, and
 * builds a Next.js page with it: a dependency that touches a Node module can
 * pass everything else and still stop a host's app from compiling.
 * Run `pnpm build` first.
 */
const root = fileURLToPath(new URL("..", import.meta.url));
const packagesDir = join(root, "packages");
const { packageManager } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { packageManager: string };
// realpath: macOS links its temp folder from /var to /private/var, and Turbopack refuses a project behind a link.
const work = realpathSync(mkdtempSync(join(tmpdir(), "bisque-pack-")));

const run = (cmd: string, args: string[], cwd: string) => execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

const CONSUMER = `
import { signToken, verifyToken, PRODUCT } from "@bisquejs/core";
import { defineBisque, contractHash, toManifest, z } from "@bisquejs/contract";
import { memoryExecutor, validateIR } from "@bisquejs/ir";
import { compileSql } from "@bisquejs/sql";
import { validateDraft, type Draft } from "@bisquejs/spec";
import { createConductorApp, memoryRegistry, ScriptedProvider } from "@bisquejs/conductor";
import { BisqueProvider, memoryArtifactStore } from "@bisquejs/react";
import { createTokenRoute, bisqueCsp } from "@bisquejs/next/server";
import { agentsMd } from "@bisquejs/agent-kit";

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

const draft: Draft | undefined = undefined;
const results = [PRODUCT.name, await contractHash(manifest), validateIR({}, manifest).ok, compileSql({ scan: "items", select: ["name"], limit: 5 }, { manifest, scope: () => ({ tenant_id: "t" }) }).values.length, validateDraft(draft, manifest, { role: "member" }).ok, typeof memoryExecutor, typeof BisqueProvider, typeof memoryArtifactStore, typeof createTokenRoute, bisqueCsp({ conductorUrl: "https://c.example" }), agentsMd];
console.log("consumer ok", results.length);
`;

/** The smallest App Router app that puts Bisque on a page. */
const NEXT_APP = {
  "app/layout.jsx": "export default function Layout({ children }) {\n  return (\n    <html>\n      <body>{children}</body>\n    </html>\n  );\n}\n",
  "app/page.jsx": '"use client";\nimport { BisqueProvider } from "@bisquejs/react";\nexport default function Page() {\n  return <p>{typeof BisqueProvider}</p>;\n}\n',
};

try {
  const tarballs: string[] = [];
  for (const dir of readdirSync(packagesDir)) {
    const out = run("npx", ["-y", packageManager, "pack", "--pack-destination", work], join(packagesDir, dir));
    tarballs.push(out.trim().split("\n").at(-1)!);
  }
  writeFileSync(join(work, "package.json"), JSON.stringify({ name: "consumer", private: true, type: "module" }));
  run("npm", ["install", "--no-audit", "--no-fund", "--silent", ...tarballs, "react@19", "react-dom@19", "next@16", "typescript@5", "@types/react@19", "@types/node"], work);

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

  // Older Next.js apps have `moduleResolution: "node"`, which doesn't read `exports`. TypeScript 7 no longer has it.
  writeFileSync(
    join(work, "tsconfig.node10.json"),
    JSON.stringify({ extends: "./tsconfig.json", compilerOptions: { module: "ESNext", moduleResolution: "node", skipLibCheck: true } }),
  );
  run("node", ["node_modules/typescript/bin/tsc", "-p", "tsconfig.node10.json"], work);
  console.log('✓ declarations are found under moduleResolution "node"');

  // Node strips the types itself; only erasable syntax is used above.
  console.log(run("node", ["--experimental-strip-types", "--no-warnings", "consumer.ts"], work).trim());
  console.log("✓ every package imports and runs on plain Node");

  const web = join(work, "web");
  mkdirSync(join(web, "app"), { recursive: true });
  for (const [file, source] of Object.entries(NEXT_APP)) writeFileSync(join(web, file), source);
  writeFileSync(join(web, "package.json"), JSON.stringify({ name: "web", private: true }));
  // Turbopack looks for packages from the folder that holds the lockfile.
  writeFileSync(join(web, "next.config.mjs"), `export default { turbopack: { root: ${JSON.stringify(work)} }, outputFileTracingRoot: ${JSON.stringify(work)} };\n`);
  for (const bundler of ["--turbopack", "--webpack"]) {
    const built = spawnSync(join(work, "node_modules/.bin/next"), ["build", bundler], { cwd: web, encoding: "utf8", env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" } });
    if (built.status !== 0) throw new Error(`next build ${bundler} failed:\n${`${built.stdout}${built.stderr}`.slice(-3000)}`);
  }
  console.log("✓ a Next.js page with Bisque builds, with Turbopack and with webpack");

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
