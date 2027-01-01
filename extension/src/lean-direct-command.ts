/**
 * lean-direct-command — the `command` criteria a direct gate must account for, and the record it
 * writes for them.
 *
 * The direct gate runs the same `command` tier the ordinary gate runs, over the same reader, and its
 * record carries the two maps the ordinary gate's green carries (`lean-direct-fields.ts`), so the
 * acceptance table answers a `command` row from whichever gate judged this run — the tier is a fact
 * about the tree, not about which step asked.
 *
 * The direct gate never throws, so the two refusals the hardened gate raises as infrastructure are
 * answers here: a spec it cannot read, or a tier that could not be run, comes back as one named
 * reason, and every criterion the spec asked for is carried as not-runnable rather than silently
 * absent. A criterion the reader never reached is not "not executed" — the table would print it as
 * a criterion nobody declined — so the refusal names all of them, and the reason is bounded to what
 * the durable record may hold.
 */
import { projectCommandEnv } from "./lean-project-env.ts";
import type { Criterion } from "./lean/spec.ts";
import { TEST_TIMEOUT_MS } from "./lean/specify-proof.ts";
import { RECORD_MAX_ENTRIES, RECORD_REASON_MAX_CHARS } from "./lean/state-outcome-maps.ts";
import { oneLine } from "./lean/text-fence.ts";
import {
  COMMAND_CRITERION_MAX,
  COMMAND_TIER_BUDGET_MS,
  type CommandCriteriaOutcome,
  commandCriteriaOutcome,
} from "./lean/verify-commands.ts";

/** Why the command leg could not answer, in its own words, and what each criterion's excuse is. */
export interface CommandLeg {
  /** The ids the leg EXECUTED and that exited 0. */
  executed: Record<string, string>;
  /** Why each `command` criterion did not run, by id. */
  notRunnable: Record<string, string>;
  /** The reader's own outcome, kept so the caller folds its `failed` into the verdict exactly as
   * the hardened gate folds it — the record's maps are the print shape, not the judgement. */
  outcome: CommandCriteriaOutcome;
  /** The ticket's criteria, of every kind, when the leg ran to an answer or had no command to run, and on
   *  an unprepared run, where nothing ran and they are only recorded. */
  criteria?: Criterion[];
  /** The run has no setup file, so no command ran: its criteria prove nothing. */
  unprepared?: true;
  /** Why the leg as a whole declined to grade, when it did; its words colour the verdict. */
  refused?: string;
}

/** The one word a recorded `command` criterion carries. */
const COMMAND_CRITERION_PASSED = "passed";

/** The leg's whole record when nothing ran at all: no executions, and every criterion declined. */
function declined(wanted: Criterion[], why: string): CommandLeg {
  const outcome: CommandCriteriaOutcome = {
    executed: {},
    // Bounded to what the durable record may hold: a longer reason, or more criteria than it takes (the
    // very case the reader refuses over its cap), would refuse the whole row on load.
    notRunnable: Object.fromEntries(
      wanted.slice(0, RECORD_MAX_ENTRIES).map((c) => [c.id, oneLine(why, RECORD_REASON_MAX_CHARS)]),
    ),
  };
  return { executed: {}, notRunnable: outcome.notRunnable, outcome, refused: why };
}

/**
 * Run the `command` leg, or say why it could not.
 *
 * `criteria` is the spec's criteria as the gate read them; `undefined` is the spec read that failed,
 * which the caller has already turned into its own refusal — there is nothing here to name.
 */
export async function commandLeg(opts: {
  criteria: Criterion[] | undefined;
  /** The run has no setup file: no command runs, and the criteria are only recorded. */
  unprepared?: boolean;
  template: string | undefined;
  wt: string;
  baseSha: string;
  exec: Parameters<typeof commandCriteriaOutcome>[4];
  /** What the gate has left, and one run's timeout out of it (#2760). */
  left: () => number;
  bounded: () => number;
}): Promise<CommandLeg> {
  const none = { executed: {}, notRunnable: {} };
  if (opts.unprepared === true)
    return {
      ...none,
      outcome: none,
      unprepared: true,
      ...(opts.criteria && { criteria: opts.criteria }),
    };
  if (opts.criteria === undefined) return declined([], "the spec could not be read");
  const wanted = opts.criteria.filter((c) => c.verify === "command");
  const ran = await commandsOnClock(opts.criteria, opts.left, opts.bounded, (batch, ms) =>
    commandCriteriaOutcome(
      batch,
      opts.template,
      opts.wt,
      opts.baseSha,
      opts.exec,
      ms,
      projectCommandEnv(process.env, opts.wt),
    ),
  );
  if (!ran.ok) return declined(wanted, ran.why);
  const outcome = ran.outcome;
  return {
    executed: Object.fromEntries(
      Object.keys(outcome.executed).map((id) => [id, COMMAND_CRITERION_PASSED]),
    ),
    notRunnable: { ...outcome.notRunnable },
    criteria: opts.criteria,
    outcome,
  };
}

/**
 * The `command` criteria leg, one criterion per run, with the single-call semantics kept: each run gets
 * at most {@link TEST_TIMEOUT_MS}, the whole leg shares ONE {@link COMMAND_TIER_BUDGET_MS} budget whose
 * exhaustion is the same refusal, and every run is also bounded by the gate's clock (`bounded()`).
 * Not ok when a run could not answer or a clock ran out first; the caller names a gate cut. Over the
 * cap the whole list goes in one call, which refuses it before running anything. `now` is a seam.
 */
export async function commandsOnClock(
  criteria: Criterion[],
  left: () => number,
  bounded: () => number,
  run: (batch: Criterion[], timeoutMs: number) => Promise<CommandCriteriaOutcome>,
  now: () => number = Date.now,
): Promise<{ ok: true; outcome: CommandCriteriaOutcome } | { ok: false; why: string }> {
  const wanted = criteria.filter((c) => c.verify === "command");
  const batches = wanted.length > COMMAND_CRITERION_MAX ? [wanted] : wanted.map((c) => [c]);
  const all: CommandCriteriaOutcome = { executed: {}, notRunnable: {} };
  const started = now();
  for (const batch of batches) {
    if (left() <= 0) return { ok: false, why: "the gate's clock ran out" };
    const tierLeft = COMMAND_TIER_BUDGET_MS - (now() - started);
    if (tierLeft <= 0)
      return {
        ok: false,
        why: `command criteria exceeded ${String(COMMAND_TIER_BUDGET_MS / 1000)}s`,
      };
    const one = await run(batch, Math.max(1, Math.min(TEST_TIMEOUT_MS, bounded(), tierLeft))).catch(
      (err: unknown) => (err as Error)?.message ?? String(err),
    );
    if (typeof one === "string") return { ok: false, why: one };
    Object.assign(all.executed, one.executed);
    Object.assign(all.notRunnable, one.notRunnable);
    if (one.failed !== undefined) all.failed ??= one.failed;
  }
  return { ok: true, outcome: all };
}
