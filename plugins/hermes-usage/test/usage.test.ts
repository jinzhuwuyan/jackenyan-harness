import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import {
  discoverGoogleAiUltra,
  fetchGoogleAiUltra,
  readGoogleAccounts,
} from "../server/google-ai-ultra.ts";
import { resolveHermesHome } from "../server/hermes-paths.ts";
import {
  discoverHermesCliUsage,
  fetchHermesCliUsage,
  mapCliWindows,
  officialFromCli,
  tryHermesCliUsage,
} from "../server/hermes-cli-usage.ts";
import { readLocalTokenStats } from "../server/state-db.ts";
import { cliUsageInputSchema, googleAccountInputSchema } from "../shared/input.ts";
import type {
  UsageProblem,
  UsageReport,
  UsageScope,
  UsageWindow,
} from "@getpaseo/plugin/server/usage";

const GRANT_SECONDS = 604800;
/** 2026-12-10T00:00:00Z. Seeded timestamps stay relative to it, so results never drift. */
const NOW_SEC = 1_796_860_800;
const NOW_MS = NOW_SEC * 1000;

const SECRET_MARKERS = [
  "SECRET-ACCESS-TOKEN",
  "SECRET-REFRESH-TOKEN",
  "SECRET-DPOP-JWK",
  "SECRET-GEMINI-KEY",
];
const SECRET_FIELDS = ["access_token", "refresh_token", "dpop_jwk"];

const tempDirs: string[] = [];

after(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "hermes-usage-"));
  tempDirs.push(dir);
  return dir;
}

/** HOME is pinned to the fixture so discovery can never reach the real user profile. */
function hermesScope(home: string, provider = "hermes"): UsageScope {
  return { kind: "session", provider, env: { HERMES_HOME: home, HOME: home } };
}

interface SeedAccount {
  sub: string;
  email?: string | null;
  grantExpiresAt?: number | null;
  storageBackend?: string | null;
}

/** Mirrors Hermes' `account_store.py` layout, including the credential fields that must be dropped. */
async function writeAccountsFile(
  home: string,
  activeSub: string | null,
  accounts: SeedAccount[],
): Promise<string> {
  const entries: Record<string, unknown> = {};
  for (const account of accounts) {
    entries[account.sub] = {
      sub: account.sub,
      email: account.email ?? null,
      expires_at: NOW_SEC + 3600,
      refresh_token_expires_at:
        account.grantExpiresAt === undefined ? NOW_SEC + GRANT_SECONDS : account.grantExpiresAt,
      storage_backend: account.storageBackend ?? "file",
      access_token: "SECRET-ACCESS-TOKEN",
      refresh_token: "SECRET-REFRESH-TOKEN",
      dpop_jwk_private: "SECRET-DPOP-JWK",
    };
  }
  const path = join(home, "credentials", "google_accounts.json");
  await mkdir(join(home, "credentials"), { recursive: true });
  await writeFile(path, JSON.stringify({ schema_version: 1, active_sub: activeSub, accounts: entries }), "utf8");
  return path;
}

interface UsageRow {
  session: string;
  provider: string;
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  reasoning?: number;
  calls?: number;
  /** Epoch seconds; null leaves `last_seen` unset so the session start is used instead. */
  lastSeen?: number | null;
}

function createStateDb(dbPath: string, sessions: Record<string, number>, rows: UsageRow[]): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        started_at REAL NOT NULL,
        updated_at REAL
      );
      CREATE TABLE session_model_usage (
        session_id TEXT NOT NULL,
        billing_provider TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        reasoning_tokens INTEGER NOT NULL DEFAULT 0,
        api_call_count INTEGER NOT NULL DEFAULT 0,
        last_seen REAL
      );
    `);
    const insertSession = db.prepare("INSERT INTO sessions (id, started_at) VALUES (?, ?)");
    for (const [id, startedAt] of Object.entries(sessions)) insertSession.run(id, startedAt);
    const insertUsage = db.prepare(
      `INSERT INTO session_model_usage
         (session_id, billing_provider, input_tokens, output_tokens, cache_read_tokens,
          cache_write_tokens, reasoning_tokens, api_call_count, last_seen)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const row of rows) {
      insertUsage.run(
        row.session,
        row.provider,
        row.input ?? 0,
        row.output ?? 0,
        row.cacheRead ?? 0,
        row.cacheWrite ?? 0,
        row.reasoning ?? 0,
        row.calls ?? 0,
        row.lastSeen === undefined ? null : row.lastSeen,
      );
    }
  } finally {
    db.close();
  }
}

