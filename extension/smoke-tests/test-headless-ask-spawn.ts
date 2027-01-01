#!/usr/bin/env bun
/** The real ask spawn path, with a fake Pi executable: no model or token spend. */

import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runAskVerb } from "../src/headless/ask.ts";
import { ASK_READ_ONLY_ENV } from "../src/ask-read-only.ts";
import { hostSpawnSlotRoot } from "../src/host-spawn-slots.ts";
import { UNISOLATED_CHILD_ENV } from "../src/reviewer-tree.ts";
import { firstReviewerWriteOutside, reviewerRootsFrom } from "../src/write-fence-reviewer.ts";
import { makeAssert } from "./headless-verb-harness.ts";

const { assert, state } = makeAssert();
const root = await mkdtemp(path.join(os.tmpdir(), "headless-ask-spawn-"));
const repo = path.join(root, "checkout");
const sessions = path.join(root, "sessions");
const capture = path.join(sessions, "child-env.json");
const piBin = path.join(root, "fake-pi");
const outsideAgent = path.join(root, "outside-agent");
await mkdir(repo);
await mkdir(sessions);
await mkdir(outsideAgent);
await writeFile(path.join(outsideAgent, "auth.json"), "{\"token\":\"secret\"}\n");
await writeFile(path.join(repo, "README.md"), "read only\n");
await writeFile(
  piBin,
  `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("--version")) { console.log("pi 1.4.0"); process.exit(0); }
if (process.env.ASK_ENV_CAPTURE) fs.writeFileSync(process.env.ASK_ENV_CAPTURE, JSON.stringify({ cwd: process.cwd(), env: process.env, argv: process.argv }));
const sessionAt = process.argv.indexOf("--session");
if (sessionAt >= 0) fs.writeFileSync(process.argv[sessionAt + 1], "stub session\\n");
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
  "PI_CODING_AGENT_DIR",
  "ASK_ENV_CAPTURE",
  "PI_ENSEMBLE_ASK_READ_ONLY",
  "PI_ENSEMBLE_WRITE_FENCE",
  "PI_ENSEMBLE_REVIEWER_WRITE_GUARD",
  "PI_ENSEMBLE_REVIEWER_SCRATCH_HOME",
  "PI_ENSEMBLE_SUBAGENT_MODE",
  "PI_ENSEMBLE_DISABLE_SUBAGENT_GUARD",
  "PI_ENSEMBLE_RUNS_DIR",
  "PI_ENSEMBLE_HOST_SPAWN_DIR",
  "PI_ENSEMBLE_REFUSAL_LOOP_TMP",
  "PI_SESSION_FILE",
] as const;
const saved = new Map(names.map((name) => [name, process.env[name]]));
try {
  process.env.PI_ENSEMBLE_PI_BIN = piBin;
  process.env.PI_ENSEMBLE_ALLOW_LIVE_SPAWN = "1";
  process.env.PI_ENSEMBLE_PLAN_SESSION_DIR = sessions;
  process.env.PI_ENSEMBLE_FORGE = "none";
  process.env.PI_AGENT_DIR = outsideAgent;
  process.env.PI_CODING_AGENT_DIR = outsideAgent;
  process.env.ASK_ENV_CAPTURE = capture;
  process.env.PI_ENSEMBLE_ASK_READ_ONLY = "0";
  process.env.PI_ENSEMBLE_WRITE_FENCE = "0";
  process.env.PI_ENSEMBLE_REVIEWER_WRITE_GUARD = "0";
  process.env.PI_ENSEMBLE_REVIEWER_SCRATCH_HOME = "0";
  process.env.PI_ENSEMBLE_SUBAGENT_MODE = "1";
  process.env.PI_ENSEMBLE_DISABLE_SUBAGENT_GUARD = "1";
  process.env.PI_ENSEMBLE_RUNS_DIR = path.join(outsideAgent, "runs");
  process.env.PI_ENSEMBLE_HOST_SPAWN_DIR = path.join(outsideAgent, "slots");
  process.env.PI_ENSEMBLE_REFUSAL_LOOP_TMP = outsideAgent;
  process.env.PI_SESSION_FILE = path.join(outsideAgent, "session.json");
  const outcome = await runAskVerb(["How does this work?"], {
    repoRoot: repo,
    host: { sendUserMessage: () => undefined } as never,
  });
  assert(outcome.exitCode === 0, `real ask spawn answers (got ${outcome.exitCode})`);
  const child = JSON.parse(await readFile(capture, "utf8")) as {
    cwd: string;
    env: Record<string, string>;
    argv: string[];
  };
  assert(child.cwd === repo, "the real spawn keeps the checkout as cwd");
  assert(child.env[UNISOLATED_CHILD_ENV] === "1", "the real spawn carries the narrowing marker");
  assert(child.env[ASK_READ_ONLY_ENV] === "1", "the real spawn stamps the ask-only guard");
  assert(child.env.GIT_OPTIONAL_LOCKS === "0", "optional git locks are disabled");
  assert(child.env.PI_ENSEMBLE_WRITE_FENCE === "1", "write fence cannot be disabled by inheritance");
  assert(
    child.env.PI_ENSEMBLE_REVIEWER_WRITE_GUARD === "1",
    "reviewer guard cannot be disabled by inheritance",
  );
  assert(
    child.env.PI_ENSEMBLE_REVIEWER_SCRATCH_HOME === "1",
    "scratch home cannot be disabled by inheritance",
  );
  assert(child.env.PI_ENSEMBLE_SUBAGENT_MODE === undefined, "inherited subagent mode is removed");
  assert(child.env.PI_SESSION_FILE === undefined, "inherited session file is removed");
  assert(
    child.env.PI_CODING_AGENT_SESSION_DIR?.startsWith(sessions + path.sep),
    "Pi session state stays below the ask session directory",
  );
  assert(
    child.env.PI_AGENT_DIR?.startsWith(sessions + path.sep) &&
      child.env.PI_CODING_AGENT_DIR?.startsWith(sessions + path.sep) &&
      child.env.PI_ENSEMBLE_RUNS_DIR?.startsWith(sessions + path.sep) &&
      child.env.PI_ENSEMBLE_REFUSAL_LOOP_TMP?.startsWith(sessions + path.sep) &&
      child.env.VIPUNE_DATABASE_PATH?.startsWith(sessions + path.sep) &&
      child.env.TMPDIR?.startsWith(sessions + path.sep),
    "ask child state and scratch stay below the session directory",
  );
  assert(
    child.env.PI_ENSEMBLE_HOST_SPAWN_DIR === path.join(outsideAgent, "slots"),
    "the host-wide spawn slot directory is not partitioned by an ask session",
  );
  assert(
    hostSpawnSlotRoot({ tempRoot: sessions, askReadOnly: true }) === undefined &&
      hostSpawnSlotRoot({ tempRoot: sessions }) === path.join(sessions, "spawn-slots"),
    "only ordinary spawns partition slot roots by tempRoot",
  );
  assert(
    child.env.GH_CONFIG_DIR?.startsWith(sessions + path.sep) &&
      child.env.GLAB_CONFIG_DIR?.startsWith(sessions + path.sep),
    "forge config fallback stays below the session directory",
  );
  assert(
    child.env.PI_ENSEMBLE_FORGE_PROTECTED_PATHS?.split(":").includes(path.join(outsideAgent, "auth.json")) &&
      child.env.PI_ENSEMBLE_FORGE_PROTECTED_PATHS?.split(":").includes(child.env.PI_CODING_AGENT_DIR),
    "original and copied Pi credentials are protected from reads",
  );
  const sessionAt = child.argv.indexOf("--session");
  const transcript = sessionAt >= 0 ? child.argv[sessionAt + 1] : "";
  assert(
    transcript.startsWith(sessions + path.sep) &&
      (await readFile(transcript, "utf8")) === "stub session\n",
    "the real spawn uses the ask transcript path",
  );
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
