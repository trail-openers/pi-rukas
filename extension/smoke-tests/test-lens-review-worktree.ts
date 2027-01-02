#!/usr/bin/env bun
/** Real-worktree range and working-directory coverage for lens review. */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { mock } from "bun:test";
import { setupSpawnGuard } from "./test-helpers.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { isolateLedger } from "./lib/review-ledger-test-helpers.ts";

setupSpawnGuard();
isolateLedger();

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
const realRegistry = await import("../src/async-jobs-registry.ts");
mock.module(new URL("../src/async-jobs-registry.ts", import.meta.url).href, () => ({
  ...realRegistry,
  childHandles: new Map(),
  registerChildHandle: () => {},
  setOrchestratorActiveChild: () => {},
  markOrchestrator: () => {},
}));

const { runLensReview } = await import("../src/lens-review.ts");

const env = gitTestEnv();
function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
}
function gitRaw(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, env, encoding: "utf8" });
}

let exit = 0;
function assert(condition: boolean, message: string) {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}
function eq(actual: unknown, expected: unknown, message: string) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  assert(a === e, `${message} — got ${a}, expected ${e}`);
}

const root = mkdtempSync(path.join(tmpdir(), "pi-lens-worktree-"));
const priorSkills = process.env.PI_ENSEMBLE_SKILLS_DIR;
process.env.PI_ENSEMBLE_SKILLS_DIR = path.resolve(new URL("../../skill", import.meta.url).pathname);

