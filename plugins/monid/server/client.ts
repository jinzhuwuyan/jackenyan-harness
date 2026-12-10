import {
  DEFAULT_MONID_BASE_URL,
  type FreeSocialEndpoint,
  type MonidSettingsValues,
  type MonidStatus,
} from "../shared/contracts";
import { maskApiKey, resolveMonidApiKey } from "./user-env";

const DEFAULT_FREE_SOCIAL_PROVIDER = "sft";
const POLL_INTERVAL_MS = 2000;
const MAX_TOOL_OUTPUT_CHARS = 36_000;
const INSPECT_CACHE_TTL_MS = 10 * 60_000;
const INSPECT_CACHE_MAX = 256;

const TERMINAL_RUN_STATUSES = new Set([
  "COMPLETED",
  "FAILED",
  "BLOCKED",
  "STOPPED",
  "TIMED_OUT",
]);

const COMPOSITE_INPUT_KEYS = new Set(["body", "queryParams", "pathParams"]);

/** Cached `/free/...` endpoint -> provider slug mapping. */
const freeEndpointProviderCache = new Map<string, string>();

/** Short-lived cache of `POST /v1/inspect` schemas for flat->composite input routing. */
const inspectCache = new Map<string, { expiresAt: number; data: Record<string, unknown> }>();

export interface MonidToolCallOutcome {
  text: string;
  isError?: boolean;
}

interface RawHttpResult {
  httpStatus: number;
  ok: boolean;
  data: unknown;
}

class MonidHttpError extends Error {
  readonly httpStatus: number;
  readonly errorCode?: string;
  readonly payload?: unknown;

