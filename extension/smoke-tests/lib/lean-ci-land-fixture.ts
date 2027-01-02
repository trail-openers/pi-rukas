/**
 * lib/lean-ci-land-fixture — the log shape `ci` and `land` arrive on, for real.
 *
 * Both steps read the same two facts off the step log: the newest decided
 * `direct` step's `directHead` (landed only while `PI_ENSEMBLE_LEAN_DIRECT_LAND`
 * is `1`, which this module sets), and (for `ci`) the `publish` step's `prUrl`.
 * Those fields are step-owned and shape-checked by `state-outcome.ts`, so a case
 * that hand-builds them is testing a record the loader would refuse. This module
 * builds the log the way a run writes it: in a real temp git repo, on a real
 * branch, whose HEAD holds a real commit whose oid the `direct` step records.
 *
 * The repo is deliberately minimal. Neither step judges the tree (that is
 * `verify`'s job, and `test-lean-verify.ts` owns it); both judge a COMMIT OID
 * and a forge answer. So the fixture spends its effort on the two claims that
 * are load-bearing here — a real 40-hex head on the log, and a real PR URL —
 * and injects everything else.
 *
 * **One thing it does not inject: the worktree.** `ci` runs its full tier FROM
 * DISK in `.worktrees/lean-<issue>` and re-reads that tree's HEAD, branch and
 * porcelain before it will run (`assertDiskAtVerifiedHead`). A fixture that
 * only `mkdir`s the directory gives the step no checkout to report, so every
 * case that expects the tier to run dies on "no readable head" — and, worse,
 * a recorder that answers HEAD for it can answer *anything* and stay green.
 * So the fixture creates the worktree with real `git worktree add` at the
 * commit the `verify` step records, exactly the way production does, and hands
 * the oids back so a case can assert what the tree really holds rather than
 * what it was told to say.
 */

/** A certificate every reading of which is clean for `head`: the one `land` merges on. */
export function cleanCertificate(head: string): DirectCertificate {
  const shas = { direct: head, gate: head, reviewed: head, published: head, origin: head, worktree: head, pr: null };
  return certify({
    head,
    gate: {
      from: "direct",
      head,
      verdict: "green",
      cut: false,
      certifySwitchedOff: false,
      legSeconds: { roster: 1 },
      roster: { total: 1, failed: 0, baseVersionRed: 0, editedFiles: [] },
    },
    criteria: { commands: {}, manual: 0, test: 1 },
    review: {
      switchedOff: false,
      complete: true,
      refMoved: false,
      blocking: 0,
      unproven: 0,
      refused: 0,
      witnesses: null,
    },
    autoMerge: true,
    authorAllowed: null,
    gateFiles: [],
    shas,
  } as CertificateFacts);
}

// The landing route is the only route `ci` and `land` run on, and the switch is
// read at call time, so the fixture turns it on for every case that imports it.
process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND = "1";

import { spawnSync } from "node:child_process";
import { type CertificateFacts, type DirectCertificate, certify } from "../../src/lean-direct-certificate.ts";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isFullCommitSha } from "../../src/commit-sha.ts";
import type { HandlerCtx } from "../../src/lean/engine.ts";
import type { Outcome, Step } from "../../src/lean/state.ts";
import { createRun } from "../../src/lean/state.ts";
import { gitTestEnv } from "./git-test-env.ts";

/** Temp dirs this module made; the caller removes them at the end of the run. */
export const ROOTS: string[] = [];

/** The forge's answer for the PR this fixture's publish step recorded. */
export const PR_NUMBER = 77;
export const PR_URL = `https://github.com/o/r/pull/${String(PR_NUMBER)}`;

function gitEnv(): Record<string, string> {
  return {
    ...gitTestEnv(),
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@t",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@t",
  };
}

/** git in `dir`, with an identity in the child's environment. */
export function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: gitEnv() });
  if (r.status !== 0)
    throw new Error(`git ${args.join(" ")} failed in ${dir}: ${(r.stderr ?? "").trim()}`);
  return (r.stdout ?? "").trim();
}

export interface CiLandLog {
  repoRoot: string;
  /** The commit the `verify` step's green is a claim about — a real oid. */
  head: string;
  /** What the branch is called, so a case can assert the step looked there. */
  branch: string;
  /** `.worktrees/lean-<issue>` — the tree `ci` reads and runs its tier in. */
  worktree: string;
  /** The oid the worktree's HEAD really holds (a real `git rev-parse`). */
  worktreeHead: string;
  /** Move the context's clock on by `ms`. Always present: the recorders' injected
   *  `sleep` calls it, so a poll whose bound the case forgot to make reachable
   *  hangs on a frozen clock instead of burning a real 60 s per poll. */
  tick: (ms: number) => void;
  ctx: HandlerCtx;
}

