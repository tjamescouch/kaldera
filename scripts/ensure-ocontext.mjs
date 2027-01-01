/**
 * Ensure the ocontext Python engine is present.
 * ocontext is not an npm package (no package.json), so Kaldera clones it
 * into vendor/ocontext. The engine itself is never modified.
 */
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const OCONTEXT_REPO = "https://github.com/tjamescouch/ocontext.git";
/** Pin the revision studied for this adapter. */
const OCONTEXT_REV = "4b8b7e89194ad61714dd15f98144042930f3aadc";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dest = join(root, "vendor", "ocontext");
const engine = join(dest, "ocontext", "engine.py");

if (existsSync(engine)) {
  process.exit(0);
}

mkdirSync(join(root, "vendor"), { recursive: true });
const clone = spawnSync("git", ["clone", OCONTEXT_REPO, dest], { stdio: "inherit" });
if (clone.status !== 0) {
  console.error("Failed to clone tjamescouch/ocontext into vendor/ocontext");
  process.exit(clone.status ?? 1);
}
const checkout = spawnSync("git", ["-C", dest, "checkout", "--detach", OCONTEXT_REV], { stdio: "inherit" });
if (checkout.status !== 0 || !existsSync(engine)) {
  console.error(`Failed to check out ocontext ${OCONTEXT_REV}`);
  process.exit(checkout.status ?? 1);
}
