import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { checkDataRoot, root } from "./env";
const store = await import(root + "/server/store.ts");
const format = await import(root + "/server/format.ts");
const prompt = await import(root + "/server/prompt.ts");
const tools = await import(root + "/server/tools.ts");
const refresh = await import(root + "/server/refresh.ts");
const hookMod = await import(root + "/server/hook.ts");
const shared = await import(root + "/shared/memory.ts");
const BUDGET = shared.INJECT_BUDGET_BYTES;
checkDataRoot(store.DATA_ROOT);

let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
const user = { agentId: null, agentTitle: null, by: "user" };
const KEY = "host:test-host:/work/paseo";
const CWD = "/work/paseo";
const appended: any[] = [];
let projectKey = KEY;
const paseo: any = {
  workspaces: { ref: () => ({ refresh: async () => ({ projectId: "p1", projectDisplayName: "Paseo", projectCustomName: null, projectRootPath: CWD }) }) },
  projects: { list: async () => ({ projects: [{ projectId: "p1", projectKey }] }) },
  agents: { ref: (id: string) => ({ timeline: { append: async (item: any) => { appended.push({ id, item }); return { seq: 1, epoch: "e" }; } } }) },
};
const ctx = (id = "ag1") => ({ agent: { id, workspaceId: "wks_test", parentAgentId: null, provider: "claude", cwd: CWD, title: "Main", background: false, metadata: {} }, paseo, signal: new AbortController().signal });
const [read, save, remove] = tools.memoryTools;
const call = async (t: any, input: any, c: any = ctx()) => t.execute(t.input.parse(input), c);
const project = { key: KEY, name: "Paseo" };
const folder = store.projectFolder(project);
const daysAgo = (n: number) => format.today(new Date(Date.now() - n * 86400000));
const lastLog = () => JSON.parse(readFileSync(folder + "/changes.json", "utf8")).changes.at(-1);

// --- 2. parallel saves by one agent keep its session current
{
  await store.saveMemory(project, user, { title: "Seed note", description: "seed", type: "context" });
  refresh.recordInjection(paseo, "par1", "wks_test", project, "claude", refresh.contentHash(await store.loadDoc(project)));
  const titles = ["Alpha widget rule", "Bravo gadget fact", "Charlie sprocket trap", "Delta gizmo state", "Echo doohickey note"];
  const results = await Promise.all(titles.map((title, i) =>
    call(save, { kind: "memory", title, description: `fact ${i}`, type: i === 3 ? "status" : "context", new: true }, ctx("par1"))));
  ok(results.every((r: any) => !r.isError), "parallel saves ok");
  ok(refresh.sessionHash("par1") === refresh.contentHash(await store.loadDoc(project)), "parallel saves leave the session current");
  // Another agent's write in between: the session is no longer current.
  await store.saveMemory(project, user, { title: "Foreign write", description: "other", type: "context" });
  await call(save, { kind: "memory", title: "After foreign", description: "x", type: "context", new: true }, ctx("par1"));
  ok(refresh.sessionHash("par1") !== refresh.contentHash(await store.loadDoc(project)), "a foreign write keeps the session stale");
  refresh.forgetAgent("par1");
}

// --- 8. updates without field changes resets the date and is logged
{
  mkdirSync(folder + "/memories", { recursive: true });
  writeFileSync(folder + "/memories/old-work.md", `---\ntitle: Old work\ndescription: halfway\ntype: status\nupdated: ${daysAgo(10)}\ncreated: ${daysAgo(20)}\n---\nstep 2\n`);
  const r = await call(save, { kind: "memory", updates: "old-work" });
  const m = store.findMemory(await store.loadDoc(project), "old-work");
  ok(!r.isError && /Updated memory old-work/.test(r.text) && m.updated === format.today() && m.created === daysAgo(20) && m.body === "step 2", "updates-only resets updated: " + r.text.split("\n")[0]);
  ok(lastLog().action === "update" && lastLog().entryId === "old-work", "updates-only is logged");
}

