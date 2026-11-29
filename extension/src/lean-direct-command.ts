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
import { RECORD_REASON_MAX_CHARS } from "./lean/state-outcome-maps.ts";
import type { Criterion } from "./lean/spec.ts";
import { oneLine } from "./lean/text-fence.ts";
import { type CommandCriteriaOutcome, commandCriteriaOutcome } from "./lean/verify-commands.ts";

/** Why the command leg could not answer, in its own words, and what each criterion's excuse is. */
export interface CommandLeg {
  /** The ids the leg EXECUTED and that exited 0. */
  executed: Record<string, string>;
  /** Why each `command` criterion did not run, by id. */
  notRunnable: Record<string, string>;
  /** The reader's own outcome, kept so the caller folds its `failed` into the verdict exactly as
   * the hardened gate folds it — the record's maps are the print shape, not the judgement. */
  outcome: CommandCriteriaOutcome;
  /** Why the leg as a whole declined to grade, when it did; its words colour the verdict. */
  refused?: string;
}

/** The one word a recorded `command` criterion carries. */
const COMMAND_CRITERION_PASSED = "passed";

/**
 * Run the `command` leg, or say why it could not.
 *
 * `criteria` is the spec's criteria as the gate read them; `undefined` is the spec read that failed,
 * which the caller has already turned into its own refusal — there is nothing here to name.
 */
/** The leg's whole record when nothing ran at all: no executions, and every criterion declined. */
function declined(wanted: Criterion[], why: string): CommandLeg {
  const outcome: CommandCriteriaOutcome = {
    executed: {},
    notRunnable: Object.fromEntries(wanted.map((c) => [c.id, why])),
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
  template: string | undefined;
  wt: string;
  baseSha: string;
  exec: Parameters<typeof commandCriteriaOutcome>[4];
}): Promise<CommandLeg> {
  if (opts.criteria === undefined) return declined([], "the spec could not be read");
  const wanted = opts.criteria.filter((c) => c.verify === "command");
  const outcome = await commandCriteriaOutcome(
    opts.criteria,
    opts.template,
    opts.wt,
    opts.baseSha,
    opts.exec,
    undefined,
    {},
  ).catch(() => undefined);
  if (outcome === undefined) return declined(wanted, REFUSED_LEG);
  return {
    executed: Object.fromEntries(
      Object.keys(outcome.executed).map((id) => [id, COMMAND_CRITERION_PASSED]),
    ),
    notRunnable: { ...outcome.notRunnable },
    outcome,
  };
}

/** What the record says for every criterion of a leg that could not be run at all. */
const REFUSED_LEG = oneLine("the command criteria leg could not be run", RECORD_REASON_MAX_CHARS);
