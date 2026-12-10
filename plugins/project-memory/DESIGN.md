# Project memory design

How the plugin works, for contributors. Numbers come from `shared/memory.ts` unless a section names
another file. If this document and the code disagree, the code is right: fix the document.

## Goal

Give every agent in a Paseo project a small shared memory: a main summary that is always in the
prompt, plus small topic notes read on demand. Keep it small enough to load on every session open
and simple enough to edit by hand.

## What goes where

- **Rules live in `AGENTS.md`, not in memory.** When the user states a rule, the agent adds it to
  the project's `AGENTS.md`. If there is none, it creates one, and for Claude Code also a
  `CLAUDE.md` that contains `@AGENTS.md`. The save tool accepts `kind: "rule"` only to answer with
  that instruction. Nothing is saved.
- **Decisions:** a choice the user settled.
  - Title: one line, up to 200 characters.
  - Why: one line, up to 240 characters, optional.
  - Details: up to 1024 characters, optional, read on demand.
  - `date`, `by`, `supersedes` and `superseded by`.
  - Ids are `d<n>` and never reused. The next number is kept in `decisions.md` and in
    `changes.json`, so a hand edit can't make ids repeat.
- **Memories:** a small topic note.
  - Title: up to 80 characters. Description: one line, up to 160 characters, that states the fact
    itself. Body: up to 2048 characters, optional.
  - `updated`, `created` and `by`.
  - Types: `context` (facts about the project and its setting), `status` (work in progress or
    waiting on someone), `gotcha` (traps and lessons).
  - The id is a kebab-case slug of the title (at most 50 characters, `-2`, `-3`, ... on a clash).
    It is also the file name and stays the same when the title changes. An id that is in use, or
    that appears in the change log, is not given to a new memory.
  - Bodies and decision details can link other entries with `[[id]]` (a memory id or a decision
    id like `d3`). See "Links".

Title, description and why are collapsed to one line. Bodies and details are normalized: LF line ends,
no trailing spaces, at most one blank line in a row.

## Age

Status memories age in three steps. `server/prompt.ts` decides it from `updated`:

- **Fresh:** updated less than 7 days ago.
- **Unconfirmed:** 7 to 30 days old. Still shown in full, labelled "not confirmed for N days,
  check before relying on it".
- **Stale:** more than 30 days old, or no readable date. Only listed in the index, marked "stale
  since <date>" (or "stale, no date").

Context and gotcha memories updated more than 90 days ago (`OLD_NOTE_DAYS`) get a marker with
their month on their index line, for example "(not confirmed since 2026-08)", and show up in the
panel's Review list. They are never hidden or dropped for age. Memories without a readable date get no marker.

Saving a memory with only `updates: <id>` (or **Still true** in the panel, for any type) sets
`updated` to today and changes nothing else.

## Always-loaded block

`buildInjection` in `server/prompt.ts` builds the block that is appended to the system prompt of
every interactive agent in the project. In order:

1. A heading with the project name and one line telling agents that entries marked
   "(+ details)" have more to read, and to read them before they work on their topic.
   "Nothing recorded yet." when memory is empty.
2. **Current status:** up to 3 status memories in full, fresh ones first, then unconfirmed ones,
   newest first within each group. Each has its age in the heading, then the description line,
   then the body if there is one. A body over 1536 bytes is cut and ends with "(cut, read it for
   the rest)". Cut titles and whys in the block end with "…".
3. **Memory index:** one line per memory (`- [id] title: description`), grouped as Status,
   Context, Gotchas. Status memories shown in full are left out. A memory with a body gets
   " (+ details)". Status memories that aren't fresh, and old context and gotcha memories, get
   their marker after that.
4. **Decisions:** the 15 newest active decisions (`- [d4] 2026-11-20: title`, title cut at 140
   characters), each with `  why: ...` on the next line (cut at 160 characters). A decision with
   details gets " (+ details)". Then the line "Older decisions, titles only (read one for its
   why):" and title-only lines for older active decisions: at most 15 lines and 1536 bytes
   (`INJECTED_TAIL_MAX`, `INJECTED_TAIL_BYTES`), and only while the block stays within the
   budget. "N older decisions not shown" covers the rest. Superseded decisions are left out.
5. **Usage:** four short lines. The user's instructions override memory. Rules go in
   `AGENTS.md` (create it if missing, and for Claude Code a `CLAUDE.md` with `@AGENTS.md`). Never
   save secrets. The last line has the active save policy in one sentence, says to update an
   entry instead of adding a similar one and that subagents can only read, and points to the save
   tool.

