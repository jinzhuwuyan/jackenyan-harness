import type { ChangeAction, EntryKind, MemoryType } from "../shared/memory";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Short relative time for an ISO timestamp, like "5m ago". */
export function formatWhen(iso: string, now: number = Date.now()): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return iso;
  const seconds = Math.max(0, Math.round((now - time) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(time).toLocaleDateString();
}

/** Whole days between a YYYY-MM-DD date and today, in local time. Null when the date is unusable. */
export function daysSince(date: string, now: number = Date.now()): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return null;
  const then = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getTime();
  const today = new Date(now);
  const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  return Math.max(0, Math.round((todayStart - then) / DAY_MS));
}

/** "updated today", "updated 2 days ago", or "" when there is no date yet. */
export function formatAge(date: string, now: number = Date.now()): string {
  const days = daysSince(date, now);
  if (days === null) return "";
  if (days === 0) return "updated today";
  if (days === 1) return "updated yesterday";
  return `updated ${days} days ago`;
}

/**
 * Age label for a status memory in the panel. `review` is "unconfirmed" (7 to 30 days, agents
 * still see the body) or "stale" (index only), as the server reports them.
 */
export function formatStatusAge(date: string, review: "unconfirmed" | "stale" | null, now: number = Date.now()): string {
  const age = formatAge(date, now);
  if (review === "unconfirmed") {
    const days = daysSince(date, now);
    return days === null ? "not confirmed" : `not confirmed for ${days} days`;
  }
  if (review === "stale") return age ? `${age}, stale` : "stale, no date";
  return age;
}

/** Bytes as KB with at most one decimal, like "5.2". */
export function formatKb(bytes: number): string {
  const rounded = Math.round((bytes / 1024) * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/** Collapse whitespace for one-line fields (title, description, why). */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export const MEMORY_TYPES: readonly { value: MemoryType; label: string }[] = [
  { value: "status", label: "Status" },
  { value: "context", label: "Context" },
  { value: "gotcha", label: "Gotcha" },
];

/** "status memory rollout-status", "memory x" or "decision d4". */
function entryName(kind: EntryKind, memoryType: MemoryType | null, entryId: string): string {
  if (kind === "decision") return `decision ${entryId}`;
  return memoryType ? `${memoryType} memory ${entryId}` : `memory ${entryId}`;
}

/** Label for a change, like "Saved status memory rollout-status" or "Recorded decision d4 (supersedes d1)". */
export function changeLabel(
  action: ChangeAction,
  kind: EntryKind,
  entryId: string,
  memoryType: MemoryType | null = null,
  replaced: readonly string[] = [],
): string {
  const name = entryName(kind, memoryType, entryId);
  if (action === "still-true") return `Marked ${entryId} still true`;
  if (action === "undo") return `Undid change to ${name}`;
  if (action === "delete") return `Removed ${name}`;
  if (action === "update") return `Updated ${name}`;
  const verb = kind === "decision" ? "Recorded" : "Saved";
  const suffix = replaced.length > 0 ? ` (supersedes ${replaced.join(", ")})` : "";
  return `${verb} ${name}${suffix}`;
}
