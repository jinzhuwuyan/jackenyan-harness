// The always-loaded block: no repeats, markers, old notes, the decision tail and the trim order.
import { mkdirSync, writeFileSync } from "node:fs";
import { checkDataRoot, root } from "./env";
const store = await import(root + "/server/store.ts");
const prompt = await import(root + "/server/prompt.ts");
const format = await import(root + "/server/format.ts");
const handlers = await import(root + "/server/handlers.ts");
const shared = await import(root + "/shared/memory.ts");
const BUDGET = shared.INJECT_BUDGET_BYTES;
checkDataRoot(store.DATA_ROOT);
let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
const user = { agentId: null, agentTitle: null, by: "user" };
const bytes = (s: string) => Buffer.byteLength(s, "utf8");
const count = (s: string, part: string) => s.split(part).length - 1;
const words = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet", "kilo", "lima", "mike", "november", "oscar", "papa", "quebec", "romeo", "sierra", "tango", "uniform", "victor", "whiskey", "xray", "yankee", "zulu"];
const uniq = (i: number) => `${words[i % 26]} ${words[Math.floor(i / 26) % 26]}${i}`;
const now = new Date();
const daysAgo = (n: number) => format.today(new Date(now.getTime() - n * 86400000));
const memoryFile = (folder: string, id: string, fields: Record<string, string>, body = "") =>
  writeFileSync(`${folder}/memories/${id}.md`, `---\n${Object.entries(fields).map(([k, v]) => `${k}: ${v}`).join("\n")}\n---\n${body}\n`);
const folderOf = (project: any) => {
  const folder = store.projectFolder(project);
  mkdirSync(folder + "/memories", { recursive: true });
  return folder;
};

// --- 2. status in full: description first, not repeated in the index; body markers
{
  const p = { key: "test:block-shape", name: "shape" };
  const f = folderOf(p);
  memoryFile(f, "auth-move", { title: "Auth move", description: "Moving auth to the new service", type: "status", updated: daysAgo(1) }, "Step 3 of 5 done.");
  memoryFile(f, "pause-note", { title: "Pause note", description: "Waiting on design review", type: "status", updated: daysAgo(2) });
  memoryFile(f, "old-status", { title: "Old status", description: "Stale work", type: "status", updated: daysAgo(50) }, "old body");
  memoryFile(f, "build-dir", { title: "Build dir", description: "Builds land in out/", type: "context", updated: daysAgo(3) }, "More about the layout.");
  memoryFile(f, "flaky-test", { title: "Flaky test", description: "The login test fails on cold caches", type: "gotcha", updated: daysAgo(3) });
  writeFileSync(f + "/decisions.md", `# Decisions\n\n## [d1] Use pnpm\n- why: speed\n- date: ${daysAgo(5)}\n\nSome details.\n\n## [d2] Ship weekly\n- date: ${daysAgo(4)}\n`);
  const doc = await store.loadDoc(p);
  const block = prompt.buildInjection(doc, "careful", now);
  ok(count(block, "[auth-move]") === 1 && count(block, "[pause-note]") === 1, "status shown in full is not repeated in the index");
  ok(block.includes("### [auth-move] Auth move (updated yesterday)\nMoving auth to the new service\nStep 3 of 5 done."), "full status: description line, then body");
  ok(block.includes("### [pause-note] Pause note (updated 2 days ago)\nWaiting on design review\n"), "full status without body: description only");
  ok(block.includes("Status:\n- [old-status] Old status: Stale work (+ details) (stale since"), "stale status stays in the index with markers");
  ok(block.includes("- [build-dir] Build dir: Builds land in out/ (+ details)") && block.includes("- [flaky-test] Flaky test: The login test fails on cold caches\n"), "index: marker only with a body");
  ok(/- \[d1\] \S+: Use pnpm \(\+ details\)\n  why: speed/.test(block) && /- \[d2\] \S+: Ship weekly\n/.test(block), "decisions: marker only with details");
  ok(block.split("\n")[1].includes("(+ details)") && block.split("\n")[1].includes("project_memory_read"), "head line explains the marker");
  // Only status in full: no empty index section.
  const onlyStatus = { ...doc, memories: doc.memories.filter((m: any) => m.id === "auth-move"), decisions: [] };
  ok(!prompt.buildInjection(onlyStatus, "careful", now).includes("## Memory index"), "no index heading when every memory is shown in full");
  // The marker counts for the refresh hash, the body text of a context memory doesn't.
  const h = prompt.contentHash(doc);
  const changedBody = structuredClone(doc); changedBody.memories.find((m: any) => m.id === "build-dir").body = "Other text.";
  const noBody = structuredClone(doc); noBody.memories.find((m: any) => m.id === "build-dir").body = "";
  ok(prompt.contentHash(changedBody) === h && prompt.contentHash(noBody) !== h, "hash: body presence counts, body text doesn't");
}

