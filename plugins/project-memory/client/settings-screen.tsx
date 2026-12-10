import { type PluginSurfaceProps, useSettings } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useMemo } from "react";
import { Pressable, Text, View } from "react-native";
import { type SavePolicy, memorySettings } from "../shared/settings";

const POLICIES: readonly { value: SavePolicy; label: string; hint: string }[] = [
  {
    value: "careful",
    label: "Careful",
    hint: "Agents save decisions you settle, facts they verified, the state of work they stop halfway, and gotchas they actually hit.",
  },
  {
    value: "liberal",
    label: "Liberal",
    hint: "Agents save anything they judge useful for future agents in this project. More memories, more to tidy.",
  },
];

const PROS = [
  "Agents see new decisions and memories right away, not only after their next session start.",
  "Helps when memory changes often and agents stay open for hours.",
];

const CONS = [
  "A reopen reloads the chat from the provider's history, so plugin rows in it are removed, including the memory Undo rows.",
  "It can stop background work that the provider doesn't report to Paseo, for example Claude Code subagents or scheduled wakeups.",
  "The first turn after a reopen runs without the prompt cache, so it costs more on long chats.",
];

const SCOPE =
  "Only idle agents you talk to directly are reopened, and only when Paseo reports no background work for them. Subagents, background agents and agents whose provider ignores added system instructions are skipped. With this off, agents get changes at their next session start, and the read tool always returns the current memory.";

