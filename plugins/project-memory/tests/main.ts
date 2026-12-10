import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { checkDataRoot, root } from "./env";
const store = await import(root + "/server/store.ts");
const format = await import(root + "/server/format.ts");
const prompt = await import(root + "/server/prompt.ts");
const tools = await import(root + "/server/tools.ts");
const handlers = await import(root + "/server/handlers.ts");
const refresh = await import(root + "/server/refresh.ts");
const sim = await import(root + "/server/similar.ts");
const shared = await import(root + "/shared/memory.ts");
const BUDGET = shared.INJECT_BUDGET_BYTES;
checkDataRoot(store.DATA_ROOT);
handlers.setLauncherForTests(() => {});

let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };

const appended: any[] = [];
let projects = [{ projectId: "p1", projectKey: "remote:example.com/acme/shop" }];
const paseo: any = {
  workspaces: { ref: (id: string) => ({ refresh: async () => ({ projectId: id === "ws2" ? "p2" : "p1", projectCustomName: null, projectDisplayName: id === "ws2" ? "other" : "shop", projectRootPath: "/work/shop" }) }) },
  projects: { list: async () => ({ projects: [...projects, { projectId: "p2", projectKey: "remote:example.com/acme/other" }] }) },
  agents: { ref: (id: string) => ({ timeline: { append: async (item: any) => { appended.push({ id, item }); return { seq: 1, epoch: "e" }; } } }) },
};
const ctx = (id = "ag1", parent: string | null = null) => ({ agent: { id, workspaceId: "ws1", parentAgentId: parent, provider: "claude", cwd: "/x", title: "Main", background: false, metadata: {} }, paseo, signal: new AbortController().signal });
const [read, save, remove] = tools.memoryTools;
const call = async (t: any, input: any, c: any = ctx()) => t.execute(t.input.parse(input), c);
const project = { key: "remote:example.com/acme/shop", name: "shop" };
const folder = store.projectFolder(project);
const user = { agentId: null, agentTitle: null, by: "user" };
const lastRow = () => appended.at(-1).item.data;

// --- rule redirect
let r = await call(save, { kind: "rule" });
ok(!r.isError && /AGENTS\.md/.test(r.text) && /@AGENTS\.md/.test(r.text) && !existsSync(folder), "rule redirect, nothing written");

// --- memory save
r = await call(save, { kind: "memory", title: "Repo locations", description: "Where the repos live on disk", type: "context", body: "- api: ~/src/api\n- web: ~/src/web" });
ok(!r.isError && /Saved memory repo-locations/.test(r.text), "memory saved: " + r.text.split("\n")[0]);
ok(existsSync(folder + "/memories/repo-locations.md"), "memory file exists");
const memFile = readFileSync(folder + "/memories/repo-locations.md", "utf8");
ok(memFile.startsWith("---\ntitle: Repo locations\ndescription: Where the repos live on disk\ntype: context\nupdated: "), "frontmatter format");
ok(lastRow().kind === "memory" && lastRow().memoryType === "context" && lastRow().summary === "Where the repos live on disk" && appended.at(-1).item.version === 2, "memory chat row data");
const memRow = lastRow();

// --- missing type
r = await call(save, { kind: "memory", title: "X thing", description: "y" });
ok(r.isError && /type/.test(r.text), "type required");
r = await call(save, { kind: "memory", title: "X thing", description: "y", type: "context", why: "z" });
ok(r.isError && /`why`/.test(r.text), "wrong field refused");

// --- duplicate
r = await call(save, { kind: "memory", title: "Repository locations", description: "Paths of the repos on disk", type: "context", body: "" });
ok(r.isError && /Similar memories/.test(r.text) && /\[repo-locations\]/.test(r.text) && /new: true/.test(r.text), "duplicate refused: " + r.text.split("\n")[0]);
r = await call(save, { kind: "memory", title: "Repository locations", description: "Paths of the repos on disk", type: "context", body: "", new: true });
ok(!r.isError && /repository-locations/.test(r.text), "new: true saves");
r = await call(save, { kind: "memory", updates: "repo-locations", body: "- api: ~/code/api" });
ok(!r.isError && /Updated memory repo-locations/.test(r.text), "updates works");
let doc = await store.loadDoc(project);
ok(store.findMemory(doc, "repo-locations").body === "- api: ~/code/api" && store.findMemory(doc, "repo-locations").title === "Repo locations", "update kept title, changed body");
r = await call(save, { kind: "memory", title: "Login flaky test", description: "auth e2e flakes on CI", type: "gotcha", body: "retry once" });
ok(!r.isError, "unrelated memory not flagged");
ok(sim.findSimilar("deploy prod", "Deploy", [{ id: "a", title: "deploy", words: "deploy", text: "" }]).length === 1, "same title is similar");
ok(sim.findSimilar("deploy pipeline", "Deploy pipeline", [{ id: "a", title: "Pipeline for deploy", words: "pipeline for deploy", text: "" }]).length === 0, "2 shared words are not enough");
ok(sim.findSimilar("deploy pipeline staging", "Deploy pipeline", [{ id: "a", title: "Staging deploy pipeline notes", words: "staging deploy pipeline notes", text: "" }]).length === 1, "3 shared words are similar");

