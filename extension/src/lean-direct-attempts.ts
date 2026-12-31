/**
 * lean-direct-attempts — the rules of the `attempts` direct mode (`.pi/work.json` `lean.direct`), pure.
 *
 * Several mutually blind sessions each make the change and write tests for it. No model judges the
 * result: each attempt's own tests are run against the other attempts' complete changes, and what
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
import path from "node:path";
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
    if (rel.startsWith("-")) return false;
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
  /** Paths that can change what the project's own tests check: test-side paths no run is made of
   *  (helpers, fixtures) and what steers the runner. A pick that touches one is never a `yes`. */
  support: string[];
}

/** Files that a test runner or build tool reads by name, wherever they stand. */
const RUNNER_CONFIG = new RegExp(
  `^(${[
    "conftest\\.py|\\.?pytest\\.(ini|toml)|tox\\.ini|setup\\.(cfg|py)|pyproject\\.toml|noxfile\\.py|sitecustomize\\.py",
    "package\\.json|bunfig\\.toml|deno\\.jsonc?|tsconfig.*\\.json|\\..*rc(\\.[a-z]+)?|\\.rspec",
    ".*\\.(config|conf|setup|workspace)\\.[a-z]+|phpunit\\.xml(\\.dist)?",
    "(GNU)?[Mm]akefile|\\.?[Jj]ustfile|Rakefile|Taskfile\\.ya?ml|CMakeLists\\.txt",
    "Cargo\\.toml|build\\.rs|go\\.(mod|work)|pom\\.xml|.*\\.gradle(\\.kts)?",
  ].join("|")})$|(^|/)\\.cargo/config(\\.toml)?$`,
);

/** A word after one of these names a file or a module, whatever it looks like. */
const INTERPRETER = /^(-m|(.*\/)?(ba|da|z)?sh|(.*\/)?(python[\d.]*|node|bun|deno|ruby|perl))$/;

const bare = (p: string): string => p.replace(/\.[^./]+$/, "");

/**
 * Whether a path steers the project's checks: runner configuration, or a file one of its commands
 * names. A command can name a file from another directory, without its extension or as a module, so
 * a path that ENDS in the named one counts: too wide withholds a yes, too narrow gives a false one.
 */
