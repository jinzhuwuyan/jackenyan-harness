import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  toneFromUsedPct,
  unavailable,
  windowFromUsedPct,
  type UsageAccount,
  type UsageDetail,
  type UsageReport,
  type UsageScope,
  type UsageWindow,
} from "@getpaseo/plugin/server/usage";
import { cliUsageInputSchema } from "../shared/input.ts";
import {
  hasGoogleApiKey,
  resolveGoogleAccountsPath,
  resolveHermesBinary,
  resolveHermesHome,
  resolveHomeDir,
} from "./hermes-paths.ts";

const CLI_TIMEOUT_MS = 5000;
const CLI_MAX_BUFFER = 2 * 1024 * 1024;
const MAX_DETAILS = 8;

/** Providers whose quota is already covered by the `hermes-google-ai-ultra` card. */
const GOOGLE_PROVIDERS = new Set(["google", "google-ai-ultra", "gemini", "solstice"]);

const ENV_PROVIDER_NAMES = ["HERMES_PROVIDER", "DEFAULT_PROVIDER", "LLM_PROVIDER"];
const CONFIG_PROVIDER_NAMES = ["default_provider", "llm_provider", "provider"];

const CliWindowSchema = z.object({
  label: z.string().min(1),
  used_percent: z.number().finite().nullish(),
  resets_at: z.union([z.string(), z.number().finite()]).nullish(),
  detail: z.string().nullish(),
});

const HermesUsageJsonSchema = z.object({
  provider: z.string().nullish(),
  title: z.string().nullish(),
  plan: z.string().nullish(),
  fetched_at: z.string().nullish(),
  windows: z.array(CliWindowSchema).nullish(),
  details: z.record(z.string(), z.union([z.string(), z.number().finite(), z.boolean()])).nullish(),
  unavailable_reason: z.string().nullish(),
});

export type HermesCliUsage = z.infer<typeof HermesUsageJsonSchema>;
type HermesCliWindow = z.infer<typeof CliWindowSchema>;

export interface OfficialUsage {
  windows: UsageWindow[];
  plan: string | null;
  title: string | null;
  fetchedAt: string | null;
  unavailableReason: string | null;
}

export interface HermesCliDeps {
  binary?: string | null;
  timeoutMs?: number;
}

function slug(value: string): string {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned || "window";
}

function clampPct(value: number): number {
  return Math.min(100, Math.max(0, value));
}

function toIso(value: string | number | null | undefined): string | null {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return null;
    return new Date(value > 1e11 ? value : value * 1000).toISOString();
  }
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  // Some Hermes builds print an epoch here instead of an RFC 3339 timestamp.
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return toIso(Number(trimmed));
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

/** Compact badge text for a window whose label already names its period. */
function shortLabelOf(label: string): string | undefined {
  const text = label.toLowerCase();
  if (/\b5[\s._-]*h/.test(text) || text.includes("five hour")) return "5h";
  if (/\b1[\s._-]*d\b/.test(text) || text.includes("daily") || /\b24[\s._-]*h/.test(text)) return "1d";
  if (text.includes("week")) return "wk";
  if (text.includes("month")) return "mo";
  return undefined;
}

export function mapCliWindows(windows: readonly HermesCliWindow[]): UsageWindow[] {
  return windows.map((entry, index) => {
    const used = typeof entry.used_percent === "number" ? clampPct(entry.used_percent) : null;
    return windowFromUsedPct({
      id: `hermes_cli_${index}_${slug(entry.label)}`,
      label: entry.label,
      shortLabel: shortLabelOf(entry.label),
      summary: true,
      utilizationPct: used,
      resetsAt: toIso(entry.resets_at),
      tone: toneFromUsedPct(used),
    });
  });
}

function runBinary(binary: string, args: string[], hermesHome: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      binary,
      args,
      {
        env: { ...process.env, HERMES_HOME: hermesHome },
        timeout: timeoutMs,
        maxBuffer: CLI_MAX_BUFFER,
        windowsHide: true,
      },
      (error, stdout) => {
        resolve(error ? "" : stdout);
      },
    );
  });
}

