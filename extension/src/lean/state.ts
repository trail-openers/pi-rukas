/**
 * lean/state — the one durable record of a run, and the only thing a resumed
 * run trusts.
 *
 * `<repoRoot>/.pi/lean-state/<issue>.json`, one file per issue, written
 * atomically (tmp file + rename) so a kill mid-write leaves the previous good
 * bytes rather than half a JSON document.
 *
 * The shape is deliberately two-layered, like a WAL:
 *
 *   - `steps` is the append-only log. Every step ever started is in it, with
 *     its key `${issue}:${state}:${n}`. Nothing in it is ever rewritten once
 *     it has an outcome.
 *   - `state` / `counters` are the snapshot, always derivable by replaying
 *     `steps` through `next()`. They are cached for reads, not trusted as
 *     truth: `steps` is the record.
 *
 * A step WITHOUT an `outcome` is a crash mid-step, and is what makes a resume
 * safe to reason about: the engine re-runs exactly that step and no other (see
 * {@link newestDecided}).
 */
import { isFullCommitSha } from "../commit-sha.ts";
import { type CallerMerge, callerMergeField } from "../lean-caller-merge.ts";
import { callerVerifyField } from "../lean-caller-verify-args.ts";
import type { CallerVerify } from "../lean-caller-verify.ts";
import { type Unprepared, unpreparedField } from "../lean-unprepared.ts";
import { validateRequiredOutputs } from "../required-output-contract.ts";
import type { RequiredOutputItem } from "../required-output-types.ts";
import { assertDeadline } from "./deadline-record.ts";
import { type RunOwner, runOwnerField, runOwnerProblem } from "./progress-record.ts";
import { type DerivedSpec, assertDerivedSpec } from "./state-derived-spec.ts";
// The verdict SHAPE is re-exported so every caller of the record keeps one
// import site: `state.ts` says what a run IS, `state-outcome-record.ts` says
// what a step may report into it, `state-store.ts` says where it lives.
import type { Outcome } from "./state-outcome-record.ts";
export type { Outcome } from "./state-outcome-record.ts";
import { buildOutcome, outcomeProblem, progressProblem } from "./state-outcome.ts";
// The store is re-exported so every caller of the record keeps one import site;
// the layout of `.pi/lean-state/` is stated once, in `state-store.ts`.
export {
  leanLockFile,
  leanStateDir,
  leanStateFile,
  loadRun,
  saveRun,
} from "./state-store.ts";

const SCHEMA_VERSION = 1;

/**
 * The states a run can sit in. `decline` is the step that reports a refusal;
 * the last three end the run. See machine.ts.
 */
export type LeanState =
  | "ready"
  /** One plain build attempt made BEFORE any oracle exists; routing in `machine.ts`, body in `lean-direct-step.ts`. A handler state, so a dead visit re-decides on resume. */
  | "direct"
  | "publish"
  | "review"
  | "ci"
  | "land"
  | "handback"
  | "decline"
  | "not-ready"
  | "landed"
  | "handed-back";

/** States that end a run — the engine stops here and reports. */
export const TERMINAL_STATES: readonly LeanState[] = ["landed", "handed-back", "not-ready"];

export function isTerminal(state: LeanState): boolean {
  return TERMINAL_STATES.includes(state);
}

/** What a step decided. The fields the engine reads are named on `Outcome` below. */
export interface Step {
  /** `${issue}:${state}:${n}` — unique per (state, attempt). */
  key: string;
  state: LeanState;
  /** Injected clock, epoch ms. Recorded before the handler runs. */
  startedAt: number;
  endedAt?: number;
  /** Absent means the step started and never finished: re-run it. */
  outcome?: Outcome;
  /** What the step saved before it decided (`HandlerCtx.noteProgress`); folded into its outcome. */
  progress?: Partial<Outcome>;
}

/** Saved progress, rebuilt by the outcome rebuilder so a field is carried only as validated. */
function progressOf(pg: Record<string, unknown>): Partial<Outcome> {
  const { kind: _kind, ...fields } = buildOutcome({ ...pg, kind: "progress" });
  return fields;
}

/**
 * The newest DECIDED step of one state, or `undefined`.
 *
 * A step without an outcome is a crash mid-step — the engine is about to
 * re-run it, and it has said nothing, so it is never "the newest".
 *
 * Lives next to `Step` rather than in `engine.ts` because the rule is a
 * property of the log, not of the runner: the engine's land gate and the
 * publish step's green-check are two readers of one record and must not
 * diverge.
 */
