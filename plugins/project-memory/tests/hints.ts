// Save hints, link context and where the save policy text goes.
import { checkDataRoot, root } from "./env";
const store = await import(root + "/server/store.ts");
const tools = await import(root + "/server/tools.ts");
const similar = await import(root + "/server/similar.ts");
checkDataRoot(store.DATA_ROOT);
let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };

const KEY = "remote:example.com/acme/hints";
const paseo: any = {
  workspaces: { ref: () => ({ refresh: async () => ({ projectId: "p1", projectCustomName: null, projectDisplayName: "hints", projectRootPath: "/work/hints" }) }) },
  projects: { list: async () => ({ projects: [{ projectId: "p1", projectKey: KEY }] }) },
  agents: { ref: () => ({ timeline: { append: async () => ({ seq: 1, epoch: "e" }) } }) },
};
const ctx = { agent: { id: "ag1", workspaceId: "ws1", parentAgentId: null, provider: "codex", cwd: "/x", title: "Main", background: false, metadata: {} }, paseo, signal: new AbortController().signal };
const [read, save, remove] = tools.memoryTools;
const call = async (t: any, input: any) => t.execute(t.input.parse(input), ctx);
const LABEL = "Hint: the description reads like a topic label";
const KEPT = "Hint: the body changed but the description didn't";
const SHORT = "Hint: the body is short enough to fit in the description";
const hints = (text: string) => text.split("\n").filter((line) => line.startsWith("Hint:"));
const BODY = "Line one of a longer body that explains the setup.\nLine two with more detail about the folders and why they are where they are.";

// --- 1. description nudges, never refusals
{
  let r = await call(save, { kind: "memory", title: "Repo paths", description: "Where the repos live on disk", type: "context", body: BODY });
  ok(!r.isError && /^Saved memory repo-paths/.test(r.text) && r.text.includes(LABEL), "label opening: saved with a hint");
  r = await call(save, { kind: "memory", title: "Login flow", description: "Login flow", type: "gotcha", body: BODY });
  ok(!r.isError && r.text.includes(LABEL), "description that repeats the title: hint");
  r = await call(save, { kind: "memory", title: "Cache warmup", description: "However slow, the cache warms up in 2 minutes after deploy", type: "context" });
  ok(!r.isError && !r.text.includes(LABEL), "'However' is not a label opening");
  r = await call(save, { kind: "memory", title: "Worktree spot", description: "Worktrees are in sibling repo-worktrees folders", type: "context", body: BODY });
  ok(!r.isError && hints(r.text).length === 0, "a fact gets no hints: " + hints(r.text).join(" | "));

  r = await call(save, { kind: "memory", updates: "worktree-spot", body: BODY + "\nLine three." });
  ok(!r.isError && r.text.includes(KEPT), "body changed, description kept: hint");
  r = await call(save, { kind: "memory", updates: "worktree-spot", body: BODY + "\nLine four.", description: "Worktrees are in sibling repo-worktrees folders, one per task" });
  ok(!r.isError && !r.text.includes(KEPT), "body and description changed: no hint");
  r = await call(save, { kind: "memory", updates: "worktree-spot", body: BODY + "\nLine four." });
  ok(!r.isError && !r.text.includes(KEPT), "same body again: no hint");
  r = await call(save, { kind: "memory", updates: "worktree-spot" });
  ok(!r.isError && hints(r.text).length === 0, "date-only update: no hints");

  r = await call(save, { kind: "memory", title: "Node version", description: "The daemon runs on Node 22", type: "context", body: "Set in .nvmrc." });
  ok(!r.isError && r.text.includes(SHORT), "short body: hint to move it into the description");
  r = await call(save, { kind: "memory", title: "Deploy steps", description: "Deploys go through the release script", type: "context", body: BODY });
  ok(!r.isError && !r.text.includes(SHORT), "long body: no short-body hint");

  // An import with a label description and a short body still goes through.
  r = await call(save, { kind: "memory", title: "Old setup", description: "Where the old setup ran", type: "context", body: "See wiki.", date: "2025-01-02" });
  ok(!r.isError && /^Saved memory old-setup/.test(r.text) && r.text.includes(LABEL) && r.text.includes(SHORT), "import with hints is never blocked");
  const lines = r.text.split("\n");
  ok(hints(r.text).length === 2 && lines.filter((l: string) => l.startsWith(LABEL)).length === 1 && lines.filter((l: string) => l.startsWith(SHORT)).length === 1 && lines.at(-1)!.startsWith("Hint:") && !lines.at(-1)!.slice(5).includes("Hint:"), "each hint is its own line");
  r = await call(save, { kind: "memory", title: "Build check", description: "The build script checks for the out folder first", type: "gotcha", body: "Shell test it uses:\nif [[ -f out/app ]]; then echo ok; fi\nand [[ $x == y ]] too." });
  ok(!r.isError && !/point to nothing/.test(r.text), "shell [[ ... ]] is not a link");
  r = await call(read, { id: "build-check" });
  ok(!r.text.includes("Links:"), "shell [[ ... ]] gives no Links section");

  // Only memory and decision ids are links.
  const links = await import(root + "/server/links.ts");
  ok(links.linksIn("Run grep '[[:space:]]' on it.\n[[tool.mypy.overrides]]\n[[Some Title]] [[ a ]]").length === 0, "character classes, TOML tables and titles are not links");
  ok(links.linksIn("See [[queue-setup]] and [[d12]].").join() === "queue-setup,d12", "memory and decision ids are links");

  // Label check: noun-led facts and How/What facts are fine.
  const label = (d: string) => similar.looksLikeLabel(d, "Unrelated topic");
  ok(["Where the repos live", "How deploys work", "How the cache is invalidated", "What is stored in Redis", "What we use for caching", "Which port to use", "Things to know"].every(label), "topic labels are flagged");
  ok(!["Notes go in docs/notes as Markdown", "Details are in the wiki under Ops", "Overview pages are generated from the schema", "Info logs are dropped in production", "How-to guides live in docs/howto", "What the user calls 'sync' is the export job"].some(label), "noun-led facts and How/What facts are not flagged");

  // Status: a body change without a description change is normal, no hint.
  r = await call(save, { kind: "memory", title: "Auth move", description: "Moving auth to the new service", type: "status", body: BODY });
  r = await call(save, { kind: "memory", updates: "auth-move", body: BODY + "\nStep 2 done." });
  ok(!r.isError && !r.text.includes(KEPT), "status body change: no description hint");

  // The missing-link hint only shows when the call sets the body or details.
  r = await call(save, { kind: "memory", title: "Ghost linker", description: "The ghost linker points at a note that is gone", type: "gotcha", body: BODY + "\nSee [[gone-note]]." });
  ok(r.text.includes("[[gone-note]]"), "body with a missing link: hint");
  r = await call(save, { kind: "memory", updates: "ghost-linker", description: "The ghost linker points at a removed note" });
  ok(!r.isError && !/point to nothing/.test(r.text), "description-only update: no link hint");
  r = await call(save, { kind: "decision", title: "Keep the ghost queue", why: "legacy", details: "See [[gone-note]]." });
  const ghost = /decision (d\d+)/.exec(r.text)![1];
  r = await call(save, { kind: "decision", updates: ghost, why: "legacy jobs still use it" });
  ok(!r.isError && !/point to nothing/.test(r.text), "decision why-only update: no link hint");
}

