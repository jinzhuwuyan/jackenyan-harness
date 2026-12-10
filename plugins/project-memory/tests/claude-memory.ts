// Claude agents that get project memory have Claude Code's own auto-memory turned off.
import { checkDataRoot, root } from "./env";
const store = await import(root + "/server/store.ts");
const hook = await import(root + "/server/hook.ts");
checkDataRoot(store.DATA_ROOT);
let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };

const ENV = "CLAUDE_CODE_DISABLE_AUTO_MEMORY";
const paseo: any = {
  workspaces: { ref: () => ({ refresh: async () => ({ projectId: "p1", projectDisplayName: "Shop", projectCustomName: null, projectRootPath: "/work/shop" }) }) },
  projects: { list: async () => ({ projects: [{ projectId: "p1", projectKey: "remote:example.com/acme/shop" }] }) },
};

/** Registers the hook with the given settings values and opens one agent. */
async function open(provider: string, values: Record<string, unknown> | null, extra: Record<string, unknown> = {}) {
  let handler: any;
  const settings = { read: async () => (values ? { status: "ready", revision: "1", values } : { status: "invalid", revision: "1", error: "x" }), subscribe: () => () => {} };
  hook.registerSessionHook({ addHook: (_n: string, h: any) => { handler = h; return () => {}; } } as any, settings as any);
  const request = { agentId: "a1", workspaceId: "wks_test", provider, cwd: "/work/shop", reason: "create", purpose: "interactive", title: "A", background: false, labels: {}, metadata: {}, tools: [], env: { KEEP: "yes" }, mcpServers: {}, ...extra };
  return handler({ request }, { paseo, signal: new AbortController().signal });
}

let r = await open("claude", { savePolicy: "careful", turnOffClaudeMemory: true });
ok(r?.env?.[ENV] === "1", "claude, setting on: auto-memory turned off");
ok(r?.env?.KEEP === "yes", "existing env kept");
r = await open("claude/claude-opus-5-5", { savePolicy: "careful", turnOffClaudeMemory: true });
ok(r?.env?.[ENV] === "1", "claude with a model id: turned off too");
r = await open("claude", { savePolicy: "careful" });
ok(r?.env?.[ENV] === "1", "settings saved before the option existed: treated as on");
r = await open("claude", null);
ok(r?.env?.[ENV] === "1", "unreadable settings: default is on");
r = await open("claude", { savePolicy: "careful", turnOffClaudeMemory: false });
ok(r && r.env?.[ENV] === undefined && r.tools.length === 3, "claude, setting off: auto-memory left alone, memory still attached");
r = await open("codex", { savePolicy: "careful", turnOffClaudeMemory: true });
ok(r && r.env?.[ENV] === undefined, "codex: no Claude variable");
r = await open("pi", { savePolicy: "careful", turnOffClaudeMemory: true });
ok(r && r.env?.[ENV] === undefined, "pi: no Claude variable");
r = await open("claude", { savePolicy: "careful", turnOffClaudeMemory: true }, { background: true });
ok(r && r.env?.[ENV] === "1" && r.tools.length === 3 && r.appendSystemPrompt.length === 1, "background agent: memory, tools and Claude switch by default");
r = await open("claude", { savePolicy: "careful", turnOffClaudeMemory: true, backgroundAgents: false }, { background: true });
ok(r === undefined, "background agent with the setting off: hook skipped");
r = await open("claude", { savePolicy: "careful", turnOffClaudeMemory: true, backgroundAgents: false });
ok(r && r.tools.length === 3, "setting off only affects background agents");
r = await open("claude", null, { background: true });
ok(r && r.tools.length === 3, "unreadable settings: background agents get memory (default on)");
r = await open("claude", { savePolicy: "careful", turnOffClaudeMemory: true }, { purpose: "history" });
ok(r === undefined, "history open: hook skipped");

console.log(`claude-memory: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
