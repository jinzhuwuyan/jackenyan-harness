#!/usr/bin/env node
/**
 * cache-memories.mjs — daily local snapshot + digest cache for Paseo Project Memory.
 *
 * Standalone Node.js 20+ ESM CLI, zero npm dependencies, cross-platform (Windows / Linux / macOS).
 * Mirrors `<paseoHome>/plugin-data/project-memory/<project>/` into a dated cache and builds a
 * human-readable SUMMARY.md plus a searchable index.json.
 *
 * PRIVACY: everything is written OUTSIDE any git checkout by default (`~/.paseo/memory-cache/`),
 * so project and business memories stay on local disk and are never committed or pushed.
 * The source tree is opened read-only. No secrets are read or printed, only paths and counts.
 */

import { promises as fs, writeSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";

/** Hard failsafe: never let a wedged handle keep the process alive. */
const SCRIPT_TIMEOUT_MS = 30_000;
const SCHEMA_VERSION = 1;
const MEMORY_TYPES = ["context", "status", "gotcha"];
const DEFAULT_RETENTION_DAYS = 90;
/** Change rows kept in index.json per project; the raw log is still copied verbatim as backup. */
const RECENT_CHANGES_KEPT = 20;
const DAY_MS = 86_400_000;

const HELP_TEXT = `Usage:
  node cache-memories.mjs [options]

Options:
  --paseo-home <dir>      Paseo home directory (default: ~/.paseo)
  --cache-dir <dir>       Where to write the cache (default: <paseo-home>/memory-cache).
                          Kept outside the git repository on purpose: memories stay local.
  --retention-days <n>    Keep daily/ snapshots newer than N days (default: 90, range 0..36500)
  --date <YYYY-MM-DD>     Snapshot date (default: today, local time zone)
  --dry-run               Scan and print the summary JSON without writing or pruning anything
  --help, -h              Show this help and exit

What it reads (read-only):
  <paseo-home>/plugin-data/project-memory/<project-slug>/memories/*.md
  <paseo-home>/plugin-data/project-memory/<project-slug>/decisions.md
  <paseo-home>/plugin-data/project-memory/<project-slug>/changes.json
  <paseo-home>/projects/projects.json, <paseo-home>/projects/workspaces.json (optional, for names)

What it writes:
  <cache-dir>/daily/<date>/SUMMARY.md                    consolidated daily digest
  <cache-dir>/daily/<date>/projects/<project-slug>/      verbatim raw backup (disaster recovery)
  <cache-dir>/latest/SUMMARY.md                          digest of the newest run
  <cache-dir>/latest/index.json                          searchable JSON index of all memories
  <cache-dir>/latest/projects/<project-slug>/            mirror of the newest snapshot (stale files removed)

Output: a single JSON object on stdout; warnings and errors go to stderr (plus "ok" in the JSON).

Examples:
  node cache-memories.mjs
  node cache-memories.mjs --dry-run
  node cache-memories.mjs --date 2026-12-01 --retention-days 30
  node cache-memories.mjs --cache-dir "D:/backups/paseo-memory"
`;

class CliError extends Error {}

// ---------------------------------------------------------------------------
// CLI

function expandHome(rawPath) {
  const value = String(rawPath ?? "").trim();
  if (!value) return value;
  if (value === "~") return os.homedir();
  if (value.startsWith("~/") || value.startsWith("~\\")) return path.join(os.homedir(), value.slice(2));
  return value;
}

const VALUE_FLAGS = new Set(["--paseo-home", "--cache-dir", "--retention-days", "--date"]);

function parseArgs(argv) {
  const options = {
    paseoHome: null,
    cacheDir: null,
    retentionDays: DEFAULT_RETENTION_DAYS,
    date: localDateString(new Date()),
    dryRun: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    let arg = argv[i];
    let raw = null;

    // Accept both `--flag value` and `--flag=value`.
    if (arg.startsWith("--") && arg.includes("=")) {
      const eq = arg.indexOf("=");
      const name = arg.slice(0, eq);
      if (!VALUE_FLAGS.has(name) && name !== "--dry-run" && name !== "--help") throw new CliError(`Unknown argument: ${name}`);
      raw = arg.slice(eq + 1);
      arg = name;
    }

    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }
    if (arg === "--dry-run") {
      if (raw !== null && raw !== "" && raw !== "true") throw new CliError(`--dry-run takes no value: "${raw}".`);
      options.dryRun = true;
      continue;
    }
    if (!VALUE_FLAGS.has(arg)) throw new CliError(`Unknown argument: ${arg}`);

    if (raw === null) {
      raw = argv[i + 1];
      if (raw === undefined) throw new CliError(`Missing value for ${arg}.`);
      i += 1;
    }
    if (arg === "--paseo-home") {
      if (!String(raw).trim()) throw new CliError("--paseo-home cannot be empty.");
      options.paseoHome = path.resolve(expandHome(String(raw).trim()));
    } else if (arg === "--cache-dir") {
      if (!String(raw).trim()) throw new CliError("--cache-dir cannot be empty.");
      options.cacheDir = path.resolve(expandHome(String(raw).trim()));
    } else if (arg === "--date") options.date = assertDate(raw, arg);
    else options.retentionDays = assertInt(raw, arg, 0, 36_500);
  }

  if (!options.paseoHome) options.paseoHome = path.join(os.homedir(), ".paseo");
  if (!options.cacheDir) options.cacheDir = path.join(options.paseoHome, "memory-cache");
  return options;
}

