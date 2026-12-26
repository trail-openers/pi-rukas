/**
 * lean-direct-attempts — the rules of the `attempts` direct mode (`.pi/work.json` `lean.direct`), pure.
 *
 * Several mutually blind sessions each make the change and write tests for it. No model judges the
 * result: each attempt's own tests are run against the other attempts' non-test changes, and what
 * this module reads is only what those runs returned.
 *
 *   - a test set is SOUND when it passes on its author's change and fails at the base;
 *   - a change AGREES when at least two other attempts left a sound test set and it passes all of them;
 *   - the PICK is the change that passes the most sound test sets of the others, lowest number on a tie;
 *   - the ready verdict is `yes` only for an agreeing pick whose head broke no project test, is green
 *     in CI and changes no path a person has to merge.
 *
 * Every input of {@link readyVerdict} is an exit status, a path list or a step kind. A sentence a
 * model wrote is never one of them, so none can produce `yes`.
 *
 * The sessions and the runs are `lean-direct-attempts-step.ts`; the readers of a run's log are
 * `lean-direct-attempts-ready.ts`.
 */
import { globMatches, testLocationOf } from "./lean/config-test-location.ts";
import { ROSTER_PATH_MAX_CHARS } from "./lean/state-outcome-maps.ts";

/** How many sessions the mode buys. */
export const ATTEMPT_COUNT = 3;

/** How many other sound test sets a change must pass before it agrees. */
const AGREEMENT_MIN = 2;

/** One run of a test set on a tree: every file exited 0, one did not, or a run observed nothing. */
export type Cell = "pass" | "fail" | "error";

export type Agreement = "agreed" | "disagreed" | "unknown";

export type ReadyVerdict = "yes" | "no" | "could not verify";

/** A test file's own name, where the project configured no `verify.testGlob`. */
const RUNS_BY_NAME = /^(test[_-][^/]*|[^/]*[._-](test|spec))\.[^/.]+$/i;

/**
 * Which test-side path is a file the runner is handed: the project's `verify.testGlob` inside its
 * test directories where set, a conservative name pattern otherwise. A helper or a fixture beside
 * the tests travels with them and is not run on its own.
 */
export function runnableTest(verify: {
  testDir?: string;
  testDirs?: readonly string[];
  testGlob?: string;
}): (rel: string) => boolean {
  const loc = testLocationOf(verify);
  return (rel) => {
    const base = rel.split("/").pop() ?? "";
    if (loc === undefined) return RUNS_BY_NAME.test(base);
    return loc.testDirs.some((d) => rel.startsWith(`${d}/`)) && globMatches(loc.testGlob, base);
  };
}

/** One attempt's changed paths, split: its tests, everything else, and the test files to run. */
export interface AttemptSplit {
  tests: string[];
  other: string[];
  run: string[];
}

/** Split an attempt's changed paths. A deleted test file travels with the tests and is not run. */
export function splitChanged(
  changed: readonly string[],
  o: {
    isTest: (rel: string) => boolean;
    runs: (rel: string) => boolean;
    exists: (rel: string) => boolean;
  },
): AttemptSplit {
  const tests = changed.filter((p) => o.isTest(p));
  return {
    tests,
    other: changed.filter((p) => !o.isTest(p)),
    run: tests.filter((p) => o.runs(p) && o.exists(p)),
  };
}

/** What the cross-check observed for one attempt. */
export interface AttemptRuns {
  n: number;
  /** Whether its session was given a tree and its dispatch answered. */
  ran: boolean;
  /** It left a non-test change. */
  changed: boolean;
  /** Its tests at the base, without its change. Absent when it has no test to run. */
  atBase?: Cell;
  /** Its tests on its own change. */
  own?: Cell;
  /** Its tests on each OTHER attempt's change, by that attempt's number. */
  on: Readonly<Record<number, Cell>>;
  /** Output tokens its session reported. */
  tokens: number;
}

/** One attempt as the record and the reports carry it. */
export interface AttemptRow {
  n: number;
  ran: boolean;
  changed: boolean;
  /** Its test set passes on its own change and fails at the base. */
  sound: boolean;
  /** Sound test sets of the others its change passes, and fails. */
  passed: number;
  failed: number;
  tokens: number;
}

