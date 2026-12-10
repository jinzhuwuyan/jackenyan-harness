/**
 * Cheap duplicate check by word overlap, no model call. Two entries are similar when they share
 * at least 3 meaningful words and those cover at least half of the shorter one's words, or when
 * their titles are the same.
 */

const MIN_SHARED = 3;
const MIN_SHARE = 0.5;
const MAX_CANDIDATES = 5;

const STOPWORDS = new Set(
  (
    "a an and are as at be been but by can could do does done for from had has have how if in into is it its " +
    "just may more most must no not of on or our out over per should so than that the their them then there " +
    "these they this those to too up use used uses using via vs was we were what when where which while who " +
    "why will with without would you your all any also only some such each other new now one two get got " +
    "make made need needs keep kept project"
  ).split(" "),
);

/** Lowercase words without stopwords, with a light plural strip ("repos" and "repo" match). */
export function wordsOf(text: string): Set<string> {
  const words = new Set<string>();
  const plain = text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  for (const raw of plain.split(/[^a-z0-9]+/)) {
    if (raw.length < 2 || STOPWORDS.has(raw)) continue;
    const word = raw.length > 3 && raw.endsWith("s") && !raw.endsWith("ss") ? raw.slice(0, -1) : raw;
    words.add(word);
  }
  return words;
}

export interface Candidate {
  id: string;
  /** How the candidate is listed in the refusal. */
  text: string;
}

interface Entry extends Candidate {
  title: string;
  /** The text compared: title plus description, or title plus why. */
  words: string;
}

function sameTitle(a: string, b: string): boolean {
  return a.trim().toLowerCase().replace(/\s+/g, " ") === b.trim().toLowerCase().replace(/\s+/g, " ");
}

export function findSimilar(text: string, title: string, entries: Entry[]): Candidate[] {
  const mine = wordsOf(text);
  const scored: Array<{ candidate: Candidate; score: number }> = [];
  for (const entry of entries) {
    if (sameTitle(title, entry.title)) {
      scored.push({ candidate: { id: entry.id, text: entry.text }, score: 2 });
      continue;
    }
    const theirs = wordsOf(entry.words);
    if (!mine.size || !theirs.size) continue;
    let shared = 0;
    for (const word of mine) if (theirs.has(word)) shared += 1;
    const share = shared / Math.min(mine.size, theirs.size);
    if (shared >= MIN_SHARED && share >= MIN_SHARE) scored.push({ candidate: { id: entry.id, text: entry.text }, score: share });
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_CANDIDATES)
    .map((item) => item.candidate);
}

/** Openings that name a topic instead of stating a fact ("Where the repos live"). */
const LABEL_START = /^(where|which|things)\s/i;
/**
 * "How" and "What" also start facts ("What the user calls sync is the export job"), so they only
 * count in a short description ("How deploys work").
 */
const QUESTION_START = /^(how|what)\s/i;
const QUESTION_MAX_WORDS = 8;
/** A description whose words are mostly the title's words just repeats it. */
const TITLE_REPEAT_SHARE = 0.8;

/** True when a description reads like a topic label rather than the fact itself. */
export function looksLikeLabel(description: string, title: string): boolean {
  const text = description.trim();
  if (LABEL_START.test(text)) return true;
  if (QUESTION_START.test(text) && text.split(/\s+/).length < QUESTION_MAX_WORDS) return true;
  const mine = wordsOf(description);
  if (!mine.size) return false;
  const theirs = wordsOf(title);
  let shared = 0;
  for (const word of mine) if (theirs.has(word)) shared += 1;
  return shared / mine.size >= TITLE_REPEAT_SHARE;
}
