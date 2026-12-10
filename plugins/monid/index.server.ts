import type { PluginServerContext } from "@getpaseo/plugin/server";
import { monidSettings, monidStatusRpc } from "./shared/contracts";
import { checkMonidStatus } from "./server/client";
import { createMonidTools, readMonidConfig } from "./server/tools";

const MONID_SYSTEM_PROMPT =
  "Monid Social & Data API tools (monid_social, monid_discover, monid_inspect, monid_run, monid_wallet) are available. For Reddit, TikTok, or YouTube data ($0.00 Free Social API), call monid_social (use action='inspect' first if unsure of input schema, then action='run').";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(monidSettings);
  const monidTools = createMonidTools(settings);

  server.handle(monidStatusRpc, async () => {
    const cfg = await readMonidConfig(settings);
    return checkMonidStatus(cfg);
  });

  server.addHook("agent.open.before", async ({ request }) => {
    const cfg = await readMonidConfig(settings);
    if (!cfg.enabled) return undefined;
    if (request.background && !cfg.backgroundAgents) return undefined;

    return {
      ...request,
      tools: [...(request.tools ?? []), ...monidTools],
      appendSystemPrompt: [...(request.appendSystemPrompt ?? []), MONID_SYSTEM_PROMPT],
    };
  });

  return () => {};
}