  constructor(message: string, httpStatus: number, errorCode?: string, payload?: unknown) {
    super(message);
    this.name = "MonidHttpError";
    this.httpStatus = httpStatus;
    this.errorCode = errorCode;
    this.payload = payload;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function redactKey(text: string, apiKey?: string): string {
  if (!apiKey || !text.includes(apiKey)) return text;
  return text.split(apiKey).join(maskApiKey(apiKey));
}

export function normalizeBaseUrl(raw?: string): string {
  const candidate = (raw ?? "").trim() || DEFAULT_MONID_BASE_URL;
  const cleaned = candidate.replace(/\/+$/, "").replace(/\/v1$/i, "");
  return cleaned || DEFAULT_MONID_BASE_URL;
}

export function formatToolJson(value: unknown, maxChars = MAX_TOOL_OUTPUT_CHARS): string {
  const serialized = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  if (serialized.length <= maxChars) return serialized;
  const omitted = serialized.length - maxChars;
  return (
    `${serialized.slice(0, maxChars)}\n\n` +
    `... [Truncated ${omitted.toLocaleString("en-US")} characters from Monid JSON output ` +
    `(limit ${maxChars.toLocaleString("en-US")} chars). Narrow your query/limit or paginate with cursor if needed.]`
  );
}

function isFreeEndpointPath(endpoint: string): boolean {
  const trimmed = endpoint.trim();
  return trimmed.startsWith("/free/") && !trimmed.includes("..");
}

function extractPriceValue(price: unknown): number | undefined {
  if (!isPlainRecord(price)) return undefined;
  const amount = price.amount;
  if (isPlainRecord(amount) && typeof amount.value === "number" && Number.isFinite(amount.value)) {
    return amount.value;
  }
  return undefined;
}

function extractFlatFeeValue(price: unknown): number | undefined {
  if (!isPlainRecord(price)) return undefined;
  const flatFee = price.flatFee;
  if (isPlainRecord(flatFee) && typeof flatFee.value === "number" && Number.isFinite(flatFee.value)) {
    return flatFee.value;
  }
  return undefined;
}

function isStrictZeroPrice(price: unknown): boolean {
  const amount = extractPriceValue(price);
  if (amount !== 0) return false;
  const flatFee = extractFlatFeeValue(price);
  return flatFee === undefined || flatFee === 0;
}

function describePrice(price: unknown): string {
  if (!isPlainRecord(price)) return "unknown price";
  const amount = extractPriceValue(price);
  const flatFee = extractFlatFeeValue(price);
  const priceType = typeof price.type === "string" ? price.type : "UNKNOWN";
  const unit = typeof price.unit === "string" ? `/${price.unit}` : "";
  if (amount === undefined) return `${priceType} (price unavailable)`;
  const base = `$${amount}${unit} (${priceType})`;
  return flatFee && flatFee > 0 ? `${base} + $${flatFee} flat fee` : base;
}

function formatMonetaryAmount(raw: unknown): string | undefined {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const decimals = Number.isInteger(raw * 100) ? 2 : 4;
    return `$${raw.toFixed(decimals)} USD`;
  }
  if (typeof raw === "string" && raw.trim()) {
    return raw.trim();
  }
  if (isPlainRecord(raw) && typeof raw.value === "number" && Number.isFinite(raw.value)) {
    const currency = typeof raw.currency === "string" && raw.currency.trim() ? raw.currency.trim() : "USD";
    const decimals = Number.isInteger(raw.value * 100) ? 2 : 4;
    const prefix = currency === "USD" ? "$" : "";
    return `${prefix}${raw.value.toFixed(decimals)} ${currency}`;
  }
  return undefined;
}

function extractIdentitySummary(whoami: unknown): string | undefined {
  if (!isPlainRecord(whoami)) return undefined;
  const user = isPlainRecord(whoami.user) ? whoami.user : undefined;
  const workspace = isPlainRecord(whoami.workspace) ? whoami.workspace : undefined;
  const tenant = isPlainRecord(whoami.tenant) ? whoami.tenant : undefined;
  const credential = isPlainRecord(whoami.credential) ? whoami.credential : undefined;

  const userLabel =
    (typeof user?.email === "string" && user.email.trim()) ||
    (typeof user?.username === "string" && user.username.trim()) ||
    (typeof user?.userId === "string" && user.userId.trim()) ||
    (typeof whoami.email === "string" && whoami.email.trim()) ||
    undefined;

  const workspaceLabel =
    (typeof workspace?.name === "string" && workspace.name.trim()) ||
    (typeof workspace?.slug === "string" && workspace.slug.trim()) ||
    (typeof workspace?.workspaceId === "string" && workspace.workspaceId.trim()) ||
    (typeof tenant?.tenantId === "string" && tenant.tenantId.trim()) ||
    undefined;

  if (userLabel && workspaceLabel) return `${userLabel} · ${workspaceLabel}`;
  if (userLabel) return userLabel;
  if (workspaceLabel) return `Workspace ${workspaceLabel}`;
  if (typeof credential?.fingerprint === "string" && credential.fingerprint.trim()) {
    return `API key (${credential.fingerprint.trim()})`;
  }
  if (typeof credential?.kind === "string") {
    return `Authenticated (${credential.kind})`;
  }
  return undefined;
}

function extractBalanceSummary(wallet: unknown): string | undefined {
  if (!isPlainRecord(wallet)) return undefined;
  const balanceStr = formatMonetaryAmount(wallet.balance);
  if (!balanceStr) return undefined;
  const heldValue = isPlainRecord(wallet.held) && typeof wallet.held.value === "number" ? wallet.held.value : 0;
  if (heldValue > 0) {
    const heldStr = formatMonetaryAmount(wallet.held);
    return heldStr ? `${balanceStr} (held: ${heldStr})` : balanceStr;
  }
  return balanceStr;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Request aborted."));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Request aborted."));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function rawMonidFetch(
  baseUrl: string,
  apiKey: string,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<RawHttpResult> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    Accept: "application/json",
  };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (error: unknown) {
    const rawMsg = error instanceof Error ? error.message : String(error);
    throw new Error(`Monid network request failed (${method} ${path}): ${redactKey(rawMsg, apiKey)}`);
  }

  const rawText = await response.text();
  let parsed: unknown = null;
  if (rawText.trim()) {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = { rawText: redactKey(rawText.slice(0, 1000), apiKey) };
    }
  }

  return {
    httpStatus: response.status,
    ok: response.ok,
    data: parsed,
  };
}

