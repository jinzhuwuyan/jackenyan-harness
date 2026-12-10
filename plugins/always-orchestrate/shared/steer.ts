import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const STEER_CARD_KIND = "always-orchestrate.steer";
export const STEER_CARD_VERSION = 1;

/** Paseo first-class non-ACP providers that natively implement `agent.session.steerActiveTurn`. */
export const NATIVE_STEER_PROVIDERS = new Set(["opencode", "pi", "claude", "codex"]);

export function hasNativeSteer(provider: string | null | undefined): boolean {
  if (!provider) return false;
  const base = provider.split("/")[0]?.trim() ?? "";
  return NATIVE_STEER_PROVIDERS.has(base);
}

export const SteerStatusSchema = z.enum([
  "armed",
  "injected",
  "steered_natively",
  "delivered",
  "withdrawn",
  "cancelled",
]);
export type SteerStatus = z.infer<typeof SteerStatusSchema>;

export const SteerTimelineDataSchema = z.object({
  id: z.string(),
  message: z.string(),
  status: SteerStatusSchema,
  createdAt: z.number(),
});
export type SteerTimelineData = z.infer<typeof SteerTimelineDataSchema>;

export const SteerItemSchema = z.object({
  id: z.string(),
  message: z.string(),
  createdAt: z.number(),
});
export type SteerItem = z.infer<typeof SteerItemSchema>;

export const ActiveWorkerItemSchema = z.object({
  agentId: z.string(),
  taskId: z.string(),
  title: z.string(),
  role: z.enum(["implementer", "reviewer", "research"]),
  state: z.enum(["running", "done", "failed", "cancelled"]),
  startedAt: z.number(),
});
export type ActiveWorkerItem = z.infer<typeof ActiveWorkerItemSchema>;

export const pushSteerRpc = defineRpc({
  name: "always-orchestrate.steer.push",
  input: z.object({
    agentId: z.string().min(1),
    message: z.string().trim().min(1),
  }),
  output: z.object({
    mode: z.enum(["sent_immediately", "steered_natively", "armed"]),
    pendingCount: z.number().int(),
  }),
});

export const clearSteerRpc = defineRpc({
  name: "always-orchestrate.steer.clear",
  input: z.object({
    agentId: z.string().min(1),
    id: z.string().optional(),
  }),
  output: z.object({
    pendingCount: z.number().int(),
  }),
});

export const steerWorkerUiRpc = defineRpc({
  name: "always-orchestrate.worker.steer",
  input: z.object({
    leadId: z.string().min(1),
    workerId: z.string().min(1),
    message: z.string().trim().min(1),
    mode: z.enum(["queue", "interrupt"]).default("queue"),
  }),
  output: z.object({ ok: z.boolean() }),
});

export const cancelWorkerUiRpc = defineRpc({
  name: "always-orchestrate.worker.cancel",
  input: z.object({
    workerId: z.string().min(1),
  }),
  output: z.object({ ok: z.boolean() }),
});

/** Window hygiene: archive every finished orchestration window that is still cluttering the sidebar. */
export const cleanFinishedWorkersRpc = defineRpc({
  name: "always-orchestrate.window.clean",
  input: z.object({}),
  output: z.object({
    archivedCount: z.number().int(),
  }),
});

/** Window hygiene: give active top-level conversations whose tab still shows a raw/truncated prompt a concise title. */
export const renameTruncatedAgentsRpc = defineRpc({
  name: "always-orchestrate.window.rename",
  input: z.object({}),
  output: z.object({
    renamedCount: z.number().int(),
  }),
});

export const watchSteersSub = defineSubscription({
  name: "always-orchestrate.steer.watch",
  input: z.object({
    agentId: z.string().min(1),
  }),
  event: z.object({
    items: z.array(SteerItemSchema),
    workers: z.array(ActiveWorkerItemSchema),
  }),
});
