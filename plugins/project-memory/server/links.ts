/**
 * `[[id]]` links in memory bodies and decision details. Nothing is stored: links are parsed
 * from the text whenever they're needed.
 */
import { DECISION_ID_PATTERN, MEMORY_ID_PATTERN, type DecisionEntry, type MemoryEntry } from "../shared/memory";
import type { MemoryDoc } from "./format";

/** At most this many links and backlinks in a read result. */
export const MAX_LINKS = 5;

// Only memory and decision ids count, so shell tests (`[[ -f x ]]`, `[[:space:]]`) and TOML
// tables with a dot (`[[tool.mypy.overrides]]`) aren't links.
const LINK = /\[\[([^\[\]\n]{1,80})\]\]/g;

function isId(text: string): boolean {
  return MEMORY_ID_PATTERN.test(text) || DECISION_ID_PATTERN.test(text);
}

/** Link targets in a text, in order, without repeats. */
export function linksIn(text: string | null | undefined): string[] {
  const ids: string[] = [];
  for (const match of (text ?? "").matchAll(LINK)) {
    const id = match[1];
    if (isId(id) && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

type Entry = { kind: "memory"; entry: MemoryEntry } | { kind: "decision"; entry: DecisionEntry };

function textOf(item: Entry): string {
  return item.kind === "memory" ? item.entry.body : (item.entry.details ?? "");
}

function find(doc: MemoryDoc, id: string): Entry | undefined {
  const memory = doc.memories.find((entry) => entry.id === id);
  if (memory) return { kind: "memory", entry: memory };
  const decision = doc.decisions.find((entry) => entry.id === id);
  return decision ? { kind: "decision", entry: decision } : undefined;
}

function line(item: Entry): string {
  if (item.kind === "memory") {
    const { id, title, description } = item.entry;
    return `- [${id}] ${title}${description ? `: ${description}` : ""}`;
  }
  const { id, title, why, supersededBy } = item.entry;
  const replaced = supersededBy ? ` (superseded by ${supersededBy})` : "";
  return `- [${id}] ${title}${why ? ` (why: ${why})` : ""}${replaced}`;
}

/** Ids of entries whose body or details link to `id`. */
export function linkedFrom(doc: MemoryDoc, id: string): string[] {
  const all: Entry[] = [
    ...doc.memories.map((entry) => ({ kind: "memory" as const, entry })),
    ...doc.decisions.map((entry) => ({ kind: "decision" as const, entry })),
  ];
  return all.filter((item) => item.entry.id !== id && linksIn(textOf(item)).includes(id)).map((item) => item.entry.id);
}

/** Link targets in a text that aren't in the project. */
export function missingLinks(doc: MemoryDoc, text: string | null | undefined): string[] {
  return linksIn(text).filter((id) => !find(doc, id));
}

function capped(heading: string, items: string[]): string[] {
  if (!items.length) return [];
  const more = items.length > MAX_LINKS ? [`- and ${items.length - MAX_LINKS} more`] : [];
  return ["", heading, ...items.slice(0, MAX_LINKS), ...more];
}

/** "Links:" and "Linked from:" sections for a read result, empty when there are none. */
export function linkContext(doc: MemoryDoc, id: string): string[] {
  const self = find(doc, id);
  if (!self) return [];
  const targets = linksIn(textOf(self))
    .filter((target) => target !== id)
    .map((target) => {
      const item = find(doc, target);
      return item ? line(item) : `- [${target}] (missing)`;
    });
  const sources = linkedFrom(doc, id).map((source) => line(find(doc, source)!));
  return [...capped("Links:", targets), ...capped("Linked from:", sources)];
}
