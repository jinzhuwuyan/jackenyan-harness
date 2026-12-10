import { createHash } from "node:crypto";
import {
  FRESH_STATUS_DAYS,
  FRESH_STATUS_INJECT_MAX,
  FRESH_STATUS_MAX,
  INJECTED_DECISIONS,
  INJECTED_DECISION_TITLE_MAX,
  INJECTED_DECISION_WHY_MAX,
  INJECTED_TAIL_BYTES,
  INJECTED_TAIL_MAX,
  INJECT_BUDGET_BYTES,
  MEMORY_DESCRIPTION_MAX,
  MEMORY_TITLE_MAX,
  OLD_NOTE_DAYS,
  STALE_STATUS_DAYS,
  type DecisionEntry,
  type MemoryEntry,
  type MemoryType,
} from "../shared/memory";
import type { SavePolicy } from "../shared/settings";
import {
  addDays,
  ageInDays,
  oneLine,
  sortDecisions,
  sortMemories,
  truncate,
  truncateBytes,
  type MemoryDoc,
} from "./format";

/**
 * How current a status memory is. Fresh: updated less than FRESH_STATUS_DAYS ago. Unconfirmed:
 * up to STALE_STATUS_DAYS old, still shown in full. Stale: older, or without a readable date.
 */
export type StatusAge = "fresh" | "unconfirmed" | "stale";

/** Null for memories that aren't status. */
export function statusAge(memory: MemoryEntry, now: Date): StatusAge | null {
  if (memory.type !== "status") return null;
  const age = ageInDays(memory.updated, now);
  if (age === null) return "stale";
  if (age < FRESH_STATUS_DAYS) return "fresh";
  return age <= STALE_STATUS_DAYS ? "unconfirmed" : "stale";
}

export function isFresh(memory: MemoryEntry, now: Date): boolean {
  return statusAge(memory, now) === "fresh";
}

/** Status memories for the Review list: not fresh (unconfirmed or stale). */
export function staleStatusIds(doc: MemoryDoc, now: Date): string[] {
  return sortMemories(doc.memories)
    .filter((memory) => memory.type === "status" && !isFresh(memory, now))
    .map((memory) => memory.id);
}

/** Status memories that are unconfirmed but not stale yet. */
export function unconfirmedStatusIds(doc: MemoryDoc, now: Date): string[] {
  return sortMemories(doc.memories)
    .filter((memory) => statusAge(memory, now) === "unconfirmed")
    .map((memory) => memory.id);
}

/** The status memories shown in full in the block: newest first, fresh before unconfirmed. */
export function statusInFull(doc: MemoryDoc, now: Date): MemoryEntry[] {
  const sorted = sortMemories(doc.memories);
  return [
    ...sorted.filter((memory) => statusAge(memory, now) === "fresh"),
    ...sorted.filter((memory) => statusAge(memory, now) === "unconfirmed"),
  ].slice(0, FRESH_STATUS_MAX);
}

function ageText(memory: MemoryEntry, now: Date): string {
  const age = ageInDays(memory.updated, now);
  if (age === null) return "date unknown";
  if (statusAge(memory, now) === "unconfirmed") return `not confirmed for ${age} days, check before relying on it`;
  if (age <= 0) return "updated today";
  if (age === 1) return "updated yesterday";
  return `updated ${age} days ago`;
}

/** Index marker for a status memory that isn't fresh. */
function statusMarker(memory: MemoryEntry, now: Date): string {
  const state = statusAge(memory, now);
  if (state === "unconfirmed") return ` (not confirmed for ${ageInDays(memory.updated, now)} days)`;
  if (state !== "stale") return "";
  if (ageInDays(memory.updated, now) === null) return " (stale, no date)";
  return ` (stale since ${addDays(memory.updated, STALE_STATUS_DAYS + 1)})`;
}

export const POLICY: Record<SavePolicy, string> = {
  careful:
    "Save policy (careful): decisions only when the user settles one. Context: what the user " +
    "states, plus facts you verified that a future agent needs. Status: the state of work the " +
    "user gave you, when you stop halfway. Gotcha: your own findings, only if verified (you hit " +
    "the problem, it's not a guess) and a future agent would waste time or break something " +
    "without it.",
  liberal:
    "Save policy (liberal): save anything you judge useful for future agents in this project, " +
    "as a decision, context, status or gotcha memory.",
};