export function SettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(memorySettings);
  const styles = useMemo(
    () => ({
      screen: { flex: 1, padding: layout.compact ? 16 : 24, gap: 16, backgroundColor: theme.colors.surface0 },
      scroll: { flex: 1, backgroundColor: theme.colors.surface0 },
      scrollContent: { padding: layout.compact ? 16 : 24, gap: 16 },
      row: { flexDirection: "row" as const, alignItems: "center" as const, gap: 16 },
      body: { flex: 1, gap: 4 },
      title: { color: theme.colors.foreground, fontSize: 14, fontWeight: "600" as const },
      hint: { color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 19 },
      help: {
        gap: 12,
        padding: layout.compact ? 12 : 16,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      },
      group: { gap: 4 },
      groupTitle: { color: theme.colors.foreground, fontSize: 13, fontWeight: "600" as const },
      item: { flexDirection: "row" as const, gap: 8 },
      bullet: { color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 19 },
      itemText: { flex: 1, color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 19 },
      error: { color: theme.colors.statusDanger, fontSize: 13 },
      track: { width: 44, height: 26, borderRadius: 13, padding: 3, justifyContent: "center" as const },
      knob: { width: 20, height: 20, borderRadius: 10, backgroundColor: theme.colors.surface0 },
      section: { gap: 8 },
      option: {
        flexDirection: "row" as const,
        alignItems: "flex-start" as const,
        gap: 10,
        padding: layout.compact ? 12 : 10,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      },
      optionOn: { borderColor: theme.colors.accent },
      radio: {
        width: 16,
        height: 16,
        borderRadius: 8,
        borderWidth: 2,
        borderColor: theme.colors.foregroundMuted,
        alignItems: "center" as const,
        justifyContent: "center" as const,
        marginTop: 2,
      },
      radioOn: { borderColor: theme.colors.accent },
      radioDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: theme.colors.accent },
    }),
    [theme, layout.compact],
  );

  if (settings.status === "loading") return <View style={styles.screen} />;
  if (settings.status !== "ready") {
    return (
      <View style={styles.screen}>
        <Text style={styles.error}>Settings unavailable: {settings.error}</Text>
      </View>
    );
  }

  const on = settings.values.autoRefresh;
  const policy = settings.values.savePolicy;
  const choose = (savePolicy: SavePolicy) => {
    if (savePolicy !== policy) void settings.save({ ...settings.values, savePolicy }, settings.revision);
  };
  const toggle = () => void settings.save({ ...settings.values, autoRefresh: !on }, settings.revision);
  const claudeOff = settings.values.turnOffClaudeMemory;
  const toggleClaude = () =>
    void settings.save({ ...settings.values, turnOffClaudeMemory: !claudeOff }, settings.revision);
  const backgroundOn = settings.values.backgroundAgents;
  const toggleBackground = () =>
    void settings.save({ ...settings.values, backgroundAgents: !backgroundOn }, settings.revision);
  const trackStyle = (value: boolean) => [
    styles.track,
    { backgroundColor: value ? theme.colors.accent : theme.colors.border, alignItems: value ? ("flex-end" as const) : ("flex-start" as const) },
  ];
  const list = (items: string[]) =>
    items.map((item) => (
      <View key={item} style={styles.item}>
        <Text style={styles.bullet}>•</Text>
        <Text style={styles.itemText}>{item}</Text>
      </View>
    ));

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
      <View style={styles.section} accessibilityRole="radiogroup">
        <View style={styles.body}>
          <Text style={styles.title}>Save policy</Text>
          <Text style={styles.hint}>What agents save to project memory on their own.</Text>
        </View>
        {POLICIES.map((option) => {
          const selected = option.value === policy;
          return (
            <Pressable
              key={option.value}
              hitSlop={4}
              accessibilityRole="radio"
              accessibilityLabel={`${option.label} save policy`}
              accessibilityHint={option.hint}
              accessibilityState={{ checked: selected, disabled: settings.saving }}
              disabled={settings.saving}
              onPress={() => choose(option.value)}
              style={[styles.option, selected ? styles.optionOn : null]}
            >
              <View style={[styles.radio, selected ? styles.radioOn : null]}>
                {selected ? <View style={styles.radioDot} /> : null}
              </View>
              <View style={styles.body}>
                <Text style={styles.title}>
                  {option.label}
                  {option.value === "careful" ? <Text style={styles.hint}> (default)</Text> : null}
                </Text>
                <Text style={styles.hint}>{option.hint}</Text>
              </View>
            </Pressable>
          );
        })}
      </View>
      <View style={styles.row}>
        <View style={styles.body}>
          <Text style={styles.title}>Give memory to background agents</Text>
          <Text style={styles.hint}>
            On by default. Paseo hides some agents from the UI, for example subagents started by
            another agent. Many of them do real work, so they get project memory too (subagents
            can only read it). Turn off to keep short helper tasks lean. Applies at each agent's
            next session start.
          </Text>
        </View>
        <Pressable
          hitSlop={8}
          accessibilityRole="switch"
          accessibilityState={{ checked: backgroundOn, disabled: settings.saving }}
          accessibilityLabel="Give memory to background agents"
          disabled={settings.saving}
          onPress={toggleBackground}
          style={trackStyle(backgroundOn)}
        >
          <View style={styles.knob} />
        </Pressable>
      </View>
      <View style={styles.row}>
        <View style={styles.body}>
          <Text style={styles.title}>Turn off Claude Code's own memory</Text>
          <Text style={styles.hint}>
            On by default. Claude agents that get project memory don't also save to Claude Code's
            auto-memory, so the project keeps one memory that every provider sees. Claude Code you
            run outside Paseo isn't affected. Applies at each agent's next session start.
          </Text>
        </View>
        <Pressable
          hitSlop={8}
          accessibilityRole="switch"
          accessibilityState={{ checked: claudeOff, disabled: settings.saving }}
          accessibilityLabel="Turn off Claude Code's own memory"
          disabled={settings.saving}
          onPress={toggleClaude}
          style={trackStyle(claudeOff)}
        >
          <View style={styles.knob} />
        </Pressable>
      </View>
      <View style={styles.row}>
        <View style={styles.body}>
          <Text style={styles.title}>Refresh open agents when memory changes</Text>
          <Text style={styles.hint}>
            Off by default. When memory changes, idle agents are reopened a few seconds later so their prompt has the latest memory.
          </Text>
        </View>
        <Pressable
          hitSlop={8}
          accessibilityRole="switch"
          accessibilityState={{ checked: on, disabled: settings.saving }}
          accessibilityLabel="Refresh open agents when memory changes"
          disabled={settings.saving}
          onPress={toggle}
          style={[
            styles.track,
            { backgroundColor: on ? theme.colors.accent : theme.colors.border, alignItems: on ? "flex-end" : "flex-start" },
          ]}
        >
          <View style={styles.knob} />
        </Pressable>
      </View>
      <View style={styles.help}>
        <View style={styles.group}>
          <Text style={styles.groupTitle}>Pros</Text>
          {list(PROS)}
        </View>
        <View style={styles.group}>
          <Text style={styles.groupTitle}>Cons</Text>
          {list(CONS)}
        </View>
        <Text style={styles.hint}>{SCOPE}</Text>
      </View>
      {settings.saveError ? <Text style={styles.error}>{settings.saveError}</Text> : null}
    </ScrollView>
  );
}
