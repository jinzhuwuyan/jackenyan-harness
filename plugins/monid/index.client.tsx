import type { PluginClientContext } from "@getpaseo/plugin/client";
import { MonidSettingsScreen } from "./client/settings-screen";

export default function contribute(client: PluginClientContext) {
  return client.addSettingsScreen({
    id: "settings",
    title: "Monid API",
    icon: "Globe",
    Component: MonidSettingsScreen,
  });
}
