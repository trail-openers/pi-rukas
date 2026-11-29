import path from "node:path";
import {
  PUSH,
  ScanEnv,
  cleanup,
  exec,
  fixtureRoot,
  git,
  gitIn,
  inspectAt,
  repo,
  reset,
} from "../../smoke-tests/lib/push-fixture.ts";
import { scanPushRange } from "../../src/public-hygiene-push.ts";
import { readPublicDenylist } from "../../src/public-denylist.ts";
import type { ExecFn } from "../../src/worktree.ts";

const env = ScanEnv.env();
const deny = readPublicDenylist(env);
const wtDir = path.join(fixtureRoot, "wt-dbg4");
const reads: { argv: string[]; cwd: string }[] = [];
const recordingExec: ExecFn = (cmd: string, opts) => {
  if (opts?.argv) reads.push({ argv: opts.argv, cwd: opts.cwd ?? "<none>" });
  return exec(cmd, opts) as Promise<{ stdout: string }>;
};

await reset();
await git("worktree", "add", "-q", "-b", "wt-dbg4-branch", wtDir);

// Reproduce the test file's STATE: earlier blocks made the wt-branch HEAD dirty.
await gitIn(wtDir)("commit", "-q", "--allow-empty", "-m", "seed");

const cmd = `git -C ${wtDir} ${PUSH} origin no-such-branch-anywhere`;
reads.length = 0;

const scan = await scanPushRange({
  exec: recordingExec,
  cwd: wtDir,
  toolCwd: repo,
  denylist: deny,
  remoteUrl: async () => "https://github.com/example-owner/example-repo.git",
  command: cmd,
  pushVerb: PUSH,
} as never);
console.log("scan problems:", JSON.stringify(scan.problems.map((p) => p.reason.slice(0, 60))));
console.log("scan texts:", scan.texts.length);
console.log(
  "rev-parse reads:",
  JSON.stringify(reads.filter((r) => r.argv[0] === "rev-parse").map((r) => r.argv)),
);

const hit = await inspectAt(repo, cmd, { executor: recordingExec });
const t = hit?.reason ?? "";
console.log("kind:", JSON.stringify(hit?.verdict));
console.log("doubled:", t.includes("The push Refused"), "bodyfile:", t.includes("--body-file"));
console.log("---");
console.log(t);
await gitIn(repo)("worktree", "remove", "--force", wtDir);
cleanup();
