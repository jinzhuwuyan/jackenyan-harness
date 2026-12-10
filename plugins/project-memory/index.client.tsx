import type { PluginClientContext } from "@getpaseo/plugin/client";
import { ChangeRow } from "./client/change-row";
import { MemoryPanel } from "./client/memory-panel";
import { SettingsScreen } from "./client/settings-screen";
import { TIMELINE_KIND, TIMELINE_VERSION, timelineRowData } from "./shared/memory";

export default function contribute(client: PluginClientContext) {
  client.addWorkspacePanel({
    id: "memory",
    title: "Project memory",
    icon: "BookMarked",
    locations: ["workspace", "explorer"],
    Component: MemoryPanel,
  });
  client.addCommandCenterItem({
    id: "open-project-memory",
    title: "Open project memory",
    icon: "BookMarked",
    context: "workspace",
    onSelect({ openPanel }) {
      openPanel("memory");
    },
  });
  client.addSettingsScreen({
    id: "settings",
    title: "Project memory",
    icon: "BookMarked",
    Component: SettingsScreen,
  });
  client.addTimelineRenderer({
    kind: TIMELINE_KIND,
    version: TIMELINE_VERSION,
    schema: timelineRowData,
    Component: ChangeRow,
  });
  return () => {};
}