/** The CLI can print update banners before the payload, so take the outermost JSON object. */
function extractJsonObject(text: string): unknown | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(trimmed.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * `hermes usage [--provider <p>] --json`. Any failure — missing binary, non-zero exit, timeout,
 * unreadable output — yields null: Hermes has no meter for every plan and that is not an error.
 */
export async function tryHermesCliUsage(
  hermesHome: string,
  provider?: string,
  deps: HermesCliDeps = {},
): Promise<HermesCliUsage | null> {
  const binary = deps.binary === undefined ? resolveHermesBinary(hermesHome) : deps.binary;
  if (!binary) return null;
  const args = ["usage", ...(provider ? ["--provider", provider] : []), "--json"];
  const stdout = await runBinary(binary, args, hermesHome, deps.timeoutMs ?? CLI_TIMEOUT_MS);
  const payload = extractJsonObject(stdout);
  if (payload === null) return null;
  const parsed = HermesUsageJsonSchema.safeParse(payload);
  return parsed.success ? parsed.data : null;
}

/**
 * Adapter used by the Google AI Ultra card: once Google opens the third-party meter, Hermes starts
 * returning windows here and they surface without changing that module.
 */
export async function fetchOfficialHermesUsage(
  hermesHome: string,
  providerOverride?: string,
  deps: HermesCliDeps = {},
): Promise<OfficialUsage | null> {
  return officialFromCli(await tryHermesCliUsage(hermesHome, providerOverride, deps));
}

export function officialFromCli(payload: HermesCliUsage | null): OfficialUsage | null {
  if (!payload) return null;
  return {
    windows: mapCliWindows(payload.windows ?? []),
    plan: payload.plan ?? null,
    title: payload.title ?? null,
    fetchedAt: toIso(payload.fetched_at ?? undefined),
    unavailableReason: payload.unavailable_reason ?? null,
  };
}

function cliDetails(payload: HermesCliUsage): UsageDetail[] {
  const details: UsageDetail[] = [];
  if (payload.provider) {
    details.push({ id: "provider", label: "Provider", value: payload.provider });
  }
  for (const [key, value] of Object.entries(payload.details ?? {})) {
    if (details.length >= MAX_DETAILS) break;
    details.push({ id: `cli_${slug(key)}`, label: key, value: String(value) });
  }
  for (const entry of payload.windows ?? []) {
    if (!entry.detail) continue;
    if (details.length >= MAX_DETAILS) break;
    details.push({ id: `window_${slug(entry.label)}`, label: entry.label, value: entry.detail });
  }
  return details;
}

function pickAssignment(text: string, names: readonly string[]): string | null {
  const pattern = new RegExp(`^\\s*(?:export\\s+)?(?:${names.join("|")})\\s*[:=]\\s*(.+?)\\s*$`);
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(pattern);
    const value = match?.[1]?.replace(/^["']|["']$/g, "").trim();
    if (value && !value.startsWith("#")) return value;
  }
  return null;
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

export async function readDefaultProvider(hermesHome: string): Promise<string | null> {
  const fromEnv = await readText(join(hermesHome, ".env"));
  const envProvider = fromEnv ? pickAssignment(fromEnv, ENV_PROVIDER_NAMES) : null;
  if (envProvider) return envProvider;
  for (const name of ["config.yaml", "config.yml"]) {
    const text = await readText(join(hermesHome, name));
    const provider = text ? pickAssignment(text, CONFIG_PROVIDER_NAMES) : null;
    if (provider) return provider;
  }
  return null;
}

/** True when the `hermes-google-ai-ultra` card already has something to show for this home. */
async function hasGoogleCredentials(hermesHome: string, homeDir: string): Promise<boolean> {
  if ((await resolveGoogleAccountsPath(hermesHome, homeDir)) !== null) return true;
  return hasGoogleApiKey(hermesHome);
}

export async function discoverHermesCliUsage(
  scope: UsageScope,
  deps: HermesCliDeps = {},
): Promise<UsageAccount[]> {
  if (scope.kind === "session" && scope.provider !== "hermes") return [];
  const hermesHome = resolveHermesHome(scope);
  const homeDir = resolveHomeDir(scope);
  const binary = deps.binary === undefined ? resolveHermesBinary(hermesHome, process.env, homeDir) : deps.binary;
  if (!binary) return [];
  const provider = await readDefaultProvider(hermesHome);
  if (provider) {
    if (GOOGLE_PROVIDERS.has(provider.toLowerCase())) return [];
  } else if (await hasGoogleCredentials(hermesHome, homeDir)) {
    return [];
  }
  return [
    {
      key: "hermes-cli",
      label: "Hermes",
      harness: "Hermes",
      provider: "hermes",
      input: { hermesHome },
    },
  ];
}

export async function fetchHermesCliUsage(
  rawInput: unknown,
  deps: HermesCliDeps = {},
): Promise<UsageReport> {
  const parsed = cliUsageInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return unavailable({ kind: "no_quota", detail: "Hermes usage 定位信息已失效，请重新发现账号。" });
  }
  const payload = await tryHermesCliUsage(parsed.data.hermesHome, undefined, deps);
  if (!payload) {
    return unavailable({
      kind: "no_quota",
      detail: "未找到可用的 hermes CLI，或 `hermes usage --json` 没有返回内容。",
    });
  }
  const windows = mapCliWindows(payload.windows ?? []);
  if (windows.length === 0) {
    return unavailable({
      kind: "no_quota",
      detail:
        payload.unavailable_reason ??
        `hermes usage 未报告 ${payload.provider ?? "当前 provider"} 的额度窗口。`,
    });
  }
  const planLabel = payload.plan ?? payload.title ?? payload.provider ?? "Hermes";
  const observedAt = payload.fetched_at ? toIso(payload.fetched_at) : null;
  const details = cliDetails(payload);
  return {
    status: "available",
    planLabel,
    ...(observedAt ? { observedAt } : {}),
    windows,
    ...(details.length > 0 ? { details } : {}),
  };
}