### Budget

The block may be at most 12 KB (UTF-8). The panel and save results show its size with the
title-only lines for older decisions, since agents load them too. The size is the larger of the
two policies, so it doesn't depend on the setting.

A save or edit is refused with "Memory is full: merge, shorten or remove something" when the block
would be over 12 KB and bigger than before, both as shown and without the title-only lines and
the " (+ details)" markers. So neither a long decision history nor the marker a first body adds
makes a save fail. A change that makes an over-budget block smaller always passes. Removes
skip the size checks. Changes that only move a date (Still true, `updates` alone) skip the block
check.

Hand edits can still push the block over. Then the injected block is trimmed to fit, in this
order:

1. The title-only lines for older decisions.
2. Decision whys, oldest decision first.
3. Index lines, oldest `updated` first across all types (a missing date counts as oldest), with a
   "N more not shown" note.
4. As a last resort, the text is cut at the budget with a note.

## Save policy

Setting `savePolicy`, default `careful`. Text only: the plugin can't check it in code. The block
has one short line for it. The full text below goes at the end of a plain `project_memory_read`
(no arguments), for agents that don't get the block. The `project_memory_save` description starts
with the policy paragraph, then a shorter version of the rest (the title and description advice
is on those fields). It stays under 1,900 characters for both policies. The hook builds the save
tool with the policy it read at session open, so the description matches the setting.

- `careful`:
  - **Decisions:** only what the user settles.
  - **Context:** what the user states, plus facts the agent verified that a future agent needs.
  - **Status:** the state of work the user gave the agent, when it stops halfway.
  - **Gotcha:** the agent's own findings, only if verified (it hit the problem, it's not a guess)
    and a future agent would waste time or break something without it.
- `liberal`: anything the agent judges useful for future agents in this project.

Both policies also tell agents:

- If the project keeps its own decision records (for example `docs/decisions`, ADRs, or notes
  linked from `AGENTS.md`), write decisions there and save here only what has no other place.
- Don't save what's already in `AGENTS.md`, `CLAUDE.md` or global instructions, or anything not
  specific to the project. Never save secrets, passwords, tokens or other credentials.
- Give memories a short title of 2 to 5 words (it becomes the id) and put the fact in the
  description.
- Update an existing memory with `updates: <id>` instead of adding a second one.
- Keep status memories current. Check one marked "not confirmed" or stale before relying on it,
  save it again with `updates: <id>` if it's still true, and remove it when the work is done. The
  same goes for context and gotcha memories marked "not confirmed since" a month.

The save tool description adds that progress and open work go in a status memory, not in a
decision's details.

## Tools

Three agent tools, in `server/tools.ts`:

- `project_memory_read`: without arguments, the full index, the active decisions with whys and the
  full usage text. `id` returns one memory's body or one decision's details, with its links (see
  "Links"). `query` (all words must match), `type` and `include_superseded` filter the list.
- `project_memory_save`:
  - `kind: "memory"`: add one (title, description and type are needed), or change one with
    `updates: <id>`. Omitted fields stay as they are.
  - `kind: "decision"`: add one, or correct one with `updates: <id>`. A correction keeps the id,
    date and author, and can't be combined with `supersedes`, `new` or `date`. `supersedes` is for
    a decision the user changed: the old one gets `superseded by` and leaves the block. A decision
    that is already superseded can't be superseded again.
  - `kind: "rule"`: returns the `AGENTS.md` instruction.
  - `date` (YYYY-MM-DD, a real date, not in the future) keeps the original date on imports. For a
    decision it sets `date`. For a memory it sets `updated`, and `created` when the memory is new.
  - Fields of the other kind (for example `body` on a decision) are refused with a hint.
  - The result can end with one-line hints. They never refuse the save, so imports always go
    through. See "Save hints".
- `project_memory_remove`: removes a memory or a decision by id. Ids like `d3` are decisions,
  anything else is a memory. Removing a decision makes the decisions it superseded active again.
  The result names the entries that still link to the removed id.

Only top-level agents may save or remove. A subagent (`parentAgentId` set) can read, and gets the
`kind: "rule"` answer, but its saves and removes are refused.

## Save hints

A memory save adds a hint line to its result when:

- the description reads like a topic label: it starts with Where, Which or Things, or with How or
  What in under 8 words ("How deploys work"), or at least 80% of its words (as
  `server/similar.ts` counts them) are in the title. Checked only when the call sets the
  description.
- an update changed the body but not the description ("Is the description still accurate?"). Not
  for status memories, whose body changes more often than their one-line state.
