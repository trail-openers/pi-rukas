/**
 * lib/lean-blocked-single-claim-run — the full-run harness the widened claim invitation is judged on: one lean
 * run whose `build` child files `report_blocked` for a SINGLE frozen test, driven through the real `runLean`
 * and the real phase-1 handlers.
 *
 * `test-lean-blocked-single-claim.ts` uses it for the two shapes the issue says must be told apart by the
 * driver's own re-run and not by the child's words: a frozen test that CANNOT pass for any implementation the
 * statement describes (the claim is honoured, the run buys its one repair round, and the build resumes), and a
 * frozen test that is RIGHT and merely unfinished (the driver's re-run is still red, so the claim is honoured,
 * and the repair judge refuses the replacement that would weaken the oracle). A claim for a frozen file that
 * PASSES at the builder's head is refused exactly as the release refused it.
 *
 * It differs from `lib/lean-oracle-repair-scenario.ts` in one thing: this file's frozen file is
 * UNSATISFIABLE — no implementation the statement describes makes it green — which is the shape the field
 * sample never produced (no cell entered the repair round). The repair scenario's frozen file is the ordinary
 * red test, green once the builder ships the implementation. Real git, the real `sh {file}` runner, and the
 * real judge running in a real checkout of the run's base. Only the model is faked: each child writes bytes
 * into its tree and declares its tool calls, and comments are recorded, never posted.
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execp } from "../../src/exec.ts";
import { leanIssueResult } from "../../src/headless/work-lean-result.ts";
import type { ResultFailure } from "../../src/headless/failure.ts";
import { buildOutcome } from "../../src/lean/build.ts";
import type { BuildDeps } from "../../src/lean/build.ts";
import { handlersFor, leanSeed } from "../../src/lean/command.ts";
import { defaultConfig } from "../../src/lean/config.ts";
import type { LeanHandlers } from "../../src/lean/engine.ts";
import { runLean } from "../../src/lean/engine.ts";
import { setLeanCommentPoster } from "../../src/lean/io.ts";
import { NO_HOOKS } from "../../src/lean/submodule-reads.ts";
import { BLOCKED_REPORTER_PATH } from "../../src/lean/build-blocked-reporter.ts";
import { ensureSpecifyWorktreeWithProvision } from "../../src/lean/specify-tree.ts";
import type { RepairRoundDeps } from "../../src/oracle-repair-dispatch.ts";
import { REPAIR_HEADING } from "../../src/oracle-repair-brief.ts";
import { specifyOutcome } from "../../src/lean/specify.ts";
import type { SpecifyDeps } from "../../src/lean/specify.ts";
import type { Outcome, Step } from "../../src/lean/state.ts";
import { leanStateFile } from "../../src/lean/state.ts";
import { repairOutcome } from "../../src/lean/repair.ts";
import { withRepairBaseTree } from "../../src/oracle-repair-wiring.ts";
import type { BudgetOpts } from "../../src/lean/step-budget.ts";
import type { DispatchResult, DispatchSpec } from "../../src/types.ts";
import { withEnv } from "./env-scope.ts";
import { BODY, fakeGhDir, originRepo, withStubForge } from "./lean-seed-fixtures.ts";
import { FIXED_NOW, goldenGitEnv } from "./lean-specify-off-golden.ts";

/** The issue the runs carry. */
export const CLAIM_ISSUE = 2780;
/** The path of the arm records, relative to `smoke-tests/`. */
export const CLAIM_FIXTURE = "fixtures/lean-state/blocked-single-claim-off-2680.json";

/** The frozen acceptance test the run freezes. */
export const FROZEN_REL = "tests/AC1-retry.test.sh";
/** The implementation the ordinary frozen test is red against at the base. */
export const SRC_REL = "src/retry.ts";
export const SRC_BYTES = "export const retry = () => { throw new Error('not-implemented'); };\n";
/** The implementation the builder may write: the shape the statement describes. */
export const IMPLEMENTED = "export const retry = () => 1;\n";

/**
 * The second frozen path a repair case uses. The judge reads each named file's ORIGINAL out of the run's
 * base commit (`oracle-repair-judge.ts: readOriginal`), so the file a round is asked to correct has to exist
 * there — and it cannot be `tests/AC1-retry.test.sh`, because `specify` runs its candidates red against the
 * base and would refuse to re-freeze a file the base already holds. So the wrong test lives here, committed at
 * the base and claimed by the builder, while the ordinary test at `FROZEN_REL` is what `specify` freezes.
 */
export const WRONG_REL = "tests/AC9-wrong.test.sh";

