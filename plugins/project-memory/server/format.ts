import {
  DECISION_ID_PATTERN,
  MEMORY_DESCRIPTION_MAX,
  MEMORY_ID_MAX,
  MEMORY_ID_PATTERN,
  type DecisionEntry,
  type MemoryEntry,
  type MemoryType,
} from "../shared/memory";

/** One project's memory, as loaded from its folder. */
export interface MemoryDoc {
  name: string;
  key: string;
  memories: MemoryEntry[];
  decisions: DecisionEntry[];
  /** Next free decision number, so deleted ids are never reused. */
  nextDecision: number;
}

/** Highest decision number that still matches DECISION_ID_PATTERN. */
export const MAX_ID_NUMBER = 999_999;
// C0/C1 controls (newlines included), bidi overrides and zero-width characters.
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g;
// Same, but keeps newlines and tabs, for multi-line text.
const BLOCK_CONTROL_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function oneLine(text: string): string {
  return text.replace(CONTROL_CHARS, " ").replace(/\s+/g, " ").trim();
}

/**
 * Normal form for multi-line text (bodies, details): LF line ends, no trailing spaces, at most
 * one blank line in a row, no blank lines at the ends. Running it twice changes nothing.
 */
export function normalizeBlock(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(BLOCK_CONTROL_CHARS, " ")
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^\n+|\n+$/g, "");
}

export function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Like truncate, but counts UTF-8 bytes and never splits a character. */
export function truncateBytes(text: string, max: number, suffix = "…"): string {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= max) return text;
  let end = Math.max(0, max - Buffer.byteLength(suffix, "utf8"));
  // Back up to the first byte of the character the cut lands in.
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1;
  return bytes.subarray(0, end).toString("utf8") + suffix;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** Local calendar date as YYYY-MM-DD. */
