/**
 * lean-direct-proof-review-checks — what a proof reviewer's reply says, and what the DRIVER's own
 * runs of its checks prove.
 *
 * The reviewer is a model and its claims are not evidence; a check the driver ran is. So the reply is
 * read for one thing only, a list of findings each naming a check and the command that runs it, and
 * every finding is then judged by running that command in the scratch tree at head, `PROOF_RUNS`
 * times, each under a timeout that kills the whole process group. A finding is PROVEN only when every
 * run exits non-zero on an assertion failure. Anything the driver cannot tell apart from a broken
 * check — a pass, a timeout, a kill, a collection, import or syntax error, a non-zero exit with no
 * assertion in its output, a check path outside the tree or not there — is unproven. When unsure,
 * unproven: a false "proven" hands a good head back, and a false "unproven" only discloses.
 *
 * The reply grammar is strict for the same reason: a reply missing `REVIEW: DONE`, or holding a
 * `FINDING:` line the grammar does not read, is unreadable, and unreadable is never clean.
 */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { FORGE_CONFIG_DIR_VARS } from "./child-forge-env.ts";
import { execp } from "./exec.ts";
import { isDenialLine } from "./lean-direct-proof-denial.ts";
import { type ProofRunRecord, runRecord } from "./lean-direct-proof-record.ts";
import {
  type ProofNormalised,
  normaliseProofLines,
  unmatchedStatements,
} from "./lean-direct-proof-review-normalise.ts";
import { runnerCouldNotStart } from "./lean-direct-proof-runner.ts";
import { gitConfigEnv, gitResets, toolchainHomeEnv } from "./lean-project-env.ts";

export const PROOF_SEVERITIES = ["CRITICAL", "HIGH", "MEDIUM", "LOW"] as const;
export type ProofSeverity = (typeof PROOF_SEVERITIES)[number];

/** One finding as the reviewer stated it. */
export interface ProofFinding {
  severity: ProofSeverity;
  /** The check file, relative to the scratch tree's root. */
  check: string;
  /** The shell command that runs it, from the scratch tree's root. */
  command: string;
  claim: string;
  /** The reviewer's own command, when the project's runner replaced it (`lean-direct-proof-runner.ts`). */
  reviewerCommand?: string;
}

export type ProofReply =
  | { ok: true; findings: ProofFinding[]; normalised?: ProofNormalised }
  | { ok: false; why: string };

/** What one finding's runs proved, and why not when they did not. */
export interface ProofVerdict {
  /** Red on an assertion at the head on every run. */
  proven: boolean;
  /** Set once the base run is asked: green there (a regression), or red there too. */
  regression?: boolean;
  /** The clock stopped the runs before a verdict: the step's stop, not a fact about the check. */
  stopped?: string;
  /** Over the cap: never run, so never judged (#2758 records it as not run). */
  notRun?: true;
  /** The driver would not run it: its path or its command is against the rules. */
  refused?: true;
  why: string;
}

/** How many times the driver runs each check; every run must be an assertion failure. */
export const PROOF_RUNS = 3;
/** One run's wall clock: the hang guard on a single check process, which nothing else ends. There is
 *  no total across runs (#2759 retired a 15-minute guess); the run count is finite. */
export const PROOF_CHECK_TIMEOUT_MS = 3 * 60_000;
/** The most findings the driver will run; the rest are disclosed unproven. */
export const PROOF_MAX_FINDINGS = 6;
const OUTPUT_MAX = 4 * 1024 * 1024;

/** The reply's last word, on a line of its own. */
export const REVIEW_DONE = "REVIEW: DONE";

/**
 * One finding line, exactly: four fields split from the LEFT, so a `|` inside the claim stays in the
 * claim and never shifts a field. The path and the command hold no `|` (a piped command is not a
 * finding the driver will run), and the claim may not end in one.
 */
const FINDING_LINE =
  /^FINDING: (CRITICAL|HIGH|MEDIUM|LOW) \| ([^|\s][^|]*?) \| ([^|\s][^|]*?) \| ([^|\s].*?)$/;
/**
 * A line that is SHAPED like a finding, however it is dressed: one that opens (after a bullet, a list
 * number or markdown emphasis) with "finding"/"findings", optionally after "critical" — `FINDING 1:`,
 * `Finding #1:`, `FINDINGS:`, `FINDING -`, `CRITICAL FINDING |` — or a markdown table row that names
 * one. Such a line must then match the grammar exactly. Prose that mentions a finding mid-sentence
 * is not shaped like one and stays readable.
 * No two neighbouring repeats can match the same text, so a long line is read in linear time.
 */
