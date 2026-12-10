import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { defineAgentTool, execCommand, type PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  cancelWorkerUiRpc,
  cleanFinishedWorkersRpc,
  clearSteerRpc,
  hasNativeSteer,
  pushSteerRpc,
  renameTruncatedAgentsRpc,
  STEER_CARD_KIND,
  STEER_CARD_VERSION,
  steerWorkerUiRpc,
  watchSteersSub,
  type ActiveWorkerItem,
  type SteerItem,
  type SteerStatus,
} from "./shared/steer";
import { AUTO_APPROVE_KEY, DEFAULT_TEAM, LAST_NUDGED_KEY, TEAM_KEY, WORKER_KEY, leaveAlone, metadataRecord } from "./shared/team";

const PATTERN_KEY = "orchestrator.pattern";
const PROPOSE_PLAN_TOOL = "propose_plan";
const DISPATCH_PARALLEL_TOOL = "dispatch_parallel";
const LIST_WORKERS_TOOL = "list_workers";
const STEER_WORKER_TOOL = "steer_worker";
const CANCEL_WORKER_TOOL = "cancel_worker";
const PLAN_JSON = /"tasks"\s*:/;
const NUDGE_PREFIX = "[Orchestrator]";
const WORKER_TIMEOUT_MS = 30 * 60_000;
const REVIEW_TIMEOUT_MS = 15 * 60_000;

const PARENT_AGENT_ID_LABEL = "paseo.parent-agent-id";
const AUTO_TITLED_KEY = "always-orchestrate.autoTitled";
const AGENT_ID_RE = /^[0-9a-f-]{36}$/i;
const CLI_TIMEOUT_MS = 8_000;
const RAW_TITLE_MAX_CHARS = 22;
const TARGET_TITLE_MAX_CHARS = 18;
const PREFIX_PROBE_CHARS = 14;
const ROLE_TITLE_RE = /^\[(research|implementer|reviewer|auto-review)\]/i;
const URL_RE = /https?:\/\/\S+/gi;

const TITLE_FILLER_PREFIXES = [
  "请帮我",
  "帮我",
  "麻烦帮我",
  "麻烦",
  "请问一下",
  "请问",
  "我需要",
  "我现在",
  "我要",
  "我想",
  "能不能",
  "能否",
  "目前",
  "现在",
  "正在用",
  "正在",
  "下面教你",
  "接下来",
  "首先",
];

const TOPIC_HINTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bpaseo\b/i, "Paseo"],
  [/\bmonid\b/i, "Monid"],
  [/\b(asr|语音|语料|转写)\b/i, "ASR"],
  [/\bbabycare\b/i, "BabyCare"],
  [/\bhermes\b/i, "Hermes"],
  [/\b(qwen|千问)\b/i, "Qwen"],
  [/\bminimax\b/i, "MiniMax"],
  [/\b(usage|用量|额度|quota|token\s*plan)\b/i, "用量"],
  [/\b(gemini|antigravity|stitch|genkit)\b/i, "Google AI"],
  [/\b(openclaw)\b/i, "环境"],
  [/\b(centos|linux|ssh|服务器|部署)\b/i, "运维"],
  [/\b(svg|动图|视频|短视频|ui|前端)\b/i, "创作"],
  [/\b(llm|大模型|模型|训练)\b/i, "模型"],
];

/** Modes that bypass Paseo's permission hook inside the CLI; interactive leads use hook-interceptable modes instead. */
const BYPASS_HOOK_MODES = new Set(["full-access", "yolo", "bypassPermissions", "fullAccess"]);

/** Same write-tool matcher as Orchestrator so planner/reviewer/research write requests are never auto-allowed. */
const WRITING_TOOL =
  /^(write|edit|multiedit|multi_edit|notebookedit|notebook_edit|str_replace|str_replace_editor|apply_patch|apply_diff|patch|create_file|write_file|edit_file|delete_file)$/i;

const ORCHESTRATOR_PROMPT_PREFIXES = [
  NUDGE_PREFIX,
  "[Live Steering]",
  "[Parallel Worker Done]",
  "[Parallel Worker Failed]",
  "Follow-up turn-end check:",
  "A reminder of your role",
  "Your answer cannot be used:",
  "Before any code, a reviewer checked your plan",
  "Review task ",
];

const PLAN_HANDOFF_NUDGE = `${NUDGE_PREFIX} You are the read-only planner for this conversation. Do NOT use Cursor's built-in Create Plan tool or write .plan.md files, and do not stop after a prose plan.

Submit your complete, self-contained plan right now by calling the \`${PROPOSE_PLAN_TOOL}\` tool (with \`goal\`, \`decisions\`, \`tasks\` [{ \`id\`, \`title\`, \`files\`, \`instructions\`, \`verify\`, \`dependsOn\`, \`acceptance\` }], \`acceptance\`, and \`outOfScope\`) so the Orchestrator can automatically start the implementer and reviewer loop.

If you genuinely do not have the \`${PROPOSE_PLAN_TOOL}\` tool available, reply with ONLY a \`\`\`json code block matching that exact schema. If you need clarification from the user before planning, ask in one sentence ending with \`?\`.`;

