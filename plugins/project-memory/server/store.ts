import { createHash, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { copyFile, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  CHANGE_ID_PATTERN,
  DECISION_DETAILS_MAX,
  DECISION_ID_PATTERN,
  DECISION_TITLE_MAX,
  DECISION_WHY_MAX,
  INJECT_BUDGET_BYTES,
  MAX_LOG_ENTRIES,
  MEMORY_BODY_MAX,
  MEMORY_DESCRIPTION_MAX,
  MEMORY_TITLE_MAX,
  PLUGIN_ID,
  PROJECT_MAX_BYTES,
  decisionEntry,
  memoryChange,
  memoryEntry,
  timelineRowData,
  type ChangeAction,
  type DecisionEntry,
  type EntryKind,
  type MemoryChange,
  type MemoryEntry,
  type MemoryType,
  type TimelineRowData,
} from "../shared/memory";
import {
  MAX_ID_NUMBER,
  allocateDecisionId,
  allocateMemoryId,
  emptyDoc,
  isMemoryFileId,
  normalizeBlock,
  oneLine,
  parseDecisions,
  parseMemory,
  renderDecisions,
  renderMemory,
  sortMemories,
  today,
  type MemoryDoc,
} from "./format";
import { findSimilar, type Candidate } from "./similar";
import { contentHash, measureBlock, measureGrowth } from "./prompt";

export const DATA_ROOT = path.join(
  process.env.PASEO_HOME || path.join(homedir(), ".paseo"),
  "plugin-data",
  PLUGIN_ID,
);

export interface ProjectRef {
  /** Paseo projectKey, or a fallback when the host doesn't report one. */
  key: string;
  name: string;
}

export interface Actor {
  agentId: string | null;
  agentTitle: string | null;
  /** Written to the entry's `by` field. */
  by: string;
}

const snapshot = z.object({ memories: z.array(memoryEntry), decisions: z.array(decisionEntry) });
type Snapshot = z.infer<typeof snapshot>;
const affectedIds = z.object({ memories: z.array(z.string()), decisions: z.array(z.string()) });
type Affected = z.infer<typeof affectedIds>;

/** A change as stored in the log: enough to undo it and to refresh its chat row. */
const storedChange = memoryChange.extend({
  before: snapshot,
  after: snapshot,
  affected: affectedIds,
  row: timelineRowData.nullable(),
});
type StoredChange = z.infer<typeof storedChange>;

const logSchema = z.object({
  version: z.literal(2),
  /** Decision counter, kept here too so a hand edit of decisions.md can't make ids repeat. */
  next: z.object({ d: z.number() }).optional(),
  changes: z.array(z.unknown()),
});

interface ChangeLog {
  nextDecision: number;
  changes: StoredChange[];
}

/** Files above this are not loaded, so a runaway hand edit can't flood every agent's prompt. */
export const MAX_FILE_BYTES = 256 * 1024;
/** Hand edits past this (all memory files together) stop the folder from loading at all. */
const MAX_READ_BYTES = 4 * PROJECT_MAX_BYTES;
const MAX_MEMORY_FILES = 500;

/** A refusal the agent (or the panel user) should read and act on, not a crash. */
export class MemoryRefusal extends Error {}

/** Skipped file names already logged, so each one is reported once. */
const warned = new Set<string>();
function warnOnce(file: string, message: string): void {
  if (warned.has(file)) return;
  warned.add(file);
  console.warn(`[project-memory] ${message}`);
}

const changes = new EventEmitter();
changes.setMaxListeners(0);
const locks = new Map<string, Promise<unknown>>();

export function slugFor(key: string): string {
  const readable = key
    .replace(/^[a-z]+:/i, "")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^[._]+|_+$/g, "")
    .slice(0, 80);
  const hash = createHash("sha256").update(key).digest("hex").slice(0, 10);
  return `${readable || "project"}-${hash}`;
}

export function projectFolder(project: ProjectRef): string {
  return path.join(DATA_ROOT, slugFor(project.key));
}

function decisionsFile(project: ProjectRef): string {
  return path.join(projectFolder(project), "decisions.md");
}

function memoriesDir(project: ProjectRef): string {
  return path.join(projectFolder(project), "memories");
}

function memoryFile(project: ProjectRef, id: string): string {
  return path.join(memoriesDir(project), `${id}.md`);
}

function logFile(project: ProjectRef): string {
  return path.join(projectFolder(project), "changes.json");
}

/** Serializes writes per project inside this process. */
function withLock<T>(project: ProjectRef, task: () => Promise<T>): Promise<T> {
  const lockKey = slugFor(project.key);
  const previous = locks.get(lockKey) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(task);
  locks.set(lockKey, next);
  void next
    .finally(() => {
      if (locks.get(lockKey) === next) locks.delete(lockKey);
    })
    .catch(() => undefined);
  return next;
}

async function writeAtomic(file: string, content: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(temp, content, "utf8");
  await rename(temp, file);
}

