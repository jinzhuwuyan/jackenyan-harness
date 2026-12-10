#!/usr/bin/env node
/**
 * Cross-platform standalone Node.js 20+ CLI client for the Monid HTTP API (https://api.monid.ai).
 * Companion to Invoke-MonidApi.ps1 for Linux, macOS, and Windows. Zero npm dependencies.
 *
 * Reads MONID_API_KEY from process.env.MONID_API_KEY without ever logging or printing the secret.
 */

const DEFAULT_BASE_URL = "https://api.monid.ai";
const DEFAULT_LIMIT = 10;
const DEFAULT_POLL_TIMEOUT_SEC = 60;
const POLL_INTERVAL_MS = 2000;

const VALID_ACTIONS = new Set(["discover", "inspect", "run", "whoami", "balance"]);
const TERMINAL_STATUSES = new Set(["COMPLETED", "FAILED", "BLOCKED", "STOPPED", "TIMED_OUT"]);
const COMPOSITE_INPUT_KEYS = new Set(["body", "queryParams", "pathParams"]);

const HELP_TEXT = `Usage:
  node monid-api.mjs --action <discover|inspect|run|whoami|balance> [options]

Options:
  --action <name>        Operation to perform: discover, inspect, run, whoami, or balance
  --query <str>          Natural-language search query (required for --action discover)
  --provider <slug>      Provider slug, e.g. sft (required for --action inspect and run)
  --endpoint <path>      Endpoint path, e.g. /free/reddit/search (required for inspect and run)
  --input <json>         JSON input object for --action run (default: "{}")
                         Accepts composite {"queryParams":{...},"body":{...},"pathParams":{...}}
                         or flat {"query":"..."} auto-routed via POST /v1/inspect
  --free-only            Filter discover to tags=["free"] and lock run with maxCost=0 ($0.00 only)
  --limit <n>            Max results for --action discover, 1..200 (default: 10)
  --poll-timeout <sec>   Max seconds to poll GET /v1/runs/:runId on HTTP 202, 1..3600 (default: 60)
  --base-url <url>       Monid API base URL (default: https://api.monid.ai)
  --help, -h             Show this help message and exit

Environment:
  MONID_API_KEY          Required for API calls (get a free key at https://app.monid.ai/access/api-keys)

Examples:
  node monid-api.mjs --action whoami
  node monid-api.mjs --action balance
  node monid-api.mjs --action discover --query "tiktok video transcript" --free-only
  node monid-api.mjs --action inspect --provider sft --endpoint /free/reddit/search
  node monid-api.mjs --action run --provider sft --endpoint /free/reddit/search --free-only --input '{"query":"claude code"}'
`;

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function redactSecret(text, secret) {
  if (!text) return "";
  if (!secret || !text.includes(secret)) return text;
  return text.split(secret).join("[REDACTED]");
}

function normalizeBaseUrl(rawUrl) {
  const trimmed = String(rawUrl ?? "").trim() || DEFAULT_BASE_URL;
  const cleaned = trimmed.replace(/\/+$/, "").replace(/\/v1$/i, "");
  return cleaned || DEFAULT_BASE_URL;
}

function parsePositiveInt(rawValue, flagName, min, max) {
  const str = String(rawValue ?? "").trim();
  if (!/^\d+$/.test(str)) {
    throw new Error(`Invalid integer for ${flagName}: "${rawValue}". Expected ${min}..${max}.`);
  }
  const num = Number.parseInt(str, 10);
  if (!Number.isSafeInteger(num) || num < min || num > max) {
    throw new Error(`Out-of-range value for ${flagName}: ${num}. Expected ${min}..${max}.`);
  }
  return num;
}

