import { readFileSync, writeFileSync } from "node:fs";
import { checkDataRoot, root } from "./env";
const store = await import(root + "/server/store.ts");
const hook = await import(root + "/server/hook.ts");
const refresh = await import(root + "/server/refresh.ts");
const tools = await import(root + "/server/tools.ts");
const format = await import(root + "/server/format.ts");
checkDataRoot(store.DATA_ROOT);
let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const hooks: Record<string, any> = {};
let autoRefresh = true;
const server = { addHook: (n: string, h: any) => { hooks[n] = h; return () => {}; } };
const settings = { read: async () => ({ status: "ready", revision: "1", values: { autoRefresh, savePolicy: "careful" } }), subscribe: () => () => {} };
// The watcher starts before the project folder exists.
refresh.registerIdleRefresh(server as any, settings as any);
hook.registerSessionHook(server as any, settings as any);
await sleep(200);

const KEY = "host:test-host:/work/paseo";
const CWD = "/work/paseo";
const state: Record<string, any> = {};
const reloads: string[] = [];
const paseo: any = {
  workspaces: { ref: () => ({ refresh: async () => ({ projectId: "p1", projectDisplayName: "Paseo", projectCustomName: null, projectRootPath: CWD }) }) },
  projects: { list: async () => ({ projects: [{ projectId: "p1", projectKey: KEY }] }) },
  agents: { ref: (id: string) => ({
    refresh: async () => ({ agent: { id, ...state[id] } }),
    backgroundWork: { list: async () => Array(state[id]?.bg ?? 0).fill({ id: "shell:1" }) },
    reload: async () => { reloads.push(id); await open(id); return null; },
    timeline: { append: async () => ({ seq: 1, epoch: "e" }) },
  }) },
};
const req = (id: string) => ({ agentId: id, workspaceId: "wks_test", provider: "claude", cwd: CWD, reason: "create", purpose: "interactive", title: id, background: false, labels: {}, metadata: {}, tools: [], env: {}, mcpServers: {} });
const open = (id: string) => hooks["agent.open.before"]({ request: req(id) }, { paseo, signal: new AbortController().signal });
const turnEnd = (id: string, parent: string | null = null) => hooks["agent.turn.after"]({ agent: { id, parentAgentId: parent }, turnId: "x", outcome: { kind: "completed" } }, { paseo });
const idle = { status: "idle", activeTurn: null, pendingPermissions: [], bg: 0 };
const project = { key: KEY, name: "Paseo" };
const user = { agentId: null, agentTitle: null, by: "user" };

// A status memory that will age out; written by hand with a date 6 days ago.
const folder = store.projectFolder(project);
await store.saveMemory(project, user, { title: "Migration status", description: "halfway", type: "status", body: "step 2", force: true });
const f = `${folder}/memories/migration-status.md`;
writeFileSync(f, readFileSync(f, "utf8").replace(/updated: \S+/, `updated: ${format.today(new Date(Date.now() - 6 * 86400000))}`));

state.idleA = { ...idle };
state.writerD = { ...idle, status: "running", activeTurn: { turnId: "t" } };
state.childF = { ...idle };
for (const id of ["idleA", "writerD", "childF"]) await open(id);
await turnEnd("idleA");
await turnEnd("childF", "idleA");
const hashBefore = refresh.sessionHash("idleA");
ok(!!hashBefore, "session recorded");
// Only time passes: hash has no time input, so no reload on the next turn end.
await turnEnd("idleA");
await sleep(3500);
ok(reloads.length === 0, "no reload without a content change");
ok(refresh.contentHash(await store.loadDoc(project)) === hashBefore, "hash unchanged");

// Writer saves through the tool: idle agent reloaded, writer not, child not.
const res = await tools.saveMemoryTool.execute({ kind: "decision", title: "Typecheck before reload", why: "caught bugs" },
  { agent: { id: "writerD", workspaceId: "wks_test", parentAgentId: null, provider: "claude", cwd: CWD, title: "D", background: false, metadata: {} }, paseo, signal: new AbortController().signal });
ok(!res.isError, "writer saved");
await sleep(3500);
ok(reloads.includes("idleA"), "idle agent reloaded after change");
ok(!reloads.includes("writerD") && !reloads.includes("childF"), "writer and child not reloaded");
state.writerD = { ...idle };
await turnEnd("writerD");
await sleep(3500);
ok(!reloads.includes("writerD"), "writer current after own write (markFresh)");

// Hand edit of a memory file (folder created after the watcher started) refreshes an idle agent.
state.idleB = { ...idle };
await open("idleB");
await turnEnd("idleB");
writeFileSync(f, readFileSync(f, "utf8").replace("halfway", "almost done"));
await sleep(16500);
ok(reloads.includes("idleB"), "hand edit in memories/ picked up by the recursive watch");

// Toggle off
autoRefresh = false;
state.idleE = { ...idle };
await open("idleE");
await turnEnd("idleE");
await store.saveMemory(project, user, { title: "Another note", description: "x", type: "context", force: true });
await sleep(3500);
ok(!reloads.includes("idleE"), "toggle off: no refresh");
console.log("reloads:", reloads.join(", "));
console.log(`refresh: ${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
process.exit();
