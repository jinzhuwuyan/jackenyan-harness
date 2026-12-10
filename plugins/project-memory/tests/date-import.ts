import { checkDataRoot, root } from "./env";
const store = await import(root + "/server/store.ts");
const prompt = await import(root + "/server/prompt.ts");
const tools = await import(root + "/server/tools.ts");
checkDataRoot(store.DATA_ROOT);
let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { c ? pass++ : fail++; console.log(c ? "ok" : "FAIL", m); };
const p = { key: "remote:x/date-import", name: "date-import" };
const a = { agentId: null, agentTitle: "T", by: "agent" };
const r1 = await store.saveDecision(p, a, { title: "Old choice from the past", why: "imported", date: "2026-11-04" });
ok(store.findDecision(r1.doc, r1.entryId ?? "d1")?.date === "2026-11-04" || (await store.loadDoc(p)).decisions.find((d: any) => d.title.startsWith("Old"))?.date === "2026-11-04", "imported date kept");
const r2 = await store.saveDecision(p, a, { title: "Brand new choice today", why: "fresh" });
const doc = await store.loadDoc(p);
const today = new Date().toISOString().slice(0, 10);
ok(doc.decisions.find((d: any) => d.title.startsWith("Brand"))?.date.length === 10, "default date set");
const block = prompt.buildInjection(doc, "careful", new Date());
ok(block.indexOf("Brand new choice") < block.indexOf("Old choice"), "newer decision listed first");
ok(!block.includes("Don't save what's already in AGENTS.md") && tools.saveMemoryTool.description.includes("Don't save what's already in AGENTS.md"), "duplication guidance moved from the block to the save tool");
for (const bad of ["2026-13-01", "2026-02-30", "yesterday", "2999-01-01"]) {
  try { await store.saveDecision(p, a, { title: `Bad date ${bad} decision`, date: bad, force: true }); ok(false, "bad date refused " + bad); }
  catch (e: any) { ok(e instanceof store.MemoryRefusal, `bad date refused ${bad}: ${e.message}`); }
}
const ctx: any = { agent: { id: "x", workspaceId: "wks_x", parentAgentId: null, provider: "pi", cwd: "/tmp", title: "T", background: false, metadata: {} }, paseo: { workspaces: { ref: () => ({ refresh: async () => ({ projectId: "p", projectDisplayName: "d", projectRootPath: "/tmp" }) }) }, projects: { list: async () => ({ projects: [{ projectId: "p", projectKey: p.key }] }) }, agents: { ref: () => ({ timeline: { append: async () => ({}) } }) } }, signal: new AbortController().signal };
const wrong = await tools.saveMemoryTool.execute({ kind: "memory", title: "Mixed up", description: "x", type: "context", body: "y", date: "2026-01-01" }, ctx);
ok(!wrong.isError && (await store.loadDoc(p)).memories.find((m: any) => m.id === "mixed-up")?.updated === "2026-01-01", "date accepted for memories: " + wrong.text);
const wrongDec = await tools.saveMemoryTool.execute({ kind: "decision", title: "Mixed decision", body: "y" }, ctx);
ok(!!wrongDec.isError && /`body`/.test(wrongDec.text) && /To correct or add to a decision, use `updates: <id>`/.test(wrongDec.text), "body refused for decisions with hint: " + wrongDec.text);
console.log(`date-import: ${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
process.exit();