// --- 4. old context and gotcha notes
{
  const p = { key: "test:old-notes", name: "old notes" };
  const f = folderOf(p);
  memoryFile(f, "ancient-fact", { title: "Ancient fact", description: "The API lives at api.example.com", type: "context", updated: daysAgo(120) });
  memoryFile(f, "edge-fact", { title: "Edge fact", description: "Exactly ninety days", type: "context", updated: daysAgo(90) });
  memoryFile(f, "old-trap", { title: "Old trap", description: "Port 8080 is taken by the proxy", type: "gotcha", updated: daysAgo(200) }, "body");
  memoryFile(f, "old-work", { title: "Old work", description: "Long gone", type: "status", updated: daysAgo(150) });
  memoryFile(f, "no-date", { title: "No date", description: "Hand written", type: "context" });
  const doc = await store.loadDoc(p);
  const block = prompt.buildInjection(doc, "careful", now);
  ok(block.includes(`- [ancient-fact] Ancient fact: The API lives at api.example.com (not confirmed since ${daysAgo(120).slice(0, 7)})`), "context older than 90 days: month marker");
  ok(block.includes(`- [old-trap] Old trap: Port 8080 is taken by the proxy (+ details) (not confirmed since ${daysAgo(200).slice(0, 7)})`), "gotcha: month marker after the details marker");
  ok(/- \[edge-fact\][^\n]*Exactly ninety days\n/.test(block), "90 days exactly: no marker");
  ok(/- \[old-work\][^\n]*stale since/.test(block) && !/- \[old-work\][^\n]*not confirmed since/.test(block), "status: no month marker");
  ok(/- \[no-date\] No date: Hand written\n/.test(block), "no date: no marker");
  const later = prompt.buildInjection(doc, "careful", new Date(now.getTime() + 400 * 86400000));
  ok(["ancient-fact", "edge-fact", "old-trap", "no-date"].every((id) => later.includes(`- [${id}]`)), "old notes are never dropped for age");
  ok(prompt.contentHash(doc) === prompt.contentHash(await store.loadDoc(p)) && later !== block, "ageing changes the block, not the hash");
  ok(JSON.stringify(prompt.oldNoteIds(doc, now)) === JSON.stringify(["ancient-fact", "old-trap"]), "oldNoteIds: context and gotcha over 90 days, no status, no undated");

  const paseo: any = {
    workspaces: { ref: () => ({ refresh: async () => ({ projectId: "p1", projectCustomName: null, projectDisplayName: "old notes", projectRootPath: "/work/old" }) }) },
    projects: { list: async () => ({ projects: [{ projectId: "p1", projectKey: p.key }] }) },
  };
  let snap = await handlers.handleGet({ workspaceId: "ws1" }, { paseo });
  ok(shared.memorySnapshot.safeParse(snap).success && snap.oldNotes.join() === "ancient-fact,old-trap" && !snap.staleStatus.includes("ancient-fact"), "snapshot: oldNotes for the Review list");
  ok(shared.memorySnapshot.parse({ ...snap, oldNotes: undefined }).oldNotes.length === 0, "oldNotes defaults to empty");
  const hashBefore = prompt.contentHash(await store.loadDoc(p));
  const st = await handlers.handleStillTrue({ workspaceId: "ws1", id: "ancient-fact" }, { paseo });
  ok(st.entry.updated === format.today() && st.entry.description === "The API lives at api.example.com", "Still true on a context memory resets updated");
  const r = await store.markStillTrue(p, user, "old-trap");
  ok(r.change?.action === "still-true" && r.memory.updated === format.today(), "markStillTrue works for a gotcha");
  snap = await handlers.handleGet({ workspaceId: "ws1" }, { paseo });
  ok(snap.oldNotes.length === 0, "Still true takes them off the Review list");
  const after = await store.loadDoc(p);
  ok(!prompt.buildInjection(after, "careful", now).includes("not confirmed since"), "Still true removes the month marker");
  ok(prompt.contentHash(after) === hashBefore, "Still true on a context or gotcha memory doesn't change the hash");
}

