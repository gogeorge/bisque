import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Packs every built package into out/, for hosts that vendor Bisque as
 * tarballs (Canon's scripts/vendor-bisque.mjs runs `pnpm run pack` and copies
 * out/*.tgz). `pnpm pack` applies each package's publishConfig and rewrites
 * `workspace:*` to real versions. Run after scripts/build-packages.ts.
 */
const root = fileURLToPath(new URL("..", import.meta.url));
const packagesDir = join(root, "packages");
const out = join(root, "out");
const { packageManager } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { packageManager: string };

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const dir of readdirSync(packagesDir)) {
  execFileSync("npx", ["-y", packageManager, "pack", "--pack-destination", out], { cwd: join(packagesDir, dir), stdio: ["ignore", "ignore", "inherit"] });
}
console.log(`✓ packed ${readdirSync(out).length} packages to ${relative(process.cwd(), out) || "."}/`);
