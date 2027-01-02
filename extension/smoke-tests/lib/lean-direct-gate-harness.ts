/**
 * lib/lean-direct-gate-harness — the direct gate's run-counting stub, shared by the two suites that
 * ask how many project suites one gate pass paid for.
 *
 * A row states two things: the verdict, and how many suites were paid for (`roster@head`,
 * `roster@base`, `full@head`, …), because the saving the roster's base leg is judged on is a RUN COUNT
 * and not only a verdict. The stub therefore records the legs in order and the argv of every call it
 * answered, and it writes the roster's report in the shape the gate's own reader joins
 * (`classname::name`), so a row's failing id is read as a failing test rather than as stream noise. A
 * row that declares only the head run gets the same answer at the base, because the base leg is the
 * same ask of the same project and what the row asserts is the ASK.
 *
 * The attempt's first child takes the attempt's hand, so a row's
 * tracked-file edit or cut child lands wherever the step puts a developer; a row that asks what a fix
 * round did states that child's hand too — `fixTurn`, the round's seat — and reads back the gate's leg
 * counts. Those counts, not a stubbed verdict,
 * are what distinguishes a re-gate from a re-grade: a round that was followed by a real re-gate paid
 * for the roster's HEAD run again at the new head.
 */
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type ExecOpts, execp } from "../../src/exec.ts";
import type { DirectRoster, DirectVerifyRecord } from "../../src/lean-direct-fields.ts";
import type { DirectStepDeps } from "../../src/lean-direct-step.ts";
import { loadWorkConfig } from "../../src/lean/config.ts";
import { verifyCmdAtHead } from "../../src/lean/verify-cmd.ts";
import { type Outcome, type Step, loadRun } from "../../src/lean/state.ts";
import { probeWorktreePath } from "../../src/lean/verify-baseline.ts";
import { ROSTER_REPORT_FILE } from "../../src/lean/verify-roster-command.ts";
import { withEnv } from "./env-scope.ts";
import type { ChildTurn } from "./lean-direct-child-turn.ts";
import { gitExec } from "./lean-direct-git.ts";
import { ON_ISSUE, ON_SPEC_BODY, runDirectCase } from "./lean-direct-on-arm.ts";
import { SOURCE_WRITE, suiteFilesOf } from "./lean-direct-rows.ts";

/** What one run of the project's command does. */
export interface Answer {
  /** Exit status; 0 resolves. */
  code?: number;
  /** The executor RESOLVES with `code` instead of rejecting. */
  resolves?: boolean;
  /** The report leaves out the standing case `b`. */
  partial?: boolean;
  /** The run is killed at its bound. */
  killed?: boolean;
  /** The report's failing tests; `a` and `b` are the suite. `null` writes no report. */
  failing?: readonly string[] | null;
  /** Additional passing tests to write beside the standing cases. */
  passing?: readonly string[];
  /** The per-file base-version run, when a row also edits a pre-existing test. */
  edited?: Answer;
  /** A base leg whose report names `a`/`b` rather than the ids it was handed. */
  ids?: boolean;
  /** Write the gate's default report even when the command has no `{report}` operand. */
  writeReport?: boolean;
  /** Write a readable report with no test cases. */
  emptyReport?: boolean;
  /** Reject after writing the report without an executor exit code. */
  noExitStatus?: boolean;
  out?: string;
}
export type Leg =
  | "roster@head"
  | "roster@base"
  | "fast@head"
  | "fast@base"
  | "full@head"
  | "full@base";

/** What the base run was ASKED to run, as its argv carries it. */
export interface NarrowAsk {
  /** The runner words, in order, with the report pair removed by the harness. */
  operands: string[];
  /** The whole argv, so a row can see WHERE the files sit beside the report flag. */
  argv: string[];
  /** The base checkout's own path, so a row can name where the ask ran. */
  baseTree: string;
  /** The report path the base ask's own `--junitxml` flag names. */
  baseReport: string;
  /** How many times the project's runner was asked in the base checkout. */
  asks: number;
  /** How many times the roster's own base checkout was created. */
  checkouts: number;
  /** Every test the base run's own report named, as the gate's reader joins it (`classname::name`).
   *  Captured as the stub wrote it — the gate deletes the report when the run ends — so these ARE
   *  the counts the base run named, which is what the narrowed run's own base counts must equal. */
  baseNamed: string[];
}

