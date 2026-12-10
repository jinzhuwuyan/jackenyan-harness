// One rollout case per process: server/rollout.ts reads rollout.json once, when it loads.
// Prints the answers as JSON for rollout.ts to check.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkDataRoot, home, root } from "./env";

const dataRoot = path.join(home, "plugin-data", "project-memory");
const kind = process.argv[2];
if (kind !== "missing") {
  mkdirSync(dataRoot, { recursive: true });
  const content =
    kind === "limited"
      ? JSON.stringify({ projectKeys: ["k1"], cwdPrefixes: ["/a"] })
      : '{ "projectKeys": ["k1"], ';
  writeFileSync(path.join(dataRoot, "rollout.json"), content);
}
const store = await import(root + "/server/store.ts");
checkDataRoot(store.DATA_ROOT);
const rollout = await import(root + "/server/rollout.ts");
console.log(
  JSON.stringify({
    cwdA: rollout.cwdAllowed("/a"),
    cwdAB: rollout.cwdAllowed("/a/b"),
    cwdAb: rollout.cwdAllowed("/ab"),
    cwdX: rollout.cwdAllowed("/x/y"),
    k1: rollout.hookEnabledFor("k1"),
    k2: rollout.hookEnabledFor("k2"),
  }),
);
process.exit();