export function newestDecided(steps: Step[], state: LeanState): Step | undefined {
  const decided = steps.filter((s) => s.state === state && s.outcome !== undefined);
  return decided[decided.length - 1];
}

export interface RunCounters {
  buildAttempts: number;
  /** The latest delivered head has completed review: `publish` goes to `ci` instead of round-tripping. */
  reviewDone: boolean;
  draft: boolean;
}

/**
 * A position in the run: where the walk stands and with what counters. Both
 * the fold in resume.ts and the snapshot fields on a run are of this shape,
 * which is what lets a caller compare them field by field rather than by
 * object identity.
 */
export interface Position {
  state: LeanState;
  counters: RunCounters;
}

export interface LeanRun {
  schema: 1;
  issue: number;
  /** extension/package.json version, so a state file can be read years later. */
  version: string;
  models: Record<string, string>;
  baseSha: string;
  /**
   * The ref `baseSha` was read from (`origin/main`), recorded beside it so an operator can see that the base
   * is a FETCHED remote tip and not the root checkout's own branch. Absent is a record seeded before the base
   * named its ref — the sha still carries the run, and `ready` still proves it.
   */
  baseRef?: string;
  /**
   * The branch the caller asked this run to stack on (`--base`), as named. Its presence is the record's
   * word that the run's base is the caller's branch and not the mainline, so a resume — which reads the
   * record and re-seeds nothing — still opens its PR against it. Absent is a run nobody gave a base.
   */
  callerBase?: string;
  branch: string;
  state: LeanState;
  counters: RunCounters;
  steps: Step[];
  /** Set once the run is over: the exit code and the reason it ended there. */
  result?: { code: number; reason: string };
  /** The process holding the run lock; liveness is refreshed when the record is read. */
  owner?: RunOwner;
  /** The caller's whole-cycle deadline, in epoch ms. `readCycleDeadline`/`resolveCycleDeadline`
   *  accept only an epoch at least `EPOCH_MS_FLOOR`, so a smaller persisted value is read
   *  as NO arm: the run keeps working and the caller's own kill ends it — a loud, bounded
   *  failure, never a wrong park. */
  deadlineMs?: number;
  /**
   * The contract this run DERIVED for itself (`derive` mode, no block on its
   * issue). Persisted, not recomputed: a resume must build against the criteria its
   * earlier steps were graded on and must not bill a second drafting child for a
   * contract the run holds. Absent is the whole of `require` mode, so old state
   * files keep loading — same schema version.
   */
  derivedSpec?: DerivedSpec;
  /** The declaration supplied when this run started; a resume keeps the same contract. */
  requiredOutputs?: readonly RequiredOutputItem[];
  /** The caller's `--merge`, stored at creation so a resume cannot change it. Absent is "not stated". */
  callerMerge?: CallerMerge;
  /** `--unprepared draft`, stored the same way. Absent is `refuse`. */
  unprepared?: Unprepared;
  /** The caller's test commands, stored the same way (`lean-caller-verify.ts`). */
  callerVerify?: CallerVerify;
  /**
   * `--adopt <branch-or-commit>`, stored the same way: the 40-hex head the verb's entry check
   * resolved and cleared (#2929). A run that carries it answers `ready` with the seeded `adopted`
   * verdict and never reaches `direct`; a resume keeps the head its first round recorded.
   */
  adopt?: string;
}

export const INITIAL_COUNTERS: RunCounters = {
  buildAttempts: 0,
  reviewDone: false,
  draft: false,
};

export class LeanStateError extends Error {
  override readonly name = "LeanStateError";
}

export function stepKey(issue: number, state: LeanState, n: number): string {
  return `${issue}:${state}:${n}`;
}

/**
 * The next attempt number for a state: the number of entries the log already
 * holds for it.
 *
 * The engine keys a write-ahead with this and the fold in resume.ts derives a
 * step's identity from the same quantity — the count of earlier entries of
 * that state — so the two agree by construction rather than by convention.
 * `loadRun` refuses a key without a numeric `:N` suffix, so a corrupt key
 * never reaches here as a silently-low count. A max-based count would differ
 * exactly when a key was edited, which is the case that must not disagree.
 */
export function nextAttempt(run: LeanRun, state: LeanState): number {
  let n = 0;
  for (const s of run.steps) if (s.state === state) n++;
  return n;
}