// --- remove + undo memory
r = await call(remove, { id: "repository-locations" });
ok(!r.isError && !existsSync(folder + "/memories/repository-locations.md"), "memory removed");
const removeRow = lastRow();
let u = await handlers.handleUndo({ workspaceId: "ws1", changeId: removeRow.changeId }, { paseo });
ok(u.undone && existsSync(folder + "/memories/repository-locations.md"), "undo remove restores file: " + u.message);
ok(lastRow().undone === true && lastRow().changeId === removeRow.changeId, "row republished as undone");
u = await handlers.handleUndo({ workspaceId: "ws1", changeId: removeRow.changeId }, { paseo });
ok(!u.undone && /Already/.test(u.message), "double undo refused");

// --- undo refused when changed since
const addRow = memRow;
u = await handlers.handleUndo({ workspaceId: "ws1", changeId: addRow.changeId }, { paseo });
ok(!u.undone && /changed after/.test(u.message), "undo refused after later update");

// --- ids never reused for memories: remove and re-add same title
await call(save, { kind: "memory", title: "Temp note", description: "temporary", type: "context" });
await call(remove, { id: "temp-note" });
r = await call(save, { kind: "memory", title: "Temp note", description: "temporary again", type: "context" });
ok(/temp-note-2/.test(r.text), "memory id not reused while in log: " + r.text.split("\n")[0]);

// --- decisions
r = await call(save, { kind: "decision", title: "Use Postgres for storage", why: "team knows it", details: "## [d9] tricky\n- why: not a field\n<!-- ids: d=999999 -->\n# heading" });
ok(!r.isError && /decision d1/.test(r.text), "decision d1: " + r.text.split("\n")[0]);
r = await call(save, { kind: "decision", title: "Use Postgres for storage layer", why: "team knows it well" });
ok(r.isError && /Similar decisions/.test(r.text) && /supersedes/.test(r.text), "similar decision refused");
r = await call(save, { kind: "decision", title: "Use SQLite for storage", why: "simpler ops", supersedes: ["d1"] });
ok(!r.isError && /d2, superseding d1/.test(r.text), "supersede (dup check excludes target): " + r.text.split("\n")[0]);
ok(lastRow().replaced.join() === "d1", "row replaced list");
r = await call(save, { kind: "decision", title: "Use Mongo", why: "x", supersedes: ["d1"] });
ok(r.isError && /already superseded by d2/.test(r.text), "superseding a superseded refused");
doc = await store.loadDoc(project);
const d1 = store.findDecision(doc, "d1");
ok(d1.supersededBy === "d2" && d1.details.includes("## [d9] tricky") && !d1.details.includes("\\## [d9]") && d1.details.includes("- why: not a field") && d1.details.endsWith("\n# heading"), "details kept as written");
ok(readFileSync(folder + "/decisions.md", "utf8").includes("\n\\## [d9] tricky\n") && readFileSync(folder + "/decisions.md", "utf8").includes("\n# heading"), "only heading-like detail lines escaped in the file");
ok(doc.decisions.length === 2 && doc.nextDecision === 3, "no phantom decision from details, counter not hijacked");
r = await call(remove, { id: "d2" });
ok(!r.isError && /d1 is active again/.test(r.text), "remove reactivates: " + r.text);
doc = await store.loadDoc(project);
ok(store.findDecision(doc, "d1").supersededBy === null, "d1 active");
r = await call(save, { kind: "decision", title: "Ship weekly", why: "cadence" });
ok(/decision d3/.test(r.text), "decision ids never reused: " + r.text.split("\n")[0]);
// undo of remove d2 restores links
const rmD2 = appended.map((a) => a.item.data).find((d) => d.action === "delete" && d.entryId === "d2");
u = await handlers.handleUndo({ workspaceId: "ws1", changeId: rmD2.changeId }, { paseo });
doc = await store.loadDoc(project);
ok(u.undone && store.findDecision(doc, "d2") && store.findDecision(doc, "d1").supersededBy === "d2", "undo decision removal restores supersede link");

