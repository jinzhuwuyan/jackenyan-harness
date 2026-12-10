import { defineAgentTool, type AgentToolContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  INJECT_BUDGET_BYTES,
  MEMORY_DESCRIPTION_MAX,
  MEMORY_ID_MAX,
  MEMORY_ID_PATTERN,
  TIMELINE_KIND,
  TIMELINE_VERSION,
  decisionId,
  memoryId,
  memoryType,
  type DecisionEntry,
  type MemoryEntry,
  type TimelineRowData,
} from "../shared/memory";
import { oneLine, sortDecisions, sortMemories, type MemoryDoc } from "./format";
import { resolveProject } from "./project";
import { DETAILS_MARKER, POLICY, statusAge, usage } from "./prompt";
import { linkContext, linkedFrom, missingLinks } from "./links";
import { looksLikeLabel } from "./similar";
import type { SavePolicy } from "../shared/settings";
import { markFresh } from "./refresh";
import { readSavePolicy, type MemorySettingsHandle } from "./settings";
import {
  MemoryRefusal,
  blockBytes,
  findDecision,
  findMemory,
  kindOfId,
  loadDoc,
  removeEntry,
  saveDecision,
  saveMemory,
  updateDecision,
  type Actor,
  type MutationResult,
  type ProjectRef,
} from "./store";

export function actorFor(agent: AgentToolContext["agent"]): Actor {
  const title = oneLine(agent.title ?? "") || null;
  return {
    agentId: agent.id,
    agentTitle: title,
    by: title ? `${agent.provider} agent "${title}"` : `${agent.provider} agent`,
  };
}

/**
 * Only the agent talking to the user may change memory. A subagent's "user" is another agent,
 * and its chat row would land where the user rarely looks.
 */
function requireTopLevel(context: AgentToolContext): void {
  if (context.agent.parentAgentId) {
    throw new MemoryRefusal(
      "Only the agent talking to the user can change project memory. Report this to your parent agent instead.",
    );
  }
}

async function projectFor(context: AgentToolContext): Promise<ProjectRef> {
  const workspaceId = context.agent.workspaceId;
  if (!workspaceId) throw new MemoryRefusal("This agent is not in a Paseo workspace, so it has no project memory.");
  return resolveProject(context.paseo, workspaceId);
}

const TYPE_LABELS = { status: "Status", context: "Context", gotcha: "Gotchas" } as const;

function memoryLine(memory: MemoryEntry, now: Date): string {
  const state = statusAge(memory, now);
  const mark = state === "unconfirmed" ? ", not confirmed" : state === "stale" ? ", stale" : "";
  const date = memory.updated ? ` (updated ${memory.updated}${mark})` : "";
  const details = memory.body.trim() ? DETAILS_MARKER : "";
  return `- [${memory.id}] ${memory.title}${memory.description ? `: ${memory.description}` : ""}${details}${date}`;
}

function decisionLine(decision: DecisionEntry): string {
  const details = decision.details?.trim() ? DETAILS_MARKER : "";
  const parts = [`- [${decision.id}] ${decision.date ? `${decision.date}: ` : ""}${decision.title}${details}`];
  if (decision.why) parts.push(`  why: ${decision.why}`);
  if (decision.supersededBy) parts.push(`  superseded by: ${decision.supersededBy}`);
  return parts.join("\n");
}

function fullMemory(memory: MemoryEntry): string {
  const meta = [`type: ${memory.type}`];
  if (memory.updated) meta.push(`updated: ${memory.updated}`);
  if (memory.created) meta.push(`created: ${memory.created}`);
  if (memory.by) meta.push(`by: ${memory.by}`);
  const lines = [`[${memory.id}] ${memory.title}`, meta.join(", ")];
  if (memory.description) lines.push(`description: ${memory.description}`);
  lines.push("", memory.body || "(no body)");
  return lines.join("\n");
}