export function createRun(
  init: Pick<LeanRun, "issue" | "version" | "models" | "baseSha" | "branch"> &
    Partial<
      Pick<
        LeanRun,
        | "baseRef"
        | "callerBase"
        | "callerMerge"
        | "unprepared"
        | "callerVerify"
        | "requiredOutputs"
        | "adopt"
      >
    >,
): LeanRun {
  return {
    schema: SCHEMA_VERSION,
    issue: init.issue,
    version: init.version,
    models: { ...init.models },
    baseSha: init.baseSha,
    ...(init.baseRef === undefined ? {} : { baseRef: init.baseRef }),
    ...(init.callerBase === undefined ? {} : { callerBase: init.callerBase }),
    branch: init.branch,
    state: "ready",
    counters: { ...INITIAL_COUNTERS },
    steps: [],
    ...(init.callerMerge === undefined ? {} : { callerMerge: init.callerMerge }),
    ...(init.unprepared === undefined ? {} : { unprepared: init.unprepared }),
    ...(init.callerVerify === undefined ? {} : { callerVerify: init.callerVerify }),
    ...(init.requiredOutputs === undefined ? {} : { requiredOutputs: init.requiredOutputs }),
    ...(init.adopt === undefined ? {} : { adopt: init.adopt }),
  };
}

