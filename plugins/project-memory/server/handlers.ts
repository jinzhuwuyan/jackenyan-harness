import { spawn } from "node:child_process";
import { mkdir, watch } from "node:fs/promises";
import type { RpcInput, RpcOutput, SubscriptionInput } from "@getpaseo/plugin";
import type { PluginHandlerContext, PluginSubscriptionContext } from "@getpaseo/plugin/server";
import {
  DECISION_ID_PATTERN,
  INJECT_BUDGET_BYTES,
  type DecisionEntry,
  type EntryKind,
  type MemoryEntry,
  type deleteEntryRpc,
  type getMemoryRpc,
  type openFolderRpc,
  type stillTrueRpc,
  type undoChangeRpc,
  type updateDecisionRpc,
  type updateMemoryRpc,
  type watchMemorySubscription,
} from "../shared/memory";
import { isMemoryFileId, sortDecisions, sortMemories } from "./format";
import { oldNoteIds, staleStatusIds, unconfirmedStatusIds } from "./prompt";
import { hookEnabledFor } from "./rollout";
import { resolveProject } from "./project";
import {
  MemoryRefusal,
  amendFromRow,
  blockBytes,
  loadDoc,
  markStillTrue,
  onProjectChange,
  projectFolder,
  readRecent,
  refreshRowsForEntry,
  removeEntry,
  undoChange,
  updateDecision,
  updateMemory,
  type Actor,
  type ProjectRef,
} from "./store";
import { publishRow } from "./tools";

type PaseoApi = PluginHandlerContext["paseo"];

interface HandlerContext {
  paseo: PaseoApi;
}

const USER: Actor = { agentId: null, agentTitle: null, by: "user" };

/** Turns a refusal into a plain error message for the client toast. */
async function userFacing<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (error) {
    if (error instanceof MemoryRefusal) throw new Error(error.message);
    throw error;
  }
}

export async function handleGet(
  { workspaceId }: RpcInput<typeof getMemoryRpc>,
  { paseo }: HandlerContext,
): Promise<RpcOutput<typeof getMemoryRpc>> {
  return userFacing(async () => {
    const project = await resolveProject(paseo, workspaceId);
    const doc = await loadDoc(project);
    const now = new Date();
    return {
      project: { key: project.key, name: project.name, folder: projectFolder(project) },
      memories: sortMemories(doc.memories),
      decisions: sortDecisions(doc.decisions),
      recent: await readRecent(project),
      budget: { usedBytes: blockBytes(doc, now), limitBytes: INJECT_BUDGET_BYTES },
      staleStatus: staleStatusIds(doc, now),
      unconfirmedStatus: unconfirmedStatusIds(doc, now),
      oldNotes: oldNoteIds(doc, now),
      hookEnabled: hookEnabledFor(project.key),
    };
  });
}

/** Re-appends every agent chat row about this entry, so they show the new text. */
async function refreshRows(paseo: PaseoApi, project: ProjectRef, kind: EntryKind, entry: MemoryEntry | DecisionEntry) {
  for (const refresh of await refreshRowsForEntry(project, kind, entry)) {
    if (refresh.agentId) publishRow({ paseo }, refresh.agentId, refresh.row);
  }
}

export async function handleUpdateMemory(
  { workspaceId, id, title, description, type, body, fromChangeId }: RpcInput<typeof updateMemoryRpc>,
  { paseo }: HandlerContext,
): Promise<RpcOutput<typeof updateMemoryRpc>> {
  return userFacing(async () => {
    const project = await resolveProject(paseo, workspaceId);
    const fields = { title, description, type, body };
    if (fromChangeId) {
      const amended = await amendFromRow(project, fromChangeId, { kind: "memory", id, fields });
      if (amended?.memory) {
        if (amended.refresh?.agentId) publishRow({ paseo }, amended.refresh.agentId, amended.refresh.row);
        return { entry: amended.memory };
      }
    }
    const { memory } = await updateMemory(project, USER, id, fields);
    if (!memory) throw new Error(`${id} disappeared while saving.`);
    await refreshRows(paseo, project, "memory", memory);
    return { entry: memory };
  });
}

