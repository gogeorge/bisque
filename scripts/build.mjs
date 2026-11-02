#!/usr/bin/env node
/**
 * Builds every SDK package to `dist/` (bundled ESM + .d.ts) and, with
 * `--pack`, writes installable tarballs to `out/`.
 *
 * In the monorepo the packages export their TypeScript source, so tests and
 * the demo need no build step. A host outside the monorepo cannot use that:
 * it needs JavaScript, declarations, and real version ranges instead of
 * `workspace:*`. Each package's `publishConfig` points `exports` at `dist/`,
 * and `pnpm pack` applies it (and rewrites `workspace:*`) in the tarball.
 *
 *   node scripts/build.mjs            # build
 *   node scripts/build.mjs --pack     # build, then pack to out/
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** Dependency order: each package's declarations are built against the dist/ of the ones before it. */
const ORDER = ["core", "contract", "ir", "spec", "conductor", "react", "next", "cli"];
const pack = process.argv.includes("--pack");
const out = join(root, "out");

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));

for (const name of ORDER) {
  const dir = join(root, "packages", name);
  const pkg = readJson(join(dir, "package.json"));
  rmSync(join(dir, "dist"), { recursive: true, force: true });

  // Entries: every exported subpath, plus the CLI binary.
  const entries = Object.values(pkg.exports ?? {}).filter((v) => typeof v === "string" && v.endsWith(".ts"));
  if (pkg.bin) entries.push(...Object.values(pkg.bin));
  await build({
    entryPoints: entries.map((e) => join(dir, e)),
    outdir: join(dir, "dist"),
    bundle: true,
    // Dependencies (including other @bisque packages) stay imports: one copy each in the host.
    packages: "external",
    format: "esm",
    platform: "node",
    target: "es2022",
    jsx: "automatic",
    sourcemap: true,
    logLevel: "warning",
  });
  if (pkg.bin) {
    for (const b of Object.values(pkg.bin)) {
      const js = join(dir, "dist", `${b.replace(/^\.\/src\//, "").replace(/\.ts$/, "")}.js`);
      writeFileSync(js, readFileSync(js, "utf8").replace(/^#!.*\n/, "#!/usr/bin/env node\n"));
    }
  }

  // Declarations, resolving sibling packages to their already-built dist/.
  const rel = (to) => {
    const r = relative(dir, to);
    return r.startsWith(".") ? r : `./${r}`;
  };
  const paths = Object.fromEntries(
    ORDER.slice(0, ORDER.indexOf(name)).map((dep) => [`@bisque/${dep}`, [rel(join(root, "packages", dep, "dist", "index.d.ts"))]]),
  );
  paths["@bisque/next/server"] = [rel(join(root, "packages/next/dist/server.d.ts"))];
  const tsconfig = join(dir, "tsconfig.build.json");
  writeFileSync(tsconfig, JSON.stringify({
    extends: "../../tsconfig.base.json",
    compilerOptions: { noEmit: false, declaration: true, emitDeclarationOnly: true, outDir: "dist", rootDir: "src", paths },
    include: ["src"],
  }, null, 2));
  try {
    execFileSync(join(root, "node_modules/.bin/tsc"), ["-p", tsconfig], { cwd: dir, stdio: "inherit" });
  } finally {
    rmSync(tsconfig);
  }
  console.log(`✓ @bisque/${name}`);
}

if (pack) {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  for (const name of ORDER) {
    execFileSync("npx", ["-y", "pnpm@10.34.9", "pack", "--pack-destination", out], { cwd: join(root, "packages", name), stdio: ["ignore", "ignore", "inherit"] });
  }
  console.log(`✓ packed to ${relative(process.cwd(), out) || "."}/`);
}