/** The ORDINARY frozen test: red while the source still says `not-implemented`, green once it is implemented.
 *  It names its own path, which is what makes the runner's verdict a real `red`. */
export const ORDINARY_FROZEN =
  '#!/bin/sh\nif grep -q not-implemented src/retry.ts; then echo "not ok - tests/AC1-retry.test.sh" 1>&2; exit 1; fi\nexit 0\n';

/** The WRONG frozen test: it prints a failing case and exits non-zero whatever the tree holds, so no
 *  implementation the statement describes can satisfy it. That is the fact the builder is invited to report,
 *  and the driver proves it by running the file on the builder's tree and watching the same red. */
export const UNSATISFIABLE_FROZEN =
  '#!/bin/sh\necho "not ok - tests/AC1-retry.test.sh" 1>&2\nexit 1\n';

/** A replacement the repair judge ACCEPTS: red at the base (its own check is unsatisfiable there) and it
 *  prints a case the frozen file never printed. */
export const RED_AT_BASE =
  '#!/bin/sh\nif grep -q not-implemented src/retry.ts; then echo "not ok - tests/AC1-retry.test.sh: AC1 returns the value" 1>&2; exit 1; fi\nexit 0\n';
/** A replacement the judge REFUSES: every case of it passes at the base, which is the weakened oracle. */
export const WEAKENED = '#!/bin/sh\necho "ok - tests/AC1-retry.test.sh"\nexit 0\n';

/** The builder's own words about the file it claims cannot pass. */
export const CLAIM_REASON = "the frozen assertion contradicts the problem statement";



/** The project's per-file runner, and where its tests live. */
const RUNNER = "sh {file}";
/** Writes a JUnit report the roster can enumerate, so the run-start rule accepts the shell runner. */
const ROSTER_CMD = "sh roster.sh {report}";
const TEST_DIR = "tests";
const TEST_GLOB = "*.test.sh";

/** What one child of the run does. */
export interface ClaimChildPlan {
  /** Bytes to leave at each path of the child's tree. */
  files?: Record<string, string>;
  /** The `submit_tests` calls to declare, in order. */
  submit?: Array<{ criterionId: string; testFiles: string[] }>;
  /** The frozen paths to report as unsatisfiable, with the child's reason. */
  blocked?: string[];
  /** The reason to file with a blocked claim (defaults to the builder's own words). */
  reason?: string;
}

/** What the repair seat was shown and what it declared. */
export interface ClaimRepairObservation {
  prompts: string[];
  treeFiles: string[][];
  /** Whether the round judged in a throwaway checkout of the run's base. */
  judgedInBaseCheckout: boolean;
}

/** What one run leaves behind. */
export interface ClaimRecord {
  state: string;
  code: number;
  reason: string;
  steps: { state: string; key: string; outcome?: unknown }[];
  comments: string[];
  failure?: ResultFailure;
  repair?: ClaimRepairObservation;
  /** The build step's own record: the claim it honoured, the red it ran, and what it refused. */
  build?: unknown;
  /** The persisted run record: which switches it started under, and what it billed. */
  stateFile?: { oracleRepair?: boolean; repairsSpent?: number };
}

/**
 * The decided `challenge:new-tests` row that puts a committed file into the run's frozen map, in the shape the
 * adversary's own round writes (`lean-build-fixture.ts` builds the same row for `extraFrozen`).
 */
function challengeStep(issue: number, rel: string, bytes: string): Step {
  return {
    key: `${String(issue)}:challenge:0`,
    state: "challenge",
    startedAt: 2,
    outcome: { kind: "new-tests", frozen: { [rel]: createHash("sha256").update(bytes).digest("hex") } },
  };
}

/**
 * The decided `challenge:new-tests` row for the file the builder claims, and the only file a repair round can
 * be asked to correct: `WRONG_REL`, committed at the base so the judge can read its original bytes.
 */
function wrongFrozenStep(issue: number, bytes: string): Step {
  return challengeStep(issue, WRONG_REL, bytes);
}

function mask(s: string): string {
  return s.replace(/\b[0-9a-f]{40}\b/g, "<sha>");
}

function put(wt: string, rel: string, text: string): void {
  const target = path.join(wt, rel);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, text);
  chmodSync(target, 0o755);
}

function harnessGit(dir: string, ...argv: string[]): string {
  const r = spawnSync("git", argv, {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...goldenGitEnv(),
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    },
  });
  if (r.status !== 0) throw new Error(`git ${argv.join(" ")}: ${(r.stderr ?? "").trim()}`);
  return (r.stdout ?? "").trim();
}

