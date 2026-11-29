/**
 * lib/lean-direct-fresh — a FRESH direct-first run: the fixture that does NOT make the tree.
 *
 * `lib/lean-direct-on-arm.ts` pre-creates `.worktrees/lean-<issue>` with `git worktree add` before it
 * drives, because every row it grades begins after the tree exists. That seeding is exactly what hid the
 * defect this file exists to catch: on a real fresh run the ONLY creator of the lean worktree is
 * `ensureSpecifyWorktreeWithProvision`, reachable from `specify`, `challenge` and `repair`, and the
 * machine routes `ready + ok` to `direct` past all three. A direct step that reads the tree before it is
 * created cannot dispatch anybody.
 *
 * So this fixture creates the repo, the run's branch and nothing else: `.worktrees/` itself is absent
 * when the engine starts, the way a real `runLean` start leaves it. `preconditionNoTree` is the row's
 * precondition — a case that quietly inherited a tree from a sibling fixture would be the same blind
 * case again.
 *
 * Every step but the ones the case names is scripted, so the case pays no model and states its own
 * verdicts. `direct`, `specify` and `publish` are production steps over production git.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execp } from "../../src/exec.ts";
import { directDeps, directOutcome } from "../../src/lean-direct-handler.ts";
import type { DirectStepDeps } from "../../src/lean-direct-step.ts";
import { loadWorkConfig } from "../../src/lean/config.ts";
import { handlersFor, leanSeed } from "../../src/lean/command.ts";
import type { LeanHandlers, RunLeanResult } from "../../src/lean/engine.ts";
import { runLean } from "../../src/lean/engine.ts";
import { handbackOutcome } from "../../src/lean/handback.ts";
import { publishOutcome } from "../../src/lean/publish.ts";
import type { PublishDeps } from "../../src/lean/publish-deps.ts";
import { specifyOutcome } from "../../src/lean/specify.ts";
import type { SpecifyDeps } from "../../src/lean/specify.ts";
import { assertSpecifyWorktreeOwned } from "../../src/lean/specify-tree.ts";
import { ensureSpecifyWorktreeWithProvision } from "../../src/lean/specify-tree.ts";
import { specifyBranch, specifyWorktreePath } from "../../src/lean/specify-tree.ts";
import { renderPiSpec } from "../../src/lean/spec.ts";
import { leanStateFile } from "../../src/lean/state.ts";
import type { Outcome, Step } from "../../src/lean/state.ts";
import type { DispatchResult, DispatchSpec } from "../../src/types.ts";
import { foldLog } from "../../src/lean/resume.ts";
import type { LeanRun, Step } from "../../src/lean/state.ts";
import { foldCounters } from "./lean-direct-crash.ts";
import { childResult, recordingForge } from "./lean-direct-forge.ts";
import { gitExec, headOf, spawnGit } from "./lean-direct-git.ts";
import { fakeGhDir, originRepo, withStubForge } from "./lean-seed-fixtures.ts";

/** The issue the fresh cases run under. */
export const FRESH_ISSUE = 2776;
/** The clock, so nothing wall-clock derived reaches a record. */
export const FRESH_NOW = 1700000001000;
/** The PR the stub forge reports. */
export const FRESH_PR_URL = "https://forge.invalid/o/r/pull/9";

/**
 * Whether a run that got as far as `publish` opened its PR.
 *
 * The recording forge answers a `prList` with ONE open row on the run's branch, which is what puts
 * `publish` on its REUSE arm — the arm that updates a PR the forge already reports instead of opening
 * a second one. The first visit of a scratch run always takes the create arm; a re-entry reuses, and
 * records nothing. A row that asserted `created.length === 1` unconditionally would accuse the second
 * visit of a crime the forge's own answer instructed it to commit.
 */