function parseCliArgs(argv) {
  const opts = {
    help: false,
    action: "",
    query: "",
    provider: "",
    endpoint: "",
    inputJson: "{}",
    freeOnly: false,
    limit: DEFAULT_LIMIT,
    pollTimeoutSec: DEFAULT_POLL_TIMEOUT_SEC,
    baseUrl: DEFAULT_BASE_URL,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
      continue;
    }

    let flag = arg;
    let inlineValue;
    const eqIndex = arg.indexOf("=");
    if (arg.startsWith("--") && eqIndex !== -1) {
      flag = arg.slice(0, eqIndex);
      inlineValue = arg.slice(eqIndex + 1);
    }

    const readValue = () => {
      if (inlineValue !== undefined) return inlineValue;
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for ${flag}. Run with --help for usage.`);
      }
      i += 1;
      return argv[i];
    };

    switch (flag) {
      case "--action":
        opts.action = readValue().trim().toLowerCase();
        break;
      case "--query":
        opts.query = readValue();
        break;
      case "--provider":
        opts.provider = readValue().trim();
        break;
      case "--endpoint":
        opts.endpoint = readValue().trim();
        break;
      case "--input":
        opts.inputJson = readValue();
        break;
      case "--free-only":
        if (inlineValue === undefined) {
          opts.freeOnly = true;
        } else {
          const norm = inlineValue.trim().toLowerCase();
          if (norm === "true" || norm === "1") opts.freeOnly = true;
          else if (norm === "false" || norm === "0") opts.freeOnly = false;
          else throw new Error(`Invalid boolean for --free-only: "${inlineValue}".`);
        }
        break;
      case "--limit":
        opts.limit = parsePositiveInt(readValue(), "--limit", 1, 200);
        break;
      case "--poll-timeout":
        opts.pollTimeoutSec = parsePositiveInt(readValue(), "--poll-timeout", 1, 3600);
        break;
      case "--base-url":
        opts.baseUrl = readValue();
        break;
      default:
        throw new Error(`Unknown option: "${arg}". Run with --help for usage.`);
    }
  }

  return opts;
}

function getApiKey() {
  const key = (process.env.MONID_API_KEY ?? "").trim();
  if (!key) {
    throw new Error(
      "MONID_API_KEY is not set in environment variables. Create a free key at https://app.monid.ai/access/api-keys and export MONID_API_KEY before running.",
    );
  }
  return key;
}

async function writeStdout(text) {
  const payload = text.endsWith("\n") ? text : `${text}\n`;
  if (!process.stdout.write(payload)) {
    await new Promise((resolve) => process.stdout.once("drain", resolve));
  }
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Operation aborted due to timeout."));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Operation aborted due to timeout."));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function invokeMonidHttp({ method, url, apiKey, body, allowRunErrorJson = false, signal }) {
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    Accept: "application/json",
  };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json; charset=utf-8";
  }

  let response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    throw new Error(`Monid network error on ${method} ${url}: ${redactSecret(rawMsg, apiKey)}`);
  }

  const rawText = await response.text();
  let parsed = null;
  if (rawText.trim().length > 0) {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      if (!response.ok) {
        throw new Error(
          `Monid API HTTP ${response.status} error on ${method} ${url}: ${redactSecret(rawText.slice(0, 1000), apiKey)}`,
        );
      }
      throw new Error(`Monid API returned non-JSON body on ${method} ${url}.`);
    }
  }

  if (!response.ok) {
    if (allowRunErrorJson && isPlainObject(parsed) && typeof parsed.runId === "string" && parsed.runId.length > 0) {
      return { statusCode: response.status, data: parsed };
    }
    const detail = isPlainObject(parsed)
      ? JSON.stringify(parsed)
      : redactSecret(rawText.slice(0, 1000) || `HTTP ${response.status}`, apiKey);
    throw new Error(`Monid API HTTP ${response.status} error on ${method} ${url}: ${redactSecret(detail, apiKey)}`);
  }

  return { statusCode: response.status, data: parsed };
}

function extractSchemaPropertyNames(schemaNode) {
  const names = new Set();
  if (isPlainObject(schemaNode) && isPlainObject(schemaNode.properties)) {
    for (const key of Object.keys(schemaNode.properties)) {
      names.add(key);
    }
  }
  return names;
}

function extractPathPlaceholders(endpoint) {
  const names = new Set();
  for (const match of endpoint.matchAll(/\{([a-zA-Z0-9_]+)\}|:([a-zA-Z0-9_]+)/g)) {
    const token = match[1] ?? match[2];
    if (token) names.add(token);
  }
  return names;
}

function isCompositeRunInput(inputObj) {
  const keys = Object.keys(inputObj);
  if (keys.length === 0) return true;
  return keys.every((key) => {
    if (!COMPOSITE_INPUT_KEYS.has(key)) return false;
    const val = inputObj[key];
    return val === undefined || isPlainObject(val);
  });
}

async function resolveRunInput({ rawInputJson, baseUrl, apiKey, provider, endpoint, signal }) {
  let parsed;
  try {
    parsed = JSON.parse(rawInputJson);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON passed to --input: ${msg}`);
  }

  if (parsed === null || parsed === undefined) {
    return {};
  }
  if (!isPlainObject(parsed)) {
    throw new Error("--input must be a JSON object.");
  }

  const keys = Object.keys(parsed);
  if (keys.length === 0) {
    return {};
  }
  if (isCompositeRunInput(parsed)) {
    return parsed;
  }

  const inspectRes = await invokeMonidHttp({
    method: "POST",
    url: `${baseUrl}/v1/inspect`,
    apiKey,
    body: { provider, endpoint },
    signal,
  });

  const inspected = isPlainObject(inspectRes.data) ? inspectRes.data : {};
  const inputSchema = isPlainObject(inspected.input) ? inspected.input : undefined;

  const pathProps = extractSchemaPropertyNames(inputSchema?.pathParams);
  for (const placeholder of extractPathPlaceholders(endpoint)) {
    pathProps.add(placeholder);
  }
  const queryProps = extractSchemaPropertyNames(inputSchema?.queryParams);
  const bodyProps = extractSchemaPropertyNames(inputSchema?.body);

  const hasBodySchema = Boolean(inputSchema?.body);
  const hasQuerySchema = Boolean(inputSchema?.queryParams);
  const hasPathSchema = Boolean(inputSchema?.pathParams);
  const method = typeof inspected.method === "string" ? inspected.method.toUpperCase() : "POST";

  const hasExplicitProps = pathProps.size > 0 || queryProps.size > 0 || bodyProps.size > 0;
  if (!hasExplicitProps) {
    if (hasQuerySchema && !hasBodySchema) {
      return { queryParams: parsed };
    }
    if (hasPathSchema && !hasBodySchema && !hasQuerySchema) {
      return { pathParams: parsed };
    }
    return { body: parsed };
  }

  const defaultToQuery =
    (hasQuerySchema && !hasBodySchema) ||
    ((method === "GET" || method === "DELETE") && (hasQuerySchema || !hasBodySchema));
  const defaultToPath = hasPathSchema && !hasBodySchema && !hasQuerySchema;

  const pathParams = {};
  const queryParams = {};
  const body = {};

  for (const [key, value] of Object.entries(parsed)) {
    if (value === undefined) continue;
    if (pathProps.has(key)) {
      pathParams[key] = value;
    } else if (queryProps.has(key) && !bodyProps.has(key)) {
      queryParams[key] = value;
    } else if (bodyProps.has(key)) {
      body[key] = value;
    } else if (defaultToQuery) {
      queryParams[key] = value;
    } else if (defaultToPath) {
      pathParams[key] = value;
    } else {
      body[key] = value;
    }
  }

  const composite = {};
  if (Object.keys(pathParams).length > 0) composite.pathParams = pathParams;
  if (Object.keys(queryParams).length > 0) composite.queryParams = queryParams;
  if (Object.keys(body).length > 0) composite.body = body;
  return composite;
}