function buildHttpError(method: string, path: string, res: RawHttpResult, apiKey: string): MonidHttpError {
  if (isPlainRecord(res.data)) {
    const errorCode = typeof res.data.errorCode === "string" ? res.data.errorCode : undefined;
    const msg =
      typeof res.data.message === "string" && res.data.message.trim()
        ? redactKey(res.data.message.trim(), apiKey)
        : `HTTP ${res.httpStatus}`;
    const codeTag = errorCode ? ` [${errorCode}]` : "";
    return new MonidHttpError(
      `Monid ${method} ${path} failed (${res.httpStatus}${codeTag}): ${msg}`,
      res.httpStatus,
      errorCode,
      res.data,
    );
  }
  return new MonidHttpError(`Monid ${method} ${path} failed with HTTP ${res.httpStatus}.`, res.httpStatus);
}

async function requireApiKey(cfg: MonidSettingsValues): Promise<{ apiKey: string; baseUrl: string }> {
  const resolved = await resolveMonidApiKey(cfg.apiKeyOverride);
  const baseUrl = normalizeBaseUrl(cfg.baseUrl);
  if (!resolved.apiKey) {
    throw new Error(
      "MONID_API_KEY is not configured. Set the MONID_API_KEY user environment variable (recommended) or save an API key override in Settings > Plugins > Monid API (get a free key at https://app.monid.ai/access/api-keys).",
    );
  }
  return { apiKey: resolved.apiKey, baseUrl };
}

function cacheInspectResult(provider: string, endpoint: string, data: Record<string, unknown>): void {
  const key = `${provider}#${endpoint}`;
  if (inspectCache.size >= INSPECT_CACHE_MAX && !inspectCache.has(key)) {
    const oldest = inspectCache.keys().next().value;
    if (typeof oldest === "string") inspectCache.delete(oldest);
  }
  inspectCache.set(key, {
    expiresAt: Date.now() + INSPECT_CACHE_TTL_MS,
    data,
  });
}

function getCachedInspectResult(provider: string, endpoint: string): Record<string, unknown> | undefined {
  const key = `${provider}#${endpoint}`;
  const entry = inspectCache.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    inspectCache.delete(key);
    return undefined;
  }
  return entry.data;
}

function extractSchemaPropertyNames(schemaNode: unknown): Set<string> {
  const names = new Set<string>();
  if (!isPlainRecord(schemaNode)) return names;
  if (isPlainRecord(schemaNode.properties)) {
    for (const key of Object.keys(schemaNode.properties)) {
      names.add(key);
    }
  }
  return names;
}

function extractPathPlaceholders(endpoint: string): Set<string> {
  const names = new Set<string>();
  for (const match of endpoint.matchAll(/\{([a-zA-Z0-9_]+)\}|:([a-zA-Z0-9_]+)/g)) {
    const token = match[1] ?? match[2];
    if (token) names.add(token);
  }
  return names;
}

function isCompositeRunInput(input: Record<string, unknown>): boolean {
  const keys = Object.keys(input);
  if (keys.length === 0) return true;
  return keys.every((key) => {
    if (!COMPOSITE_INPUT_KEYS.has(key)) return false;
    const val = input[key];
    return val === undefined || isPlainRecord(val);
  });
}

/**
 * Normalizes caller `input` for `POST /v1/run`.
 * Supports both composite `{ body, queryParams, pathParams }` and flat `{ query, url, limit, ... }`
 * by routing flat parameters according to the endpoint's `POST /v1/inspect` schema.
 */
