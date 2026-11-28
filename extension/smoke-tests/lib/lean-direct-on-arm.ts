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
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execp } from "../../src/exec.ts";
import type { NormalizedPullRequest } from "../../src/forge-types.ts";
import { directDeps, directOutcome } from "../../src/lean-direct-handler.ts";
import type { DirectStepDeps } from "../../src/lean-direct-step.ts";
import { handlersFor, leanSeed } from "../../src/lean/command.ts";
import type { LeanHandlers, RunLeanResult } from "../../src/lean/engine.ts";
import { runLean } from "../../src/lean/engine.ts";
import type { PublishDeps } from "../../src/lean/publish-deps.ts";
import { publishOutcome } from "../../src/lean/publish.ts";
import { renderPiSpec } from "../../src/lean/spec.ts";
import { specifyWorktreePath } from "../../src/lean/specify-tree.ts";
import { leanStateFile } from "../../src/lean/state.ts";
import { INITIAL_COUNTERS } from "../../src/lean/state.ts";
import type { LeanRun } from "../../src/lean/state.ts";
import { foldLog } from "../../src/lean/resume.ts";
import type { Outcome, Step } from "../../src/lean/state.ts";
import type { DispatchSpec } from "../../src/types.ts";
import type { DispatchResult } from "../../src/types.ts";
import { gitTestEnv } from "./git-test-env.ts";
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
}

/** The git identity the harness's own commits (and the fold's production commit) run under. */
export function onGitEnv(): Record<string, string> {
  return {
    ...gitTestEnv(),
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@t",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@t",
  };
}

function row(draft: boolean): NormalizedPullRequest {
  return {
    number: 9,
    title: "t",
    body: "",
    state: "OPEN",
    url: ON_PR_URL,
    headRefName: `lean/issue-${String(ON_ISSUE)}`,
    baseRefName: "main",
    author: undefined,
    mergeable: null,
    mergeStateStatus: null,
    isDraft: draft,
    labels: [],
    createdAt: undefined,
    updatedAt: undefined,
  };
}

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

/** A dispatch result the step's readers accept: ok, no kill, no error stop, one turn of work. */
function childResult(): DispatchResult {
  return {
    role: "developer",
    ok: true,
    text: "implemented",
    toolUses: [{ name: "edit" }],
    turns: 2,
  } as unknown as DispatchResult;
}

