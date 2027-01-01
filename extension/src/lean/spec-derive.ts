/**
 * lean/spec-derive — one bounded read-only child turns a prose ticket into a
 * `pi-spec v1` contract (`derive` intake mode).
 *
 * The shape is deliberately narrow, because deriving a contract must not weaken
 * what the contract gives the run:
 *
 *   - ONE child, `explore`, read-only, on its own `budgets.derive` row;
 *   - the issue's TITLE and BODY reach it fenced as untrusted data
 *     (`text-fence`), never raw, and it returns a neutral problem line plus a few
 *     testable bullets, or up to three questions (`lean-derive-reply.ts`);
 *   - a DETERMINISTIC parser reads the reply — a model drafts bullets, it never
 *     decides what the contract is;
 *   - the bullets are mapped by `pi-spec-map.ts`, the same mapper `/plan` files
 *     from, so the two producers cannot bound or neutralise differently;
 *   - the result is validated on the RENDERED BLOCK only
 *     (`parsePiSpec(renderPiSpec(spec))` deep-equals the spec, `readiness`
 *     passes), because that block is what every later step re-parses.
 *
 * Every failure — a dead child, a ceiling, an unparsable reply, a contract that
 * is not ready — throws {@link SpecDeriveError} (the engine's handback, naming its
 * own cause). Never a partial spec, and never a `decline` — except where the issue itself
 * is short of something: a ticket whose every sentence is a regression guard, and one whose
 * reply asks for a decision.
 * Every outside call is a field of {@link DeriveDeps}, so a case drives
 * the whole boundary with a stubbed reply and no model is contacted.
 */
import { execp, withCooperativeSignal } from "../exec.ts";
import { inert } from "../lean-derive-inert.ts";
import { replyPublishProblem } from "../lean-derive-publish.ts";
import {
  NEEDS_DECISION,
  derivePrompt,
  parseDecisionReply,
  parseDerivedBlock,
} from "../lean-derive-reply.ts";
import { combinedSignal } from "../lean-direct-cancel.ts";
import { spawnSpecialist } from "../spawn.ts";
import { traceWarn } from "../trace.ts";
import type { DispatchResult, DispatchSpec } from "../types.ts";
import { leanChildOpts } from "./child-opts.ts";
import { type Budget, type WorkConfig, loadWorkConfig } from "./config.ts";
import { DERIVE_DEFAULT_BUDGET } from "./derive-budget.ts";
import { GUARDS_ONLY_RULE, type Guard } from "./derive-guards.ts";
import type { PiSpec } from "./spec.ts";
import { derivedSpecProblem } from "./state-derived-spec.ts";
import { type BudgetArms, armBudget, dispatchUsageRow } from "./step-budget.ts";
import type { DispatchUsageRow } from "./step-budget.ts";
import { oneLine } from "./text-fence.ts";

/** The role of the one child: a reader, never a writer. */
export const DERIVE_ROLE = "explore";

/** A derivation that did not produce a contract. The engine turns this into 10. */
export class SpecDeriveError extends Error {
  override readonly name = "SpecDeriveError";

  /** The cost rows the derivation observed, when it knows them. */
  readonly dispatches?: DispatchUsageRow[];

  /** The ISSUE is at fault, not the model call: a decline, never a handback. */
  readonly decline?: boolean;

  /** A refused DECISION quote, neutralised by the parser and kept out of the message: the refusal
   * names the rule it broke, and only this field — which no handback reader posts — carries the text. */
  readonly refusedQuote?: string;

  constructor(
    message: string,
    dispatches?: DispatchUsageRow[],
    decline?: boolean,
    /** The child asked for a decision: one rule per question. */
    readonly questions?: string[],
    refusedQuote?: string,
  ) {
    super(message);
    if (dispatches !== undefined) this.dispatches = dispatches;
    if (decline === true) this.decline = true;
    if (refusedQuote !== undefined) this.refusedQuote = refusedQuote;
  }
}

/** The dispatch seam: one child, one result, with the budget arms it must carry. */
export type DeriveDispatch = (
  spec: DispatchSpec,
  arms: Pick<BudgetArms, "opts">,
) => Promise<DispatchResult>;