// --- 13. memory date
{
  let r = await call(save, { kind: "memory", title: "Imported fact", description: "from Claude Desktop", type: "context", date: "2026-01-02" });
  let m = store.findMemory(await store.loadDoc(project), "imported-fact");
  ok(!r.isError && m.updated === "2026-01-02" && m.created === "2026-01-02", "memory date on add");
  r = await call(save, { kind: "memory", updates: "imported-fact", date: "2026-02-03" });
  m = store.findMemory(await store.loadDoc(project), "imported-fact");
  ok(!r.isError && m.updated === "2026-02-03" && m.created === "2026-01-02", "memory date on update");
  r = await call(save, { kind: "memory", title: "Future fact", description: "x", type: "context", date: "2999-01-01" });
  ok(r.isError && /in the future/.test(r.text), "future memory date refused");
  r = await call(save, { kind: "memory", title: "Bad fact", description: "x", type: "context", date: "2026-02-30" });
  ok(r.isError && /not a valid/.test(r.text), "bad memory date refused");
}

// --- 15. title change hint
{
  let r = await call(save, { kind: "memory", updates: "imported-fact", title: "Imported fact renamed" });
  ok(!r.isError && r.text.includes("The id stays imported-fact. If the topic changed, remove it and save a new memory."), "title change hint");
  r = await call(save, { kind: "memory", updates: "imported-fact", description: "new description" });
  ok(!r.isError && !r.text.includes("The id stays"), "no hint without a title change");
}

// --- 9. decision updates
{
  let r = await call(save, { kind: "decision", title: "Use Bun for scripts", why: "fast", details: "keep node for the daemon", date: "2026-03-04" });
  const id = r.text.match(/decision (d\d+)/)[1];
  const rowsBefore = appended.length;
  r = await call(save, { kind: "decision", updates: id, why: "fast startup" });
  const d = store.findDecision(await store.loadDoc(project), id);
  ok(!r.isError && /Updated decision/.test(r.text), "decision update: " + r.text.split("\n")[0]);
  ok(d.id === id && d.date === "2026-03-04" && d.title === "Use Bun for scripts" && d.why === "fast startup" && d.details === "keep node for the daemon", "decision update keeps id, date, omitted fields");
  const row = appended.at(-1).item.data;
  ok(appended.length === rowsBefore + 1 && row.action === "update" && row.kind === "decision" && row.entryId === id && appended.at(-1).id === "ag1", "decision update adds a chat row");
  ok(lastLog().action === "update" && lastLog().agentId === "ag1", "decision update logged with the agent");
  r = await call(save, { kind: "decision", updates: id, details: "also for tests" });
  ok(store.findDecision(await store.loadDoc(project), id).details === "also for tests", "details replaced");
  r = await call(save, { kind: "decision", updates: id, supersedes: ["d1"] });
  ok(r.isError && /supersedes/.test(r.text), "updates with supersedes refused");
  r = await call(save, { kind: "decision", updates: "imported-fact", why: "x" });
  ok(r.isError && /not a decision id/.test(r.text), "memory id refused for decision updates");
  r = await call(save, { kind: "decision", updates: "d999", why: "x" });
  ok(r.isError && /does not exist/.test(r.text), "missing decision refused");
  r = await call(save, { kind: "memory", updates: id });
  ok(r.isError, "decision id refused for memory updates");
  ok(save.description.includes("Use `supersedes` only when the user changed the decision. To correct or add to a decision, use `updates: <id>`."), "save tool hint");
  ok(remove.description.includes("Use `supersedes` only when the user changed the decision. To correct or add to a decision, use `updates: <id>`."), "remove tool hint");
  ok(save.description.includes("Progress and open work go in a status memory, not in details."), "save tool: progress not in details");
  ok(save.description.includes("Save policy (careful)") && save.input.shape.title.description.includes("a short name of 2 to 5 words") && save.description.includes("remove it when the work is done"), "save tool: full policy text");
}

// --- 5. "# install" in details round-trips
{
  const details = "# install\nrun make\n## not a decision\n### [d77] nope\n\\## literal backslash\n#### deep heading";
  const r = await store.saveDecision(project, user, { title: "Install steps for the daemon", why: "docs", details, force: true });
  const d = store.findDecision(await store.loadDoc(project), r.decision.id);
  ok(d.details === details, "details round-trip: " + JSON.stringify(d.details));
  const file = readFileSync(folder + "/decisions.md", "utf8");
  ok(file.includes("\n# install\n") && file.includes("\n\\## not a decision\n") && file.includes("\n\\### [d77] nope\n") && file.includes("\n\\\\## literal backslash\n") && file.includes("\n#### deep heading"), "only heading-like lines escaped");
  ok(!store.findDecision(await store.loadDoc(project), "d77"), "no phantom decision");
}