function normalizeRunInput(
  rawInput: Record<string, unknown>,
  inspected: Record<string, unknown> | undefined,
  endpoint: string,
): Record<string, unknown> {
  const entries = Object.entries(rawInput).filter(([, value]) => value !== undefined);
  if (entries.length === 0) return {};

  if (isCompositeRunInput(rawInput)) {
    const composite: Record<string, unknown> = {};
    if (isPlainRecord(rawInput.body) && Object.keys(rawInput.body).length > 0) {
      composite.body = rawInput.body;
    }
    if (isPlainRecord(rawInput.queryParams) && Object.keys(rawInput.queryParams).length > 0) {
      composite.queryParams = rawInput.queryParams;
    }
    if (isPlainRecord(rawInput.pathParams) && Object.keys(rawInput.pathParams).length > 0) {
      composite.pathParams = rawInput.pathParams;
    }
    return composite;
  }

  const inputSchema = isPlainRecord(inspected?.input) ? inspected.input : undefined;
  const pathProps = extractSchemaPropertyNames(inputSchema?.pathParams);
  for (const placeholder of extractPathPlaceholders(endpoint)) {
    pathProps.add(placeholder);
  }
  const queryProps = extractSchemaPropertyNames(inputSchema?.queryParams);
  const bodyProps = extractSchemaPropertyNames(inputSchema?.body);

  const method = typeof inspected?.method === "string" ? inspected.method.toUpperCase() : "POST";
  const hasQuerySchema = isPlainRecord(inputSchema?.queryParams);
  const hasBodySchema = isPlainRecord(inputSchema?.body);
  const defaultToQuery = (method === "GET" || method === "DELETE") && (hasQuerySchema || !hasBodySchema);

  const pathParams: Record<string, unknown> = {};
  const queryParams: Record<string, unknown> = {};
  const body: Record<string, unknown> = {};

  for (const [key, value] of entries) {
    if (pathProps.has(key)) {
      pathParams[key] = value;
    } else if (queryProps.has(key) && !bodyProps.has(key)) {
      queryParams[key] = value;
    } else if (bodyProps.has(key)) {
      body[key] = value;
    } else if (defaultToQuery) {
      queryParams[key] = value;
    } else {
      body[key] = value;
    }
  }

  const normalized: Record<string, unknown> = {};
  if (Object.keys(pathParams).length > 0) normalized.pathParams = pathParams;
  if (Object.keys(queryParams).length > 0) normalized.queryParams = queryParams;
  if (Object.keys(body).length > 0) normalized.body = body;
  return normalized;
}

async function fetchInspectInternal(
  baseUrl: string,
  apiKey: string,
  provider: string,
  endpoint: string,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const res = await rawMonidFetch(baseUrl, apiKey, "POST", "/v1/inspect", { provider, endpoint }, signal);
  if (!res.ok || !isPlainRecord(res.data)) {
    throw buildHttpError("POST", "/v1/inspect", res, apiKey);
  }
  cacheInspectResult(provider, endpoint, res.data);
  return res.data;
}

async function discoverProviderForFreeEndpoint(
  baseUrl: string,
  apiKey: string,
  endpoint: FreeSocialEndpoint,
  signal?: AbortSignal,
): Promise<string> {
  const cached = freeEndpointProviderCache.get(endpoint);
  if (cached) return cached;

  try {
    const res = await rawMonidFetch(
      baseUrl,
      apiKey,
      "POST",
      "/v1/discover",
      { query: endpoint, limit: 15 },
      signal,
    );
    if (res.httpStatus === 401 || res.httpStatus === 403) {
      throw buildHttpError("POST", "/v1/discover", res, apiKey);
    }
    if (res.ok && isPlainRecord(res.data) && Array.isArray(res.data.results)) {
      const exact = res.data.results.find(
        (item): item is Record<string, unknown> =>
          isPlainRecord(item) &&
          item.endpoint === endpoint &&
          typeof item.provider === "string" &&
          item.provider.trim().length > 0,
      );
      if (exact && typeof exact.provider === "string") {
        return exact.provider.trim();
      }
    }
  } catch (error: unknown) {
    if (error instanceof MonidHttpError && (error.httpStatus === 401 || error.httpStatus === 403)) {
      throw error;
    }
  }
  return DEFAULT_FREE_SOCIAL_PROVIDER;
}

