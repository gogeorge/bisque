import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

/**
 * Builds every package under packages/ into its dist/: bundled ESM per entry
 * point, plus declarations. Inside the repo, packages keep exporting their
 * TypeScript sources, so nothing here is needed to run the tests or the demo;
 * each package's `publishConfig` points a packed copy at dist/ instead.
 *
 * Declarations come from one `tsc` run over all packages (TypeScript 7 has no
 * JS API for a bundler to call), so they stay split by file. Their relative
 * imports get explicit extensions, which Node-style resolution requires.
 */
const root = fileURLToPath(new URL("..", import.meta.url));
const packagesDir = join(root, "packages");
const typesDir = join(root, ".tmp/types");

type Manifest = { name: string; exports?: Record<string, string>; bin?: Record<string, string>; publishConfig?: { bin?: Record<string, string> } };
const manifest = (dir: string) => JSON.parse(readFileSync(join(packagesDir, dir, "package.json"), "utf8")) as Manifest;

/** Rewrites `./x` to `./x.js` or `./x/index.js` in one declaration file. */
function explicitExtensions(file: string) {
  const text = readFileSync(file, "utf8").replace(/((?:from\s+|import\(\s*)["'])(\.{1,2}\/[^"']+)(["'])/g, (whole, before: string, spec: string, after: string) => {
    if (/\.(js|json)$/.test(spec)) return whole;
    const target = resolve(dirname(file), spec);
    if (existsSync(`${target}.d.ts`)) return `${before}${spec}.js${after}`;
    if (existsSync(join(target, "index.d.ts"))) return `${before}${spec}/index.js${after}`;
    throw new Error(`${relative(root, file)}: cannot resolve ${spec}`);
  });
  writeFileSync(file, text);
}

function walk(dir: string, visit: (file: string) => void) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, visit);
    else visit(p);
  }
}

rmSync(typesDir, { recursive: true, force: true });
execFileSync(join(root, "node_modules/.bin/tsc"), ["-p", join(root, "tsconfig.build.json")], { cwd: root, stdio: "inherit" });

for (const dir of readdirSync(packagesDir)) {
  const m = manifest(dir);
  const pkg = join(packagesDir, dir);
  const dist = join(pkg, "dist");
  rmSync(dist, { recursive: true, force: true });
  mkdirSync(dist, { recursive: true });

  // Every published tarball carries the repository's licence (npm reads it from the package directory).
  cpSync(join(root, "LICENSE"), join(pkg, "LICENSE"));

  cpSync(join(typesDir, dir, "src"), join(dist, "types"), { recursive: true });
  walk(join(dist, "types"), (f) => f.endsWith(".d.ts") && explicitExtensions(f));

  const sources = [...Object.values(m.exports ?? {}), ...Object.values(m.bin ?? {})].filter((p) => /\.tsx?$/.test(p));
  // What a packed copy runs as a command: the same entry point, starting with a Node shebang.
  const commands = Object.values(m.publishConfig?.bin ?? {}).map((p) => p.replace(/^\.\/dist\//, "").replace(/\.js$/, ""));
  await build({
    absWorkingDir: pkg,
    entryPoints: [...new Set(sources)],
    outdir: "dist",
    outbase: "src",
    bundle: true,
    format: "esm",
    platform: "neutral",
    target: "es2022",
    // Dependencies, the other Bisque packages included, stay imports.
    packages: "external",
    jsx: "automatic",
    sourcemap: true,
    logLevel: "warning",
  });
  for (const name of commands) {
    const file = join(dist, `${name}.js`);
    const body = readFileSync(file, "utf8").replace(/^#!.*\n/, "");
    writeFileSync(file, `#!/usr/bin/env node\n${body}`);
  }
  console.log(`built ${m.name}`);
}
rmSync(typesDir, { recursive: true, force: true });
