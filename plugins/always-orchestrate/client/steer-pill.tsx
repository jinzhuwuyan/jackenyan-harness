import {
  type PluginComposer,
  type PluginComposerPillItemProps,
  type PluginComposerPillPopoverProps,
  type PluginTimelineItemProps,
  useAgent,
  useComposers,
  useRpc,
  useSubscription,
} from "@getpaseo/plugin/client";
import { ComposerPill, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  cancelWorkerUiRpc,
  clearSteerRpc,
  hasNativeSteer,
  pushSteerRpc,
  steerWorkerUiRpc,
  watchSteersSub,
  type ActiveWorkerItem,
  type SteerItem,
  type SteerStatus,
  type SteerTimelineData,
} from "../shared/steer";

const BYPASS_HOOK_MODES = new Set(["full-access", "yolo", "bypassPermissions", "fullAccess"]);

/**
 * For non-native (ACP) providers, ensures tool calls pass through Paseo's permission hook.
 * Native steer providers (`opencode`, `pi`, `claude`, `codex`) steer directly via `steerActiveTurn` without touching modes.
 */
async function ensureHookSteerable(composer: PluginComposer | undefined): Promise<void> {
  if (!composer || hasNativeSteer(composer.agent.provider)) return;
  const mode = composer.agent.mode;
  if (mode && BYPASS_HOOK_MODES.has(mode)) {
    await composer.setMode("default").catch(() => undefined);
  }
  if (composer.agent.options?.auto_accept === true) {
    await composer.setOptions({ auto_accept: false }).catch(() => undefined);
  }
}

function statusBadge(status: SteerStatus): { label: string; tone: "accent" | "success" | "muted" } {
  switch (status) {
    case "steered_natively":
      return { label: "Steer · 已原生无损注入", tone: "success" };
    case "injected":
      return { label: "Steer · 已回合内注入", tone: "success" };
    case "delivered":
      return { label: "Steer · 已自动衔接", tone: "success" };
    case "withdrawn":
      return { label: "Steer · 已撤回", tone: "muted" };
    case "cancelled":
      return { label: "Steer · 回合已取消", tone: "muted" };
    default:
      return { label: "Steer · 下一工具边界注入中", tone: "accent" };
  }
}

export function SteerTimelineCard({ item, theme }: PluginTimelineItemProps<SteerTimelineData>) {
  const badge = statusBadge(item.data.status);
  const badgeColor =
    badge.tone === "success"
      ? theme.colors.statusSuccess
      : badge.tone === "accent"
        ? theme.colors.accent
        : theme.colors.foregroundMuted;

  return (
    <View style={{ alignItems: "flex-end", paddingVertical: 4 }}>
      <View
        style={{
          maxWidth: "85%",
          paddingHorizontal: 12,
          paddingVertical: 8,
          borderRadius: 12,
          backgroundColor: theme.colors.surface1,
          borderColor: badgeColor,
          borderWidth: 1,
          gap: 4,
        }}
      >
        <Text style={{ color: badgeColor, fontSize: 11, fontWeight: "600" }}>{badge.label}</Text>
        <Text style={{ color: theme.colors.foreground, fontSize: 13 }}>{item.data.message}</Text>
      </View>
    </View>
  );
}