// --- 3. link context
{
  let r = await call(save, { kind: "decision", title: "Use a single queue for jobs", why: "simpler ops", details: "See [[queue-setup]] and [[ghost-entry]]." });
  ok(!r.isError && hints(r.text).join(" ").includes("[[queue-setup]], [[ghost-entry]]"), "decision with missing links: saved, hint names them: " + hints(r.text).join(" | "));
  const did = /decision (d\d+)/.exec(r.text)![1];
  r = await call(save, { kind: "memory", title: "Queue setup", description: "Jobs go through one Redis queue named jobs", type: "context", body: `Chosen in [[${did}]]. Related: [[worktree-spot]], [[Some Title]], [[lost-note]].` });
  ok(!r.isError && hints(r.text).some((h: string) => h.includes(": [[lost-note]].")) && !r.text.includes("[[Some Title]]"), "memory with a missing id link: hint, a title in brackets is not a link: " + hints(r.text).join(" | "));
  r = await call(save, { kind: "memory", updates: "queue-setup", body: `Chosen in [[${did}]]. Related: [[worktree-spot]].` });
  ok(!r.isError && !/point to nothing/.test(r.text), "all links resolve: no link hint");

  r = await call(read, { id: "queue-setup" });
  const links = r.text.slice(r.text.indexOf("\nLinks:"));
  ok(r.text.includes("\nLinks:\n") && links.includes(`- [${did}] Use a single queue for jobs (why: simpler ops)`) && links.includes("- [worktree-spot] Worktree spot: Worktrees are in sibling"), "read: links with title and why or description");
  ok(r.text.includes("\nLinked from:\n") && r.text.slice(r.text.indexOf("Linked from:")).includes(`- [${did}] Use a single queue`), "read: linked from the decision");
  r = await call(read, { id: did });
  ok(r.text.includes("- [queue-setup] Queue setup: Jobs go through") && r.text.includes("- [ghost-entry] (missing)") && r.text.includes("Linked from:\n- [queue-setup]"), "read decision: links, missing target and backlink");
  r = await call(read, { id: "node-version" });
  ok(!r.text.includes("Links:") && !r.text.includes("Linked from:"), "no links: no sections");

  // At most 5 each way.
  for (let i = 1; i <= 7; i++) await store.saveMemory({ key: KEY, name: "hints" }, { agentId: null, agentTitle: null, by: "user" }, { title: `Linker ${["one", "two", "three", "four", "five", "six", "seven"][i - 1]}`, description: `Linker ${i} points at the node version note`, type: "gotcha", body: "Uses [[node-version]].", force: true });
  r = await call(read, { id: "node-version" });
  const from = r.text.slice(r.text.indexOf("Linked from:")).split("\n").filter((l: string) => l.startsWith("- "));
  ok(from.length === 6 && from[5] === "- and 2 more", "backlinks capped at 5: " + from.length);
  const many = Array.from({ length: 7 }, (_, i) => `[[linker-${["one", "two", "three", "four", "five", "six", "seven"][i]}]]`).join(" ");
  await call(save, { kind: "memory", updates: "deploy-steps", body: BODY + "\n" + many });
  r = await call(read, { id: "deploy-steps" });
  const to = r.text.slice(r.text.indexOf("Links:"), r.text.indexOf("Linked from:") > 0 ? r.text.indexOf("Linked from:") : undefined).split("\n").filter((l: string) => l.startsWith("- "));
  ok(to.length === 6 && to[5] === "- and 2 more", "links capped at 5: " + to.length);

  r = await call(remove, { id: "worktree-spot" });
  ok(!r.isError && r.text.includes("These entries still link to [[worktree-spot]]: queue-setup."), "remove names entries that still link: " + r.text);
  r = await call(remove, { id: "repo-paths" });
  ok(!r.isError && !r.text.includes("still link"), "remove without backlinks: no warning");
  const doc = await store.loadDoc({ key: KEY, name: "hints" });
  ok(!JSON.stringify(doc).includes("Linked from") && !doc.memories.some((m: any) => "links" in m), "nothing stored for links");
}