export function steersChecks(commands: readonly string[]): (rel: string) => boolean {
  const texts = commands.map((c) => c.replace(/\\(.)/g, "$1"));
  const words = new Set<string>();
  const named = new Set<string>();
  for (const command of texts) {
    const said = command.split(/[\s;&|()"'`=]+/).filter((w) => w !== "");
    for (const [i, word] of said.entries()) {
      words.add(word);
      if (!INTERPRETER.test(said[i - 1] ?? "") && !/[./]/.test(word)) continue;
      const file = path.posix.normalize(word).replace(/^(\.\.?\/|\/)+|\/$/g, "");
      for (const name of [file, bare(file), word.replaceAll(".", "/")])
        if (/\w/.test(name)) named.add(name);
    }
  }
  const names = [...named].flatMap((n) => [n, `${n}/__main__`, `${n}/index`]);
  return (rel) =>
    RUNNER_CONFIG.test(rel.slice(rel.lastIndexOf("/") + 1)) ||
    RUNNER_CONFIG.test(rel) ||
    [rel, bare(rel)].some(
      (p) =>
        words.has(p) ||
        // The command's own text, so a quoted path with a space in it is found too.
        (/[/\s]/.test(p) && texts.some((t) => t.includes(p))) ||
        names.some((n) => p === n || p.endsWith(`/${n}`) || n.endsWith(`/${p}`)),
    );
}

/** Split an attempt's changed paths, classifying each path once. */
export function splitChanged(
  changed: readonly string[],
  o: {
    isTest: (rel: string) => boolean;
    runs: (rel: string) => boolean;
    exists: (rel: string) => boolean;
    steers?: (rel: string) => boolean;
  },
): AttemptSplit {
  const classified = changed.map((rel) => {
    const test = o.isTest(rel);
    const runnable = test && o.runs(rel);
    return { rel, test, runnable, exists: runnable && o.exists(rel) };
  });
  const tests = classified.filter((p) => p.test).map((p) => p.rel);
  return {
    tests,
    other: classified.filter((p) => !p.test).map((p) => p.rel),
    run: classified
      .filter((p) => p.runnable && p.exists && !p.rel.startsWith("-"))
      .map((p) => p.rel),
    support: classified
      .filter((p) => (p.test && !p.runnable) || o.steers?.(p.rel) === true)
      .map((p) => p.rel),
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
  /** Sound sets of the others whose cell on this change could not be run. */
  errors: number;
  tokens: number;
}

/** What the other attempts' sound test sets say of one change, from the rows alone. */
function agreementOf(rows: readonly AttemptRow[], of: AttemptRow): Agreement {
  const others = rows.filter((r) => r.sound && r.n !== of.n).length;
  if (others < AGREEMENT_MIN) return "unknown";
  if (of.failed > 0) return "disagreed";
  return of.errors === 0 && of.passed === others ? "agreed" : "unknown";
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
      errors: others.filter((s) => s.on[r.n] === "error").length,
      tokens: r.tokens,
    };
  });
  let best: AttemptRow | undefined;
  for (const row of [...rows].sort((a, b) => a.n - b.n))
    if (row.ran && row.changed && (best === undefined || row.passed > best.passed)) best = row;
  if (best === undefined) return { rows, agreement: "unknown" };
  return { rows, pick: best.n, agreement: agreementOf(rows, best) };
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
  /** Test-side support files whose change could not be verified by the attempt tests. */
  supportFiles: number;
  /** Printable support paths; the count is authoritative when this list is cut. */
  supportPaths?: string[];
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
  if (!Array.isArray(v.rows) || v.rows.length !== ATTEMPT_COUNT)
    return `outcome attempts.rows must hold exactly ${String(ATTEMPT_COUNT)} rows`;
  const numbers = new Set<number>();
  for (const raw of v.rows as unknown[]) {
    const r = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
    if (![r.n, r.passed, r.failed, r.errors, r.tokens].every(isCount))
      return "outcome attempts.rows entries need non-negative integers n, passed, failed, errors and tokens";
    if ((r.n as number) < 1 || (r.n as number) > ATTEMPT_COUNT || numbers.has(r.n as number))
      return `outcome attempts.rows must name each attempt 1..${String(ATTEMPT_COUNT)} exactly once`;
    numbers.add(r.n as number);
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
  if (!isCount(v.supportFiles))
    return "outcome attempts.supportFiles must be a non-negative integer";
  if (v.pick === undefined && (v.differing !== 0 || v.supportFiles !== 0))
    return "outcome attempts counts must be 0 without a pick";
  for (const key of ["personPaths", "differs", "supportPaths"] as const)
    if (v[key] !== undefined && !isPaths(v[key]))
      return `outcome attempts.${key} must be at most ${String(ATTEMPT_PATHS_MAX)} printable paths`;
  if (v.supportFiles === 0 && Array.isArray(v.supportPaths) && v.supportPaths.length > 0)
    return "outcome attempts.supportPaths contradicts supportFiles";
  if (v.unverified !== undefined)
    if (
      typeof v.unverified !== "string" ||
      v.unverified.length > WHY_MAX ||
      /[\p{Cc}\u2028\u2029]/u.test(v.unverified)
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
  return why.replace(/[\p{Cc}\u2028\u2029]+/gu, " ").slice(0, WHY_MAX);
}

/** The record rebuilt from validated fields only, or nothing: the `buildOutcome` discipline. */
export function attemptsField(oc: Record<string, unknown>): { attempts?: AttemptsRecord } {
  if (oc.attempts === undefined || attemptsProblem(oc.attempts) !== undefined) return {};
  const v = oc.attempts as AttemptsRecord;
  return {
    attempts: {
      rows: v.rows.map(({ n, ran, changed, sound, passed, failed, errors, tokens }) => ({
        n,
        ran,
        changed,
        sound,
        passed,
        failed,
        errors,
        tokens,
      })),
      ...(v.pick === undefined ? {} : { pick: v.pick }),
      agreement: v.agreement,
      differing: v.differing,
      supportFiles: v.supportFiles,
      ...(v.personPaths === undefined ? {} : { personPaths: [...v.personPaths] }),
      ...(v.differs === undefined ? {} : { differs: [...v.differs] }),
      ...(v.supportPaths === undefined ? {} : { supportPaths: [...v.supportPaths] }),
      ...(v.unverified === undefined ? {} : { unverified: v.unverified }),
    },
  };
}

/** What the verdict is read from. Each field is something a command or the forge returned. */
export interface ReadyFacts {
  record: AttemptsRecord;
  /** The head's own gate: project tests that passed at the base, run again at the head. */
  gate?: "green" | "red" | "unknown";
  /** The `ci` step's answer for that head; absent when no check ran there. */
  ci?: "green" | "red";
  /** Why no check ran, in the `ci` step's words. */
  ciReason?: string;
  /** The gate's own reason, used when it is neither green nor red. */
  gateReason?: string;
  /** Weakened existing test files edited by the change whose base version fails at the head. */
  baseVersionRed?: number;
}

export interface Ready {
  verdict: ReadyVerdict;
  reasons: string[];
}

/** A count of paths with the printable ones among them. */
const named = (count: number, paths: readonly string[] | undefined): string =>
  `${String(count)} path(s)${(paths ?? []).length === 0 ? "" : `: ${(paths ?? []).join(", ")}`}`;

/**
 * The ready verdict. A part that ran and failed is `no`; otherwise a part that could not run is
 * `could not verify`; `yes` is what is left when every part ran and passed. The record's shape is
 * `attemptsProblem`'s; the agreement is read from the rows again, never taken from the record alone.
 */
export function readyVerdict(f: ReadyFacts): Ready {
  const { record } = f;
  const no: string[] = [];
  const unknown: string[] = [];
  const notRan = record.rows.filter((r) => !r.ran).length;
  if (notRan > 0)
    unknown.push(`${String(notRan)} of ${String(ATTEMPT_COUNT)} sessions could not run`);
  if (record.unverified !== undefined) unknown.push(record.unverified);
  const row = record.rows.find((r) => r.n === record.pick);
  if (row === undefined) {
    const none = "no attempt left a change";
    return unknown.length === 0
      ? { verdict: "no", reasons: [none] }
      : { verdict: "could not verify", reasons: [...unknown, none] };
  }
  const said = `attempt ${String(row.n)} passes ${String(row.passed)} and fails ${String(row.failed)} of the other attempts' sound test sets`;
  const agreement = agreementOf(record.rows, row);
  if (agreement !== record.agreement)
    unknown.push("the recorded agreement contradicts the attempts' results");
  if (agreement === "disagreed") no.push(`no agreement: ${said}`);
  if (agreement === "unknown")
    unknown.push(
      `agreement needs ${String(AGREEMENT_MIN)} other sound test sets that all ran and passed: ${said}, and ${String(row.errors)} could not run`,
    );
  if (record.supportFiles > 0)
    unknown.push(
      `the change touches test support or test configuration no check covers, ${named(record.supportFiles, record.supportPaths)}`,
    );
  if (record.differing > 0)
    unknown.push(
      `the committed change differs from the cross-checked one in ${named(record.differing, record.differs)}`,
    );
  if ((f.baseVersionRed ?? 0) > 0)
    unknown.push(
      `the change weakens ${String(f.baseVersionRed)} existing test file(s) whose version at the base fails at the head`,
    );
  if (f.gate === "red") no.push("a project test that passed at the base fails at the head");
  else if (f.gate !== "green")
    unknown.push(
      `the project's tests could not be compared between the base and the head${f.gateReason === undefined ? "" : `: ${recordWhy(f.gateReason)}`}`,
    );
  if (f.ci === "red") no.push("CI is red on the head");
  else if (f.ci !== "green")
    unknown.push(
      `CI did not run on the head${f.ciReason === undefined ? "" : `: ${recordWhy(f.ciReason)}`}`,
    );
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