type Available = Extract<UsageReport, { status: "available" }>;

function expectAvailable(report: UsageReport): Available {
  assert.equal(report.status, "available");
  if (report.status !== "available") throw new Error("expected an available usage report");
  return report;
}

function expectProblem<K extends UsageProblem["kind"]>(
  report: UsageReport,
  kind: K,
): Extract<UsageProblem, { kind: K }> {
  assert.equal(report.status, "unavailable");
  if (report.status !== "unavailable") throw new Error("expected an unavailable usage report");
  assert.equal(report.problem.kind, kind);
  return report.problem as Extract<UsageProblem, { kind: K }>;
}

function windowById(windows: UsageWindow[], id: string): UsageWindow {
  const found = windows.find((window) => window.id === id);
  assert.ok(found, `expected a window with id ${id}`);
  return found;
}

function balanceOf(report: Available, id: string) {
  const found = (report.balances ?? []).find((balance) => balance.id === id);
  assert.ok(found, `expected a balance with id ${id}`);
  return found;
}

function detailOf(report: Available, id: string) {
  const found = (report.details ?? []).find((detail) => detail.id === id);
  assert.ok(found, `expected a detail with id ${id}`);
  return found;
}

/** The one property the whole plugin rests on: nothing that leaves the server carries secrets. */
function assertNoCredentials(value: unknown): void {
  const serialized = JSON.stringify(value) ?? "";
  for (const marker of SECRET_MARKERS) {
    assert.ok(!serialized.includes(marker), `output leaked the value ${marker}`);
  }
  for (const field of SECRET_FIELDS) {
    assert.ok(!serialized.includes(field), `output exposed the ${field} field`);
  }
}

describe("google ai ultra discovery", () => {
  it("lists the active account first and hands back path locators only", async () => {
    const home = await makeHome();
    const storePath = await writeAccountsFile(home, "sub-active", [
      { sub: "sub-other", email: "other@example.com", grantExpiresAt: NOW_SEC + GRANT_SECONDS },
      { sub: "sub-active", email: "ultra-a@example.com", grantExpiresAt: NOW_SEC + 453_600 },
    ]);

    const accounts = await discoverGoogleAiUltra(hermesScope(home));
    assert.equal(accounts.length, 2);
    assert.deepEqual(
      accounts.map((account) => account.label),
      ["ultra-a@example.com", "other@example.com"],
    );
    assert.equal(accounts[0]?.provider, "hermes");
    assert.equal(accounts[0]?.harness, "Hermes");
    assert.notEqual(accounts[0]?.key, accounts[1]?.key);
    assert.match(accounts[0]?.key ?? "", /^[A-Za-z0-9._-]{1,128}$/);
    assert.ok(!accounts[0]?.key.includes("ultra-a@example.com"), "key must not be the raw account");

    for (const account of accounts) {
      const parsed = googleAccountInputSchema.safeParse(account.input);
      assert.equal(parsed.success, true);
      if (!parsed.success) continue;
      assert.deepEqual(Object.keys(parsed.data).sort(), [
        "dbPath",
        "hermesHome",
        "kind",
        "storePath",
        "sub",
      ]);
      assert.equal(parsed.data.kind, "oauth");
      assert.equal(parsed.data.hermesHome, home);
      assert.equal(parsed.data.dbPath, join(home, "state.db"));
      if (parsed.data.kind !== "oauth") continue;
      assert.equal(parsed.data.storePath, storePath);
      assert.ok(["sub-active", "sub-other"].includes(parsed.data.sub));
      assertNoCredentials(account.input);
    }

    // A strict schema is what stops a credential riding along into the next fetch().
    assert.equal(
      googleAccountInputSchema.safeParse({
        kind: "oauth",
        storePath,
        sub: "sub-active",
        dbPath: join(home, "state.db"),
        hermesHome: home,
        access_token: "SECRET-ACCESS-TOKEN",
      }).success,
      false,
    );
  });

  it("falls back to the Gemini API Key account when no OAuth login exists", async () => {
    const home = await makeHome();
    await writeFile(join(home, ".env"), `GOOGLE_API_KEY=SECRET-GEMINI-KEY\n`, "utf8");

    const accounts = await discoverGoogleAiUltra(hermesScope(home));
    assert.equal(accounts.length, 1);
    assert.equal(accounts[0]?.key, "hermes-gemini-api-key");
    assert.equal(accounts[0]?.label, "Gemini API Key");
    assert.deepEqual(accounts[0]?.input, {
      kind: "api_key",
      envPath: join(home, ".env"),
      dbPath: join(home, "state.db"),
      hermesHome: home,
    });
    assertNoCredentials(accounts[0]?.input);
  });

  it("ignores empty or commented keys, and only answers for Hermes scopes", async () => {
    const home = await makeHome();
    await writeFile(join(home, ".env"), 'GOOGLE_API_KEY=""\n# GEMINI_API_KEY=SECRET-GEMINI-KEY\n', "utf8");
    assert.deepEqual(await discoverGoogleAiUltra(hermesScope(home)), []);

    const withStore = await makeHome();
    await writeAccountsFile(withStore, null, [{ sub: "sub-a" }]);
    assert.deepEqual(await discoverGoogleAiUltra(hermesScope(withStore, "qwen-code")), []);

    // A global scope reaches the launch environment Paseo resolved for Hermes.
    const globalScope: UsageScope = {
      kind: "global",
      launch: { command: "hermes", args: ["acp"], env: { HERMES_HOME: withStore, HOME: withStore } },
    };
    const accounts = await discoverGoogleAiUltra(globalScope);
    assert.deepEqual(accounts.map((account) => account.label), ["Google AI Ultra"]);
    assert.equal(resolveHermesHome(globalScope), withStore);
  });
});

