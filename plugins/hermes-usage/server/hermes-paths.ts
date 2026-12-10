import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import type { UsageScope } from "@getpaseo/plugin/server/usage";

const GOOGLE_KEY_NAMES = new Set(["GOOGLE_API_KEY", "GEMINI_API_KEY"]);

function normalizePath(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/**
 * `scope.env` is the session's own environment; `scope.launch.env` is what the resolved Hermes
 * launch carries, which is where a wrapper sets HERMES_HOME. Both belong to the scope, so either
 * one wins over the daemon's ambient environment.
 */
function readScopeValue(scope: UsageScope | undefined, name: string): string | null {
  if (!scope) return null;
  const candidates: Array<Record<string, string> | undefined> = [];
  if ("env" in scope) candidates.push(scope.env);
  candidates.push(scope.launch?.env);
  for (const source of candidates) {
    const value = normalizePath(source?.[name]);
    if (value) return value;
  }
  return null;
}

export function resolveHermesHome(
  scope?: UsageScope,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const fromScope = readScopeValue(scope, "HERMES_HOME");
  if (fromScope) return fromScope;
  const fromProcess = normalizePath(env.HERMES_HOME);
  if (fromProcess) return fromProcess;
  const localAppData = normalizePath(env.LOCALAPPDATA);
  if (localAppData) {
    const windowsHome = join(localAppData, "hermes");
    if (existsSync(windowsHome)) return windowsHome;
  }
  return join(homedir(), ".hermes");
}

export function resolveStateDbPath(hermesHome: string): string {
  return join(hermesHome, "state.db");
}

export function resolveEnvPath(hermesHome: string): string {
  return join(hermesHome, ".env");
}

/** The POSIX home Hermes reads its XDG credentials from; scope and env can redirect it. */
export function resolveHomeDir(
  scope?: UsageScope,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return readScopeValue(scope, "HOME") ?? normalizePath(env.HOME) ?? homedir();
}

/** Hermes keeps its Google logins under `credentials/`; the XDG layout is the POSIX fallback. */
export async function resolveGoogleAccountsPath(
  hermesHome: string,
  homeDir: string = homedir(),
): Promise<string | null> {
  const primary = join(hermesHome, "credentials", "google_accounts.json");
  if (existsSync(primary)) return primary;
  const credentialsRoot = join(homeDir, ".config", "hermes", "credentials");
  let entries: string[];
  try {
    entries = await readdir(credentialsRoot);
  } catch {
    return null;
  }
  for (const entry of entries) {
    const candidate = join(credentialsRoot, entry, "google_accounts.json");
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function unquoteAssignments(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2) {
    const first = value[0];
    if ((first === '"' || first === "'") && value.endsWith(first)) return value.slice(1, -1).trim();
  }
  return value;
}

/**
 * Returns only whether an API key is configured. The value is never returned, kept, or logged:
 * plugin output reaches the Agent Usage panel, which is not a secret store.
 */
export async function hasGoogleApiKey(hermesHome: string): Promise<boolean> {
  return hasEnvKeys(resolveEnvPath(hermesHome));
}

export async function hasEnvKeys(envPath: string, names: Set<string> = GOOGLE_KEY_NAMES): Promise<boolean> {
  let text: string;
  try {
    text = await readFile(envPath, "utf8");
  } catch {
    return false;
  }
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    const name = match?.[1];
    if (!name || !names.has(name.toUpperCase())) continue;
    if (unquoteAssignments(match?.[2] ?? "").length > 0) return true;
  }
  return false;
}

/**
 * Only `.exe` is probed on Windows: `execFile` refuses `.cmd`/`.bat` without a shell, so
 * reporting one would be a launch that can never succeed.
 */
function findOnPath(name: string, env: NodeJS.ProcessEnv): string | null {
  const directories = (env.PATH ?? "").split(delimiter).filter((dir) => dir.trim().length > 0);
  const extensions = process.platform === "win32" ? [".exe"] : [""];
  for (const directory of directories) {
    for (const extension of extensions) {
      const candidate = join(directory, `${name}${extension}`);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

export function resolveHermesBinary(
  hermesHome: string,
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = homedir(),
): string | null {
  const installed = [
    join(hermesHome, "bin", "hermes.exe"),
    join(hermesHome, "hermes-agent", ".venv", "Scripts", "hermes.exe"),
    join(hermesHome, "hermes-agent", "venv", "Scripts", "hermes.exe"),
    join(homeDir, ".local", "bin", "hermes.exe"),
  ];
  for (const candidate of installed) {
    if (existsSync(candidate)) return candidate;
  }
  return findOnPath("hermes", env);
}
