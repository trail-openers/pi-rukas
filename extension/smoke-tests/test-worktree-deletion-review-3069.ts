#!/usr/bin/env bun
/** Regression rows for the issue #3069 deletion-guard review. */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { resetGateTree } from "../src/lean-direct-tree.ts";
import {
  CHILD_TMP_ENV,
  deletionRootsFrom,
  firstDeletionOutside,
  registerDeletionGuard,
} from "../src/write-fence-deletion.ts";
import { fakePi, toolCall } from "./lib/write-fence-deletion-harness.ts";
import {
  buildDeletionFixture,
  deletionHost,
  withDeletionHost,
} from "./lib/write-fence-deletion-fixture.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

const fx = buildDeletionFixture("review-3069");
const host = deletionHost(fx.base);
await withDeletionHost(host, async () => {
  const { base, wt, scratch, childTmp, foreignRun } = fx;
  const roots = deletionRootsFrom(
    {
      PI_ENSEMBLE_WRITE_ROOT: wt,
      PI_ENSEMBLE_WRITE_REPO: base,
      PI_ENSEMBLE_WRITE_SCRATCH: scratch,
      [CHILD_TMP_ENV]: childTmp,
    },
    wt,
  );
  const refused = (command: string): boolean => firstDeletionOutside(command, roots) !== undefined;
  const rows: Array<[string, string]> = [
    [`printf '${foreignRun}\\n' | xargs -I q rm -rf q`, "arbitrary xargs replacement"],
    [`printf '${foreignRun}\\n' | xargs -I ${wt}/replacement rm -rf ${wt}/replacement`, "path-shaped xargs replacement"],
    [`printf '${foreignRun}\\n' | xargs --replace=q rm -rf q`, "long xargs replacement"],
    [`printf '${foreignRun}\\n' | xargs --replace q rm -rf q`, "separated long xargs replacement"],
    [`printf '\\057tmp\\057foreign\\n' | xargs -I q rm -rf q`, "unknown printf escapes"],
    [`printf '${foreignRun}\\n' | xargs -I q bash -c 'rm -rf q'`, "xargs replacement in a shell body"],
    [`printf '${foreignRun}\\n' | xargs -I q git clean -ffdx`, "xargs replacement for git clean"],
    [`printf '${foreignRun}\\n' | xargs -I q find q -delete`, "xargs replacement for find"],
    [`find ${foreignRun} -print | xargs -I q find q -delete`, "find output feeding another find"],
    [`xargs -I q rm -rf q`, "unknown xargs standard input"],
    [`env -C${foreignRun} rm -rf payload`, "attached env -C selector"],
    [`sudo -D${foreignRun} rm -rf payload`, "attached sudo -D selector"],
    [`find ${wt} -printf '${foreignRun}\\n' | xargs rm -rf ${wt}/build`, "find -printf output"],
    [`find ${wt} -exec echo '${foreignRun}' \\; | xargs rm -rf ${wt}/build`, "find -exec output"],
    [`find ${wt} -exec ls -l {} + | xargs rm -rf ${wt}/build`, "find -exec non-path output"],
    [
      `GIT_WORK_TREE=${foreignRun} git -C ${wt} clean -ffdx; GIT_WORK_TREE=${wt} git -C ${wt} clean -ffdx`,
      "per-command GIT_WORK_TREE selectors",
    ],
    [`ln -s ${foreignRun} ${wt}/dotdot-link && rm -rf ${wt}/dotdot-link/../other-session-run`, "same-command symlink creation"],
    [`nice env -S 'rm -rf ${foreignRun}'`, "nested env -S body"],
    [`cd ${foreignRun} && sudo -u git env -S 'rm -rf payload'`, "owned wrapper option value hiding env -S"],
    [`nice env -S'rm -rf ${foreignRun}'`, "attached nested env -S body"],
    [`cd ${foreignRun} && echo "$(rm -rf payload)"`, "command substitution directory"],
  ];
  for (const [command, why] of rows) assert(refused(command), `refuse: ${why}`);

  // A literal, known input is still judgeable; an unknown producer is not.
  assert(!refused(`printf q | xargs -I q rm -rf q`), "allow: known in-tree xargs input");
  assert(!refused(`printf '${wt}/build\\n' | xargs rm -rf`), "allow: known in-tree xargs input without -I");
  assert(!refused(`find ${wt}/dist | xargs --replace=q rm -rf q`), "allow: known in-tree long xargs replacement");
});

// Attribution failure must not replace the gate answer or skip its clean step.
{
  const cleanupBase = mkdtempSync(path.join(os.tmpdir(), "review-cleanup-3069-"));
  try {
    const repo = path.join(cleanupBase, "repo");
    const wt = path.join(repo, ".worktrees", "own");
    mkdirSync(path.join(repo, ".git"), { recursive: true });
    mkdirSync(wt, { recursive: true });
    writeFileSync(path.join(repo, ".pi"), "not a directory");
    const calls: string[][] = [];
    await resetGateTree(async (_command, opts) => {
      calls.push(opts.argv);
      return { stdout: "" };
    }, wt, "HEAD");
    assert(calls.length === 2 && calls[1]?.includes("clean") === true, "gate cleanup continues after attribution failure");
  } finally {
    rmSync(cleanupBase, { recursive: true, force: true });
  }
}

// Repeated child deletions share the registered guard's worktree listing.
{
  const cacheBase = mkdtempSync(path.join(os.tmpdir(), "review-cache-3069-"));
  try {
    const repo = path.join(cacheBase, "repo");
    const own = path.join(repo, ".worktrees", "own");
    mkdirSync(path.join(repo, ".git"), { recursive: true });
    mkdirSync(own, { recursive: true });
    let listings = 0;
    const pi = fakePi();
    registerDeletionGuard(pi, {
      env: { PI_ENSEMBLE_ROLE: "developer", HOME: cacheBase, TMPDIR: cacheBase },
      cwd: repo,
      roots: { cwd: repo, labels: [repo], allowed: [repo], repoRoot: repo },
      execFn: async () => {
        listings++;
        return { stdout: `worktree ${repo}\nworktree ${own}\n` };
      },
    });
    for (let i = 0; i < 10; i++) await toolCall(pi, `rm -rf ${repo}/file${i}`);
    assert(listings === 1, "repeated deletions reuse the worktree listing");
  } finally {
    rmSync(cacheBase, { recursive: true, force: true });
  }
}

console.log(`\nexit ${exit}`);
process.exit(exit);