/** Soundness, agreement and the pick, from the runs alone. */
export function judgeAttempts(runs: readonly AttemptRuns[]): {
  rows: AttemptRow[];
  pick?: number;
  agreement: Agreement;
} {
  const sound = runs.filter((r) => r.ran && r.changed && r.own === "pass" && r.atBase === "fail");
  const rows = runs.map((r): AttemptRow => {
    const changed = r.ran && r.changed;
    const others = changed ? sound.filter((s) => s.n !== r.n) : [];
    return {
      n: r.n,
      ran: r.ran,
      changed,
      sound: sound.includes(r),
      passed: others.filter((s) => s.on[r.n] === "pass").length,
      failed: others.filter((s) => s.on[r.n] === "fail").length,
      tokens: r.tokens,
    };
  });
  let best: AttemptRow | undefined;
  for (const row of [...rows].sort((a, b) => a.n - b.n))
    if (row.ran && row.changed && (best === undefined || row.passed > best.passed)) best = row;
  if (best === undefined) return { rows, agreement: "unknown" };
  const others = sound.filter((s) => s.n !== best.n).length;
  const agreement =
    others < AGREEMENT_MIN
      ? "unknown"
      : best.failed > 0
        ? "disagreed"
        : best.passed === others
          ? "agreed"
          : "unknown";
  return { rows, pick: best.n, agreement };
}

/** What a `direct` step of this mode records, beside its head. */
export interface AttemptsRecord {
  rows: AttemptRow[];
  /** The attempt whose change the step committed. Absent when no attempt left one. */
  pick?: number;
  /** The pick's agreement; `unknown` without a pick. */
  agreement: Agreement;
  /** Paths of the committed change a person has to merge. Absent when they could not be read. */
  personPaths?: string[];
  /** How many paths the committed result does not match the pick's snapshot. */
  differing: number;
  /** Printable paths among those differences; the count is authoritative when this is cut. */
  differs?: string[];
  /** Why the cross-check did not run, when it did not. */
  unverified?: string;
}

/** How many paths one list of the record names. */
export const ATTEMPT_PATHS_MAX = 25;
const WHY_MAX = 300;

const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const isPaths = (v: unknown): v is string[] =>
  Array.isArray(v) &&
  v.length <= ATTEMPT_PATHS_MAX &&
  v.every(
    (p) =>
      typeof p === "string" && p !== "" && !/\p{Cc}/u.test(p) && p.length <= ROSTER_PATH_MAX_CHARS,
  );
const AGREEMENTS: readonly unknown[] = ["agreed", "disagreed", "unknown"];

/** Why an `attempts` record is not one a run may carry, or `undefined`. */
export function attemptsProblem(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return "outcome attempts must be an object";
  const v = value as Record<string, unknown>;
  if (!Array.isArray(v.rows) || v.rows.length > ATTEMPT_COUNT)
    return `outcome attempts.rows must hold at most ${String(ATTEMPT_COUNT)} rows`;
  for (const raw of v.rows as unknown[]) {
    const r = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
    if (![r.n, r.passed, r.failed, r.tokens].every(isCount))
      return "outcome attempts.rows entries need non-negative integers n, passed, failed and tokens";
    if (
      typeof r.ran !== "boolean" ||
      typeof r.changed !== "boolean" ||
      typeof r.sound !== "boolean"
    )
      return "outcome attempts.rows entries need booleans ran, changed and sound";
  }
  if (
    v.pick !== undefined &&
    !(v.rows as AttemptRow[]).some((r) => r.n === v.pick && r.ran && r.changed)
  )
    return "outcome attempts.pick must name an attempt that ran and left a change";
  if (!AGREEMENTS.includes(v.agreement))
    return "outcome attempts.agreement must be agreed, disagreed or unknown";
  if (!isCount(v.differing)) return "outcome attempts.differing must be a non-negative integer";
  if (v.pick === undefined && v.differing !== 0)
    return "outcome attempts.differing must be 0 without a pick";
  for (const key of ["personPaths", "differs"] as const)
    if (v[key] !== undefined && !isPaths(v[key]))
      return `outcome attempts.${key} must be at most ${String(ATTEMPT_PATHS_MAX)} printable paths`;
  if (v.unverified !== undefined)
    if (
      typeof v.unverified !== "string" ||
      v.unverified.length > WHY_MAX ||
      /\p{Cc}/u.test(v.unverified)
    )
      return `outcome attempts.unverified must be one line of at most ${String(WHY_MAX)} characters`;
  return undefined;
}

/** A path list as the record may carry it: printable entries only, cut at the cap. */
export function recordPaths(paths: readonly string[]): string[] {
  return paths.filter((p) => isPaths([p])).slice(0, ATTEMPT_PATHS_MAX);
}