function assertDate(raw, flag) {
  const value = String(raw).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new CliError(`Invalid ${flag}: "${raw}". Expected YYYY-MM-DD.`);
  const [y, m, d] = value.split("-").map(Number);
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) {
    throw new CliError(`Invalid ${flag}: "${raw}" is not a real calendar date.`);
  }
  return value;
}

function assertInt(raw, flag, min, max) {
  const value = String(raw).trim();
  if (!/^\d+$/.test(value)) throw new CliError(`Invalid ${flag}: "${raw}". Expected an integer ${min}..${max}.`);
  const num = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(num) || num < min || num > max) {
    throw new CliError(`Invalid ${flag}: ${num}. Expected ${min}..${max}.`);
  }
  return num;
}

function localDateString(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function dayNumber(dateString) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateString));
  if (!match) return NaN;
  const [y, m, d] = match.slice(1).map(Number);
  const probe = Date.UTC(y, m - 1, d);
  const check = new Date(probe);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return NaN;
  return Math.floor(probe / DAY_MS);
}

// ---------------------------------------------------------------------------
// Output and filesystem helpers (all reads fail-open where the spec asks for it)

/**
 * Synchronous writes: the script ends with process.exit(), and piped stdout is otherwise
 * asynchronous and can be truncated before the JSON lands.
 */
function emit(stream, text) {
  const fd = stream === "stderr" ? 2 : 1;
  try {
    writeSync(fd, text);
  } catch {
    (stream === "stderr" ? process.stderr : process.stdout).write(text);
  }
}

function printStdout(text) {
  emit("stdout", text);
}

function warn(message) {
  emit("stderr", `[cache-memories] ${message}\n`);
}

async function mkdirSafe(dir) {
  await fs.mkdir(dir, { recursive: true });
}

async function readFileOrNull(file) {
  try {
    return await fs.readFile(file);
  } catch (err) {
    if (err && (err.code === "ENOENT" || err.code === "EISDIR" || err.code === "EPERM")) return null;
    throw err;
  }
}

async function readJsonOrNull(file) {
  const buf = await readFileOrNull(file);
  if (!buf) return null;
  try {
    return JSON.parse(buf.toString("utf8"));
  } catch {
    return null;
  }
}