// --- round trip: every after-snapshot equals reparse
const log = JSON.parse(readFileSync(folder + "/changes.json", "utf8"));
ok(log.version === 2 && log.next.d === 4, "log counter");
doc = await store.loadDoc(project);
for (const m of doc.memories) ok(JSON.stringify(format.parseMemory(m.id, format.renderMemory(m))) === JSON.stringify(m), "memory round trip " + m.id);
const reparsed = format.parseDecisions(format.renderDecisions(doc));
ok(JSON.stringify(reparsed.decisions.map((d: any) => d.id).sort()) === JSON.stringify(doc.decisions.map((d: any) => d.id).sort()), "decision ids round trip");
for (const d of doc.decisions) ok(JSON.stringify(reparsed.decisions.find((x: any) => x.id === d.id)) === JSON.stringify(d), "decision round trip " + d.id);
// nasty memory bodies
const nasty = { id: "nasty", type: "status", title: "'quoted' title", description: '"desc" with: colon', body: "\r\n\r\n---\nline  \r\n\n\n\nend\n\n", updated: "2026-01-01", created: "2026-01-01", by: null };
const clean = { ...nasty, body: format.normalizeBlock(nasty.body) };
ok(JSON.stringify(format.parseMemory("nasty", format.renderMemory(clean))) === JSON.stringify(clean), "nasty memory round trip");
const empty = { ...clean, body: "" };
ok(JSON.stringify(format.parseMemory("nasty", format.renderMemory(empty))) === JSON.stringify(empty), "empty body round trip");

// --- panel update with amend from row
r = await call(save, { kind: "memory", title: "Deploy steps", description: "how we ship", type: "context", body: "make deploy" });
const depRow = lastRow();
const amended = await handlers.handleUpdateMemory({ workspaceId: "ws1", id: "deploy-steps", title: "Deploy steps", description: "how we ship to prod", type: "context", body: "make deploy-prod", fromChangeId: depRow.changeId }, { paseo });
ok(amended.entry.body === "make deploy-prod", "amend applied");
ok(lastRow().changeId === depRow.changeId && lastRow().summary === "how we ship to prod", "row refreshed after amend");
u = await handlers.handleUndo({ workspaceId: "ws1", changeId: depRow.changeId }, { paseo });
ok(u.undone && !existsSync(folder + "/memories/deploy-steps.md"), "undo after amend works: " + u.message);
// normal panel update refreshes rows
r = await call(save, { kind: "memory", title: "Use pnpm workspace", description: "pnpm only", type: "context" });
const pRow = lastRow();
await handlers.handleUpdateMemory({ workspaceId: "ws1", id: "use-pnpm-workspace", title: "Use pnpm workspace", description: "pnpm 9, never npm", type: "context", body: "" }, { paseo });
const pRows = appended.filter((a) => a.item.data.changeId === pRow.changeId);
ok(pRows.length === 2 && pRows[1].item.data.summary === "pnpm 9, never npm", "panel edit refreshes row");
// stale amend (entry changed since) falls back to normal update
const upd2 = await handlers.handleUpdateMemory({ workspaceId: "ws1", id: "use-pnpm-workspace", title: "Use pnpm workspace", description: "pnpm 10", type: "context", body: "", fromChangeId: pRow.changeId }, { paseo });
ok(upd2.entry.by === "user" && upd2.entry.description === "pnpm 10", "stale amend becomes normal update");
// decision update via panel keeps date/by
const dUpd = await handlers.handleUpdateDecision({ workspaceId: "ws1", id: "d3", title: "Ship weekly on Mondays", why: "cadence", details: null }, { paseo });
{
  const hashBeforeWhy = refresh.contentHash(await store.loadDoc(project));
  await handlers.handleUpdateDecision({ workspaceId: "ws1", id: "d3", title: "Ship weekly on Mondays", why: "steady cadence", details: null }, { paseo });
  ok(refresh.contentHash(await store.loadDoc(project)) !== hashBeforeWhy, "why-only edit changes the refresh hash");
  await handlers.handleUpdateDecision({ workspaceId: "ws1", id: "d3", title: "Ship weekly on Mondays", why: "cadence", details: null }, { paseo });
}
ok(dUpd.entry.title === "Ship weekly on Mondays" && /claude agent/.test(dUpd.entry.by), "decision panel edit keeps author");
// decision amend
r = await call(save, { kind: "decision", title: "Prefer small PRs", why: "easier review" });
const dRow = lastRow();
await handlers.handleUpdateDecision({ workspaceId: "ws1", id: dRow.entryId, title: "Prefer small PRs", why: "faster review", details: "one topic each", fromChangeId: dRow.changeId }, { paseo });
u = await handlers.handleUndo({ workspaceId: "ws1", changeId: dRow.changeId }, { paseo });
ok(u.undone, "decision amend then undo: " + u.message);