describe("google ai ultra fetch", () => {
  function oauthInput(home: string, storePath: string, sub = "sub-active") {
    return {
      kind: "oauth" as const,
      storePath,
      sub,
      dbPath: join(home, "state.db"),
      hermesHome: home,
    };
  }

  /** Nothing in these fixtures may shell out: another task can install a real hermes mid-run. */
  const offline = { cli: { binary: null } };

  it("shows the 7-day grant progress, the 30-day local tokens, and the missing meter note", async () => {
    const home = await makeHome();
    const storePath = await writeAccountsFile(home, "sub-active", [
      { sub: "sub-active", email: "ultra-a@example.com", grantExpiresAt: NOW_SEC + 151_200 },
    ]);
    createStateDb(
      join(home, "state.db"),
      { s_recent: NOW_SEC, s_old: NOW_SEC - 40 * 86_400 },
      [
        { session: "s_recent", provider: "google-ai-ultra", input: 1000, output: 400, cacheRead: 200, cacheWrite: 100, reasoning: 50, calls: 7, lastSeen: NOW_SEC },
        { session: "s_recent", provider: "SOLSTICE", input: 300, output: 100, calls: 2, lastSeen: null },
        { session: "s_recent", provider: "gemini", input: 9_999, lastSeen: NOW_SEC },
        { session: "s_old", provider: "google-account", input: 5_000, lastSeen: null },
      ],
    );

    const report = expectAvailable(
      await fetchGoogleAiUltra(oauthInput(home, storePath), { nowMs: NOW_MS, ...offline }),
    );
    assert.equal(report.planLabel, "Google AI Ultra");

    assert.equal(report.windows.length, 1);
    const grant = windowById(report.windows, "google_ai_ultra_grant_7d");
    assert.equal(grant.label, "OAuth 7-day grant");
    assert.equal(grant.shortLabel, "7d auth");
    assert.equal(grant.durationSeconds, GRANT_SECONDS);
    assert.equal(grant.usedPct, 75);
    assert.equal(grant.remainingPct, 25);
    assert.equal(grant.tone, "warning");
    assert.equal(grant.summary, true);
    assert.equal(grant.resetsAt, new Date((NOW_SEC + 151_200) * 1000).toISOString());

    // Only the two in-window subscription rows count: not gemini, not the 40-day-old one.
    assert.equal(balanceOf(report, "google_ai_ultra_30d_tokens").used, 2_150);
    assert.equal(balanceOf(report, "google_ai_ultra_30d_tokens").unit, "tokens");
    assert.equal(detailOf(report, "account").value, "ultra-a@example.com");
    assert.equal(detailOf(report, "storage").value, "file");
    assert.equal(
      detailOf(report, "tokens_breakdown").value,
      "Input 1,300 · Cached 300 · Output 500 · Reasoning 50 · 9 calls",
    );
    assert.match(detailOf(report, "quota_status").value, /暂未开放/);
    assert.match(detailOf(report, "quota_status").value, /429/);
    assertNoCredentials(report);
  });

  it("reports the grant as expired and points at Hermes for the refresh", async () => {
    const home = await makeHome();
    const storePath = await writeAccountsFile(home, "sub-active", [
      { sub: "sub-active", email: "ultra-a@example.com", grantExpiresAt: NOW_SEC - 3_600 },
    ]);

    const report = await fetchGoogleAiUltra(oauthInput(home, storePath), {
      nowMs: NOW_MS,
      ...offline,
    });
    const problem = expectProblem(report, "expired");
    assert.equal(problem.refreshedBy, "hermes");
    assert.equal(problem.expiresAt, new Date((NOW_SEC - 3_600) * 1000).toISOString());
  });

  it("degrades safely when state.db is missing, empty, or predates the usage tables", async () => {
    const missing = await makeHome();
    const missingStore = await writeAccountsFile(missing, "sub-active", [
      { sub: "sub-active", email: "ultra-a@example.com", grantExpiresAt: NOW_SEC + 600 },
    ]);
    const noFile = expectAvailable(
      await fetchGoogleAiUltra(oauthInput(missing, missingStore), { nowMs: NOW_MS, ...offline }),
    );
    assert.equal(balanceOf(noFile, "google_ai_ultra_30d_tokens").used, 0);
    assert.equal(noFile.details?.some((detail) => detail.id === "tokens_breakdown"), false);
    assert.equal(windowById(noFile.windows, "google_ai_ultra_grant_7d").summary, true);

    const empty = await makeHome();
    const emptyStore = await writeAccountsFile(empty, "sub-active", [{ sub: "sub-active" }]);
    createStateDb(join(empty, "state.db"), {}, []);
    const emptyDb = expectAvailable(
      await fetchGoogleAiUltra(oauthInput(empty, emptyStore), { nowMs: NOW_MS, ...offline }),
    );
    assert.equal(balanceOf(emptyDb, "google_ai_ultra_30d_tokens").used, 0);

    // An older Hermes ledger without the usage tables must not take the card down with it.
    const legacy = await makeHome();
    const legacyStore = await writeAccountsFile(legacy, "sub-active", [{ sub: "sub-active" }]);
    const ledger = new DatabaseSync(join(legacy, "state.db"));
    try {
      ledger.exec("CREATE TABLE unrelated (id TEXT)");
    } finally {
      ledger.close();
    }
    const legacyDb = expectAvailable(
      await fetchGoogleAiUltra(oauthInput(legacy, legacyStore), { nowMs: NOW_MS, ...offline }),
    );
    assert.equal(balanceOf(legacyDb, "google_ai_ultra_30d_tokens").used, 0);

    assert.equal(
      readLocalTokenStats(join(legacy, "state.db"), ["google-ai-ultra"], { now: () => NOW_MS }),
      null,
    );
    assert.equal(
      readLocalTokenStats(join(legacy, "absent.db"), ["google-ai-ultra"], { now: () => NOW_MS }),
      null,
    );
    // A grant with no recorded expiry is shown, never guessed at as expired.
    assert.equal(windowById(legacyDb.windows, "google_ai_ultra_grant_7d").usedPct, 0);
  });

  it("throws when the account disappeared so Paseo re-discovers it", async () => {
    const home = await makeHome();
    const storePath = await writeAccountsFile(home, "sub-active", [{ sub: "sub-active" }]);
    await assert.rejects(
      () => fetchGoogleAiUltra(oauthInput(home, storePath, "sub-gone"), { nowMs: NOW_MS, ...offline }),
      /sub-gone/,
    );
    await assert.rejects(
      () => fetchGoogleAiUltra(oauthInput(home, join(home, "gone.json")), { nowMs: NOW_MS, ...offline }),
      /no longer present/,
    );
  });

  it("treats a pay-as-you-go key as having no quota, then reports its local tokens", async () => {
    const idle = await makeHome();
    await writeFile(join(idle, ".env"), "GEMINI_API_KEY=SECRET-GEMINI-KEY\n", "utf8");
    const problem = expectProblem(
      await fetchGoogleAiUltra(
        { kind: "api_key", envPath: join(idle, ".env"), dbPath: join(idle, "state.db"), hermesHome: idle },
        { nowMs: NOW_MS },
      ),
      "no_quota",
    );
    assert.match(problem.detail, /按量计费/);
    assert.match(problem.detail, /hermes auth add google-ai-ultra/);

    const used = await makeHome();
    await writeFile(join(used, ".env"), "GOOGLE_API_KEY=SECRET-GEMINI-KEY\n", "utf8");
    createStateDb(join(used, "state.db"), { s_recent: NOW_SEC }, [
      { session: "s_recent", provider: "Gemini", input: 600, output: 100, calls: 3, lastSeen: NOW_SEC },
      { session: "s_recent", provider: "google-ai-ultra", input: 7_000, lastSeen: NOW_SEC },
    ]);
    const report = expectAvailable(
      await fetchGoogleAiUltra(
        { kind: "api_key", envPath: join(used, ".env"), dbPath: join(used, "state.db"), hermesHome: used },
        { nowMs: NOW_MS },
      ),
    );
    assert.equal(report.planLabel, "Gemini API Key");
    assert.deepEqual(report.windows, []);
    assert.equal(balanceOf(report, "gemini_api_30d_tokens").used, 700);
    assert.equal(detailOf(report, "quota_note").value, "Pay-as-you-go API key (no subscription quota)");
    assertNoCredentials(report);
  });

  it("prefers official Hermes windows once the vendor meter exists", async () => {
    const home = await makeHome();
    const storePath = await writeAccountsFile(home, "sub-active", [
      { sub: "sub-active", email: "ultra-a@example.com", grantExpiresAt: NOW_SEC + 453_600 },
    ]);
    const officialWindow: UsageWindow = {
      id: "hermes_cli_monthly_pool",
      label: "Monthly pool",
      shortLabel: "mo",
      summary: true,
      usedPct: 42,
      remainingPct: 58,
      resetsAt: new Date((NOW_SEC + 10 * 86_400) * 1000).toISOString(),
      tone: "ok",
    };
    const report = expectAvailable(
      await fetchGoogleAiUltra(oauthInput(home, storePath), {
        nowMs: NOW_MS,
        ...offline,
        tryOfficialUsage: async () => ({
          windows: [officialWindow],
          plan: "AI Ultra",
          title: null,
          fetchedAt: new Date(NOW_MS).toISOString(),
          unavailableReason: null,
        }),
      }),
    );
    assert.deepEqual(
      report.windows.map((window) => window.id),
      ["hermes_cli_monthly_pool", "google_ai_ultra_grant_7d"],
    );
    assert.equal(windowById(report.windows, "google_ai_ultra_grant_7d").summary, undefined);
    assert.equal(detailOf(report, "quota_status").value.includes("暂未开放"), false);
    assert.match(detailOf(report, "quota_status").value, /AI Ultra/);
    assert.equal(balanceOf(report, "google_ai_ultra_30d_tokens").used, 0);
  });

  it("drops credential material while parsing the login store", async () => {
    const home = await makeHome();
    const storePath = await writeAccountsFile(home, "sub-active", [
      { sub: "sub-active", email: "ultra-a@example.com", storageBackend: "macOS Keychain" },
    ]);
    const store = await readGoogleAccounts(storePath);
    assert.equal(store?.activeSub, "sub-active");
    assert.equal(store?.accounts.length, 1);
    assert.equal(store?.accounts[0]?.storageBackend, "keychain");
    assert.equal(store?.accounts[0]?.grantExpiresAt, NOW_SEC + GRANT_SECONDS);
    assertNoCredentials(store);
    assert.equal(await readGoogleAccounts(join(home, "missing.json")), null);

    const broken = await makeHome();
    await mkdir(join(broken, "credentials"), { recursive: true });
    await writeFile(join(broken, "credentials", "google_accounts.json"), "{not json", "utf8");
    assert.equal(await readGoogleAccounts(join(broken, "credentials", "google_accounts.json")), null);
    assert.deepEqual(await discoverGoogleAiUltra(hermesScope(broken)), []);
  });
});

