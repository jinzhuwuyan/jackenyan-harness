import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  deleteEntryRpc,
  getMemoryRpc,
  openFolderRpc,
  stillTrueRpc,
  undoChangeRpc,
  updateDecisionRpc,
  updateMemoryRpc,
  watchMemorySubscription,
} from "./shared/memory";
import { memorySettings } from "./shared/settings";
import {
  handleDelete,
  handleGet,
  handleOpenFolder,
  handleStillTrue,
  handleUndo,
  handleUpdateDecision,
  handleUpdateMemory,
  handleWatch,
} from "./server/handlers";
import { registerSessionHook } from "./server/hook";
import { registerIdleRefresh } from "./server/refresh";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(memorySettings);
  server.handle(getMemoryRpc, handleGet);
  server.handle(updateMemoryRpc, handleUpdateMemory);
  server.handle(updateDecisionRpc, handleUpdateDecision);
  server.handle(deleteEntryRpc, handleDelete);
  server.handle(stillTrueRpc, handleStillTrue);
  server.handle(undoChangeRpc, handleUndo);
  server.handle(openFolderRpc, handleOpenFolder);
  server.handle(watchMemorySubscription, handleWatch);
  const removeHook = registerSessionHook(server, settings);
  const removeRefresh = registerIdleRefresh(server, settings);
  return () => {
    removeRefresh();
    removeHook();
  };
}
