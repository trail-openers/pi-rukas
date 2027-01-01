#!/usr/bin/env bun
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { registerMemoryWriteGuard } from "../src/memory-write-guard.ts";
import { registerReviewerWriteGuard } from "../src/write-fence-reviewer.ts";
import { withEnv } from "./lib/env-scope.ts";

let askModule: typeof import("../src/headless/ask.ts");
try {
  askModule = await import("../src/headless/ask.ts");
} catch (err) {
  assert.fail(`ask module is unavailable: ${String(err)}`);
}
const root = await mkdtemp(path.join(os.tmpdir(), "proof-ask-vipune-"));
const repo = path.join(root, "checkout");
const sessions = path.join(root, "sessions");
const capture = path.join(sessions, "child-env.json");
const piBin = path.join(root, "fake-pi");
await mkdir(repo);
await mkdir(sessions);
await writeFile(piBin, `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("--version")) { console.log("pi 1.4.0"); process.exit(0); }
if (process.env.ASK_ENV_CAPTURE) fs.writeFileSync(process.env.ASK_ENV_CAPTURE, JSON.stringify(process.env));
process.stdin.on("data", () => {
  console.log(JSON.stringify({ type: "agent_end", messages: [{ role: "assistant", stopReason: "end_turn", content: [{ type: "text", text: "Answer" }] }] }));
});
process.stdin.on("end", () => process.exit(0));
`);
await chmod(piBin, 0o755);
try {
  await withEnv({
    PI_ENSEMBLE_PI_BIN: piBin,
    PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1",
    PI_ENSEMBLE_PLAN_SESSION_DIR: sessions,
    PI_ENSEMBLE_FORGE: "none",
    PI_AGENT_DIR: path.join(root, "agent"),
    ASK_ENV_CAPTURE: capture,
    VIPUNE_DATABASE_PATH: undefined,
    PI_ENSEMBLE_WRITE_ROOT: undefined,
    PI_ENSEMBLE_WRITE_SCRATCH: undefined,
    PI_ENSEMBLE_WRITE_REPO: undefined,
    PI_ENSEMBLE_CHILD_TMP: undefined,
    PI_ENSEMBLE_REVIEWER_UNISOLATED: undefined,
    PI_ENSEMBLE_ROLE: undefined,
    PI_ENSEMBLE_SUBAGENT_MODE: undefined,
    PI_ENSEMBLE_PERM_SOCKET: undefined,
    PI_ENSEMBLE_FORGE_READ_SOCKET: undefined,
    PI_ENSEMBLE_FORGE_READ_SECRET: undefined,
    PI_ENSEMBLE_DISABLE_SUBAGENT_GUARD: "1",
  }, async () => {
    const outcome = await askModule.runAskVerb(["How does this work?"], {
      repoRoot: repo,
      host: { sendUserMessage: () => undefined } as never,
    });
    assert.equal(outcome.exitCode, 0, "the fake child answers");
    const childEnv = JSON.parse(await readFile(capture, "utf8")) as Record<string, string>;
    const handlers: Array<(event: { toolName: string; input: unknown }) => Promise<{ block?: boolean } | undefined>> = [];
    const pi = {
      on: (event: string, handler: (event: { toolName: string; input: unknown }) => Promise<{ block?: boolean } | undefined>) => {
        if (event === "tool_call") handlers.push(handler);
      },
      getAllTools: () => [],
    };
    registerMemoryWriteGuard(pi as never);
    registerReviewerWriteGuard(pi as never, { env: childEnv, cwd: repo });
    let blocked = false;
    for (const handler of handlers) {
      const result = await handler({ toolName: "bash", input: { command: "vipune add proof" } });
      blocked ||= result?.block === true;
    }
    assert.ok(
      blocked || childEnv.VIPUNE_DATABASE_PATH?.startsWith(sessions + path.sep),
      `ask child must block vipune writes outside the session directory (got ${childEnv.VIPUNE_DATABASE_PATH})`,
    );
  });
} finally {
  await rm(root, { recursive: true, force: true });
}