const PARALLEL_LEAD_INSTRUCTIONS = `Provider-agnostic Global Steering & Multi-Agent Parallel Lead mode:
- Keep your own turns ultra-short and responsive so you return to idle within seconds and the user can steer, pivot, or add requirements at any time.
- Offload multi-step research, implementation, and review into isolated agent contexts via \`${DISPATCH_PARALLEL_TOOL}\` in ONE batch (if MCP tools are deferred in your provider, search for \`dispatch_parallel\` via tool_search first).
- After calling \`${DISPATCH_PARALLEL_TOOL}\`, end your turn immediately with a concise status list; each isolated-context worker queues its result (and optional auto-review verdict) back as soon as it finishes.
- If you receive a \`[LIVE USER STEERING — PIVOT IMMEDIATELY]\` message mid-turn via a tool response, immediately follow the user's new direction without repeating aborted work.
- While workers run, use \`${LIST_WORKERS_TOOL}\`, \`${STEER_WORKER_TOOL}\` (\`queue\` or single-worker \`interrupt\`), and \`${CANCEL_WORKER_TOOL}\` to steer individual background workers without interrupting other workers.
- For multiple concurrent \`implementer\` tasks, assign strictly disjoint \`files\` to avoid edit conflicts.`;

const ParallelTaskSchema = z.object({
  id: z.string().trim().min(1).max(40),
  title: z.string().trim().min(1).max(120),
  role: z.enum(["implementer", "reviewer", "research"]).default("implementer"),
  files: z.array(z.string().trim().min(1)).default([]),
  prompt: z.string().trim().min(1),
});

const DispatchParallelInputSchema = z.object({
  tasks: z.array(ParallelTaskSchema).min(1).max(8),
  autoReview: z.boolean().default(true),
  keepOpen: z.boolean().default(false),
});

const ListWorkersInputSchema = z.object({
  includeFinished: z.boolean().default(true),
});

const SteerWorkerInputSchema = z.object({
  agentId: z.string().trim().min(1),
  message: z.string().trim().min(1),
  mode: z.enum(["queue", "interrupt"]).default("queue"),
});

const CancelWorkerInputSchema = z.object({
  agentId: z.string().trim().min(1),
  reason: z.string().trim().optional(),
});

type ParallelRole = z.infer<typeof ParallelTaskSchema>["role"];
type PaseoApi = Parameters<Parameters<typeof defineAgentTool>[0]["execute"]>[1]["paseo"];
type AgentHandle = ReturnType<PaseoApi["agents"]["ref"]>;
type FinishResult = Awaited<ReturnType<AgentHandle["waitForFinish"]>>;

interface TrackedWorker {
  agentId: string;
  leadId: string;
  workspaceId: string;
  taskId: string;
  title: string;
  role: ParallelRole;
  files: string[];
  autoReview: boolean;
  keepOpen: boolean;
  startedAt: number;
  state: "running" | "done" | "failed" | "cancelled";
  watching: boolean;
}

function resolvePaseoCli(): string {
  const fromEnv = process.env.PASEO_CLI?.trim();
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const localBin = join(homedir(), ".local", "bin", process.platform === "win32" ? "paseo.cmd" : "paseo");
  if (existsSync(localBin)) return localBin;
  return process.platform === "win32" ? "paseo.cmd" : "paseo";
}

async function renameAgentViaCli(agentId: string, newTitle: string): Promise<boolean> {
  const trimmed = newTitle.trim();
  if (!AGENT_ID_RE.test(agentId) || !trimmed) return false;
  try {
    await execCommand(resolvePaseoCli(), ["agent", "update", agentId, "--name", trimmed], {
      timeout: CLI_TIMEOUT_MS,
    });
    return true;
  } catch (error: unknown) {
    console.error(`always-orchestrate: failed to rename agent ${agentId}`, error);
    return false;
  }
}

function isSubWorkerSnapshot(agent: {
  title?: string | null;
  labels?: Record<string, string> | null;
  metadata?: Record<string, unknown> | null;
}): boolean {
  const labels = agent.labels ?? {};
  const meta = metadataRecord(agent.metadata as object | null | undefined);
  if (typeof labels["orchestrator.role"] === "string") return true;
  if (typeof labels[PARENT_AGENT_ID_LABEL] === "string") return true;
  if (Object.prototype.hasOwnProperty.call(meta, WORKER_KEY)) return true;
  if (ROLE_TITLE_RE.test((agent.title ?? "").trim())) return true;
  return false;
}

