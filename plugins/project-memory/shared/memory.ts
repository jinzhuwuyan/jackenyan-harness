import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const PLUGIN_ID = "project-memory";
export const TIMELINE_KIND = "project-memory-change";
/** v2 rows carry memory or decision changes; v1 rows (rules era) are no longer rendered. */
export const TIMELINE_VERSION = 2;

// Limits (see DESIGN.md).
/** The always-loaded block may not grow past this many bytes (UTF-8). */
export const INJECT_BUDGET_BYTES = 12 * 1024;
/** Every file of a project's memory folder together. */
export const PROJECT_MAX_BYTES = 64 * 1024;
export const MEMORY_TITLE_MAX = 80;
export const MEMORY_DESCRIPTION_MAX = 160;
export const MEMORY_BODY_MAX = 2 * 1024;
export const DECISION_TITLE_MAX = 200;
export const DECISION_WHY_MAX = 240;
export const DECISION_DETAILS_MAX = 1024;
/** Status memories updated less than this many days ago are fresh. */
export const FRESH_STATUS_DAYS = 7;
/**
 * Status memories up to this many days old are unconfirmed: still shown in full, with a note to
 * check them. Older ones are stale and only listed in the index.
 */
export const STALE_STATUS_DAYS = 30;
/**
 * Context and gotcha memories not updated for more than this many days get "not confirmed since"
 * and their month on their index line, and show up in the panel's Review list. They are never
 * hidden for age.
 */
export const OLD_NOTE_DAYS = 90;
/** At most this many status bodies in the block, fresh ones first. */
export const FRESH_STATUS_MAX = 3;
/** A status body is cut at this many bytes (UTF-8) in the block. */
export const FRESH_STATUS_INJECT_MAX = 1536;
/** Newest active decisions shown with their why. Older ones get title-only lines while there is room. */
export const INJECTED_DECISIONS = 15;
/** At most this many title-only lines for older decisions, and at most this many bytes of them. */
export const INJECTED_TAIL_MAX = 15;
export const INJECTED_TAIL_BYTES = 1536;
export const INJECTED_DECISION_TITLE_MAX = 140;
/** A decision's why is cut at this many characters in the block. */
export const INJECTED_DECISION_WHY_MAX = 160;
/** How many changes the change log keeps per project. */
export const MAX_LOG_ENTRIES = 50;

export const WORKSPACE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
export const DECISION_ID_PATTERN = /^d[1-9][0-9]{0,5}$/;
/** Memory ids are kebab-case slugs; they are also the file names. */
export const MEMORY_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MEMORY_ID_MAX = 60;
export const CHANGE_ID_PATTERN = /^chg_[a-z0-9]{6,40}$/;

const workspaceId = z.string().regex(WORKSPACE_ID_PATTERN);
export const decisionId = z.string().regex(DECISION_ID_PATTERN);
export const memoryId = z.string().max(MEMORY_ID_MAX).regex(MEMORY_ID_PATTERN);
const changeId = z.string().regex(CHANGE_ID_PATTERN);

export const memoryType = z.enum(["context", "status", "gotcha"]);
export type MemoryType = z.infer<typeof memoryType>;

export const entryKind = z.enum(["memory", "decision"]);
export type EntryKind = z.infer<typeof entryKind>;

export const memoryEntry = z.object({
  id: memoryId,
  type: memoryType,
  title: z.string(),
  description: z.string(),
  body: z.string(),
  /** YYYY-MM-DD of the last change, or of the last "Still true". Empty until the first write. */
  updated: z.string(),
  created: z.string(),
  /** Agent label like 'claude agent "Fix login"', or "user". */
  by: z.string().nullable(),
});
export type MemoryEntry = z.infer<typeof memoryEntry>;

export const decisionEntry = z.object({
  id: decisionId,
  title: z.string(),
  why: z.string().nullable(),
  details: z.string().nullable(),
  /** YYYY-MM-DD. Empty until the first write for hand-written entries. */
  date: z.string(),
  by: z.string().nullable(),
  supersedes: z.array(decisionId),
  /** Set when a newer decision replaced this one. Inactive when set. */
  supersededBy: decisionId.nullable(),
});
export type DecisionEntry = z.infer<typeof decisionEntry>;

/** `still-true` resets a memory's age (`updated`) without changing its content. */
export const changeAction = z.enum(["add", "update", "delete", "still-true", "undo"]);
export type ChangeAction = z.infer<typeof changeAction>;

