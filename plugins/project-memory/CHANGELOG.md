# Changelog

## 1.2.2

- The listing page now says that agents create `AGENTS.md` (and a `CLAUDE.md` that imports it) when a project has none, and documents the optional `rollout.json`.

## 1.2.1

- Clearer public texts: README, listing page, design doc and the settings screen. Fixed two wrong statements: hidden top-level agents can save (only subagents are read-only), and the block's usage text has four lines.
- New settings screenshot.

## 1.2.0

- Agents that Paseo hides from the UI (background agents) now get project memory, the tools and the Claude Code memory switch. Before, they got nothing, although many of them are subagents doing real work. A new setting, on by default, turns this off.
- The save policy has its own line in the always-loaded block, so agents spot it at once.
- Tested on Claude Code, Codex, Pi and GitHub Copilot (ACP). See "Tested with" in the README.

## 1.1.0

- Less repetition in the always-loaded block. Status notes shown in full aren't repeated in the index, and start with their description. The usage text is down to three lines, with one line that says what the save policy means. The full save policy moved to the start of the `project_memory_save` description (and stays at the end of a plain `project_memory_read`).
- Entries with a body or details are marked "(+ details)" in the block.
- Older decisions get up to 15 title-only lines (about 1.5 KB). The size in the panel and in save results counts them, but they never make a save fail. A status body cut in the block ends with "(cut, read it for the rest)".
- When hand edits push the block over budget, the oldest content goes first: decision title lines, then whys, then the oldest index lines of any type. Adding a first body or details doesn't count as growth for the "Memory is full" check.
- `[[id]]` links: reading an entry lists its links and backlinks. Only memory and decision ids count as links. Saves that set a body or details warn about links to missing entries, and removes name entries that still link.
- Save hints for descriptions that read like a topic label, an unchanged description after a body change, and bodies short enough to fit in the description. They never block a save.
- Context notes and gotchas not updated for 90 days get "(not confirmed since <month>)" on their index line and show up in the panel's Review list, with Still true and Delete.

## 1.0.0

First stable version.

- Claude agents that get project memory have Claude Code's own auto-memory turned off, so a project keeps one memory that every provider sees. A setting (on by default) controls it.
- Tested with Claude Code, Codex, Pi and GitHub Copilot (ACP). See "Tested with" in the README.
- README, MIT license and a test suite (`npm test`).

## 0.2.0

Memory now works like a main summary plus small topic notes. Not compatible with 0.1: memory starts empty, and 0.1 files are left as they were.

- Rules moved out: agents add them to the project's AGENTS.md instead.
- Memories: small notes typed as context, status or gotcha, one Markdown file each, with links between them.
- Decisions can carry details that agents read when they need them.
- The always-loaded part is up to 3 status notes in full, an index of all memories and the newest decisions with their reasons, within 12 KB.
- Status memories not updated for 7 days are marked "not confirmed" but still shown in full. After 30 days they're stale and only listed in the index. "Still true" in the panel keeps them current.
- Similar entries are caught before saving.
- Save policy setting: careful (default) or liberal.
- Agents can correct a decision with `updates`, and imports can keep original dates with `date`.
- Agents are told never to save secrets, and to give memories short titles (the title becomes the id).
- Agents write decisions to the project's own decision records when it has them, and save here only what has no other place.

## 0.1.0

First version.

- Rules and decisions per project, stored as one Markdown file on the daemon machine.
- The memory is added to every agent's system prompt when its session opens, with read, save and remove tools.
- Each save shows up in the agent's chat with Undo and Edit.
- Project memory panel with edit, delete, recent changes and a rule budget.
- Optional setting to refresh open agents when the memory changes (off by default).