/** A second real commit, so a case can put the worktree on a commit that exists. */
function secondCommit(repoRoot: string): string {
  writeFileSync(path.join(repoRoot, "src/other.ts"), "export const other = 2;\n");
  git(repoRoot, "add", "-A");
  git(repoRoot, "commit", "-q", "-m", "chore: a commit the run never certified");
  return git(repoRoot, "rev-parse", "HEAD");
}

/**
 * Put a real checkout at the path `ci` will read, at the oid it must find.
 *
 * `git worktree add --detach <path> <oid>` is the production shape (`worktree.ts`
 * `worktreeCreate`), and it is the only shape that gives the tree a HEAD git can
 * read. Then HEAD is put back on the run's branch at that same commit, because
 * `ci` refuses a detached tree and a real run's tree is not detached.
 */
function materialiseWorktree(
  repoRoot: string,
  issue: number,
  oid: string,
  branch: string,
): { wt: string; head: string } {
  const wt = path.join(repoRoot, ".worktrees", `lean-${String(issue)}`);
  git(repoRoot, "worktree", "add", "--detach", wt, oid);
  git(wt, "checkout", "-q", "-B", branch, oid);
  return { wt, head: git(wt, "rev-parse", "HEAD") };
}

/**
 * A repo at a real commit, plus the log a run carries when it arrives at `ci`
 * or `land`: verified green at that commit, published at `PR_URL`.
 *
 * `head` overrides the recorded verified head — the case where the PR has moved
 * off what the gate certified. It is a string, not a real commit, on purpose:
 * the step's job is the EQUALITY of two oids, and an oid the repo has never
 * held is the most unequal thing available.
 */
