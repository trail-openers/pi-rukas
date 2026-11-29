/**
 * lib/lean-direct-on-arm — the fixtures the ON arm of #2676 drives, in one place.
 *
 * The on arm is one real `runLean` over a real temp repo and worktree whose git the case can write
 * to, with the model faked at the dispatch seam and every other step scripted. Three things have to
 * be true at once for that to mean anything, and each is a fixture below rather than a stub:
 *
 *   - the child's work is written BY THE CHILD'S HAND to the worktree tree, so the fold is the real
 *     `normaliseBuild` reading real git state — a stubbed fold would only prove the stub;
 *   - the step reaches `review`, so `publish` is the real step against a recording forge (its
 *     `draft` claim and its PR body are the delivered-head contract) and `review` records the verdict
 *     the direct head is first judged by;
 *   - the record is the engine's own: `runLean` writes the state file, and the case reads that file
 *     back rather than a fixture, which is what makes a resume case a resume case.
 *
 * `runDirectCase` drives one visit and hands back the run, the worktree, and the forge's record. The
 * case asserts on those; this file decides nothing.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execp } from "../../src/exec.ts";
import { directDeps, directOutcome } from "../../src/lean-direct-handler.ts";
import { loadWorkConfig, protectedPathsOf } from "../../src/lean/config.ts";
import type { DirectBudgetRow } from "../../src/lean-direct-step.ts";
import type { DirectStepDeps } from "../../src/lean-direct-step.ts";
import { handlersFor, leanSeed } from "../../src/lean/command.ts";
import type { LeanHandlers, RunLeanResult } from "../../src/lean/engine.ts";
import { runLean } from "../../src/lean/engine.ts";
import type { PublishDeps } from "../../src/lean/publish-deps.ts";
import { handbackOutcome } from "../../src/lean/handback.ts";
import { publishOutcome } from "../../src/lean/publish.ts";
import { type ReviewDeps, reviewOutcome } from "../../src/lean/review.ts";
import { renderPiSpec } from "../../src/lean/spec.ts";
import { specifyWorktreePath } from "../../src/lean/specify-tree.ts";
import { leanStateFile } from "../../src/lean/state.ts";
import type { Outcome, Step } from "../../src/lean/state.ts";
import type { DispatchSpec } from "../../src/types.ts";
import type { DispatchResult } from "../../src/types.ts";
import { foldCounters } from "./lean-direct-crash.ts";
import { caseArms, childResult, gateExec, recordingForge } from "./lean-direct-forge.ts";
import { gitExec, headOf, onGitEnv, spawnGit } from "./lean-direct-git.ts";
import { suiteFile } from "./lean-direct-suite.ts";
import { SPEC, fakeGhDir, originRepo, withStubForge } from "./lean-seed-fixtures.ts";

/** The issue number every case runs under; it is in every step key. */
export const ON_ISSUE = 2677;
/** The clock both arms run under, so nothing wall-clock derived reaches a record. */
export const ON_NOW = 1700000000000;
/** The PR the stub forge reports. */
export const ON_PR_URL = "https://forge.invalid/o/r/pull/9";
/** The frozen test the scripted `specify` records, and the file cases may commit. */
export const ON_FROZEN_REL = "tests/AC1-retry.test.sh";

/** The contract the case's issue carries: one `verify: "test"` criterion. */
export const ON_SPEC_BODY = renderPiSpec({
  problem: SPEC.problem,
  size: "S",
  criteria: [{ id: "AC1", text: "retries a transient failure twice", verify: "test" }],
});

/** What a case wants its fake child to leave on the tree: `path → contents`. */
export type ChildWrites = Record<string, string>;

/** The result of one driven visit. */
export interface DirectCaseRun {
  result: RunLeanResult;
  /** The worktree the run owns; the case may read git state from it. */
  wt: string;
  /** The repo root. */
  repoRoot: string;
  /** Every PR the publish step opened, with the body it was handed. */
  created: { title: string; head: string; body: string }[];
  /** What the direct step's child was asked, one entry per dispatch. */
  prompts: string[];
  /** The full commit the run's branch holds when the visit ended. */
  head: string;
  /** The engine's own state file, as the run left it. */
  stateFile: Record<string, unknown>;
  /** The repository this visit drove: the same handle a resume is handed back, so the chain shares
   *  one clone, and its `dispose` is the case's cleanup. */
  repository: ReturnType<typeof originRepo>;
}

