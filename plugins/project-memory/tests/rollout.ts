// Checks the optional rollout.json: missing file, a file that limits projects, a broken file.
import { spawnSync } from "node:child_process";
import path from "node:path";

let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };

function run(kind: string): Record<string, boolean> | null {
  const result = spawnSync(process.execPath, [path.join(import.meta.dir, "rollout-case.ts"), kind], { encoding: "utf8" });
  const line = result.stdout.trim().split("\n").pop() ?? "";
  try {
    return JSON.parse(line);
  } catch {
    console.log(`rollout case ${kind} printed no result:\n${result.stdout}${result.stderr}`);
    return null;
  }
}

const expected: Record<string, Record<string, boolean>> = {
  // No file: every project gets memory.
  missing: { cwdA: true, cwdAB: true, cwdAb: true, cwdX: true, k1: true, k2: true },
  // Only listed keys, and cwds under a listed prefix (not just starting with the same text).
  limited: { cwdA: true, cwdAB: true, cwdAb: false, cwdX: false, k1: true, k2: false },
  // A broken file turns memory off everywhere.
  broken: { cwdA: false, cwdAB: false, cwdAb: false, cwdX: false, k1: false, k2: false },
};

for (const [kind, want] of Object.entries(expected)) {
  const got = run(kind);
  for (const [name, value] of Object.entries(want)) {
    ok(got?.[name] === value, `${kind}: ${name} should be ${value}, got ${got?.[name]}`);
  }
}

console.log(`rollout: ${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
