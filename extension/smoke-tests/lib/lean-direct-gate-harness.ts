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
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { execp } from "../../src/exec.ts";
import { loadWorkConfig } from "../../src/lean/config.ts";
import { loadRun } from "../../src/lean/state.ts";
import { withEnv } from "./env-scope.ts";
import { gitExec } from "./lean-direct-git.ts";
import { ON_ISSUE, ON_SPEC_BODY, runDirectCase } from "./lean-direct-on-arm.ts";
import { SOURCE_WRITE, suiteFilesOf } from "./lean-direct-rows.ts";

/** What one run of the project's command does. */
export interface Answer {
  /** Exit status; 0 resolves. */
  code?: number;
  /** The executor RESOLVES with `code` instead of rejecting. */
  resolves?: boolean;
  /** The run is killed at its bound. */
  killed?: boolean;
  /** The report's failing tests; `a` and `b` are the suite. `null` writes no report. */
  failing?: string[] | null;
  /** A base leg whose report names `a`/`b` rather than the ids it was handed. */
  ids?: boolean;
  out?: string;
}
export type Leg = "roster@head" | "roster@base" | "fast@head" | "full@head" | "full@base";

/** One narrowing shape: the ids the narrowed base run was ASKED to run, as its argv carries them. */
export interface NarrowAsk {
  /** The runner words, in order, with the report pair removed by the harness. */
  operands: string[];
  /** The whole argv, so a row can see WHERE the ids sit beside the report flag. */
  argv: string[];
  /** The base checkout's own path, so a row can name where the ask ran. */
  baseTree: string;
  /** The report path the base ask's own `--junitxml` flag names. */
  baseReport: string;
  /** How many times the project's runner was asked in the base checkout. */
  asks: number;
  /** Every test the base run's own report named, as the gate's reader joins it (`classname::name`).
   *  Captured as the stub wrote it — the gate deletes the report when the run ends — so these ARE
   *  the counts the base run named, which is what the narrowed run's own base counts must equal. */
  baseNamed: string[];
}

/** The report pair the roster's own rendering appends; not part of a node id, so not an operand. */
export const REPORT_WORD = /--junit-?xml=/;
/** A whole-suite ask: no node id anywhere in the argv, and the tree word still there. */
export const WHOLE_SUITE = (argv: readonly string[]): boolean =>
  argv.length > 0 && !argv.some((w) => w.includes("::"));

/** The head run's red test, in the shape a pytest report names it. */
export const FAILING_ID = "tests/t.py::a";
export const FULL = "pytest -q tests";