export function openedPull(c: { created: unknown[]; result: { run: { steps: { state: string; outcome?: { kind?: string } }[] } } }): boolean {
  const prUrl =
    c.result.run.steps.filter((s) => s.state === "publish").pop()?.outcome?.kind === "ok";
  return c.created.length === 1 || (c.created.length === 0 && prUrl);
}
/** The frozen test the specify child writes, and the scripted fallback records. */
export const FRESH_FROZEN_REL = "tests/AC1-retry.test.sh";
/** The source the frozen test is red against, committed at the base. */
export const FRESH_SRC_REL = "src/retry.ts";
export const FRESH_SRC_BYTES = "export const retry = () => { throw new Error('not-implemented'); };\n";
/** The implementation the frozen test goes green against: what a direct child writes. */
export const FRESH_IMPLEMENTED = "export const retry = () => 1;\n";
/** The frozen test's bytes: red while the tree's source still says `not-implemented`. */
export const FRESH_FROZEN_BYTES =
  '#!/bin/sh\nif grep -q not-implemented src/retry.ts; then echo "not ok - tests/AC1-retry.test.sh" 1>&2; exit 1; fi\nexit 0\n';

/** The contract on the case's issue: one `verify: "test"` criterion. */
export const FRESH_SPEC_BODY = renderPiSpec({
  problem: "The retry helper gives up on the first transient failure.",
  size: "S",
  criteria: [{ id: "AC1", text: "retries a transient failure twice", verify: "test" }],
});

/** The project's per-file runner, and where its tests live. */
export const FRESH_RUNNER = "sh {file}";
export const FRESH_TEST_DIR = "tests";
export const FRESH_TEST_GLOB = "*.test.sh";

/** What one fake child does when it is dispatched. */
export interface FreshChildTurn {
  /** Files this turn leaves in the tree, untracked and unstaged, as a real seat does. */
  writes?: Record<string, string>;
  /** Answer without writing anything. */
  emptyAnswer?: boolean;
  /** Write the frozen acceptance test too — what a specify child does, and the fold must not keep. */
  frozen?: boolean;
  /** Declare the `submit_tests` call a specify child makes for the frozen file. */
  submit?: boolean;
  /** Declare a `report_blocked` call — the shape a build seat gives up with. */
  blocked?: boolean;
}

/** What a driven fresh run hands back for the case to read. */
export interface FreshRun {
  result: RunLeanResult;
  repoRoot: string;
  /** The path the run's worktree is named at — which the fixture NEVER created. */
  wt: string;
  /** The run's branch. */
  branch: string;
  /** The commit the run was seeded at. */
  baseSha: string;
  /** What each dispatched child was asked, in dispatch order. */
  prompts: string[];
  /** The cwd each dispatched child was handed. */
  cwds: string[];
  /** Every PR the publish step opened, with the head it was handed. */
  created: { title: string; head: string; body: string }[];
  /** The engine's own state file, as the run left it. */
  stateFile: Record<string, unknown>;
  /** The full commit the worktree's branch holds when the visit ended. */
  head: string;
  /** Prove `wt` is the run's OWN tree at `want`: registered, on the run's branch, at that commit. */
  owned: (want: string) => Promise<void>;
  /** Tear the scratch repo down (only one the fixture itself built). */
  dispose: () => void;
}

/**
 * Write one file into a tree, executable, creating its parents — the shape a real seat leaves its work
 * in: untracked and unstaged. `writeFileSync`'s `mode` option applies only on CREATE, so the mode is set
 * by its own call: the same path can be written twice across a run's turns.
 */
function put(dir: string, rel: string, text: string): void {
  const target = path.join(dir, rel);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, text);
  chmodSync(target, 0o755);
}

/** The git the engine's steps run under: the harness's isolated view and identity. */
const stepExec = async (cmd: string, o?: Record<string, unknown>): Promise<never> =>
  (await gitExec(cmd, { ...(o ?? {}) })) as never;

/** The state names a scripted step may be asked for. */
type Scripted = Partial<Record<Step["state"], Outcome>>;

/**
 * Drive one FRESH direct-first run: no `.worktrees/` entry exists when the engine starts.
 *
 * `turns` is what the fake children write, one entry per dispatch in order (the last repeats). With
 * `realSpecify`, `specify` is the PRODUCTION step over the same fake child rather than a scripted verdict
 * — the row that needs a contract the run really froze. `productionDeps` hands the `direct` step the
 * production `directDeps` whole, with nothing injected below it.
 */