- the body is short enough that description plus body fit in 160 characters (move it into the
  description and drop the body). Checked only when the call sets the body.
- the body links to ids that don't exist. Checked only when the call sets the body.

A decision save or update adds the same missing-link hint when the call sets its details. Saves
that change nothing get no hints.

## Links

`server/links.ts` parses `[[...]]` in memory bodies and decision details when it's needed. Nothing
is stored. Only a memory id or a decision id inside the brackets counts, so things like
`grep '[[:space:]]'` or `[[tool.mypy.overrides]]` aren't links. A one-word TOML table like
`[[bin]]` still looks like a memory id.

- `project_memory_read` with `id` adds "Links:" (each target with its title and description, or
  title and why) and "Linked from:" (entries whose text links here). At most 5 each, then
  "and N more". A missing target is listed as "(missing)".
- Saves warn about targets that don't exist (see "Save hints").
- `project_memory_remove` names the entries that still link to the removed id.
- Links don't go into the block.

## Duplicate check

Before a new memory or decision is saved, `server/similar.ts` compares it with the active entries
of the same kind by word overlap, with no model call. Memories compare title plus description,
decisions title plus why. Words are lowercased, without stopwords, with a light plural strip.

Two entries are similar when their titles are equal, or when they share at least 3 words and those
cover at least half of the shorter entry's words. The save is refused with up to 5 candidates, and
the agent can update one of them or save anyway with `new: true`. Decisions named in `supersedes`
are not compared.

## Session hook

`server/hook.ts` runs on `agent.open.before`:

- Interactive agents get memory, including agents Paseo hides from the UI (background agents),
  unless the `backgroundAgents` setting is off. History opens are skipped. Background agents are
  not tracked for idle refresh, so a refresh never reopens an agent you can't see.
- The agent's workspace is mapped to its project (`server/project.ts`). The key is Paseo's
  `projectKey`, which stays the same when a project is added again and is shared by all clones of
  a git remote. For a folder without git it includes the path, so moving the folder starts a new
  memory. Hosts that report no keys at all fall back to `path:<project root>`.
- The hook adds the three tools and appends the block to the system prompt. The read and remove
  tools are built once. The save tool is the one for the save policy the hook read, so its
  description matches the setting.
- For Claude agents it also sets `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` in the launch environment,
  so Claude Code's own auto-memory stays off and the project keeps one memory that every provider
  sees. The `turnOffClaudeMemory` setting (on by default, and on when the stored settings predate
  it) controls this.
- Timeouts: 4 s for lookups, 10 s for the whole hook, 2 s for the settings read (after that the
  settings fall back to their defaults). On a timeout or error the agent opens without memory. A
  folder too large to load still gets the tools, plus one line saying why the memory is empty.

Agents that ignore added system instructions (ACP providers) only get the tools. That's why the
read tool returns the usage text too.

## Storage

```
<Paseo home>/plugin-data/project-memory/
  rollout.json                optional, see "Rollout file"
  <slug>/
    decisions.md
    decisions.md.bak          kept when a rewrite would drop hand-written content
    memories/<id>.md
    memories/<id>.md.bak      same, for a memory file
    changes.json              the last 50 changes
```

The Paseo home is `$PASEO_HOME`, or `~/.paseo`. `<slug>` is a readable part of the project key
(up to 80 characters) plus the first 10 hex characters of its SHA-256.

### decisions.md

```markdown
# Decisions: <project name>

<!-- Kept by the project-memory Paseo plugin. Project key: ... -->
<!-- ids: d=5 -->

## [d4] Use one worktree per task
- why: parallel agents don't step on each other
- date: 2026-11-20
- by: claude agent "Set up worktrees"
- supersedes: d2

Optional free-text details.
```

Decisions are written newest first. A details line that would read as a decision heading gets a
backslash in front, which the parser removes again.

### memories/\<id\>.md

```markdown
---
title: Worktree location
description: Worktrees are in sibling <repo>-worktrees folders
type: context
updated: 2026-11-20
created: 2026-11-18
by: user
---

Optional body.
```

A value that starts with a quote is written JSON-quoted, so it reads back the same.

### Hand edits

The files are meant to be edited by hand. The parser is lenient:

- A memory file without frontmatter becomes a `context` memory. Its title comes from the file name
  and its description from the first line.
- Unknown types become `context`.
- Missing dates are filled with the date of the next write. A date that isn't YYYY-MM-DD is treated
  as missing.
- A decision heading without an id, or with a duplicate id, gets a new id.
- Text before the first decision is dropped on the next write.
- Memory files whose names aren't kebab-case ids, or look like decision ids (`d3.md`), are skipped.