// --- 5. title-only tail for older decisions: at most 15 lines and about 1.5 KB
{
  const TAIL_HEADING = "Older decisions, titles only (read one for its why):";
  const p = { key: "test:tail", name: "tail" };
  for (let i = 1; i <= 30; i++) await store.saveDecision(p, user, { title: `Choice ${uniq(i)}`, why: `why ${i}`, date: daysAgo(100 - i), force: true });
  let doc = await store.loadDoc(p);
  let block = prompt.buildInjection(doc, "careful", now);
  ok(count(block, "  why: ") === 15 && /- \[d16\] \S+: Choice [^\n]*\n  why: why 16\nOlder decisions, titles only \(read one for its why\):\n- \[d15\] /.test(block) && /- \[d1\] \S+: Choice [^\n]*\n/.test(block), "15 with why, the separator, then title-only lines down to the oldest");
  ok(!block.includes("older decisions not shown"), "no note when all fit");
  ok(prompt.measureBlock(doc, now) === bytes(block), "measure counts the tail");

  // 40 decisions: 25 older ones, only 15 get a line.
  for (let i = 31; i <= 40; i++) await store.saveDecision(p, user, { title: `Choice ${uniq(i)}`, why: `why ${i}`, date: daysAgo(100 - i), force: true });
  doc = await store.loadDoc(p);
  block = prompt.buildInjection(doc, "careful", now);
  const tail = block.slice(block.indexOf(TAIL_HEADING)).split("\n").filter((l: string) => /^- \[d\d+\]/.test(l));
  ok(tail.length === 15 && tail[0].startsWith("- [d25] ") && block.includes("- 10 older decisions not shown."), `tail capped at 15 lines (${tail.length}), then the note`);
  ok(prompt.measureBlock(doc, now) === bytes(block), "measure matches the block with the capped tail");

  // Long titles: the tail stops at about 1.5 KB.
  const pl = { key: "test:tail-long", name: "tail long" };
  const fl = folderOf(pl);
  const dec = ["# Decisions", ""];
  for (let i = 1; i <= 150; i++) dec.push(`## [d${i}] ${uniq(i)} ${"t".repeat(120)}`, `- date: ${daysAgo(200 - i)}`, "");
  writeFileSync(fl + "/decisions.md", dec.join("\n"));
  for (let i = 0; i < 20; i++) memoryFile(fl, `note-${i}`, { title: `Note ${uniq(i)}`, description: "z".repeat(140), type: "context", updated: daysAgo(i) });
  const dl = await store.loadDoc(pl);
  const bl = prompt.buildInjection(dl, "careful", now);
  const tailPart = bl.slice(bl.indexOf(TAIL_HEADING) + TAIL_HEADING.length + 1, bl.indexOf("\n- 1"));
  const tailLines = tailPart.split("\n").filter((l: string) => /^- \[d\d+\]/.test(l)).length;
  const hidden = /- (\d+) older decisions not shown\./.exec(bl);
  ok(tailLines > 0 && tailLines < 15 && bytes(tailPart) <= 1536 && !!hidden && Number(hidden[1]) === 135 - tailLines, `long titles: tail stops at the byte cap (${tailLines} lines, ${bytes(tailPart)} bytes)`);
  ok(bytes(bl) <= BUDGET && prompt.measureBlock(dl, now) === bytes(bl), `long tail: measure is what agents load (${prompt.measureBlock(dl, now)})`);
  const saved = await store.saveMemory(pl, user, { title: "One more note", description: "small", type: "context" }).then(() => "ok", (e: any) => e.message);
  ok(saved === "ok", "tail doesn't make ordinary saves fail: " + saved);
  const ds = await store.saveDecision(pl, user, { title: "Another choice here", why: "short", force: true }).then(() => "ok", (e: any) => e.message);
  ok(ds === "ok", "decision save with a long tail: " + ds);

  // Near the budget the tail shrinks instead of blocking saves.
  const pn = { key: "test:tail-near", name: "tail near" };
  const fn = folderOf(pn);
  writeFileSync(fn + "/decisions.md", dec.join("\n"));
  let dn = await store.loadDoc(pn);
  for (let i = 0; i < 200 && prompt.measureGrowth(dn, now) < BUDGET - 400; i++) {
    memoryFile(fn, `near-${i}`, { title: `Near ${uniq(i)}`, description: "n".repeat(140), type: "context", updated: daysAgo(i) });
    dn = await store.loadDoc(pn);
  }
  const near = await store.saveMemory(pn, user, { title: "Small near note", description: "fits", type: "context" }).then(() => "ok", (e: any) => e.message);
  dn = await store.loadDoc(pn);
  ok(near === "ok" && prompt.measureBlock(dn, now) <= BUDGET, "save near the budget passes, the tail gives way: " + near);
}