function isRunPayload(data: unknown): data is Record<string, unknown> & { runId: string; status: string } {
  return isPlainRecord(data) && typeof data.runId === "string" && typeof data.status === "string";
}

function evaluateRunOutcome(run: Record<string, unknown> & { runId: string; status: string }): MonidToolCallOutcome {
  const providerResponse = isPlainRecord(run.providerResponse) ? run.providerResponse : undefined;
  const providerHttpStatus =
    typeof providerResponse?.httpStatus === "number" ? providerResponse.httpStatus : undefined;
  const hasProviderError =
    typeof providerHttpStatus === "number" && (providerHttpStatus < 200 || providerHttpStatus >= 300);
  const isError = run.status !== "COMPLETED" || hasProviderError;

  return {
    text: formatToolJson(run),
    ...(isError ? { isError: true } : {}),
  };
}

async function executeRunInternal(
  cfg: MonidSettingsValues,
  baseUrl: string,
  apiKey: string,
  provider: string,
  endpoint: string,
  rawInput: Record<string, unknown>,
  preInspected: Record<string, unknown> | undefined,
  signal?: AbortSignal,
): Promise<MonidToolCallOutcome> {
  let inspected = preInspected ?? getCachedInspectResult(provider, endpoint);

  // When caller passes flat input fields and we have no cached inspect schema yet,
  // inspect once ($0.00 free) so flat parameters route accurately to body / queryParams / pathParams.
  if (!inspected && Object.keys(rawInput).length > 0 && !isCompositeRunInput(rawInput)) {
    try {
      inspected = await fetchInspectInternal(baseUrl, apiKey, provider, endpoint, signal);
    } catch (error: unknown) {
      if (
        error instanceof MonidHttpError &&
        (error.httpStatus === 401 || error.httpStatus === 403 || error.httpStatus === 404 || error.httpStatus === 410)
      ) {
        throw error;
      }
    }
  }

  const normalizedInput = normalizeRunInput(rawInput, inspected, endpoint);
  const runBody: Record<string, unknown> = {
    provider,
    endpoint,
    input: normalizedInput,
    ...(cfg.freeOnly ? { maxCost: 0 } : {}),
  };

  const initial = await rawMonidFetch(baseUrl, apiKey, "POST", "/v1/run", runBody, signal);

  if (initial.httpStatus === 202 || (isRunPayload(initial.data) && !TERMINAL_RUN_STATUSES.has(initial.data.status))) {
    const runId = isPlainRecord(initial.data) && typeof initial.data.runId === "string" ? initial.data.runId : "";
    if (!runId) {
      return {
        text: `Monid accepted an async run (HTTP 202) for ${provider} ${endpoint}, but no runId was returned.`,
        isError: true,
      };
    }

    const timeoutMs = Math.max(5, Math.min(180, cfg.pollTimeoutSec)) * 1000;
    const deadline = Date.now() + timeoutMs;
    let latestRun: unknown = initial.data;

    while (Date.now() < deadline) {
      await sleepWithAbort(POLL_INTERVAL_MS, signal);
      const polled = await rawMonidFetch(
        baseUrl,
        apiKey,
        "GET",
        `/v1/runs/${encodeURIComponent(runId)}`,
        undefined,
        signal,
      );
      if (!polled.ok && !isRunPayload(polled.data)) {
        throw buildHttpError("GET", `/v1/runs/${runId}`, polled, apiKey);
      }
      latestRun = polled.data;
      if (isRunPayload(polled.data) && TERMINAL_RUN_STATUSES.has(polled.data.status)) {
        return evaluateRunOutcome(polled.data);
      }
    }

    const lastStatus = isPlainRecord(latestRun) && typeof latestRun.status === "string" ? latestRun.status : "RUNNING";
    return {
      text: formatToolJson({
        error: `Async Monid run polling timed out after ${cfg.pollTimeoutSec}s while status was ${lastStatus}. Increase pollTimeoutSec (up to 180s) in Settings > Plugins > Monid API if needed.`,
        runId,
        provider,
        endpoint,
        status: lastStatus,
        lastSnapshot: latestRun,
      }),
      isError: true,
    };
  }

  // Synchronous runs mirror the upstream provider's HTTP status while returning the full Run body.
  if (isRunPayload(initial.data)) {
    return evaluateRunOutcome(initial.data);
  }

  if (!initial.ok) {
    throw buildHttpError("POST", "/v1/run", initial, apiKey);
  }

  return { text: formatToolJson(initial.data) };
}