When a rewrite would lose something the parser didn't understand, the original is copied to
`.bak` first.

### Writes and limits

- Each change runs under a per-project lock: load, apply, check limits, then write only the files
  that changed. Every write goes to a temp file and is renamed into place.
- All memory files plus `decisions.md` together may take 64 KB. Like the block budget, a change
  that grows memory past it is refused, and removes always pass. `changes.json` doesn't count.
- On load, a file over 256 KB is skipped (an oversized `decisions.md` stops the load), and the
  folder doesn't load at all when its files take more than 256 KB together or it has more than 500
  memory files. The panel and the tools then show the error.

### changes.json

Version 2. It keeps the last 50 changes. Each one has the action (`add`, `update`, `delete`,
`still-true`, `undo`), who made it, before and after snapshots of every entry it touched, and the
chat row it added. An unreadable file is moved to `changes.json.bad` and a new log starts.

## Chat rows and undo

Every save, update or remove by an agent adds a row to that agent's chat, with Undo and Edit.

- **Undo** puts back the before snapshots. It's refused when an entry changed since, when the
  change is no longer in the log, or when the change is itself an undo.
- **Edit** from a row folds into that row's change while the entry is still what the change left,
  so Undo keeps working. Otherwise it's a normal edit.
- Edits in the panel update the text of every chat row about that entry.

## Panel

The Project memory workspace panel (`client/memory-panel.tsx`):

1. Header: project name, an "Always loaded x / 12 KB" meter, refresh, and Open folder. Open folder
   runs `open` or `xdg-open` on the daemon machine and doesn't work on Windows, so the path is
   shown too.
2. A notice when the rollout file leaves this project out.
3. Review, only when needed: status memories that aren't fresh, labelled with their age, and
   context and gotcha memories older than 90 days, each with **Still true** and **Delete**. Also a
   warning when the block is over 90% of the budget.
4. Memories grouped as Status, Context and Gotchas. A row opens to the body, with Edit and Delete.
5. Decisions with why and date. A row opens to the details. Superseded ones are collapsed.
6. Recent changes with Undo.

## Refresh open agents

Setting `autoRefresh`, off by default (`server/refresh.ts`). Without it, agents get changes at
their next session start, and the read tool always returns the current memory.

When on, the plugin remembers the content hash each session was opened with. After a plugin write
(3 s later), a hand edit of a `.md` file in the data folder (15 s later) or a turn end (3 s later),
it reopens agents whose hash is out of date. Only top-level Claude, Codex and Pi agents are
reopened, and only when they are idle, have no pending permission and Paseo reports no background
work for them (an unknown inventory counts as busy). Each agent is reopened at most once a minute,
and reopens run one at a time. An agent's own write doesn't make its block stale unless something
else changed too.

The hash covers the project name, every memory's id, type, title and description, status bodies
and their `updated`, whether other memories have a body, and the id, title, why, date and
whether there are details of active decisions. Nothing that depends on the clock counts, so a
status memory going from fresh to unconfirmed to stale, or a context memory getting its "not
confirmed since" marker, is not a change. Still true on a context or gotcha memory isn't one either.

A reopen reloads the chat from the provider's history. That removes plugin rows (including the
Undo rows) and can stop background work the provider doesn't report to Paseo, such as Claude Code
subagents. The settings screen says so.

## Limits

- Always-loaded block: 12 KB. Project memory files (`decisions.md` plus `memories/`): 64 KB.
- Load caps: 256 KB per file, 256 KB for the whole folder, 500 memory files.
- Change log: the last 50 changes. Older ones can't be undone.
- Memory goes to the agent's provider in the system prompt and in tool results.
- Agents that ignore added system instructions only get the tools.
- Running agents see changes at their next session start, unless refresh is on.
- Open folder doesn't work on Windows daemons.
- For a project without git, the key includes the path, so moving the folder starts a new memory.

## Rollout file

An optional `rollout.json` in the data folder limits the session hook to some projects
(`server/rollout.ts`):

```json
{ "projectKeys": ["..."], "cwdPrefixes": ["/path/to/projects"] }
```

- Each field is a list of strings, or `null` (or missing) for no limit.
- A cwd matches a prefix when it's equal to it or inside it.
- Without the file, every project gets memory.
- A file that can't be parsed turns the hook off everywhere, rather than on.
- It's read once when the plugin starts. Run `paseo plugin reload project-memory` after a change.

The panel works in every project and shows a notice when the hook skips it.