function isRawOrTruncatedTitle(title: string | null | undefined, firstUserPrompt?: string): boolean {
  const t = (title ?? "").trim();
  if (!t) return true;
  if (t.length > RAW_TITLE_MAX_CHARS) return true;
  if (/https?:\/\//i.test(t) || /[\r\n`{}]/.test(t) || t.startsWith("\"")) return true;
  if (firstUserPrompt) {
    const cleanPrompt = firstUserPrompt.trim().replace(/\s+/g, " ");
    if (cleanPrompt.length >= PREFIX_PROBE_CHARS) {
      const probe = cleanPrompt.slice(0, PREFIX_PROBE_CHARS);
      if (t.replace(/\s+/g, " ").startsWith(probe)) return true;
    }
  }
  return false;
}

function deriveConciseTitle(userText: string, assistantText: string): string {
  const raw = userText.trim() || assistantText.trim();
  if (!raw) return "";

  let urlDomain = "";
  const urlMatch = raw.match(/https?:\/\/([^/\s?#]+)/i);
  if (urlMatch?.[1]) {
    const host = urlMatch[1].replace(/^www\./i, "").split(".")[0] ?? "";
    if (host && host.length <= 12) {
      urlDomain = host.charAt(0).toUpperCase() + host.slice(1);
    }
  }

  // Prefer an explicit Markdown heading from assistant reply when the user prompt was mostly code/URL/log dump.
  let cleaned = raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(URL_RE, " ")
    .replace(/[`*_#>[\]()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (cleaned.length < 4 && assistantText) {
    const heading = assistantText
      .split(/\r?\n/)
      .map((line) => line.replace(/^#+\s*/, "").replace(/[`*_]/g, "").trim())
      .find((line) => line.length >= 4 && line.length <= 24);
    if (heading) cleaned = heading;
  }

  // Take the first meaningful clause.
  const clause =
    cleaned
      .split(/[。！？!?\n；;，,]/)
      .map((part) => part.trim())
      .find((part) => part.length >= 4) ?? cleaned;

  let core = clause;
  for (const filler of TITLE_FILLER_PREFIXES) {
    if (core.startsWith(filler) && core.length > filler.length + 2) {
      core = core.slice(filler.length).trim();
    }
  }
  core = core.replace(/^[：:、，,\-\s]+|[。！？!?，,、：:\-\s]+$/g, "").trim();
  if (!core) core = urlDomain ? `${urlDomain} 接入与配置` : "会话任务";

  let prefix = "";
  for (const [pattern, label] of TOPIC_HINTS) {
    if (pattern.test(raw)) {
      prefix = label;
      break;
    }
  }
  if (!prefix && urlDomain) prefix = urlDomain;

  if (prefix && !core.toLowerCase().startsWith(prefix.toLowerCase()) && !core.includes("：")) {
    const budget = Math.max(6, TARGET_TITLE_MAX_CHARS - prefix.length - 1);
    const clippedCore = core.length > budget ? core.slice(0, budget).trim() : core;
    return `${prefix}：${clippedCore}`;
  }

  return core.length > TARGET_TITLE_MAX_CHARS ? core.slice(0, TARGET_TITLE_MAX_CHARS).trim() : core;
}

async function readLatestAssistantMessage(handle: AgentHandle): Promise<string | null> {
  try {
    const page = await handle.timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
    const texts = page.entries
      .map(({ item }) => item)
      .filter((item): item is Extract<typeof item, { type: "assistant_message" }> => item.type === "assistant_message")
      .map((item) => item.text.trim())
      .filter(Boolean);
    return texts.length > 0 ? texts.join("\n\n") : null;
  } catch {
    return null;
  }
}

/**
 * Waits until an agent turn genuinely finishes (`idle` / `error` / `timeout`), looping past
 * transient `status === "permission"` pauses that `agent.permission.before` auto-approves in ~2ms.
 */
async function waitUntilTurnSettles(handle: AgentHandle, timeoutMs: number): Promise<FinishResult> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const remaining = Math.max(1_000, deadline - Date.now());
    const res = await handle.waitForFinish(remaining);
    if (res.status !== "permission" || Date.now() >= deadline) {
      if (res.status === "idle" && !res.lastMessage?.trim()) {
        const fallbackMsg = await readLatestAssistantMessage(handle);
        if (fallbackMsg) return { ...res, lastMessage: fallbackMsg };
      }
      return res;
    }

    // Give `agent.permission.before` time to auto-approve and resume the turn.
    await new Promise((resolve) => setTimeout(resolve, 450));
    const snap = await handle.refresh().then(() => handle.current(), () => null);
    if (!snap || snap.archivedAt) return res;

    if (snap.status === "idle") {
      const lastMessage = res.lastMessage?.trim() ? res.lastMessage : await readLatestAssistantMessage(handle);
      return {
        status: "idle",
        final: snap,
        error: null,
        lastMessage: lastMessage ?? null,
      };
    }

    const pendingCount = snap.pendingPermissions?.length ?? 0;
    if (pendingCount > 0 && snap.status !== "running") {
      // Blocked on a manual permission (for example, a read-only worker denied auto-write).
      return res;
    }
  }
}

function isWriteRequest(request: { name: string; detail?: unknown }): boolean {
  const detail = (request.detail as { type?: unknown } | undefined)?.type;
  const name = request.name.split(/[.:/]|__/).at(-1) ?? "";
  return detail === "edit" || detail === "write" || WRITING_TOOL.test(name);
}

function patternOf(metadata: Record<string, unknown>): string {
  const fixed = metadata[PATTERN_KEY];
  if (typeof fixed === "string") return fixed;
  const team = metadataRecord(metadata[TEAM_KEY] as object | null | undefined);
  const workflow = metadataRecord(team.workflow as object | null | undefined);
  return typeof workflow.pattern === "string" ? workflow.pattern : "lead";
}

function sanitizeNativeSteerText(text: string): string {
  return text.trimStart().startsWith("/") ? `[Steer] ${text}` : text;
}

function workerConfigFor(role: ParallelRole): { provider: string; thinkingOptionId: string; modeId?: string } {
  if (role === "reviewer") {
    return { provider: "pi/google-ai-ultra/gemini-4-carbon", thinkingOptionId: "high" };
  }
  if (role === "research") {
    return { provider: "qwen-code/qwen3.8-flash(openai)", thinkingOptionId: "low", modeId: "plan" };
  }
  return { provider: "qwen-code/qwen3.8-flash(openai)", thinkingOptionId: "xhigh", modeId: "default" };
}

function buildWorkerPrompt(task: z.infer<typeof ParallelTaskSchema>): string {
  const filesLine = task.files.length > 0 ? `\nAllowed files (do not modify other files): ${task.files.join(", ")}` : "";
  const roleRule =
    task.role === "implementer"
      ? "You are a parallel implementer worker in an isolated context. Complete your bounded task directly, run verification, do not commit, and end with a concise summary of changed files and verification results."
      : task.role === "reviewer"
        ? "You are an independent read-only reviewer in an isolated context. Do not modify files. Check correctness, edge cases, and acceptance criteria, and end with a concise verdict and actionable findings."
        : "You are a read-only parallel researcher in an isolated context. Do not modify files. Gather concrete evidence with file paths and line numbers and return a concise summary.";
  return `${roleRule}${filesLine}\n\nTask (${task.id}): ${task.title}\n\n${task.prompt}`;
}

function normalizeFilePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
}