export async function checkMonidStatus(cfg: MonidSettingsValues, signal?: AbortSignal): Promise<MonidStatus> {
  const resolved = await resolveMonidApiKey(cfg.apiKeyOverride);
  const baseUrl = normalizeBaseUrl(cfg.baseUrl);

  if (!resolved.apiKey) {
    return {
      hasKey: false,
      keySource: "none",
      maskedKey: "",
      baseUrl,
      freeOnly: cfg.freeOnly,
      ok: false,
      error:
        "MONID_API_KEY is not configured. Set Windows user env MONID_API_KEY or save an API key override.",
    };
  }

  const apiKey = resolved.apiKey;
  const [whoamiSettled, balanceSettled] = await Promise.allSettled([
    rawMonidFetch(baseUrl, apiKey, "GET", "/v1/auth/whoami", undefined, signal),
    rawMonidFetch(baseUrl, apiKey, "GET", "/v1/wallet/balance", undefined, signal),
  ]);

  if (whoamiSettled.status === "rejected") {
    const errMsg = whoamiSettled.reason instanceof Error ? whoamiSettled.reason.message : String(whoamiSettled.reason);
    return {
      hasKey: true,
      keySource: resolved.keySource,
      maskedKey: resolved.maskedKey,
      baseUrl,
      freeOnly: cfg.freeOnly,
      ok: false,
      error: redactKey(errMsg, apiKey),
    };
  }

  const whoamiRes = whoamiSettled.value;
  if (!whoamiRes.ok) {
    const err = buildHttpError("GET", "/v1/auth/whoami", whoamiRes, apiKey);
    return {
      hasKey: true,
      keySource: resolved.keySource,
      maskedKey: resolved.maskedKey,
      baseUrl,
      freeOnly: cfg.freeOnly,
      ok: false,
      error: err.message,
    };
  }

  const identity = extractIdentitySummary(whoamiRes.data);
  let balanceText: string | undefined;

  if (balanceSettled.status === "fulfilled") {
    const balRes = balanceSettled.value;
    if (balRes.ok) {
      balanceText = extractBalanceSummary(balRes.data);
    } else if (isPlainRecord(balRes.data) && typeof balRes.data.errorCode === "string") {
      balanceText = `Unavailable (${balRes.data.errorCode}) — $0.00 Free Social API ready`;
    } else {
      balanceText = `Unavailable (HTTP ${balRes.httpStatus})`;
    }
  } else {
    balanceText = "Unavailable";
  }

  return {
    hasKey: true,
    keySource: resolved.keySource,
    maskedKey: resolved.maskedKey,
    baseUrl,
    freeOnly: cfg.freeOnly,
    ok: true,
    ...(identity ? { identity } : {}),
    ...(balanceText ? { balanceText } : {}),
  };
}

