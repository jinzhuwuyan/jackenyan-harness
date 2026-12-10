import { mkdir, watch } from "node:fs/promises";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import type { MemorySettingsHandle } from "./settings";
import { contentHash } from "./prompt";
import { DATA_ROOT, loadDoc, onAnyChange, slugFor, type ProjectRef } from "./store";

type PaseoApi = PluginHandlerContext["paseo"];

export { contentHash };

/** Wait this long after a plugin write or a turn end, so quick follow-ups settle first. */
const SETTLE_MS = 3_000;
/** Editors save often, so hand edits wait for a longer quiet period. */
const FILE_SETTLE_MS = 15_000;
/** At most one reload per agent in this window, so a failing open can't loop. */
const MIN_RELOAD_GAP_MS = 60_000;

/**
 * Providers that apply the appended block and resume cleanly after a reload. ACP providers get
 * no system instructions, so a reload would only restart them.
 */
const REFRESHABLE_PROVIDERS = new Set(["claude", "codex", "pi"]);

interface Session {
  workspaceId: string;
  project: ProjectRef;
  provider: string;
  /** Content hash of the memory this session was opened with. */
  hash: string;
  /** Set from the first turn end; subagents are never reloaded. */
  isChild: boolean | null;
}

/** Open sessions that got the memory block, by agent id. Rebuilt on plugin start by the open hooks. */
const sessions = new Map<string, Session>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const lastReload = new Map<string, number>();
/** Reloads run one at a time, so a change doesn't restart every agent at once. */
let queue: Promise<unknown> = Promise.resolve();
/** Reads the "Refresh open agents" setting. Off until settings are registered. */
let autoRefreshEnabled: () => Promise<boolean> = async () => false;
/** The SDK client hooks receive; the same one serves the whole plugin process. */
let api: PaseoApi | null = null;

export function recordInjection(
  paseo: PaseoApi,
  agentId: string,
  workspaceId: string,
  project: ProjectRef,
  provider: string,
  hash: string,
): void {
  api = paseo;
  const previous = sessions.get(agentId);
  sessions.set(agentId, { workspaceId, project, provider, hash, isChild: previous?.isChild ?? null });
}

export function forgetAgent(agentId: string): void {
  sessions.delete(agentId);
  lastReload.delete(agentId);
  clearTimeout(timers.get(agentId));
  timers.delete(agentId);
}

/** Content hash the agent was opened with, to compare before and after its own write. */
export function sessionHash(agentId: string): string | null {
  return sessions.get(agentId)?.hash ?? null;
}

/**
 * After an agent changes memory itself, it already knows that change (the tool result is in
 * its context). It only counts as current if nothing else changed since its block was built.
 * Both hashes come from the write itself, so there is no await here: one agent's parallel
 * writes are applied in lock order and each one moves the session along.
 */
export function markFresh(agentId: string, hashBefore: string, hashAfter: string): void {
  const session = sessions.get(agentId);
  if (session && session.hash === hashBefore) session.hash = hashAfter;
}

export async function currentHash(project: ProjectRef): Promise<string> {
  return contentHash(await loadDoc(project));
}

/** Daemon items that outlive sessions; a reopen doesn't touch them. */
const DAEMON_WORK = /^(heartbeat|daemon):/;

/**
 * How much work a reopen would cancel. Null means unknown (the provider reports no inventory),
 * which is treated as unsafe.
 */
async function countBackgroundWork(handle: ReturnType<PaseoApi["agents"]["ref"]>): Promise<number | null> {
  try {
    const items = await handle.backgroundWork.list();
    return items.filter((item) => !DAEMON_WORK.test(item.id)).length;
  } catch (error) {
    if (error instanceof Error && /unavailable/i.test(error.message)) return null;
    throw error;
  }
}

/** Why this agent can't be reopened right now, or null when it's safe as far as we can tell. */
async function busyReason(paseo: PaseoApi, agentId: string): Promise<string | null> {
  const handle = paseo.agents.ref(agentId);
  const snapshot = (await handle.refresh())?.agent;
  if (!snapshot || snapshot.archivedAt) return "gone";
  if (snapshot.status !== "idle" || snapshot.activeTurn) return "busy";
  if (snapshot.pendingPermissions.length) return "waiting for permission";
  const background = await countBackgroundWork(handle);
  if (background === null) return "background work unknown";
  if (background > 0) return "background work running";
  return null;
}