/** Field-by-field so a partial file names the missing field instead of `undefined`. */
// Exported for `state-store.ts`, the only reader of the file on disk: the record's
// shape is this module's, the file's is the store's. Called through the store so
// a resume never drives a record the validator refused.
export function assertRunFile(obj: unknown, file: string): LeanRun {
  const bad = (msg: string): never => {
    throw new LeanStateError(`${file}: ${msg}`);
  };
  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) bad("run must be an object");
  const r = obj as Record<string, unknown>;
  if (r.schema !== SCHEMA_VERSION)
    bad(`unknown schema ${JSON.stringify(r.schema)}, expected ${SCHEMA_VERSION}`);
  if (typeof r.issue !== "number" || !Number.isInteger(r.issue) || r.issue <= 0)
    bad("issue must be a positive integer");
  if (typeof r.version !== "string") bad("version must be a string");
  if (typeof r.state !== "string") bad("state must be a string");
  // baseSha and branch are required to be STRINGS; branch may be empty (a
  // phase-1 run is created before a branch is cut) and so may baseSha (a seed
  // whose probe failed, which `ready` then refuses with a reason).
  for (const key of ["baseSha", "branch"] as const) {
    if (typeof r[key] !== "string") bad(`${key} must be a string`);
  }
  // A NON-empty base is held to the same rule `ready` applies: a full
  // lowercase oid, and nothing else. The base is the ref every later read of
  // the run is anchored to — the config load, the diff, the verify verdict —
  // and a record carrying `main` or `HEAD` in that field anchors the whole run
  // to a moving ref, so an operator's hand-edit cannot make a run mean "the
  // mainline, whatever it is now". Empty is the one value that is not a base
  // at all, and `ready` refuses that path with the reason the probe gave.
  if (typeof r.baseSha === "string" && r.baseSha !== "" && !isFullCommitSha(r.baseSha))
    bad(
      `baseSha must be empty or a full commit sha (got ${JSON.stringify(r.baseSha.slice(0, 80))})`,
    );
  if (RETIRED_STATES.includes(r.state as LeanState)) bad(retiredMessage(r.issue));
  if (RETIRED_REVIEW_STATES.includes(r.state as LeanState)) bad(retiredReviewMessage(r.issue));
  if (!isTerminal(r.state as LeanState) && !NON_TERMINAL.includes(r.state as LeanState))
    bad(`unknown state ${JSON.stringify(r.state)}`);
  const ownerProblem = runOwnerProblem(r.owner);
  if (ownerProblem !== undefined) bad(ownerProblem);
  if (typeof r.counters !== "object" || r.counters === null || Array.isArray(r.counters))
    bad("counters must be an object");
  const c = r.counters as Record<string, unknown>;
  if (typeof c.buildAttempts !== "number" || !Number.isInteger(c.buildAttempts))
    bad("counters.buildAttempts must be an integer");
  for (const key of ["reviewDone", "draft"] as const) {
    if (typeof c[key] !== "boolean") bad(`counters.${key} must be a boolean`);
  }
  const models = r.models as Record<string, unknown> | undefined;
  if (!models || typeof models !== "object" || Array.isArray(models))
    bad("models must be an object");
  if (!Array.isArray(r.steps)) bad("steps must be an array");
  const seenKeys = new Set<string>();
  const steps: Step[] = [];
  for (const raw of r.steps as unknown[]) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw))
      bad("every step must be an object");
    const st = raw as Record<string, unknown>;
    // Explicit narrowing: `bad` throws, but a call expression does not narrow
    // for TypeScript, so without these locals every later use stayed
    // `unknown` and the built object would have carried unchecked values.
    // `bad` throws, but a bare call does not narrow for TypeScript, so the
    // narrowing is written as an assertion that cannot be satisfied by a
    // wrong-typed field rather than left to the validator's side effect.
    const key = st.key as string;
    const startedAt = st.startedAt as number;
    if (typeof st.key !== "string" || typeof st.startedAt !== "number")
      bad("every step needs key and startedAt");
    if (typeof st.state !== "string") bad(`step ${key} needs a state`);
    // A step whose `state` is no state the run can sit in would be skipped by
    // the replay fold below — silently, as if it had never happened — so it is
    // refused on load like any other corruption.
    if (RETIRED_STATES.includes(st.state as LeanState)) bad(retiredMessage(r.issue));
    if (retiredReviewStep(st.state, st.outcome)) bad(retiredReviewMessage(r.issue));
    if (!isTerminal(st.state as LeanState) && !NON_TERMINAL.includes(st.state as LeanState))
      bad(`step ${key} has unknown state ${JSON.stringify(st.state)}`);
    // Keys are the identity the re-run decision is keyed on: two steps
    // sharing one key means the replay path can pick either, so a hand-edited
    // file that duplicated a key must be refused rather than driven.
    if (seenKeys.has(key)) bad(`duplicate step key ${JSON.stringify(key)}`);
    seenKeys.add(key);
    // A step whose `outcome` is not an object would reach the replay path as
    // a step that "has" an outcome, and `next()` would then route on an
    // undefined `kind` — a corrupt file must be refused here rather than
    // become an unlisted-pair handback mid-drive.
    if (
      st.outcome !== undefined &&
      (typeof st.outcome !== "object" || st.outcome === null || Array.isArray(st.outcome))
    )
      bad(`step ${key} outcome must be an object`);
    const oc = st.outcome as Record<string, unknown> | undefined;
    if (oc !== undefined) {
      const problem = outcomeProblem(oc, st.state as LeanState);
      if (problem !== undefined) bad(`step ${key} ${problem}`);
    }
    const pg = st.progress as Record<string, unknown> | undefined;
    if (pg !== undefined && (typeof pg !== "object" || pg === null || Array.isArray(pg)))
      bad(`step ${key} progress must be an object`);
    const pgProblem = pg === undefined ? undefined : progressProblem(pg, st.state as LeanState);
    if (pgProblem !== undefined) bad(`step ${key} ${pgProblem}`);
    // The `:N` suffix is a derived field (the entry count) and the engine
    // trusts it when deciding whether a state still owes a handler call, so
    // a corrupt suffix is refused rather than read as attempt 0.
    const suffix = key.slice(key.lastIndexOf(":") + 1);
    if (!/^\d+$/.test(suffix)) bad(`step key ${JSON.stringify(key)} needs a numeric :N suffix`);
    steps.push({
      key,
      state: st.state as LeanState,
      startedAt,
      ...(typeof st.endedAt === "number" ? { endedAt: st.endedAt } : {}),
      ...(oc === undefined ? {} : { outcome: buildOutcome(oc, st.state as LeanState) }),
      ...(pg === undefined ? {} : { progress: progressOf(pg) }),
    });
  }
  let requiredOutputs: readonly RequiredOutputItem[] | undefined;
  if (r.requiredOutputs !== undefined) {
    try {
      requiredOutputs = validateRequiredOutputs(r.requiredOutputs);
    } catch (err) {
      bad(`requiredOutputs is invalid: ${(err as Error).message}`);
    }
  }
  // Built field by field rather than cast: a caller must be able to trust
  // every field it reads, and an `as unknown as LeanRun` made a field this
  // function never checked look as validated as the ones it did.
  return {
    schema: SCHEMA_VERSION,
    issue: r.issue as number,
    version: r.version as string,
    models: Object.fromEntries(
      Object.entries(models as Record<string, unknown>).filter(([, v]) => typeof v === "string"),
    ) as Record<string, string>,
    baseSha: r.baseSha as string,
    ...(typeof r.baseRef === "string" && r.baseRef !== "" ? { baseRef: r.baseRef } : {}),
    ...(typeof r.callerBase === "string" && r.callerBase !== ""
      ? { callerBase: r.callerBase }
      : {}),
    branch: r.branch as string,
    state: r.state as LeanState,
    counters: {
      buildAttempts: c.buildAttempts as number,
      reviewDone: c.reviewDone as boolean,
      draft: c.draft as boolean,
    },
    steps,
    ...(r.result !== undefined ? { result: assertResult(r.result, bad) } : {}),
    ...runOwnerField(r.owner),
    ...(r.deadlineMs === undefined ? {} : { deadlineMs: assertDeadline(r.deadlineMs) }),
    ...(r.derivedSpec === undefined ? {} : { derivedSpec: assertDerivedSpec(r.derivedSpec) }),
    ...(requiredOutputs === undefined ? {} : { requiredOutputs }),
    ...callerMergeField(r.callerMerge, bad),
    ...unpreparedField(r.unprepared, bad),
    ...callerVerifyField(r.callerVerify, bad),
    // #2929 — the adopted head is a run-start fact, kept the way `callerVerify` is kept: the
    // record's answer, not a re-resolution. A hand-edited record cannot grow an adoption: the
    // shape is refused here, at the load, and `adoptedHead` ownership (`state-outcome.ts`) keeps
    // the step's copy beside `ready`'s verdict.
    ...(r.adopt === undefined
      ? {}
      : typeof r.adopt === "string" && isFullCommitSha(r.adopt)
        ? { adopt: r.adopt }
        : bad("adopt must be a 40-hex commit sha")),
  };
}