function SteerPopover({ agentId, theme, close }: PluginComposerPillPopoverProps) {
  const [draft, setDraft] = useState("");
  const [targetId, setTargetId] = useState<string>("main");
  const [items, setItems] = useState<SteerItem[]>([]);
  const [workers, setWorkers] = useState<ActiveWorkerItem[]>([]);
  const [submitting, setSubmitting] = useState(false);

  const composers = useComposers({ agentId });
  const pushSteer = useRpc(pushSteerRpc);
  const clearSteer = useRpc(clearSteerRpc);
  const steerWorker = useRpc(steerWorkerUiRpc);
  const cancelWorker = useRpc(cancelWorkerUiRpc);
  const toast = useToast();

  useSubscription(watchSteersSub, { agentId }, (event) => {
    setItems(event.items);
    setWorkers(event.workers);
  });

  const runningWorkers = workers.filter((w) => w.state === "running");

  const handleSend = async () => {
    const text = draft.trim();
    if (!text || submitting) return;
    setSubmitting(true);
    try {
      if (targetId === "main") {
        await ensureHookSteerable(composers[0]);
        const res = await pushSteer({ agentId, message: text });
        setDraft("");
        toast.show(
          res.mode === "sent_immediately"
            ? "会话空闲，已直接发送"
            : res.mode === "steered_natively"
              ? "已通过原生 Steer 无损注入当前回合"
              : "Steer 已写入聊天并挂载，将在下一次工具调用当场注入",
        );
        if (res.mode === "sent_immediately" || res.mode === "steered_natively") close();
      } else {
        await steerWorker({ leadId: agentId, workerId: targetId, message: text, mode: "queue" });
        setDraft("");
        toast.show("已向该并行子 Agent 注入 Steer");
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <View style={{ flex: 1, minHeight: 0, padding: 14, gap: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600" }}>
          全局 Steer & 并行子 Agent 控制
        </Text>
        {items.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => void clearSteer({ agentId })}
            style={{ paddingHorizontal: 8, paddingVertical: 4 }}
          >
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>撤回待注入</Text>
          </Pressable>
        ) : null}
      </View>

      {runningWorkers.length > 0 ? (
        <View style={{ gap: 6 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
            选择 Steer 目标（主窗口或独立上下文并行子 Agent）：
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <Pressable
              accessibilityRole="button"
              onPress={() => setTargetId("main")}
              style={{
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 6,
                backgroundColor: targetId === "main" ? theme.colors.accent : theme.colors.surface1,
                borderColor: theme.colors.border,
                borderWidth: 1,
              }}
            >
              <Text
                style={{
                  color: targetId === "main" ? theme.colors.accentForeground : theme.colors.foreground,
                  fontSize: 12,
                }}
              >
                主窗口
              </Text>
            </Pressable>
            {runningWorkers.map((w) => (
              <Pressable
                key={w.agentId}
                accessibilityRole="button"
                onPress={() => setTargetId(w.agentId)}
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: 6,
                  backgroundColor: targetId === w.agentId ? theme.colors.accent : theme.colors.surface1,
                  borderColor: theme.colors.border,
                  borderWidth: 1,
                }}
              >
                <Text
                  style={{
                    color: targetId === w.agentId ? theme.colors.accentForeground : theme.colors.foreground,
                    fontSize: 12,
                  }}
                >
                  {w.taskId} ({w.role})
                </Text>
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}

      <View style={{ gap: 8 }}>
        <TextInput
          value={draft}
          onChangeText={setDraft}
          placeholder={targetId === "main" ? "输入给主窗口的实时纠偏指令..." : "输入给该并行子 Agent 的实时纠偏指令..."}
          placeholderTextColor={theme.colors.foregroundMuted}
          multiline
          style={{
            color: theme.colors.foreground,
            backgroundColor: theme.colors.surface1,
            borderColor: theme.colors.border,
            borderWidth: 1,
            borderRadius: 8,
            padding: 10,
            minHeight: 60,
            fontSize: 13,
          }}
        />
        <Pressable
          accessibilityRole="button"
          disabled={submitting || draft.trim().length === 0}
          onPress={() => void handleSend()}
          style={{
            backgroundColor: theme.colors.accent,
            opacity: submitting || draft.trim().length === 0 ? 0.5 : 1,
            borderRadius: 8,
            paddingVertical: 8,
            alignItems: "center",
          }}
        >
          <Text style={{ color: theme.colors.accentForeground, fontSize: 13, fontWeight: "600" }}>
            {submitting ? "注入中..." : "立即 Steer（不打断）"}
          </Text>
        </Pressable>
      </View>

      {runningWorkers.length > 0 || items.length > 0 ? (
        <ScrollView style={{ flex: 1, maxHeight: 180 }}>
          <View style={{ gap: 6 }}>
            {runningWorkers.map((w) => (
              <View
                key={w.agentId}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: 8,
                  borderRadius: 8,
                  backgroundColor: theme.colors.surface1,
                  borderColor: theme.colors.border,
                  borderWidth: 1,
                }}
              >
                <Text style={{ color: theme.colors.foreground, fontSize: 12, flex: 1 }}>
                  [并行 {w.role}] {w.taskId}: {w.title}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => void cancelWorker({ workerId: w.agentId })}
                  style={{ paddingHorizontal: 6, paddingVertical: 2 }}
                >
                  <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>停止该路</Text>
                </Pressable>
              </View>
            ))}
            {items.map((item) => (
              <View
                key={item.id}
                style={{
                  flexDirection: "row",
                  alignItems: "flex-start",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: 8,
                  borderRadius: 8,
                  backgroundColor: theme.colors.surface1,
                  borderColor: theme.colors.border,
                  borderWidth: 1,
                }}
              >
                <Text style={{ color: theme.colors.foreground, fontSize: 12, flex: 1 }}>{item.message}</Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => void clearSteer({ agentId, id: item.id })}
                  style={{ paddingHorizontal: 4 }}
                >
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>撤回</Text>
                </Pressable>
              </View>
            ))}
          </View>
        </ScrollView>
      ) : null}
    </View>
  );
}

export function UniversalSteerPill({ agentId, openPopover }: PluginComposerPillItemProps) {
  const [pendingCount, setPendingCount] = useState(0);
  const [runningWorkerCount, setRunningWorkerCount] = useState(0);
  const status = useAgent(agentId, (agent) => agent.status);
  const composers = useComposers({ agentId });
  const pushSteer = useRpc(pushSteerRpc);
  const toast = useToast();

  useSubscription(watchSteersSub, { agentId }, (event) => {
    setPendingCount(event.items.length);
    setRunningWorkerCount(event.workers.filter((w) => w.state === "running").length);
  });

  const activeComposer = composers[0];
  const draft = activeComposer?.prompt.trim() ?? "";

  // Proactively drop legacy ACP conversations out of `full-access` while idle (when ACP permits mode changes),
  // avoiding `Finish or stop the current turn before switching to or from Full access` mid-turn!
  useEffect(() => {
    if (status !== "idle" || !activeComposer) return;
    if (hasNativeSteer(activeComposer.agent.provider)) return;
    const mode = activeComposer.agent.mode;
    if ((mode && BYPASS_HOOK_MODES.has(mode)) || activeComposer.agent.options?.auto_accept === true) {
      void ensureHookSteerable(activeComposer);
    }
  }, [status, activeComposer]);

  if (status !== "running" && pendingCount === 0 && runningWorkerCount === 0) return null;

  if (status === "running" && draft.length > 0 && activeComposer) {
    return (
      <ComposerPill
        icon="Navigation"
        label="Steer 发送（回合内注入）"
        onPress={async () => {
          try {
            await ensureHookSteerable(activeComposer);
            const res = await pushSteer({ agentId, message: draft });
            activeComposer.setPrompt("");
            toast.show(
              res.mode === "sent_immediately"
                ? "会话空闲，已直接发送"
                : res.mode === "steered_natively"
                  ? "已通过原生 Steer 无损注入当前回合"
                  : "Steer 已写入聊天，将在下一次工具调用当场回合内注入",
            );
          } catch (error) {
            toast.error(error instanceof Error ? error.message : String(error));
          }
        }}
      />
    );
  }

  const parts: string[] = ["Steer"];
  if (pendingCount > 0) parts.push(`注入中 ${pendingCount}`);
  if (runningWorkerCount > 0) parts.push(`并行 ${runningWorkerCount}`);

  return <ComposerPill icon="Navigation" label={parts.join(" · ")} onPress={() => openPopover(SteerPopover)} />;
}