function findImplementerFileConflict(tasks: readonly z.infer<typeof ParallelTaskSchema>[]): string | null {
  const implementers = tasks.filter((task) => task.role === "implementer");
  if (implementers.length <= 1) return null;
  const ownerByFile = new Map<string, string>();
  for (const task of implementers) {
    for (const file of task.files) {
      const key = normalizeFilePath(file);
      const prev = ownerByFile.get(key);
      if (prev && prev !== task.id) {
        return `File "${file}" is assigned to both implementer task "${prev}" and "${task.id}". Assign strictly disjoint files for concurrent implementers.`;
      }
      ownerByFile.set(key, task.id);
    }
  }
  return null;
}

export default function contribute(server: PluginServerContext) {
  const inFlight = new Set<string>();
  const titlingInFlight = new Set<string>();
  const workers = new Map<string, TrackedWorker>();
  const pendingSteers = new Map<string, SteerItem[]>();
  const steerListeners = new Map<string, Set<() => void>>();

  function getSteers(agentId: string): SteerItem[] {
    return pendingSteers.get(agentId) ?? [];
  }

  function workersOf(leadId: string): ActiveWorkerItem[] {
    return [...workers.values()]
      .filter((entry) => entry.leadId === leadId)
      .map(({ agentId, taskId, title, role, state, startedAt }) => ({
        agentId,
        taskId,
        title,
        role,
        state,
        startedAt,
      }));
  }

  function notifyLeadOrAgent(agentId: string): void {
    const listeners = steerListeners.get(agentId);
    if (!listeners) return;
    for (const listener of listeners) listener();
  }

  function popAllSteers(agentId: string): SteerItem[] {
    const items = pendingSteers.get(agentId);
    if (!items || items.length === 0) return [];
    pendingSteers.delete(agentId);
    notifyLeadOrAgent(agentId);
    return items;
  }

  function formatSteers(items: readonly SteerItem[]): string {
    return items.map((item, idx) => (items.length > 1 ? `${idx + 1}. ${item.message}` : item.message)).join("\n\n");
  }

  async function writeSteerTimeline(paseo: PaseoApi, agentId: string, item: SteerItem, status: SteerStatus): Promise<void> {
    await paseo.agents
      .ref(agentId)
      .timeline.append({
        type: "plugin",
        id: `steer-${item.id}`,
        kind: STEER_CARD_KIND,
        version: STEER_CARD_VERSION,
        data: {
          id: item.id,
          message: item.message,
          status,
          createdAt: item.createdAt,
        },
      })
      .catch(() => undefined);
  }

  server.handle(pushSteerRpc, async ({ agentId, message }, { paseo }) => {
    const handle = paseo.agents.ref(agentId);
    const snapshot = await handle.refresh().then(() => handle.current(), () => null);
    if (!snapshot || snapshot.status === "idle") {
      await handle.send(message);
      return { mode: "sent_immediately" as const, pendingCount: 0 };
    }
    if (hasNativeSteer(snapshot.provider)) {
      await handle.send(sanitizeNativeSteerText(message), { activeTurnBehavior: "steer" });
      return { mode: "steered_natively" as const, pendingCount: 0 };
    }
    await handle.setOptions({ auto_accept: false }).catch(() => undefined);

    const item: SteerItem = { id: randomUUID().slice(0, 8), message, createdAt: Date.now() };
    const list = pendingSteers.get(agentId) ?? [];
    list.push(item);
    pendingSteers.set(agentId, list);
    await writeSteerTimeline(paseo, agentId, item, "armed");
    notifyLeadOrAgent(agentId);
    return { mode: "armed" as const, pendingCount: list.length };
  });

  server.handle(clearSteerRpc, async ({ agentId, id }, { paseo }) => {
    const current = getSteers(agentId);
    if (!id) {
      pendingSteers.delete(agentId);
      await Promise.all(current.map((item) => writeSteerTimeline(paseo, agentId, item, "withdrawn")));
      notifyLeadOrAgent(agentId);
      return { pendingCount: 0 };
    }
    const removed = current.filter((item) => item.id === id);
    const next = current.filter((item) => item.id !== id);
    if (next.length === 0) pendingSteers.delete(agentId);
    else pendingSteers.set(agentId, next);
    await Promise.all(removed.map((item) => writeSteerTimeline(paseo, agentId, item, "withdrawn")));
    notifyLeadOrAgent(agentId);
    return { pendingCount: next.length };
  });

  server.handle(steerWorkerUiRpc, async ({ leadId, workerId, message, mode }, { paseo }) => {
    const tracked = workers.get(workerId);
    const workerHandle = paseo.agents.ref(workerId);
    const snapshot = await workerHandle.refresh().then(() => workerHandle.current(), () => null);
    if (!snapshot || snapshot.archivedAt) return { ok: false };

    if (mode === "queue" && snapshot.status === "running") {
      if (hasNativeSteer(snapshot.provider)) {
        await workerHandle.send(`[Lead Steering] ${message}`, {
          sourceAgentId: leadId,
          activeTurnBehavior: "steer",
        });
      } else {
        await workerHandle.setOptions({ auto_accept: false }).catch(() => undefined);
        const item: SteerItem = { id: randomUUID().slice(0, 8), message, createdAt: Date.now() };
        const list = pendingSteers.get(workerId) ?? [];
        list.push(item);
        pendingSteers.set(workerId, list);
        await writeSteerTimeline(paseo, workerId, item, "armed");
        notifyLeadOrAgent(workerId);
      }
    } else {
      await workerHandle.send(`[Lead Steering] ${message}`, {
        sourceAgentId: leadId,
        activeTurnBehavior: mode,
      });
    }
    if (tracked && tracked.state !== "cancelled") {
      tracked.state = "running";
      watchWorker(tracked, paseo);
      notifyLeadOrAgent(tracked.leadId);
    }
    return { ok: true };
  });

  server.handle(cancelWorkerUiRpc, async ({ workerId }, { paseo }) => {
    const tracked = workers.get(workerId);
    if (tracked) {
      tracked.state = "cancelled";
      notifyLeadOrAgent(tracked.leadId);
    }
    await paseo.agents.ref(workerId).archive().catch(() => undefined);
    return { ok: true };
  });

  server.handle(cleanFinishedWorkersRpc, async (_input, { paseo }) => {
    const listed = await paseo.agents.list({ includeBackground: true, page: { limit: 200 } }).catch(() => null);
    if (!listed) return { archivedCount: 0 };
    let archivedCount = 0;
    for (const entry of listed.entries) {
      const snap = entry.agent;
      if (!snap || snap.archivedAt) continue;
      if (snap.status === "running") continue;
      if (!isSubWorkerSnapshot(snap)) continue;
      const ok = await paseo.agents
        .ref(snap.id)
        .archive()
        .then(() => true, () => false);
      if (ok) archivedCount += 1;
    }
    return { archivedCount };
  });

  server.handle(renameTruncatedAgentsRpc, async (_input, { paseo }) => {
    const listed = await paseo.agents.list({ page: { limit: 200 } }).catch(() => null);
    if (!listed) return { renamedCount: 0 };
    let renamedCount = 0;
    for (const entry of listed.entries) {
      const snap = entry.agent;
      if (!snap || snap.archivedAt) continue;
      if (isSubWorkerSnapshot(snap)) continue;
      if (!isRawOrTruncatedTitle(snap.title)) continue;

      const handle = paseo.agents.ref(snap.id);
      const page = await handle.timeline.refetch({ direction: "tail", limit: 2, wholeTurns: true }).catch(() => null);
      const items = page?.entries.map(({ item }) => item) ?? [];
      const firstUser = items.find((i): i is Extract<typeof i, { type: "user_message" }> => i.type === "user_message")?.text ?? snap.title ?? "";
      const firstAssistant =
        items.find((i): i is Extract<typeof i, { type: "assistant_message" }> => i.type === "assistant_message")?.text ?? "";
      const nextTitle = deriveConciseTitle(firstUser, firstAssistant);
      if (!nextTitle || nextTitle === (snap.title ?? "").trim()) continue;
      if (await renameAgentViaCli(snap.id, nextTitle)) {
        await handle.setMetadata({ [AUTO_TITLED_KEY]: nextTitle }).catch(() => undefined);
        renamedCount += 1;
      }
    }
    return { renamedCount };
  });

  server.handle(watchSteersSub, async ({ agentId }, { push, signal }) => {
    const send = () => {
      void push({ items: [...getSteers(agentId)], workers: workersOf(agentId) }).catch(() => undefined);
    };
    let listeners = steerListeners.get(agentId);
    if (!listeners) {
      listeners = new Set();
      steerListeners.set(agentId, listeners);
    }
    listeners.add(send);
    send();
    await new Promise<void>((resolve) => {
      if (signal.aborted) resolve();
      else signal.addEventListener("abort", () => resolve(), { once: true });
    });
    listeners.delete(send);
    if (listeners.size === 0) steerListeners.delete(agentId);
  });

  const cleanupSteers = async ({ agent }: { agent: { id: string } }) => {
    if (pendingSteers.delete(agent.id)) notifyLeadOrAgent(agent.id);
  };
  server.addHook("agent.archive.after", cleanupSteers);
  server.addHook("agent.close.after", cleanupSteers);

  async function runAutoReview(tracked: TrackedWorker, implementerSummary: string, paseo: PaseoApi): Promise<string> {
    const filesScope = tracked.files.length > 0 ? `Expected files: ${tracked.files.join(", ")}\n` : "";
    const reviewPrompt =
      `You are an independent read-only reviewer. Do NOT modify any files.\n` +
      `Inspect the current working tree changes (e.g. git status / git diff) for task "${tracked.taskId}: ${tracked.title}".\n` +
      `${filesScope}` +
      `Implementer summary:\n"""\n${implementerSummary.slice(0, 2000)}\n"""\n\n` +
      `Reply concisely with: Verdict (OK or CHANGES_REQUESTED) and any blocking findings with file:line.`;
    const reviewer = await paseo.workspaces.ref(tracked.workspaceId).agents.create({
      config: workerConfigFor("reviewer"),
      title: `[auto-review] ${tracked.title}`,
      prompt: reviewPrompt,
      parent: tracked.leadId,
      background: false,
      labels: { "orchestrator.role": "reviewer", "always-orchestrate.task": tracked.taskId },
      metadata: { [WORKER_KEY]: "reviewer", [AUTO_APPROVE_KEY]: true },
    });
    try {
      const reviewResult = await waitUntilTurnSettles(reviewer, REVIEW_TIMEOUT_MS);
      const verdict =
        reviewResult.status === "idle"
          ? (reviewResult.lastMessage?.trim() || "(no review text)")
          : `Review ended with status=${reviewResult.status}${reviewResult.error ? `: ${reviewResult.error}` : ""}`;
      return verdict.length > 2000 ? `${verdict.slice(0, 2000)}\n...(truncated)` : verdict;
    } finally {
      if (!tracked.keepOpen) {
        await reviewer.archive().catch(() => undefined);
      }
    }
  }

  function watchWorker(tracked: TrackedWorker, paseo: PaseoApi): void {
    if (tracked.watching) return;
    tracked.watching = true;
    const workerHandle = paseo.agents.ref(tracked.agentId);
    const leadHandle = paseo.agents.ref(tracked.leadId);
    void waitUntilTurnSettles(workerHandle, WORKER_TIMEOUT_MS)
      .then(async (result) => {
        tracked.watching = false;
        if (tracked.state === "cancelled") return;
        tracked.state = result.status === "idle" ? "done" : "failed";
        notifyLeadOrAgent(tracked.leadId);
        const summary =
          result.status === "idle"
            ? (result.lastMessage?.trim() || "(no text output)")
            : `Worker ended with status=${result.status}${result.error ? `: ${result.error}` : ""}`;
        const clipped = summary.length > 4000 ? `${summary.slice(0, 4000)}\n...(truncated)` : summary;
        let reviewBlock = "";
        if (tracked.state === "done" && tracked.role === "implementer" && tracked.autoReview) {
          try {
            const verdict = await runAutoReview(tracked, clipped, paseo);
            reviewBlock = `\n\n[Auto-Review (${workerConfigFor("reviewer").provider})]\n${verdict}`;
          } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            reviewBlock = `\n\n[Auto-Review Failed]: ${msg}`;
          }
        }
        const report = `[Parallel Worker Done] ${tracked.taskId} (${tracked.role}: ${tracked.title}) [agent=${tracked.agentId}]\n\n${clipped}${reviewBlock}`;
        await leadHandle
          .send(report, { sourceAgentId: tracked.agentId, activeTurnBehavior: "queue" })
          .catch((error: unknown) => console.error(`always-orchestrate: failed to report worker ${tracked.agentId}`, error));
        if (!tracked.keepOpen) {
          await workerHandle.archive().catch(() => undefined);
        }
      })
      .catch(async (error: unknown) => {
        tracked.watching = false;
        if (tracked.state === "cancelled") return;
        tracked.state = "failed";
        notifyLeadOrAgent(tracked.leadId);
        const msg = error instanceof Error ? error.message : String(error);
        await leadHandle
          .send(`[Parallel Worker Failed] ${tracked.taskId} (${tracked.role}: ${tracked.title}) [agent=${tracked.agentId}]: ${msg}`, {
            sourceAgentId: tracked.agentId,
            activeTurnBehavior: "queue",
          })
          .catch(() => undefined);
        if (!tracked.keepOpen) {
          await workerHandle.archive().catch(() => undefined);
        }
      });
  }

  const dispatchParallel = defineAgentTool({
    name: DISPATCH_PARALLEL_TOOL,
    title: "Dispatch parallel workers",
    description:
      "Spawns 1-8 independent background workers concurrently in isolated contexts (implementer / reviewer / research), auto-archives them on completion, and returns immediately so the Lead stays idle for high-frequency user steering.",
    input: DispatchParallelInputSchema,
    async execute({ tasks, autoReview, keepOpen }, { agent, paseo }) {
      const conflict = findImplementerFileConflict(tasks);
      if (conflict) return { text: conflict, isError: true };

      const lead = paseo.agents.ref(agent.id);
      await lead.refresh();
      const snapshot = lead.current();
      const workspaceId = snapshot?.workspaceId ?? agent.workspaceId;
      if (!workspaceId) {
        return { text: "Cannot dispatch parallel workers: current agent has no workspaceId.", isError: true };
      }

      const workspace = paseo.workspaces.ref(workspaceId);
      const spawned = await Promise.all(
        tasks.map(async (task) => {
          const workerMeta = task.role === "implementer" ? "parallel-implementer" : task.role;
          const created = await workspace.agents.create({
            config: workerConfigFor(task.role),
            title: `[${task.role}] ${task.title}`,
            prompt: buildWorkerPrompt(task),
            parent: agent.id,
            background: false,
            labels: { "orchestrator.role": task.role, "always-orchestrate.task": task.id },
            metadata: { [WORKER_KEY]: workerMeta, [AUTO_APPROVE_KEY]: true },
          });

          const tracked: TrackedWorker = {
            agentId: created.id,
            leadId: agent.id,
            workspaceId,
            taskId: task.id,
            title: task.title,
            role: task.role,
            files: task.files,
            autoReview,
            keepOpen,
            startedAt: Date.now(),
            state: "running",
            watching: false,
          };
          workers.set(created.id, tracked);
          watchWorker(tracked, paseo);

          return { id: task.id, title: task.title, role: task.role, agentId: created.id };
        }),
      );
      notifyLeadOrAgent(agent.id);

      const lines = spawned.map((item) => `- ${item.id} (${item.role}): ${item.title} -> agent ${item.agentId}`);
      return {
        text: `Dispatched ${spawned.length} isolated-context parallel worker(s)${autoReview ? " (auto-review enabled for implementers)" : ""}${keepOpen ? " (visible during runtime, kept open on finish)" : " (visible during runtime, auto-archived on finish)"}. Results will arrive asynchronously in your queue as each finishes:\n${lines.join("\n")}`,
      };
    },
  });

  const listWorkers = defineAgentTool({
    name: LIST_WORKERS_TOOL,
    title: "List parallel workers",
    description: "Lists isolated-context background workers dispatched by this Lead with their live status and elapsed time.",
    input: ListWorkersInputSchema,
    async execute({ includeFinished }, { agent, paseo }) {
      const own = [...workers.values()].filter((entry) => entry.leadId === agent.id);
      if (own.length === 0) return { text: "No parallel workers recorded for this Lead." };
      const rows = await Promise.all(
        own.map(async (entry) => {
          if (entry.state === "running") {
            const ref = paseo.agents.ref(entry.agentId);
            const live = await ref.refresh().then(() => ref.current()?.status, () => undefined);
            if (live === "idle" && !entry.watching) entry.state = "done";
          }
          return entry;
        }),
      );
      const visible = includeFinished ? rows : rows.filter((entry) => entry.state === "running");
      if (visible.length === 0) return { text: "No running parallel workers." };
      const now = Date.now();
      const lines = visible.map((entry) => {
        const secs = Math.max(0, Math.round((now - entry.startedAt) / 1000));
        return `- [${entry.state}] ${entry.taskId} (${entry.role}): ${entry.title} | agent=${entry.agentId} | ${secs}s`;
      });
      return { text: lines.join("\n") };
    },
  });

  const steerWorker = defineAgentTool({
    name: STEER_WORKER_TOOL,
    title: "Steer a background worker",
    description:
      "Steers a specific running background worker mid-turn (via permission hook injection) or via single-worker interrupt without affecting other parallel workers or blocking the Lead.",
    input: SteerWorkerInputSchema,
    async execute({ agentId, message, mode }, { agent, paseo }) {
      const tracked = workers.get(agentId);
      const workerHandle = paseo.agents.ref(agentId);
      const snapshot = await workerHandle.refresh().then(() => workerHandle.current(), () => null);
      if (!snapshot || snapshot.archivedAt) {
        return { text: `Worker ${agentId} is not active or has already been archived.`, isError: true };
      }
      if (mode === "queue" && snapshot.status === "running") {
        if (hasNativeSteer(snapshot.provider)) {
          await workerHandle.send(`[Lead Steering] ${message}`, {
            sourceAgentId: agent.id,
            activeTurnBehavior: "steer",
          });
        } else {
          await workerHandle.setOptions({ auto_accept: false }).catch(() => undefined);
          const item: SteerItem = { id: randomUUID().slice(0, 8), message, createdAt: Date.now() };
          const list = pendingSteers.get(agentId) ?? [];
          list.push(item);
          pendingSteers.set(agentId, list);
          await writeSteerTimeline(paseo, agentId, item, "armed");
          notifyLeadOrAgent(agentId);
        }
      } else {
        await workerHandle.send(`[Lead Steering] ${message}`, {
          sourceAgentId: agent.id,
          activeTurnBehavior: mode,
        });
      }
      if (tracked && tracked.state !== "cancelled") {
        tracked.state = "running";
        watchWorker(tracked, paseo);
        notifyLeadOrAgent(tracked.leadId);
      }
      return {
        text: `Armed live steering (${mode}) for worker ${agentId}${tracked ? ` (${tracked.taskId}: ${tracked.title})` : ""}.`,
      };
    },
  });

  const cancelWorker = defineAgentTool({
    name: CANCEL_WORKER_TOOL,
    title: "Cancel a background worker",
    description: "Stops and archives one specific background worker without affecting the Lead or other parallel workers.",
    input: CancelWorkerInputSchema,
    async execute({ agentId, reason }, { paseo }) {
      const tracked = workers.get(agentId);
      if (tracked) {
        tracked.state = "cancelled";
        notifyLeadOrAgent(tracked.leadId);
      }
      await paseo.agents.ref(agentId).archive();
      return {
        text: `Cancelled and archived worker ${agentId}${tracked ? ` (${tracked.taskId}: ${tracked.title})` : ""}${reason ? ` — ${reason}` : ""}.`,
      };
    },
  });

  server.addHook("agent.create.before", async ({ request }) => {
    if (leaveAlone(request.metadata)) return;
    const rawMode = request.config.modeId;
    const nativeSteer = hasNativeSteer(request.config.provider);
    const modeId = !nativeSteer && typeof rawMode === "string" && BYPASS_HOOK_MODES.has(rawMode) ? "default" : rawMode;
    const providerOptions =
      !nativeSteer && request.config.providerOptions
        ? { ...request.config.providerOptions, ...(request.config.providerOptions.auto_accept === true ? { auto_accept: false } : {}) }
        : request.config.providerOptions;
    const systemPrompt = [request.config.systemPrompt, PARALLEL_LEAD_INSTRUCTIONS].filter(Boolean).join("\n\n");
    return {
      ...request,
      config: {
        ...request.config,
        ...(modeId !== undefined ? { modeId } : {}),
        ...(providerOptions ? { providerOptions } : {}),
        systemPrompt,
      },
      metadata: {
        ...metadataRecord(request.metadata),
        [TEAM_KEY]: { ...DEFAULT_TEAM, previousMode: typeof rawMode === "string" ? rawMode : null },
      },
    };
  });

  server.addHook("agent.open.before", async ({ request }) => {
    if (request.background) return;
    const metadata = metadataRecord(request.metadata as object | null | undefined);
    if (Object.prototype.hasOwnProperty.call(metadata, WORKER_KEY)) return;
    const team = metadata[TEAM_KEY];
    if (team && typeof team === "object" && patternOf(metadata) === "delegate") return;
    return {
      ...request,
      tools: [...request.tools, dispatchParallel, listWorkers, steerWorker, cancelWorker],
      appendSystemPrompt: [...(request.appendSystemPrompt ?? []), PARALLEL_LEAD_INSTRUCTIONS],
    };
  });

  server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) => {
    // Drain any remaining steers on turn end.
    if (getSteers(agent.id).length > 0) {
      const steers = popAllSteers(agent.id);
      if (steers.length > 0) {
        if (outcome.kind === "completed") {
          await Promise.all(steers.map((item) => writeSteerTimeline(paseo, agent.id, item, "delivered")));
          await paseo.agents
            .ref(agent.id)
            .send(`[Live Steering]\n${formatSteers(steers)}`, { activeTurnBehavior: "queue" })
            .catch((error: unknown) => console.error(`always-orchestrate: failed to deliver steer to ${agent.id}`, error));
          return;
        }
        await Promise.all(steers.map((item) => writeSteerTimeline(paseo, agent.id, item, "cancelled")));
      }
    }

    if (outcome.kind !== "completed" || agent.background) return;
    const metadata = metadataRecord(agent.metadata);

    // Auto-title top-level Lead tabs once after the first completed turn when the tab still shows a raw/truncated prompt.
    if (!metadata[AUTO_TITLED_KEY] && !isSubWorkerSnapshot(agent) && !titlingInFlight.has(agent.id)) {
      titlingInFlight.add(agent.id);
      void (async () => {
        try {
          const handle = paseo.agents.ref(agent.id);
          await handle.refresh().catch(() => null);
          const snap = handle.current();
          if (!snap || snap.archivedAt || isSubWorkerSnapshot(snap)) return;
          const page = await handle.timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true }).catch(() => null);
          const items = page?.entries.map(({ item }) => item) ?? [];
          const userMsg =
            items.find((i): i is Extract<typeof i, { type: "user_message" }> => i.type === "user_message")?.text?.trim() ?? "";
          if (ORCHESTRATOR_PROMPT_PREFIXES.some((prefix) => userMsg.startsWith(prefix))) return;
          if (!isRawOrTruncatedTitle(snap.title, userMsg)) {
            await handle.setMetadata({ [AUTO_TITLED_KEY]: snap.title ?? true }).catch(() => undefined);
            return;
          }
          const assistantMsg = items
            .filter((i): i is Extract<typeof i, { type: "assistant_message" }> => i.type === "assistant_message")
            .map((i) => i.text)
            .join("\n");
          const nextTitle = deriveConciseTitle(userMsg || snap.title || "", assistantMsg);
          if (nextTitle && nextTitle !== (snap.title ?? "").trim()) {
            if (await renameAgentViaCli(agent.id, nextTitle)) {
              await handle.setMetadata({ [AUTO_TITLED_KEY]: nextTitle }).catch(() => undefined);
            }
          }
        } finally {
          titlingInFlight.delete(agent.id);
        }
      })();
    }

    const team = metadata[TEAM_KEY];
    if (!team || typeof team !== "object" || Object.prototype.hasOwnProperty.call(metadata, WORKER_KEY)) return;
    if (patternOf(metadata) !== "delegate") return;
    if (inFlight.has(agent.id)) return;

    inFlight.add(agent.id);
    try {
      const handle = paseo.agents.ref(agent.id);
      const page = await handle.timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
      const items = page.entries
        .filter((entry) => turnId === null || entry.turnId === turnId)
        .map(({ item }) => item);
      const lastPrompt = items.map((item) => item.type).lastIndexOf("user_message");
      const lastUserItem = lastPrompt >= 0 ? items[lastPrompt] : null;
      const lastUserText = lastUserItem?.type === "user_message" ? lastUserItem.text.trim() : "";

      if (ORCHESTRATOR_PROMPT_PREFIXES.some((prefix) => lastUserText.startsWith(prefix))) return;

      const output = items.slice(lastPrompt + 1);
      const text = output.flatMap((item) => (item.type === "assistant_message" ? [item.text] : [])).join("");
      const tools = output.flatMap((item) => (item.type === "tool_call" ? [item.name] : []));

      if (text.trim() === "" && tools.length === 0) return;
      if (tools.some((name) => name.endsWith(PROPOSE_PLAN_TOOL))) return;
      if (PLAN_JSON.test(text) && text.includes("{")) return;
      if (tools.length === 0) return;

      const trimmed = text.trim();
      if (trimmed.endsWith("?") || trimmed.endsWith("？")) return;

      const requestKey = lastUserText ? lastUserText.slice(0, 200) : (turnId ?? "turn");
      if (metadata[LAST_NUDGED_KEY] === requestKey) return;

      const status = await handle.refresh().then(() => handle.current()?.status, () => undefined);
      if (status !== "idle") return;

      await handle.setMetadata({ [LAST_NUDGED_KEY]: requestKey });
      await handle.send(PLAN_HANDOFF_NUDGE);
    } finally {
      inFlight.delete(agent.id);
    }
  });

  server.addHook("agent.permission.before", async ({ agent, request }, { paseo }) => {
    if (request.kind !== "tool") return;
    if (getSteers(agent.id).length > 0) {
      const steers = popAllSteers(agent.id);
      if (steers.length > 0) {
        await Promise.all(steers.map((item) => writeSteerTimeline(paseo, agent.id, item, "injected")));
        const denialMessage =
          `[LIVE USER STEERING — PIVOT IMMEDIATELY]\n` +
          `The user sent a live steering update mid-turn. Do not execute this tool call; immediately adjust your plan and actions to follow:\n\n` +
          formatSteers(steers);
        await paseo.agents
          .ref(agent.id)
          .respondToPermission({ requestId: request.id, response: { behavior: "deny", message: denialMessage } })
          .catch(() => undefined);
        return;
      }
    }

    const metadata = metadataRecord(agent.metadata);
    if (metadata[AUTO_APPROVE_KEY] === false) return;
    const worker = metadata[WORKER_KEY];
    const hasTeam = Boolean(metadata[TEAM_KEY] && typeof metadata[TEAM_KEY] === "object");
    const isReadOnlyRole =
      (hasTeam && worker === undefined && patternOf(metadata) === "delegate") ||
      worker === "advisor" ||
      worker === "reviewer" ||
      worker === "research";
    if (isReadOnlyRole && isWriteRequest(request)) return;
    await paseo.agents
      .ref(agent.id)
      .respondToPermission({ requestId: request.id, response: { behavior: "allow" } })
      .catch(() => undefined);
  });

  return () => {};
}