/** The one policy line in the block. The save tool description has the rest. */
const POLICY_LINE: Record<SavePolicy, string> = {
  careful:
    "Save policy: careful. Save decisions the user settles, facts you verified, the state of unfinished " +
    "work when you stop, and gotchas you actually hit.",
  liberal: "Save policy: liberal. Save anything you judge useful for future agents in this project.",
};

const OVERRIDE = "The user's current instructions override this memory.";
const RULES =
  "Rules (how to build, test, commit, deploy, write code) don't go here: add them to the project's " +
  "AGENTS.md. If there is none, create it, and for Claude Code also a CLAUDE.md that contains `@AGENTS.md`.";
const SECRETS = "Never save secrets, passwords, tokens or other credentials.";

/**
 * What to save and how to keep it, in full. Goes at the end of a plain project_memory_read. The
 * save tool's description has the policy and a shorter version of the rest.
 */
export function savePolicyText(policy: SavePolicy): string {
  return [
    POLICY[policy],
    "Don't save what's already in AGENTS.md, CLAUDE.md or your global instructions, or anything",
    "that isn't specific to this project. Give memories a short name of 2 to 5 words as the title",
    "(it becomes the id) and put the fact in the description.",
    "If the project keeps its own decision records (for example docs/decisions, ADRs, or notes",
    "linked from AGENTS.md), write the decision there and don't save it here too. Save here only",
    "decisions the project has no place for.",
    "Before adding a memory, check the index and update an existing one (`updates: <id>`) instead",
    "when it covers the topic. Keep status memories current: update them when the state changes.",
    "A status marked \"not confirmed\" or stale may be out of date: check it before you rely on it.",
    "If it's still true, save it again with `updates: <id>` (this resets its date). If the work is",
    "done, remove it. Do the same for a context or gotcha memory marked \"not confirmed since\" a month.",
  ].join(" ");
}

/**
 * The full usage text, at the end of a plain project_memory_read. Agents without the block (ACP
 * providers) only get this.
 */
export function usage(policy: SavePolicy): string {
  return ["How to use it:", OVERRIDE, RULES, SECRETS, savePolicyText(policy), "Subagents can only read."].join(" ");
}

/** The short usage lines in the block. The rest is in the save tool's description. */
export function blockUsage(policy: SavePolicy): string[] {
  return [
    OVERRIDE,
    RULES,
    SECRETS,
    // On its own line so agents find it at a glance.
    `${POLICY_LINE[policy]} Update an entry (\`updates: <id>\`) instead of adding a similar one. ` +
      "Subagents can only read. The project_memory_save description has the rest.",
  ];
}

const TYPE_HEADINGS: Array<[MemoryType, string]> = [
  ["status", "Status"],
  ["context", "Context"],
  ["gotcha", "Gotchas"],
];

/** Index marker for an entry with a body or details to read. */
export const DETAILS_MARKER = " (+ details)";
/** End of a status body cut in the block. */
const BODY_CUT = " (cut, read it for the rest)";
/** Line before the title-only lines for older decisions. */
const TAIL_HEADING = "Older decisions, titles only (read one for its why):";

/** True for a context or gotcha memory updated more than OLD_NOTE_DAYS ago. */
export function isOldNote(memory: MemoryEntry, now: Date): boolean {
  if (memory.type === "status") return false;
  const age = ageInDays(memory.updated, now);
  return age !== null && age > OLD_NOTE_DAYS;
}

/** Context and gotcha memories for the Review list: older than OLD_NOTE_DAYS. */
export function oldNoteIds(doc: MemoryDoc, now: Date): string[] {
  return sortMemories(doc.memories)
    .filter((memory) => isOldNote(memory, now))
    .map((memory) => memory.id);
}

/** A decision line in the block, with its why on the next line when it has one. */
interface DecisionLine {
  line: string;
  why: string | null;
}

interface IndexLine {
  type: MemoryType;
  id: string;
  updated: string;
  line: string;
}

interface BlockParts {
  head: string[];
  status: string[];
  /** Index lines, in the order they are shown. */
  index: IndexLine[];
  /** Index lines dropped to fit the budget. */
  indexDropped: number;
  /** The newest active decisions, newest first. */
  decisions: DecisionLine[];
  /** Title-only lines for older active decisions, filled by fillTail. */
  tail: string[];
  /** Active decisions after the newest INJECTED_DECISIONS. */
  older: string[];
  usage: string[];
}