function fullDecision(decision: DecisionEntry): string {
  const lines = [`[${decision.id}] ${decision.title}`];
  if (decision.why) lines.push(`why: ${decision.why}`);
  const meta = [decision.date, decision.by].filter(Boolean).join(", ");
  if (meta) lines.push(meta);
  if (decision.supersedes.length) lines.push(`supersedes: ${decision.supersedes.join(", ")}`);
  if (decision.supersededBy) lines.push(`superseded by: ${decision.supersededBy} (no longer active)`);
  if (decision.details) lines.push("", decision.details);
  return lines.join("\n");
}

function budgetLine(doc: MemoryDoc): string {
  return `Always-loaded block: ${(blockBytes(doc) / 1024).toFixed(1)} / ${INJECT_BUDGET_BYTES / 1024} KB.`;
}

/** Appends or replaces this change's row in the agent's chat. Never fails the tool call. */
export function publishRow(context: { paseo: AgentToolContext["paseo"] }, agentId: string, row: TimelineRowData): void {
  void context.paseo.agents
    .ref(agentId)
    .timeline.append({
      type: "plugin",
      id: `project-memory-${row.changeId}`,
      kind: TIMELINE_KIND,
      version: TIMELINE_VERSION,
      data: row,
    })
    .catch((error: unknown) => console.error("[project-memory] timeline row failed", error));
}

function refusal(error: unknown) {
  if (error instanceof MemoryRefusal) return { isError: true, text: error.message };
  throw error;
}