let activeApiKey = "";
let hardTimer = null;

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    await writeStdout(HELP_TEXT);
    return;
  }

  if (!opts.action) {
    throw new Error("--action is required (discover | inspect | run | whoami | balance). Run with --help for usage.");
  }
  if (!VALID_ACTIONS.has(opts.action)) {
    throw new Error(
      `Invalid --action "${opts.action}". Expected one of: discover, inspect, run, whoami, balance.`,
    );
  }

  const hardTimeoutSec = opts.pollTimeoutSec + 30;
  const abortController = new AbortController();
  hardTimer = setTimeout(() => {
    abortController.abort();
    process.stderr.write(
      `[monid-api] Error: Hard process timeout exceeded (${hardTimeoutSec}s). Exiting.\n`,
    );
    process.exit(124);
  }, hardTimeoutSec * 1000);
  if (typeof hardTimer.unref === "function") {
    hardTimer.unref();
  }

  activeApiKey = getApiKey();
  const baseUrl = normalizeBaseUrl(opts.baseUrl);
  const { signal } = abortController;

  switch (opts.action) {
    case "whoami": {
      const res = await invokeMonidHttp({
        method: "GET",
        url: `${baseUrl}/v1/auth/whoami`,
        apiKey: activeApiKey,
        signal,
      });
      await writeStdout(JSON.stringify(res.data, null, 2));
      return;
    }

    case "balance": {
      const res = await invokeMonidHttp({
        method: "GET",
        url: `${baseUrl}/v1/wallet/balance`,
        apiKey: activeApiKey,
        signal,
      });
      await writeStdout(JSON.stringify(res.data, null, 2));
      return;
    }

    case "discover": {
      if (!opts.query.trim()) {
        throw new Error("--query is required when --action is 'discover'.");
      }
      const payload = {
        query: opts.query,
        limit: opts.limit,
      };
      if (opts.freeOnly) {
        payload.tags = ["free"];
      }
      const res = await invokeMonidHttp({
        method: "POST",
        url: `${baseUrl}/v1/discover`,
        apiKey: activeApiKey,
        body: payload,
        signal,
      });
      await writeStdout(JSON.stringify(res.data, null, 2));
      return;
    }

    case "inspect": {
      if (!opts.provider || !opts.endpoint) {
        throw new Error("Both --provider and --endpoint are required when --action is 'inspect'.");
      }
      const res = await invokeMonidHttp({
        method: "POST",
        url: `${baseUrl}/v1/inspect`,
        apiKey: activeApiKey,
        body: {
          provider: opts.provider,
          endpoint: opts.endpoint,
        },
        signal,
      });
      await writeStdout(JSON.stringify(res.data, null, 2));
      return;
    }

    case "run": {
      if (!opts.provider || !opts.endpoint) {
        throw new Error("Both --provider and --endpoint are required when --action is 'run'.");
      }
      const resolvedInput = await resolveRunInput({
        rawInputJson: opts.inputJson,
        baseUrl,
        apiKey: activeApiKey,
        provider: opts.provider,
        endpoint: opts.endpoint,
        signal,
      });

      const runPayload = {
        provider: opts.provider,
        endpoint: opts.endpoint,
        input: resolvedInput,
      };
      if (opts.freeOnly) {
        runPayload.maxCost = 0;
      }

      const initial = await invokeMonidHttp({
        method: "POST",
        url: `${baseUrl}/v1/run`,
        apiKey: activeApiKey,
        body: runPayload,
        allowRunErrorJson: true,
        signal,
      });

      let runData = initial.data;
      const needsPolling =
        initial.statusCode === 202 ||
        (isPlainObject(runData) &&
          typeof runData.status === "string" &&
          !TERMINAL_STATUSES.has(runData.status));

      if (needsPolling) {
        const runId = isPlainObject(runData) && typeof runData.runId === "string" ? runData.runId.trim() : "";
        if (!runId) {
          throw new Error(`Monid returned async HTTP ${initial.statusCode} without a runId.`);
        }

        const deadline = Date.now() + opts.pollTimeoutSec * 1000;
        while (Date.now() < deadline) {
          const waitMs = Math.min(POLL_INTERVAL_MS, Math.max(100, deadline - Date.now()));
          await sleep(waitMs, signal);
          const pollRes = await invokeMonidHttp({
            method: "GET",
            url: `${baseUrl}/v1/runs/${encodeURIComponent(runId)}`,
            apiKey: activeApiKey,
            signal,
          });
          runData = pollRes.data;
          if (isPlainObject(runData) && typeof runData.status === "string" && TERMINAL_STATUSES.has(runData.status)) {
            break;
          }
        }

        const finalStatus = isPlainObject(runData) && typeof runData.status === "string" ? runData.status : "UNKNOWN";
        if (!TERMINAL_STATUSES.has(finalStatus)) {
          throw new Error(
            `Polling timed out after ${opts.pollTimeoutSec}s for runId=${runId} (last status: ${finalStatus}). Resume polling via GET ${baseUrl}/v1/runs/${runId}`,
          );
        }
      }

      await writeStdout(JSON.stringify(runData, null, 2));
      return;
    }
  }
}

let exitCode = 0;
try {
  await main();
} catch (err) {
  exitCode = 1;
  const rawMsg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`[monid-api] Error: ${redactSecret(rawMsg, activeApiKey)}\n`);
} finally {
  if (hardTimer !== null) {
    clearTimeout(hardTimer);
  }
  process.exit(exitCode);
}