/** What one derivation needs from the outside world, all of it injectable. */
export interface DeriveDeps {
  /** The run signal combined with each derivation's budget signal. */
  signal?: AbortSignal;
  /** The issue's TITLE — the body comes from the caller's own fetch, never a second one. */
  issueTitle: (repoRoot: string, issue: number) => Promise<string>;
  /** The run's config, for the `derive` budget row. */
  loadConfig: (repoRoot: string, baseSha: string) => Promise<WorkConfig>;
  /** One child. Production wires `spawnSpecialist` with the run's trust stamp. */
  dispatch: DeriveDispatch;
  /** The budget arms; `armBudget` in production, injectable so a case can force a stop. */
  arm?: (budget: Budget | undefined) => BudgetArms;
  /** Why a DECISION reply may not be published. Production is `replyPublishProblem`; a case
   * injects the cause a WITHHELD sentence carries, which is driver-written text. */
  publishProblem?: (reply: string) => Promise<string | undefined>;
}

/** The `derive` row of the run's config, or the shipped ceiling when it has none. */
export function deriveBudget(config?: WorkConfig): Budget {
  return config?.budgets?.derive ?? DERIVE_DEFAULT_BUDGET;
}

/** What one derivation observed of the child it paid for, on either outcome. */
export interface DeriveOutcome {
  spec: PiSpec;
  guards?: Guard[];
  /** The one child's cost row, as the dispatching steps record it. */
  dispatches: DispatchUsageRow[];
}

/** Derive the contract for one issue from its title and body, and report the cost of the
 * child that produced it. Every failure throws {@link SpecDeriveError} naming its own
 * cause, with the child's cost rows on it: a child that died still spent tokens. */
export async function deriveSpec(
  input: { title: string; body: string },
  dispatch: DeriveDispatch,
  opts: {
    budget?: Budget;
    arms?: (b: Budget | undefined) => BudgetArms;
    /** Why a DECISION reply may not be published. Absent, every DECISION reply is refused. */
    publishProblem?: (reply: string) => Promise<string | undefined>;
  } = {},
): Promise<DeriveOutcome> {
  const arms = (opts.arms ?? armBudget)(opts.budget ?? deriveBudget());
  const spec: DispatchSpec = {
    role: DERIVE_ROLE,
    prompt: derivePrompt(input),
    label: "spec-derive",
  };
  let result: DispatchResult;
  try {
    result = await dispatch(spec, { opts: arms.opts });
  } catch (err) {
    throw new SpecDeriveError(`the spec-derive child could not be run: ${(err as Error).message}`);
  }
  const row = dispatchUsageRow(result);
  const fired = arms.fired(result);
  if (fired !== undefined)
    throw new SpecDeriveError(
      `the spec-derive child exceeded its ${fired.limit} budget of ${String(fired.value)} (used ${String(fired.used)})`,
      [row],
    );
  if (!result.ok || result.killCause !== undefined || result.errorStop !== undefined)
    throw new SpecDeriveError(
      `the spec-derive child failed: ${result.killCause ?? result.errorStop?.message ?? result.errorStop?.reason ?? `exit ${String(result.exitCode)}`}`,
      [row],
    );
  const asked = parseDecisionReply(result.text ?? "", input.body);
  if (asked !== undefined) {
    // Before any of the reply's words are used, the parser's own refusal included: it quotes them.
    const check = opts.publishProblem ?? (async () => "no public-hygiene check");
    const why =
      (await check(result.text ?? "")) ?? ("refused" in asked ? asked.refused : undefined);
    if (why !== undefined)
      throw new SpecDeriveError(
        `the spec-derive child's reply is refused: ${why}`,
        [row],
        undefined,
        undefined,
        "refused" in asked ? asked.quote : undefined,
      );
    if ("rules" in asked) throw new SpecDeriveError(NEEDS_DECISION, [row], true, asked.rules);
  }
  const derived = parseDerivedBlock(result.text ?? "");
  if (derived === undefined)
    throw new SpecDeriveError("the spec-derive child returned no parsable pi-spec v1 block", [row]);
  if (derived.spec.criteria.length === 0 && derived.guards !== undefined)
    throw new SpecDeriveError(GUARDS_ONLY_RULE, [row], true);
  const problem = derivedSpecProblem({ ...derived, model: "", at: 0 });
  if (problem !== undefined) throw new SpecDeriveError(problem, [row]);
  return { ...derived, dispatches: [row] };
}

