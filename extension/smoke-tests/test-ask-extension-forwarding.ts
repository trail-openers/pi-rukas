#!/usr/bin/env bun
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSpecialist } from "../src/spawn.ts";

const root = mkdtempSync(path.join(os.tmpdir(), "ask-extension-forwarding-"));
const repo = path.join(root, "checkout");
const sessions = path.join(root, "sessions");
const capture = path.join(sessions, "child-argv.json");
const piBin = path.join(root, "fake-pi");
const extension = path.join(root, "operator-extension.ts");
mkdirSync(repo);
mkdirSync(sessions);
writeFileSync(path.join(repo, "README.md"), "read only\n");
writeFileSync(extension, "export default function () {}\n");
writeFileSync(
  piBin,
  `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("--version")) { console.log("pi 1.4.0"); process.exit(0); }
fs.writeFileSync(process.env.ASK_CAPTURE, JSON.stringify({ argv: process.argv, env: process.env }));
const at = process.argv.indexOf("--session");
if (at >= 0) fs.writeFileSync(process.argv[at + 1], "stub session\\n");
let answered = false;
process.stdin.on("data", (chunk) => {
  if (answered || !chunk.toString().includes('"type":"prompt"')) return;
  answered = true;
  console.log(JSON.stringify({ type: "agent_end", messages: [{ role: "assistant", stopReason: "end_turn", content: [{ type: "text", text: "Answer" }] }] }));
});
process.stdin.on("end", () => process.exit(0));
`,
);
chmodSync(piBin, 0o755);
const names = [
  "PI_ENSEMBLE_PI_BIN",
  "PI_ENSEMBLE_ALLOW_LIVE_SPAWN",
  "PI_ENSEMBLE_PLAN_SESSION_DIR",
  "PI_ENSEMBLE_FORGE",
  "PI_ENSEMBLE_USER_EXTENSION",
  "PI_ENSEMBLE_DISABLE_SUBAGENT_GUARD",
  "PI_ENSEMBLE_TRUST_MODE",
  "PI_ENSEMBLE_HOST_SPAWN_CAP",
  "ASK_CAPTURE",
] as const;
const saved = new Map(names.map((name) => [name, process.env[name]]));
try {
  process.env.PI_ENSEMBLE_PI_BIN = piBin;
  process.env.PI_ENSEMBLE_ALLOW_LIVE_SPAWN = "1";
  process.env.PI_ENSEMBLE_PLAN_SESSION_DIR = sessions;
  process.env.PI_ENSEMBLE_FORGE = "none";
  process.env.PI_ENSEMBLE_USER_EXTENSION = extension;
  process.env.PI_ENSEMBLE_DISABLE_SUBAGENT_GUARD = "1";
  process.env.PI_ENSEMBLE_TRUST_MODE = "1";
  process.env.PI_ENSEMBLE_HOST_SPAWN_CAP = "0";
  process.env.ASK_CAPTURE = capture;
  const result = await spawnSpecialist(
    {
      role: "explore",
      prompt: "How does this work?",
      cwd: repo,
      failOpen: true,
    },
    {
      runId: "ask-extension-check",
      transcriptPath: path.join(sessions, "child.json"),
      tempRoot: sessions,
      askReadOnly: true,
      writeFence: { root: sessions, repo: sessions, scratch: sessions },
      sessionRepoRoot: repo,
      processGroup: true,
      timeoutMs: 10_000,
    },
  );
  assert.equal(result.ok, true, "the fake ask child answers");
  const child = JSON.parse(readFileSync(capture, "utf8")) as { argv: string[] };
  assert.equal(
    child.argv.includes(extension),
    false,
    "ask must not forward an arbitrary extension with the child's OS permissions",
  );
} finally {
  for (const name of names) {
    const value = saved.get(name);
    if (value === undefined) Reflect.deleteProperty(process.env, name);
    else process.env[name] = value;
  }
  rmSync(root, { recursive: true, force: true });
}
console.log("ask does not forward arbitrary extensions");