// --- 5b. the (+ details) marker doesn't count as growth
{
  const p = { key: "test:marker-growth", name: "marker growth" };
  const f = folderOf(p);
  memoryFile(f, "plain-fact", { title: "Plain fact", description: "The proxy listens on 8080", type: "context", updated: daysAgo(1) });
  let doc = await store.loadDoc(p);
  // Hand edits push the block over budget.
  for (let i = 0; i < 200 && prompt.measureBlock(doc, now) <= BUDGET + 100; i++) {
    memoryFile(f, `over-${i}`, { title: `Over ${uniq(i)}`, description: "o".repeat(140), type: "gotcha", updated: daysAgo(2) });
    doc = await store.loadDoc(p);
  }
  const body = await store.saveMemory(p, user, { updates: "plain-fact", body: "Set in proxy.conf, line 12, next to the TLS settings." }).then(() => "ok", (e: any) => e.message);
  ok(body === "ok", "first body on a full block isn't refused for the marker: " + body);
  const longer = await store.saveMemory(p, user, { updates: "plain-fact", description: "The proxy listens on 8080, and on 8443 for TLS" }).then(() => "ok", (e: any) => e.message);
  ok(/Memory is full/.test(longer), "a longer description on a full block is still refused");
}

// --- 5. trim order on a hand-edited folder over budget
{
  const p = { key: "test:trim", name: "trim" };
  const f = folderOf(p);
  const dec = ["# Decisions", ""];
  for (let i = 1; i <= 20; i++) dec.push(`## [d${i}] Choice ${uniq(i)}`, `- date: 2026-01-${String(i).padStart(2, "0")}`, `- why: WHY${i}-${"w".repeat(170)}`, "");
  writeFileSync(f + "/decisions.md", dec.join("\n"));
  // Step 1: just over budget. The tail goes first, then whys from the oldest decision; the index stays.
  let doc = await store.loadDoc(p);
  for (let i = 0; i < 200 && prompt.measureBlock(doc, now) <= BUDGET + 300; i++) {
    memoryFile(f, `ctx-${i}`, { title: `Ctx ${uniq(i)}`, description: "c".repeat(140), type: "context", updated: daysAgo(10 + i) });
    doc = await store.loadDoc(p);
  }
  let block = prompt.buildInjection(doc, "careful", now);
  ok(bytes(block) <= BUDGET && !/^- \[d[1-5]\] /m.test(block) && block.includes("- 5 older decisions not shown."), "step 1: no title-only tail when over budget");
  ok(!block.includes("WHY6-") && block.includes("WHY20-") && !/more not shown; call/.test(block), "step 1: oldest whys dropped, index untouched");

  // Step 2: far over budget. All whys go, then index lines oldest first across types.
  memoryFile(f, "ancient-context", { title: "Ancient context", description: "a".repeat(140), type: "context", updated: "2020-01-01" });
  for (let i = 0; i < 12; i++) memoryFile(f, `new-gotcha-${i}`, { title: `New gotcha ${uniq(i)}`, description: "g".repeat(140), type: "gotcha", updated: daysAgo(1) });
  doc = await store.loadDoc(p);
  block = prompt.buildInjection(doc, "careful", now);
  const dropped = /- (\d+) more not shown; call project_memory_read for them\./.exec(block);
  ok(bytes(block) <= BUDGET && !!dropped && !block.includes("[cut to fit"), `step 2: fits by dropping index lines (${dropped?.[1]})`);
  ok(!block.includes("  why: "), "step 2: every why dropped before index lines");
  ok(!block.includes("[ancient-context]") && Array.from({ length: 12 }, (_, i) => `[new-gotcha-${i}]`).every((id) => block.includes(id)), "step 2: the oldest context goes, the newest gotchas at the end stay");
  const keptCtx = doc.memories.filter((m: any) => m.id.startsWith("ctx-") && block.includes(`[${m.id}]`)).map((m: any) => m.updated);
  const goneCtx = doc.memories.filter((m: any) => m.id.startsWith("ctx-") && !block.includes(`[${m.id}]`)).map((m: any) => m.updated);
  ok(goneCtx.length > 0 && keptCtx.length > 0 && goneCtx.every((d: string) => keptCtx.every((k: string) => d <= k)), "step 2: dropped lines are older than kept ones");
  ok(block.includes("## Decisions (newest first)") && /^- \[d20\] /m.test(block), "decision lines stay");
}

console.log(`block: ${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
process.exit();