export const memoryChange = z.object({
  id: changeId,
  at: z.string(),
  action: changeAction,
  kind: entryKind,
  /** A memory id or a decision id, depending on `kind`. */
  entryId: z.string(),
  title: z.string(),
  agentId: z.string().nullable(),
  agentTitle: z.string().nullable(),
  undone: z.boolean(),
});
export type MemoryChange = z.infer<typeof memoryChange>;

export const projectInfo = z.object({
  key: z.string(),
  name: z.string(),
  /** The project's memory folder on the daemon machine. */
  folder: z.string(),
});
export type ProjectInfo = z.infer<typeof projectInfo>;

export const memorySnapshot = z.object({
  project: projectInfo,
  /** Sorted by type (status, context, gotcha), then newest `updated` first. */
  memories: z.array(memoryEntry),
  /** Newest first, superseded ones included. */
  decisions: z.array(decisionEntry),
  /** Newest first. */
  recent: z.array(memoryChange),
  budget: z.object({ usedBytes: z.number(), limitBytes: z.number() }),
  /** Ids of status memories FRESH_STATUS_DAYS or more old (or without a date), for the Review list. */
  staleStatus: z.array(memoryId),
  /**
   * The part of `staleStatus` that is not older than STALE_STATUS_DAYS: still shown in full to
   * agents, but not confirmed for a while. The rest of `staleStatus` is stale.
   */
  unconfirmedStatus: z.array(memoryId).default([]),
  /**
   * Ids of context and gotcha memories updated more than OLD_NOTE_DAYS ago, for the Review list.
   * Memories without a readable date are left out.
   */
  oldNotes: z.array(memoryId).default([]),
  /** False when the session hook skips this project (rollout switches). The panel still works. */
  hookEnabled: z.boolean(),
});
export type MemorySnapshot = z.infer<typeof memorySnapshot>;

export const getMemoryRpc = defineRpc({
  name: "memory.get",
  input: z.object({ workspaceId }),
  output: memorySnapshot,
});

export const updateMemoryRpc = defineRpc({
  name: "memory.update-memory",
  input: z.object({
    workspaceId,
    id: memoryId,
    title: z.string().min(1).max(MEMORY_TITLE_MAX),
    description: z.string().min(1).max(MEMORY_DESCRIPTION_MAX),
    type: memoryType,
    body: z.string().max(MEMORY_BODY_MAX),
    /** Set when the edit comes from a chat row, so the server refreshes that row too. */
    fromChangeId: changeId.optional(),
  }),
  output: z.object({ entry: memoryEntry }),
});

export const updateDecisionRpc = defineRpc({
  name: "memory.update-decision",
  input: z.object({
    workspaceId,
    id: decisionId,
    title: z.string().min(1).max(DECISION_TITLE_MAX),
    why: z.string().max(DECISION_WHY_MAX).nullable(),
    details: z.string().max(DECISION_DETAILS_MAX).nullable(),
    fromChangeId: changeId.optional(),
  }),
  output: z.object({ entry: decisionEntry }),
});

export const deleteEntryRpc = defineRpc({
  name: "memory.delete",
  input: z.object({ workspaceId, kind: entryKind, id: z.string() }),
  output: z.object({ deleted: z.boolean() }),
});

export const stillTrueRpc = defineRpc({
  name: "memory.still-true",
  input: z.object({ workspaceId, id: memoryId }),
  output: z.object({ entry: memoryEntry }),
});

export const undoChangeRpc = defineRpc({
  name: "memory.undo",
  input: z.object({ workspaceId, changeId }),
  output: z.object({ undone: z.boolean(), message: z.string() }),
});

export const openFolderRpc = defineRpc({
  name: "memory.open-folder",
  input: z.object({ workspaceId }),
  output: z.object({ path: z.string() }),
});

export const watchMemorySubscription = defineSubscription({
  name: "memory.watch",
  input: z.object({ workspaceId }),
  event: z.object({ type: z.literal("changed") }),
});

/** Data of the chat row an agent write adds to that agent's chat. */
export const timelineRowData = z.object({
  workspaceId,
  changeId,
  action: changeAction,
  kind: entryKind,
  entryId: z.string(),
  /** Memory type, for memory rows. */
  memoryType: memoryType.nullable(),
  title: z.string(),
  /** Memory description or decision why. */
  summary: z.string().nullable(),
  /** Decision ids this change superseded. */
  replaced: z.array(z.string()),
  projectName: z.string(),
  undone: z.boolean(),
});
export type TimelineRowData = z.infer<typeof timelineRowData>;
