#!/usr/bin/env bun
/** Exercise the real spawn path with a fake Pi executable (no model call). */

import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const root = await mkdtemp(path.join(os.tmpdir(), "headless-ask-spawn-"));
const repo = path.join(root, "checkout");
const sessions = path.join(root, "sessions");
const outsideAgent = path.join(root, "outside-agent");
const capture = path.join(sessions, "child-env.json");
const piBin = path.join(root, "fake-pi");
await mkdir(repo);
await mkdir(sessions);
await mkdir(outsideAgent);
const promptDir = path.join(root, "prompts");
await mkdir(promptDir);
await writeFile(path.join(promptDir, "explore.md"), "explore\n");
const previousPrompts = process.env.PI_ENSEMBLE_PROMPTS_DIR;
process.env.PI_ENSEMBLE_PROMPTS_DIR = promptDir;
const { runAskVerb } = await import("../src/headless/ask.ts");
const { ASK_READ_ONLY_ENV } = await import("../src/ask-read-only.ts");
const { makeAssert } = await import("./headless-verb-harness.ts");
const { assert, state } = makeAssert();
await writeFile(path.join(outsideAgent, "auth.json"), '{"token":"secret"}\n');
await writeFile(path.join(repo, "README.md"), "read only\n");
await writeFile(
  piBin,
  `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("--version")) { console.log("pi 1.4.0"); process.exit(0); }
if (process.env.ASK_ENV_CAPTURE) fs.writeFileSync(process.env.ASK_ENV_CAPTURE, JSON.stringify({ cwd: process.cwd(), env: process.env }));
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
  "ASK_ENV_CAPTURE",
  "PI_ENSEMBLE_WRITE_FENCE",
  "PI_ENSEMBLE_REVIEWER_WRITE_GUARD",
  "PI_ENSEMBLE_REVIEWER_SCRATCH_HOME",
  "PI_ENSEMBLE_SUBAGENT_MODE",
  "PI_ENSEMBLE_DISABLE_SUBAGENT_GUARD",
] as const;
const saved = new Map(names.map((name) => [name, process.env[name]]));
try {
  process.env.PI_ENSEMBLE_PI_BIN = piBin;
  process.env.PI_ENSEMBLE_ALLOW_LIVE_SPAWN = "1";
  process.env.PI_ENSEMBLE_PLAN_SESSION_DIR = sessions;
  process.env.PI_ENSEMBLE_FORGE = "none";
  process.env.PI_AGENT_DIR = outsideAgent;
  process.env.ASK_ENV_CAPTURE = capture;
  process.env.PI_ENSEMBLE_WRITE_FENCE = "0";
  process.env.PI_ENSEMBLE_REVIEWER_WRITE_GUARD = "0";
  process.env.PI_ENSEMBLE_REVIEWER_SCRATCH_HOME = "0";
  process.env.PI_ENSEMBLE_SUBAGENT_MODE = "1";
  process.env.PI_ENSEMBLE_DISABLE_SUBAGENT_GUARD = "1";
  await chmod(repo, 0o555);
  const outcome = await runAskVerb(["How does this work?"], {
    repoRoot: repo,
    host: { sendUserMessage: () => undefined } as never,
  });
  assert(
    outcome.exitCode === 0,
    `real ask spawn answers (got ${outcome.exitCode}: ${JSON.stringify(outcome.doc)})`,
  );
  const child = JSON.parse(await readFile(capture, "utf8")) as {
    cwd: string;
    env: Record<string, string>;
  };
  assert(child.cwd === repo, "real spawn keeps checkout as cwd");
  assert(child.env[ASK_READ_ONLY_ENV] === "1", "real spawn stamps the ask guard");
  assert(child.env.GIT_OPTIONAL_LOCKS === "0", "optional git locks are disabled");
  assert(
    child.env.PI_ENSEMBLE_WRITE_FENCE === "1",
    "write fence cannot be disabled by inheritance",
  );
  assert(
    child.env.PI_ENSEMBLE_REVIEWER_WRITE_GUARD === "1",
    "reviewer guard cannot be disabled by inheritance",
  );
  assert(
    child.env.PI_ENSEMBLE_REVIEWER_SCRATCH_HOME === "1",
    "scratch home cannot be disabled by inheritance",
  );
  assert(
    child.env.HOME.startsWith(path.join(sessions, path.sep)),
    "scratch HOME stays in session directory",
  );
  assert(
    child.env.PI_ENSEMBLE_SUBAGENT_MODE === undefined,
    "inherited subagent mode cannot bypass the ask guard",
  );
  assert(
    child.env.PI_AGENT_DIR.startsWith(path.join(sessions, path.sep)),
    "Pi state stays in session directory",
  );
  assert(
    child.env.PI_CODING_AGENT_DIR.startsWith(path.join(sessions, path.sep)),
    "Pi config state stays in session directory",
  );
  assert(
    child.env.PI_CODING_AGENT_SESSION_DIR.startsWith(path.join(sessions, path.sep)),
    "Pi sessions cannot be redirected by copied settings",
  );
  assert(
    child.env.PI_ENSEMBLE_FORGE_PROTECTED_PATHS?.split(":").includes(child.env.PI_CODING_AGENT_DIR),
    "copied Pi credentials are protected from reads",
  );
  assert(
    child.env.PI_ENSEMBLE_FORGE_PROTECTED_PATHS?.split(":").includes(
      path.join(outsideAgent, "auth.json"),
    ),
    "the original Pi credential file is protected too",
  );
  assert(
    child.env.PI_ENSEMBLE_HOST_SPAWN_DIR.startsWith(path.join(sessions, path.sep)),
    "spawn slots stay in session directory",
  );
  assert((await readdir(repo)).join(",") === "README.md", "checkout has no new files");
  assert(
    (await readdir(sessions)).some((name) => name.endsWith(".child.json")),
    "Pi transcript is in session directory",
  );
} finally {
  if (previousPrompts === undefined) delete process.env.PI_ENSEMBLE_PROMPTS_DIR;
  else process.env.PI_ENSEMBLE_PROMPTS_DIR = previousPrompts;
  await chmod(repo, 0o755);
  for (const name of names) {
    const value = saved.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await rm(root, { recursive: true, force: true });
}
process.exit(state.exit);