/**
 * The executor the telemetry gate is driven with: a git call gets the harness's isolated git view
 * (the same one that built, seeded and read this repository), and a project command is passed
 * through EXACTLY as the gate handed it over, so the runner a run is graded by runs under the env
 * the gate chose for it. Reshaping a project command would grade the harness, not the work.
 */
/**
 * The child's hand: write the case's files into the worktree, the way a real seat leaves them —
 * untracked and unstaged. A case that wants to prove the fold REVERTS something can additionally
 * commit it first (`commitAsChild`), which is the only state a real child can hand the fold.
 */
export function writeAsChild(wt: string, writes: ChildWrites): void {
  for (const [rel, contents] of Object.entries(writes)) {
    const abs = path.join(wt, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, contents);
  }
}

/** The child committed its work itself (a real seat may): staged and committed on the run's branch. */
export function commitAsChild(wt: string, writes: ChildWrites): void {
  writeAsChild(wt, writes);
  spawnGit(wt, "add", "--", ...Object.keys(writes));
  spawnGit(wt, "commit", "-q", "-m", "child work");
}

/**
 * Drive one on-arm visit.
 *
 * `writes` is what the fake direct child leaves on the tree (empty means it wrote nothing). The
 * direct step is the REAL step — real fold, real git, real telemetry gate with its legs short-cased
 * through injected deps — and every other step is scripted so the case pays no model and states its
 * own verdicts. `resume` runs the engine a second time over the same state file, which is what makes
 * "a step that died mid-way re-decides" observable.
 */
/** One dispatch's worth of the child's work, applied when the step asks for its child. */
export interface ChildTurn {
  /** Files this turn leaves in the tree, untracked and unstaged, as a real seat does. */
  writes?: ChildWrites;
  /** Files this turn COMMITTED itself — the state a real seat can also hand the fold, and the one
   *  the fold's reset must undo. */
  committed?: ChildWrites;
  /** The child answered without writing anything. */
  emptyAnswer?: boolean;
  /** The child died: `ok:false`, with these fields. */
  dies?: { killCause?: string; errorStop?: string };
}