/** The terminal stamp: an int code and a string reason, or nothing. */
function assertResult(
  value: unknown,
  bad: (msg: string) => never,
): { code: number; reason: string } {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    bad("result must be an object");
  const v = value as Record<string, unknown>;
  if (typeof v.code !== "number" || !Number.isInteger(v.code))
    bad("result.code must be an integer");
  if (typeof v.reason !== "string") bad("result.reason must be a string");
  return { code: v.code, reason: v.reason };
}

/** The steps of the frozen-test route, retired with it. A file holding one is refused, named. */
const RETIRED_STATES: readonly string[] = ["specify", "challenge", "build", "repair"];

/** The refusal for a file the retired route recorded: the cause, and the one file to remove. */
function retiredMessage(issue: unknown): string {
  return `this lean run was recorded by the retired frozen-test route; remove .pi/lean-state/${String(issue)}.json and rerun`;
}

/**
 * The steps of the six-lens and adversarial review, retired with the `verify` step it fed. A run it
 * recorded holds a `verify` step, a `review` step carrying its tallies (`review`, `rounds`, `waves`) or
 * a fix wave's `fixed` outcome, or any step carrying the retired head pair (`reviewBound`, `preFixHead`).
 */
const RETIRED_REVIEW_STATES: readonly string[] = ["verify"];

/** The outcome keys only the retired review wrote, on any step. */
const RETIRED_REVIEW_KEYS: readonly string[] = ["reviewBound", "preFixHead"];

/** Whether a recorded step is one the retired review route wrote. */
function retiredReviewStep(state: unknown, outcome: unknown): boolean {
  if (RETIRED_REVIEW_STATES.includes(state as string)) return true;
  if (typeof outcome !== "object" || outcome === null) return false;
  if (RETIRED_REVIEW_KEYS.some((key) => key in outcome)) return true;
  if (state !== "review") return false;
  const oc = outcome as {
    kind?: unknown;
    rounds?: unknown;
    waves?: unknown;
    review?: unknown;
  };
  return (
    oc.kind === "fixed" ||
    (oc.kind === "done" && ("rounds" in oc || "waves" in oc || "review" in oc))
  );
}

/** The refusal for a file the retired review route recorded: the cause, and the one file to remove. */
function retiredReviewMessage(issue: unknown): string {
  return `this lean run was recorded by the retired six-lens review route; remove .pi/lean-state/${String(issue)}.json and rerun`;
}

/** Every state a run can be sitting in mid-flight. */
const NON_TERMINAL: readonly LeanState[] = [
  "ready",
  "direct",
  "publish",
  "review",
  "ci",
  "land",
  "handback",
  "decline",
];

/**
 * The states that REPORT how a run ended rather than do work on it. Declared
 * here, where every caller reads it; `state-outcome.ts` keeps its own copy for
 * the ownership table (it is this module's validator, so a binding reaching back
 * would be a cycle), and `test-lean-state-outcome.ts` pins the two equal.
 */
export const REPORT_STATES: readonly LeanState[] = ["handback", "decline"];
