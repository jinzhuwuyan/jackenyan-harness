import { writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { checkDataRoot, root } from "./env";
const store = await import(root + "/server/store.ts");
const prompt = await import(root + "/server/prompt.ts");
const hookMod = await import(root + "/server/hook.ts");
const shared = await import(root + "/shared/memory.ts");
const BUDGET = shared.INJECT_BUDGET_BYTES;
checkDataRoot(store.DATA_ROOT);
let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
const user = { agentId: null, agentTitle: null, by: "user" };
const words = ["alpha","bravo","charlie","delta","echo","foxtrot","golf","hotel","india","juliet","kilo","lima","mike","november","oscar","papa","quebec","romeo","sierra","tango","uniform","victor","whiskey","xray","yankee","zulu"];
const uniq = (i: number) => `${words[i % 26]} ${words[Math.floor(i / 26) % 26]}${i}`;

// --- budget
const pb = { key: "test:budget", name: "budget" };
let refused: any = null, count = 0;
for (let i = 0; i < 120 && !refused; i++) {
  try {
    await store.saveMemory(pb, user, { title: `Topic ${uniq(i)}`, description: `${uniq(i)} `.repeat(14).trim().slice(0, 158), type: "context", body: "", force: true });
    count++;
  } catch (e: any) { refused = e; }
}
let doc = await store.loadDoc(pb);
const used = prompt.measureBlock(doc, new Date());
ok(refused instanceof store.MemoryRefusal && /^Memory is full: merge, shorten or remove something/.test(refused.message) && /always-loaded block/.test(refused.message) && /over the 12 KB limit/.test(refused.message), "budget refusal: " + refused?.message.slice(0, 90));
ok(BUDGET === 12 * 1024 && used <= BUDGET && used > BUDGET - 1200, `block under budget after refusal (${used} bytes, ${count} saved)`);
ok(Buffer.byteLength(prompt.buildInjection(doc, "liberal", new Date())) <= BUDGET, "injection fits");
// push over budget by hand, then shrinking is allowed, growing is refused
const folder = store.projectFolder(pb);
for (let i = 0; i < 5; i++) writeFileSync(`${folder}/memories/hand-${i}.md`, `---\ntitle: Hand ${i}\ndescription: ${"x".repeat(150)}\ntype: context\n---\n`);
doc = await store.loadDoc(pb);
ok(prompt.measureBlock(doc, new Date()) > BUDGET, "over budget by hand edit");
const inj = prompt.buildInjection(doc, "careful", new Date());
ok(Buffer.byteLength(inj) <= BUDGET && /more not shown; call project_memory_read/.test(inj), "injection cut to fit when over by hand");
const first = doc.memories.find((m: any) => m.id.startsWith("topic-"));
let r = await store.updateMemory(pb, user, first.id, { title: first.title, description: "short", type: "context", body: "a" }).then(() => "ok", (e: any) => e.message);
ok(r === "ok", "shrinking change allowed while over budget: " + r);
r = await store.updateMemory(pb, user, first.id, { title: first.title, description: "short but a little longer now", type: "context", body: "a" }).then(() => "ok", (e: any) => e.message);
ok(/Memory is full/.test(r), "growing change refused while over budget");
r = await store.updateMemory(pb, user, first.id, { title: first.title, description: "short", type: "context", body: "a long context body is not in the block ".repeat(20) }).then(() => "ok", (e: any) => e.message);
ok(r === "ok", "context body growth allowed (block unchanged): " + r);
r = await store.removeEntry(pb, user, "memory", "hand-0").then(() => "ok", (e: any) => e.message);
ok(r === "ok", "remove always allowed");

// --- why lines are dropped first (oldest decisions first) when hand edits go over budget
{
  const pw = { key: "test:whys", name: "whys" };
  const fw = store.projectFolder(pw);
  mkdirSync(fw + "/memories", { recursive: true });
  const dec = ["# Decisions", ""];
  for (let i = 1; i <= 15; i++) dec.push(`## [d${i}] Choice ${uniq(i)}`, `- date: 2026-01-${String(i).padStart(2, "0")}`, `- why: WHY${i}-${"w".repeat(170)}`, "");
  writeFileSync(fw + "/decisions.md", dec.join("\n"));
  const noWhys = (d: any) => ({ ...d, decisions: d.decisions.map((x: any) => ({ ...x, why: null })) });
  let dw = await store.loadDoc(pw);
  for (let i = 0; i < 120 && prompt.measureBlock(dw, new Date()) <= BUDGET; i++) {
    writeFileSync(`${fw}/memories/fill-${i}.md`, `---\ntitle: Fill ${uniq(i)}\ndescription: ${"z".repeat(150)}\ntype: context\n---\n`);
    dw = await store.loadDoc(pw);
  }
  ok(prompt.measureBlock(dw, new Date()) > BUDGET && prompt.measureBlock(noWhys(dw), new Date()) < BUDGET - 1000, "over budget only because of whys");
  const inj = prompt.buildInjection(dw, "careful", new Date());
  ok(Buffer.byteLength(inj) <= BUDGET, "why-trimmed block fits");
  ok(!inj.includes("WHY1-") && inj.includes("WHY15-") && inj.includes("WHY10-"), "oldest whys dropped, newest kept");
  ok(!/more not shown/.test(inj) && !inj.includes("[cut to fit") && (inj.match(/^- \[fill-/gm) ?? []).length === dw.memories.length, "index untouched while dropping whys is enough");
  ok(/- \[d1\] 2026-01-01: Choice [^\n]*\n(- |\n)/.test(inj), "decision line stays when its why is dropped");
}
// a save that would push the uncut block over budget only because of its why is refused
{
  const pv = { key: "test:why-refusal", name: "why refusal" };
  const fv = store.projectFolder(pv);
  mkdirSync(fv + "/memories", { recursive: true });
  let dv = await store.loadDoc(pv);
  for (let i = 0; i < 600 && prompt.measureBlock(dv, new Date()) <= BUDGET - 170; i++) {
    writeFileSync(`${fv}/memories/fill-${i}.md`, `---\ntitle: F${i}\ndescription: ${"z".repeat(30)}\ntype: context\n---\n`);
    dv = await store.loadDoc(pv);
  }
  const before = prompt.measureBlock(dv, new Date());
  ok(before > BUDGET - 170 && before <= BUDGET - 100, `block just under budget (${before})`);
  r = await store.saveDecision(pv, user, { title: "Pick one", why: "because ".repeat(25).trim(), force: true }).then(() => "ok", (e: any) => e.message);
  ok(/Memory is full/.test(r) && /over the 12 KB limit/.test(r), "save refused when its why puts the block over: " + r.slice(0, 60));
  r = await store.saveDecision(pv, user, { title: "Pick one", force: true }).then(() => "ok", (e: any) => e.message);
  ok(r === "ok", "same save without a why fits: " + r);
}

// --- folder cap
const pf = { key: "test:folder", name: "folder" };
let folderRefusal: any = null, n = 0;
for (let i = 0; i < 60 && !folderRefusal; i++) {
  try {
    await store.saveMemory(pf, user, { title: `Big ${uniq(i)}`, description: "big", type: "gotcha", body: `${uniq(i)} `.repeat(400).slice(0, 2040), force: true });
    n++;
  } catch (e: any) { folderRefusal = e; }
}
ok(folderRefusal && /project memory files would take/.test(folderRefusal.message), "folder cap refusal after " + n + ": " + folderRefusal?.message.slice(0, 100));
const total = readdirSync(store.projectFolder(pf) + "/memories").reduce((s: number, f: string) => s + Bun.file(store.projectFolder(pf) + "/memories/" + f).size, 0) + Bun.file(store.projectFolder(pf) + "/decisions.md").size;
ok(total <= 64 * 1024 + 1024, `content files near cap (${total})`);

// --- field limits
const pl = { key: "test:fields", name: "fields" };
r = await store.saveMemory(pl, user, { title: "x".repeat(81), description: "d", type: "context" }).then(() => "ok", (e: any) => e.message);
ok(/80/.test(r) && /one short line/.test(r), "title limit: " + r);
r = await store.saveMemory(pl, user, { title: "t", description: "d", type: "context", body: "y".repeat(2049) }).then(() => "ok", (e: any) => e.message);
ok(/body/.test(r) && /2048/.test(r), "body limit: " + r);
r = await store.saveDecision(pl, user, { title: "t", why: "w".repeat(241) }).then(() => "ok", (e: any) => e.message);
ok(/240/.test(r), "why limit");
r = await store.saveDecision(pl, user, { title: "t", details: "w".repeat(1025) }).then(() => "ok", (e: any) => e.message);
ok(/1024/.test(r), "details limit");
r = await store.saveMemory(pl, user, { title: "evil‮\u0007title", description: "line1\nline2", type: "context" }).then((x: any) => x.memory, (e: any) => e.message);
ok(r.title === "evil title" && r.description === "line1 line2", "control chars stripped: " + JSON.stringify(r.title));

// --- hook: settings policy, fallbacks
const KEY = "host:test-host:/work/paseo";
const CWD = "/work/paseo";
const paseo: any = {
  workspaces: { ref: () => ({ refresh: async () => ({ projectId: "p1", projectDisplayName: "Paseo", projectCustomName: null, projectRootPath: CWD }) }) },
  projects: { list: async () => ({ projects: [{ projectId: "p1", projectKey: KEY }] }) },
};
const req = (id: string) => ({ agentId: id, workspaceId: "wks_test", provider: "claude", cwd: CWD, reason: "create", purpose: "interactive", title: id, background: false, labels: {}, metadata: {}, tools: [], env: {}, mcpServers: {} });
async function openWith(read: () => Promise<any>) {
  let h: any;
  hookMod.registerSessionHook({ addHook: (_n: string, f: any) => { h = f; return () => {}; } } as any, { read, subscribe: () => () => {} } as any);
  return h({ request: req("a" + Math.random()) }, { paseo, signal: new AbortController().signal });
}
let out = await openWith(async () => ({ status: "ready", revision: "1", values: { savePolicy: "liberal", autoRefresh: false } }));
ok(out.appendSystemPrompt[0].includes("Save policy: liberal.") && out.tools.length === 3, "hook uses liberal setting");
ok(out.tools[1].description.includes("Save policy (liberal)") && !out.tools[1].description.includes("Save policy (careful)"), "hook: save tool description has the liberal policy");
out = await openWith(async () => ({ status: "invalid", revision: "1", error: "x" }));
ok(out.appendSystemPrompt[0].includes("Save policy: careful.") && out.tools[1].description.includes("Save policy (careful)"), "invalid settings fall back to careful");
out = await openWith(async () => { throw new Error("boom"); });
ok(out.appendSystemPrompt[0].includes("Save policy: careful."), "throwing settings fall back to careful");
const t0 = Date.now();
out = await openWith(() => new Promise(() => {}));
ok(out.appendSystemPrompt[0].includes("Save policy: careful.") && Date.now() - t0 < 3000, "hanging settings fall back to careful in time");
let bg: any; hookMod.registerSessionHook({ addHook: (_n: string, f: any) => { bg = f; return () => {}; } } as any, { read: async () => ({ status: "ready", values: { savePolicy: "careful" } }) } as any);
ok((await bg({ request: { ...req("b"), background: true } }, { paseo }))?.tools?.length === 3, "background agents get memory by default");
let bgOff: any; hookMod.registerSessionHook({ addHook: (_n: string, f: any) => { bgOff = f; return () => {}; } } as any, { read: async () => ({ status: "ready", values: { savePolicy: "careful", backgroundAgents: false } }) } as any);
ok((await bgOff({ request: { ...req("b"), background: true } }, { paseo })) === undefined, "background agents get nothing with the setting off");

console.log(`limits: ${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
process.exit();