describe("hermes cli usage", () => {
  it("maps CLI windows onto Paseo windows with ids, badges and tones", () => {
    const official = officialFromCli({
      provider: "openrouter",
      plan: "Coding Plan",
      title: "OpenRouter",
      fetched_at: String(NOW_SEC),
      windows: [
        { label: "5 hour", used_percent: 96, resets_at: NOW_SEC + 1800, detail: "12 calls left" },
        { label: "Weekly", used_percent: null, resets_at: null },
        { label: "Monthly", used_percent: 140, resets_at: "2027-01-01T00:00:00Z" },
      ],
      details: { models: "gemini-3-pro" },
      unavailable_reason: null,
    });
    assert.ok(official);
    assert.equal(official.windows.length, 3);
    assert.equal(official.windows[0]?.shortLabel, "5h");
    assert.equal(official.windows[0]?.tone, "danger");
    assert.equal(official.windows[0]?.summary, true);
    assert.equal(official.windows[0]?.resetsAt, new Date((NOW_SEC + 1800) * 1000).toISOString());
    assert.equal(official.windows[1]?.usedPct, null);
    assert.equal(official.windows[1]?.tone, "default");
    assert.equal(official.windows[1]?.shortLabel, "wk");
    assert.equal(official.windows[2]?.usedPct, 100);
    assert.equal(official.windows[2]?.shortLabel, "mo");
    assert.equal(official.windows[2]?.resetsAt, "2027-01-01T00:00:00.000Z");
    assert.equal(official.fetchedAt, new Date(NOW_MS).toISOString());
    assert.deepEqual(mapCliWindows([]), []);
  });

  it("reports unavailable instead of failing when the CLI cannot answer", async () => {
    const home = await makeHome();
    assert.equal(await tryHermesCliUsage(home, "google-ai-ultra", { binary: null }), null);
    assert.equal(officialFromCli(null), null);
    assert.equal(
      expectProblem(await fetchHermesCliUsage({ hermesHome: home }, { binary: null }), "no_quota").kind,
      "no_quota",
    );
    assert.match(
      expectProblem(await fetchHermesCliUsage({ hermesHome: "x", extra: 1 }, { binary: null }), "no_quota")
        .detail,
      /定位信息/,
    );
    assert.equal(cliUsageInputSchema.safeParse({ hermesHome: home }).success, true);
    assert.equal(cliUsageInputSchema.safeParse({ hermesHome: home, extra: 1 }).success, false);
  });

  it("offers the CLI card only when Hermes is installed and Google does not own the quota", async () => {
    const home = await makeHome();
    assert.deepEqual(await discoverHermesCliUsage(hermesScope(home), { binary: null }), []);
    assert.equal(resolveHermesHome(hermesScope(home)), home);

    const googleHome = await makeHome();
    await writeAccountsFile(googleHome, "sub-active", [{ sub: "sub-active" }]);
    assert.deepEqual(await discoverHermesCliUsage(hermesScope(googleHome), { binary: "hermes" }), []);

    const declared = await makeHome();
    await writeFile(join(declared, "config.yaml"), "model: gemini-3-pro\nprovider: google-ai-ultra\n", "utf8");
    assert.deepEqual(await discoverHermesCliUsage(hermesScope(declared), { binary: "hermes" }), []);

    const other = await makeHome();
    await writeFile(join(other, "config.yaml"), 'provider: "openrouter"\n', "utf8");
    const accounts = await discoverHermesCliUsage(hermesScope(other), { binary: "hermes" });
    assert.deepEqual(accounts, [
      { key: "hermes-cli", label: "Hermes", harness: "Hermes", provider: "hermes", input: { hermesHome: other } },
    ]);
    assert.equal(cliUsageInputSchema.safeParse(accounts[0]?.input).success, true);
  });
});