// --- subagent refusal
const before = appended.length;
r = await call(save, { kind: "memory", title: "Child note", description: "x", type: "context" }, ctx("child", "ag1"));
ok(r.isError && /Only the agent talking to the user/.test(r.text) && appended.length === before, "subagent save refused");
r = await call(remove, { id: "d1" }, ctx("child", "ag1"));
ok(r.isError, "subagent remove refused");
r = await call(read, {}, ctx("child", "ag1"));
ok(!r.isError && /Decisions, newest first/.test(r.text), "subagent can read");

// --- read tool
r = await call(read, { id: "repo-locations" });
ok(/~\/code\/api/.test(r.text), "read by id gives body");
r = await call(read, { id: "d1" });
ok(/tricky/.test(r.text) && /why: team knows it/.test(r.text), "read decision details");
r = await call(read, { query: "postgres" });
ok(!/\[d1\]/.test(r.text) && /nothing found/.test(r.text), "query skips superseded");
r = await call(read, { query: "postgres", include_superseded: true });
ok(/\[d1\]/.test(r.text) && !/repo-locations/.test(r.text), "query search");
r = await call(read, { query: "code api" });
ok(/repo-locations/.test(r.text), "query searches bodies");
r = await call(read, { type: "gotcha" });
ok(/login-flaky-test/.test(r.text) && !/Decisions/.test(r.text), "type filter");
r = await call(read, { include_superseded: true });
ok(/\[d1\]/.test(r.text), "include_superseded");

// --- hand-edited memory without frontmatter, bad names
mkdirSync(folder + "/memories", { recursive: true });
writeFileSync(folder + "/memories/build-notes.md", "# Building\nRun make all first.\n");
writeFileSync(folder + "/memories/My Notes.md", "ignored");
writeFileSync(folder + "/memories/d7.md", "ignored");
writeFileSync(folder + "/memories/weird-type.md", "---\ntitle: Weird\ndescription: odd\ntype: banana\nupdated: soon\nextra: dropped\n---\nbody\n");
doc = await store.loadDoc(project);
const bn = store.findMemory(doc, "build-notes");
ok(bn && bn.type === "context" && bn.title === "Build notes" && bn.description === "Building" && bn.updated === "", "no-frontmatter memory parsed");
ok(!store.findMemory(doc, "d7") && doc.memories.every((m: any) => m.id !== "My Notes"), "bad file names skipped");
const wt = store.findMemory(doc, "weird-type");
ok(wt.type === "context" && wt.updated === "soon", "unknown type becomes context");
const snap = await handlers.handleGet({ workspaceId: "ws1" }, { paseo });
const { memorySnapshot } = await import(root + "/shared/memory.ts");
ok(memorySnapshot.safeParse(snap).success, "getMemory output passes the contract");
// writing the hand file fills dates and backs it up
await store.markStillTrue(project, user, "build-notes");
const bnText = readFileSync(folder + "/memories/build-notes.md", "utf8");
ok(bnText.startsWith("---\ntitle: Build notes") && /created: \d{4}/.test(bnText) && existsSync(folder + "/memories/build-notes.md.bak"), "hand memory rewritten with frontmatter, .bak kept");
const stLog = JSON.parse(readFileSync(folder + "/changes.json", "utf8")).changes.at(-1);
ok(stLog.action === "still-true", "still-true logged");