export async function runFreshCase(opts: {
  turns?: FreshChildTurn[];
  /** Run the production `specify` step instead of a scripted `ok`. */
  realSpecify?: boolean;
  /** Replace the `direct` step's deps whole (the leaf row wires `directDeps` itself). */
  direct?: (ctx: Parameters<NonNullable<LeanHandlers["direct"]>>[0]) => DirectStepDeps;
  /** Scripted verdicts beyond the defaults below. */
  scripted?: Scripted;
  /** Drive a second visit in the repository this one built, over the record it left. */
  resumeFrom?: FreshRun;
  /** Put a plain (unregistered) DIRECTORY at the worktree path before the run starts. */
  foreign?: boolean;
  /** Forge a visit that DIED inside the named step: the write-ahead row stays undecided and the
   * snapshot is rewound to the position that step's entry edge produced, so the next visit re-runs it. */
  crashedIn?: Step["state"];
  /** Drop the undecided write-ahead row at the head of the log and set the snapshot to what the
   * engine's own fold derives from the prefix that remains, so a second visit in the same repository
   * RE-RUNS that step — the shape of a visit that died before its verdict. */
  dropUndecided?: Step["state"];
} = {}): Promise<FreshRun> {
  const own = opts.resumeFrom === undefined;
  const repository = own
    ? originRepo({
        workJson: {
          version: 1,
          verify: {
            fast: "true",
            test: FRESH_RUNNER,
            testDir: FRESH_TEST_DIR,
            testGlob: FRESH_TEST_GLOB,
          },
        },
        files: { [FRESH_SRC_REL]: FRESH_SRC_BYTES },
      })
    : undefined;
  const repoRoot = opts.resumeFrom?.repoRoot ?? (repository as { repoRoot: string }).repoRoot;
  const branch = specifyBranch("", FRESH_ISSUE);
  const wt = specifyWorktreePath(repoRoot, FRESH_ISSUE);
  const statePath = leanStateFile(repoRoot, FRESH_ISSUE);
  if (own) {
    if (opts.foreign === true) {
      // The shape a step's ownership probe must refuse: a plain directory at the path the run names for
      // its worktree, holding bytes nobody dispatched this run would want reset away. Not registered with
      // git, so `assertSpecifyWorktreeOwned` answers "not a worktree of this repository".
      mkdirSync(wt, { recursive: true });
      writeFileSync(path.join(wt, "keep-me.txt"), "somebody else's work\n");
    } else {
      // A re-entry over the tree a previous visit delivered is the case under test, so only a fresh
      // start may delete the directory the step under test is meant to create — and it proves its own
      // claim by refusing to continue if something else made one.
      if (opts.resumeFrom === undefined) {
        if (existsSync(path.join(repoRoot, ".worktrees")))
          rmSync(path.join(repoRoot, ".worktrees"), { recursive: true, force: true });
        if (existsSync(wt)) throw new Error(`the fixture made a worktree at ${wt}`);
      }
      spawnGit(repoRoot, "branch", branch, "main");
    }
  } else if (opts.crashedIn !== undefined) {
    // The bytes a visit that died mid-step left, whatever the drive happened to record afterwards:
    // the log up to the run's entry into the step that owned the dead visit, then THAT visit's own
    // write-ahead row — no outcome — under the attempt key `startStep` would have minted. The
    // snapshot is the position the step's entry edge produced (the fold of the kept prefix, with the
    // purse that edge spent and the marker it set laid over it), and `result` is removed: a stamped
    // result is a cache of a terminal run, and this record no longer describes one.
    const prior = JSON.parse(readFileSync(statePath, "utf8")) as Record<string, unknown>;
    const rows = Array.isArray(prior.steps) ? (prior.steps as Step[]) : [];
    const cut = rows.findIndex((s) => s.state === opts.crashedIn);
    if (cut < 0) throw new Error(`no ${opts.crashedIn} row on the log to crash in`);
    const kept = rows.slice(0, cut);
    // The position the entry edge produced, from the engine's OWN fold of the prefix that remains, with
    // only the two facts that edge settled overlaid: `viaBuild` spends a round on the move into
    // `direct`, and it is the move that sets `draft` — the fold of the kept prefix has neither, because
    // the kept prefix ends at `ready`.
    const counters = foldCounters(kept, 1, undefined, FRESH_ISSUE);
    const attempt = kept.filter((s) => s.state === opts.crashedIn).length;
    prior.steps = [
      ...kept,
      {
        key: `${String(FRESH_ISSUE)}:${opts.crashedIn}:${String(attempt)}`,
        state: opts.crashedIn,
        startedAt: 1,
      },
    ];
    prior.state = opts.crashedIn;
    prior.counters = counters;
    delete prior.result;
    writeFileSync(statePath, JSON.stringify(prior, null, 2));
  } else if (opts.dropUndecided !== undefined) {
    // The bytes a visit that died before its verdict left: the log up to the last DECIDED row, and the
    // snapshot the engine's own fold derives from that prefix. `foldLog` answers the question the
    // fixture must not answer by hand — where the run stands — and a snapshot carried over from the
    // dropped visit is the forgery `verifiedPosition` exists to refuse.
    const prior = JSON.parse(readFileSync(statePath, "utf8")) as Record<string, unknown>;
    const rows = Array.isArray(prior.steps) ? (prior.steps as Step[]) : [];
    const last = rows[rows.length - 1];
    if (last === undefined || last.outcome !== undefined || last.state !== opts.dropUndecided)
      throw new Error(
        `no undecided ${opts.dropUndecided} row to drop (newest is ${String(last?.state)})`,
      );
    // Counters the dead visit had already settled before its row was written — the purse the edge
    // entering the step billed, and the marker that edge set. Everything else is the fold's.
    const counters = foldCounters(rows.slice(0, rows.length - 1), 1, true);
    const kept = rows.slice(0, rows.length - 1);
    const position = foldLog({ steps: kept } as LeanRun, statePath);
    prior.steps = kept;
    prior.state = position.pos.state;
    prior.counters = { ...position.pos.counters, ...counters };
    delete prior.result;
    writeFileSync(statePath, JSON.stringify(prior, null, 2));
  }

  const prompts: string[] = [];
  const cwds: string[] = [];
  const created: { title: string; head: string; body: string }[] = [];
  const seed = await leanSeed(repoRoot);
  if (seed.baseSha === "") throw new Error(`seed failed: ${seed.why ?? "no reason"}`);

  let turn = 0;
  const dispatch = async (spec: DispatchSpec): Promise<DispatchResult> => {
    const t = (opts.turns ?? [])[Math.min(turn, (opts.turns ?? []).length - 1)] ?? {};
    turn++;
    const tree = spec.cwd ?? "";
    // A child only ever writes where a tree EXISTS. If the step under test dispatched into a directory
    // it never provisioned, the fixture saying nothing must not paper over that: the absence is the
    // defect, so it is recorded as one rather than silently dropping the bytes on the floor.
    if (!existsSync(tree))
      throw new Error(
        `the step dispatched a child into a tree that does not exist (${tree}) — provisioning never ran`,
      );
    // The record is kept on EVERY dispatch, including one whose seat re-opened its session without a
    // prompt: a step paid for that child, and a row that reads `prompts.length` as the dispatch count is
    // only honest if the count is the dispatch count.
    prompts.push(spec.prompt ?? "");
    cwds.push(spec.cwd ?? "");
    for (const [rel, text] of Object.entries(t.writes ?? {})) put(tree, rel, text);
    if (t.frozen === true) put(tree, FRESH_FROZEN_REL, FRESH_FROZEN_BYTES);
    const toolUses: unknown[] = [];
    if (t.submit === true)
      toolUses.push({
        name: "submit_tests",
        arguments: { criterionId: "AC1", testFiles: [FRESH_FROZEN_REL] },
      });
    if (t.blocked === true)
      toolUses.push({
        name: "report_blocked",
        arguments: { conflicts: [{ path: FRESH_FROZEN_REL, reason: "the assertion cannot hold" }] },
      });
    return {
      role: "developer",
      ok: true,
      // An empty text is what `emptyAnswer` means; a seat that answered says so in one word.
      text: t.emptyAnswer === true ? "" : "done",
      toolUses,
      ms: 1,
      exitCode: 0,
      // The numbers a real child reports, so a step's cost row is judged against a real shape.
      usage: { input: 5, output: 6, cacheRead: 1, cacheWrite: 2, cost: 0.125, turns: 3 },
    } as unknown as DispatchResult;
  };

  const scripted: Scripted = {
    ready: { kind: "ok" },
    specify: {
      kind: "ok",
      frozen: { [FRESH_FROZEN_REL]: "0".repeat(64) },
      tests: { AC1: [FRESH_FROZEN_REL] },
    },
    build: { kind: "ok" },
    challenge: { kind: "none" },
    verify: { kind: "green", verifiedHead: seed.baseSha },
    review: { kind: "done", reason: "review is scripted in this case" },
    ci: { kind: "green" },
    land: { kind: "merged" },
    handback: { kind: "done", posted: true },
    decline: { kind: "done", posted: true },
    ...opts.scripted,
  };
  const of = (state: Step["state"]): Outcome => {
    const o = scripted[state];
    if (o === undefined) throw new Error(`no scripted outcome for ${state}`);
    return o;
  };

  const specifyDeps: SpecifyDeps = {
    exec: stepExec,
    dispatch: dispatch as SpecifyDeps["dispatch"],
    fetchIssueBody: async () => FRESH_SPEC_BODY,
    loadConfig: (root, base) => loadWorkConfig(execp as never, root, base),
  };

  const handlers: LeanHandlers = {
    ...handlersFor(repoRoot, FRESH_ISSUE, {}, seed),
    ready: async () => of("ready"),
    specify: (ctx) =>
      opts.realSpecify === true ? specifyOutcome(ctx, specifyDeps) : Promise.resolve(of("specify")),
    build: async () => of("build"),
    challenge: async () => of("challenge"),
    verify: async () => of("verify"),
    publish: (ctx) =>
      publishOutcome(ctx, {
        exec: stepExec,
        fetchBody: async () => FRESH_SPEC_BODY,
        forge: () =>
          recordingForge(created, FRESH_PR_URL, FRESH_ISSUE, FRESH_SPEC_BODY)().then((f) => ({
            ...f,
            prList: async () => [
              {
                number: 9,
                title: "t",
                body: "",
                state: "OPEN",
                url: FRESH_PR_URL,
                headRefName: branch,
                baseRefName: "main",
                isDraft: true,
                labels: [],
              },
            ],
          })) as unknown as PublishDeps["forge"],
        issueSpec: async () => undefined,
        specBlock: async () => {
          throw new Error("this case's issue carries no spec block read");
        },
      } as unknown as PublishDeps),
    handback: (ctx) =>
      handbackOutcome(
        ctx,
        async () => {},
        async () => ({ shipped: false }),
        async () => undefined,
      ),
    ci: async () => of("ci"),
    direct:
      opts.direct === undefined
        ? (ctx) =>
            directOutcome(
              ctx,
              {
                ...(directDeps(false, repoRoot, FRESH_ISSUE, ctx) as DirectStepDeps),
                exec: (cmd, o) => gitExec(cmd, { ...(o ?? {}) }) as never,
                // The tree primitive is the production one AND runs through the fixture's git view, so a
                // case can watch the argv the step's own provisioning issued rather than reason about
                // source it cannot execute.
                ensureTree: (o) =>
                  ensureSpecifyWorktreeWithProvision(
                    (cmd, po) => gitExec(cmd, { ...(po ?? {}) }) as never,
                    o,
                  ) as never,
                dispatch: dispatch as DirectStepDeps["dispatch"],
                arm: () =>
                  ({ opts: {}, fired: () => undefined }) as never,
              },
            )
        : (ctx) => directOutcome(ctx, opts.direct?.(ctx) as DirectStepDeps),
    review: async () => of("review"),
    land: async () => of("land"),
    decline: async () => of("decline"),
  };

  const result = await withStubForge(fakeGhDir(FRESH_SPEC_BODY), () =>
    // A re-entered visit: the engine replays a step that has an outcome and RE-RUNS the step at the
    // head of the log, so the record a re-entry is handed is the log with its undecided tail removed —
    // the bytes a visit that died before its verdict left behind.
    runLean({
      repoRoot,
      issue: FRESH_ISSUE,
      handlers,
      seed: { version: seed.version, baseSha: seed.baseSha, branch, directFirst: true },
      now: () => FRESH_NOW,
    }),
  );

  // Every fact below is read from the record and the tree the visit left. The scratch repo can be torn
  // down by its own handle while the caller still reads them, and a case whose step threw on the defect
  // must still be able to read what the run wrote: `headOf` on an absent tree is what the defect looks
  // like, and it must not throw its way past the assertions.
  const ended = existsSync(path.join(wt, ".git")) ? await headOf(wt) : "";

  return {
    result,
    repoRoot,
    wt,
    branch,
    baseSha: seed.baseSha,
    prompts,
    cwds,
    created,
    stateFile: existsSync(statePath)
      ? (JSON.parse(readFileSync(statePath, "utf8")) as Record<string, unknown>)
      : {},
    head: ended,
    owned: (want: string) =>
      assertSpecifyWorktreeOwned(stepExec, {
        repoRoot,
        wt,
        baseSha: seed.baseSha,
        branch,
        headMustBe: want,
      }),
    dispose: () => repository?.dispose(),
  };
}