/** Sorted child names of `dir` (empty when the directory is missing or unreadable). */
async function readdirSafe(dir) {
  try {
    return (await fs.readdir(dir)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  } catch (err) {
    if (err && (err.code === "ENOENT" || err.code === "EACCES" || err.code === "EPERM" || err.code === "ENOTDIR")) {
      return [];
    }
    throw err;
  }
}

async function isDirectory(target) {
  try {
    return (await fs.stat(target)).isDirectory();
  } catch {
    return false;
  }
}

async function copyTree(src, dest) {
  await mkdirSafe(dest);
  for (const name of await readdirSafe(src)) {
    const from = path.join(src, name);
    const to = path.join(dest, name);
    const stat = await fs.stat(from).catch(() => null);
    if (!stat) continue;
    if (stat.isDirectory()) await copyTree(from, to);
    else if (stat.isFile()) await fs.copyFile(from, to);
  }
}

async function removeTree(target) {
  await fs.rm(target, { recursive: true, force: true });
}

/** Walk up looking for a `.git` entry (file or folder), so the cache can warn inside a repo. */
async function findRepoRoot(startDir) {
  let current = path.resolve(startDir);
  for (;;) {
    try {
      await fs.lstat(path.join(current, ".git"));
      return current;
    } catch {
      /* not here, keep walking up */
    }
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function writeFileUtf8Lf(file, text) {
  return fs.writeFile(file, text.replace(/\r\n?/g, "\n"), "utf8");
}

// ---------------------------------------------------------------------------
// Paseo project-memory parsing (mirrors the plugin's own lenient readers)

/** Same slug the project-memory plugin uses for its store folder name. */
function slugFor(key) {
  const readable = String(key)
    .replace(/^[a-z]+:/i, "")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^[._]+|_+$/g, "")
    .slice(0, 80);
  const hash = createHash("sha256").update(String(key)).digest("hex").slice(0, 10);
  return `${readable || "project"}-${hash}`;
}

function decodeText(buf) {
  return buf.toString("utf8").replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
}

function oneLine(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function normalizeBlock(value) {
  return String(value ?? "").replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function readFmValue(raw) {
  const value = String(raw ?? "").trim();
  if (value.length >= 2 && (value.startsWith('"') || value.startsWith("'"))) {
    try {
      const parsed = JSON.parse(value);
      if (typeof parsed === "string") return oneLine(parsed);
    } catch {
      /* Not JSON, keep it as written — same fallback the plugin uses. */
    }
    if (value.startsWith("'") && value.endsWith("'")) return oneLine(value.slice(1, -1));
  }
  return oneLine(value);
}

function splitFrontmatter(text) {
  const fields = {};
  const front = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text);
  if (!front) return { fields, body: text, hasFrontmatter: false };
  for (const line of front[1].split("\n")) {
    const match = /^([A-Za-z_-]+)[ \t]*:(.*)$/.exec(line);
    if (match) fields[match[1].toLowerCase()] = readFmValue(match[2]);
  }
  return { fields, body: text.slice(front[0].length), hasFrontmatter: true };
}

function parseMemoryEntry(id, source) {
  const text = decodeText(Buffer.isBuffer(source) ? source : Buffer.from(String(source), "utf8"));
  const { fields, body, hasFrontmatter } = splitFrontmatter(text);
  const normalizedBody = normalizeBlock(body);
  const type = MEMORY_TYPES.includes((fields.type || "").toLowerCase()) ? fields.type.toLowerCase() : "context";
  const firstLine = normalizedBody.split("\n").find((line) => line.trim()) ?? "";
  return {
    id,
    type,
    title: fields.title || id.replace(/-+/g, " ").replace(/^./, (c) => c.toUpperCase()),
    description: hasFrontmatter
      ? fields.description ?? ""
      : oneLine(firstLine.replace(/^#+\s*/, "")),
    body: normalizedBody,
    updated: fields.updated ?? "",
    created: fields.created ?? "",
    by: fields.by || null,
    bodyBytes: Buffer.byteLength(normalizedBody, "utf8"),
  };
}

const DECISION_HEADING = /^#{2,3}[ \t]+(?:\[(d[0-9]{1,7})\][ \t]*)?(.*)$/;
const DECISION_FIELD = /^[-*][ \t]+(why|date|by|supersedes|superseded by)[ \t]*:(.*)$/i;
const DECISION_DATE = /^\d{4}-\d{2}-\d{2}$/;
const IDS_COMMENT = /<!--\s*ids:\s*d=(\d{1,7})\s*-->/;

function parseDecisionIdList(value) {
  return [...new Set(oneLine(value).split(/[\s,]+/).filter((id) => /^d[1-9][0-9]{0,5}$/.test(id)))];
}

/** Parse decisions.md into entries; "active" means no newer decision superseded it. */
function parseDecisions(source) {
  const text = decodeText(Buffer.isBuffer(source) ? source : Buffer.from(String(source), "utf8"));
  const lines = text.split("\n");
  const items = [];
  let current = null;
  let inFields = false;
  let nextDecision = 1;

  for (const line of lines) {
    const heading = DECISION_HEADING.exec(line);
    if (heading) {
      current = {
        id: heading[1] && /^d[1-9][0-9]{0,5}$/.test(heading[1]) ? heading[1] : "",
        title: oneLine(heading[2]) || "(untitled)",
        why: null,
        details: [],
        date: "",
        by: null,
        supersedes: [],
        supersededBy: null,
      };
      items.push(current);
      inFields = true;
      continue;
    }
    if (!current) {
      const ids = IDS_COMMENT.exec(line);
      if (ids) nextDecision = Number(ids[1]) || 1;
      continue;
    }
    if (inFields) {
      const field = DECISION_FIELD.exec(line);
      if (field) {
        const value = oneLine(field[2]);
        switch (field[1].toLowerCase()) {
          case "why":
            current.why = value || null;
            break;
          case "date":
            current.date = DECISION_DATE.test(value) ? value : "";
            break;
          case "by":
            current.by = value || null;
            break;
          case "supersedes":
            current.supersedes = parseDecisionIdList(value);
            break;
          case "superseded by":
            current.supersededBy = parseDecisionIdList(value)[0] ?? null;
            break;
        }
        continue;
      }
      inFields = false;
    }
    current.details.push(
      line.startsWith("\\") && DECISION_HEADING.test(line.replace(/^\\+/, "")) ? line.slice(1) : line
    );
  }

  const used = new Set();
  for (const item of items) {
    if (item.id && !used.has(item.id)) {
      used.add(item.id);
      const num = Number.parseInt(item.id.slice(1), 10);
      if (Number.isSafeInteger(num) && num >= nextDecision) nextDecision = num + 1;
    } else {
      item.id = "";
    }
  }
  const decisions = [];
  for (const item of items) {
    if (!item.id) {
      while (used.has(`d${nextDecision}`)) nextDecision += 1;
      item.id = `d${nextDecision++}`;
      used.add(item.id);
    }
    const details = normalizeBlock(item.details.join("\n"));
    decisions.push({ ...item, details: details || null, active: !item.supersededBy });
  }
  const known = new Set(decisions.map((d) => d.id));
  for (const decision of decisions) {
    if (decision.supersededBy && (!known.has(decision.supersededBy) || decision.supersededBy === decision.id)) {
      decision.supersededBy = null;
      decision.active = true;
    }
    decision.supersedes = decision.supersedes.filter((id) => known.has(id) && id !== decision.id);
  }
  return { decisions, nextDecision };
}

function summarizeChanges(raw) {
  const list = Array.isArray(raw?.changes) ? raw.changes : [];
  const latestAt = list.reduce((acc, c) => (typeof c?.at === "string" && c.at > acc ? c.at : acc), "");
  const recent = list
    .filter((c) => c && typeof c === "object")
    .slice(-RECENT_CHANGES_KEPT)
    .reverse()
    .map((c) => ({
      id: typeof c.id === "string" ? c.id : "",
      at: typeof c.at === "string" ? c.at : "",
      action: typeof c.action === "string" ? c.action : "",
      kind: typeof c.kind === "string" ? c.kind : "",
      entryId: typeof c.entryId === "string" ? c.entryId : "",
      title: oneLine(c.title),
      agentTitle: oneLine(c.agentTitle).slice(0, 120),
    }));
  return {
    count: list.length,
    version: typeof raw?.version === "number" ? raw.version : null,
    latestAt,
    recent,
    bytes: raw ? Buffer.byteLength(JSON.stringify(raw), "utf8") : 0,
  };
}

// ---------------------------------------------------------------------------
// Scan

function buildSlugIndex(projectsFile, workspacesFile) {
  const bySlug = new Map();
  const byPrefix = new Map();
  const projects = Array.isArray(projectsFile) ? projectsFile : Array.isArray(projectsFile?.projects) ? projectsFile.projects : [];
  const workspaces = Array.isArray(workspacesFile) ? workspacesFile : Array.isArray(workspacesFile?.workspaces) ? workspacesFile.workspaces : [];

  const workspaceName = new Map();
  for (const ws of workspaces) {
    if (!ws || typeof ws !== "object" || typeof ws.projectId !== "string") continue;
    if (ws.archivedAt) continue;
    const updated = typeof ws.updatedAt === "string" ? ws.updatedAt : "";
    const prev = workspaceName.get(ws.projectId);
    if (!prev || updated > prev.updated) {
      workspaceName.set(ws.projectId, { updated, title: oneLine(ws.title), cwd: oneLine(ws.cwd) });
    }
  }

  for (const project of projects) {
    if (!project || typeof project !== "object") continue;
    const rootPath = typeof project.rootPath === "string" ? project.rootPath : "";
    const info = {
      projectId: typeof project.projectId === "string" ? project.projectId : "",
      projectKey: typeof project.projectKey === "string" ? project.projectKey : "",
      name: oneLine(project.customName) || oneLine(project.displayName) || path.basename(rootPath) || "project",
      rootPath,
      workspaceTitle: workspaceName.get(project.projectId)?.title || "",
      workspaceCwd: workspaceName.get(project.projectId)?.cwd || "",
      kind: typeof project.kind === "string" ? project.kind : "",
    };
    const keys = [];
    if (info.projectKey) keys.push(info.projectKey);
    if (rootPath) keys.push(`path:${rootPath}`);
    for (const key of keys) {
      const slug = slugFor(key);
      if (!bySlug.has(slug)) bySlug.set(slug, info);
      const prefix = slug.replace(/-[0-9a-f]{10}$/i, "");
      if (prefix && !byPrefix.has(prefix)) byPrefix.set(prefix, info);
    }
  }
  return { bySlug, byPrefix };
}

async function scanProjects(memoryRoot, paseoHome, warnings) {
  const index = buildSlugIndex(
    await readJsonOrNull(path.join(paseoHome, "projects", "projects.json")),
    await readJsonOrNull(path.join(paseoHome, "projects", "workspaces.json"))
  );

  if (!(await isDirectory(memoryRoot))) {
    warnings.push(`project-memory store not found at ${memoryRoot}`);
    return [];
  }

  const projects = [];
  for (const dirName of await readdirSafe(memoryRoot)) {
    const projectDir = path.join(memoryRoot, dirName);
    if (!(await isDirectory(projectDir))) continue;

    const lookup = index.bySlug.get(dirName) || index.byPrefix.get(dirName.replace(/-[0-9a-f]{10}$/i, ""));
    const memories = [];
    const memoriesDir = path.join(projectDir, "memories");
    for (const name of await readdirSafe(memoriesDir)) {
      if (!name.endsWith(".md")) continue;
      const buf = await readFileOrNull(path.join(memoriesDir, name));
      if (!buf) {
        warnings.push(`unreadable memory file ${path.join(memoriesDir, name)}`);
        continue;
      }
      try {
        memories.push(parseMemoryEntry(name.slice(0, -3), buf));
      } catch (err) {
        warnings.push(`skipped ${name}: ${err.message}`);
      }
    }

    let decisions = [];
    const decisionsBuf = await readFileOrNull(path.join(projectDir, "decisions.md"));
    if (decisionsBuf) {
      try {
        decisions = parseDecisions(decisionsBuf).decisions;
      } catch (err) {
        warnings.push(`skipped decisions.md in ${dirName}: ${err.message}`);
      }
    }

    const changes = summarizeChanges(await readJsonOrNull(path.join(projectDir, "changes.json")));
    projects.push({
      dir: dirName,
      sourceDir: projectDir,
      projectKey: lookup?.projectKey || "",
      projectId: lookup?.projectId || "",
      name: lookup?.name || dirName,
      rootPath: lookup?.rootPath || "",
      workspaceTitle: lookup?.workspaceTitle || "",
      kind: lookup?.kind || "",
      memories: memories.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
      decisions,
      changes,
    });
  }
  return projects;
}

// ---------------------------------------------------------------------------
// Digests

function tally(projects, date) {
  const byType = { context: 0, status: 0, gotcha: 0 };
  let memoryCount = 0;
  let updatedTodayCount = 0;
  let createdTodayCount = 0;
  let decisionsCount = 0;
  let activeDecisionsCount = 0;
  let changesCount = 0;
  for (const project of projects) {
    for (const m of project.memories) {
      memoryCount += 1;
      if (byType[m.type] !== undefined) byType[m.type] += 1;
      if (m.updated === date) updatedTodayCount += 1;
      if (m.created === date) createdTodayCount += 1;
    }
    for (const d of project.decisions) {
      decisionsCount += 1;
      if (d.active) activeDecisionsCount += 1;
    }
    changesCount += project.changes.count;
  }
  return {
    projectCount: projects.length,
    memoryCount,
    byType,
    updatedTodayCount,
    createdTodayCount,
    decisionsCount,
    activeDecisionsCount,
    changesCount,
  };
}

function projectLabel(project) {
  const parts = [project.name];
  if (project.rootPath) parts.push(project.rootPath);
  else if (project.projectKey) parts.push(project.projectKey);
  return parts.join(" — ");
}

function bulletMemory(memory, date, includeBody) {
  const flags = [];
  if (memory.updated === date) flags.push("today");
  else if (memory.updated) flags.push(`updated ${memory.updated}`);
  else flags.push("no date");
  const head = `- **${memory.title}** (\`${memory.id}\`${flags.length ? `, ${flags.join(", ")}` : ""})`;
  const lines = [head];
  if (memory.description) lines.push(`  ${memory.description}`);
  if (includeBody && memory.body) {
    for (const line of memory.body.split("\n")) lines.push(`  > ${line}`);
  }
  return lines.join("\n");
}

function renderSummary(state) {
  const { date, projects, totals, paseoHome, memoryRoot, generatedAt } = state;
  const out = [];
  out.push("# Paseo Project Memory — Daily Digest");
  out.push("");
  out.push(`- Snapshot date: ${date}`);
  out.push(`- Generated: ${generatedAt}`);
  out.push(`- Source: ${memoryRoot}`);
  out.push(`- Paseo home: ${paseoHome}`);
  out.push(`- Cache: ${state.cacheDir}`);
  out.push("");
  out.push("## Totals");
  out.push("");
  out.push(`| Metric | Value |`);
  out.push(`| --- | --- |`);
  out.push(`| Projects | ${totals.projectCount} |`);
  out.push(`| Memories | ${totals.memoryCount} |`);
  out.push(`| context | ${totals.byType.context} |`);
  out.push(`| status | ${totals.byType.status} |`);
  out.push(`| gotcha | ${totals.byType.gotcha} |`);
  out.push(`| Updated today | ${totals.updatedTodayCount} |`);
  out.push(`| Created today | ${totals.createdTodayCount} |`);
  out.push(`| Decisions (active) | ${totals.decisionsCount} (${totals.activeDecisionsCount}) |`);
  out.push(`| Logged changes | ${totals.changesCount} |`);
  out.push("");

  const touched = projects
    .flatMap((p) => p.memories.map((m) => ({ project: p, memory: m })))
    .filter(({ memory }) => memory.updated === date || memory.created === date);
  out.push("## Created or updated today");
  out.push("");
  if (!touched.length) out.push("_None._");
  for (const { project, memory } of touched) {
    out.push(`- [${memory.type}] **${memory.title}** — ${project.name}`);
    if (memory.description) out.push(`  ${memory.description}`);
  }
  out.push("");

  for (const [type, heading, includeBody] of [
    ["status", "Active work (status)", true],
    ["gotcha", "Gotchas", true],
    ["context", "Context facts", false],
  ]) {
    out.push(`## ${heading}`);
    out.push("");
    const hits = projects.filter((p) => p.memories.some((m) => m.type === type));
    if (!hits.length) out.push("_None._");
    for (const project of hits) {
      out.push(`### ${projectLabel(project)}`);
      out.push("");
      for (const memory of project.memories.filter((m) => m.type === type)) {
        out.push(bulletMemory(memory, date, includeBody));
      }
      out.push("");
    }
    out.push("");
  }

  out.push("## Projects");
  out.push("");
  if (!projects.length) out.push("_No project memory folders found._");
  for (const project of projects) {
    const counts = tally([project], date);
    out.push(`### ${project.name}`);
    out.push("");
    out.push(`- Folder: \`${project.dir}\``);
    if (project.rootPath) out.push(`- Path: ${project.rootPath}`);
    if (project.projectKey) out.push(`- Project key: \`${project.projectKey}\``);
    if (project.workspaceTitle) out.push(`- Workspace title: ${project.workspaceTitle}`);
    out.push(
      `- Memories: ${counts.memoryCount} (context ${counts.byType.context} / status ${counts.byType.status} / gotcha ${counts.byType.gotcha}), updated today ${counts.updatedTodayCount}`
    );
    out.push(
      `- Change log: ${project.changes.count} entries${project.changes.latestAt ? `, latest ${project.changes.latestAt}` : ""}`
    );
    out.push("");
    out.push(`#### Decisions`);
    out.push("");
    if (!project.decisions.length) out.push("_None._");
    for (const decision of project.decisions) {
      const meta = [decision.date, decision.by].filter(Boolean).join(", ");
      out.push(`- **${decision.title}** (\`${decision.id}\`${decision.active ? "" : ", superseded"}${meta ? `, ${meta}` : ""})`);
      if (decision.why) out.push(`  - why: ${decision.why}`);
      if (decision.details) {
        for (const line of decision.details.split("\n")) {
          if (line.trim()) out.push(`  - ${line}`);
        }
      }
    }
    out.push("");
  }

  if (state.warnings.length) {
    out.push("## Warnings");
    out.push("");
    for (const warning of state.warnings) out.push(`- ${warning}`);
    out.push("");
  }
  out.push(`Generated by paseo-harness/scripts/cache-memories.mjs — local cache, not committed.`);
  out.push("");
  return out.join("\n");
}

function buildIndex(state) {
  const { date, projects, totals, memoryRoot, cacheDir, generatedAt } = state;
  return {
    schemaVersion: SCHEMA_VERSION,
    generatedAt,
    date,
    memoryRoot,
    cacheDir,
    retentionDays: state.retentionDays,
    totals,
    projects: projects.map((project) => ({
      dir: project.dir,
      projectKey: project.projectKey,
      projectId: project.projectId,
      name: project.name,
      rootPath: project.rootPath,
      workspaceTitle: project.workspaceTitle,
      kind: project.kind,
      counts: tally([project], date),
      memories: project.memories,
      decisions: project.decisions,
      changes: project.changes,
    })),
    warnings: state.warnings,
  };
}

// ---------------------------------------------------------------------------
// Write

async function pruneDaily(cacheDir, date, retentionDays, dryRun, warnings) {
  const dailyDir = path.join(cacheDir, "daily");
  const cutoff = dayNumber(date) - retentionDays;
  const removed = [];
  for (const name of await readdirSafe(dailyDir)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(name)) continue;
    const num = dayNumber(name);
    if (Number.isNaN(num)) {
      warnings.push(`skipped unparseable daily folder ${name}`);
      continue;
    }
    if (num >= cutoff || name >= date) continue;
    removed.push(name);
    if (!dryRun) {
      await removeTree(path.join(dailyDir, name)).catch((err) => {
        warnings.push(`could not prune ${name}: ${err.message}`);
      });
    }
  }
  return removed;
}

async function writeSnapshot(state) {
  const { cacheDir, date, dryRun } = state;
  const dailyDir = path.join(cacheDir, "daily", date);
  const latestDir = path.join(cacheDir, "latest");
  const dailySummaryPath = path.join(dailyDir, "SUMMARY.md");
  const latestSummaryPath = path.join(latestDir, "SUMMARY.md");
  const indexPath = path.join(latestDir, "index.json");

  const summaryMd = renderSummary(state);
  const indexJson = `${JSON.stringify(buildIndex(state), null, 2)}\n`;

  if (dryRun) {
    return { dailySummaryPath, latestSummaryPath, indexPath, copiedProjects: state.projects.length };
  }

  await mkdirSafe(dailyDir);
  await mkdirSafe(latestDir);

  // 1) verbatim raw backup of every project folder for point-in-time recovery
  const dailyProjectsDir = path.join(dailyDir, "projects");
  await removeTree(dailyProjectsDir);
  await mkdirSafe(dailyProjectsDir);
  for (const project of state.projects) {
    await copyTree(project.sourceDir, path.join(dailyProjectsDir, project.dir));
  }

  // 2) dated digest
  await writeFileUtf8Lf(dailySummaryPath, summaryMd);

  // 3) latest mirror: rebuild from the dated snapshot so deleted memories do not linger
  await removeTree(latestDir);
  await mkdirSafe(latestDir);
  await copyTree(dailyProjectsDir, path.join(latestDir, "projects"));
  await writeFileUtf8Lf(latestSummaryPath, summaryMd);
  await writeFileUtf8Lf(indexPath, indexJson);

  return { dailySummaryPath, latestSummaryPath, indexPath, copiedProjects: state.projects.length };
}

// ---------------------------------------------------------------------------
// Main

async function main(argv) {
  const options = parseArgs(argv);
  if (options.help) {
    printStdout(HELP_TEXT);
    return 0;
  }

  const warnings = [];
  const paseoHome = options.paseoHome;
  const memoryRoot = path.join(paseoHome, "plugin-data", "project-memory");
  const cacheDir = options.cacheDir;

  const norm = (p) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
  const normCache = norm(cacheDir);
  const normMem = norm(memoryRoot);
  const normHome = norm(paseoHome);
  if (
    normCache === normHome ||
    normCache === normMem ||
    normCache.startsWith(normMem + path.sep) ||
    normMem.startsWith(normCache + path.sep) ||
    path.parse(cacheDir).root === path.resolve(cacheDir)
  ) {
    throw new CliError(`Unsafe --cache-dir "${cacheDir}": must not equal or overlap paseoHome or project-memory store.`);
  }

  const repoRoot = await findRepoRoot(cacheDir);
  if (repoRoot) {
    throw new CliError(
      `Refusing --cache-dir "${cacheDir}" inside git repository "${repoRoot}": project memories must stay strictly local and never be committed.`
    );
  }

  const projects = await scanProjects(memoryRoot, paseoHome, warnings);
  const totals = tally(projects, options.date);
  const state = {
    date: options.date,
    generatedAt: new Date().toISOString(),
    paseoHome,
    memoryRoot,
    cacheDir,
    retentionDays: options.retentionDays,
    dryRun: options.dryRun,
    projects,
    totals,
    warnings,
  };

  const paths = await writeSnapshot(state);
  const pruned = await pruneDaily(cacheDir, options.date, options.retentionDays, options.dryRun, warnings);

  printStdout(
    `${JSON.stringify(
      {
        ok: true,
        dryRun: options.dryRun,
        paseoHome,
        memoryRoot,
        cacheDir,
        date: options.date,
        projectCount: totals.projectCount,
        memoryCount: totals.memoryCount,
        byType: totals.byType,
        updatedTodayCount: totals.updatedTodayCount,
        decisionsCount: totals.decisionsCount,
        changesCount: totals.changesCount,
        retentionDays: options.retentionDays,
        prunedDays: pruned,
        dailySummaryPath: paths.dailySummaryPath,
        latestSummaryPath: paths.latestSummaryPath,
        indexPath: paths.indexPath,
        warnings,
      },
      null,
      2
    )}\n`
  );
  return 0;
}

async function run() {
  const failsafe = setTimeout(() => {
    const msg = `hard timeout after ${SCRIPT_TIMEOUT_MS} ms`;
    warn(`${msg}, exiting.`);
    printStdout(`${JSON.stringify({ ok: false, error: msg }, null, 2)}\n`);
    process.exit(1);
  }, SCRIPT_TIMEOUT_MS);
  if (typeof failsafe.unref === "function") failsafe.unref();

  try {
    const code = await main(process.argv.slice(2));
    process.exitCode = code;
  } catch (err) {
    const message = err instanceof CliError ? err.message : err?.stack || String(err);
    warn(message);
    // Usage goes to stderr so stdout stays a single parseable JSON object.
    if (err instanceof CliError) emit("stderr", HELP_TEXT);
    printStdout(`${JSON.stringify({ ok: false, error: message }, null, 2)}\n`);
    process.exitCode = 1;
  } finally {
    clearTimeout(failsafe);
    // Explicit exit per the Windows process-tree hygiene rule: never leave the loop idle-held.
    process.exit(process.exitCode ?? 0);
  }
}

void run();
