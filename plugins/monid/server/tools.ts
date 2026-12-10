import {
  defineAgentTool,
  type AgentToolDefinition,
  type PluginSettings,
} from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  DEFAULT_MONID_SETTINGS,
  FREE_SOCIAL_ENDPOINTS,
  type MonidSettingsSchema,
  type MonidSettingsValues,
} from "../shared/contracts";
import {
  callMonidDiscoverTool,
  callMonidInspectTool,
  callMonidRunTool,
  callMonidSocialTool,
  callMonidWalletTool,
} from "./client";

export async function readMonidConfig(
  settings: PluginSettings<typeof MonidSettingsSchema>,
): Promise<MonidSettingsValues> {
  const state = await settings.read();
  if (state.status === "ready") {
    return state.values;
  }
  return DEFAULT_MONID_SETTINGS;
}

export function createMonidTools(
  settings: PluginSettings<typeof MonidSettingsSchema>,
): AgentToolDefinition[] {
  const monidSocial = defineAgentTool({
    name: "monid_social",
    title: "Monid Free Social API",
    description:
      "Fast-path for Monid's 17 $0.00 Free Social API endpoints across Reddit, TikTok, and YouTube. Automatically resolves and caches the provider slug. Call with action='inspect' (free) first if unsure of an endpoint's exact input fields, then action='run'.",
    input: z.object({
      endpoint: z.enum(FREE_SOCIAL_ENDPOINTS),
      action: z
        .enum(["run", "inspect"])
        .default("run")
        .describe("Use inspect first (free) if unsure of exact input fields for this endpoint, then run."),
      input: z
        .record(z.string(), z.unknown())
        .default({})
        .describe(
          "Endpoint parameters matching inspect schema (e.g. query, keyword, url, videoId, username, subreddit, limit, cursor).",
        ),
      provider: z
        .string()
        .optional()
        .describe("Optional provider slug override (auto-resolved by default)."),
    }),
    async execute(input, { signal }) {
      const cfg = await readMonidConfig(settings);
      return callMonidSocialTool(cfg, input, signal);
    },
  });

  const monidDiscover = defineAgentTool({
    name: "monid_discover",
    title: "Discover Monid data endpoints",
    description:
      "Search Monid's catalog of 4,400+ data tools by natural-language query (POST /v1/discover, always $0.00 free). Returns ranked (provider, endpoint) pairs with pricing, tags, and operational health.",
    input: z.object({
      query: z.string().min(1),
      limit: z.number().int().min(1).max(40).default(8),
      freeOnlyFilter: z
        .boolean()
        .optional()
        .describe("If true, filter results to $0.00 endpoints."),
    }),
    async execute(input, { signal }) {
      const cfg = await readMonidConfig(settings);
      return callMonidDiscoverTool(cfg, input, signal);
    },
  });

  const monidInspect = defineAgentTool({
    name: "monid_inspect",
    title: "Inspect Monid endpoint",
    description:
      "Inspect input JSON schemas (pathParams, queryParams, body), live pricing, rate-limit notes, and operator guidance for any Monid (provider, endpoint) pair (POST /v1/inspect, always $0.00 free).",
    input: z.object({
      provider: z.string().min(1),
      endpoint: z.string().min(1),
    }),
    async execute(input, { signal }) {
      const cfg = await readMonidConfig(settings);
      return callMonidInspectTool(cfg, input, signal);
    },
  });

  const monidRun = defineAgentTool({
    name: "monid_run",
    title: "Run Monid endpoint",
    description:
      "Execute any Monid (provider, endpoint) pair (POST /v1/run) with automatic 202 async polling. Respects the 'Free Social Only ($0.00 guard)' setting when enabled. Inspect unfamiliar endpoints with monid_inspect before running.",
    input: z.object({
      provider: z.string().min(1),
      endpoint: z.string().min(1),
      input: z.record(z.string(), z.unknown()).default({}),
    }),
    async execute(input, { signal }) {
      const cfg = await readMonidConfig(settings);
      return callMonidRunTool(cfg, input, signal);
    },
  });

  const monidWallet = defineAgentTool({
    name: "monid_wallet",
    title: "Check Monid wallet & status",
    description:
      "Check Monid API key status, authenticated user/workspace identity (whoami), live wallet balance, and free-tier rate limit notes ($0.00 free).",
    input: z.object({}),
    async execute(_input, { signal }) {
      const cfg = await readMonidConfig(settings);
      return callMonidWalletTool(cfg, signal);
    },
  });

  return [monidSocial, monidDiscover, monidInspect, monidRun, monidWallet];
}
