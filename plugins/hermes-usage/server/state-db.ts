import { existsSync } from "node:fs";

export const LOOKBACK_SECONDS = 30 * 86400;

/** Names Hermes has used for the AI Ultra subscription when writing usage rows. */
export const GOOGLE_AI_ULTRA_PROVIDERS = [
  "google-ai-ultra",
  "google-account",
  "solstice",
  "solstice-oauth",
] as const;

export const GEMINI_API_KEY_PROVIDERS = ["gemini", "google"] as const;

export interface LocalTokenStats {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  apiCalls: number;
  totalTokens: number;
}

export interface StateDbDeps {
  now?: () => number;
  sqlite?: SqliteModule | null;
}

interface Statement {
  all(...params: unknown[]): unknown[];
}

interface Database {
  prepare(sql: string): Statement;
  close(): void;
}

export interface SqliteModule {
  DatabaseSync: new (path: string, options: { readOnly: boolean }) => Database;
}

function builtinSqlite(): SqliteModule | null {
  try {
    const loaded = process.getBuiltinModule?.("node:sqlite") as SqliteModule | undefined;
    return typeof loaded?.DatabaseSync === "function" ? loaded : null;
  } catch {
    return null;
  }
}

function summarySql(providerCount: number): string {
  const placeholders = Array.from({ length: providerCount }, () => "?").join(", ");
  return `
    SELECT
      COALESCE(SUM(u.input_tokens), 0) AS input_tokens,
      COALESCE(SUM(u.output_tokens), 0) AS output_tokens,
      COALESCE(SUM(u.cache_read_tokens), 0) AS cache_read_tokens,
      COALESCE(SUM(u.cache_write_tokens), 0) AS cache_write_tokens,
      COALESCE(SUM(u.reasoning_tokens), 0) AS reasoning_tokens,
      COALESCE(SUM(u.api_call_count), 0) AS api_calls
    FROM session_model_usage u
    JOIN sessions s ON s.id = u.session_id
    WHERE COALESCE(u.last_seen, s.started_at) >= ?
      AND LOWER(u.billing_provider) IN (${placeholders})
  `;
}

function toCount(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, Math.round(value));
  if (typeof value === "bigint") return Number(value);
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.round(parsed)) : 0;
}

/**
 * Read-only roll-up of Hermes' own usage ledger. Every failure mode — no database, an older
 * schema without the usage tables, a locked file, an unavailable `node:sqlite` — returns null so
 * the caller can still render the account without local numbers.
 */
export function readLocalTokenStats(
  dbPath: string,
  providers: readonly string[],
  deps: StateDbDeps = {},
): LocalTokenStats | null {
  if (providers.length === 0 || !existsSync(dbPath)) return null;
  const sqlite = deps.sqlite === undefined ? builtinSqlite() : deps.sqlite;
  if (!sqlite) return null;
  const cutoffEpochSec = (deps.now?.() ?? Date.now()) / 1000 - LOOKBACK_SECONDS;
  let db: Database | undefined;
  try {
    db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    const [row] = db.prepare(summarySql(providers.length)).all(cutoffEpochSec, ...providers);
    if (!row || typeof row !== "object") return null;
    const values = row as Record<string, unknown>;
    const inputTokens = toCount(values.input_tokens);
    const outputTokens = toCount(values.output_tokens);
    const cacheReadTokens = toCount(values.cache_read_tokens);
    const cacheWriteTokens = toCount(values.cache_write_tokens);
    const reasoningTokens = toCount(values.reasoning_tokens);
    return {
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      reasoningTokens,
      apiCalls: toCount(values.api_calls),
      totalTokens:
        inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens + reasoningTokens,
    };
  } catch {
    return null;
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // Already closed by the driver; nothing left to release.
      }
    }
  }
}