/** The states the run walked, in order. */
export function stepsOf(c: { result: { run: { steps: { state: string }[] } } }): string[] {
  return c.result.run.steps.map((s) => s.state);
}

/** The newest DECIDED row for one state. */
export function rowOf(
  c: { result: { run: { steps: Step[] } } },
  state: Step["state"],
): Step | undefined {
  return c.result.run.steps.filter((s) => s.state === state && s.outcome !== undefined).pop();
}

/** The precondition every fresh row states: this run started with no tree at all. */
export function preconditionNoTree(wt: string): boolean {
  return !existsSync(wt);
}

/** What a foreign-tree drive hands back. */
export interface ForeignCase {
  repoRoot: string;
  wt: string;
  /** The outcome the step recorded — `error` is the refusal the row wants; any other kind is the defect. */
  outcome: Outcome | undefined;
  /** The reason the engine recorded for that verdict, which is the primitive's own wording. */
  reason: string;
  /** Whether a child was paid for. A refusal must precede the dispatch. */
  dispatched: number;
  dispose: () => void;
}

/**
 * Drive a fresh run whose worktree path holds a DIRECTORY THAT IS NOT this repository's worktree.
 *
 * `ensureSpecifyWorktreeWithProvision` takes the ownership branch, which throws before a single
 * mutation, and the step must carry that refusal upward as infrastructure rather than reset somebody
 * else's bytes. The engine turns a step's throw into an `error` verdict on that step's row, so the row
 * reads the RECORDED refusal — the primitive's own words in `reason` — and reads `keep-me.txt` back
 * afterwards to prove no reset ran. A step that ACCEPTED the tree records a verdict that is not `error`
 * and never touches the bytes, and that is the assertion this case exists to fail.
 */
export async function runForeignTreeCase(): Promise<ForeignCase> {
  const c = await runFreshCase({
    turns: [{ writes: { "src/retry.ts": FRESH_IMPLEMENTED } }],
    foreign: true,
  });
  const direct = c.result.run.steps.filter((s) => s.state === "direct").pop();
  return {
    repoRoot: c.repoRoot,
    wt: c.wt,
    outcome: direct?.outcome,
    reason: direct?.outcome?.reason ?? direct?.outcome?.message ?? "",
    dispatched: c.prompts.length,
    dispose: () => c.dispose(),
  };
}