/** The derivation as the command drives it: the title read through the forge, the
 * budget read at the run's base, one child. A missing title is not fatal (the body is
 * the substance and the problem line comes from the child); a config that cannot be
 * read DOES throw — the rule `ready` applies, since a blanket default would hand the
 * child a budget nobody configured. */
export async function deriveSpecForRun(
  deps: DeriveDeps,
  repoRoot: string,
  issue: number,
  baseSha: string,
  body: string,
): Promise<DeriveOutcome> {
  // A missing title is not fatal (the body is the substance), and the failure is traced
  // under its own cause name rather than folded into an expression's side effect: a run
  // that derived from no title has to be tellable from the log.
  let title = "";
  try {
    title = await deps.issueTitle(repoRoot, issue);
  } catch (err) {
    traceDerive(issue, "refused", `issueTitle: ${String((err as Error)?.message ?? err)}`);
  }
  const config = await deps.loadConfig(repoRoot, baseSha);
  const dispatch: DeriveDispatch =
    deps.signal === undefined
      ? deps.dispatch
      : (spec, arms) =>
          deps.dispatch(spec, {
            opts: {
              ...arms.opts,
              cooperativeSignal: combinedSignal(deps.signal, arms.opts.cooperativeSignal),
            },
          });
  return deriveSpec({ title, body }, dispatch, {
    budget: deriveBudget(config),
    publishProblem: deps.publishProblem ?? ((reply) => replyPublishProblem(repoRoot, reply)),
    ...(deps.arm === undefined ? {} : { arms: deps.arm }),
  });
}

/** Trace one derivation event so stderr says what happened and to which issue.
 * `stage` separates the two things an operator must not conflate — `refused` ("no
 * contract was produced") and `unposted` ("it exists and nobody on the issue can see
 * it"): collapsing them makes a posting failure read as a derivation failure, the one
 * mistake an operator cannot afford while deciding whether to re-run.
 *
 * `why` is the child's own text, so it goes through `inert` — the one sanitiser every
 * such text passes through, and every stage here is a consumer of that seam, `unposted`
 * included. stderr is not a forge-posted surface, but the line can quote an issue or a
 * reply, and a raw `@`, `#` or secret in a log a person copies is the same leak the
 * posted sinks refuse. `inert` runs before the clip (it shortens, and a clip that cut a
 * live form in half would leave the head of it live); it is idempotent and commutes with
 * `oneLine`'s clip, so the cause stays readable in look-alike form. */
export function traceDerive(issue: number, stage: "refused" | "unposted", why: string): void {
  try {
    traceWarn(`lean/spec-derive #${String(issue)} ${stage}: ${oneLine(inert(why), 300)}`);
  } catch {
    /* a sink we cannot write to cannot be written to */
  }
}

/** Production wiring: the real forge read, the real config load, the real child. */
export function deriveDeps(headless: boolean, signal?: AbortSignal): DeriveDeps {
  const exec = withCooperativeSignal(execp, signal);
  return {
    signal,
    issueTitle: async (repoRoot, issue) => {
      const { forgeFor } = await import("./io.ts");
      const forge = await forgeFor(repoRoot, signal);
      if (forge === undefined) throw new Error("no forge adapter: cannot read the issue title");
      const viewed = await forge.issueView(issue);
      return typeof viewed.title === "string" ? viewed.title : "";
    },
    loadConfig: (repoRoot, baseSha) => loadWorkConfig(exec, repoRoot, baseSha),
    dispatch: (spec, arms) =>
      spawnSpecialist(spec, {
        // All three arms, spread whole: dropping one would leave the child unbounded
        // on that lever while the budget still claimed to have armed it.
        ...arms.opts,
        // The /work-cycle trust stamp, or the headless permission path denies every call.
        ...leanChildOpts(headless),
        // The budget's kill reaches the child's tool tree only via its own group.
        processGroup: true,
      }),
  };
}