// --- hand-edited decisions.md with prose
const decPath = folder + "/decisions.md";
const decText = readFileSync(decPath, "utf8");
writeFileSync(decPath, decText.replace("<!-- ids:", "Some prose the user wrote.\n<!-- ids:") + "\n## A decision without id\n- why: hand written\n\nhand details\n");
doc = await store.loadDoc(project);
const hand = doc.decisions.find((d: any) => d.title === "A decision without id");
ok(hand && hand.id === "d5" && hand.date === "" && hand.details === "hand details", "hand decision parsed with fresh id " + hand?.id);
r = await call(save, { kind: "decision", title: "Tabs over spaces", why: "team vote" });
ok(existsSync(decPath + ".bak") && readFileSync(decPath + ".bak", "utf8").includes("Some prose"), "decisions.md.bak kept");
ok(/decision d6/.test(r.text), "next id after hand id: " + r.text.split("\n")[0]);
doc = await store.loadDoc(project);
ok(/^\d{4}-/.test(doc.decisions.find((d: any) => d.title === "A decision without id").date), "hand decision date filled");

// --- status freshness, stale marking, injection order
const now = new Date();
const daysAgo = (n: number) => format.today(new Date(now.getTime() - n * 86400000));
writeFileSync(folder + "/memories/old-migration.md", `---\ntitle: Old migration\ndescription: halfway\ntype: status\nupdated: ${daysAgo(10)}\ncreated: ${daysAgo(20)}\n---\nold body\n`);
writeFileSync(folder + "/memories/current-refactor.md", `---\ntitle: Current refactor\ndescription: moving auth\ntype: status\nupdated: ${daysAgo(2)}\n---\nSTEP-3 of 5 done\n`);
writeFileSync(folder + "/memories/edge-six.md", `---\ntitle: Edge six\ndescription: six days\ntype: status\nupdated: ${daysAgo(6)}\n---\nsix\n`);
writeFileSync(folder + "/memories/edge-seven.md", `---\ntitle: Edge seven\ndescription: seven days\ntype: status\nupdated: ${daysAgo(7)}\n---\nseven\n`);
doc = await store.loadDoc(project);
const block = prompt.buildInjection(doc, "careful", now);
const iStatus = block.indexOf("## Current status"), iIndex = block.indexOf("## Memory index"), iDec = block.indexOf("## Decisions"), iUse = block.indexOf("The user's current instructions override this memory.");
ok(iStatus > 0 && iStatus < iIndex && iIndex < iDec && iDec < iUse, "block order");
ok(/### \[current-refactor\] Current refactor \(updated 2 days ago\)\nmoving auth\nSTEP-3 of 5 done/.test(block), "fresh status in full with age, description, then body");
ok(/- \[old-migration\][^\n]*\(not confirmed for 10 days\)/.test(block) && !block.includes("old body") && !block.includes("### [old-migration]"), "4th status: index only, marked not confirmed");
ok(/\[edge-six\][^\n]*\n/.test(block) && !/edge-six[^\n]*(stale|not confirmed)/.test(block) && block.includes("### [edge-seven] Edge seven (not confirmed for 7 days, check before relying on it)\nseven days\nseven"), "7-day boundary");
ok(!block.includes("stale since"), "nothing stale under 30 days");
ok(block.indexOf("Status:") < block.indexOf("Context:") && block.indexOf("Context:") < block.indexOf("Gotchas:"), "index grouped by type");
ok(/- \[d6\] \d{4}-\d{2}-\d{2}: Tabs over spaces/.test(block), "decision line");
ok(!block.slice(iDec).includes("[d1]"), "superseded d1 not in block");
{
  const usagePart = block.slice(iUse);
  ok(usagePart.split("\n").length === 4 && usagePart.split("\n").some((l: string) => l.startsWith("Save policy: careful.")) && usagePart.includes("AGENTS.md") && usagePart.includes("`@AGENTS.md`") && usagePart.includes("Never save secrets") && usagePart.includes("Save policy: careful.") && usagePart.includes("project_memory_save"), "short usage: 4 lines, rules, secrets, policy on its own line, pointer to the save tool");
  ok(!block.includes("If the project keeps its own decision records") && !block.includes("only if verified") && !block.includes("If the work is done, remove it."), "full policy text is not in the block");
}
ok(block.split("\n")[1] === "Titles are not the whole entry. Entries marked (+ details) have more to read: before you work on their topic, read them with project_memory_read.", "block head second line");
ok(block.includes("Save policy: careful. Save decisions the user settles, facts you verified, the state of unfinished work when you stop, and gotchas you actually hit. Update an entry (`updates: <id>`) instead of adding a similar one. Subagents can only read.") && !block.includes("liberal"), "careful policy line says what it means");
const lib = prompt.buildInjection(doc, "liberal", now);
ok(lib.includes("Save policy: liberal. Save anything you judge useful for future agents in this project. Update an entry") && !lib.includes("only if verified"), "liberal policy line");
ok(prompt.measureBlock(doc, now) === Math.max(Buffer.byteLength(block), Buffer.byteLength(lib)), "measure = max of policies");
const snap2 = await handlers.handleGet({ workspaceId: "ws1" }, { paseo });
ok(snap2.staleStatus.includes("old-migration") && snap2.staleStatus.includes("edge-seven") && !snap2.staleStatus.includes("current-refactor"), "staleStatus in snapshot");
ok(snap2.unconfirmedStatus.includes("old-migration") && snap2.unconfirmedStatus.includes("edge-seven") && !snap2.unconfirmedStatus.includes("edge-six"), "unconfirmedStatus in snapshot");
{
  writeFileSync(folder + "/memories/very-old.md", `---\ntitle: Very old\ndescription: forgotten\ntype: status\nupdated: ${daysAgo(40)}\n---\nancient\n`);
  const snap3 = await handlers.handleGet({ workspaceId: "ws1" }, { paseo });
  ok(snap3.staleStatus.includes("very-old") && !snap3.unconfirmedStatus.includes("very-old"), "Review list has stale and unconfirmed, told apart");
  const rr = await call(read, { type: "status" });
  ok(/\[old-migration\][^\n]*, not confirmed\)/.test(rr.text) && /\[very-old\][^\n]*, stale\)/.test(rr.text) && !/\[current-refactor\][^\n]*(stale|not confirmed)/.test(rr.text), "read tool marks not confirmed and stale");
  rmSync(folder + "/memories/very-old.md");
  doc = await store.loadDoc(project);
}
// fake date: 40 days later everything is stale
const later = new Date(now.getTime() + 40 * 86400000);
const blockLater = prompt.buildInjection(doc, "careful", later);
ok(!blockLater.includes("## Current status") && /current-refactor[^\n]*stale since/.test(blockLater), "ages out with time");
ok(refresh.contentHash(doc) === refresh.contentHash(await store.loadDoc(project)), "hash stable on reload");
// hash does not depend on time: no time input; check that block differs but hash same
ok(blockLater !== block, "block changes with time, hash has no time input");
// still-true
await handlers.handleStillTrue({ workspaceId: "ws1", id: "old-migration" }, { paseo });
doc = await store.loadDoc(project);
ok(store.findMemory(doc, "old-migration").updated === format.today(), "still-true sets today");
ok(prompt.buildInjection(doc, "careful", new Date()).includes("### [old-migration]"), "still-true makes it fresh");
const h1 = refresh.contentHash(doc);
const bodyOnlyContext = await store.updateMemory(project, user, "repo-locations", { title: "Repo locations", description: "Where the repos live on disk", type: "context", body: "changed body" });
ok(refresh.contentHash(await store.loadDoc(project)) === h1, "context body edit not in hash (not in block)");