try {
  const origin = path.join(root, "origin.git");
  const main = path.join(root, "main");
  const linked = path.join(root, "linked");
  const elsewhere = path.join(root, "elsewhere");
  mkdirSync(elsewhere);
  git(root, "init", "-q", "--bare", origin);
  git(root, "clone", "-q", origin, main);
  git(main, "config", "user.email", "t@t");
  git(main, "config", "user.name", "T");
  writeFileSync(path.join(main, "base.txt"), "base\n");
  git(main, "add", "base.txt");
  git(main, "commit", "-q", "-m", "base");
  git(main, "branch", "-M", "main");
  git(main, "push", "-q", "-u", "origin", "main");
  git(main, "remote", "set-head", "origin", "main");
  const base = git(main, "rev-parse", "main");

  git(main, "checkout", "-q", "-b", "feature/review");
  writeFileSync(path.join(main, "feature.txt"), "feature\n");
  git(main, "add", "feature.txt");
  git(main, "commit", "-q", "-m", "feature");
  const head = git(main, "rev-parse", "HEAD");
  git(main, "checkout", "-q", "main");
  git(main, "worktree", "add", "-q", "-b", "unrelated", linked, "main");
  git(main, "checkout", "-q", "-b", "other", "main");
  const expected = gitRaw(main, "diff", `${base}...${head}`);

  const cleanChild = async (childOpts: {
    lens: { name: string };
    opts: { diff: string; cwd?: string; reviewedHeadSha?: string };
  }) => ({
    lens: childOpts.lens.name,
    ok: true,
    ms: 0,
    startMs: Date.now(),
    findings: [],
    attempts: 1,
    blocked: false,
    summary: "clean",
  });

  const withoutProcessCwd = async <T>(fn: () => Promise<T>): Promise<T> => {
    const original = process.cwd;
    process.cwd = () => {
      throw new Error("unexpected process.cwd fallback");
    };
    try {
      return await fn();
    } finally {
      process.cwd = original;
    }
  };

  const diffs: string[] = [];
  const childCwds: Array<string | undefined> = [];
  const originalCwd = process.cwd;
  let cwdReads = 0;
  process.cwd = () => {
    cwdReads += 1;
    return cwdReads === 1 ? main : elsewhere;
  };
  let summary;
  let ledgerWrite: Promise<unknown> | undefined;
  try {
    summary = await runLensReview({
      base,
      head,
      full: true,
      lensChildFn: async (childOpts) => {
        diffs.push(childOpts.opts.diff);
        childCwds.push(childOpts.opts.cwd);
        return cleanChild(childOpts);
      },
      onLedgerWrite: (write) => {
        ledgerWrite = write;
      },
    });
  } finally {
    process.cwd = originalCwd;
  }
  await ledgerWrite;
  eq(diffs.length > 0, true, "the bound review reaches the lens fan-out");
  assert(diffs.every((diff) => diff === expected), "the default cwd is bound before any git read");
  assert(
    childCwds.every((cwd) => cwd === undefined),
    "a default review leaves the child cwd absent so reviewer isolation is not activated",
  );
  eq(summary.reviewedHead, head, "the ledger head is the requested head commit");
  eq(cwdReads, 1, "the run resolves process.cwd once");

  for (const cwd of [linked, main]) {
    const received: string[] = [];
    const receivedCwds: Array<string | undefined> = [];
    const receivedHeadShas: Array<string | undefined> = [];
    let write: Promise<unknown> | undefined;
    const result = await runLensReview({
      base,
      head,
      cwd,
      full: true,
      lensChildFn: async (childOpts) => {
        received.push(childOpts.opts.diff);
        receivedCwds.push(childOpts.opts.cwd);
        receivedHeadShas.push(childOpts.opts.reviewedHeadSha);
        return cleanChild(childOpts);
      },
      onLedgerWrite: (w) => {
        write = w;
      },
    });
    await write;
    assert(received.length > 0 && received.every((diff) => diff === expected), `base...head is byte-identical from ${path.basename(cwd)}`);
    assert(
      receivedCwds.length > 0 && receivedCwds.every((childCwd) => childCwd === cwd),
      `an explicit cwd stays caller-named for ${path.basename(cwd)}`,
    );
    assert(
      receivedHeadShas.length > 0 && receivedHeadShas.every((sha) => sha === head),
      `every lens receives the explicit reviewed head, not the cwd HEAD, from ${path.basename(cwd)}`,
    );
    eq(result.reviewedHead, head, `the head identity is resolved from ${path.basename(cwd)}`);
  }

  const deltaDiffs: string[] = [];
  const deltaContexts: string[] = [];
  let deltaWrite: Promise<unknown> | undefined;
  await runLensReview({
    since: base,
    base,
    head,
    cwd: linked,
    lensChildFn: async (childOpts) => {
      deltaDiffs.push(childOpts.opts.diff);
      deltaContexts.push(childOpts.opts.fullContext ?? "");
      return cleanChild(childOpts);
    },
    onLedgerWrite: (w) => {
      deltaWrite = w;
    },
  });
  await deltaWrite;
  const expectedDelta = gitRaw(linked, "diff", `${base}..${head}`);
  assert(
    deltaDiffs.length > 0 && deltaDiffs.every((diff) => diff === expectedDelta),
    "the delta read uses the bound worktree cwd",
  );
  assert(
    deltaContexts.length > 0 && deltaContexts.every((context) => context.includes(expected)),
    "the delta orientation read uses the same bound cwd",
  );

  let advisoryWrite: Promise<unknown> | undefined;
  const advisory = await withoutProcessCwd(() => runLensReview({
    diff: "pasted diff",
    base,
    head,
    cwd: linked,
    full: true,
    lensChildFn: async (childOpts) => ({
      ...cleanChild(childOpts),
      findings: [
        {
          lens: childOpts.lens.name,
          severity: "LOW",
          path: "feature.txt",
          line: 1,
          title: "range read probe",
          description: "",
          suggestion: "",
        },
      ],
    }),
    onLedgerWrite: (w) => {
      advisoryWrite = w;
    },
  }));
  await advisoryWrite;
  eq(advisory.findings.length, 1, "the advisory probe reaches the findings merge");
  assert(
    !advisory.memoryNote?.includes("changed lines could not be read"),
    "the advisory range read does not fall back to another tree",
  );

  let badChildren = 0;
  let badWrite: Promise<unknown> | undefined;
  const bad = await runLensReview({
    base,
    head: "missing/review-head",
    cwd: linked,
    full: true,
    lensChildFn: async (childOpts) => {
      badChildren += 1;
      return cleanChild(childOpts);
    },
    onLedgerWrite: (w) => {
      badWrite = w;
    },
  });
  await badWrite;
  eq(bad.verdict, "REVIEW_INCOMPLETE", "an unreadable range refuses the review");
  assert(JSON.stringify(bad).includes("missing/review-head"), "the refusal names the failing ref");
  eq(badChildren, 0, "an unreadable range never runs lenses");

  let badBaseChildren = 0;
  let badBaseWrite: Promise<unknown> | undefined;
  const badBase = await runLensReview({
    base: "missing/review-base",
    head,
    cwd: linked,
    full: true,
    lensChildFn: async (childOpts) => {
      badBaseChildren += 1;
      return cleanChild(childOpts);
    },
    onLedgerWrite: (w) => {
      badBaseWrite = w;
    },
  });
  await badBaseWrite;
  eq(badBase.verdict, "REVIEW_INCOMPLETE", "an unreadable base ref refuses the review");
  assert(JSON.stringify(badBase).includes("missing/review-base"), "the base refusal names the failing ref");
  eq(badBaseChildren, 0, "an unreadable base ref never runs lenses");

  let emptyChildren = 0;
  let emptyWrite: Promise<unknown> | undefined;
  const empty = await runLensReview({
    base,
    head: base,
    cwd: linked,
    full: true,
    lensChildFn: async (childOpts) => {
      emptyChildren += 1;
      return cleanChild(childOpts);
    },
    onLedgerWrite: (w) => {
      emptyWrite = w;
    },
  });
  await emptyWrite;
  eq(empty.verdict, "REVIEW_INCOMPLETE", "an empty range remains refused");
  assert(JSON.stringify(empty).includes("empty diff"), "the empty-range refusal stays explicit");
  eq(emptyChildren, 0, "an empty range never runs lenses");
} finally {
  if (priorSkills === undefined) delete process.env.PI_ENSEMBLE_SKILLS_DIR;
  else process.env.PI_ENSEMBLE_SKILLS_DIR = priorSkills;
  rmSync(root, { recursive: true, force: true });
}

console.log(`\nexit ${exit}`);
process.exit(exit);