export function ciLandLog(
  issue: number,
  opts: {
    /** Drop the verified head entirely (the log says nothing was certified). */
    noVerifiedHead?: boolean;
    /** The oid the verify step records, in place of the repo's own head. */
    verifiedHead?: string;
    /** Drop the publish step (nothing was ever opened on the forge). */
    noPr?: boolean;
    /** Leave the worktree an empty directory — no checkout, so no head to report. */
    noWorktree?: boolean;
    /** Start the context's clock here instead of at the frozen `4`, and give the
     *  case a `tick` that moves it. A `ci` that POLLS the forge bounds its wait on
     *  this clock and advances it only through the injected `sleep`, so every
     *  waiting case must ask for a moving clock: a frozen one can never cross the
     *  bound and the poll reads the forge forever. Non-waiting cases leave it
     *  frozen, which is what keeps a step that reads time from seeing a wall clock. */
    clockMs?: number;
    /** Check the worktree out at this oid instead of the certified head. Pass
     *  `"other"` for a real second commit in the repo (a genuine `git checkout`
     *  of something else), rather than an oid the repo has never held. */
    worktreeHead?: string;
    /** Detach the worktree's HEAD from the run's branch, keeping the commit. */
    detached?: boolean;
    /** Write this untracked file into the tree, so the porcelain is not empty. */
    dirtyFile?: string;
    /** A committed `.pi/verify-cmd`, used by the production fallback reader. */
    verifyCmd?: string;
    /** A different fallback at the base, to prove which commit the reader uses. */
    baseVerifyCmd?: string;
    /** A committed `.pi/work.json`, for a config beside the fallback file. */
    workJson?: object;
    /** The run's frozen contract: the path, the bytes the run's HEAD holds, and the
     *  DIFFERENT bytes the run's `baseSha` holds there. Both are real commits and the
     *  step log records the head's sha256, so a baseline probe reads a base whose copy
     *  of this test is not the shape the run is held to — `baseCarriedFrozen`'s `red`,
     *  the only answer that lets a probe reach its tier. With nothing frozen the probe
     *  answers `carries-nothing` instead. */
    frozenFile?: { path: string; bytes: string; baseBytes: string };
  } = {},
): CiLandLog {
  const repoRoot = mkdtempSync(path.join(tmpdir(), "lean-ci-land-"));
  ROOTS.push(repoRoot);
  git(repoRoot, "init", "-q", "-b", "main");
  mkdirSync(path.join(repoRoot, "src"), { recursive: true });
  writeFileSync(path.join(repoRoot, "src/retry.ts"), "export const retry = () => 1;\n");
  const baseVerifyCmd = opts.baseVerifyCmd ?? opts.verifyCmd;
  if (baseVerifyCmd !== undefined || opts.workJson !== undefined) {
    mkdirSync(path.join(repoRoot, ".pi"), { recursive: true });
    if (baseVerifyCmd !== undefined)
      writeFileSync(path.join(repoRoot, ".pi/verify-cmd"), baseVerifyCmd);
    if (opts.workJson !== undefined)
      writeFileSync(path.join(repoRoot, ".pi/work.json"), JSON.stringify(opts.workJson));
  }
  // The base commit, holding whatever the case says the contract looked like BEFORE
  // this run. It is a real commit the repo holds, which a baseline probe must be able
  // to check out — a fabricated sha is `unusable`.
  if (opts.frozenFile !== undefined) {
    const target = path.join(repoRoot, opts.frozenFile.path);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, opts.frozenFile.baseBytes, { mode: 0o755 });
  }
  git(repoRoot, "add", "-A");
  git(repoRoot, "commit", "-q", "-m", "chore: the base commit");
  const baseCommit = git(repoRoot, "rev-parse", "HEAD");
  if (opts.verifyCmd !== undefined && opts.baseVerifyCmd !== undefined) {
    writeFileSync(path.join(repoRoot, ".pi/verify-cmd"), opts.verifyCmd);
    git(repoRoot, "add", ".pi/verify-cmd");
    git(repoRoot, "commit", "-q", "-m", "test: change the committed fallback");
  }
  // The run's own commit, which REWRITES the contract into its frozen shape: the base
  // holds other bytes at that path, which is the probe's `red`.
  if (opts.frozenFile !== undefined) {
    writeFileSync(path.join(repoRoot, opts.frozenFile.path), opts.frozenFile.bytes, {
      mode: 0o755,
    });
    git(repoRoot, "add", "-A");
    git(repoRoot, "commit", "-q", "-m", "test: the run freezes its contract");
  }
  const head = git(repoRoot, "rev-parse", "HEAD");
  const branch = `lean/issue-${String(issue)}`;
  git(repoRoot, "branch", branch, head);

  // The tree `ci` reads and runs its tier in. It is a real checkout at the head
  // the `verify` step records — not an `mkdir` — because a fabricated head the
  // repo has never held cannot be checked out, and a step that runs from disk
  // must have a disk to run from.
  const certified = opts.noVerifiedHead === true ? head : (opts.verifiedHead ?? head);
  // "Someone checked out another commit" is a case about a tree that moved, so it
  // gets a commit that really exists. A fabricated oid cannot be checked out at
  // all, which is exactly why the fabricated-`verifiedHead` path above stays a
  // pure string: that case is about OID EQUALITY, not about a disk.
  const otherCommit = opts.worktreeHead === "other" ? secondCommit(repoRoot) : undefined;
  const requested = otherCommit ?? (opts.worktreeHead === "other" ? head : opts.worktreeHead);
  const checkoutAt = requested ?? (isFullCommitSha(certified) ? certified : head);
  let wt = path.join(repoRoot, ".worktrees", `lean-${String(issue)}`);
  let worktreeHead = "";
  if (opts.noWorktree === true) {
    mkdirSync(wt, { recursive: true });
  } else {
    const made = materialiseWorktree(repoRoot, issue, checkoutAt, branch);
    wt = made.wt;
    worktreeHead = made.head;
    if (opts.detached === true) git(wt, "checkout", "-q", "--detach", made.head);
    if (opts.dirtyFile !== undefined)
      writeFileSync(path.join(wt, opts.dirtyFile), "written by hand, held by no commit\n");
  }

  const steps: Step[] = [
    { key: `${String(issue)}:ready:0`, state: "ready", startedAt: 1, outcome: { kind: "ok" } },
    {
      key: `${String(issue)}:direct:0`,
      state: "direct",
      startedAt: 2,
      outcome: {
        kind: "delivered",
        directHead: opts.noVerifiedHead === true ? undefined : (opts.verifiedHead ?? head),
      },
    },
  ];
  if (opts.noPr !== true)
    steps.push({
      key: `${String(issue)}:publish:0`,
      state: "publish",
      startedAt: 3,
      outcome: { kind: "ok", prUrl: PR_URL, publishedHead: head },
    });

  // The review `land` merges on: complete, on the head the verify step records (#2795).
  steps.push({
    key: `${String(issue)}:review:0`,
    state: "review",
    startedAt: 4,
    outcome: {
      kind: "done",
      directCertificate: cleanCertificate(opts.verifiedHead ?? head),
    },
  });

  const run0 = createRun({
    issue,
    version: "test",
    models: {},
    baseSha: baseCommit,
    branch,
  });
  // The default clock is FROZEN at 4: a step that reads time must not find a
  // running wall clock under a test. A polling case asks for `clockMs` and gets
  // the same clock with a handle on it; a case that waits without asking hangs
  // rather than sleeping for real, which is the loud failure the suite wants.
  let clockMs = opts.clockMs ?? 4;
  return {
    repoRoot,
    head,
    branch,
    worktree: wt,
    worktreeHead,
    ...(opts.clockMs === undefined ? {} : { clockMs: opts.clockMs }),
    tick: (ms: number) => (clockMs += ms),
    ctx: {
      repoRoot,
      issue,
      run: { ...run0, steps },
      steps,
      stepKey: `${String(issue)}:land:0`,
      now: () => clockMs,
    },
  };
}
