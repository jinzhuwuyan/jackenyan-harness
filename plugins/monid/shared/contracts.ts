import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const DEFAULT_MONID_BASE_URL = "https://api.monid.ai";
export const MONID_API_KEYS_URL = "https://app.monid.ai/access/api-keys";

export const FREE_SOCIAL_ENDPOINTS = [
  "/free/reddit/search",
  "/free/reddit/subreddit-posts",
  "/free/reddit/post",
  "/free/reddit/comments",
  "/free/reddit/user",
  "/free/tiktok/search",
  "/free/tiktok/profile",
  "/free/tiktok/videos",
  "/free/tiktok/video",
  "/free/tiktok/comments",
  "/free/tiktok/transcript",
  "/free/youtube/search",
  "/free/youtube/video",
  "/free/youtube/transcript",
  "/free/youtube/comments",
  "/free/youtube/channel",
  "/free/youtube/channel-videos",
  "/free/instagram/profile",
  "/free/instagram/posts",
  "/free/instagram/reels",
  "/free/instagram/comments",
  "/free/linkedin/search",
] as const;

export type FreeSocialEndpoint = (typeof FREE_SOCIAL_ENDPOINTS)[number];

export const MonidKeySourceSchema = z.enum(["settings", "env", "none"]);
export type MonidKeySource = z.output<typeof MonidKeySourceSchema>;

export const MonidSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  freeOnly: z.boolean().default(true),
  apiKeyOverride: z.string().default(""),
  baseUrl: z.string().default(DEFAULT_MONID_BASE_URL),
  pollTimeoutSec: z.number().int().min(5).max(180).default(60),
  backgroundAgents: z.boolean().default(true),
});

export type MonidSettingsValues = z.output<typeof MonidSettingsSchema>;

export const DEFAULT_MONID_SETTINGS: MonidSettingsValues = {
  enabled: true,
  freeOnly: true,
  apiKeyOverride: "",
  baseUrl: DEFAULT_MONID_BASE_URL,
  pollTimeoutSec: 60,
  backgroundAgents: true,
};

export const monidSettings = defineSettings({
  id: "general",
  scope: "host",
  version: 1,
  schema: MonidSettingsSchema,
});

export const monidStatusRpc = defineRpc({
  name: "monid.status",
  input: z.object({}),
  output: z.object({
    hasKey: z.boolean(),
    keySource: MonidKeySourceSchema,
    maskedKey: z.string(),
    baseUrl: z.string(),
    freeOnly: z.boolean(),
    ok: z.boolean(),
    identity: z.string().optional(),
    balanceText: z.string().optional(),
    error: z.string().optional(),
  }),
});

export type MonidStatus = z.output<typeof monidStatusRpc.output>;