/** One line as the record may carry it. */
export function recordWhy(why: string): string {
  return why.replace(/\p{Cc}+/gu, " ").slice(0, WHY_MAX);
}

/** The record rebuilt from validated fields only, or nothing: the `buildOutcome` discipline. */
export function attemptsField(oc: Record<string, unknown>): { attempts?: AttemptsRecord } {
  if (oc.attempts === undefined || attemptsProblem(oc.attempts) !== undefined) return {};
  const v = oc.attempts as AttemptsRecord;
  return {
    attempts: {
      rows: v.rows.map(({ n, ran, changed, sound, passed, failed, tokens }) => ({
        n,
        ran,
        changed,
        sound,
        passed,
        failed,
        tokens,
      })),
      ...(v.pick === undefined ? {} : { pick: v.pick }),
      agreement: v.agreement,
      differing: v.differing,
      ...(v.personPaths === undefined ? {} : { personPaths: [...v.personPaths] }),
      ...(v.differs === undefined ? {} : { differs: [...v.differs] }),
      ...(v.unverified === undefined ? {} : { unverified: v.unverified }),
    },
  };
}

/** What the verdict is read from. Each field is something a command or the forge returned. */
export interface ReadyFacts {
  record: AttemptsRecord;
  /** The head's own gate: project tests that passed at the base, run again at the head. */
  gate?: "green" | "red" | "unknown";
  /** The `ci` step's answer for that head; absent when it did not run. */
  ci?: "green" | "red";
  /** Existing test files edited by the change whose base version fails at the head. */
  baseVersionRed?: number;
}

export interface Ready {
  verdict: ReadyVerdict;
  reasons: string[];
}

/**
 * The ready verdict. A part that ran and failed is `no`; otherwise a part that could not run is
 * `could not verify`; `yes` is what is left when every part ran and passed.
 */
export function readyVerdict(f: ReadyFacts): Ready {
  const { record } = f;
  if (record.pick === undefined) {
    const notRan = record.rows.filter((r) => !r.ran).length;
    return notRan === 0
      ? { verdict: "no", reasons: ["no attempt left a change"] }
      : {
          verdict: "could not verify",
          reasons: [
            `${String(notRan)} of ${String(ATTEMPT_COUNT)} sessions could not run and no attempt left a change`,
          ],
        };
  }
  const row = record.rows.find((r) => r.n === record.pick);
  const no: string[] = [];
  const unknown: string[] = [];
  const said = `attempt ${String(record.pick)} passes ${String(row?.passed ?? 0)} and fails ${String(row?.failed ?? 0)} of the other attempts' sound test sets`;
  if (row === undefined) unknown.push("the picked attempt's result could not be read");
  if (record.agreement === "disagreed") no.push(`no agreement: ${said}`);
  if (record.agreement === "unknown")
    unknown.push(
      `agreement needs ${String(AGREEMENT_MIN)} other sound test sets: ${record.unverified ?? said}`,
    );
  const notRan = record.rows.filter((r) => !r.ran).length;
  if (notRan > 0)
    unknown.push(`${String(notRan)} of ${String(ATTEMPT_COUNT)} sessions could not run`);
  if (!Number.isSafeInteger(record.differing) || record.differing < 0)
    unknown.push("the committed change could not be compared with the pick");
  else if (record.differing > 0)
    unknown.push(
      `the committed change differs from the pick in ${String(record.differing)} path(s)${
        (record.differs ?? []).length === 0 ? "" : `: ${record.differs?.join(", ")}`
      }`,
    );
  if (f.baseVersionRed !== undefined && f.baseVersionRed > 0)
    unknown.push(
      `the change edits ${String(f.baseVersionRed)} existing test file(s) whose version at the base fails at the head`,
    );
  if (f.gate === "red") no.push("a project test that passed at the base fails at the head");
  if (f.gate !== "red" && f.gate !== "green")
    unknown.push("the project's tests could not be compared between the base and the head");
  if (f.ci === "red") no.push("CI is red on the head");
  if (f.ci === undefined) unknown.push("CI did not run on the head");
  if (record.personPaths === undefined)
    unknown.push("the paths a person has to merge could not be read");
  else if (record.personPaths.length > 0)
    no.push(`a person has to merge a change to ${record.personPaths.join(", ")}`);
  if (no.length > 0) return { verdict: "no", reasons: [...no, ...unknown] };
  if (unknown.length > 0) return { verdict: "could not verify", reasons: unknown };
  return {
    verdict: "yes",
    reasons: [
      `${said}; no project test that passed at the base fails; CI is green; no path a person has to merge changed`,
    ],
  };
}