/** `markers: false` leaves out the " (+ details)" markers, for the growth check. */
interface PartsOptions {
  markers: boolean;
}

function decisionPrefix(decision: DecisionEntry, options: PartsOptions): string {
  const date = decision.date ? `${oneLine(decision.date)}: ` : "";
  const details = options.markers && decision.details?.trim() ? DETAILS_MARKER : "";
  return `- [${decision.id}] ${date}${truncate(oneLine(decision.title), INJECTED_DECISION_TITLE_MAX)}${details}`;
}

function parts(doc: MemoryDoc, policy: SavePolicy, now: Date, options: PartsOptions = { markers: true }): BlockParts {
  const head = [
    `# Project memory: ${oneLine(doc.name)}`,
    "Titles are not the whole entry. Entries marked (+ details) have more to read: before you work on " +
      "their topic, read them with project_memory_read.",
  ];

  const status: string[] = [];
  const inFull = statusInFull(doc, now);
  if (inFull.length) {
    status.push("", "## Current status");
    for (const memory of inFull) {
      status.push("", `### [${memory.id}] ${truncate(oneLine(memory.title), MEMORY_TITLE_MAX)} (${ageText(memory, now)})`);
      const description = truncate(oneLine(memory.description), MEMORY_DESCRIPTION_MAX);
      if (description) status.push(description);
      const body = memory.body.trim();
      if (body) status.push(truncateBytes(body, FRESH_STATUS_INJECT_MAX, BODY_CUT));
    }
  }

  // Status memories shown in full are not repeated in the index.
  const shown = new Set(inFull.map((memory) => memory.id));
  const index: IndexLine[] = [];
  for (const memory of sortMemories(doc.memories)) {
    if (shown.has(memory.id)) continue;
    const title = truncate(oneLine(memory.title), MEMORY_TITLE_MAX);
    const description = truncate(oneLine(memory.description), MEMORY_DESCRIPTION_MAX);
    const details = options.markers && memory.body.trim() ? DETAILS_MARKER : "";
    const marker = isOldNote(memory, now)
      ? ` (not confirmed since ${memory.updated.slice(0, 7)})`
      : statusMarker(memory, now);
    index.push({
      type: memory.type,
      id: memory.id,
      updated: memory.updated,
      line: `- [${memory.id}] ${title}${description ? `: ${description}` : ""}${details}${marker}`,
    });
  }

  const decisions: DecisionLine[] = [];
  const older: string[] = [];
  const active = sortDecisions(doc.decisions.filter((decision) => !decision.supersededBy));
  for (const decision of active.slice(0, INJECTED_DECISIONS)) {
    const why = oneLine(decision.why ?? "");
    decisions.push({ line: decisionPrefix(decision, options), why: why ? `  why: ${truncate(why, INJECTED_DECISION_WHY_MAX)}` : null });
  }
  for (const decision of active.slice(INJECTED_DECISIONS)) older.push(decisionPrefix(decision, options));

  if (!doc.memories.length && !active.length) head.push("", "Nothing recorded yet.");
  return { head, status, index, indexDropped: 0, decisions, tail: [], older, usage: ["", ...blockUsage(policy)] };
}

function join(block: BlockParts): string {
  const index: string[] = [];
  if (block.index.length || block.indexDropped) {
    index.push("", "## Memory index");
    for (const [type, heading] of TYPE_HEADINGS) {
      const ofType = block.index.filter((item) => item.type === type);
      if (ofType.length) index.push(`${heading}:`, ...ofType.map((item) => item.line));
    }
    if (block.indexDropped) index.push(`- ${block.indexDropped} more not shown; call project_memory_read for them.`);
  }
  const decisions: string[] = [];
  if (block.decisions.length) {
    decisions.push("", "## Decisions (newest first)");
    for (const item of block.decisions) decisions.push(item.line, ...(item.why ? [item.why] : []));
    if (block.tail.length) decisions.push(TAIL_HEADING, ...block.tail);
    const hidden = block.older.length - block.tail.length;
    if (hidden > 0) decisions.push(`- ${hidden} older decisions not shown.`);
  }
  return [...block.head, ...block.status, ...index, ...decisions, ...block.usage].join("\n");
}

