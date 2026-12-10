import { readFile } from "node:fs/promises";
import { z } from "zod";
import {
  hashAccountKey,
  toneFromUsedPct,
  unavailable,
  windowFromUsedPct,
  type UsageAccount,
  type UsageBalance,
  type UsageDetail,
  type UsageReport,
  type UsageScope,
  type UsageWindow,
} from "@getpaseo/plugin/server/usage";
import { googleAccountInputSchema, type GoogleAccountInput } from "../shared/input.ts";
import {
  fetchOfficialHermesUsage,
  type HermesCliDeps,
  type OfficialUsage,
} from "./hermes-cli-usage.ts";
import {
  hasGoogleApiKey,
  resolveEnvPath,
  resolveGoogleAccountsPath,
  resolveHermesHome,
  resolveHomeDir,
  resolveStateDbPath,
} from "./hermes-paths.ts";
import {
  GEMINI_API_KEY_PROVIDERS,
  GOOGLE_AI_ULTRA_PROVIDERS,
  readLocalTokenStats,
  type LocalTokenStats,
} from "./state-db.ts";

/** Hermes re-mints the Google OAuth grant on a fixed 7-day cycle. */
const GRANT_DURATION_S = 604800;

const QUOTA_NOTE =
  "Google 暂未开放 AI Ultra 第三方月度池剩余额度 API（触顶返回 429）；此处展示 7 天授权进度与本地 30 天消耗";

/**
 * The login store Hermes' `google` plugin writes (`account_store.py` layout). Only the non-secret
 * fields are declared, and zod strips every other key while parsing — that is what keeps
 * `access_token`, `refresh_token`, and `dpop_jwk_private` out of return values and logs.
 */
const accountsFileSchema = z.object({
  schema_version: z.unknown().optional(),
  active_sub: z.unknown().optional(),
  accounts: z
    .record(
      z.string(),
      z.object({
        sub: z.unknown().optional(),
        email: z.unknown().optional(),
        expires_at: z.unknown().optional(),
        refresh_token_expires_at: z.unknown().optional(),
        storage_backend: z.unknown().optional(),
      }),
    )
    .optional(),
});

export interface GoogleAccountRecord {
  sub: string;
  email: string | null;
  /** Epoch seconds; null when Hermes did not record it, which means "not judged as expired". */
  grantExpiresAt: number | null;
  storageBackend: string;
}

export interface GoogleAccountStore {
  activeSub: string | null;
  accounts: GoogleAccountRecord[];
}

export interface GoogleUsageDeps {
  nowMs?: number;
  cli?: HermesCliDeps;
  tryOfficialUsage?: (
    hermesHome: string,
    provider: string,
    deps?: HermesCliDeps,
  ) => Promise<OfficialUsage | null>;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Accepts epoch seconds, epoch milliseconds, or an ISO timestamp; rejects anything else. */
function asEpochSeconds(value: unknown): number | null {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return null;
    return value > 1e11 ? Math.floor(value / 1000) : Math.floor(value);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric) && numeric > 0) return asEpochSeconds(numeric);
    const parsed = Date.parse(trimmed);
    return Number.isNaN(parsed) ? null : Math.floor(parsed / 1000);
  }
  return null;
}

/** Keychain-backed stores report a secret-service name; anything else is the JSON file itself. */
function storageLabel(backend: string | null): string {
  if (!backend) return "file";
  const text = backend.toLowerCase();
  if (text.includes("keychain") || text.includes("keyring") || text.includes("secret")) {
    return "keychain";
  }
  return text.includes("file") ? "file" : backend;
}

function clampPct(value: number): number {
  return Math.min(100, Math.max(0, value));
}

function formatCount(value: number): string {
  return value.toLocaleString("en-US");
}

/**
 * Reads the login store Hermes' `google` plugin maintains (`account_store.py` layout). Credential
 * material is discarded while parsing, so no token can reach a return value.
 */