export async function gate(
  answers: Partial<Record<Leg, Answer>>,
  /** The row's own `.pi/work.json` words beside the harness default, and a base-commit
   *  `.pi/worktree-setup` body for the rows whose base checkout must be provisioned. */
  opts: { verify?: Record<string, string>; setupHook?: string } = {},
): Promise<{
  runs: string;
  verify: Record<string, unknown>;
  reloaded: Record<string, unknown>;
  /** What the base checkout's runner was asked, once its report pair is taken out. */
  baseAsk: NarrowAsk;
  /** The gate's own roster figures, from the record the step persisted. */
  roster: Record<string, unknown>;
}> {
  const seen: Leg[] = [];
  /** The argv of every call the stub answered, in the order it saw them. */
  const argvSeen: string[][] = [];
  /** The tests named in each base-leg report, as the stub wrote them. */
  const baseReports: string[][] = [];
  const exec = async (cmd: string, o: Record<string, unknown> = {}): Promise<unknown> => {
    if (cmd === "git") return gitExec(cmd, o);
    const argv = o.argv as string[] | undefined;
    argvSeen.push(argv === undefined ? [cmd] : [...argv]);
    const cwd = String(o.cwd);
    const kind = argv !== undefined ? "roster" : cmd === "lint" ? "fast" : "full";
    const leg = `${kind}@${cwd.endsWith("-base") ? "base" : "head"}` as Leg;
    seen.push(leg);
    const a = answers[leg] ?? {};
    // A row that declares only the HEAD roster run is a red-head row: the base leg the gate then runs
    // is the same ask of the same project, so it answers with the head's answer — the report a real
    // runner writes is whatever it writes, and the row's assertion is about the ASK, not the verdict.
    // A row that names `roster@base` keeps its own answer, which is what the fallback and absent-at-
    // base rows do.
    const answered =
      leg === "roster@base" && answers[leg] === undefined ? (answers["roster@head"] ?? {}) : a;
    // The gate's own parse rule: a roster report names each test `classname::name`, so a row that
    // asks for a head failure hands the id in THAT shape — a row naming a bare `a` gets the same
    // test the gate sees as `t::a`.
    const gateNamed = (n: string): string => (n.includes("::") ? n : `t::${n}`);
    const report = argv?.find((w) => w.endsWith(".xml"));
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
      // The cases one run's report names, mirroring what a real runner runs. A base run ASKED node
      // ids names exactly those — the shape a pytest report splits them into, the file in `classname`
      // and the case in `name`. Every other run is the project's own whole suite and reports every
      // failing name the row gave, beside its two standing cases — which is what makes a head-red row
      // red in the REPORT and not only on the stream, and what keeps a narrowed base run's OWN counts
      // distinguishable from the whole suite's: the narrowed run names only the ids it was handed.
      const askedNodeIds =
        leg === "roster@base" &&
        answered.ids !== true &&
        argv?.some((w) => w.includes("::")) === true;
      const cases = askedNodeIds
        ? ((argv ?? []).filter(
            (w) => !w.startsWith("-") && !w.endsWith(".xml") && w !== cwd,
          ) as string[])
        : ["a", "b", ...reported];
      const names = [...new Set(cases)];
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
            : `<testcase classname="${classname}" name="${name}"/>`;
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
    if (answered.resolves === true)
      return { code: answered.code, stdout: answered.out ?? "", stderr: "" };
    if ((answered.code ?? 0) !== 0)
      throw Object.assign(new Error("red"), {
        code: answered.code,
        stdout: answered.out ?? "",
        stderr: "",
      });
    return { stdout: a.out ?? "", stderr: "" };
  };
  const ran = await withEnv(
    { PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1", PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "1" },
    () =>
      runDirectCase({
        turns: [{ writes: SOURCE_WRITE }],
        directFirst: true,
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
          loadConfig: (root: string, base: string) => loadWorkConfig(execp, root, base),
          fetchIssueBody: async () => ON_SPEC_BODY,
        },
        suiteFiles: suiteFilesOf("tests/retry_test.ts"),
        ...(opts.setupHook === undefined ? {} : { setupHook: opts.setupHook }),
      }),
  );
  const of = (steps: readonly { state: string; outcome?: unknown }[] | undefined) =>
    ((steps?.find((s) => s.state === "direct")?.outcome as Record<string, unknown> | undefined)
      ?.directVerify ?? {}) as Record<string, unknown>;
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
    ask
      .find((w) => REPORT_WORD.test(w))
      ?.replace(/^--junit-?xml=/, "") ?? `tree-missing-report`;
  // What the base leg's own report named, taken from the last base ask the stub answered (a row that
  // fell back to the suite has the whole suite here; a narrowed row has exactly the ids it was handed).
  const baseNamed = baseReports.at(-1) ?? [];
  const direct = of(ran.result.run.steps);
  return {
    runs: seen.join(" "),
    verify: direct,
    reloaded: of(loadRun(ran.repoRoot, ON_ISSUE)?.steps),
    roster: (of(ran.result.run.steps).projectRoster ?? {}) as Record<string, unknown>,
    baseAsk: {
      argv: ask,
      operands: ask.filter((w) => !REPORT_WORD.test(w) && w !== FULL.split(" ")[0]),
      baseTree: treeWord,
      baseReport: reportPath,
      asks: baseAsks.length,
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
    `(${name}) verdict ${verdict} (got ${String(r.verify.verdict)}: ${String(r.verify.reason).replace(/\s*\n\s*/g, " | ").slice(0, 200)})`,
  );
  assert(r.runs === runs, `(${name}) runs: ${runs} (got ${r.runs})`);
  assert(
    r.verify.fullSatisfied === full,
    `(${name}) fullSatisfied ${String(full)} (got ${String(r.verify.fullSatisfied)})`,
  );
  assert(
    saysSkipped(r) === (full === true) && (r.verify.fullSatisfiedBy !== undefined) === (full === true),
    `(${name}) the reason and fullSatisfiedBy name a skip exactly when there was one`,
  );
}