// --- empty block
const emptyDoc = format.emptyDoc("x", "k");
ok(prompt.buildInjection(emptyDoc, "careful", now).includes("Nothing recorded yet"), "empty block");


// --- fresh status max 3, decisions cap 15
{
  const pz = { key: "test:caps", name: "caps" };
  for (let i = 1; i <= 4; i++) await store.saveMemory(pz, user, { title: `Status ${["one","two","three","four"][i-1]} work`, description: `s${i}`, type: "status", body: `body-${i}`, force: true });
  for (let i = 1; i <= 16; i++) await store.saveDecision(pz, user, { title: `Decision number ${i} zz${i}`, why: `w${i}`, force: true });
  const dz = await store.loadDoc(pz);
  const bz = prompt.buildInjection(dz, "careful", new Date());
  const statusPart = bz.slice(bz.indexOf("## Current status"), bz.indexOf("## Memory index"));
  ok((statusPart.match(/^### /gm) ?? []).length === 3, "3 fresh status in full");
  const indexPart = bz.slice(bz.indexOf("## Memory index"), bz.indexOf("## Decisions"));
  ok((indexPart.match(/^- \[status-/gm) ?? []).length === 1 && !/stale/.test(indexPart), "only the 4th fresh status in the index, not stale");
  const decPart = bz.slice(bz.indexOf("## Decisions"), bz.indexOf("The user's current instructions"));
  ok((decPart.match(/^- \[d\d+\]/gm) ?? []).length === 16 && /^- \[d1\] \d{4}-\d{2}-\d{2}: Decision number 1 zz1\n\n?$/m.test(decPart) && !decPart.includes("older decisions not shown") && !decPart.includes("why: w1\n"), "15 decisions with why, the 16th title-only");
  ok(/- \[d16\] \d{4}-\d{2}-\d{2}: Decision number 16 zz16\n  why: w16\n- \[d15\]/.test(decPart), "why on the line under the decision");
  await store.saveDecision(pz, user, { title: "Decision without reason", force: true });
  const bn = prompt.buildInjection(await store.loadDoc(pz), "careful", new Date());
  ok(/- \[d17\] [^\n]*Decision without reason\n- \[d16\]/.test(bn), "no why line when there is no why");
  await store.saveDecision(pz, user, { title: "Decision with long reason", why: "r".repeat(230), force: true });
  const bl = prompt.buildInjection(await store.loadDoc(pz), "careful", new Date());
  const whyLine = bl.split("\n").find((l: string) => l.startsWith("  why: rrr"));
  ok(!!whyLine && whyLine.length === "  why: ".length + 160 && whyLine.endsWith("…"), "why cut at 160 characters");
}

// --- status ages with fake dates: fresh under 7 days, unconfirmed 7 to 30, stale after 30
{
  const pa = { key: "test:ages", name: "ages" };
  const fa = store.projectFolder(pa);
  mkdirSync(fa + "/memories", { recursive: true });
  const base = "2026-01-01";
  const at = (n: number) => new Date(`${format.addDays(base, n)}T12:00:00`);
  writeFileSync(fa + "/memories/aging-work.md", `---\ntitle: Aging work\ndescription: halfway\ntype: status\nupdated: ${base}\n---\nAGING-BODY\n`);
  const da = await store.loadDoc(pa);
  const hash = refresh.contentHash(da);
  const blocks: Record<number, string> = {};
  for (const n of [6, 7, 30, 31]) blocks[n] = prompt.buildInjection(da, "careful", at(n));
  ok(blocks[6].includes("### [aging-work] Aging work (updated 6 days ago)\nhalfway\nAGING-BODY") && !/aging-work[^\n]*(stale|not confirmed)/.test(blocks[6]), "6 days: fresh");
  ok(blocks[7].includes("### [aging-work] Aging work (not confirmed for 7 days, check before relying on it)\nhalfway\nAGING-BODY") && !blocks[7].includes("- [aging-work]"), "7 days: unconfirmed, body shown, not repeated in the index");
  ok(blocks[30].includes("### [aging-work] Aging work (not confirmed for 30 days, check before relying on it)\nhalfway\nAGING-BODY") && !/aging-work[^\n]*stale/.test(blocks[30]), "30 days: still unconfirmed, body shown");
  ok(!blocks[31].includes("AGING-BODY") && !blocks[31].includes("## Current status") && blocks[31].includes(`- [aging-work] Aging work: halfway (+ details) (stale since ${format.addDays(base, 31)})`), "31 days: stale, index only");
  ok(prompt.staleStatusIds(da, at(6)).length === 0 && prompt.staleStatusIds(da, at(7)).length === 1 && prompt.staleStatusIds(da, at(31)).length === 1, "staleStatusIds: 7 days or older");
  ok(prompt.unconfirmedStatusIds(da, at(30)).length === 1 && prompt.unconfirmedStatusIds(da, at(31)).length === 0, "unconfirmedStatusIds stop after 30 days");
  ok(new Set([blocks[6], blocks[7], blocks[31]]).size === 3 && refresh.contentHash(await store.loadDoc(pa)) === hash, "fresh to unconfirmed to stale: block changes, hash does not");

  // At most 3 bodies, fresh before unconfirmed, newest first.
  const add = (id: string, n: number) => writeFileSync(`${fa}/memories/${id}.md`, `---\ntitle: ${id}\ndescription: d\ntype: status\nupdated: ${format.addDays(base, n)}\n---\nBODY-${id}\n`);
  add("fresh-new", 38); add("fresh-old", 35); add("unc-new", 30); add("unc-mid", 25); add("unc-old", 20);
  const dm = await store.loadDoc(pa);
  const bm = prompt.buildInjection(dm, "careful", at(40));
  const heads = (bm.match(/^### \[[a-z-]+\]/gm) ?? []).join(" ");
  ok(heads === "### [fresh-new] ### [fresh-old] ### [unc-new]", "3 bodies, fresh first, newest first: " + heads);
  ok(!bm.includes("BODY-unc-mid") && /- \[unc-mid\][^\n]*\(not confirmed for 15 days\)/.test(bm) && /- \[aging-work\][^\n]*stale since/.test(bm), "the rest in the index with markers");
  const bu = prompt.buildInjection(dm, "careful", at(52));
  const headsU = (bu.match(/^### \[[a-z-]+\]/gm) ?? []).join(" ");
  ok(headsU === "### [fresh-new] ### [fresh-old] ### [unc-new]" && bu.includes("### [fresh-new] fresh-new (not confirmed for 14 days, check before relying on it)"), "only unconfirmed: still 3 bodies, newest first: " + headsU);
}

// --- decision records sentence in the save tool
ok(save.description.includes("If the project keeps its own decision records (docs/decisions, ADRs, notes linked from AGENTS.md), write decisions there instead."), "save tool description has the decision records sentence");

// --- delete RPC, open folder, watch
{
  let d = await handlers.handleDelete({ workspaceId: "ws1", kind: "memory", id: "login-flaky-test" }, { paseo });
  ok(d.deleted && !existsSync(folder + "/memories/login-flaky-test.md"), "delete RPC memory");
  d = await handlers.handleDelete({ workspaceId: "ws1", kind: "decision", id: "d3" }, { paseo });
  ok(d.deleted && !store.findDecision(await store.loadDoc(project), "d3"), "delete RPC decision");
  const bad = await handlers.handleDelete({ workspaceId: "ws1", kind: "decision", id: "repo-locations" }, { paseo }).then(() => "ok", (e: any) => e.message);
  ok(/not a decision id/.test(bad), "delete RPC rejects wrong kind id");
  const missing = await handlers.handleDelete({ workspaceId: "ws1", kind: "memory", id: "nope" }, { paseo }).then(() => "ok", (e: any) => e.message);
  ok(/does not exist/.test(missing), "delete RPC missing id is a plain error");
  const launched: string[] = [];
  handlers.setLauncherForTests((t: string) => launched.push(t));
  const of = await handlers.handleOpenFolder({ workspaceId: "ws1" }, { paseo });
  ok(of.path === folder && launched.length === 1 && launched[0] === folder, "open folder uses launcher");
  const pushes: any[] = [];
  const ac = new AbortController();
  handlers.handleWatch({ workspaceId: "ws1" }, { push: async (e: any) => { pushes.push(e); }, signal: ac.signal, paseo } as any);
  await new Promise((r) => setTimeout(r, 300));
  await call(save, { kind: "memory", title: "Watch test note", description: "w", type: "context", new: true });
  await new Promise((r) => setTimeout(r, 400));
  const afterSave = pushes.length;
  ok(afterSave >= 1 && pushes[0].type === "changed", "watch pushes on plugin write");
  writeFileSync(folder + "/memories/watch-test-note.md", readFileSync(folder + "/memories/watch-test-note.md", "utf8") + "hand\n");
  await new Promise((r) => setTimeout(r, 500));
  ok(pushes.length > afterSave, "watch pushes on hand edit");
  ac.abort();
  await new Promise((r) => setTimeout(r, 100));
  const afterAbort = pushes.length;
  await call(save, { kind: "memory", title: "After abort note", description: "w", type: "context", new: true });
  await new Promise((r) => setTimeout(r, 400));
  ok(pushes.length === afterAbort, "no pushes after abort");
}
// --- panel status labels
{
  const cf = await import(root + "/client/format.ts");
  const t = new Date(2026, 10, 26, 12).getTime();
  ok(cf.formatStatusAge("2026-11-14", "unconfirmed", t) === "not confirmed for 12 days", "panel: unconfirmed label");
  ok(cf.formatStatusAge("2026-10-01", "stale", t) === "updated 56 days ago, stale", "panel: stale label");
  ok(cf.formatStatusAge("", "stale", t) === "stale, no date", "panel: stale without date");
  ok(cf.formatStatusAge("2026-11-24", null, t) === "updated 2 days ago", "panel: fresh label");
}
console.log(`main: ${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
process.exit();