export async function callMonidWalletTool(
  cfg: MonidSettingsValues,
  signal?: AbortSignal,
): Promise<MonidToolCallOutcome> {
  const status = await checkMonidStatus(cfg, signal);
  const payload = {
    ...status,
    freeSocialRateLimits:
      "50 free calls/hour, 200/day shared across free social endpoints (Reddit, TikTok, YouTube); 300 calls/day across all free tools (resets 00:00 UTC).",
    apiKeysDashboard: "https://app.monid.ai/access/api-keys",
  };
  return {
    text: formatToolJson(payload),
    ...(!status.ok ? { isError: true } : {}),
  };
}

export async function callMonidDiscoverTool(
  cfg: MonidSettingsValues,
  params: { query: string; limit: number; minScore?: number; freeOnlyFilter?: boolean },
  signal?: AbortSignal,
): Promise<MonidToolCallOutcome> {
  try {
    const { apiKey, baseUrl } = await requireApiKey(cfg);
    const body: Record<string, unknown> = {
      query: params.query,
      limit: params.limit,
      ...(params.minScore !== undefined ? { minScore: params.minScore } : {}),
      ...(params.freeOnlyFilter ? { tags: ["free"] } : {}),
    };
    const res = await rawMonidFetch(baseUrl, apiKey, "POST", "/v1/discover", body, signal);
    if (!res.ok || !isPlainRecord(res.data)) {
      throw buildHttpError("POST", "/v1/discover", res, apiKey);
    }

    let outputData: Record<string, unknown> = res.data;
    if (Array.isArray(res.data.results)) {
      for (const item of res.data.results) {
        if (
          isPlainRecord(item) &&
          typeof item.endpoint === "string" &&
          isFreeEndpointPath(item.endpoint) &&
          typeof item.provider === "string" &&
          item.provider.trim()
        ) {
          freeEndpointProviderCache.set(item.endpoint, item.provider.trim());
        }
      }

      if (params.freeOnlyFilter) {
        const filtered = res.data.results.filter(
          (item) =>
            isPlainRecord(item) &&
            (isStrictZeroPrice(item.price) ||
              (Array.isArray(item.tags) && item.tags.includes("free")) ||
              (typeof item.endpoint === "string" && isFreeEndpointPath(item.endpoint))),
        );
        outputData = {
          ...res.data,
          results: filtered,
          count: filtered.length,
        };
      }
    }

    return {
      text: formatToolJson({
        ...outputData,
        ...(cfg.freeOnly
          ? {
              freeOnlyGuardNote:
                "Free Social Only ($0.00 guard) is currently enabled in Settings > Plugins > Monid API; only $0.00 endpoints can be executed.",
            }
          : {}),
      }),
    };
  } catch (error: unknown) {
    return {
      text: error instanceof Error ? error.message : String(error),
      isError: true,
    };
  }
}

export async function callMonidInspectTool(
  cfg: MonidSettingsValues,
  params: { provider: string; endpoint: string },
  signal?: AbortSignal,
): Promise<MonidToolCallOutcome> {
  try {
    const { apiKey, baseUrl } = await requireApiKey(cfg);
    const provider = params.provider.trim();
    const endpoint = params.endpoint.trim();
    const inspected = await fetchInspectInternal(baseUrl, apiKey, provider, endpoint, signal);
    if (isFreeEndpointPath(endpoint)) {
      freeEndpointProviderCache.set(endpoint, provider);
    }
    return { text: formatToolJson(inspected) };
  } catch (error: unknown) {
    return {
      text: error instanceof Error ? error.message : String(error),
      isError: true,
    };
  }
}

