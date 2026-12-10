import type { PluginSettings } from "@getpaseo/plugin/server";
import { memorySettings, type SavePolicy } from "../shared/settings";

export type MemorySettingsHandle = PluginSettings<typeof memorySettings.schema>;

/** A session open waits on this, so a slow settings read falls back to careful. */
const READ_TIMEOUT_MS = 2_000;

export interface HookSettings {
  savePolicy: SavePolicy;
  turnOffClaudeMemory: boolean;
  backgroundAgents: boolean;
}

const HOOK_DEFAULTS: HookSettings = { savePolicy: "careful", turnOffClaudeMemory: true, backgroundAgents: true };

/** What the session hook needs, or the defaults when the settings can't be read in time. */
export async function readHookSettings(settings: MemorySettingsHandle): Promise<HookSettings> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), READ_TIMEOUT_MS);
    });
    const state = await Promise.race([settings.read(), timeout]);
    if (state === null) console.error("[project-memory] settings read timed out, using the defaults");
    if (state?.status !== "ready") return HOOK_DEFAULTS;
    // Settings saved before this option existed have no value for it; treat that as on.
    return {
      savePolicy: state.values.savePolicy,
      turnOffClaudeMemory: state.values.turnOffClaudeMemory !== false,
      backgroundAgents: state.values.backgroundAgents !== false,
    };
  } catch (error) {
    console.error("[project-memory] settings read failed, using the defaults", error);
    return HOOK_DEFAULTS;
  } finally {
    clearTimeout(timer);
  }
}

/** The save policy, or careful when the settings can't be read in time. */
export async function readSavePolicy(settings: MemorySettingsHandle): Promise<SavePolicy> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), READ_TIMEOUT_MS);
    });
    const state = await Promise.race([settings.read(), timeout]);
    if (state === null) console.error("[project-memory] settings read timed out, using the careful save policy");
    return state?.status === "ready" ? state.values.savePolicy : "careful";
  } catch (error) {
    console.error("[project-memory] settings read failed, using the careful save policy", error);
    return "careful";
  } finally {
    clearTimeout(timer);
  }
}