// --- 1. hand-written decision dates
{
  const p1 = { key: "test:dates", name: "dates" };
  const f = store.projectFolder(p1);
  mkdirSync(f, { recursive: true });
  writeFileSync(f + "/decisions.md", `# Decisions\n\n## [d1] Long date\n- date: ${"2026-01-01 ".repeat(800)}\n\n## [d2] Odd date\n- date: last week\n\n## [d3] Good date\n- date: 2026-01-05\n`);
  const doc = await store.loadDoc(p1);
  ok(store.findDecision(doc, "d1").date === "" && store.findDecision(doc, "d2").date === "" && store.findDecision(doc, "d3").date === "2026-01-05", "only YYYY-MM-DD dates kept");
  const block = prompt.buildInjection(doc, "careful", new Date());
  ok(!block.includes("2026-01-01 2026") && block.includes("- [d3] 2026-01-05: Good date"), "block has no long date");
}

// --- 1. block never exceeds the budget in bytes
{
  const p2 = { key: "test:bytes", name: "bytes" };
  const f = store.projectFolder(p2);
  mkdirSync(f + "/memories", { recursive: true });
  for (let i = 0; i < 3; i++) {
    writeFileSync(`${f}/memories/fresh-${i}.md`, `---\ntitle: Fresh ${i}\ndescription: ${"説明".repeat(70)}\ntype: status\nupdated: ${format.today()}\n---\n${"状態😀".repeat(600)}\n`);
  }
  const decisions = ["# Decisions", ""];
  for (let i = 1; i <= 20; i++) decisions.push(`## [d${i}] ${"決定".repeat(100)} ${i}`, `- date: 2026-01-${String(i).padStart(2, "0")}`, "");
  writeFileSync(f + "/decisions.md", decisions.join("\n"));
  const doc = await store.loadDoc(p2);
  ok(prompt.measureBlock(doc, new Date()) > BUDGET, "hand edits put the block over budget");
  for (const policy of ["careful", "liberal"]) {
    const block = prompt.buildInjection(doc, policy, new Date());
    ok(Buffer.byteLength(block, "utf8") <= BUDGET, `${policy} block within budget in bytes (${Buffer.byteLength(block, "utf8")})`);
    ok(block.endsWith("\n[cut to fit the memory budget]") && !block.includes("�"), `${policy} block cut cleanly`);
  }
  const statusPart = prompt.buildInjection(doc, "careful", new Date()).split("### [fresh-0]")[1].split("\n")[2];
  ok(Buffer.byteLength(statusPart, "utf8") <= 1536 && statusPart.endsWith(" (cut, read it for the rest)"), "status body cut in bytes, with a note");
  ok(format.truncateBytes("ab😀cd", 5, "") === "ab" && format.truncateBytes("abc", 5) === "abc", "truncateBytes keeps characters whole");
}

// --- 4. still true over budget
{
  const p3 = { key: "test:still", name: "still" };
  const words = ["alpha","bravo","charlie","delta","echo","foxtrot","golf","hotel","india","juliet","kilo","lima","mike","november","oscar","papa","quebec","romeo","sierra","tango","uniform","victor","whiskey","xray","yankee","zulu"];
  const uniq = (i: number) => `${words[i % 26]} ${words[Math.floor(i / 26) % 26]}${i}`;
  const f = store.projectFolder(p3);
  mkdirSync(f + "/memories", { recursive: true });
  for (const id of ["stale-a", "stale-b"]) {
    writeFileSync(`${f}/memories/${id}.md`, `---\ntitle: ${id}\ndescription: old\ntype: status\nupdated: ${daysAgo(40)}\n---\n${"long body line\n".repeat(100)}`);
  }
  let refused = false;
  for (let i = 0; i < 80 && !refused; i++) {
    try { await store.saveMemory(p3, user, { title: `Topic ${uniq(i)}`, description: `${uniq(i)} `.repeat(14).trim().slice(0, 158), type: "context", force: true }); }
    catch { refused = true; }
  }
  ok(refused, "filled to the budget");
  const r = await store.markStillTrue(p3, user, "stale-a").then(() => "ok", (e: any) => e.message);
  const doc = await store.loadDoc(p3);
  ok(r === "ok" && store.findMemory(doc, "stale-a").updated === format.today(), "still true works over budget: " + r);
  ok(prompt.measureBlock(doc, new Date()) > BUDGET && Buffer.byteLength(prompt.buildInjection(doc, "liberal", new Date()), "utf8") <= BUDGET, "block measured over, injected within");
  const u = await store.saveMemory(p3, user, { updates: "stale-b" }).then(() => "ok", (e: any) => e.message);
  ok(u === "ok", "updates-only save works over budget: " + u);
  const g = await store.saveMemory(p3, user, { updates: "stale-b", body: "long body line\n".repeat(110) }).then(() => "ok", (e: any) => e.message);
  ok(/Memory is full/.test(g), "a real growing update is still refused");
}

