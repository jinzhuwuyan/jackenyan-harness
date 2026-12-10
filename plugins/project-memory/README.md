# Project memory for Paseo

A [Paseo](https://paseo.sh) plugin that gives every coding agent in a project the same small shared memory: decisions with their reasons, and short notes about context, unfinished work and gotchas. The memory goes into each agent's system prompt when its session opens, and agents read and save it with three tools. It works the same for Claude, Codex and Pi agents.

[OVERVIEW.md](OVERVIEW.md) covers what agents see and the limits. [DESIGN.md](DESIGN.md) explains how it works inside.

## Requirements

- Paseo 0.17.4 or newer, with plugins enabled (Settings → Plugins).
- Codex 0.121 or newer for Codex agents (see [Tested with](#tested-with)).

## Install

```sh
paseo plugin install github:wlecki/paseo-project-memory
```

Add `--ref <tag or commit>` to install a specific version. The plugin id is `project-memory`.

## Where data is stored

One folder per project on the daemon machine, in `plugin-data/project-memory/` inside the Paseo home (`~/.paseo` unless `PASEO_HOME` is set):

```
<project>/
  decisions.md          all decisions
  memories/<id>.md      one file per memory
  changes.json          the last 50 changes, for Undo
```

The plugin never writes to your repository itself. If a project has no `AGENTS.md`, agents are told to create one (plus a `CLAUDE.md` that imports it for Claude Code), and that shows up like any other file change. The memory files are plain Markdown, so you can edit them by hand. The Project memory panel has an "Open folder" button (not on Windows).

## Settings

Settings → Project memory:

- **Save policy.** `Careful` (default): agents save decisions you settle, facts they verified, the state of work they stop halfway, and gotchas they actually hit. `Liberal`: agents save anything they think is useful for future agents.
- **Turn off Claude Code's own memory.** On by default. See below.
- **Give memory to background agents.** On by default. Paseo hides some agents from the UI, for example subagents started by another agent. Many of them do real work, so they get project memory too (subagents among them can only read it). Turn it off to keep short helper tasks lean.
- **Refresh open agents when memory changes.** Off by default. When it's on, idle agents are reopened after a change, so they get the new memory right away. A reopen reloads the chat from the provider's history, which removes plugin rows (including the Undo rows), and it can stop background work the provider doesn't report to Paseo, like Claude Code subagents. With it off, agents get changes at their next session start.

## Claude Code's own memory

Claude Code has its own auto-memory, separate from this plugin. With both on, a Claude agent may save "remember this" to Claude Code's memory instead of the project memory. That copy is Claude-only, so Codex and Pi agents never see it.

To keep one memory per project, the plugin starts Claude agents that get project memory with `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`. This only affects Claude agents started by Paseo in projects where project memory is on. Claude Code you run yourself in a terminal keeps its own memory.

To let Claude agents keep Claude Code's memory as well, switch off "Turn off Claude Code's own memory" in Settings → Project memory. It applies at each agent's next session start.

## Tested with

Version 1.2.0 was checked on Paseo 0.18.1 with one top-level agent per harness in a real project. Each agent reported its save policy, then saved a memory and removed it again.

| Harness | Memory in the system prompt | Save policy seen | Save and remove |
|---|---|---|---|
| Claude Code 2.1.332 | yes | yes, in the prompt and the save tool | yes |
| Codex 0.172.0 | yes | yes, in the prompt and the save tool | yes |
| Pi 1.7.0 | yes | yes, in the prompt and the save tool | yes |
| GitHub Copilot CLI 1.0.117 (ACP) | no | yes, in the save tool | yes |

Also checked:

- Agents hidden from the UI (background agents) get the memory too. A hidden Claude subagent started with Claude Code's own memory turned off.
- The four agents ran at the same time. When one saved a memory that another had just saved, the duplicate check caught it, and same-titled entries got their own ids.

Paseo's ACP adapter doesn't pass system instructions to ACP providers, so ACP agents like Copilot get only the tools. The save tool's description starts with the save policy, so they still save the right things. The read tool tells them to call it before they start work. They only see the memory if they do.

Codex needs version 0.121 or newer for the memory in the prompt.

## Limit it to some projects

To try the plugin in a few projects first, create `rollout.json` in the data folder (`plugin-data/project-memory/rollout.json`):

```json
{
  "projectKeys": ["<project key>"],
  "cwdPrefixes": ["/path/to/projects"]
}
```

Each field is a list, or `null` for no limit. An agent gets memory only when its project key is listed and its working folder is one of the prefixes or inside one. Without the file, every project gets memory. If the file can't be parsed, no project gets memory. The file is read when the plugin starts, so run `paseo plugin reload project-memory` after you change it. The panel still works in projects that are left out.

## Development

```sh
npm install
npm run typecheck   # client and server configs
npm test            # all test suites, needs bun
```

Tests use a temporary Paseo home, so they don't touch your real data.

To run a local checkout, install it by path on the daemon machine and reload after each change:

```sh
paseo plugin install /path/to/paseo-project-memory
paseo plugin reload project-memory
```

## License

MIT, see [LICENSE](LICENSE).