/** The report pair the roster's own rendering appends; not part of a node id, so not an operand. */
export const REPORT_WORD = /--junit-?xml=/;
/** A whole-suite ask: no test file anywhere in the argv. */
export const WHOLE_SUITE = (argv: readonly string[]): boolean =>
  argv.length > 0 && !argv.some((w) => w.endsWith(".py"));

/** The head run's red test as a pytest report names it, and the file it is in. */
export const FAILING_ID = "tests.t::a";
export const FAILING_FILE = "tests/t.py";
export const FULL = "pytest -q tests";

export async function gate(
  answers: Partial<Record<Leg, Answer>>,
  /** The row's own `.pi/work.json` words beside the harness default, a base-commit
   *  `.pi/worktree-setup` body for the rows whose base checkout must be provisioned, and the fix
   *  round's own child (#2989): the state the step's second seat is bought from. */
  opts: {
    verify?: Record<string, string>;
    setupHook?: string;
    /** What the project's command does on the rounds AFTER the attempt's own gate — the re-gate at the
     *  head the fix round left (#2989). A row that asks whether the gate ran AGAIN states its answer
     *  here: a repaired head reports its tests green, which is what makes the re-gate's verdict the
     *  attempt's verdict's replacement rather than a copy of it. The same leg asked a SECOND time takes
     *  this answer — the direct fold amends the attempt's commit, so the head is unchanged and only the
     *  seat's bytes differ, and what a row means by "what the re-gate saw" is its own second ask. Absent
     *  is the first row's answer again. */
    after?: Partial<Record<Leg, Answer>>;
    /** What a red head's second roster run says. Absent is the same red again. */
    rerun?: Answer;
    /** The fix round's child: what it leaves on the tree, or how it died. Absent is one child only —
     *  the row that asks what no round bought. */
    fixTurn?: ChildTurn;
    /** The ticket reviewers, and the turns their fix and the round after it take. */
    ticketReview?: DirectStepDeps["review"];
    moreTurns?: ChildTurn[];
    /** The attempt child's turn, when the row's point is what the FIRST child left — an edit of a
     *  tracked file, or a child cut at its bound with its bytes still uncommitted. Absent is the
     *  rig's default write. */
    turn?: ChildTurn;
    /** Files the base commit carries, so a row's tracked-file edit edits something that was already
     *  there — the field shape, where the child continued a file mainline had authored. */
    baseFiles?: Record<string, string>;
    /** Rounds the table had already billed when the visit started; the purse rows state their own. */
    buildAttempts?: number;
    /** The tier's own baseline probe answers RED: the mainline authored that tier, so its head red is
     *  excused and buys no round. A row whose red has no oracle at all says so — an unanswered base leg
     *  resolves with no exit code, which the base probe reads as a clean exit, i.e. a tier the base
     *  passed, which is an oracle. */
    tierRedAtBase?: boolean;
    /** Answers for the pre-dispatch base fast-tier probes, in order. Absent is one green probe. */
    baseVerify?: Answer[];
    /** Fixture mutant: disable the pre-check through its existing switch. */
    skipBaseVerify?: boolean;
  } = {},
): Promise<{
  runs: string;
  /** How often the roster ran a red head again. */
  reruns: number;
  verify: Partial<DirectVerifyRecord>;
  reloaded: Partial<DirectVerifyRecord>;
  /** The base checkout's runner invocations: its argv per ask, so a row counts the asks and reads
   *  what the last one carried. */
  baseAsk: NarrowAsk;
  /** Per-leg counts across the whole drive — the attempt's gate and any fix round's re-gate. The number
   *  of gate PASSES a row asks about is `legs["fast@head"]`: the one leg every pass pays for exactly once
   *  and no other part of a pass touches. */
  legs: Partial<Record<Leg, number>>;
  /** Per-leg counts over the rounds AFTER the attempt's own gate — what the re-gate paid for. A re-grade
   *  (a step that recorded the first reading twice) leaves every count here at zero. The count is the
   *  whole of the row's own `after` answers minus what the attempt's gate had already asked for, so a
   *  row states what the re-gate SAW and this says whether it actually looked. A leg's count beyond its
   *  first is also what says the gate ran AGAIN. */
  legsAfter: Partial<Record<Leg, number>>;
  /** The gate's own roster figures, from the record the step persisted. */
  roster: Partial<DirectRoster>;
  /** The direct step's outcome, as the engine recorded it (dispatch rows, head, reason). */
  outcome: Partial<Outcome>;
  /** The same direct outcome read back from the durable run record. */
  reloadedOutcome: Record<string, unknown>;
  /** The reporting step's recorded comment, when the run handed back. */
  handback: Record<string, unknown>;
  /** Every brief the step's children were given, one per dispatch. */
  prompts: string[];
  /** The worktree the run owns — the seat's own tree, which its brief must name. */
  wt: string;
  /** The commit the branch holds when the visit ended. */
  head: string;
}> {
  const seen: Leg[] = [];
  const fastCommand = opts.verify?.fast ?? "lint";
  let baseVerifyIndex = 0;
  let reruns = 0;
  let baseCheckouts = 0;
  /** The argv of every call the stub answered, in the order it saw them. */
  const argvSeen: string[][] = [];
  /** The tests named in each base-leg report, as the stub wrote them. */
  const baseReports: string[][] = [];
  const exec = async (cmd: string, o: ExecOpts = {}) => {
    const argv = o.argv;
    if (cmd === "git") {
      const at = argv?.findIndex((word, i) => word === "worktree" && argv[i + 1] === "add") ?? -1;
      const rosterBase =
        typeof o.cwd === "string" ? probeWorktreePath(o.cwd, ON_ISSUE, "roster") : undefined;
      if (at >= 0 && rosterBase !== undefined && argv?.slice(at + 2).includes(rosterBase))
        baseCheckouts++;
      return gitExec(cmd, o);
    }
    argvSeen.push(argv === undefined ? [cmd] : [...argv]);
    const cwd = String(o.cwd);
    const kind = argv !== undefined ? "roster" : cmd === fastCommand ? "fast" : "full";
    const leg = `${kind}@${cwd.endsWith("-base") ? "base" : "head"}` as Leg;
    // The pre-dispatch probes precede every head leg. Later base probes belong to the head gate.
    const precheck = leg === "fast@base" && !seen.includes("fast@head");
    // How many times this leg has already been asked: the attempt's gate is the first pass at every
    // leg, and everything from the second is the re-gate the fix round bought. Counted BEFORE the leg
    // is recorded, or the attempt's own first ask would read as a re-gate's.
    // The roster asks a red head once more, straight after its base run (`verify-roster.ts`). That ask
    // gives the head's last answer again unless the row says otherwise, and `reruns` counts it, not `runs`.
    const rerun = leg === "roster@head" && seen.at(-1) === "roster@base";
    const passes =
      seen.filter((l) => l === leg).length -
      (leg === "fast@base" ? baseVerifyIndex : 0) -
      (rerun ? 1 : 0);
    if (rerun) reruns += 1;
    else seen.push(leg);
    // The first head run leaves a file behind; a rerun that still finds it stays red.
    const left = path.join(cwd, "left-by-the-first-run.txt");
    const stale = rerun && existsSync(left);
    if (leg === "roster@head" && !rerun && opts.rerun !== undefined) writeFileSync(left, "x");
    const a = precheck ? (opts.baseVerify?.[baseVerifyIndex] ?? {}) : (answers[leg] ?? {});
    if (precheck) baseVerifyIndex += 1;
    // A row that says its tier was red at the base too answers the base probe RED, so the gate reads that
    // red as the mainline's and does not attribute it to the run. Without a word, the harness's green legs
    // resolve with no exit code, which the base probe's own reader takes for a clean exit — and a tier
    // that the base PASSED is a red the run broke, which is an oracle for the fix round. A row whose whole
    // point is that no oracle exists must say so here.
    const tierRedAtBase =
      opts.tierRedAtBase === true && leg === "fast@base" && !precheck;
    // A row that declares only the HEAD roster run is a red-head row: the base leg the gate then runs
    // is the same ask of the same project, so it answers with the head's answer — the report a real
    // runner writes is whatever it writes, and the row's assertion is about the ASK, not the verdict.
    // A row that names `roster@base` keeps its own answer, which is what the fallback and absent-at-
    // base rows do.
    // On the rounds after the attempt's own gate, the round's own answer comes first: the same leg
    // asked at a head whose seat has repaired the source is a different run, and a row that says what
    // the re-gate saw must be believed.
    const primary = precheck
      ? a
      : (rerun && !stale ? opts.rerun : undefined) ??
      (passes > 0 ? opts.after?.[leg] : undefined) ??
      (leg === "roster@base" && answers[leg] === undefined ? (answers["roster@head"] ?? {}) : a);
    const answered =
      leg === "roster@head" &&
      argv !== undefined &&
      !argv.some((word) => REPORT_WORD.test(word)) &&
      primary.edited !== undefined
        ? primary.edited
        : primary;
    // The gate's own parse rule: a roster report names each test `classname::name`, so a row that
    // asks for a head failure hands the id in THAT shape — a row naming a bare `a` gets the same
    // test the gate sees as `t::a`.
    const gateNamed = (n: string): string => (n.includes("::") ? n : `t::${n}`);
    const report =
      argv?.find((w) => w.endsWith(".xml")) ??
      (kind === "roster" && answered.writeReport === true
        ? path.join(cwd, ROSTER_REPORT_FILE)
        : undefined);
    // A red roster row must be red in the REPORT, not only on the stream: the roster's verdicts come
    // from the report, so a row naming a failing id writes the `<testcase>` for that id — in the
    // `classname::name` shape the gate's own reader joins — beside the green ones it always names.
    // A name with no `::` in it is an id the template CANNOT express, and the row that asks for the
    // whole-suite fallback needs it reported red like any other, so nothing is filtered out here.
    const reported = answered.failing ?? [];
    if (report !== undefined && answered.failing !== null) {
      // The failing names as the gate's reader would join them, so a `<testcase>` is marked red by
      // comparing like with like.
      const failing = (answered.failing ?? []).map(gateNamed);
      // The cases one run's report names, mirroring what a real runner runs. A base run ASKED for test
      // files names the row's own tests in them, the file in `classname` and the case in `name`. Every other run is the project's own whole suite and reports every
      // failing name the row gave, beside its two standing cases — which is what makes a head-red row
      // red in the REPORT and not only on the stream, and what keeps a narrowed base run's OWN counts
      // distinguishable from the whole suite's: the narrowed run names only those files' tests.
      const askedFiles =
        leg === "roster@base" && answered.ids !== true && argv !== undefined && !WHOLE_SUITE(argv);
      const headAsks = seen.filter((l) => l === "roster@head").length;
      const headRoster =
        (headAsks > 1 ? opts.after?.["roster@head"] : undefined) ?? answers["roster@head"];
      const cases = askedFiles
        ? [...(headRoster?.failing ?? []), ...reported, ...(answered.passing ?? [])]
        : [
            "a",
            ...(answered.partial === true ? [] : ["b"]),
            ...((rerun && headRoster?.failing) || []),
            ...reported,
            ...(answered.passing ?? []),
          ];
      const names = answered.emptyReport === true ? [] : [...new Set(cases)];
      const caseOf = (n: string): [string, string] => {
        const cut = n.lastIndexOf("::");
        // An id with no `::` in it is one the template cannot EXPRESS, and the roster's own reader
        // joins `name` whatever it holds. Splitting such a name on a space would invent two cases out
        // of one test, so the whole name stays the case and `t` is its class, as `gateNamed` says.
        return cut <= 0 ? ["t", n] : [n.slice(0, cut), n.slice(cut + 2)];
      };
      const xml = `<testsuite>${names
        .map((n) => {
          const [classname, name] = caseOf(n);
          return failing.includes(gateNamed(n))
            ? `<testcase classname="${classname}" name="${name}"><failure/></testcase>`
            : // Closed in full: a name may hold a raw `>`, which ends the reader's tag early.
              `<testcase classname="${classname}" name="${name}"></testcase>`;
        })
        .join("")}</testsuite>`;
      writeFileSync(path.resolve(cwd, report.replace(/^--junitxml=/, "")), xml);
      // The gate removes its report before the row can read it, so the harness keeps what the base
      // leg wrote — the same join the gate's own reader applies to those bytes: `classname::name`.
      if (leg === "roster@base") baseReports.push(names.map((n) => caseOf(n).join("::")));
    }
    // Long enough that a leg that ran is told from one that did not.
    await new Promise((r) => setTimeout(r, 60));
    if (answered.killed === true)
      throw Object.assign(new Error("killed"), { killed: true, timedOutKill: true, code: null });
    if (answered.noExitStatus === true)
      throw Object.assign(new Error("no exit status"), {
        stdout: answered.out ?? "",
        stderr: "",
      });
    if (answered.resolves === true)
      return { code: answered.code, stdout: answered.out ?? "", stderr: "" };
    if ((answered.code ?? 0) !== 0)
      throw Object.assign(new Error("red"), {
        code: answered.code,
        stdout: answered.out ?? "",
        stderr: "",
      });
    // The row says its tier was red at the base too, so the base probe comes back with a code AND the
    // tier's own words: `classifyBaseRun` reads a red only from an observed run that named a code and
    // printed something, and answers `unknown` (a refusal, not an excuse) for a silent one.
    if (tierRedAtBase)
      throw Object.assign(new Error("red at the base too"), {
        code: 1,
        stdout: answered.out ?? "the tier was red at the base commit",
        stderr: "",
      });
    return { stdout: a.out ?? "", stderr: "" };
  };
  const ran = await withEnv(
    {
      PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1",
      PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "1",
      ...(opts.skipBaseVerify === true ? { PI_ENSEMBLE_DEVELOP_BASELINE_PROBE: "0" } : {}),
    },
    () =>
      runDirectCase({
        turns: [
          // The attempt's first child, its finisher (which changes nothing), then the fix round's seat.
          opts.turn ?? { writes: SOURCE_WRITE },
          {},
          ...(opts.fixTurn === undefined ? [] : [opts.fixTurn]),
          ...(opts.moreTurns ?? []),
        ],
        // `t.py` is the file of the standing cases, `t::a` and `t::b`.
        baseFiles: { [FAILING_FILE]: "\n", "t.py": "\n", ...opts.baseFiles },
        directFirst: true,
        ...(opts.ticketReview === undefined ? {} : { ticketReview: opts.ticketReview }),
        ...(opts.buildAttempts === undefined ? {} : { buildAttempts: opts.buildAttempts }),
        telemetryGate: {
          verify: {
            fast: "lint",
            full: FULL,
            // The default names NO `verify.roster`: the command the gate DERIVES from `verify.test`
            // is the one the narrowed base leg can be asked with, and `JSON.stringify` drops an
            // `undefined` key, so a row cannot fall back by naming the absent one.
            test: "pytest -q {file}",
            testGlob: "*_test.ts",
            ...opts.verify,
          },
          testDir: "tests",
        },
        telemetry: {
          exec,
          loadConfig: (root: string, base: string) => loadWorkConfig(execp, root, base, false),
          readVerifyCmd: (wt: string, head: string) => verifyCmdAtHead(execp, wt, head),
          fetchIssueBody: async () => ON_SPEC_BODY,
        },
        suiteFiles: suiteFilesOf("tests/retry_test.ts"),
        ...(opts.setupHook === undefined ? {} : { setupHook: opts.setupHook }),
      }),
  );
  const directOutcome = (steps: readonly Step[] | undefined): Partial<Outcome> =>
    steps?.find((s) => s.state === "direct")?.outcome ?? {};
  const of = (steps: readonly Step[] | undefined): Partial<DirectVerifyRecord> =>
    directOutcome(steps).directVerify ?? {};
  // The base checkout's runner invocations: its argv per ask, so a row counts the asks and reads
  // what the last one carried.
  const baseAsks = seen
    .map((leg, i) => (leg === "roster@base" ? i : -1))
    .filter((i) => i >= 0)
    .map((i) => argvSeen[i] ?? []);
  const ask = baseAsks[0] ?? [];
  // The tree word and the report path the base ask carries: the report WORD ends in the report file
  // name too, so it is taken out before the tree is looked for.
  const treeWord = ask.find((w) => !REPORT_WORD.test(w) && w.endsWith("-base")) ?? "";
  const reportPath =
    ask.find((w) => REPORT_WORD.test(w))?.replace(/^--junit-?xml=/, "") ?? "tree-missing-report";
  // What the base leg's own report named, taken from the last base ask the stub answered (a row that
  // fell back to the suite has the whole suite here; a narrowed row has exactly the ids it was handed).
  const baseNamed = baseReports.at(-1) ?? [];
  // What the attempt's own gate asked for: the asks up to and including the first `fast@head`, the leg
  // every gate pass pays for exactly once and no other part of a pass touches.
  const firstPass: Partial<Record<Leg, number>> = {};
  const firstFast = seen.indexOf("fast@head");
  for (const leg of seen.slice(0, firstFast < 0 ? seen.length : firstFast + 1))
    firstPass[leg] = (firstPass[leg] ?? 0) + 1;
  const legs: Partial<Record<Leg, number>> = {};
  for (const leg of seen) legs[leg] = (legs[leg] ?? 0) + 1;
  // What the re-gate asked for, as a difference: a leg the attempt's gate also paid for is counted here
  // only beyond what the attempt needed it for, so a row's `after` answer earns its own leg. `full@base`
  // — which a red `full` always costs once — is not mistaken for a second gate pass, and a step that
  // re-recorded the first reading without re-running anything leaves every figure here at zero.
  // Each leg's asks beyond the attempt's own gate: what the re-gate asked, leg by leg. The direct fold
  // amends the attempt's own commit — one commit per attempt is the mode's rule — so the head the re-gate
  // judges is the head the attempt's gate judged, and a leg's count beyond what the first pass needed is
  // evidence of a second gate pass and of nothing else.
  const legsAfter: Partial<Record<Leg, number>> = {};
  for (const leg of seen) legsAfter[leg] = Math.max(0, (legs[leg] ?? 0) - (firstPass[leg] ?? 0));
  const direct = of(ran.result.run.steps);
  return {
    runs: seen.join(" "),
    reruns,
    verify: direct,
    legs,
    legsAfter,
    reloaded: of(loadRun(ran.repoRoot, ON_ISSUE)?.steps),
    outcome: directOutcome(ran.result.run.steps),
    reloadedOutcome: (loadRun(ran.repoRoot, ON_ISSUE)?.steps.find((s) => s.state === "direct")
      ?.outcome ?? {}) as Record<string, unknown>,
    handback:
      (ran.result.run.steps.find((s) => s.state === "handback")?.outcome ?? {}) as Record<
        string,
        unknown
      >,
    prompts: ran.prompts,
    wt: ran.wt,
    head: ran.head,
    roster: direct.roster === undefined ? {} : { ...direct.roster },
    baseAsk: {
      argv: ask,
      operands: ask.filter((w) => !REPORT_WORD.test(w) && w !== FULL.split(" ")[0]),
      baseTree: treeWord,
      baseReport: reportPath,
      asks: baseAsks.length,
      checkouts: baseCheckouts,
      baseNamed,
    },
  };
}
export type Row = Awaited<ReturnType<typeof gate>>;

