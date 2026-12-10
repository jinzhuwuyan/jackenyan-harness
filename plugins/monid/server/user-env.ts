import { execFile } from "node:child_process";
import type { MonidKeySource } from "../shared/contracts";

export interface ResolvedMonidApiKey {
  apiKey: string | undefined;
  keySource: MonidKeySource;
  maskedKey: string;
}

export function maskApiKey(rawKey: string): string {
  const key = rawKey.trim();
  if (!key) return "";
  if (key.startsWith("monid_") && key.length > 10) {
    return `monid_...${key.slice(-4)}`;
  }
  if (key.length > 8) {
    return `${key.slice(0, 4)}...${key.slice(-4)}`;
  }
  return "****";
}

export function readUserEnv(name: string): Promise<string | undefined> {
  const fromProcess = process.env[name]?.trim();
  if (fromProcess) return Promise.resolve(fromProcess);
  if (process.platform !== "win32") return Promise.resolve(undefined);
  return new Promise((resolve) => {
    execFile(
      "reg",
      ["query", "HKCU\\Environment", "/v", name],
      { encoding: "utf8", windowsHide: true, timeout: 5000 },
      (error, stdout) => {
        if (error) {
          resolve(undefined);
          return;
        }
        const line = stdout.split(/\r?\n/).find((row) => row.includes(name));
        const match = line?.match(/REG_\w+\s+(.*)$/);
        const value = match?.[1]?.trim();
        resolve(value || undefined);
      },
    );
  });
}

export async function resolveMonidApiKey(apiKeyOverride?: string): Promise<ResolvedMonidApiKey> {
  const fromSettings = apiKeyOverride?.trim();
  if (fromSettings) {
    return {
      apiKey: fromSettings,
      keySource: "settings",
      maskedKey: maskApiKey(fromSettings),
    };
  }
  const fromEnv = await readUserEnv("MONID_API_KEY");
  if (fromEnv) {
    return {
      apiKey: fromEnv,
      keySource: "env",
      maskedKey: maskApiKey(fromEnv),
    };
  }
  return {
    apiKey: undefined,
    keySource: "none",
    maskedKey: "",
  };
}