// --- 3. read result includes the policy
{
  let r = await call(read, {});
  ok(!r.isError && r.text.trimEnd().endsWith("Subagents can only read.") && r.text.includes("Save policy (careful)") && r.text.includes('A status marked "not confirmed" or stale may be out of date') && r.text.includes("If the project keeps its own decision records"), "read result ends with the usage paragraph");
  r = await call(read, { query: "bun" });
  ok(!r.text.includes("Save policy"), "search result has no policy");
  r = await call(read, { id: "imported-fact" });
  ok(!r.text.includes("Save policy"), "single entry has no policy");
  const settings = { read: async () => ({ status: "ready", revision: "1", values: { savePolicy: "liberal", autoRefresh: false } }), subscribe: () => () => {} };
  const [readLiberal] = tools.memoryToolsFor(settings);
  r = await call(readLiberal, {});
  ok(r.text.includes("Save policy (liberal)"), "read uses the policy setting");
  const broken = { read: async () => { throw new Error("boom"); }, subscribe: () => () => {} };
  r = await call(tools.memoryToolsFor(broken)[0], {});
  ok(!r.isError && r.text.includes("Save policy (careful)"), "read falls back to careful");
}

// --- 6. oversized folder still gets the tools and a short line
{
  const req = (id: string) => ({ agentId: id, workspaceId: "wks_test", provider: "claude", cwd: CWD, reason: "create", purpose: "interactive", title: id, background: false, labels: {}, metadata: {}, tools: [], env: {}, mcpServers: {} });
  let h: any;
  hookMod.registerSessionHook({ addHook: (_n: string, fn: any) => { h = fn; return () => {}; } } as any, { read: async () => ({ status: "ready", values: { savePolicy: "careful" } }), subscribe: () => () => {} } as any);
  let out = await h({ request: req("ok1") }, { paseo });
  ok(out.tools.length === 3 && out.appendSystemPrompt[0].startsWith("# Project memory: Paseo\nTitles are not the whole entry."), "normal open gets the block");
  ok(refresh.sessionHash("ok1") !== null, "normal open is recorded");
  writeFileSync(folder + "/decisions.md", "# Decisions\n\n" + "x".repeat(300 * 1024));
  refresh.recordInjection(paseo, "big1", "wks_test", project, "claude", "old");
  out = await h({ request: req("big1") }, { paseo });
  ok(out && out.tools.length === 3 && out.tools.map((t: any) => t.name).join() === "project_memory_read,project_memory_save,project_memory_remove", "oversized folder still gets the tools");
  ok(out.appendSystemPrompt.length === 1 && /^Project memory couldn't load: decisions\.md is 300 KB, over the 256 KB limit\. Trim it by hand: /.test(out.appendSystemPrompt[0]) && !out.appendSystemPrompt[0].includes("\n"), "oversized folder gets one line: " + out.appendSystemPrompt[0]);
  ok(refresh.sessionHash("big1") === null, "oversized open is not recorded for refresh");
  // Other errors still skip.
  const refBefore = paseo.workspaces.ref;
  paseo.workspaces.ref = () => ({ refresh: async () => { throw new Error("daemon down"); } });
  out = await h({ request: { ...req("err1"), workspaceId: "wks_other" } }, { paseo });
  ok(out === undefined, "other errors skip the plugin");
  paseo.workspaces.ref = refBefore;
}

console.log(`fixes: ${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
process.exit();