/** The read tool. Without settings (tests), the policy text falls back to careful. */
export function makeReadTool(settings: MemorySettingsHandle | null) {
  return defineAgentTool({
    name: "project_memory_read",
    title: "Read project memory",
    description:
      "Read this Paseo project's memory: topic memories (context, status, gotcha) and decisions. " +
      "If your instructions contain a \"Project memory\" block, it already lists the index and the " +
      "newest decisions with their reasons. If they don't, call this before you start work in the project. " +
      "Without arguments this returns the full index and the active decisions with reasons. " +
      "Pass `id` for one memory's full body or one decision's details, with the entries it links to and the ones that link to it, `query` to search by " +
      "keywords, `type` to list one memory type, and `include_superseded` for replaced decisions.",
    input: z.object({
      id: z.string().max(MEMORY_ID_MAX).optional().describe("A memory id (kebab-case) or decision id (d3)"),
      query: z.string().max(200).optional().describe("Only entries that contain all of these words"),
      type: memoryType.optional().describe("Only memories of this type (no decisions)"),
      include_superseded: z.boolean().default(false).describe("Also list decisions that were replaced"),
    }),
    async execute(input, context) {
      try {
        const project = await projectFor(context);
        const doc = await loadDoc(project);
        const now = new Date();
        if (input.id) {
          const id = input.id.trim();
          const decision = kindOfId(id) === "decision" ? findDecision(doc, id) : undefined;
          if (decision) return { text: [fullDecision(decision), ...linkContext(doc, id)].join("\n") };
          const memory = findMemory(doc, id);
          if (memory) return { text: [fullMemory(memory), ...linkContext(doc, id)].join("\n") };
          return { isError: true, text: `No memory or decision "${id}" in this project. Call project_memory_read without arguments for the index.` };
        }
        const words = (input.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
        const matches = (text: string) => {
          const haystack = text.toLowerCase();
          return words.every((word) => haystack.includes(word));
        };
        const memories = sortMemories(doc.memories)
          .filter((memory) => !input.type || memory.type === input.type)
          .filter((memory) => matches(`${memory.id} ${memory.title} ${memory.description} ${memory.body}`));
        const sections: string[] = [`Project memory: ${doc.name}`];
        if (words.length) sections.push(`Matches for "${input.query!.trim()}":`);
        for (const type of ["status", "context", "gotcha"] as const) {
          if (input.type && input.type !== type) continue;
          const ofType = memories.filter((memory) => memory.type === type);
          if (!ofType.length && words.length) continue;
          sections.push(`\n${TYPE_LABELS[type]}:`, ofType.map((memory) => memoryLine(memory, now)).join("\n") || "(none)");
        }
        if (!input.type) {
          const decisions = sortDecisions(doc.decisions)
            .filter((decision) => input.include_superseded || !decision.supersededBy)
            .filter((decision) => matches(`${decision.id} ${decision.title} ${decision.why ?? ""} ${decision.details ?? ""}`));
          if (decisions.length || !words.length) {
            sections.push("\nDecisions, newest first:", decisions.map(decisionLine).join("\n") || "(none)");
          }
        }
        if (words.length && sections.length === 2) sections.push("(nothing found)");
        sections.push("\nPass `id` to read a memory's body or a decision's details.");
        // Agents without the block (ACP providers) get the save policy here.
        if (!words.length && !input.type) {
          const policy = settings ? await readSavePolicy(settings) : "careful";
          sections.push("", usage(policy));
        }
        return { text: sections.join("\n") };
      } catch (error) {
        return refusal(error);
      }
    },
  });
}

const RULE_ANSWER =
  "Nothing was saved: rules don't go in project memory. Add the rule to AGENTS.md in the project " +
  "root. If there is no AGENTS.md, create one, and make sure tools that don't read AGENTS.md still " +
  "find it: for Claude Code, a CLAUDE.md that contains `@AGENTS.md` (add that line if a CLAUDE.md " +
  "already exists without it).";

const DECISION_CHANGE_HINT =
  "Use `supersedes` only when the user changed the decision. To correct or add to a decision, use `updates: <id>`.";

/** Fields that belong to the other kind, so a mixed-up call gets a clear answer. */
function checkFields(input: Record<string, unknown>, kind: "memory" | "decision"): void {
  const wrong =
    kind === "memory"
      ? (["why", "details", "supersedes"] as const).filter((field) => input[field] !== undefined)
      : (["description", "type", "body"] as const).filter((field) => input[field] !== undefined);
  if (!wrong.length) return;
  const hint =
    kind === "memory"
      ? "Memories take title, description, type, body and date (for imports), and `updates` to change one."
      : `Decisions take title, why, details, supersedes and date (for imports). ${DECISION_CHANGE_HINT}`;
  throw new MemoryRefusal(`${wrong.map((field) => `\`${field}\``).join(", ")} is not used for kind=${kind}. ${hint}`);
}

/**
 * The save tool. Its description carries the save policy, so the session hook builds it with the
 * policy setting at each session open.
 */
function makeSaveTool(policy: SavePolicy) {
  return defineAgentTool({
    name: "project_memory_save",
    title: "Save to project memory",
    description: [
      POLICY[policy],
      "Never save secrets, passwords, tokens or other credentials. Don't save what's already in " +
        "AGENTS.md, CLAUDE.md or your global instructions, or anything not specific to this project. " +
        "If the project keeps its own decision records (docs/decisions, ADRs, notes linked from " +
        "AGENTS.md), write decisions there instead.",
      "kind=memory: a topic note with title, one-line description, type (context: facts about the " +
        "project; status: work in progress or waiting on someone; gotcha: traps and lessons) and an " +
        "optional short body.",
      "kind=decision: a choice the user settled, with title, one-line why and optional details. " +
        "Progress and open work go in a status memory, not in details.",
      "kind=rule: only tells you where rules go (not in memory).",
      "Link other entries in a body or details with [[id]]. Check the index first: if an entry covers " +
        "the topic, change it with `updates: <id>` (omitted fields stay). Similar entries are " +
        "refused with a list: update one, or pass `new: true` if yours is really different. " +
        DECISION_CHANGE_HINT,
      "Keep status memories current. A status marked \"not confirmed\" or stale may be out of date: " +
        "check it, save it again with `updates: <id>` if it's still true (this resets its date), and " +
        "remove it when the work is done. Do the same for a context or gotcha memory marked \"not " +
        "confirmed since\" a month.",
      "The user sees each save in the chat and can undo it. Only top-level agents can save; subagents " +
        "can only read.",
    ].join(" "),
    input: z.object({
      kind: z.enum(["memory", "decision", "rule"]),
      title: z
        .string()
        .max(1000)
        .optional()
        .describe("Memory: a short name of 2 to 5 words, it becomes the id. Decision: the decision in one line"),
      description: z
        .string()
        .max(1000)
        .optional()
        .describe(
          "One line that states the fact itself, not what the note is about. Write 'Worktrees are in " +
            "sibling <repo>-worktrees folders', not 'Where worktrees live'.",
        ),
      type: memoryType.optional().describe("Memory: context, status or gotcha"),
      body: z
        .string()
        .max(20_000)
        .optional()
        .describe("Only what doesn't fit in the description. Leave it out for a one-line fact."),
      updates: memoryId
        .optional()
        .describe("Id of the memory or decision to change instead of adding one (omitted fields stay as they are)"),
      why: z
        .string()
        .max(2000)
        .optional()
        .describe("Decision: the reason, if there was one. Leave it out instead of restating the title."),
      details: z.string().max(20_000).optional().describe("Decision: optional longer notes, read on demand"),
      supersedes: z.array(decisionId).max(20).optional().describe("Decision: ids of decisions this one replaces"),
      date: z
        .string()
        .max(10)
        .optional()
        .describe(
          "YYYY-MM-DD when a decision was made or a memory was last true, only when importing older " +
            "entries; defaults to today",
        ),
      new: z.boolean().optional().describe("Save even though similar entries exist"),
    }),
    async execute(input, context) {
      try {
        // The rule answer is only advice, so subagents get it too.
        if (input.kind === "rule") return { text: RULE_ANSWER };
        requireTopLevel(context);
        checkFields(input, input.kind);
        const project = await projectFor(context);
        const actor = actorFor(context.agent);
        const target = { workspaceId: context.agent.workspaceId! };
        let result: MutationResult;
        if (input.kind === "memory") {
          if (input.updates && input.new) throw new MemoryRefusal("Pass either `updates` or `new`, not both.");
          result = await saveMemory(
            project,
            actor,
            {
              title: input.title,
              description: input.description,
              type: input.type,
              body: input.body,
              updates: input.updates,
              date: input.date,
              force: input.new,
            },
            target,
          );
        } else if (input.updates) {
          if (input.supersedes || input.new || input.date !== undefined) {
            throw new MemoryRefusal("`updates` keeps the decision's id and date: don't pass `supersedes`, `new` or `date` with it.");
          }
          if (kindOfId(input.updates) !== "decision") {
            throw new MemoryRefusal(`updates: "${input.updates}" is not a decision id (like d3).`);
          }
          result = await updateDecision(
            project,
            actor,
            input.updates,
            { title: input.title, why: input.why, details: input.details },
            target,
          );
        } else {
          if (input.title === undefined) throw new MemoryRefusal("A decision needs a `title`.");
          result = await saveDecision(
            project,
            actor,
            {
              title: input.title,
              why: input.why,
              details: input.details,
              supersedes: input.supersedes,
              date: input.date,
              force: input.new,
            },
            target,
          );
        }
        if (result.row) publishRow(context, context.agent.id, result.row);
        markFresh(context.agent.id, result.hashBefore, result.hashAfter);
        return { text: savedMessage(result, input) };
      } catch (error) {
        return refusal(error);
      }
    },
  });
}

/**
 * One-line hints after a memory save. They never block the save, so imports always go through.
 */
function memoryHints(result: MutationResult, input: SaveInput): string[] {
  const memory = result.memory!;
  const hints: string[] = [];
  if (input.description !== undefined && looksLikeLabel(memory.description, memory.title)) {
    hints.push(
      "Hint: the description reads like a topic label. State the fact itself, for example " +
        "'Worktrees are in sibling <repo>-worktrees folders', not 'Where worktrees live'.",
    );
  }
  // A status body changes often while its one-line state stays right.
  if (result.descriptionKept && memory.type !== "status") hints.push("Hint: the body changed but the description didn't. Is the description still accurate?");
  const body = oneLine(memory.body);
  if (input.body !== undefined && body && `${memory.description} ${body}`.length <= MEMORY_DESCRIPTION_MAX) {
    hints.push("Hint: the body is short enough to fit in the description. Move it there and drop the body.");
  }
  return hints;
}

function linkHint(doc: MemoryDoc, text: string | null): string[] {
  const missing = missingLinks(doc, text);
  if (!missing.length) return [];
  return [`Hint: these links point to nothing in this project: ${missing.map((id) => `[[${id}]]`).join(", ")}. Use ids from the index.`];
}

type SaveInput = { description?: string; body?: string; details?: string };

/** The missing-link hint only shows when the call sets the text that holds the links. */
function savedMessage(result: MutationResult, input: SaveInput): string {
  const { change, memory, decision, doc } = result;
  if (memory) {
    const verb = !change ? "Nothing changed in" : change.action === "add" ? "Saved" : "Updated";
    const lines = [`${verb} memory ${memory.id} (${memory.type}). ${budgetLine(doc)}`, memoryLine(memory, new Date())];
    if (result.titleChanged) lines.push(`The id stays ${memory.id}. If the topic changed, remove it and save a new memory.`);
    if (change) lines.push(...memoryHints(result, input));
    if (change && input.body !== undefined) lines.push(...linkHint(doc, memory.body));
    return lines.join("\n");
  }
  if (decision) {
    if (!change) return `Nothing changed in decision ${decision.id}.\n${decisionLine(decision)}`;
    const links = input.details !== undefined ? linkHint(doc, decision.details) : [];
    if (change.action === "update") {
      return [`Updated decision ${decision.id}. ${budgetLine(doc)}`, decisionLine(decision), ...links].join("\n");
    }
    const replaced = decision.supersedes.length ? `, superseding ${decision.supersedes.join(", ")}` : "";
    return [`Recorded decision ${decision.id}${replaced}. ${budgetLine(doc)}`, decisionLine(decision), ...links].join("\n");
  }
  return "Nothing changed.";
}

export const removeMemoryTool = defineAgentTool({
  name: "project_memory_remove",
  title: "Remove from project memory",
  description:
    "Remove a memory or decision from this Paseo project's memory: a status memory whose work is " +
    "done, or an entry the user says no longer applies. To change a memory instead, use " +
    "project_memory_save with `updates: <id>`. For decisions: " +
    `${DECISION_CHANGE_HINT} ` +
    "Removing a decision makes the decisions it superseded active again.",
  input: z.object({
    id: z.string().max(MEMORY_ID_MAX).regex(MEMORY_ID_PATTERN).describe("Memory id (kebab-case) or decision id (d3)"),
  }),
  async execute({ id }, context) {
    try {
      requireTopLevel(context);
      const project = await projectFor(context);
      const kind = kindOfId(id);
      const result = await removeEntry(project, actorFor(context.agent), kind, id, {
        workspaceId: context.agent.workspaceId!,
      });
      if (result.row) publishRow(context, context.agent.id, result.row);
      markFresh(context.agent.id, result.hashBefore, result.hashAfter);
      const reactivated = result.reactivated;
      const again = reactivated.length
        ? ` ${reactivated.join(", ")} ${reactivated.length > 1 ? "are" : "is"} active again, since ${id} had superseded ${reactivated.length > 1 ? "them" : "it"}.`
        : "";
      const linkers = linkedFrom(result.doc, id);
      const dangling = linkers.length
        ? `\nThese entries still link to [[${id}]]: ${linkers.join(", ")}. Update or remove those links.`
        : "";
      return { text: `Removed ${kind} ${id} from project memory: ${result.change?.title ?? id}.${again}${dangling}` };
    } catch (error) {
      return refusal(error);
    }
  },
});

const saveTools: Record<SavePolicy, ReturnType<typeof makeSaveTool>> = {
  careful: makeSaveTool("careful"),
  liberal: makeSaveTool("liberal"),
};

/** The save tool whose description carries this policy. */
export function saveToolFor(policy: SavePolicy) {
  return saveTools[policy];
}

export const saveMemoryTool = saveTools.careful;

/**
 * The three tools. The read tool reads the save policy from these settings when it runs; the
 * save tool's description carries `policy`, which the hook reads at session open. The hook builds
 * the read tool once and picks the save tool per session instead.
 */
export function memoryToolsFor(settings: MemorySettingsHandle | null, policy: SavePolicy = "careful") {
  return [makeReadTool(settings), saveToolFor(policy), removeMemoryTool];
}

export const readMemoryTool = makeReadTool(null);
export const memoryTools = [readMemoryTool, saveMemoryTool, removeMemoryTool];