// --- 2. policy text: short in the block, full in the save tool and the plain read
{
  const careful = tools.saveToolFor("careful").description;
  const liberal = tools.saveToolFor("liberal").description;
  ok(careful.includes("Save policy (careful)") && careful.includes("only if verified") && !careful.includes("Save policy (liberal)"), "save tool: careful policy");
  ok(liberal.includes("Save policy (liberal)") && !liberal.includes("only if verified"), "save tool: liberal policy");
  for (const [name, text] of [["careful", careful], ["liberal", liberal]]) {
    ok(text.startsWith(`Save policy (${name})`) && text.length < 1900, `save tool (${name}): policy first, under 1,900 characters (${text.length})`);
    ok(text.includes("Check the index first") && text.includes("`updates: <id>`") && text.includes("Keep status memories current") && text.includes("If the project keeps its own decision records") && text.includes("Don't save what's already in AGENTS.md, CLAUDE.md or your global instructions") && text.includes("Never save secrets"), "save tool: update first, status upkeep, decision records, no duplicates, secrets");
  }
  ok(save.input.shape.title.description.includes("2 to 5 words") && save.input.shape.description.description.includes("not what the note is about"), "save tool fields: short title, fact in the description");
  let r = await call(read, {});
  ok(r.text.includes("Save policy (careful)") && r.text.includes("Give memories a short name") && r.text.includes("If the project keeps its own decision records") && r.text.includes("AGENTS.md") && r.text.includes("Never save secrets"), "plain read: full usage text");
  const settings = { read: async () => ({ status: "ready", revision: "1", values: { savePolicy: "liberal", autoRefresh: false } }), subscribe: () => () => {} };
  const [readLiberal, saveLiberal] = tools.memoryToolsFor(settings, "liberal");
  r = await readLiberal.execute(readLiberal.input.parse({}), ctx);
  ok(r.text.includes("Save policy (liberal)") && saveLiberal.description.includes("Save policy (liberal)"), "liberal: read result and save tool");
}

console.log(`hints: ${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
process.exit();
