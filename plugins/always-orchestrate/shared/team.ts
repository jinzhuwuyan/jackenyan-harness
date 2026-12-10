/** The metadata key the Orchestrator reads to take over a conversation. */
export const TEAM_KEY = "orchestrator.team";

/** Set by the Orchestrator on implementers, reviewers, sidekicks, and advisors. */
export const WORKER_KEY = "orchestrator.worker";

/** Set by always-orchestrate after nudging a planner that finished a tool-using turn without proposing a plan. */
export const LAST_NUDGED_KEY = "always-orchestrate.lastNudgedPrompt";

/** Per-conversation switch for auto-approving non-blocked tool permissions (defaults to true when absent). */
export const AUTO_APPROVE_KEY = "always-orchestrate.autoApprove";

/**
 * The harness for a new conversation: interactive Lead mode by default so the user can steer and converse at high
 * frequency while dispatching parallel background workers (`dispatch_parallel`) or single reviewed briefs (`delegate`).
 */
export const DEFAULT_TEAM = {
  implementer: { profile: "qwen-code/qwen3.8-flash(openai)", thinking: "xhigh", mode: "default" },
  sidekick: { profile: "qwen-code/qwen3.8-flash(openai)", thinking: "xhigh", mode: "default" },
  reviewer: { profile: "pi/google-ai-ultra/gemini-4-carbon", thinking: "high", mode: "@full" },
  advisor: null,
  workflow: {
    pattern: "lead",
    autoStart: true,
    review: true,
    reviewBy: "reviewer",
    companionReview: true,
    parallel: 4,
  },
  preset: null,
  locale: "en",
} as const;

export function metadataRecord(metadata: object | null | undefined): Record<string, unknown> {
  if (metadata && typeof metadata === "object") return metadata as Record<string, unknown>;
  return {};
}

/** A conversation that already chose a team, or an agent the Orchestrator started itself. */
export function leaveAlone(metadata: object | null | undefined): boolean {
  const record = metadataRecord(metadata);
  return Object.prototype.hasOwnProperty.call(record, TEAM_KEY) || Object.prototype.hasOwnProperty.call(record, WORKER_KEY);
}
