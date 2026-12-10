// Import this before any plugin module. The store reads PASEO_HOME when it loads, so each
// suite imports plugin modules dynamically, after this file has set it.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/** The plugin folder (the parent of tests/). */
export const root = path.resolve(import.meta.dir, "..");

/** A fresh Paseo home for this run, removed when the process exits. */
export const home = mkdtempSync(path.join(tmpdir(), "project-memory-test-"));
process.env.PASEO_HOME = home;
process.on("exit", () => rmSync(home, { recursive: true, force: true }));

/** Stops a suite that would write outside its temp home. */
export function checkDataRoot(dataRoot: string): void {
  if (!dataRoot.startsWith(home + path.sep)) throw new Error(`wrong DATA_ROOT ${dataRoot}`);
}
