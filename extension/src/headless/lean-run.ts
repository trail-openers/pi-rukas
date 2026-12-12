/**
 * headless/lean-run — the supervised composition for the lean `work` verbs
 * (#2837 decision (c)).
 *
 * `work` and `work-lean` are one verb with two published keys, and this is the
 * body `main` dispatches for both: the same two tiers `classic-run.ts` runs for
 * `work-classic` — `superviseWork` (#1591), `withResultGuarantee` (#1863) and
 * the one work-path stdout writer (#1863 round 1) — with the guarantee's `work`
 * arm calling the lean engine entry instead of `runHeadless`.
 *
 * The composition is a function of its own, and not inlined into `cli.ts`, for
 * the same reason `classicRun` is: one owner for the two tiers, so neither can
 * disagree with the other about which stdout sink is the host's, and the wedge /
 * latch harnesses inject their seams around the same function the shipped CLI
 * calls. The seams here are `supervise` (the child tier) and `guarantee` (the
 * inner tier), so a test observes the re-spawn's exact argv or drives the
 * guarantee's `work` callback without ever spawning a process.
 *
 * What the two tiers differ in from the classic path is the record they fall back
 * on when the run died. Both ask `lean-crash-projection.ts` (#2836), which reads
 * `.pi/lean-state/` for the issue as well as `.pi/work-state/` and takes whichever
 * record exists: a lean record with no terminal verdict answers `crashed`/30, a
 * terminal one answers its own code (0 / 10 / 11), an unreadable one is the crash
 * rather than a silence, and an issue with no record at all keeps the published
 * `not-started` answer at 30 — with no `driver` key, and its `stateFile` naming the
 * lean path because THIS composition said which engine it was asked to run. The
 * lean verbs never call `runHeadless`, so the signal contract (exit 20/21) stays
 * the bridge's.
 *
 * `PI_ENSEMBLE_HEADLESS_SUPERVISED=1` means "this process is already the
 * supervised child": run in-process, no re-spawn — for the lean verbs exactly
 * as for the classic one. The variable is read here, at the composition, and
 * never passed to the engine: it says how THIS process should run, which is not
 * a fact about the run.
 */

import { runWorkLean } from "../lean/command.ts";
import { withResultGuarantee } from "./ensure-result.ts";
import type { ResultGuaranteeOpts, RunOutcome } from "./ensure-result.ts";
import { SUPERVISED_ENV, type SuperviseOptions, superviseWork } from "./supervise.ts";
import type { VerbContext, VerbOutcome } from "./verb.ts";
import { defaultContinuePr } from "./work-lean-continue-pr.ts";
import { planLeanVerb } from "./work-lean-plan.ts";
import { type RunLean, runWorkLeanVerb } from "./work-lean.ts";
import { workPathStdout } from "./work-path-stdout.ts";

/** The child re-spawn; same role `classicRun`'s `command` option plays. */
type LeanChildCommand = (args: {
  verb: string;
  repoRoot: string;
  argv: readonly string[];
}) => string[];

/**
 * What the supervisor tier is asked to supervise.
 *
 * `engine` is included because the lean composition is the one that says which
 * engine its crash projection should name when an issue has no record at all; a
 * tier a caller injects sees the same field the shipped one is handed.
 */
export type SuperviseInvocation = Pick<
  SuperviseOptions,
  "repoRoot" | "issues" | "json" | "command" | "engine"
>;

/** What the guarantee tier is asked to guarantee. */
export type GuaranteeInvocation = Omit<ResultGuaranteeOpts, "work"> & {
  work: () => Promise<RunOutcome>;
};

interface LeanRunOptions {
  /** The verb this process was asked for; the re-spawn carries it unchanged. */
  verb: string;
  /** The verb's argv, exactly as `main` received it. */
  argv: readonly string[];
  repoRoot: string;
  /** The verb's context (repo root + host). */
  ctx: VerbContext;
  /** Where the ONE document goes; the work-path latch otherwise. */
  write?: (s: string) => void;
  /**
   * Run in-process instead of as a supervised child. `undefined` reads
   * `SUPERVISED_ENV`, which is how the shipped CLI decides; a caller that owns
   * the stream (the wedge harness, whose child is itself) says so.
   */
  supervised?: boolean;
  /** @internal Test-only wedge bound; see `ResultGuaranteeOpts.wedgeMs`. */
  wedgeMs?: number;
  /** The supervised child's argv; defaults to re-running this CLI with the SAME verb. */
  command?: LeanChildCommand;
  /** @internal The supervisor tier — injectable so a test never spawns a child. */
  supervise?: (opts: SuperviseInvocation) => Promise<number> | number;
  /** @internal The guarantee tier — injectable so a test drives the lean arm itself. */
  guarantee?: (opts: GuaranteeInvocation) => Promise<number>;
  /**
   * @internal The engine seam — `runWorkLeanVerb`'s own `run` parameter.
   *
   * A test injects an engine so no case runs a cycle or spawns a child; the
   * composition's guarantee arm stays the real one, so the guarantee is still
   * what decides the document. Production leaves it out and the verb calls the
   * real `runWorkLean`.
   */
  run?: RunLean;
}