/** The arms a case hands the step: no levers, and the ceiling the case named (if any) fires. */
function caseArms(
  fired:
    | { limit: "minutes" | "turns" | "tokens" | "stall"; value: number; used: number }
    | undefined,
) {
  return (): never => ({ opts: {}, fired: () => fired }) as never;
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
  childDies?: { killCause?: string; errorStop?: string };
  /** The direct gate's deps, for a case that drives its refusals directly. */
  telemetry?: unknown;
  /** Throw from this step instead of answering it: the shape a harness fault reaches the engine as. */
  stepThrows?: Step["state"];
  /** Run the engine a second time over the record this run left (see `crash`/`truncate`). */
  resumeFrom?: DirectCaseRun;
  /** The record is the one `runLean` wrote: the counters of a run that SATS at `direct` with no
   *  decided row (a visit that died before its outcome persisted), so the fold and not a hand-written
   *  array decides where the resume starts. */
  crash?: { buildAttempts: number; draft: boolean; state?: Step["state"] };
  /** Drop the newest N log rows before resuming, so a case can cut the run off mid-flight. */
  truncate?: number;
  /** The seed's mode stamp. `true` is the on arm; `undefined` writes no key. */
  directFirst?: boolean;
  /** Rounds the table has already billed when this visit starts. */
  buildAttempts?: number;
  /** Extra scripted verdicts, by state, overriding the defaults below. */
  scripted?: Partial<Record<Step["state"], Outcome>>;
}): Promise<DirectCaseRun> {
  // A resume drives the SAME repository the first visit built: a second temp repo would be a second
  // run, not a resume, and nothing about the log's position would be observable.
  const repo =
    opts.resumeFrom === undefined
      ? originRepo({ workJson: { version: 1, verify: { fast: "true" } } })
      : {
          repoRoot: opts.resumeFrom.repoRoot,
          originHead: "",
          tip: "",
          gitBin: undefined,
          dispose: () => {},
        };
  const prompts: string[] = [];
  const created: { title: string; head: string; body: string }[] = [];
  try {
    const seed = await leanSeed(repo.repoRoot);
    if (seed.baseSha === "") throw new Error(`seed failed: ${seed.why ?? "no reason"}`);
    const branch = `lean/issue-${String(ON_ISSUE)}`;
    const wt = specifyWorktreePath(repo.repoRoot, ON_ISSUE);
    if (opts.resumeFrom === undefined) {
      mkdirSync(path.join(repo.repoRoot, ".worktrees"), { recursive: true });
      spawnGit(repo.repoRoot, "worktree", "add", "-q", "-b", branch, wt, "main");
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
      const turn = opts.turns[Math.min(childTurns, opts.turns.length - 1)];
      childTurns++;
      if (turn.committed !== undefined) commitAsChild(wt, turn.committed);
      if (turn.writes !== undefined) writeAsChild(wt, turn.writes);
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
          exec: async (cmd, o) =>
            execp(cmd, { ...(o ?? {}), env: { ...onGitEnv(), ...(o?.env ?? {}) } }),
          fetchBody: async () => ON_SPEC_BODY,
          forge: async () => ({
            issueView: async () => ({
              number: ON_ISSUE,
              title: "the retry helper gives up too early",
              body: ON_SPEC_BODY,
              state: "OPEN" as const,
              url: "https://forge.invalid/o/r/issues/9",
              labels: [],
            }),
            prList: async () => [],
            prView: async () => row(true),
            prDraft: async () => {},
            prCreate: async (title: string, head: string, body: string) => {
              created.push({ title, head, body });
              return row(true);
            },
          }),
          issueSpec: async () => undefined,
          specBlock: async () => {
            throw new Error("this case's issue carries no spec block read");
          },
        } as unknown as PublishDeps),
      review: async () => of("review"),
      ci: async () => of("ci"),
      // The step under test, wired to this case's fake child, real fold and stubbed telemetry gate.
      direct: (ctx) =>
        directOutcome(ctx, {
          ...(directDeps(false, repo.repoRoot, ON_ISSUE, ctx) as DirectStepDeps),
          // The fold commits through the step's executor; a child of this process needs the
          // harness's git identity in its env or `git commit` refuses for want of a committer.
          exec: (cmd: string, o?: Parameters<DirectStepDeps["exec"]>[1]) =>
            execp(cmd, { ...(o ?? {}), env: { ...onGitEnv(), ...(o?.env ?? {}) } }),
          dispatch: dispatch as DirectStepDeps["dispatch"],
          configure: async () => ({ verify: {} }),
          arm: caseArms(opts.childStop) as DirectStepDeps["arm"],
          buildAttempts: opts.buildAttempts ?? 0,
          maxBuildAttempts: opts.maxChildren ?? 3,
          // The telemetry gate reads the project's real config and runs real commands. A case that
          // wants the gate's legs to answer something specific injects them; the default is the
          // production wiring, so the refusal case sees what a real gate says.
          ...(opts.telemetry === undefined
            ? {}
            : { verifyDeps: opts.telemetry as DirectStepDeps["verifyDeps"] }),
        }),
      land: async () => of("land"),
      handback: async () => of("handback"),
      decline: async () => of("decline"),
    };

    const statePath = leanStateFile(repo.repoRoot, ON_ISSUE);
    if (opts.resumeFrom !== undefined) {
      // A resume is the SAME record read back, not a rebuilt one: the file the first visit wrote is
      // the only thing that may seed the second, which is what makes "already attempted" observable.
      // A crashed visit is reproduced by DELETING its rows and the counters that visit moved, so the
      // fold — not a hand-written array — decides where the second visit starts.
      if (opts.crash !== undefined) {
        const c = opts.crash;
        // The counters are the engine's OWN fold of the rows that visit really made — the precedent
        // `lib/lean-resume-fixture.ts` sets — never numbers this file invents. The crashed visit's
        // rows are gone, so the fold of what remains is exactly what the dead process had persisted.
        const prior = JSON.parse(readFileSync(statePath, "utf8")) as Record<string, unknown>;
        const kept = Array.isArray(prior.steps)
          ? prior.steps.filter((s) => (s as Step).state !== "direct")
          : [];
        const counters = foldCounters(kept, c.buildAttempts, c.draft);
        writeFileSync(
          statePath,
          JSON.stringify(
            {
              schema: 1,
              issue: ON_ISSUE,
              state: c.state ?? "direct",
              version: seed.version,
              models: {},
              baseSha: seed.baseSha,
              branch,
              directFirst: true,
              counters,
              steps: [],
            },
            null,
            2,
          ),
        );
      } else {
        const prior = JSON.parse(readFileSync(statePath, "utf8")) as Record<string, unknown>;
        if (opts.truncate !== undefined && Array.isArray(prior.steps))
          prior.steps = prior.steps.slice(0, Math.max(0, prior.steps.length - opts.truncate));
        writeFileSync(statePath, JSON.stringify(prior, null, 2));
      }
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

/**
 * The counters the engine's own fold leaves after `steps`, with the two facts the crashed visit had
 * already settled overlaid: the purse it spent before it died, and the red marker the edge entering
 * `direct` set. Every other number is the fold's, so the resumed run starts where a real crash left it.
 */
function foldCounters(steps: Step[], buildAttempts: number, draft: boolean): LeanRun["counters"] {
  const base: LeanRun = {
    schema: 1,
    issue: ON_ISSUE,
    version: "test",
    models: {},
    baseSha: "",
    branch: "",
    state: "ready",
    counters: { ...INITIAL_COUNTERS },
    steps,
  };
  return {
    ...foldLog(base, "direct-crash fixture log").pos.counters,
    buildAttempts,
    draft,
  };
}

/** `git <args>` in `dir`, throwing on failure. */
export function spawnGit(
  dir: string,
  ...args: (string | { env?: Record<string, string> })[]
): string {
  const tail = args.filter((a): a is { env?: Record<string, string> } => typeof a !== "string");
  const argv = args.filter((a): a is string => typeof a === "string");
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: onGitEnv() });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${(r.stderr ?? "").trim()}`);
  return (r.stdout ?? "").trim();
}

/** The full commit the worktree's branch holds. */
export async function headOf(wt: string): Promise<string> {
  const r = await execp("git", { argv: ["rev-parse", "HEAD"], cwd: wt, timeout: 30_000 });
  return (r?.stdout ?? "").trim();
}