export async function callMonidRunTool(
  cfg: MonidSettingsValues,
  params: { provider: string; endpoint: string; input: Record<string, unknown> },
  signal?: AbortSignal,
): Promise<MonidToolCallOutcome> {
  try {
    const { apiKey, baseUrl } = await requireApiKey(cfg);
    const provider = params.provider.trim();
    const endpoint = params.endpoint.trim();
    let preInspected: Record<string, unknown> | undefined;

    if (cfg.freeOnly && !isFreeEndpointPath(endpoint)) {
      preInspected = await fetchInspectInternal(baseUrl, apiKey, provider, endpoint, signal);
      if (!isStrictZeroPrice(preInspected.price)) {
        const priceLabel = describePrice(preInspected.price);
        return {
          text:
            `Blocked by Free Social Only ($0.00 guard): endpoint "${provider} ${endpoint}" is priced at ${priceLabel} (not $0.00). ` +
            `Execution was refused before calling /v1/run because "Free Social Only ($0.00 guard)" is active in Settings > Plugins > Monid API. ` +
            `Use a $0.00 endpoint (such as monid_social or monid_discover with freeOnlyFilter=true), or ask the user to disable "Free Social Only ($0.00 guard)" in Settings > Plugins > Monid API.`,
          isError: true,
        };
      }
    }

    return await executeRunInternal(cfg, baseUrl, apiKey, provider, endpoint, params.input, preInspected, signal);
  } catch (error: unknown) {
    return {
      text: error instanceof Error ? error.message : String(error),
      isError: true,
    };
  }
}

export async function callMonidSocialTool(
  cfg: MonidSettingsValues,
  params: {
    endpoint: FreeSocialEndpoint;
    action: "run" | "inspect";
    input: Record<string, unknown>;
    provider?: string;
  },
  signal?: AbortSignal,
): Promise<MonidToolCallOutcome> {
  try {
    const { apiKey, baseUrl } = await requireApiKey(cfg);
    const explicitProvider = params.provider?.trim();
    let resolvedProvider =
      explicitProvider || (await discoverProviderForFreeEndpoint(baseUrl, apiKey, params.endpoint, signal));

    if (params.action === "inspect") {
      try {
        const inspected = await fetchInspectInternal(baseUrl, apiKey, resolvedProvider, params.endpoint, signal);
        freeEndpointProviderCache.set(params.endpoint, resolvedProvider);
        return { text: formatToolJson(inspected) };
      } catch (error: unknown) {
        if (
          !explicitProvider &&
          resolvedProvider !== DEFAULT_FREE_SOCIAL_PROVIDER &&
          error instanceof MonidHttpError &&
          error.httpStatus === 404
        ) {
          freeEndpointProviderCache.delete(params.endpoint);
          resolvedProvider = DEFAULT_FREE_SOCIAL_PROVIDER;
          const inspected = await fetchInspectInternal(baseUrl, apiKey, resolvedProvider, params.endpoint, signal);
          freeEndpointProviderCache.set(params.endpoint, resolvedProvider);
          return { text: formatToolJson(inspected) };
        }
        throw error;
      }
    }

    try {
      const outcome = await executeRunInternal(
        cfg,
        baseUrl,
        apiKey,
        resolvedProvider,
        params.endpoint,
        params.input,
        undefined,
        signal,
      );
      freeEndpointProviderCache.set(params.endpoint, resolvedProvider);
      return outcome;
    } catch (error: unknown) {
      if (
        !explicitProvider &&
        resolvedProvider !== DEFAULT_FREE_SOCIAL_PROVIDER &&
        error instanceof MonidHttpError &&
        error.httpStatus === 404
      ) {
        freeEndpointProviderCache.delete(params.endpoint);
        resolvedProvider = DEFAULT_FREE_SOCIAL_PROVIDER;
        const outcome = await executeRunInternal(
          cfg,
          baseUrl,
          apiKey,
          resolvedProvider,
          params.endpoint,
          params.input,
          undefined,
          signal,
        );
        freeEndpointProviderCache.set(params.endpoint, resolvedProvider);
        return outcome;
      }
      throw error;
    }
  } catch (error: unknown) {
    return {
      text: error instanceof Error ? error.message : String(error),
      isError: true,
    };
  }
}