const LOOKS_LIKE_FINDING = /^\W*(?:\d+[.)]\s*(?:\*+\s*)?)?(?:critical\s+)?findings?\b/i;
const FINDING_TABLE_ROW = /^\s*\|.*finding/i;

/**
 * Read the reviewer's reply. Strict: the last non-empty line is `REVIEW: DONE`, and every line that
 * looks like a finding must match the grammar exactly once the closed set of formatting repairs is
 * applied (`lean-direct-proof-review-normalise.ts`), or the reply is unreadable. So is a reply with a
 * line that states a finding in a shape `statesFinding` knows and restates none in grammar exactly.
 */
export function parseProofReply(text: string): ProofReply {
  const raw = text.split("\n").map((l) => l.trim());
  const last = [...raw].reverse().find((l) => l !== "");
  if (last !== REVIEW_DONE) return { ok: false, why: `the last line is not "${REVIEW_DONE}"` };
  const { lines, normalised } = normaliseProofLines(raw, inGrammar, REVIEW_DONE);
  // The keyword with the none sentinel as its value denies the finding outright. It is read as no
  // finding only while it is the reply's only denial line: a second line shaped like a finding that the
  // grammar cannot read keeps the reply unreadable, and a line whose value asserts behaviour is never a
  // denial at all. A grammar-valid finding beside the sentinel is read and run, so it never launders.
  const denials = lines.filter(isDenialLine);
  const exempt = new Set(denials.length === 1 ? denials : []);
  const findings: ProofFinding[] = [];
  for (const line of lines) {
    if (exempt.has(line) || !shapedLikeFinding(line)) continue;
    const finding = readFindingLine(line);
    if (finding === undefined)
      return { ok: false, why: `an unreadable finding line: ${line.slice(0, 160)}` };
    findings.push(finding);
  }
  const [prose] = statedOutside(lines, findings);
  if (prose !== undefined)
    return { ok: false, why: `a finding stated outside the grammar: ${prose.slice(0, 160)}` };
  return { ok: true, findings, ...(normalised === undefined ? {} : { normalised }) };
}

const statedOutside = (lines: readonly string[], findings: readonly ProofFinding[]): string[] =>
  unmatchedStatements(
    lines.filter((l) => !shapedLikeFinding(l)),
    findings,
  );

const inGrammar = (line: string): boolean => readFindingLine(line) !== undefined;

const shapedLikeFinding = (line: string): boolean =>
  LOOKS_LIKE_FINDING.test(line) || FINDING_TABLE_ROW.test(line);

/** One trimmed line read by the grammar, or `undefined` when it is off it. */
function readFindingLine(line: string): ProofFinding | undefined {
  const m = FINDING_LINE.exec(line);
  if (m === null || /\|\s*$/.test(m[4] as string)) return undefined;
  return {
    severity: m[1] as ProofSeverity,
    check: (m[2] as string).trim(),
    command: (m[3] as string).trim(),
    claim: (m[4] as string).trim(),
  };
}

/**
 * What a reply carried, whatever else made it unreadable (#2757): how many lines were SHAPED like a
 * finding, and which of them were grammar-valid. A re-ask is held to this evidence, so a re-asked
 * answer can never silently drop or downgrade what the first reply already wrote in grammar. The
 * lines are the ones `parseProofReply` reads. `stated` holds each finding stated in prose and not
 * restated in grammar; it counts as shaped, and the re-ask must answer for it.
 */
export function proofReplyEvidence(text: string): {
  shaped: number;
  valid: ProofFinding[];
  stated: string[];
  normalised?: ProofNormalised;
} {
  let shaped = 0;
  const valid: ProofFinding[] = [];
  const raw = text.split("\n").map((l) => l.trim());
  const { lines, normalised } = normaliseProofLines(raw, inGrammar, REVIEW_DONE);
  // The same one-denial rule as `parseProofReply`, in the same words, so the two readers can never
  // disagree on what is finding-shaped — the fixed point the re-ask's `heldTo` is judged against.
  const denials = lines.filter(isDenialLine);
  const exempt = new Set(denials.length === 1 ? denials : []);
  for (const line of lines) {
    if (exempt.has(line) || !shapedLikeFinding(line)) continue;
    shaped++;
    const finding = readFindingLine(line);
    if (finding !== undefined) valid.push(finding);
  }
  const stated = statedOutside(lines, valid);
  shaped += stated.length;
  return { shaped, valid, stated, ...(normalised === undefined ? {} : { normalised }) };
}

