import path from "node:path";
import {
  PUSH,
  cleanup,
  exec,
  fixtureRoot,
  git,
  gitIn,
  inspectAt,
  repo,
  reset,
} from "../../smoke-tests/lib/push-fixture.ts";
import type { ExecFn } from "../../src/worktree.ts";

const wtDir = path.join(fixtureRoot, "wt-8h");
const reads: { argv: string[]; cwd: string }[] = [];
const recordingExec: ExecFn = (cmd: string, opts) => {
  if (opts?.argv) reads.push({ argv: opts.argv, cwd: opts.cwd ?? "<none>" });
  return exec(cmd, opts) as Promise<{ stdout: string }>;
};

await reset();
await git("worktree", "add", "-q", "-b", "wt-8h-branch", wtDir);
const quoted = `git -C ${wtDir} ${PUSH} origin 'feat/two words'`;
reads.length = 0;
const hit = await inspectAt(repo, quoted, { executor: recordingExec });
const revs = reads.filter((r) => r.argv[0] === "rev-parse" && r.argv[1] === "--verify");
console.log("verdict:", JSON.stringify(hit?.verdict));
console.log("rev-parse --verify reads:", JSON.stringify(revs.map((r) => r.argv)));
console.log("argv[2] is whole ref:", revs.some((r) => r.argv[2] === "feat/two words^{commit}"));
await gitIn(repo)("worktree", "remove", "--force", wtDir);
cleanup();