export function today(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Day number of a YYYY-MM-DD date, or null when it isn't one. */
export function dayNumber(date: string): number | null {
  const match = DATE.exec(date);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

/** Whole days from `date` to the local day of `now`, or null for a missing or bad date. */
export function ageInDays(date: string, now: Date): number | null {
  const then = dayNumber(date);
  const current = dayNumber(today(now));
  if (then === null || current === null) return null;
  return current - then;
}

export function addDays(date: string, days: number): string {
  const day = dayNumber(date);
  if (day === null) return date;
  const shifted = new Date((day + days) * 86_400_000);
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`;
}

export function emptyDoc(name: string, key: string): MemoryDoc {
  return { name, key, memories: [], decisions: [], nextDecision: 1 };
}

export function decisionNumber(id: string): number {
  return Number.parseInt(id.slice(1), 10);
}

// Memory ids

/** Kebab-case slug for a memory title. Never looks like a decision id. */
export function slugifyTitle(title: string, max = 50): string {
  let slug = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slug.length > max) {
    const cut = slug.slice(0, max);
    const dash = cut.lastIndexOf("-");
    slug = (dash > max / 2 ? cut.slice(0, dash) : cut).replace(/-+$/, "");
  }
  if (!slug) slug = "memory";
  if (DECISION_ID_PATTERN.test(slug)) slug = `${slug}-note`;
  return slug;
}

/** A free memory id for this title: the slug, or the slug with -2, -3, ... */
export function allocateMemoryId(title: string, taken: Set<string>): string {
  const base = slugifyTitle(title);
  if (!taken.has(base)) return base;
  for (let n = 2; n < 10_000; n += 1) {
    const suffix = `-${n}`;
    const id = `${base.slice(0, MEMORY_ID_MAX - suffix.length).replace(/-+$/, "")}${suffix}`;
    if (!taken.has(id)) return id;
  }
  throw new Error("No free memory id for this title.");
}

/** File names that load as memories. Names like "d3" are left alone so ids stay unambiguous. */
export function isMemoryFileId(id: string): boolean {
  return id.length <= MEMORY_ID_MAX && MEMORY_ID_PATTERN.test(id) && !DECISION_ID_PATTERN.test(id);
}

// Memory files

const MEMORY_TYPES: readonly MemoryType[] = ["context", "status", "gotcha"];

/** Values that start with a quote are JSON-quoted, so they read back the same. */
function fmValue(value: string): string {
  const text = oneLine(value);
  return /^["']/.test(text) ? JSON.stringify(text) : text;
}

function readFmValue(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (typeof parsed === "string") return oneLine(parsed);
    } catch {
      // Not JSON, keep it as written.
    }
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return oneLine(value.slice(1, -1));
  return oneLine(value);
}

/** "repo-locations" becomes "Repo locations". */
export function titleFromId(id: string): string {
  const words = id.replace(/-+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : id;
}

/**
 * Parses memories/<id>.md. A file without frontmatter becomes a context memory titled from its
 * file name, with its first line as description. Unknown types become context.
 */
export function parseMemory(id: string, source: string): MemoryEntry {
  const text = source.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
  const fields: Record<string, string> = {};
  let body = text;
  const front = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text);
  if (front) {
    for (const line of front[1].split("\n")) {
      const match = /^([A-Za-z_-]+)[ \t]*:(.*)$/.exec(line);
      if (match) fields[match[1].toLowerCase()] = readFmValue(match[2]);
    }
    body = text.slice(front[0].length);
  }
  body = normalizeBlock(body);
  const type = MEMORY_TYPES.find((value) => value === fields.type?.toLowerCase()) ?? "context";
  const firstLine = body.split("\n").find((line) => line.trim()) ?? "";
  return {
    id,
    type,
    title: fields.title || titleFromId(id),
    description: front
      ? (fields.description ?? "")
      : truncate(oneLine(firstLine.replace(/^#+\s*/, "")), MEMORY_DESCRIPTION_MAX),
    body,
    updated: fields.updated ?? "",
    created: fields.created ?? "",
    by: fields.by || null,
  };
}

export function renderMemory(entry: MemoryEntry): string {
  const lines = [
    "---",
    `title: ${fmValue(entry.title)}`,
    `description: ${fmValue(entry.description)}`,
    `type: ${entry.type}`,
  ];
  if (entry.updated) lines.push(`updated: ${fmValue(entry.updated)}`);
  if (entry.created) lines.push(`created: ${fmValue(entry.created)}`);
  if (entry.by) lines.push(`by: ${fmValue(entry.by)}`);
  lines.push("---", "");
  const body = normalizeBlock(entry.body);
  if (body) lines.push(body, "");
  return lines.join("\n");
}

// decisions.md

/** `## [d3] Title` or `### [d3] Title`. A heading without an id gets a fresh one. */
const DECISION_HEADING = /^#{2,3}[ \t]+(?:\[(d[0-9]{1,7})\][ \t]*)?(.*)$/;
const FIELD_LINE = /^[-*][ \t]+(why|date|by|supersedes|superseded by)[ \t]*:(.*)$/i;
const IDS_COMMENT = /<!--\s*ids:\s*d=(\d{1,7})\s*-->/;

function parseIdList(value: string): string[] {
  const ids = value
    .split(/[\s,]+/)
    .map((id) => id.trim())
    .filter((id) => DECISION_ID_PATTERN.test(id));
  return [...new Set(ids)];
}

/** A details line that reads as a decision heading once its leading backslashes are gone. */
function headingLike(line: string): boolean {
  return DECISION_HEADING.test(line.replace(/^\\+/, ""));
}

/**
 * How details are written to decisions.md: a line that would parse as a decision heading gets
 * one more backslash in front. parseDecisions takes it off again.
 */
export function escapeDetails(details: string): string {
  return details
    .split("\n")
    .map((line) => (headingLike(line) ? `\\${line}` : line))
    .join("\n");
}

function unescapeDetailLine(line: string): string {
  return line.startsWith("\\") && headingLike(line) ? line.slice(1) : line;
}

export interface ParsedDecisions {
  decisions: DecisionEntry[];
  nextDecision: number;
}

/**
 * Parses decisions.md. Lenient with hand edits: entries without an id, or with a duplicate id,
 * get a fresh one. Text before the first decision is dropped on the next write (the store keeps
 * a .bak copy when that happens).
 */
export function parseDecisions(source: string): ParsedDecisions {
  const lines = source.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n").split("\n");
  let nextDecision = 1;
  const pending: Array<{ entry: DecisionEntry; raw: string | undefined; detail: string[] }> = [];
  let current: (typeof pending)[number] | null = null;
  let inFields = false;

  for (const line of lines) {
    const heading = DECISION_HEADING.exec(line);
    if (heading) {
      current = {
        entry: {
          id: "",
          title: oneLine(heading[2]) || "(untitled)",
          why: null,
          details: null,
          // Filled in on the next write, so a missing date never changes between days.
          date: "",
          by: null,
          supersedes: [],
          supersededBy: null,
        },
        raw: heading[1],
        detail: [],
      };
      pending.push(current);
      inFields = true;
      continue;
    }
    if (!current) {
      // Only the header, before any decision, carries the ids counter.
      const ids = IDS_COMMENT.exec(line);
      if (ids) nextDecision = clampCounter(Number(ids[1]));
      continue;
    }
    if (inFields) {
      const field = FIELD_LINE.exec(line);
      if (field) {
        const value = oneLine(field[2]);
        const entry = current.entry;
        switch (field[1].toLowerCase()) {
          case "why":
            entry.why = value || null;
            break;
          case "date":
            // Anything else is filled in with the write date, like a missing date.
            entry.date = DATE.test(value) ? value : "";
            break;
          case "by":
            entry.by = value || null;
            break;
          case "supersedes":
            entry.supersedes = parseIdList(value);
            break;
          case "superseded by":
            entry.supersededBy = parseIdList(value)[0] ?? null;
            break;
        }
        continue;
      }
      inFields = false;
    }
    current.detail.push(unescapeDetailLine(line));
  }

  const used = new Set<string>();
  for (const item of pending) {
    const raw = item.raw;
    if (raw && DECISION_ID_PATTERN.test(raw) && !used.has(raw)) {
      item.entry.id = raw;
      used.add(raw);
      nextDecision = Math.min(MAX_ID_NUMBER + 1, Math.max(nextDecision, decisionNumber(raw) + 1));
    }
    item.entry.details = normalizeBlock(item.detail.join("\n")) || null;
  }
  const doc = { nextDecision, decisions: pending.map((item) => item.entry) };
  for (const entry of doc.decisions) {
    if (!entry.id) entry.id = allocateDecisionId(doc);
  }
  cleanLinks(doc.decisions);
  return doc;
}

/** Drops links to decisions that don't exist or point at themselves. */
function cleanLinks(decisions: DecisionEntry[]): void {
  const ids = new Set(decisions.map((decision) => decision.id));
  for (const decision of decisions) {
    decision.supersedes = decision.supersedes.filter((id) => ids.has(id) && id !== decision.id);
    if (decision.supersededBy && (!ids.has(decision.supersededBy) || decision.supersededBy === decision.id)) {
      decision.supersededBy = null;
    }
  }
}

function clampCounter(value: number): number {
  return Number.isFinite(value) && value >= 1 && value <= MAX_ID_NUMBER ? value : 1;
}

export function allocateDecisionId(doc: { nextDecision: number; decisions: DecisionEntry[] }): string {
  const used = new Set(doc.decisions.map((entry) => entry.id));
  while (used.has(`d${doc.nextDecision}`)) doc.nextDecision += 1;
  if (doc.nextDecision > MAX_ID_NUMBER) throw new Error("No decision ids left; renumber decisions.md by hand.");
  const id = `d${doc.nextDecision}`;
  doc.nextDecision += 1;
  return id;
}

export function renderDecisions(doc: MemoryDoc): string {
  const out = [
    `# Decisions: ${oneLine(doc.name)}`,
    "",
    `<!-- Kept by the project-memory Paseo plugin. Project key: ${oneLine(doc.key).replace(/-->/g, "")}`,
    'Edit by hand if you like: one "## [d1] Title" section per decision, then optional lines',
    '"- why:", "- date:", "- by:", "- supersedes:" and "- superseded by:", then a blank line and',
    "free-text details. Text above the first decision is dropped on the next write. -->",
    `<!-- ids: d=${doc.nextDecision} -->`,
  ];
  for (const decision of sortDecisions(doc.decisions)) {
    out.push("", `## [${decision.id}] ${oneLine(decision.title)}`);
    if (decision.why) out.push(`- why: ${oneLine(decision.why)}`);
    if (decision.date) out.push(`- date: ${oneLine(decision.date)}`);
    if (decision.by) out.push(`- by: ${oneLine(decision.by)}`);
    if (decision.supersedes.length) out.push(`- supersedes: ${decision.supersedes.join(", ")}`);
    if (decision.supersededBy) out.push(`- superseded by: ${decision.supersededBy}`);
    const details = decision.details ? escapeDetails(normalizeBlock(decision.details)) : "";
    if (details) out.push("", details);
  }
  out.push("");
  return out.join("\n");
}

/** Newest first: by date, then by id number. */
export function sortDecisions(decisions: DecisionEntry[]): DecisionEntry[] {
  return [...decisions].sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    return decisionNumber(b.id) - decisionNumber(a.id);
  });
}

const TYPE_ORDER: Record<MemoryType, number> = { status: 0, context: 1, gotcha: 2 };

/** By type (status, context, gotcha), then newest `updated` first, then id. */
export function sortMemories(memories: MemoryEntry[]): MemoryEntry[] {
  return [...memories].sort((a, b) => {
    if (a.type !== b.type) return TYPE_ORDER[a.type] - TYPE_ORDER[b.type];
    if (a.updated !== b.updated) return a.updated < b.updated ? 1 : -1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}