/** Whether a reason says `full` was not run. */
export const saysSkipped = (r: Row): boolean =>
  String(r.verify.reason).includes("verify.full was not run");

/** What a row reports about its own run: the assertion sink it prints through, supplied by the suite. */
export type RowAssert = (cond: boolean, msg: string) => void;

/** One row: the verdict, the exact runs paid for, and whether the record and the reason claim the skip.
 *  The suite's own `assert` is the first argument, so the harness prints through the suite's sink and
 *  its failure count, and the two suites keep their own exit codes. */
export function checkRow(
  assert: RowAssert,
  name: string,
  r: Row,
  verdict: string,
  runs: string,
  full: boolean | undefined,
) {
  assert(
    r.verify.verdict === verdict,
    `(${name}) verdict ${verdict} (got ${String(r.verify.verdict)}: ${String(r.verify.reason)
      .replace(/\s*\n\s*/g, " | ")
      .slice(0, 200)})`,
  );
  const expectedRuns =
    (r.outcome.directBaseVerify as { status?: string } | undefined)?.status === "green" &&
    !runs.startsWith("fast@base")
      ? `fast@base ${runs}`
      : runs;
  assert(r.runs === expectedRuns, `(${name}) runs: ${expectedRuns} (got ${r.runs})`);
  assert(
    r.verify.fullSatisfied === full,
    `(${name}) fullSatisfied ${String(full)} (got ${String(r.verify.fullSatisfied)})`,
  );
  assert(
    saysSkipped(r) === (full === true) &&
      (r.verify.fullSatisfiedBy !== undefined) === (full === true),
    `(${name}) the reason and fullSatisfiedBy name a skip exactly when there was one`,
  );
}