export async function runDirectCase(opts: {
  /** One turn, or one turn per dispatch, in order; the last repeats if the step buys more. */
  turns: ChildTurn[];
  /** Fire this ceiling on the direct child instead of returning a completed child. */
  childStop?: { limit: "minutes" | "turns" | "tokens" | "stall"; value: number; used: number };
  /** How many children the step may buy, so a cap case states its own purse. */
  maxChildren?: number;
  /** From this child number (1-based) on, the answer is a ceiling stop. The purse rows count
   *  dispatches, and a stop that never ends leaves the step re-buying, so a row states where the
   *  stops begin and lets the purse itself end them. */
  stopFromChild?: number;
  /** The dispatch seam itself rejects (the harness, not the child): after this many children were
   *  answered normally. `0` rejects the very first dispatch, so nothing is bought at all. */
  dispatchRejectsAfter?: number;
  /** The base-commit config read rejects: the shape an unreadable `.pi/work.json` reaches the step
   *  as. The step must not read that as "no test location configured". */
  configureRejects?: boolean;
  /** Throw from this step instead of answering it: the shape a harness fault reaches the engine as. */
  stepThrows?: Step["state"];
  /** Run the engine a second time over the record this run left (see `crash`/`truncate`). */
  resumeFrom?: DirectCaseRun;
  /** The record is the one `runLean` wrote: the counters of a run that SATS at `direct` with no
   *  decided row (a visit that died before its outcome persisted), so the fold and not a hand-written
   *  array decides where the resume starts. */
  crash?: { buildAttempts: number; draft: boolean; attempt?: number };
  /** Drop the newest N log rows before resuming, so a case can cut the run off mid-flight. */
  truncate?: number;
  /** Clear the record before the second visit, so a case drives a NEW run in the repository the
   *  first one built (a shared branch, a shared worktree) rather than resuming its log. */
  freshRecord?: boolean;
  /** The seed's mode stamp. `true` is the on arm; `undefined` writes no key. */
  directFirst?: boolean;
  /** Rounds the table has already billed when this visit starts. */
  buildAttempts?: number;
  /** Extra scripted verdicts, by state, overriding the defaults below. */
  scripted?: Partial<Record<Step["state"], Outcome>>;
  /** The project's verify config as the TELEMETRY gate sees it, committed at the base before the
   *  run is seeded — so the gate reads a real runner out of a real checkout instead of a fake.
   *  `testDir` is the directory the case's suite lives in, which the fixture both seeds and hands
   *  to the runner, so the tier and the roster cannot disagree about which files are the suite. */
  telemetryGate?: { verify: Record<string, string>; testDir?: string; testGlob?: string };
  /** The gate's deps, given to the step whole: a case that drives the gate's OWN legs over output
   *  only the harness can produce (a tier that floods, a report it cannot read) says so here. Every
   *  other leg is the production read. */
  telemetry?: unknown;
  /** Answer the project's tier commands as GREEN in the base probe's own throwaway checkout, and
   *  let them answer for themselves everywhere else. That is the shape which makes a red tier a
   *  JUDGEMENT rather than an excuse: a tier the base passes is the run's own, so the gate records
   *  the tier's own words, and those words are as long as the tier's output. */
  baseTierGreen?: boolean;
  /** Files the harness itself puts on the base commit so the project has a suite to break. */
  suiteFiles?: string[];
}): Promise<DirectCaseRun> {
  // A resume drives the SAME repository the first visit built: a second temp repo would be a second
  // run, not a resume, and nothing about the log's position would be observable.
  const repository =
    opts.resumeFrom === undefined
      ? originRepo({
          // The project's committed config, exactly as the case names it: the tier, the suite's
          // location, and the report command, all under `verify`, where the loader reads them. A
          // default the gate would trip over belongs here and nowhere else, so what the case says
          // IS what the run loads.
          workJson: {
            version: 1,
            verify: {
              ...(opts.telemetryGate?.verify ?? { fast: "true" }),
              ...(opts.telemetryGate?.testDir === undefined
                ? {}
                : { testDir: opts.telemetryGate.testDir }),
              ...(opts.telemetryGate?.testGlob === undefined
                ? {}
                : { testGlob: opts.telemetryGate.testGlob }),
            },
          },
          ...(opts.suiteFiles === undefined
            ? {}
            : {
                files: Object.fromEntries(opts.suiteFiles.map(suiteFile)),
                // A suite is executable or the tier cannot start it; the mode is part of the base
                // commit, not a later chmod, because the gate runs the base's own checkout too.
                executable: opts.suiteFiles,
              }),
        })
      : opts.resumeFrom.repository;
  // A resume drives the SAME repository the first visit built, and the handle rides on the result
  // so the case that ends the chain can tear it down (`dispose`).
  const repo = repository;
  const prompts: string[] = [];
  const created: { title: string; head: string; body: string }[] = [];
  try {
    const seed = await leanSeed(repo.repoRoot);
    if (seed.baseSha === "") throw new Error(`seed failed: ${seed.why ?? "no reason"}`);
    const branch = `lean/issue-${String(ON_ISSUE)}`;
    const wt = specifyWorktreePath(repo.repoRoot, ON_ISSUE);
    mkdirSync(path.join(repo.repoRoot, ".worktrees"), { recursive: true });
    if (opts.resumeFrom === undefined) {
      spawnGit(repo.repoRoot, "worktree", "add", "-q", "-b", branch, wt, "main");
    } else if (opts.crash !== undefined) {
      // The crashed visit's tree: the branch is put back at the base commit, because the work its
      // child wrote was NEVER folded — a fold is what commits, and the visit died before its
      // outcome. A tree that already held the earlier visit's commit would let the re-run answer
      // "no commit" for the wrong reason.
      spawnGit(wt, "reset", "--hard", "main");
      spawnGit(wt, "clean", "-qfdx");
    }
    // The worktree starts as the base commit and CLEAN. A case's child writes into it; a fixture
    // file left untracked here would be captured by the fold and read as the child's work.

    let childTurns = 0;
    const scriptedDefaults: Partial<Record<Step["state"], Outcome>> = {
      ready: { kind: "ok" },
      specify: {
        kind: "ok",
        frozen: { [ON_FROZEN_REL]: "0".repeat(64) },
        tests: { AC1: [ON_FROZEN_REL] },
      },
      build: { kind: "ok" },
      challenge: { kind: "none" },
      verify: { kind: "green", verifiedHead: await headOf(wt) },
      review: { kind: "done", reason: "review is scripted in this case" },
      ci: { kind: "green" },
      land: { kind: "merged" },
      handback: { kind: "done", posted: true },
      decline: { kind: "done", posted: true },
      ...opts.scripted,
    };
    const of = (state: Step["state"]): Outcome => {
      if (opts.stepThrows === state) throw new Error(`the ${state} step could not be run`);
      const o = scriptedDefaults[state];
      if (o === undefined) throw new Error(`no scripted outcome for ${state}`);
      return o;
    };

    // The direct child's hand: it writes what the case says, INTO the worktree, exactly as a real
    // seat would. The fold below is production code reading that tree.
    const dispatch = async (spec: DispatchSpec): Promise<DispatchResult> => {
      prompts.push(spec.prompt);
      if (opts.dispatchRejectsAfter !== undefined && childTurns >= opts.dispatchRejectsAfter)
        // The seam refuses THIS child — the shape a transport rejection reaches the step as. The
        // prompt is not recorded: what the step asked is not what the case is asking about.
        return Promise.reject(new Error("the spawn seam could not be reached"));
      const turn = opts.turns[Math.min(childTurns, opts.turns.length - 1)];
      childTurns++;
      // The ceiling the case named fires from its own turn index onward: `at` is the first child
      // that stops and `until` how many in all, so a purse row can say exactly how many children
      // the step was able to buy before its purse stopped it. A stopped child's files are still
      // written — a seat a ceiling cut short left bytes behind, and the fold's reading of them is
      // part of what these rows ask.
      const stoppedChild = opts.stopFromChild !== undefined && childTurns >= opts.stopFromChild;
      if (turn.committed !== undefined) commitAsChild(wt, turn.committed);
      if (turn.writes !== undefined) writeAsChild(wt, turn.writes);
      if (stoppedChild)
        return childResult(
          opts.childStop ?? { limit: "turns", value: 3, used: 4 },
        ) as unknown as DispatchResult;
      if (turn.emptyAnswer === true)
        return { ...childResult(), text: "" } as unknown as DispatchResult;
      if (turn.dies !== undefined)
        return {
          ...childResult(),
          ok: false,
          ...(turn.dies.killCause === undefined ? {} : { killCause: turn.dies.killCause }),
          ...(turn.dies.errorStop === undefined ? {} : { errorStop: turn.dies.errorStop }),
        } as unknown as DispatchResult;
      return childResult();
    };

    const handlers: LeanHandlers = {
      ...handlersFor(repo.repoRoot, ON_ISSUE, {}, seed),
      ready: async () => of("ready"),
      specify: async () => of("specify"),
      build: async () => of("build"),
      challenge: async () => of("challenge"),
      verify: async () => of("verify"),
      publish: (ctx) =>
        publishOutcome(ctx, {
          exec: async (cmd, o) => gitExec(cmd, { ...(o ?? {}) }),
          fetchBody: async () => ON_SPEC_BODY,
          // The forge the step is handed: a recording stub, so `created` is what the case asserts
          // on. The driver's OWN forge is refused here (see `withStubForge` below) — the one the
          // engine wired by default is not the one these cases mean.
          forge: () =>
            recordingForge(created, ON_PR_URL, ON_ISSUE, ON_SPEC_BODY)().then((f) => {
              (globalThis as { __FK?: string }).__FK = Object.keys(f).join(",");
              return {
                ...f,
                prList: async () => {
                  (globalThis as { __LIST?: string }).__LIST = "called";
                  return [
                    {
                      number: 9,
                      title: "t",
                      body: "",
                      state: "OPEN",
                      url: ON_PR_URL,
                      headRefName: `lean/issue-${String(ON_ISSUE)}`,
                      baseRefName: "main",
                      isDraft: true,
                      labels: [],
                    },
                  ];
                },
              } as unknown as Record<string, unknown>;
            }),
          issueSpec: async () => undefined,
          specBlock: async () => {
            throw new Error("this case's issue carries no spec block read");
          },
        } as unknown as PublishDeps),
      // A case that says REVIEW throws drives the production handler over a transport that
      // refuses: the engine must see the real `error` shape its own throw produces, not a
      // fixture's invention, because the handback's head rule reads that row.
      review: (ctx) =>
        opts.stepThrows === "review"
          ? reviewOutcome(ctx, {
              dispatch: async () => {
                throw new Error("the reviewer could not be reached");
              },
            } as unknown as ReviewDeps)
          : of("review"),
      // A case that says HANDBACK throws has no production arm to drive — the step never
      // throws by contract — so the scripted `done` stands and the case reads the RECORD.
      handback: (ctx) =>
        opts.stepThrows === "handback"
          ? of("handback")
          : handbackOutcome(
              ctx,
              async () => {},
              async () => ({ shipped: false }),
              async () => undefined,
            ),
      ci: async () => of("ci"),
      // The step under test, wired to this case's fake child, real fold and stubbed telemetry gate.
      direct: (ctx) =>
        directOutcome(ctx, {
          ...(directDeps(false, repo.repoRoot, ON_ISSUE, ctx) as DirectStepDeps),
          // The fold commits through the step's executor; a child of this process needs the
          // harness's git identity in its env or `git commit` refuses for want of a committer.
          exec: (cmd: string, o?: Parameters<DirectStepDeps["exec"]>[1]) =>
            gitExec(cmd, { ...(o ?? {}) }),
          dispatch: dispatch as DirectStepDeps["dispatch"],
          // The config is read ONCE, at the run's base commit, through the production reader —
          // the same file the gate's own `loadConfig` reads below, so the fold's rule, the child's
          // brief and the gate cannot disagree about what this project's tests are.
          configure: () =>
            opts.configureRejects === true
              ? Promise.reject(new Error("the base checkout could not be read"))
              : loadWorkConfig(execp, repo.repoRoot, seed.baseSha).then((c) => ({
                  // The budget row the direct child is armed with, exactly as `directDeps` reads it.
                  ...(c.budgets.build === undefined
                    ? {}
                    : { buildRow: c.budgets.build as DirectBudgetRow }),
                  ...(c.verify.test === undefined ? {} : { testRunner: c.verify.test }),
                  protectedPaths: protectedPathsOf(c),
                  verify: {
                    ...(c.verify.testDir === undefined ? {} : { testDir: c.verify.testDir }),
                    ...(c.verify.testDirs === undefined ? {} : { testDirs: c.verify.testDirs }),
                    ...(c.verify.testGlob === undefined ? {} : { testGlob: c.verify.testGlob }),
                  },
                })),
          // A case that names a project runner gives the GATE the same read: one committed
          // `.pi/work.json`, one checkout, so the verdict is the production gate's own.
          ...(opts.telemetry === undefined
            ? {}
            : {
                verifyDeps: {
                  ...((opts.telemetry as Record<string, unknown>) ?? {}),
                  ...(opts.baseTierGreen !== true
                    ? {}
                    : { exec: gateExec(opts.telemetry as { exec: never }) },
                  ),
                } as unknown as DirectStepDeps["verifyDeps"],
              }),
          ...(opts.telemetryGate === undefined || opts.telemetry !== undefined
            ? {}
            : {
                verifyDeps: {
                  // The production read, unchanged: the config is a file the run owns, read
                  // through git, and the gate's project commands are scrubbed inside `loadConfig`
                  // / `runTier` themselves. Reshaping the executor here would grade the harness.
                  // The config is a file the run OWNS, and the gate reads it through git with the
                  // driver's own host env. The isolated git view is what a git child needs to find
                  // this repository's objects at all, and the driver's git calls keep their host env
                  // by design (`verifyHostEnv`), so git is handed the harness's view. A project
                  // command is passed through untouched — that is what keeps a red a fact about the
                  // work rather than about the harness.
                  exec: gitExec,
                  // The production read, verbatim: the same reader, the same executor the ordinary
                  // gate is wired with. A run whose base checkout the harness could not make readable
                  // is a case whose config the gate cannot load, and that is the case's failure to
                  // see — not something the fixture patches over.
                  loadConfig: (root, base) => loadWorkConfig(execp, root, base),
                  fetchIssueBody: async () => ON_SPEC_BODY,
                } as unknown as DirectStepDeps["verifyDeps"],
              }),
          arm: caseArms(opts.childStop) as DirectStepDeps["arm"],
          buildAttempts: opts.buildAttempts ?? 0,
          maxBuildAttempts: opts.maxChildren ?? 3,
        }),
      land: async () => of("land"),
      decline: async () => of("decline"),
    };

    const statePath = leanStateFile(repo.repoRoot, ON_ISSUE);
    // A resume drives the SAME record the first visit left. `crash` forges a visit that died before
    // its outcome persisted; `truncate` cuts the log short; `freshRecord` clears it so the second
    // visit in the same repository starts a new run. Anything else resumes the file byte for byte.
    if (opts.freshRecord === true) rmSync(statePath, { force: true });
    if (opts.crash !== undefined) {
      // The dead visit's own rows are removed and the counters come from the engine's fold of what
      // remains — the `lib/lean-resume-fixture.ts` precedent — with only the two facts that visit
      // had already settled overlaid: the purse the entry edge spent, and the marker it set.
      const prior = JSON.parse(readFileSync(statePath, "utf8")) as Record<string, unknown>;
      // The rows a real drive wrote, up to but NOT INCLUDING the visit that died. Cutting there
      // rather than filtering by state keeps a run that revisited a state honest: the fold replays
      // exactly the prefix the dead process persisted.
      const rows = Array.isArray(prior.steps) ? (prior.steps as Step[]) : [];
      const kept = rows.slice(0, rows.findIndex((s) => s.state === "direct"));
      const counters = foldCounters(kept, opts.crash.buildAttempts, opts.crash.draft);
      // The write-ahead key `startStep` mints is the NEXT attempt number for the state, counted
      // over the rows that remain — so the fixture counts the same way rather than naming a number.
      const attempt = kept.filter((s) => s.state === "direct").length + (opts.crash.attempt ?? 0);
      // The record a process that died mid-visit leaves: the walk up to the attempt's entry edge,
      // then that visit's OWN write-ahead (no outcome), under the next attempt key `startStep` mints.
      prior.steps = [
        ...kept,
        {
          key: `${String(ON_ISSUE)}:direct:${String(attempt)}`,
          state: "direct",
          startedAt: ON_NOW,
        },
      ];
      prior.counters = counters;
      prior.state = "direct";
      // `result` is a CACHE of a run that reached a terminal state, and this record no longer
      // describes one: the engine refuses a stamped result its own log does not replay to.
      delete prior.result;
      writeFileSync(statePath, JSON.stringify(prior, null, 2));
    } else if (opts.truncate !== undefined) {
      const prior = JSON.parse(readFileSync(statePath, "utf8")) as Record<string, unknown>;
      if (Array.isArray(prior.steps))
        prior.steps = prior.steps.slice(0, Math.max(0, prior.steps.length - opts.truncate));
      writeFileSync(statePath, JSON.stringify(prior, null, 2));
    }
    const result = await withStubForge(fakeGhDir(ON_SPEC_BODY), () =>
      runLean({
        repoRoot: repo.repoRoot,
        issue: ON_ISSUE,
        handlers,
        seed: {
          version: seed.version,
          baseSha: seed.baseSha,
          // The run's own branch: the fold commits on it, and `publish` pushes it. Left unset it is
          // "" and every step that reads it refuses the run as an unsafe ref.
          branch,
          ...(opts.directFirst === undefined ? {} : { directFirst: opts.directFirst }),
        },
        now: () => ON_NOW,
      }),
    );
    const stateFile = JSON.parse(readFileSync(statePath, "utf8")) as Record<string, unknown>;
    return {
      result,
      wt,
      repoRoot: repo.repoRoot,
      repository,
      created,
      prompts,
      head: await headOf(wt),
      stateFile,
    };
  } catch (err) {
    // The state file and the worktree are the case's evidence, so they are read BEFORE this returns
    // and removed here only on the way out. A case that needs them after the drive keeps the drive
    // alive (see `runDirectCase`'s return), which is why nothing is torn down on the happy path:
    // `dispose` takes the temp dir, and the OS reaps it.
    throw err;
  }
}