export async function handleUpdateDecision(
  { workspaceId, id, title, why, details, fromChangeId }: RpcInput<typeof updateDecisionRpc>,
  { paseo }: HandlerContext,
): Promise<RpcOutput<typeof updateDecisionRpc>> {
  return userFacing(async () => {
    const project = await resolveProject(paseo, workspaceId);
    const fields = { title, why, details };
    if (fromChangeId) {
      const amended = await amendFromRow(project, fromChangeId, { kind: "decision", id, fields });
      if (amended?.decision) {
        if (amended.refresh?.agentId) publishRow({ paseo }, amended.refresh.agentId, amended.refresh.row);
        return { entry: amended.decision };
      }
    }
    const { decision } = await updateDecision(project, USER, id, fields);
    if (!decision) throw new Error(`${id} disappeared while saving.`);
    await refreshRows(paseo, project, "decision", decision);
    return { entry: decision };
  });
}

export async function handleDelete(
  { workspaceId, kind, id }: RpcInput<typeof deleteEntryRpc>,
  { paseo }: HandlerContext,
): Promise<RpcOutput<typeof deleteEntryRpc>> {
  return userFacing(async () => {
    const valid = kind === "decision" ? DECISION_ID_PATTERN.test(id) : isMemoryFileId(id);
    if (!valid) throw new MemoryRefusal(`"${id}" is not a ${kind} id.`);
    const project = await resolveProject(paseo, workspaceId);
    await removeEntry(project, USER, kind, id);
    return { deleted: true };
  });
}

export async function handleStillTrue(
  { workspaceId, id }: RpcInput<typeof stillTrueRpc>,
  { paseo }: HandlerContext,
): Promise<RpcOutput<typeof stillTrueRpc>> {
  return userFacing(async () => {
    const project = await resolveProject(paseo, workspaceId);
    const { memory } = await markStillTrue(project, USER, id);
    if (!memory) throw new Error(`${id} disappeared while saving.`);
    return { entry: memory };
  });
}

export async function handleUndo(
  { workspaceId, changeId }: RpcInput<typeof undoChangeRpc>,
  { paseo }: HandlerContext,
): Promise<RpcOutput<typeof undoChangeRpc>> {
  const project = await resolveProject(paseo, workspaceId);
  const result = await undoChange(project, USER, changeId);
  if (result.row && result.agentId) publishRow({ paseo }, result.agentId, result.row);
  return { undone: result.undone, message: result.message };
}

/** Opens a path in the desktop's file manager. Tests replace it so nothing pops up. */
export let launch = (target: string): void => {
  const command = process.platform === "darwin" ? "open" : "xdg-open";
  const child = spawn(command, [target], { detached: true, stdio: "ignore" });
  child.on("error", (error: Error) => console.error(`[project-memory] ${command} failed`, error));
  child.unref();
};

export function setLauncherForTests(next: (target: string) => void): void {
  launch = next;
}

export async function handleOpenFolder(
  { workspaceId }: RpcInput<typeof openFolderRpc>,
  { paseo }: HandlerContext,
): Promise<RpcOutput<typeof openFolderRpc>> {
  if (process.platform === "win32") throw new Error("Open folder is not supported on Windows daemons yet");
  const project = await resolveProject(paseo, workspaceId);
  const folder = projectFolder(project);
  // Create it, so there is something to open before the first save.
  await mkdir(`${folder}/memories`, { recursive: true });
  launch(folder);
  return { path: folder };
}

/** Pushes "changed" for plugin writes and for hand edits in the project's folder. */
export function handleWatch(
  { workspaceId }: SubscriptionInput<typeof watchMemorySubscription>,
  { push, signal, paseo }: PluginSubscriptionContext<{ type: "changed" }> & HandlerContext,
): void {
  const notify = () => void push({ type: "changed" }).catch(() => undefined);
  void (async () => {
    const project = await resolveProject(paseo, workspaceId);
    if (signal.aborted) return;
    const stop = onProjectChange(project, notify);
    signal.addEventListener("abort", stop, { once: true });
    const folder = projectFolder(project);
    await mkdir(`${folder}/memories`, { recursive: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    for await (const event of watch(folder, { recursive: true, signal })) {
      const name = event.filename ?? "";
      if (!name.endsWith(".md")) continue;
      clearTimeout(timer);
      timer = setTimeout(notify, 150);
    }
  })().catch((error: unknown) => {
    if ((error as { name?: string }).name !== "AbortError") console.error("[project-memory] watch failed", error);
  });
}
