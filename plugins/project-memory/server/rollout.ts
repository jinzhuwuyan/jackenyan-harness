import { readFileSync } from "node:fs";
import path from "node:path";
import { DATA_ROOT } from "./store";

/**
 * Optional local limits for a staged rollout, read once when the plugin starts:
 * `<data folder>/rollout.json` with `projectKeys` and `cwdPrefixes` (each a list, or null for
 * no limit). Without the file the plugin works in every project. After editing it, run
 * `paseo plugin reload project-memory`.
 */
interface Rollout {
  projectKeys: readonly string[] | null;
  cwdPrefixes: readonly string[] | null;
}

const ROLLOUT_FILE = path.join(DATA_ROOT, "rollout.json");

function stringList(value: unknown): readonly string[] | null {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error("expected a list of strings or null");
  }
  return value;
}

function readRollout(): Rollout {
  let source: string;
  try {
    source = readFileSync(ROLLOUT_FILE, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { projectKeys: null, cwdPrefixes: null };
    throw error;
  }
  try {
    const parsed = JSON.parse(source) as Record<string, unknown>;
    return { projectKeys: stringList(parsed.projectKeys), cwdPrefixes: stringList(parsed.cwdPrefixes) };
  } catch (error) {
    // A broken file shouldn't quietly turn the plugin on everywhere.
    console.error(`[project-memory] ${ROLLOUT_FILE} is invalid, so no project gets memory`, error);
    return { projectKeys: [], cwdPrefixes: [] };
  }
}

const rollout = readRollout();

/** Cheap pre-check before any daemon lookup. */
export function cwdAllowed(cwd: string): boolean {
  const prefixes = rollout.cwdPrefixes;
  if (prefixes === null) return true;
  return prefixes.some((prefix) => cwd === prefix || cwd.startsWith(`${prefix}/`));
}

export function hookEnabledFor(projectKey: string): boolean {
  return rollout.projectKeys === null || rollout.projectKeys.includes(projectKey);
}