/** Reopens the agent's session if its block is out of date and it's safe to do so. */
async function refreshIfStale(paseo: PaseoApi, agentId: string): Promise<void> {
  const session = sessions.get(agentId);
  if (!session || session.isChild !== false) return;
  if (!REFRESHABLE_PROVIDERS.has(session.provider.split("/")[0])) return;
  if ((await currentHash(session.project)) === session.hash) return;
  if (!(await autoRefreshEnabled())) return;
  const sinceLast = Date.now() - (lastReload.get(agentId) ?? 0);
  if (sinceLast < MIN_RELOAD_GAP_MS) {
    // Too soon after the last reload: try again once the gap has passed.
    schedule(paseo, agentId, MIN_RELOAD_GAP_MS - sinceLast + SETTLE_MS);
    return;
  }
  const reason = await busyReason(paseo, agentId);
  if (reason === "gone") {
    forgetAgent(agentId);
    return;
  }
  // A busy agent is picked up again when its turn ends.
  if (reason) return;
  lastReload.set(agentId, Date.now());
  // The open hook runs again and records the new block.
  await paseo.agents.ref(agentId).reload();
  console.log(`[project-memory] refreshed memory for agent ${agentId}`);
}

function schedule(paseo: PaseoApi, agentId: string, delayMs = SETTLE_MS): void {
  clearTimeout(timers.get(agentId));
  timers.set(
    agentId,
    setTimeout(() => {
      timers.delete(agentId);
      queue = queue
        .then(() => refreshIfStale(paseo, agentId))
        .catch((error: unknown) => console.error(`[project-memory] refresh of agent ${agentId} failed`, error));
    }, delayMs),
  );
}

function scheduleProject(slug: string, delayMs = SETTLE_MS): void {
  const paseo = api;
  if (!paseo) return;
  for (const [agentId, session] of sessions) {
    if (slugFor(session.project.key) === slug) schedule(paseo, agentId, delayMs);
  }
}

/**
 * Optional (off by default): keeps open sessions' memory blocks current by reopening idle
 * top-level agents after a change. A reopen rebuilds the chat from provider history, which drops
 * plugin rows, and cancels work Paseo doesn't report as background work (Claude Code subagents,
 * workflows, scheduled wakeups), so the setting text warns about both.
 */
export function registerIdleRefresh(server: PluginServerContext, settings: MemorySettingsHandle): () => void {
  autoRefreshEnabled = async () => {
    const state = await settings.read();
    return state.status === "ready" ? state.values.autoRefresh : false;
  };
  const removers: Array<() => void> = [
    server.addHook("agent.close.after", async ({ agent }) => forgetAgent(agent.id)),
    server.addHook("agent.archive.after", async ({ agent }) => forgetAgent(agent.id)),
    server.addHook("agent.turn.after", async ({ agent }, { paseo }) => {
      const session = sessions.get(agent.id);
      if (!session) return;
      session.isChild = agent.parentAgentId !== null;
      schedule(paseo, agent.id);
    }),
    onAnyChange((slug) => scheduleProject(slug)),
  ];

  const watcher = new AbortController();
  void (async () => {
    await mkdir(DATA_ROOT, { recursive: true });
    // Each project is a folder: <slug>/decisions.md and <slug>/memories/<id>.md.
    for await (const event of watch(DATA_ROOT, { recursive: true, signal: watcher.signal })) {
      const name = event.filename?.replace(/\\/g, "/");
      if (!name?.endsWith(".md")) continue;
      const slug = name.split("/")[0];
      if (slug && slug !== name) scheduleProject(slug, FILE_SETTLE_MS);
    }
  })().catch((error: unknown) => {
    if ((error as { name?: string }).name !== "AbortError") console.error("[project-memory] file watch failed", error);
  });

  return () => {
    watcher.abort();
    removers.forEach((remove) => remove());
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  };
}
