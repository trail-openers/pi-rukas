#!/usr/bin/env bun
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { directOutcome, directDeps } from "../src/lean-direct-handler.ts";
import { leanSeed } from "../src/lean/command.ts";
import { runLean } from "../src/lean/engine.ts";
import { leanStateFile } from "../src/lean/state.ts";
import { specifyBranch, specifyWorktreePath } from "../src/lean/specify-tree.ts";
import { emptyRunningState } from "../src/progress.ts";
import { childReply } from "./lib/lean-direct-child-turn.ts";
import { gitExec, spawnGit } from "./lib/lean-direct-git.ts";
import { BODY, fakeGhDir, originRepo, withStubForge } from "./lib/lean-seed-fixtures.ts";

const issue = 3052;
const repository = originRepo();
try {
  const seed = await leanSeed(repository.repoRoot);
  const branch = specifyBranch("", issue);
  const wt = specifyWorktreePath(repository.repoRoot, issue);
  mkdirSync(path.dirname(wt), { recursive: true });
  spawnGit(repository.repoRoot, "worktree", "add", "-q", "-b", branch, wt, "main");
  const budget = new AbortController();
  let dispatches = 0;
  const result = await withStubForge(fakeGhDir(BODY), () =>
    runLean({
      repoRoot: repository.repoRoot,
      issue,
      seed: { version: seed.version, baseSha: seed.baseSha, branch },
      now: () => 1_700_000_000_000,
      handlers: {
        ready: async () => ({ kind: "ok" }),
        direct: (ctx) =>
          directOutcome(ctx, {
            ...directDeps(false, repository.repoRoot, ctx),
            exec: (cmd, opts) => gitExec(cmd, opts),
            arm: () => ({ opts: { signal: budget.signal }, fired: () => undefined }),
            dispatch: async (spec, opts) => {
              dispatches++;
              opts.onProgress?.({ ...emptyRunningState(spec.role), done: false });
              if (dispatches === 1) budget.abort();
              return childReply({});
            },
          }),
        handback: async () => ({ kind: "done", posted: true }),
      },
    }),
  );
  const record = JSON.parse(readFileSync(leanStateFile(repository.repoRoot, issue), "utf8")) as {
    steps?: Array<{ state?: string; outcome?: { kind?: string; dispatches?: unknown[] } }>;
  };
  const direct = record.steps?.find((step) => step.state === "direct");
  assert.equal(result.state, "handed-back");
  assert.equal(direct?.outcome?.kind, "fell-through");
  assert.equal(direct?.outcome?.dispatches?.length, 2);
} finally {
  repository.dispose();
}