/**
 * The argv the supervised child is re-spawned with: the verb's own argv, verbatim.
 *
 * The composition's parent tier reads it through the verb's parser (so it can
 * name the issues and the mode to the supervisor) but re-spawns the tokens the
 * host gave it, so a flag the lean verb publishes survives the round trip and
 * the child re-parses exactly what the host typed.
 */
function leanChildArgv(argv: readonly string[]): string[] {
  return [...argv];
}

/**
 * Run one lean cycle: judge the argv, then supervise (unless already supervised)
 * or guarantee, and return the process exit code.
 *
 * The refusals never reach a tier. A verb that refuses its argv — more than one
 * issue, a flag the lean engine does not publish, a `--timeout` that is not a
 * positive number — answers with its own document at exit 40 and returns before
 * any tier starts, because a refusal is the run's answer, not a supervisor
 * crash: re-spawning a child for argv the parser already rejected, or letting
 * the guarantee project `not-started`/30 over it, would turn an argument mistake
 * into a crash.
 */
export async function leanRun(opts: LeanRunOptions): Promise<number> {
  // The composition is the lean verbs' own. A roster that drifts from the table
  // in `cli.ts` fails here rather than shipping some other verb unsupervised —
  // and before anything is parsed, so a wrong name cannot reach the parser or
  // the engine either. The same roster both entries and the re-spawn must agree
  // on, so it is `LEAN_VERBS` in `cli.ts` and the guard is the same check.
  if (opts.verb !== "work" && opts.verb !== "work-lean")
    throw new Error(`headless: "${opts.verb}" is not a lean verb`);
  // The composition supervises THE RUN; the entry flags are not that run (see
  // `LeanVerbPolicy`), so it judges the argv with them disallowed and a run that
  // asked for one is refused before any tier starts. The verb is re-entered with
  // the SAME policy so the refusal it prints is the plan's own, and the run arm
  // can only ever see argv the composition already accepted.
  const plan = planLeanVerb(opts.argv, { allowEntryFlags: false });
  if (plan.refusal !== undefined) {
    // The refusal arm: the verb builds and PRINTS its own document (#1924
    // hardened its bytes), through the composition's single writer, and no
    // engine seam is passed — a refused argv runs no engine, whatever the caller
    // injected. No tier starts: re-spawning a child for argv the parser already
    // rejected, or letting the guarantee project `not-started`/30 over it, would
    // turn an argument mistake into a crash.
    await runWorkLeanVerb(opts.argv, opts.ctx, undefined, undefined, { allowEntryFlags: false });
    return plan.refusal.exitCode;
  }

  const supervised = opts.supervised ?? process.env[SUPERVISED_ENV] === "1";
  if (!supervised) {
    // The parent tier: it spawns the child that owns the run and forwards that
    // child's ONE document. The re-spawn carries the SAME verb name, so the
    // child re-enters this composition rather than the bridge.
    const command =
      opts.command === undefined
        ? [process.execPath, process.argv[1] as string, opts.verb, ...leanChildArgv(opts.argv)]
        : opts.command({ verb: opts.verb, repoRoot: opts.repoRoot, argv: opts.argv });
    const supervise = opts.supervise ?? ((o: SuperviseInvocation) => superviseWork({ ...o }));
    return supervise({
      repoRoot: opts.repoRoot,
      issues: [plan.issue as number],
      json: plan.json,
      command,
      // The crash projection is told which engine this verb runs, so the one arm
      // with no record of either engine names the lean state file. Where a record
      // exists, the record itself picks the engine.
      engine: "lean" as const,
    });
  }

  const inner = opts.guarantee ?? ((o: GuaranteeInvocation) => withResultGuarantee({ ...o }));
  return inner({
    json: plan.json,
    repoRoot: opts.repoRoot,
    issues: [plan.issue as number],
    write: opts.write ?? ((s: string) => workPathStdout(s)),
    engine: "lean" as const,
    ...(opts.wedgeMs === undefined ? {} : { wedgeMs: opts.wedgeMs }),
    // The guarantee's lean arm: the lean engine entry, through the verb that
    // parses this run's flags. The verb owns its document — the answered one it
    // built, or the crash one #1924 hardened — and prints it through this
    // tier's writer, so the guarantee's byte-check finds bytes already on the
    // stream and writes nothing over them.
    work: async () =>
      outcomeToRun(
        await runWorkLeanVerb(opts.argv, opts.ctx, opts.run ?? runWorkLean, defaultContinuePr, {
          allowEntryFlags: false,
        }),
      ),
  });
}

/**
 * The verb's answer, in the shape the guarantee reads.
 *
 * The lean verbs print their OWN document (`VerbOutcome.doc` absent, the rule
 * `runSubcommand` already uses), so `results` is empty and the guarantee's
 * single-writer byte-check finds the document the verb wrote and adds nothing.
 * A document printed here would be the second one on the host's stream.
 */
function outcomeToRun(out: VerbOutcome): RunOutcome {
  const doc = out.doc as { error?: { code?: string; message?: string } } | undefined;
  return {
    exitCode: out.exitCode,
    results: [],
    ...(doc?.error?.code === undefined
      ? {}
      : { error: { code: doc.error.code, message: doc.error.message ?? "" } }),
  };
}
