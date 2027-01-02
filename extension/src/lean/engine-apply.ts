/**
 * lean/engine-apply — the arrival gate, split out of `engine.ts` (AGENTS.md §12).
 *
 * `apply` is the one place the machine's table meets the two rules a (state, kind) pair cannot
 * express, and it reads the drive only to end a run the table would otherwise keep driving:
 * `land` is entered by `ci` + `green` and nothing else, and only by a run whose OWN record
 * currently says green — the merge is the irreversible act, so the gate sits on the arrival, not
 * on the pair.
 *
 * The seed's shape judgement (`newRunSeedProblem`) lives beside it for the same split: `createRun`
 * does not consult `assertRun` for a run it just built, so the seed is judged here — but the
 * caller-facing merge option is copied to the record in `engine.ts`, where the option's whitelist
 * of readers says the engine reads it.
 */
import { isFullCommitSha } from "../commit-sha.ts";
import { validateRequiredOutputs } from "../required-output-contract.ts";
import { engineFacts, reasonFor } from "./engine-facts.ts";
import type { Drive, RunLeanOpts } from "./engine.ts";
import { next } from "./machine.ts";
import { seededBase } from "./seed-base.ts";
import type { LeanRun, LeanState, Outcome } from "./state.ts";
import { createRun, isTerminal } from "./state.ts";

const landEarned = engineFacts.landEarned;
const landRefusal = engineFacts.landRefusal;

/** The terminal stamp, supplied by `engine.ts` through {@link installEndRun}: one writer of the
 * terminal record, whichever module reaches it — the module-local `endRun` there and this `apply`
 * cannot stamp two ways. */
let endRun: (drive: Drive, run: LeanRun, state: LeanState, reason: string) => LeanRun;
/** Installed by `engine.ts` at module load; calling `apply` before it is a wiring bug, and the
 * call throws rather than advancing a run no one stamped. */
export function installEndRun(
  fn: (drive: Drive, run: LeanRun, state: LeanState, reason: string) => LeanRun,
): void {
  endRun = fn;
}

/**
 * Apply the table, then enforce the arrival rules a (state, kind) pair cannot express: `land` is
 * entered by `ci` + `green` and nothing else, and only by a run whose OWN record currently says
 * green — the merge is the irreversible act, so the gate sits on the arrival, not on the pair.
 */
export function apply(drive: Drive, run: LeanRun, outcome: Outcome): LeanRun {
  const moved = next(run, outcome);
  if (moved.state === "land") {
    if (!(run.state === "ci" && outcome.kind === "green")) {
      return endRun(
        drive,
        run,
        "handed-back",
        `illegal arrival at land from ${run.state} + ${JSON.stringify(outcome.kind)}`,
      );
    }
    // Asking the log even though this outcome is green by construction is what makes the gate
    // a reading of the record rather than a restatement of the pair.
    if (!landEarned(run)) return endRun(drive, run, "handed-back", landRefusal(run));
  }
  const advanced: LeanRun = {
    ...run,
    state: moved.state,
    counters: moved.counters,
  };
  if (isTerminal(advanced.state)) {
    // `advanced`, not `run`: the step that carried the run here is on the log only in that copy.
    return endRun(
      drive,
      advanced,
      advanced.state,
      reasonFor(advanced.state, outcome, advanced.steps),
    );
  }
  drive.save(advanced);
  return advanced;
}

/**
 * The seed's own judgement: what a hand-built seed must not carry, in the engine's words, or
 * `undefined` when the seed is a legal first record. `newRun` in `engine.ts` refuses anything this
 * says before `createRun` builds anything.
 *
 * The issue number and seed base sha are judged here because `createRun` does not consult
 * `assertRun` for a run it just built — this is the only place a hand-built seed is judged.
 * `""` (no mainline found) passes the sha check without the shape check.
 */
export function newRunSeedProblem(opts: RunLeanOpts): string | undefined {
  if (!Number.isInteger(opts.issue) || opts.issue <= 0)
    return `runLean: issue ${String(opts.issue)} must be a positive integer`;
  const seed = opts.seed ?? {};
  const baseSha = seed.baseSha ?? "";
  if (baseSha !== "" && !isFullCommitSha(baseSha))
    return `runLean: seed baseSha must be empty or a full commit sha (got ${JSON.stringify(baseSha.slice(0, 80))})`;
  // #2929 — an adopted head is judged here for the same reason the base is: `createRun` does not
  // consult `assertRun` for a run it just built, so a seed carrying anything but the 40-hex oid
  // its entry check resolved is a seed bug, refused before the first record rather than seeded as
  // a head no later equality check can settle.
  const adopt = seed.adopt;
  if (adopt !== undefined && !isFullCommitSha(adopt))
    return `runLean: seed adopt must be a full commit sha the entry check resolved (got ${JSON.stringify(adopt.slice(0, 80))})`;
  try {
    validateRequiredOutputs(opts.requiredOutputs ?? seed.requiredOutputs);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  return undefined;
}

/**
 * Build a first record from a seed the caller already knows. The seed's shape is judged by
 * {@link newRunSeedProblem} — `newRun` in `engine.ts` refuses before reaching here — and the
 * base pair is written together or not at all: a run that carries a sha has to say which ref it
 * was read from, and a seed with no sha has no ref to name. `seededBase` owns that rule so no
 * call site can split it.
 */
export function buildRun(opts: RunLeanOpts): LeanRun {
  const seed = opts.seed ?? {};
  const adopt = seed.adopt;
  return createRun({
    issue: opts.issue,
    version: seed.version ?? "unknown",
    models: { ...(seed.models ?? {}) },
    ...seededBase(seed, seed.baseSha ?? ""),
    branch: seed.branch ?? "",
    unprepared: seed.unprepared,
    callerVerify: seed.callerVerify,
    ...(opts.requiredOutputs === undefined && seed.requiredOutputs === undefined
      ? {}
      : { requiredOutputs: opts.requiredOutputs ?? seed.requiredOutputs }),
    ...(adopt === undefined ? {} : { adopt }),
  });
}
