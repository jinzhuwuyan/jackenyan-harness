import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AutoApproveToggle } from "./client/auto-approve";
import { EnableOrchestrator } from "./client/enable";
import { SteerTimelineCard, UniversalSteerPill } from "./client/steer-pill";
import {
  cleanFinishedWorkersRpc,
  hasNativeSteer,
  pushSteerRpc,
  renameTruncatedAgentsRpc,
  STEER_CARD_KIND,
  STEER_CARD_VERSION,
  SteerTimelineDataSchema,
} from "./shared/steer";

const BYPASS_HOOK_MODES = new Set(["full-access", "yolo", "bypassPermissions", "fullAccess"]);

export default function contribute(client: PluginClientContext) {
  client.addComposerItem({ id: "always-orchestrate", Component: EnableOrchestrator });
  client.addComposerItem({ id: "auto-approve", Component: AutoApproveToggle });
  client.addComposerPillItem({ id: "universal-steer", title: "Steer", Component: UniversalSteerPill });
  client.addTimelineRenderer({
    kind: STEER_CARD_KIND,
    version: STEER_CARD_VERSION,
    schema: SteerTimelineDataSchema,
    Component: SteerTimelineCard,
  });
  client.addCommandCenterItem({
    id: "clean-finished-workers",
    title: "一键归档已完成的子 Agent 窗口",
    icon: "Archive",
    context: "global",
    async onSelect({ rpc }) {
      await rpc(cleanFinishedWorkersRpc, {});
    },
  });
  client.addCommandCenterItem({
    id: "rename-truncated-agents",
    title: "智能重命名截断的会话标题",
    icon: "Sparkles",
    context: "global",
    async onSelect({ rpc }) {
      await rpc(renameTruncatedAgentsRpc, {});
    },
  });
  client.addSlashCommand({
    name: "steer",
    description: "回合内实时注入纠偏指令（任意 Provider 通用，显示在聊天时间线）",
    argumentHint: "<纠偏内容>",
    context: "agent",
    async onSubmit({ agent, args, rpc, composers }) {
      const message = args.trim();
      if (!message) return;
      const comp = composers({ agentId: agent.id })[0];
      if (comp && !hasNativeSteer(comp.agent.provider)) {
        if (comp.agent.mode && BYPASS_HOOK_MODES.has(comp.agent.mode)) {
          await comp.setMode("default").catch(() => undefined);
        }
        if (comp.agent.options?.auto_accept === true) {
          await comp.setOptions({ auto_accept: false }).catch(() => undefined);
        }
      }
      await rpc(pushSteerRpc, { agentId: agent.id, message });
    },
  });
  return () => {};
}
