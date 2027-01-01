/**
 * Locate the ocontext Python package and Kaldera's ocontext data directory.
 * ocontext itself is never modified; this only finds it on disk.
 */

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));

function walkForPackageRoot(start: string): string | null {
  let dir = start;
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, "package.json")) && existsSync(join(dir, "src"))) return dir;
    if (existsSync(join(dir, "package.json")) && existsSync(join(dir, "dist"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** Directory that contains the `ocontext/` Python package (engine.py). */
export function resolveOcontextRoot(): string {
  const env = process.env.OCONTEXT_ROOT?.trim();
  if (env && existsSync(join(env, "ocontext", "engine.py"))) return env;

  const pkgRoot = walkForPackageRoot(HERE) ?? process.cwd();
  const candidates = [
    join(pkgRoot, "node_modules", "ocontext"),
    join(process.cwd(), "node_modules", "ocontext"),
    join(pkgRoot, "vendor", "ocontext"),
  ];
  for (const c of candidates) {
    if (existsSync(join(c, "ocontext", "engine.py"))) return c;
  }
  throw new Error(
    "ocontext package not found. Run npm install (clones tjamescouch/ocontext into vendor/ocontext), or set OCONTEXT_ROOT.",
  );
}

/** Path to the Kaldera bridge script (src in dev, dist after build). */
export function resolveBridgePath(): string {
  const candidates = [
    join(HERE, "bridge.py"),
    join(HERE, "..", "..", "src", "memory", "ocontext", "bridge.py"),
    join(process.cwd(), "src", "memory", "ocontext", "bridge.py"),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  throw new Error("ocontext bridge.py not found");
}

/** Local plaintext store under ~/.kaldera/, never ~/.ocontext. */
export function defaultOcontextDir(): string {
  return process.env.KALDERA_OCONTEXT_DIR?.trim()
    || join(process.env.HOME || homedir(), ".kaldera", "ocontext");
}

/** ocontext namespaces must match its identifier rules. */
export function sanitizeNamespace(raw: string | undefined): string {
  const s = (raw || "default").trim();
  if (/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(s) && !s.includes("..")) return s;
  return "default";
}
