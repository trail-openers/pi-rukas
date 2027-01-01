#!/usr/bin/env bun
/** The real ask spawn path, with a fake Pi executable: no model or token spend. */

import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runAskVerb } from "../src/headless/ask.ts";
import { UNISOLATED_CHILD_ENV } from "../src/reviewer-tree.ts";
import { firstReviewerWriteOutside, reviewerRootsFrom } from "../src/write-fence-reviewer.ts";
import { makeAssert } from "./headless-verb-harness.ts";

const { assert, state } = makeAssert();
const root = await mkdtemp(path.join(os.tmpdir(), "headless-ask-spawn-"));
const repo = path.join(root, "checkout");
const sessions = path.join(root, "sessions");
const capture = path.join(sessions, "child-env.json");
const piBin = path.join(root, "fake-pi");
await mkdir(repo);
await mkdir(sessions);
await writeFile(path.join(repo, "README.md"), "read only\n");
await writeFile(
  piBin,
  `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("--version")) { console.log("pi 1.4.0"); process.exit(0); }
if (process.env.ASK_ENV_CAPTURE) fs.writeFileSync(process.env.ASK_ENV_CAPTURE, JSON.stringify({ cwd: process.cwd(), env: process.env }));
let input = "";
let answered = false;
process.stdin.on("data", (chunk) => {
  input += chunk;
  if (!answered && input.includes('"type":"prompt"')) {
    answered = true;
    console.log(JSON.stringify({ type: "agent_end", messages: [{ role: "assistant", stopReason: "end_turn", content: [{ type: "text", text: "Answer" }] }] }));
  }
});
process.stdin.on("end", () => process.exit(0));
`,
);
await chmod(piBin, 0o755);

const names = [
  "PI_ENSEMBLE_PI_BIN",
  "PI_ENSEMBLE_ALLOW_LIVE_SPAWN",
  "PI_ENSEMBLE_PLAN_SESSION_DIR",
  "PI_ENSEMBLE_FORGE",
  "PI_AGENT_DIR",
  "ASK_ENV_CAPTURE",
] as const;
const saved = new Map(names.map((name) => [name, process.env[name]]));
try {
  process.env.PI_ENSEMBLE_PI_BIN = piBin;
  process.env.PI_ENSEMBLE_ALLOW_LIVE_SPAWN = "1";
  process.env.PI_ENSEMBLE_PLAN_SESSION_DIR = sessions;
  process.env.PI_ENSEMBLE_FORGE = "none";
  process.env.PI_AGENT_DIR = path.join(root, "agent");
  process.env.ASK_ENV_CAPTURE = capture;
  const outcome = await runAskVerb(["How does this work?"], {
    repoRoot: repo,
    host: { sendUserMessage: () => undefined } as never,
  });
  assert(outcome.exitCode === 0, `real ask spawn answers (got ${outcome.exitCode})`);
  const child = JSON.parse(await readFile(capture, "utf8")) as {
    cwd: string;
    env: Record<string, string>;
  };
  assert(child.cwd === repo, "the real spawn keeps the checkout as cwd");
  assert(child.env[UNISOLATED_CHILD_ENV] === "1", "the real spawn carries the narrowing marker");
  const roots = reviewerRootsFrom(child.env, repo);
  assert(
    firstReviewerWriteOutside("tee README.md", roots) !== undefined,
    "the real spawn's roots refuse a checkout write",
  );
  assert(
    (await readFile(path.join(repo, "README.md"), "utf8")) === "read only\n",
    "the real ask spawn leaves the checkout unchanged",
  );
} finally {
  for (const name of names) {
    const value = saved.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await rm(root, { recursive: true, force: true });
}
process.exit(state.exit);
