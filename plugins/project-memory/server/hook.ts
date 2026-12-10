import type { PluginServerContext } from "@getpaseo/plugin/server";
import { WORKSPACE_ID_PATTERN } from "../shared/memory";
import { resolveProject } from "./project";
import { buildInjection } from "./prompt";
import { MemoryRefusal, loadDoc } from "./store";
import { makeReadTool, removeMemoryTool, saveToolFor } from "./tools";
import { contentHash, forgetAgent, recordInjection } from "./refresh";
import { cwdAllowed, hookEnabledFor } from "./rollout";
import { readHookSettings, type MemorySettingsHandle } from "./settings";

/** The open waits on this hook (30 s limit), so lookups get a tighter budget. */
const LOOKUP_TIMEOUT_MS = 4_000;
/** Claude Code reads this and leaves its own auto-memory off. */
export const CLAUDE_MEMORY_ENV = "CLAUDE_CODE_DISABLE_AUTO_MEMORY";

/** Whole-hook budget; past it the agent opens without memory. */
const HOOK_TIMEOUT_MS = 10_000;

function timeout(ms: number): Promise<undefined> {
  return new Promise((resolve) => setTimeout(() => resolve(undefined), ms).unref?.());
}

/**
 * Gives interactive workspace agents the project memory block and tools, hidden (background)
 * agents included unless the backgroundAgents setting is off.
 * A throw here would fail the agent open, so any error just skips this plugin's additions.
 */
export function registerSessionHook(server: PluginServerContext, settings: MemorySettingsHandle): () => void {
  const readTool = makeReadTool(settings);
  return server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    try {
      // History opens never run a turn. Background (hidden) agents are handled below, by setting.
      if (request.purpose !== "interactive") return;
      const workspaceId = request.workspaceId;
      if (!workspaceId || !WORKSPACE_ID_PATTERN.test(workspaceId)) return;
      if (!cwdAllowed(request.cwd)) return;
      const additions = (async () => {
        const project = await resolveProject(paseo, workspaceId, LOOKUP_TIMEOUT_MS);
        if (!hookEnabledFor(project.key)) return undefined;
        const [doc, hookSettings] = await Promise.all([
          // A folder too big to load still gets the tools and a short note why it's empty.
          loadDoc(project).catch((error: unknown) => {
            if (error instanceof MemoryRefusal) return error;
            throw error;
          }),
          readHookSettings(settings),
        ]);
        const { turnOffClaudeMemory, savePolicy } = hookSettings;
        if (request.background && !hookSettings.backgroundAgents) return undefined;
        // The save tool's description carries the policy, so it's picked per session open.
        const tools = [readTool, saveToolFor(savePolicy), removeMemoryTool];
        if (doc instanceof MemoryRefusal) {
          return { project, hash: null, turnOffClaudeMemory, tools, block: `Project memory couldn't load: ${doc.message}` };
        }
        const block = buildInjection(doc, savePolicy, new Date());
        return { project, hash: contentHash(doc), turnOffClaudeMemory, tools, block };
      })();
      const result = await Promise.race([additions, timeout(HOOK_TIMEOUT_MS)]);
      if (result === undefined) {
        forgetAgent(request.agentId);
        return;
      }
      const injection = result.block;
      // Hidden agents aren't tracked for idle refresh, so a refresh never reopens an agent you can't see.
      if (result.hash === null || request.background) forgetAgent(request.agentId);
      else recordInjection(paseo, request.agentId, workspaceId, result.project, request.provider, result.hash);
      // One memory per project: Claude agents that get this one don't also keep Claude Code's own.
      const isClaude = request.provider.split("/")[0] === "claude";
      const env = isClaude && result.turnOffClaudeMemory ? { ...request.env, [CLAUDE_MEMORY_ENV]: "1" } : request.env;
      return {
        ...request,
        env,
        tools: [...request.tools, ...result.tools],
        appendSystemPrompt: [...(request.appendSystemPrompt ?? []), injection],
      };
    } catch (error) {
      forgetAgent(request.agentId);
      console.error("[project-memory] session hook skipped", error);
      return;
    }
  });
}
