import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { ProjectRef } from "./store";

type PaseoApi = PluginHandlerContext["paseo"];

const PROJECT_LIST_TTL_MS = 30_000;

interface WorkspaceInfo {
  projectId: string;
  name: string;
  rootPath: string;
}

/** A workspace never moves to another project, so this cache never expires. */
const workspaceCache = new Map<string, WorkspaceInfo>();
let projectKeys: { at: number; keys: Map<string, string>; anyKey: boolean } | null = null;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function workspaceInfo(paseo: PaseoApi, workspaceId: string, timeoutMs: number): Promise<WorkspaceInfo> {
  const cached = workspaceCache.get(workspaceId);
  if (cached) return cached;
  const workspace = await withTimeout(paseo.workspaces.ref(workspaceId).refresh(), timeoutMs, "workspace lookup");
  if (!workspace) throw new Error(`Workspace ${workspaceId} not found`);
  const info = {
    projectId: workspace.projectId,
    name: workspace.projectCustomName || workspace.projectDisplayName,
    rootPath: workspace.projectRootPath,
  };
  workspaceCache.set(workspaceId, info);
  return info;
}

/**
 * Returns the project's key. Falls back to null only on hosts that report no keys at all;
 * a host that has keys but not for this project throws, so memory never forks silently.
 */
async function projectKey(paseo: PaseoApi, projectId: string, timeoutMs: number): Promise<string | null> {
  const fresh = projectKeys && Date.now() - projectKeys.at < PROJECT_LIST_TTL_MS;
  if (!fresh || !projectKeys!.keys.has(projectId)) {
    const { projects } = await withTimeout(paseo.projects.list(), timeoutMs, "project list");
    const keys = new Map<string, string>();
    for (const project of projects) {
      if (project.projectKey) keys.set(project.projectId, project.projectKey);
    }
    projectKeys = { at: Date.now(), keys, anyKey: keys.size > 0 };
  }
  const key = projectKeys!.keys.get(projectId);
  if (key) return key;
  if (projectKeys!.anyKey) throw new Error(`Project ${projectId} has no projectKey in the project list`);
  return null;
}

/**
 * Maps a workspace to its project memory identity. The key is Paseo's projectKey, which
 * stays the same when a project is re-added and is shared by every clone of a git remote.
 * Hosts that don't report one fall back to the project root path.
 */
export async function resolveProject(
  paseo: PaseoApi,
  workspaceId: string,
  timeoutMs = 5_000,
): Promise<ProjectRef> {
  const info = await workspaceInfo(paseo, workspaceId, timeoutMs);
  const key = (await projectKey(paseo, info.projectId, timeoutMs)) ?? `path:${info.rootPath}`;
  return { key, name: info.name };
}
