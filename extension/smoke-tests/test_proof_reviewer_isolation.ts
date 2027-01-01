#!/usr/bin/env bun
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { mock } from "bun:test";

const root = mkdtempSync(path.join(tmpdir(), "proof-reviewer-isolation-"));
const repo = path.join(root, "repo");
const originalCwd = process.cwd();
const originalCwdFn = process.cwd;
const originalSkills = process.env.PI_ENSEMBLE_SKILLS_DIR;
const originalLedger = process.env.PI_ENSEMBLE_REVIEW_LEDGER_FILE;
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

try {
  git(root, "init", "-q", repo);
  git(repo, "config", "user.email", "proof@example.com");
  git(repo, "config", "user.name", "Proof");
  writeFileSync(path.join(repo, "a.txt"), "committed\n");
  git(repo, "add", "a.txt");
  git(repo, "commit", "-q", "-m", "base");
  git(repo, "checkout", "-q", "--detach");
  writeFileSync(path.join(repo, "a.txt"), "uncommitted\n");

  process.env.PI_ENSEMBLE_SKILLS_DIR = path.join(originalCwd, "skill");
  process.env.PI_ENSEMBLE_REVIEW_LEDGER_FILE = path.join(root, "ledger.json");
  process.cwd = () => repo;

  const realDeck = await import("../src/dispatch-deck.ts");
  mock.module(new URL("../src/dispatch-deck.ts", import.meta.url).href, () => ({
    ...realDeck,
    startEntry: () => {},
    updateEntry: () => {},
    clearEntry: () => {},
    startBatchEntry: () => {},
    updateBatchProgress: () => {},
    clearBatchEntry: () => {},
  }));
  const realLedger = await import("../src/lens-ledger.ts");
  mock.module(new URL("../src/lens-ledger.ts", import.meta.url).href, () => ({
    ...realLedger,
    lensPatchIdentityOf: () => async () => undefined,
    writeLensLedgerEntry: async () => ({ recorded: false as const, reason: "proof" }),
  }));

  const { runLensReview } = await import("../src/lens-review.ts");
  const { runWithReviewerTree } = await import("../src/spawn-reviewer-isolation.ts");
  const diff = execFileSync("git", ["diff"], { cwd: repo, encoding: "utf8" });
  let reviewedFile = "";
  const lensChild = async (childOpts: {
    lens: { name: string };
    opts: { cwd?: string };
  }) => {
    const result = await runWithReviewerTree(
      { role: "code-review-specialist", cwd: childOpts.opts.cwd, prompt: "" },
      async (relocated) => {
        reviewedFile = readFileSync(
          path.join(relocated.cwd ?? process.cwd(), "a.txt"),
          "utf8",
        );
        return { ok: true } as never;
      },
    );
    void result;
    return {
      lens: childOpts.lens.name,
      ok: true,
      ms: 0,
      startMs: 0,
      findings: [],
      attempts: 1,
      blocked: false,
      summary: "clean",
    };
  };
  await runLensReview({ diff, full: true, lensChildFn: lensChild });
  assert.equal(
    reviewedFile,
    "uncommitted\n",
    "a default working-tree review must not relocate its lenses to a committed-only tree",
  );

  reviewedFile = "";
  await runLensReview({
    diff,
    full: true,
    cwd: repo,
    callerCwd: undefined,
    lensChildFn: lensChild,
  });
  assert.equal(
    reviewedFile,
    "uncommitted\n",
    "a wrapper-bound default review must not activate reviewer isolation",
  );
} finally {
  process.cwd = originalCwdFn;
  if (originalSkills === undefined) delete process.env.PI_ENSEMBLE_SKILLS_DIR;
  else process.env.PI_ENSEMBLE_SKILLS_DIR = originalSkills;
  if (originalLedger === undefined) delete process.env.PI_ENSEMBLE_REVIEW_LEDGER_FILE;
  else process.env.PI_ENSEMBLE_REVIEW_LEDGER_FILE = originalLedger;
  rmSync(root, { recursive: true, force: true });
}