function bytes(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

/**
 * Adds title-only lines for older decisions: at most INJECTED_TAIL_MAX lines and
 * INJECTED_TAIL_BYTES, and only while the block stays within the budget. Returns the text.
 */
function fillTail(block: BlockParts): string {
  let text = join(block);
  if (bytes(text) > INJECT_BUDGET_BYTES) return text;
  let tailBytes = 0;
  for (const line of block.older.slice(0, INJECTED_TAIL_MAX)) {
    tailBytes += bytes(line) + 1;
    if (tailBytes > INJECTED_TAIL_BYTES) break;
    block.tail.push(line);
    const next = join(block);
    if (bytes(next) > INJECT_BUDGET_BYTES) {
      block.tail.pop();
      break;
    }
    text = next;
  }
  return text;
}

/**
 * Size of the block as the panel and save results show it, with the title-only lines for older
 * decisions. It's the larger of the two policies, so the number doesn't depend on the setting.
 */
export function measureBlock(doc: MemoryDoc, now: Date): number {
  return Math.max(bytes(fillTail(parts(doc, "careful", now))), bytes(fillTail(parts(doc, "liberal", now))));
}

/**
 * Size the store compares to tell whether a change grows the block. It leaves out the
 * title-only lines and the " (+ details)" markers, so neither can get a save refused.
 */
export function measureGrowth(doc: MemoryDoc, now: Date): number {
  const plain = { markers: false };
  return Math.max(bytes(join(parts(doc, "careful", now, plain))), bytes(join(parts(doc, "liberal", now, plain))));
}

const CUT_NOTE = "\n[cut to fit the memory budget]";

/**
 * The block appended to every interactive agent's system prompt in this project. Saves keep it
 * under INJECT_BUDGET_BYTES; hand edits can go past it. When it fits, a few older decisions follow
 * as title-only lines (see fillTail). When it doesn't, it's trimmed in this order: decision whys
 * (oldest decision first), then index lines (oldest `updated` first, any type). If it's still
 * too big, the text is cut at the budget as a last resort.
 */
export function buildInjection(doc: MemoryDoc, policy: SavePolicy, now: Date): string {
  const block = parts(doc, policy, now);
  let text = fillTail(block);
  if (bytes(text) <= INJECT_BUDGET_BYTES) return text;
  for (let i = block.decisions.length - 1; i >= 0 && bytes(text) > INJECT_BUDGET_BYTES; i--) {
    if (!block.decisions[i].why) continue;
    block.decisions[i] = { ...block.decisions[i], why: null };
    text = join(block);
  }
  if (bytes(text) <= INJECT_BUDGET_BYTES) return text;
  // Oldest first across all types. A missing date counts as oldest.
  const byAge = [...block.index].sort((a, b) =>
    a.updated !== b.updated ? (a.updated < b.updated ? -1 : 1) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  for (const victim of byAge) {
    if (bytes(text) <= INJECT_BUDGET_BYTES) break;
    block.index = block.index.filter((item) => item !== victim);
    block.indexDropped += 1;
    text = join(block);
  }
  return bytes(text) <= INJECT_BUDGET_BYTES ? text : truncateBytes(text, INJECT_BUDGET_BYTES, CUT_NOTE);
}

/**
 * Hash of what the block shows, without anything that depends on the clock (ages, freshness),
 * so a status memory ageing out or a context memory getting its "not confirmed since" marker is not a
 * change. Full bodies count only for status memories (others only as "has a body"), and
 * decisions only while active, since nothing else reaches the block.
 */
export function contentHash(doc: MemoryDoc): string {
  const memories = doc.memories
    .map((memory) => [
      memory.id,
      memory.type,
      memory.title,
      memory.description,
      // Other bodies only show as the "(+ details)" marker.
      memory.type === "status" ? memory.body : memory.body.trim() !== "",
      memory.type === "status" ? memory.updated : "",
    ])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const decisions = doc.decisions
    .filter((decision) => !decision.supersededBy)
    .map((decision) => [decision.id, decision.title, decision.why ?? "", decision.date, !!decision.details?.trim()])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return createHash("sha256").update(JSON.stringify([doc.name, memories, decisions])).digest("hex");
}
