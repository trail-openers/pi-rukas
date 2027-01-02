import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execp } from "../src/exec.ts";
import { parseDenylist } from "../src/public-denylist.ts";
import { scanPushRange } from "../src/public-hygiene-push.ts";
import { traceVerdict } from "../src/public-hygiene-verdict.ts";
import type { ExecFn } from "../src/worktree.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";

const term = ["private", "project"].join("-");
const source = "ordinary-source";
const clone = mkdtempSync(path.join(tmpdir(), "proof-push-source-trace-"));
const env = gitTestEnv();
const previousDebug = process.env.PI_ENSEMBLE_DEBUG;
const run = async (...args: string[]): Promise<void> => {
  await execp("git", { argv: args, cwd: clone, env });
};
const sourceArgv = ["rev-parse", "--verify", "--quiet", `${source}^{commit}`];
const stderr = `fatal: could not read '/srv/wt/${term}'`;
const exec: ExecFn = (cmd, opts) => {
  if (JSON.stringify(opts?.argv) === JSON.stringify(sourceArgv)) {
    return Promise.reject(
      Object.assign(new Error("scripted rev-parse failure"), {
        code: 128,
        killed: false,
        signal: null,
        stderr,
      }),
    );
  }
  return execp(cmd, { ...opts, env }) as ReturnType<ExecFn>;
};

try {
  await run("init", "-q", "--initial-branch=main");
  await run("config", "user.email", "test@example.invalid");
  await run("config", "user.name", "tester");
  writeFileSync(path.join(clone, "a.txt"), "hello\n");
  await run("add", "a.txt");
  await run("commit", "-q", "-m", "chore: seed");
  await run("remote", "add", "origin", "https://github.com/example-owner/example-repo.git");

  process.env.PI_ENSEMBLE_DEBUG = "1";
  const written: string[] = [];
  const realWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array) => {
    written.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  }) as typeof process.stderr.write;
  let scanned: Awaited<ReturnType<typeof scanPushRange>>;
  try {
    scanned = await scanPushRange({
      exec,
      cwd: clone,
      command: `git ${["pu", "sh"].join("")} origin ${source}`,
      pushVerb: ["pu", "sh"].join(""),
      denylist: { state: "ok", entries: parseDenylist(`regex:^${term}$`) },
    });
    const problem = scanned.problems[0];
    traceVerdict({
      kind: "unreadable",
      location: problem?.location ?? "push",
      length: 0,
      ...(problem?.detail === undefined ? {} : { detail: problem.detail }),
    });
  } finally {
    process.stderr.write = realWrite;
  }

  assert(scanned.problems[0]?.selfRefusal === true, "the source read must reach the refusal");
  const trace = written.join("");
  assert(trace.includes("BLOCKED"), "the terminal verdict must be captured");
  assert(trace.includes("push source read failed"), "the debug read detail must be captured");
  assert(!trace.includes(term), `AC5: debug and terminal traces leaked git stderr: ${trace}`);
} finally {
  if (previousDebug === undefined) delete process.env.PI_ENSEMBLE_DEBUG;
  else process.env.PI_ENSEMBLE_DEBUG = previousDebug;
  rmSync(clone, { recursive: true, force: true });
}