export async function readGoogleAccounts(storePath: string): Promise<GoogleAccountStore | null> {
  let text: string;
  try {
    text = await readFile(storePath, "utf8");
  } catch {
    return null;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = accountsFileSchema.safeParse(raw);
  if (!parsed.success) return null;
  const activeSub = asString(parsed.data.active_sub);
  const records: GoogleAccountRecord[] = [];
  for (const [mapKey, entry] of Object.entries(parsed.data.accounts ?? {})) {
    const sub = asString(entry.sub) ?? (mapKey.trim() || null);
    if (!sub) continue;
    records.push({
      sub,
      email: asString(entry.email),
      grantExpiresAt: asEpochSeconds(entry.refresh_token_expires_at),
      storageBackend: storageLabel(asString(entry.storage_backend)),
    });
  }
  // The active login leads so its card is the one Paseo shows by default.
  records.sort((left, right) => {
    if (!activeSub) return left.sub.localeCompare(right.sub);
    if (left.sub === activeSub) return -1;
    if (right.sub === activeSub) return 1;
    return left.sub.localeCompare(right.sub);
  });
  return { activeSub, accounts: records };
}

function tokensBreakdown(stats: LocalTokenStats): string {
  const cached = stats.cacheReadTokens + stats.cacheWriteTokens;
  return `Input ${formatCount(stats.inputTokens)} · Cached ${formatCount(cached)} · Output ${formatCount(
    stats.outputTokens,
  )} · Reasoning ${formatCount(stats.reasoningTokens)} · ${formatCount(stats.apiCalls)} calls`;
}

function localBalance(id: string, label: string, stats: LocalTokenStats | null): UsageBalance {
  return { id, label, used: stats?.totalTokens ?? 0, unit: "tokens", tone: "ok" };
}

function matchesHermes(scope: UsageScope): boolean {
  return scope.kind !== "session" || scope.provider === "hermes";
}

export async function discoverGoogleAiUltra(scope: UsageScope): Promise<UsageAccount[]> {
  if (!matchesHermes(scope)) return [];
  const hermesHome = resolveHermesHome(scope);
  const dbPath = resolveStateDbPath(hermesHome);
  const storePath = await resolveGoogleAccountsPath(hermesHome, resolveHomeDir(scope));
  if (storePath) {
    const store = await readGoogleAccounts(storePath);
    const accounts = store?.accounts ?? [];
    if (accounts.length > 0) {
      return accounts.map((account): UsageAccount => {
        const input: GoogleAccountInput = {
          kind: "oauth",
          storePath,
          sub: account.sub,
          dbPath,
          hermesHome,
        };
        return {
          key: hashAccountKey(`hermes:google-ai-ultra:${account.sub}`),
          label: account.email ?? "Google AI Ultra",
          harness: "Hermes",
          provider: "hermes",
          input,
        };
      });
    }
  }
  if (await hasGoogleApiKey(hermesHome)) {
    const input: GoogleAccountInput = {
      kind: "api_key",
      envPath: resolveEnvPath(hermesHome),
      dbPath,
      hermesHome,
    };
    return [
      {
        key: "hermes-gemini-api-key",
        label: "Gemini API Key",
        harness: "Hermes",
        provider: "hermes",
        input,
      },
    ];
  }
  return [];
}

async function fetchApiKeyQuota(
  input: Extract<GoogleAccountInput, { kind: "api_key" }>,
  nowMs: number,
): Promise<UsageReport> {
  const stats = readLocalTokenStats(input.dbPath, GEMINI_API_KEY_PROVIDERS, {
    now: () => nowMs,
  });
  const totalTokens = stats?.totalTokens ?? 0;
  if (totalTokens <= 0) {
    return unavailable({
      kind: "no_quota",
      detail:
        "Hermes 当前使用 Gemini API Key（按量计费，无订阅额度）；改用 Google AI Ultra 请运行 hermes auth add google-ai-ultra。",
    });
  }
  const details: UsageDetail[] = [
    { id: "account", label: "Account", value: "Gemini API Key (.env)" },
  ];
  if (stats) details.push({ id: "tokens_breakdown", label: "Tokens", value: tokensBreakdown(stats) });
  details.push({
    id: "quota_note",
    label: "Billing",
    value: "Pay-as-you-go API key (no subscription quota)",
  });
  return {
    status: "available",
    planLabel: "Gemini API Key",
    windows: [],
    balances: [localBalance("gemini_api_30d_tokens", "30d Local Tokens", stats)],
    details,
  };
}

export async function fetchGoogleAiUltra(
  rawInput: unknown,
  deps: GoogleUsageDeps = {},
): Promise<UsageReport> {
  const parsed = googleAccountInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return unavailable({
      kind: "no_quota",
      detail: "Google 账号定位信息已失效，请重新发现账号。",
    });
  }
  const input = parsed.data;
  const nowMs = deps.nowMs ?? Date.now();
  if (input.kind === "api_key") return fetchApiKeyQuota(input, nowMs);

  // Re-read on every refresh, and never write: rotating the grant is Hermes' job, not ours.
  const store = await readGoogleAccounts(input.storePath);
  const record = store?.accounts.find((account) => account.sub === input.sub);
  if (!store || !record) {
    throw new Error(
      `Hermes Google account "${input.sub}" is no longer present in ${input.storePath}`,
    );
  }

  const tryOfficial = deps.tryOfficialUsage ?? fetchOfficialHermesUsage;
  const official = await tryOfficial(input.hermesHome, "google-ai-ultra", deps.cli).catch(
    () => null,
  );
  const officialWindows = official?.windows ?? [];

  const grantExpiresAt = record.grantExpiresAt;
  if (grantExpiresAt !== null && grantExpiresAt * 1000 <= nowMs) {
    return unavailable({
      kind: "expired",
      expiresAt: new Date(grantExpiresAt * 1000).toISOString(),
      refreshedBy: "hermes",
    });
  }

  const windows: UsageWindow[] = [...officialWindows];
  if (grantExpiresAt !== null) {
    const remainingS = grantExpiresAt - Math.floor(nowMs / 1000);
    const elapsedPct = clampPct(((GRANT_DURATION_S - remainingS) / GRANT_DURATION_S) * 100);
    windows.push(
      windowFromUsedPct({
        id: "google_ai_ultra_grant_7d",
        label: "OAuth 7-day grant",
        shortLabel: "7d auth",
        summary: officialWindows.length === 0,
        utilizationPct: elapsedPct,
        durationSeconds: GRANT_DURATION_S,
        resetsAt: new Date(grantExpiresAt * 1000).toISOString(),
        tone: toneFromUsedPct(elapsedPct),
      }),
    );
  }

  const stats = readLocalTokenStats(input.dbPath, GOOGLE_AI_ULTRA_PROVIDERS, {
    now: () => nowMs,
  });

  const details: UsageDetail[] = [
    { id: "account", label: "Account", value: record.email ?? record.sub },
  ];
  if (stats) details.push({ id: "tokens_breakdown", label: "Tokens", value: tokensBreakdown(stats) });
  details.push({ id: "storage", label: "Credential store", value: record.storageBackend });
  if (officialWindows.length === 0) {
    details.push({ id: "quota_status", label: "Official quota", value: QUOTA_NOTE });
  } else {
    const source = official?.plan ?? official?.title ?? "hermes usage --json";
    details.push({
      id: "quota_status",
      label: "Official quota",
      value: `官方额度窗口来自 Hermes（${source}）；月度池剩余仍以 Hermes 返回为准`,
    });
  }

  return {
    status: "available",
    planLabel: "Google AI Ultra",
    windows,
    balances: [localBalance("google_ai_ultra_30d_tokens", "30d Local Tokens", stats)],
    details,
  };
}