/** The builders: by default, one that gave up and reported the single file, with nothing in its tree the file
 *  could pass against. A list hands the rounds in order and the last entry answers every later round. */
const DEFAULT_BUILD_CHILD: ClaimChildPlan = { blocked: [FROZEN_REL], files: { [SRC_REL]: SRC_BYTES } };
/** The specify seat: it writes the frozen file and declares it, exactly as the repair scenario's does. */
const SPECIFY_CHILD: ClaimChildPlan = {
  files: { [FROZEN_REL]: ORDINARY_FROZEN },
  submit: [{ criterionId: "AC1", testFiles: [FROZEN_REL] }],
};

/** Drive one lean run whose builder files a single-file claim. */
export async function driveClaimRun(opts: {
  issue?: number;
  /** The builder's plan. */
  buildChild?: ClaimChildPlan;
  /** The specify seat's plan. */
  specifyChild?: ClaimChildPlan;
  /** The repair seat's plan: the bytes it submits as the replacement. */
  repairChild?: ClaimChildPlan;
  /** The knob: `"0"`, `"1"`, or `undefined` for the shipped default. */
  singleClaim?: string | undefined;
  /** Whether the round's repair round is bought at all: the repair switch, as the scenario passes it. */
  repairSwitch?: string | undefined;
  /** Whether the run's own gate says green (the default) or red afterwards. */
  verifyGreen?: boolean;
  /** A tool call to declare INSTEAD of the plan's blocked claim (`[]` for none): the negative control. */
  toolUses?: unknown[];
  /**
   * The bytes the run's BASE holds at `src/retry.ts`. The frozen file is red against the base — that is what
   * lets `specify` freeze it — so a case whose frozen file checks for something other than `not-implemented`
   * names the source the base must hold, and the builder leaves that source in place to keep its claim red at
   * the head too.
   */
  baseSource?: string;
  /**
   * Bytes to commit at the run's base for `WRONG_REL`, ALONGSIDE the file `specify` freezes, and to hand the
   * run as a seeded `challenge:new-tests` step so it enters the frozen map. Only a run whose SUBJECT is the
   * repair round asks for it: the judge reads each named file's ORIGINAL out of the base commit and
   * hash-checks it against the frozen record (`oracle-repair-judge.ts: readOriginal`), and no file `specify`
   * froze can be that file — `specify` proves candidates red against the base, so a frozen path has no base
   * copy to read. The builder claims THIS path, and its tree keeps it red: the same unfinished-source rule
   * that makes any blocked round honest.
   */
  baseFrozen?: string;
  /**
   * The bytes the builder's round leaves at `src/retry.ts`. A blocked round is a builder that GAVE UP, so the
   * default is the unfinished source: the anti-forgery gate runs the named file on this tree and honours the
   * claim only on the red it watches itself.
   */
  headSource?: string;
  /**
   * Steps to put in the log before the run's own: the shape a repair case uses to hand the run a second
   * frozen file — committed at the base, and recorded under a `challenge:new-tests` step the way the
   * adversary's round records one (see the module header on `WRONG_REL`).
   */
  preSteps?: Step[];
} = {}): Promise<ClaimRecord> {
  const issue = opts.issue ?? CLAIM_ISSUE;
  // The wrong-bytes file lives at a second path, so the ordinary test `specify` proves red and freezes is
  // never shadowed by a base copy of the same name (`baseFrozen`).
  const wrongRel = opts.baseFrozen === undefined ? FROZEN_REL : WRONG_REL;
  const repo = originRepo({
    // The failing source is part of the repo's FIRST commit: `specify` proves each candidate red against the
    // base, so the source the frozen test fails against has to be there when the base is pinned.
    workJson: {
      version: 1,
      verify: {
        fast: "true",
        test: RUNNER,
        testDir: TEST_DIR,
        testGlob: TEST_GLOB,
        // The roster is unconditional (#2657 retired its switch), so a shell runner that writes no JUnit
        // report has to name the command that does -- exactly what the run-start rule asks for.
        roster: ROSTER_CMD,
      },
    },
    files: {
      [SRC_REL]: opts.baseSource ?? SRC_BYTES,
      // The judge reads each named file's ORIGINAL bytes out of the run's base commit and hash-checks them
      // against the frozen record (`oracle-repair-judge.ts: readOriginal`), so a run that is to reach the
      // judge holds its frozen file as a base commit as well, and the specify child writes the same bytes.
      ...(opts.baseFrozen === undefined ? {} : { [WRONG_REL]: opts.baseFrozen }),
    },
  });
  const comments: string[] = [];
  const restore = setLeanCommentPoster(async (_issue, body) => {
    comments.push(body);
  });
  const repair: ClaimRepairObservation = { prompts: [], treeFiles: [], judgedInBaseCheckout: false };
  let record: ClaimRecord | undefined;
  let buildRounds = 0;
  let baseTreeUsed = false;
  try {
    const seed = await leanSeed(repo.repoRoot);
    if (seed.baseSha === "") throw new Error(`seed failed: ${seed.why ?? "no reason"}`);

    const run = (cmd: string, o?: Parameters<typeof execp>[1]) =>
      execp(cmd, { ...(o ?? {}), env: { ...goldenGitEnv(), ...(o?.env ?? {}) } });

    const dispatch = async (
      spec: DispatchSpec,
      o: { extraArgs?: readonly string[] } = {},
    ): Promise<DispatchResult> => {
      const isRepair = spec.prompt !== undefined && spec.prompt.includes(REPAIR_MARKER);
      const args = (o.extraArgs ?? []).join(" ");
      const isBuilder = args.includes(path.basename(BLOCKED_REPORTER_PATH));
      const plan: ClaimChildPlan = isRepair
        ? (opts.repairChild ?? {})
        : isBuilder
          ? {
              // A builder that gave up leaves the source UNFINISHED, so the named file is still red when the
              // driver re-runs it — see `headSource`.
              ...(opts.buildChild ?? DEFAULT_BUILD_CHILD),
              ...(opts.headSource === undefined
                ? {}
                : { files: { [SRC_REL]: opts.headSource } }),
            }
          : {
              ...(opts.specifyChild ?? SPECIFY_CHILD),
              // The frozen bytes are the case's, not the module default's: the record must hash exactly the
              // file `specify` wrote, or the judge's base-tree check refuses the round for the wrong reason.
              files: { [FROZEN_REL]: ORDINARY_FROZEN },
            };
      if (isBuilder) buildRounds += 1;
      const tree = spec.cwd as string;
      for (const [rel, text] of Object.entries(plan.files ?? {})) put(tree, rel, text);
      const toolUses: unknown[] = [];
      for (const s of plan.submit ?? []) {
        toolUses.push({ name: "submit_tests", arguments: { criterionId: s.criterionId, testFiles: s.testFiles } });
      }
      if (opts.toolUses !== undefined) {
        toolUses.push(...opts.toolUses);
      } else if (plan.blocked !== undefined) {
        toolUses.push({
          name: "report_blocked",
          arguments: {
            conflicts: plan.blocked.map((p) => ({ path: p, reason: plan.reason ?? CLAIM_REASON })),
          },
        });
      }
      if (isRepair) {
        repair.prompts.push(spec.prompt ?? "");
        repair.treeFiles.push(Object.keys(plan.files ?? {}));
      }
      return {
        role: spec.role,
        ok: true,
        text: "done",
        toolUses,
        ms: 1,
        exitCode: 0,
        usage: { input: 5, output: 6, cacheRead: 1, cacheWrite: 2, cost: 0.125, turns: 3 },
      };
    };

    const config = {
      ...defaultConfig(),
      verify: {
        fast: "true",
        test: RUNNER,
        testDir: TEST_DIR,
        testGlob: TEST_GLOB,
        // The roster is unconditional (#2657 retired its switch), so a shell runner that writes no JUnit
        // report has to name the command that does -- exactly what the run-start rule asks for.
        roster: ROSTER_CMD,
      },
    };
    const specifyDeps: SpecifyDeps = {
      exec: run,
      dispatch,
      fetchIssueBody: async () => BODY,
      loadConfig: async () => config,
      statReporter: async () => ({}),
    };
    const buildDeps = {
      exec: run,
      dispatch: (spec: DispatchSpec, o: { extraArgs?: readonly string[] }) => dispatch(spec, o),
      fetchIssueBody: async () => BODY,
      loadConfig: async () => config,
      statReporter: async () => ({}),
    } as unknown as BuildDeps;
    const repairDeps = {
      exec: run,
      dispatch: (spec, o) => dispatch(spec as DispatchSpec, o),
      ensureTree: (o) => ensureSpecifyWorktreeWithProvision(run, o),
      withBaseTree: <T,>(fn: (tree: string) => Promise<T>): Promise<T> => {
        baseTreeUsed = true;
        return withRepairBaseTree(run, repo.repoRoot, issue, seed.baseSha, fn);
      },
      loadConfig: async () => config,
      fetchIssueBody: async () => BODY,
    } as unknown as RepairRoundDeps;

    let buildRecord: unknown;
    const handlers: LeanHandlers = {
      ...handlersFor(repo.repoRoot, issue, {}, seed),
      specify: (ctx) => specifyOutcome(ctx, specifyDeps),
      build: async (ctx) => {
        const oc = await buildOutcome(ctx, buildDeps, false);
        buildRecord = JSON.parse(mask(JSON.stringify(oc)));
        return oc;
      },
      repair: (ctx) => repairOutcome(ctx, repairDeps, false),
      challenge: () => ({ kind: "none", reason: "no new tests offered", dispatches: [] }),
      verify: async () =>
        opts.verifyGreen === false
          ? { kind: "red", reason: "the repaired oracle failed its own assertion" }
          : {
              kind: "green",
              reason: "frozen tests and project tiers passed",
              verifiedHead: seed.baseSha,
            },
      publish: async () => ({ kind: "ok", prUrl: "https://example.invalid/pr/1" }),
      review: async () => ({ kind: "done" }),
      ci: async () => ({ kind: "green" }),
      land: async () => ({ kind: "merged" }),
    };

    await withEnv(
      {
        PI_ENSEMBLE_LEAN_BLOCKED_SINGLE_CLAIM: opts.singleClaim,
        PI_ENSEMBLE_LEAN_ORACLE_REPAIR: opts.repairSwitch,
        PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0",
        PI_ENSEMBLE_LEAN_BUILD_REASK: "0",
      },
      async () => {
        const result = await withStubForge(fakeGhDir(BODY), () =>
          runLean({
            repoRoot: repo.repoRoot,
            issue,
            handlers,
            seed: {
              version: seed.version,
              baseSha: seed.baseSha,
              oracleRepair: opts.repairSwitch !== "0",
              // The adversary's shape, because it is the shape the frozen map reads: a decided step whose
              // `frozen` record hashes the committed bytes. Without it the builder's claim for this path is
              // refused as a file the run never froze.
              ...(opts.baseFrozen === undefined
                ? {}
                : { steps: [challengeStep(issue, WRONG_REL, opts.baseFrozen)] }),
            },
            now: () => FIXED_NOW,
          }),
        );
        // The live step list is mutated after the run returns, so the log a caller reads is the one the LAST
        // step wrote — which holds every decided row except the step still in flight. Read the record off the
        // file, not the object, and the verdict a case asserts is bytes the machine wrote.
        const roundRan = result.run.steps.some((s) => s.state === "repair" && s.outcome !== undefined);
        const outcome = (o: Outcome | undefined): unknown =>
          o === undefined ? undefined : (JSON.parse(mask(JSON.stringify(o))) as unknown);
        const persisted = JSON.parse(
          readFileSync(leanStateFile(repo.repoRoot, issue), "utf8"),
        ) as Record<string, unknown>;
        const spent = (persisted.counters as Record<string, unknown>)?.repairsSpent;
        record = {
          state: result.run.state,
          code: result.code,
          reason: mask(result.run.result?.reason ?? ""),
          steps: ((persisted.steps as { state?: string; key?: string; outcome?: unknown }[] | undefined) ??
            result.run.steps).map((s) => ({
              state: s.state ?? "",
              key: s.key ?? "",
              outcome: s.outcome === undefined ? undefined : JSON.parse(mask(JSON.stringify(s.outcome))),
            })),
          comments: comments.map(mask),
          failure: leanIssueResult(result.run, result.code).failure,
          build: buildRecord,
          stateFile: {
            ...(persisted.oracleRepair === undefined
              ? {}
              : { oracleRepair: persisted.oracleRepair as boolean }),
            ...(spent === undefined ? {} : { repairsSpent: spent }),
          },
          ...(roundRan ? { repair: { ...repair, judgedInBaseCheckout: baseTreeUsed } } : {}),
        };
      },
    );
  } finally {
    restore();
    spawnSync("git", [...NO_HOOKS, "worktree", "prune"], {
      cwd: repo.repoRoot,
      encoding: "utf8",
      env: goldenGitEnv(),
    });
    rmSync(path.join(repo.repoRoot, ".worktrees"), { recursive: true, force: true });
    repo.dispose();
  }
  if (record === undefined) throw new Error("the run left no record");
  return record;
}

/** The heading a repair brief carries and no other brief contains; derived from the brief's own heading so the
 *  harness cannot route on a string the product no longer renders. */
export const REPAIR_MARKER = REPAIR_HEADING.replace(/^#+ +/, "");