/** Output that says the check FAILED ON AN ASSERTION: the only red that can prove anything. */
const ASSERTION =
  /\bAssertion(?:Failed)?Error\b|\bassertion failed\b|\bassertion `[^`]*` failed|\bexpect\(received\)|^E\s+assert\b|^--- FAIL: |\bComparisonFailure\b/im;
/** Output that says the check never reached its assertions: collection, import, syntax, setup. */
const NOT_REACHED =
  /ModuleNotFoundError|\bImportError\b|\bSyntaxError\b|\bIndentationError\b|errors? during collection|\bERROR collecting\b|collected 0 items|no tests ran|Cannot find (?:module|package)|ERR_MODULE_NOT_FOUND|command not found|No such file or directory|\[build failed\]|\[setup failed\]|fixture '[^']*' not found|error\[E\d{4}\]/i;

/**
 * Whether the checks may still run, read before EVERY run: the step's own stop (its budget or the
 * cycle deadline's reserve). No fixed total of its own (#2759).
 */
export interface ProofClock {
  stop: () => string | undefined;
}

export function proofClock(stepStop: () => string | undefined): ProofClock {
  return { stop: stepStop };
}

/** One run, as the driver saw it. */
interface CheckRun {
  code: number | null;
  timedOut: boolean;
  ms: number;
  output: string;
}

/** The variables a check inherits: the toolchain's locators and the locale, nothing that holds a key. */
const CHECK_ENV_ALLOW = [
  "PATH",
  "LANG",
  "LANGUAGE",
  "LC_ALL",
  "LC_CTYPE",
  "LC_MESSAGES",
  "TERM",
  "TZ",
  "USER",
  "LOGNAME",
  "SHELL",
  "JAVA_HOME",
  "GOROOT",
  "GOPATH",
  "CARGO_HOME",
  "RUSTUP_HOME",
  "PYENV_ROOT",
  "VIRTUAL_ENV",
  "CONDA_PREFIX",
  "NVM_DIR",
  "NODE_PATH",
  "BUN_INSTALL",
  "VOLTA_HOME",
];

/**
 * The env a check runs with: an ALLOW-LIST, not a scrub. The locale and the toolchain locators pass;
 * every other variable — model keys, cloud keys, forge tokens, driver knobs — does not exist for it.
 * `HOME` and `TMPDIR` are a throwaway directory, so no credential file under the operator's home is
 * read, and git refuses every transport (`protocol.allow=never`) and every prompt, so a check cannot
 * push even to a path.
 */
export function proofCheckEnv(): { env: NodeJS.ProcessEnv; dispose: () => void } {
  const root = mkdtempSync(path.join(tmpdir(), "lean-proof-env-"));
  const env: NodeJS.ProcessEnv = {};
  for (const name of CHECK_ENV_ALLOW) {
    const v = process.env[name];
    if (v !== undefined) env[name] = v;
  }
  const tmp = path.join(root, "tmp");
  mkdirSync(tmp);
  // The toolchain caches stay where a warm suite finds them, and the forge CLIs get an empty config root.
  Object.assign(env, toolchainHomeEnv());
  mkdirSync(path.join(root, "forge"));
  for (const name of FORGE_CONFIG_DIR_VARS) env[name] = path.join(root, "forge");
  Object.assign(env, {
    HOME: root,
    TMPDIR: tmp,
    GIT_TERMINAL_PROMPT: "0",
    GIT_SSH_COMMAND: "false",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    ...gitConfigEnv([["protocol.allow", "never"], ...gitResets()]),
  });
  return { env, dispose: () => rmSync(root, { recursive: true, force: true }) };
}

async function runOnce(
  cwd: string,
  command: string,
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
  runs?: ProofRunRecord[],
): Promise<CheckRun> {
  const start = Date.now();
  const run = await runOnceTimed(cwd, command, timeoutMs, env);
  const out = { ...run, ms: Date.now() - start };
  runs?.push(runRecord(out));
  return out;
}

async function runOnceTimed(
  cwd: string,
  command: string,
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
): Promise<Omit<CheckRun, "ms">> {
  try {
    const r = await execp(command, {
      cwd,
      env,
      timeout: timeoutMs,
      killGroup: true,
      maxBuffer: OUTPUT_MAX,
    });
    return { code: 0, timedOut: false, output: `${r.stdout}\n${r.stderr}` };
  } catch (err) {
    const e = err as { code?: unknown; killed?: boolean; stdout?: string; stderr?: string };
    return {
      code: typeof e.code === "number" ? e.code : null,
      timedOut: e.killed === true,
      output: `${e.stdout ?? ""}\n${e.stderr ?? ""}`,
    };
  }
}

/**
 * Whether `command` names the scratch tree `root` by its absolute path (as given or its real path):
 * `cd <root> &&`, `--rootdir=<root>`, `PYTHONPATH=<root>/src`. Such a command runs in the HEAD tree
 * wherever it is started, so its base run would read the head and a regression would read red at
 * base. The finding is unproven, whatever its check path (#2761).
 */
export function commandNamesRoot(root: string, text: string): boolean {
  const tops = new Set([path.resolve(root)]);
  try {
    tops.add(realpathSync(root));
  } catch {
    // No real path: the lexical root alone.
  }
  // The root as a whole path: not followed by a character that would continue its last component,
  // so a sibling such as `<root>-notes.txt` is not the root while `<root>:` (a PYTHONPATH entry),
  // `<root>|`, `<root>>` and the rest are.
  return [...tops].some((top) =>
    new RegExp(`${top.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9._-])`).test(text),
  );
}

/** The why of a finding whose command names the scratch tree's absolute path. */
export const ROOTED_COMMAND =
  "the command names the scratch tree's absolute path, so its base run would run the head";
/** The why of a finding whose check FILE names the scratch tree's absolute path (same harm). */
export const ROOTED_CHECK =
  "the check file names the scratch tree's absolute path, so its base run would run the head";

/** Which path rule refused a check (#2761): `tracked` is the review's own, read from git. */
export type PathRule = "absolute" | "missing" | "outside" | "tracked";
export type PathRefusal = { rule: PathRule; why: string };

/** Which rule refuses `rel` as a check file inside `root`, or `undefined` when it is one. */
export function checkPathRule(root: string, rel: string): PathRefusal | undefined {
  if (path.isAbsolute(rel))
    return { rule: "absolute", why: "the check path is absolute and outside the scratch tree" };
  const abs = path.resolve(root, rel);
  if (!existsSync(abs) || !statSync(abs).isFile())
    return { rule: "missing", why: "the check file is not in the scratch tree" };
  const real = realpathSync(abs);
  const top = realpathSync(root);
  if (real !== top && !real.startsWith(`${top}${path.sep}`))
    return { rule: "outside", why: "the check path leaves the scratch tree" };
  return undefined;
}

/** Why `rel` is not a check file inside `root`, or `undefined` when it is one. */
export function checkPathProblem(root: string, rel: string): string | undefined {
  return checkPathRule(root, rel)?.why;
}

/**
 * #2761: a finding whose check path is ABSOLUTE but lexically inside `root` (as given, or through
 * its real path), read as its tree-relative path, with that path put in place of the absolute one
 * in the command. Containment is still `checkPathRule`'s, on the relative path: a link inside the
 * tree that leads out of it is refused there. Any other finding is returned as it is.
 */
export function treeRelative(root: string, f: ProofFinding): ProofFinding {
  if (!path.isAbsolute(f.check)) return f;
  const tops = [path.resolve(root)];
  try {
    tops.push(realpathSync(root));
  } catch {
    // No real path to try: the lexical root alone.
  }
  for (const top of tops) {
    const rel = path.relative(top, path.normalize(f.check));
    if (rel === "" || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel))
      continue;
    return { ...f, check: rel, command: f.command.split(f.check).join(rel) };
  }
  return f;
}

/** One run's timeout: the per-run wall. */
function runTimeout(timeoutMs: number | undefined): number {
  return Math.max(1, timeoutMs ?? PROOF_CHECK_TIMEOUT_MS);
}

/** Why one red run cannot count as an assertion failure, or `undefined` when it does. */
function notAnAssertion(run: CheckRun, command: string): string | undefined {
  if (run.timedOut) return "timed out or was killed";
  if (run.code === 0) return "passed";
  if (runnerCouldNotStart(command, run.code, run.output))
    return "failed: the runner could not start";
  if (run.code === null || run.code === 126 || run.code === 127) return "could not run the command";
  if (NOT_REACHED.test(run.output)) return "failed on a collection, import or setup error";
  if (!ASSERTION.test(run.output)) return "failed without an assertion failure";
  return undefined;
}

/**
 * Run one finding's check `PROOF_RUNS` times in `root` (the head) and judge it. Stops at the first run
 * that cannot prove anything: the verdict is unproven whatever the later runs would say. `proven`
 * here is "red on an assertion at the head every time"; whether that is a REGRESSION is `atBase`'s.
 */
export async function proveFinding(
  root: string,
  finding: ProofFinding,
  opts: {
    timeoutMs?: number;
    env?: NodeJS.ProcessEnv;
    clock?: ProofClock;
    /** Each run, as the driver saw it, for the record (#2758). */
    runs?: ProofRunRecord[];
  } = {},
): Promise<ProofVerdict> {
  const bad = checkPathProblem(root, finding.check);
  if (bad !== undefined) return { proven: false, why: bad };
  if (!finding.command.includes(finding.check))
    return { proven: false, why: "the command does not run the named check" };
  const own = opts.env === undefined ? proofCheckEnv() : undefined;
  try {
    for (let i = 1; i <= PROOF_RUNS; i++) {
      const stopped = opts.clock?.stop();
      if (stopped !== undefined) return { proven: false, stopped, why: `stopped: ${stopped}` };
      const run = await runOnce(
        root,
        finding.command,
        runTimeout(opts.timeoutMs),
        opts.env ?? own?.env ?? {},
        opts.runs,
      );
      const why = notAnAssertion(run, finding.command);
      if (why !== undefined)
        return { proven: false, why: `run ${String(i)} of ${String(PROOF_RUNS)} ${why}` };
    }
  } finally {
    own?.dispose();
  }
  return {
    proven: true,
    why: `red on an assertion in ${String(PROOF_RUNS)} of ${String(PROOF_RUNS)} runs`,
  };
}

/**
 * One run of a head-red check in `root` at the run's BASE commit: `green` (exit 0) makes the finding a
 * proven regression, `red` (an assertion failure) means the check fails without the change too, and
 * anything else is `unrunnable` — never a regression.
 */
export async function atBase(
  root: string,
  finding: ProofFinding,
  opts: {
    timeoutMs?: number;
    env: NodeJS.ProcessEnv;
    clock?: ProofClock;
    runs?: ProofRunRecord[];
  },
): Promise<{ kind: "green" | "red" | "unrunnable" | "stopped"; why: string }> {
  if (checkPathProblem(root, finding.check) !== undefined)
    return { kind: "unrunnable", why: "the check file is not in the base tree" };
  const stopped = opts.clock?.stop();
  if (stopped !== undefined) return { kind: "stopped", why: stopped };
  const run = await runOnce(root, finding.command, runTimeout(opts.timeoutMs), opts.env, opts.runs);
  if (run.code === 0) return { kind: "green", why: "green at base" };
  const why = notAnAssertion(run, finding.command);
  return why === undefined ? { kind: "red", why: "red at base too" } : { kind: "unrunnable", why };
}

/** A proven check re-run after a fix round: green, red, or neither (with why). */
export type CheckState = { state: "green" | "red" | "other"; stopped?: string; why: string };

/**
 * Re-run a proven check `PROOF_RUNS` times in `root` (a fix round's head, checks laid). GREEN only
 * when every run exits 0, RED only when every run fails on an assertion; a mix, a timeout or a broken
 * run is `other` — neither the progress a round needs nor a regression of a green check by itself. A
 * runner that could not start is not asked again (`proveWithRunner` reads that one run).
 */
export async function checkState(
  root: string,
  finding: ProofFinding,
  opts: { env: NodeJS.ProcessEnv; clock?: ProofClock; runs?: ProofRunRecord[] },
): Promise<CheckState> {
  const bad = checkPathProblem(root, finding.check);
  if (bad !== undefined) return { state: "other", why: bad };
  let green = 0;
  let red = 0;
  for (let i = 1; i <= PROOF_RUNS; i++) {
    const stopped = opts.clock?.stop();
    if (stopped !== undefined) return { state: "other", stopped, why: `stopped: ${stopped}` };
    const run = await runOnce(root, finding.command, runTimeout(undefined), opts.env, opts.runs);
    if (runnerCouldNotStart(finding.command, run.code, run.output))
      return { state: "other", why: "the runner could not start" };
    if (run.code === 0) green++;
    else if (notAnAssertion(run, finding.command) === undefined) red++;
  }
  if (green === PROOF_RUNS) return { state: "green", why: "green in every run" };
  if (red === PROOF_RUNS) return { state: "red", why: "red on an assertion in every run" };
  return {
    state: "other",
    why: `${String(green)} green and ${String(red)} red of ${String(PROOF_RUNS)} runs`,
  };
}