async function removeFile(file: string): Promise<void> {
  try {
    await unlink(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function readOptional(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function sizeOf(file: string): Promise<number | null> {
  try {
    return (await stat(file)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** The raw files of a project, as last read. Kept to back up hand edits before a rewrite. */
interface Sources {
  decisions: string | null;
  memories: Map<string, string>;
  /** Every *.md name in memories/, loaded or not, so a new memory never overwrites a file. */
  fileIds: Set<string>;
}

async function readSources(project: ProjectRef): Promise<Sources> {
  const decisionsPath = decisionsFile(project);
  const decisionsSize = await sizeOf(decisionsPath);
  if (decisionsSize !== null && decisionsSize > MAX_FILE_BYTES) {
    throw new MemoryRefusal(
      `decisions.md is ${Math.round(decisionsSize / 1024)} KB, over the ${MAX_FILE_BYTES / 1024} KB limit. ` +
        `Trim it by hand: ${decisionsPath}`,
    );
  }
  let names: string[] = [];
  try {
    names = await readdir(memoriesDir(project));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const fileIds = new Set<string>();
  const wanted: string[] = [];
  for (const name of names) {
    if (!name.endsWith(".md")) continue;
    const id = name.slice(0, -".md".length);
    fileIds.add(id);
    if (isMemoryFileId(id)) wanted.push(id);
    else warnOnce(memoryFile(project, id), `skipped ${name}: memory file names must be kebab-case ids`);
  }
  if (wanted.length > MAX_MEMORY_FILES) {
    throw new MemoryRefusal(`The memory folder holds ${wanted.length} files, over ${MAX_MEMORY_FILES}. Clean it up by hand: ${memoriesDir(project)}`);
  }
  const sizes = await Promise.all(wanted.map((id) => sizeOf(memoryFile(project, id))));
  let total = decisionsSize ?? 0;
  const load: string[] = [];
  wanted.forEach((id, index) => {
    const size = sizes[index];
    if (size === null) return;
    if (size > MAX_FILE_BYTES) {
      warnOnce(memoryFile(project, id), `skipped memories/${id}.md: ${size} bytes is over the file limit`);
      return;
    }
    total += size;
    load.push(id);
  });
  if (total > MAX_READ_BYTES) {
    throw new MemoryRefusal(
      `The project memory folder is ${Math.round(total / 1024)} KB, far over the ${PROJECT_MAX_BYTES / 1024} KB limit. ` +
        `Trim it by hand: ${projectFolder(project)}`,
    );
  }
  const memories = new Map<string, string>();
  const texts = await Promise.all(load.map((id) => readOptional(memoryFile(project, id))));
  load.forEach((id, index) => {
    const text = texts[index];
    if (text !== null) memories.set(id, text);
  });
  return { decisions: await readOptional(decisionsPath), memories, fileIds };
}

function docFrom(project: ProjectRef, sources: Sources): MemoryDoc {
  const doc = emptyDoc(project.name, project.key);
  if (sources.decisions !== null) {
    const parsed = parseDecisions(sources.decisions);
    doc.decisions = parsed.decisions;
    doc.nextDecision = parsed.nextDecision;
  }
  for (const [id, text] of sources.memories) doc.memories.push(parseMemory(id, text));
  doc.memories = sortMemories(doc.memories);
  return doc;
}

export async function loadDoc(project: ProjectRef): Promise<MemoryDoc> {
  return docFrom(project, await readSources(project));
}

async function readLog(project: ProjectRef): Promise<ChangeLog> {
  const file = logFile(project);
  const source = await readOptional(file);
  const empty: ChangeLog = { nextDecision: 1, changes: [] };
  if (source === null) return empty;
  let parsed: z.infer<typeof logSchema>;
  try {
    parsed = logSchema.parse(JSON.parse(source));
  } catch (error) {
    // Keep the unreadable file for inspection instead of overwriting it.
    console.error("[project-memory] change log unreadable, moved aside", error);
    await rename(file, `${file}.bad`).catch(() => undefined);
    return empty;
  }
  const entries: StoredChange[] = [];
  for (const raw of parsed.changes) {
    const change = storedChange.safeParse(raw);
    if (change.success) entries.push(change.data);
  }
  return { nextDecision: parsed.next?.d ?? 1, changes: entries };
}

async function writeLog(project: ProjectRef, log: ChangeLog): Promise<void> {
  const body = { version: 2, next: { d: log.nextDecision }, changes: log.changes.slice(-MAX_LOG_ENTRIES) };
  await writeAtomic(logFile(project), `${JSON.stringify(body, null, 2)}\n`);
}

export async function readRecent(project: ProjectRef): Promise<MemoryChange[]> {
  const log = (await readLog(project)).changes;
  return log
    .slice()
    .reverse()
    .map((change) => memoryChange.parse(change));
}

const ANY_CHANGE = "*";

/** Fires with the project's slug after any plugin write to any project. */
export function onAnyChange(listener: (slug: string) => void): () => void {
  changes.on(ANY_CHANGE, listener);
  return () => changes.off(ANY_CHANGE, listener);
}

function emitChange(project: ProjectRef): void {
  const slug = slugFor(project.key);
  changes.emit(slug);
  changes.emit(ANY_CHANGE, slug);
}

export function onProjectChange(project: ProjectRef, listener: () => void): () => void {
  const event = slugFor(project.key);
  changes.on(event, listener);
  return () => changes.off(event, listener);
}

export function findMemory(doc: MemoryDoc, id: string): MemoryEntry | undefined {
  return doc.memories.find((entry) => entry.id === id);
}

export function findDecision(doc: MemoryDoc, id: string): DecisionEntry | undefined {
  return doc.decisions.find((entry) => entry.id === id);
}

function sameEntry(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function diff(before: MemoryDoc, after: MemoryDoc): Affected {
  const memoryIds = new Set([...before.memories, ...after.memories].map((entry) => entry.id));
  const decisionIds = new Set([...before.decisions, ...after.decisions].map((entry) => entry.id));
  return {
    memories: [...memoryIds].filter((id) => !sameEntry(findMemory(before, id), findMemory(after, id))),
    decisions: [...decisionIds].filter((id) => !sameEntry(findDecision(before, id), findDecision(after, id))),
  };
}

function takeSnapshot(doc: MemoryDoc, affected: Affected): Snapshot {
  return {
    memories: affected.memories.flatMap((id) => structuredClone(findMemory(doc, id)) ?? []),
    decisions: affected.decisions.flatMap((id) => structuredClone(findDecision(doc, id)) ?? []),
  };
}

function newChangeId(): string {
  return `chg_${randomBytes(8).toString("hex")}`;
}

// Field cleaning

function cleanLine(value: string, max: number, label: string): string {
  const text = oneLine(value);
  if (!text) throw new MemoryRefusal(`${label} is empty.`);
  if (text.length > max) {
    throw new MemoryRefusal(`${label} is ${text.length} characters; keep it to ${max} at most. Make it one short line.`);
  }
  return text;
}

function cleanOptionalLine(value: string | null | undefined, max: number, label: string): string | null {
  if (value === undefined || value === null) return null;
  const text = oneLine(value);
  if (!text) return null;
  if (text.length > max) {
    throw new MemoryRefusal(`${label} is ${text.length} characters; keep it to ${max} at most. Make it one short line.`);
  }
  return text;
}

function cleanBody(value: string): string {
  const body = normalizeBlock(value);
  if (body.length > MEMORY_BODY_MAX) {
    throw new MemoryRefusal(
      `The body is ${body.length} characters; keep it to ${MEMORY_BODY_MAX} at most. Keep only what a future agent needs, ` +
        "or split it into two memories linked with [[id]].",
    );
  }
  return body;
}

function cleanDetails(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const details = normalizeBlock(value);
  if (!details) return null;
  if (details.length > DECISION_DETAILS_MAX) {
    throw new MemoryRefusal(`The details are ${details.length} characters; keep them to ${DECISION_DETAILS_MAX} at most.`);
  }
  return details;
}

// Limits

function contentBytes(doc: MemoryDoc): number {
  let total = Buffer.byteLength(renderDecisions(doc), "utf8");
  for (const memory of doc.memories) total += Buffer.byteLength(renderMemory(memory), "utf8");
  return total;
}

function kb(bytes: number): string {
  return (bytes / 1024).toFixed(1);
}

/**
 * Refuses a change that grows memory past a limit. A change that shrinks it always passes.
 * `block: false` skips the block budget, for changes that only move a date.
 */
function checkLimits(before: MemoryDoc, after: MemoryDoc, now: Date, block = true): void {
  const blockAfter = block ? measureBlock(after, now) : 0;
  // Growth is also checked without the decision title lines and the details markers.
  if (
    blockAfter > INJECT_BUDGET_BYTES &&
    blockAfter > measureBlock(before, now) &&
    measureGrowth(after, now) > measureGrowth(before, now)
  ) {
    throw new MemoryRefusal(
      `Memory is full: merge, shorten or remove something. The always-loaded block would be ${kb(blockAfter)} KB, ` +
        `over the ${INJECT_BUDGET_BYTES / 1024} KB limit. Shorten long descriptions or status bodies, merge memories ` +
        "on the same topic, or remove status memories for finished work.",
    );
  }
  const folderAfter = contentBytes(after);
  if (folderAfter > PROJECT_MAX_BYTES && folderAfter > contentBytes(before)) {
    throw new MemoryRefusal(
      `Memory is full: merge, shorten or remove something. The project memory files would take ${kb(folderAfter)} KB, ` +
        `over the ${PROJECT_MAX_BYTES / 1024} KB limit. Shorten long bodies or details, or remove memories and ` +
        "decisions that no longer matter.",
    );
  }
}

// Writes

/**
 * A rewrite drops anything the parser didn't understand (prose, odd fields), so keep the
 * hand-edited original next to it as .bak when that happens.
 */
async function backupIfLossy(file: string, source: string | null, reparsed: string | null): Promise<void> {
  if (source === null || reparsed === null || source === reparsed) return;
  await copyFile(file, `${file}.bak`).catch((error: unknown) =>
    console.error("[project-memory] backup before rewrite failed", error),
  );
}

/** Writes only the files the affected entries live in. */
async function writeAffected(project: ProjectRef, doc: MemoryDoc, sources: Sources, affected: Affected): Promise<void> {
  for (const id of affected.memories) {
    const file = memoryFile(project, id);
    const memory = findMemory(doc, id);
    if (!memory) {
      await removeFile(file);
      continue;
    }
    const source = sources.memories.get(id) ?? null;
    await backupIfLossy(file, source, source === null ? null : renderMemory(parseMemory(id, source)));
    await writeAtomic(file, renderMemory(memory));
  }
  if (affected.decisions.length) {
    const file = decisionsFile(project);
    const source = sources.decisions;
    if (source !== null) {
      const parsed = parseDecisions(source);
      const reparsed = renderDecisions({ ...emptyDoc(project.name, project.key), ...parsed });
      await backupIfLossy(file, source, reparsed);
    }
    await writeAtomic(file, renderDecisions(doc));
  }
}

/** Gives hand-written entries a date right before their file is written. */
function fillDates(doc: MemoryDoc, affected: Affected, date: string): void {
  for (const id of affected.memories) {
    const memory = findMemory(doc, id);
    if (!memory) continue;
    if (!memory.updated) memory.updated = date;
    if (!memory.created) memory.created = memory.updated;
  }
  if (affected.decisions.length) {
    for (const decision of doc.decisions) if (!decision.date) decision.date = date;
  }
}

export interface MutationResult {
  /** Null when the change turned out to change nothing. */
  change: MemoryChange | null;
  memory: MemoryEntry | null;
  decision: DecisionEntry | null;
  doc: MemoryDoc;
  /** The chat row stored with the change, if any. */
  row: TimelineRowData | null;
  /** Decisions made active again by removing the decision that superseded them. */
  reactivated: string[];
  /** contentHash before and after the change, both taken under the project lock. */
  hashBefore: string;
  hashAfter: string;
  /** Set by saveMemory when an update changed the memory's title. */
  titleChanged?: boolean;
  /** Set by saveMemory when an update changed the body but left the description as it was. */
  descriptionKept?: boolean;
}

/** Where an agent change's chat row goes. */
export interface RowTarget {
  workspaceId: string;
}

interface ApplyContext {
  log: StoredChange[];
  now: Date;
  date: string;
  /** Memory ids in use now or in the change log, so a new memory never takes an old id. */
  takenMemoryIds: Set<string>;
}

interface ApplySummary {
  kind: EntryKind;
  entryId: string;
  replaced?: string[];
  reactivated?: string[];
  /** Skip the size limits (removes must always work). */
  skipLimits?: boolean;
  /** Skip only the block budget (the change just moves a date; buildInjection trims the block). */
  skipBlockLimit?: boolean;
}

function makeRow(
  project: ProjectRef,
  target: RowTarget,
  change: StoredChange,
  replaced: string[],
): TimelineRowData {
  const memory = change.kind === "memory"
    ? (change.after.memories.find((entry) => entry.id === change.entryId) ??
      change.before.memories.find((entry) => entry.id === change.entryId))
    : undefined;
  const decision = change.kind === "decision"
    ? (change.after.decisions.find((entry) => entry.id === change.entryId) ??
      change.before.decisions.find((entry) => entry.id === change.entryId))
    : undefined;
  return {
    workspaceId: target.workspaceId,
    changeId: change.id,
    action: change.action,
    kind: change.kind,
    entryId: change.entryId,
    memoryType: memory?.type ?? null,
    title: change.title,
    summary: memory ? memory.description || null : (decision?.why ?? null),
    replaced,
    projectName: project.name,
    undone: false,
  };
}

/**
 * Runs one change under the project lock: load, apply, check limits, diff, then write the
 * touched files and the log.
 */
async function mutate(
  project: ProjectRef,
  actor: Actor,
  action: ChangeAction,
  apply: (doc: MemoryDoc, context: ApplyContext) => ApplySummary,
  rowTarget?: RowTarget,
): Promise<MutationResult> {
  return withLock(project, async () => {
    const sources = await readSources(project);
    const doc = docFrom(project, sources);
    const log = await readLog(project);
    doc.nextDecision = Math.min(MAX_ID_NUMBER + 1, Math.max(doc.nextDecision, log.nextDecision));
    const before = structuredClone(doc);
    const hashBefore = contentHash(before);
    const now = new Date();
    const date = today(now);
    const takenMemoryIds = new Set([
      ...sources.fileIds,
      ...doc.memories.map((entry) => entry.id),
      ...log.changes.filter((change) => change.kind === "memory").map((change) => change.entryId),
    ]);
    const summary = apply(doc, { log: log.changes, now, date, takenMemoryIds });
    const affected = diff(before, doc);
    const memory = summary.kind === "memory" ? (findMemory(doc, summary.entryId) ?? null) : null;
    const decision = summary.kind === "decision" ? (findDecision(doc, summary.entryId) ?? null) : null;
    const reactivated = summary.reactivated ?? [];
    if (!affected.memories.length && !affected.decisions.length) {
      return { change: null, memory, decision, doc, row: null, reactivated, hashBefore, hashAfter: hashBefore };
    }
    fillDates(doc, affected, date);
    if (!summary.skipLimits) checkLimits(before, doc, now, !summary.skipBlockLimit);

    const subject =
      summary.kind === "memory"
        ? (findMemory(doc, summary.entryId) ?? findMemory(before, summary.entryId))
        : (findDecision(doc, summary.entryId) ?? findDecision(before, summary.entryId));
    const change: StoredChange = {
      id: newChangeId(),
      at: now.toISOString(),
      action,
      kind: summary.kind,
      entryId: summary.entryId,
      title: subject?.title ?? summary.entryId,
      agentId: actor.agentId,
      agentTitle: actor.agentTitle,
      undone: false,
      before: takeSnapshot(before, affected),
      after: takeSnapshot(doc, affected),
      affected,
      row: null,
    };
    if (rowTarget) change.row = makeRow(project, rowTarget, change, summary.replaced ?? []);

    await writeAffected(project, doc, sources, affected);
    try {
      await writeLog(project, { nextDecision: doc.nextDecision, changes: [...log.changes, change] });
    } catch (error) {
      // The memory itself is saved; only undo history for this change is lost.
      console.error("[project-memory] change log write failed", error);
    }
    emitChange(project);
    return {
      change: memoryChange.parse(change),
      memory: summary.kind === "memory" ? (findMemory(doc, summary.entryId) ?? null) : null,
      decision: summary.kind === "decision" ? (findDecision(doc, summary.entryId) ?? null) : null,
      doc,
      row: change.row,
      reactivated,
      hashBefore,
      hashAfter: contentHash(doc),
    };
  });
}

// Duplicate check

function similarRefusal(kind: EntryKind, candidates: Candidate[]): MemoryRefusal {
  const list = candidates.map((candidate) => `- [${candidate.id}] ${candidate.text}`).join("\n");
  if (kind === "memory") {
    return new MemoryRefusal(
      `Similar memories already exist:\n${list}\nUpdate one of these with \`updates: <id>\`, or save anyway with \`new: true\`.`,
    );
  }
  return new MemoryRefusal(
    `Similar decisions already exist:\n${list}\nTo correct or add to one, save again with \`updates: <id>\`. ` +
      'If the user changed the decision, use `supersedes: ["<id>"]`. To keep both, save anyway with `new: true`.',
  );
}

// Operations

export interface SaveMemoryInput {
  title?: string;
  description?: string;
  type?: MemoryType;
  body?: string;
  /** Id of an existing memory to change instead of adding one. */
  updates?: string;
  /** YYYY-MM-DD the memory was last true, for imports. Defaults to today. */
  date?: string;
  /** Skip the duplicate check. */
  force?: boolean;
}

export async function saveMemory(
  project: ProjectRef,
  actor: Actor,
  input: SaveMemoryInput,
  rowTarget?: RowTarget,
): Promise<MutationResult> {
  const title = input.title === undefined ? undefined : cleanLine(input.title, MEMORY_TITLE_MAX, "The title");
  const description =
    input.description === undefined ? undefined : cleanLine(input.description, MEMORY_DESCRIPTION_MAX, "The description");
  const body = input.body === undefined ? undefined : cleanBody(input.body);
  let titleChanged = false;
  let descriptionKept = false;
  const result = await mutate(
    project,
    actor,
    input.updates ? "update" : "add",
    (doc, { date: todayDate, takenMemoryIds }) => {
      const date = cleanDate(input.date, todayDate) ?? todayDate;
      if (input.updates) {
        const target = findMemory(doc, input.updates);
        if (!target) {
          throw new MemoryRefusal(`updates: memory "${input.updates}" does not exist. Read the memory index again for current ids.`);
        }
        titleChanged = title !== undefined && title !== target.title;
        descriptionKept = body !== undefined && body !== target.body && (description ?? target.description) === target.description;
        const onlyDate = [title, description, input.type, body].every((value) => value === undefined);
        Object.assign(target, {
          title: title ?? target.title,
          description: description ?? target.description,
          type: input.type ?? target.type,
          body: body ?? target.body,
          updated: date,
          by: actor.by,
        });
        // Saving it again unchanged only resets its date, like Still true in the panel.
        return { kind: "memory", entryId: target.id, skipBlockLimit: onlyDate };
      }
      if (title === undefined) throw new MemoryRefusal("A new memory needs a `title`.");
      if (description === undefined) {
        throw new MemoryRefusal("A new memory needs a `description`: one line that states the fact itself.");
      }
      if (!input.type) throw new MemoryRefusal("A new memory needs a `type`: context, status or gotcha.");
      if (!input.force) {
        const similar = findSimilar(
          `${title} ${description}`,
          title,
          doc.memories.map((memory) => ({
            id: memory.id,
            title: memory.title,
            words: `${memory.title} ${memory.description}`,
            text: memory.description ? `${memory.title}: ${memory.description}` : memory.title,
          })),
        );
        if (similar.length) throw similarRefusal("memory", similar);
      }
      const id = allocateMemoryId(title, takenMemoryIds);
      doc.memories.push({
        id,
        type: input.type,
        title,
        description,
        body: body ?? "",
        updated: date,
        created: date,
        by: actor.by,
      });
      return { kind: "memory", entryId: id };
    },
    rowTarget,
  );
  return result.change ? { ...result, titleChanged, descriptionKept } : result;
}

export interface SaveDecisionInput {
  title: string;
  why?: string | null;
  details?: string | null;
  supersedes?: string[];
  /** YYYY-MM-DD when the decision was made, for imports. Defaults to today. */
  date?: string;
  force?: boolean;
}

/** Accepts a real YYYY-MM-DD date that isn't in the future. */
function cleanDate(value: string | undefined, today: string): string | null {
  if (value === undefined) return null;
  const date = value.trim();
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(`${date}T00:00:00Z`));
  if (!valid || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) {
    throw new MemoryRefusal(`date: "${value}" is not a valid YYYY-MM-DD date.`);
  }
  if (date > today) throw new MemoryRefusal(`date: ${date} is in the future.`);
  return date;
}

export async function saveDecision(
  project: ProjectRef,
  actor: Actor,
  input: SaveDecisionInput,
  rowTarget?: RowTarget,
): Promise<MutationResult> {
  const title = cleanLine(input.title, DECISION_TITLE_MAX, "The title");
  const why = cleanOptionalLine(input.why, DECISION_WHY_MAX, "The reason (why)");
  const details = cleanDetails(input.details);
  const supersedes = [...new Set(input.supersedes ?? [])];
  return mutate(
    project,
    actor,
    "add",
    (doc, { date }) => {
      for (const old of supersedes) {
        if (!DECISION_ID_PATTERN.test(old)) throw new MemoryRefusal(`supersedes: "${old}" is not a decision id.`);
        const target = findDecision(doc, old);
        if (!target) throw new MemoryRefusal(`supersedes: ${old} does not exist. Read the decisions again for current ids.`);
        if (target.supersededBy) {
          throw new MemoryRefusal(`${old} is already superseded by ${target.supersededBy}; supersede ${target.supersededBy} instead.`);
        }
      }
      if (!input.force) {
        const similar = findSimilar(
          `${title} ${why ?? ""}`,
          title,
          doc.decisions
            .filter((decision) => !decision.supersededBy && !supersedes.includes(decision.id))
            .map((decision) => ({
              id: decision.id,
              title: decision.title,
              words: `${decision.title} ${decision.why ?? ""}`,
              text: decision.why ? `${decision.title} (why: ${decision.why})` : decision.title,
            })),
        );
        if (similar.length) throw similarRefusal("decision", similar);
      }
      const decided = cleanDate(input.date, date) ?? date;
      const id = allocateDecisionId(doc);
      for (const old of supersedes) findDecision(doc, old)!.supersededBy = id;
      doc.decisions.push({ id, title, why, details, date: decided, by: actor.by, supersedes, supersededBy: null });
      return { kind: "decision", entryId: id, replaced: supersedes };
    },
    rowTarget,
  );
}

export interface MemoryFields {
  title: string;
  description: string;
  type: MemoryType;
  body: string;
}

export interface DecisionFields {
  title: string;
  why: string | null;
  details: string | null;
}

function cleanMemoryFields(fields: MemoryFields): MemoryFields {
  return {
    title: cleanLine(fields.title, MEMORY_TITLE_MAX, "The title"),
    description: cleanLine(fields.description, MEMORY_DESCRIPTION_MAX, "The description"),
    type: fields.type,
    body: cleanBody(fields.body),
  };
}

function cleanDecisionFields(fields: DecisionFields): DecisionFields {
  return {
    title: cleanLine(fields.title, DECISION_TITLE_MAX, "The title"),
    why: cleanOptionalLine(fields.why, DECISION_WHY_MAX, "The reason (why)"),
    details: cleanDetails(fields.details),
  };
}

/** A panel edit of a memory. */
export async function updateMemory(project: ProjectRef, actor: Actor, id: string, input: MemoryFields): Promise<MutationResult> {
  const fields = cleanMemoryFields(input);
  return mutate(project, actor, "update", (doc, { date }) => {
    const target = findMemory(doc, id);
    if (!target) throw new MemoryRefusal(`Memory "${id}" does not exist.`);
    Object.assign(target, fields, { updated: date, by: actor.by });
    return { kind: "memory", entryId: id };
  });
}

/**
 * An edit of a decision, from the panel or an agent's `updates`. Fields left undefined stay as
 * they are. It keeps its id, date and author, so a typo fix doesn't move it up.
 */
export async function updateDecision(
  project: ProjectRef,
  actor: Actor,
  id: string,
  input: Partial<DecisionFields>,
  rowTarget?: RowTarget,
): Promise<MutationResult> {
  const fields: Partial<DecisionFields> = {};
  if (input.title !== undefined) fields.title = cleanLine(input.title, DECISION_TITLE_MAX, "The title");
  if (input.why !== undefined) fields.why = cleanOptionalLine(input.why, DECISION_WHY_MAX, "The reason (why)");
  if (input.details !== undefined) fields.details = cleanDetails(input.details);
  return mutate(
    project,
    actor,
    "update",
    (doc) => {
      const target = findDecision(doc, id);
      if (!target) throw new MemoryRefusal(`Decision ${id} does not exist.`);
      Object.assign(target, fields);
      return { kind: "decision", entryId: id };
    },
    rowTarget,
  );
}

/** Resolves an id from the remove tool: decision ids look like d3, anything else is a memory. */
export function kindOfId(id: string): EntryKind {
  return DECISION_ID_PATTERN.test(id) ? "decision" : "memory";
}

export function removeEntry(
  project: ProjectRef,
  actor: Actor,
  kind: EntryKind,
  id: string,
  rowTarget?: RowTarget,
): Promise<MutationResult> {
  return mutate(
    project,
    actor,
    "delete",
    (doc) => {
      if (kind === "memory") {
        if (!findMemory(doc, id)) throw new MemoryRefusal(`Memory "${id}" does not exist.`);
        doc.memories = doc.memories.filter((entry) => entry.id !== id);
        return { kind, entryId: id, skipLimits: true };
      }
      if (!findDecision(doc, id)) throw new MemoryRefusal(`Decision ${id} does not exist.`);
      doc.decisions = doc.decisions.filter((entry) => entry.id !== id);
      const reactivated: string[] = [];
      for (const decision of doc.decisions) {
        // Decisions this one replaced become active again.
        if (decision.supersededBy === id) {
          decision.supersededBy = null;
          reactivated.push(decision.id);
        }
        decision.supersedes = decision.supersedes.filter((other) => other !== id);
      }
      return { kind, entryId: id, reactivated, skipLimits: true };
    },
    rowTarget,
  );
}

/** Resets a memory's age without changing its content. Works for every memory type. */
export function markStillTrue(project: ProjectRef, actor: Actor, id: string): Promise<MutationResult> {
  return mutate(project, actor, "still-true", (doc, { date }) => {
    const target = findMemory(doc, id);
    if (!target) throw new MemoryRefusal(`Memory "${id}" does not exist.`);
    target.updated = date;
    return { kind: "memory", entryId: id, skipBlockLimit: true };
  });
}

export interface UndoResult {
  undone: boolean;
  message: string;
  /** The undone change's chat row, marked undone, so the caller can re-append it. */
  row: TimelineRowData | null;
  agentId: string | null;
}

function describeAction(action: ChangeAction): string {
  switch (action) {
    case "add":
      return "adding";
    case "update":
      return "updating";
    case "delete":
      return "removing";
    case "still-true":
      return "marking still true";
    case "undo":
      return "undoing";
  }
}

export async function undoChange(project: ProjectRef, actor: Actor, changeId: string): Promise<UndoResult> {
  if (!CHANGE_ID_PATTERN.test(changeId)) return { undone: false, message: "Invalid change id.", row: null, agentId: null };
  let outcome: UndoResult = { undone: false, message: "", row: null, agentId: null };
  try {
    await mutate(project, actor, "undo", (doc, { log }) => {
      const target = log.find((change) => change.id === changeId);
      if (!target) throw new MemoryRefusal("That change is too old to undo; edit the entry in the panel instead.");
      if (target.action === "undo") throw new MemoryRefusal("An undo can't be undone.");
      if (target.undone) throw new MemoryRefusal("Already undone.");
      for (const id of target.affected.memories) {
        const expected = target.after.memories.find((entry) => entry.id === id);
        if (!sameEntry(findMemory(doc, id), expected)) {
          throw new MemoryRefusal(`Memory "${id}" changed after this, so it can't be undone. Edit it in the panel.`);
        }
      }
      for (const id of target.affected.decisions) {
        const expected = target.after.decisions.find((entry) => entry.id === id);
        if (!sameEntry(findDecision(doc, id), expected)) {
          throw new MemoryRefusal(`Decision ${id} changed after this, so it can't be undone. Edit it in the panel.`);
        }
      }
      const memoryIds = new Set(target.affected.memories);
      const decisionIds = new Set(target.affected.decisions);
      doc.memories = doc.memories.filter((entry) => !memoryIds.has(entry.id));
      doc.decisions = doc.decisions.filter((entry) => !decisionIds.has(entry.id));
      doc.memories.push(...structuredClone(target.before.memories));
      doc.decisions.push(...structuredClone(target.before.decisions));
      doc.memories = sortMemories(doc.memories);
      target.undone = true;
      if (target.row) target.row = { ...target.row, undone: true };
      outcome = {
        undone: true,
        message: `Undid ${describeAction(target.action)} ${target.kind} ${target.entryId}.`,
        row: target.row,
        agentId: target.agentId,
      };
      return { kind: target.kind, entryId: target.entryId };
    });
  } catch (error) {
    if (error instanceof MemoryRefusal) return { undone: false, message: error.message, row: null, agentId: null };
    throw error;
  }
  return outcome;
}

export interface RowRefresh {
  row: TimelineRowData;
  agentId: string | null;
}

/**
 * An edit from an agent's chat row folds into that agent's change while the entry is still
 * exactly what the change left, so the row's Undo keeps working. Returns null when it can't
 * (the entry moved on), and the caller makes a normal edit instead.
 */
export async function amendFromRow(
  project: ProjectRef,
  changeId: string,
  edit: { kind: "memory"; id: string; fields: MemoryFields } | { kind: "decision"; id: string; fields: DecisionFields },
): Promise<{ memory: MemoryEntry | null; decision: DecisionEntry | null; refresh: RowRefresh | null } | null> {
  const fields = edit.kind === "memory" ? cleanMemoryFields(edit.fields) : cleanDecisionFields(edit.fields);
  return withLock(project, async () => {
    const sources = await readSources(project);
    const doc = docFrom(project, sources);
    const log = await readLog(project);
    const target = log.changes.find((change) => change.id === changeId);
    if (!target || target.kind !== edit.kind || target.entryId !== edit.id || target.undone) return null;
    if (target.action !== "add" && target.action !== "update") return null;
    const before = structuredClone(doc);
    const now = new Date();
    let memory: MemoryEntry | null = null;
    let decision: DecisionEntry | null = null;
    if (edit.kind === "memory") {
      const entry = findMemory(doc, edit.id);
      const snapshot = target.after.memories.find((item) => item.id === edit.id);
      if (!entry || !snapshot || !sameEntry(entry, snapshot)) return null;
      Object.assign(entry, fields);
      memory = entry;
      target.after.memories = target.after.memories.map((item) => (item.id === entry.id ? structuredClone(entry) : item));
    } else {
      const entry = findDecision(doc, edit.id);
      const snapshot = target.after.decisions.find((item) => item.id === edit.id);
      if (!entry || !snapshot || !sameEntry(entry, snapshot)) return null;
      Object.assign(entry, fields);
      decision = entry;
      target.after.decisions = target.after.decisions.map((item) => (item.id === entry.id ? structuredClone(entry) : item));
    }
    checkLimits(before, doc, now);
    const entry = memory ?? decision!;
    target.title = entry.title;
    if (target.row) {
      target.row = {
        ...target.row,
        title: entry.title,
        summary: memory ? memory.description || null : decision!.why,
        memoryType: memory ? memory.type : target.row.memoryType,
      };
    }
    const affected: Affected =
      edit.kind === "memory" ? { memories: [edit.id], decisions: [] } : { memories: [], decisions: [edit.id] };
    await writeAffected(project, doc, sources, affected);
    await writeLog(project, { nextDecision: Math.max(doc.nextDecision, log.nextDecision), changes: log.changes });
    emitChange(project);
    return { memory, decision, refresh: target.row ? { row: target.row, agentId: target.agentId } : null };
  });
}

/** Points every live chat row about an entry at its current text, after a panel edit. */
export function refreshRowsForEntry(
  project: ProjectRef,
  kind: EntryKind,
  entry: MemoryEntry | DecisionEntry,
): Promise<RowRefresh[]> {
  return withLock(project, async () => {
    const log = await readLog(project);
    const refreshed: RowRefresh[] = [];
    for (const change of log.changes) {
      const row = change.row;
      if (!row || change.undone || row.kind !== kind || row.entryId !== entry.id || change.action === "delete") continue;
      const memory = kind === "memory" ? (entry as MemoryEntry) : null;
      change.row = {
        ...row,
        title: entry.title,
        summary: memory ? memory.description || null : (entry as DecisionEntry).why,
        memoryType: memory ? memory.type : row.memoryType,
      };
      refreshed.push({ row: change.row, agentId: change.agentId });
    }
    if (refreshed.length) await writeLog(project, log);
    return refreshed;
  });
}

/** Memory and folder sizes for the panel and tool results. */
export function blockBytes(doc: MemoryDoc, now = new Date()): number {
  return measureBlock(doc, now);
}
