/**
 * lean/command — `/work-lean <issue>`, the phase-1 entry point.
 *
 * The slash registrations for `/work` and `/work-lean` live in
 * `lean/command-work-registration.ts`; this file owns the engine entry (`runWorkLean`)
 * and the run's handler wiring. The `ready` judgement itself — the base proof, the setup
 * verdict, the contract and its readiness — lives in `lean/ready.ts`, re-exported here so
 * every consumer keeps spelling the entry from one door.
 *
 * Every state the machine routes has a real handler here, and a handler may return only
 * the kinds `machine.ts` lists for its state — `test-lean-machine.ts` fails on any pair
 * the table does not cover.
 */
import { bringsSetup } from "../lean-caller-verify-args.ts";
import { withCallerCommands } from "../lean-caller-verify-run.ts";
import { certifiedReview } from "../lean-direct-certificate-read.ts";
import { withUnprovenDisclosure, withheldReport } from "../lean-direct-unproven-log.ts";
import { hasUnprovenDisclosure, publicUnprovenWords } from "../lean-direct-unproven.ts";
import { directHandlerEntry } from "../lean-direct-wiring.ts";
import { withoutRule } from "../lean-public-words.ts";
import { bindRefusal } from "../lean-refusal.ts";
import { startsFresh } from "../lean-refused-tree.ts";
import { type CycleBudgetMs, flagBudgetMs } from "../work-driver-deadline.ts";
import { handoffChannel } from "../work-driver-handoff-channel.ts";
import { LeanAdoptRefusal, adoptCheckDeps, adoptPrecheck, adoptSupersedes } from "./adopt.ts";
import { ciLandHandlers, publishHandler } from "./command-post-publish.ts";
import { type HandlerCtx, type LeanHandlers, type RunLeanResult, runLean } from "./engine.ts";
import { fetchIssueBody } from "./io.ts";
import type { LeanRunOpts } from "./ready-setup.ts";
import { type ReadyDeps, type ReadyFacts, readyDeps, readyOutcome } from "./ready.ts";
import { reportHandlers } from "./report-handlers.ts";
import { restartSupersedes } from "./restart.ts";
import { reviewDeps } from "./review-deps.ts";
import { baseSummary } from "./seed-base.ts";
import type { LeanSeed } from "./seed.ts";
import { leanSeed } from "./seed.ts";
import { traceDerive } from "./spec-derive.ts";
import type { Outcome } from "./state.ts";
import type { DispatchUsageRow } from "./step-budget.ts";

// Re-exported so the seed and the `ready` judgement stay reachable from the entry: consumers
// reach for the run's base and the readiness judgement through this one door.
export { leanSeed, readyDeps, readyOutcome } from "./ready.ts";
export type { ReadyDeps, ReadyFacts } from "./ready.ts";

/**
 * The handler set one run is driven with.
 *
 * Every state `machine.ts`'s `HANDLER_STATES` declares gets an entry here or in
 * `command-post-publish.ts`. A state the table routes that had no handler would end the run
 * handed-back with "no handler", so the two files together are checked exhaustively.
 *
 * `headless` is the run's mode, threaded from `runWorkLean` to the dispatching deps builders and not
 * remembered: a headless run cannot lend its trust stamp to an interactive one that follows it.
 *
 * `seedWhy` is the seed's reason for having no base, used only to word `ready`'s refusal — see
 * `leanSeed`. `seedInfra` says that reason was a git INFRASTRUCTURE fault, not an absent mainline, so
 * `ready` hands the run back instead of posting the not-ready comment.
 *
 * On `PI_ENSEMBLE_HANDOFF_CHANNEL=host` neither reporting step posts: the host owns that channel.
 * The body stays on the step's record and `headless/work-lean-result.ts` publishes it in `handoff`.
 * `posted` is false because nothing reached the forge: the host still has to deliver the report.
 */
export function phase1Handlers(
  repoRoot: string,
  issue: number,
  opts: LeanRunOpts & { seedWhy?: string; seedInfra?: boolean } = {},
  deps: Partial<ReadyDeps> = {},
): LeanHandlers {
  const headless = opts.headless === true;
  // Why the seed could not resolve a base, carried in a closure so the `ready` rule can name it.
  // A resumed run never ran this process's seed, so it has no cause and `readyOutcome` probes.
  const seedWhy = opts.seedWhy;
  const seedInfra = opts.seedInfra === true;
  const handlers: LeanHandlers = {};
  // The step's outside calls, resolved once per run: a caller that supplied none gets
  // the production wiring built with THIS run's trust stamp, so a headless run cannot
  // lend its stamp to an interactive one that follows it in the same process.
  const d: ReadyDeps = { ...readyDeps(headless), ...deps };
  // The rows of `ready`'s drafting child ride on every verdict (a dead child still cost
  // tokens); a `ready` that billed none records no key. See `DISPATCH_STATES`.
  const rowsField = (facts: ReadyFacts): { dispatches?: DispatchUsageRow[] } =>
    facts.dispatches === undefined || facts.dispatches.length === 0
      ? {}
      : { dispatches: facts.dispatches };
  const ready = async (ctx: HandlerCtx, fetchBody: ReadyDeps["fetchBody"]): Promise<Outcome> => {
    const { kind, facts } = await readyOutcome(
      repoRoot,
      issue,
      {
        baseSha: ctx.run.baseSha,
        unprepared: ctx.run.unprepared,
        ...(seedWhy ? { why: seedWhy } : {}),
        ...(seedInfra ? { infra: true } : {}),
        ...(opts.specIntake ? { specIntake: opts.specIntake } : {}),
        ...(opts.noRoster === true ? { noRoster: true } : {}),
        // #2929 — the record's adoption head travels to the judgement, which answers with it
        // before any read (`readyOutcome`). Kept out of the `facts` bag: the verdict below
        // re-reads it from the record, so the head reaches the log exactly once.
        ...(ctx.run.adopt === undefined ? {} : { adopt: ctx.run.adopt }),
      },
      { ...d, fetchBody },
    );
    // #2929 — the adoption's verdict is written where the head is trusted: the run's record, not
    // the judgement's return value. The machine takes this pair to `publish` with the draft
    // marker, never to `direct`, whose reset would discard the adopted commits.
    if (kind === "adopted")
      return {
        kind,
        adoptedHead: ctx.run.adopt,
        ...(facts.reason === undefined ? {} : { reason: facts.reason }),
      };
    // Only the verdict and the rules go on the record. `spec` and `config` stay out:
    // the step log is the durable record of what a run DECIDED, and a parsed document
    // or a loaded config in it is a second copy of a file that can change underneath a
    // resume. `failedRules` alone is what `decline` posts. `derivedSpec` is the one
    // exception because it is the only copy: an authored contract can be re-read from
    // the issue, a derived one exists nowhere else.
    if (kind === "ok") {
      // The derived contract is published where it is minted: a `derive` run puts a
      // machine-written acceptance table on a human's issue and the author has to see
      // it before the run spends a build cycle on it. `ready` posts it, and the step
      // log runs it at most once with an outcome, so a resume never re-posts. The host
      // channel owns its delivery, so nothing posts there. A failed post is traced, not
      // fatal: a run is not destroyed over a comment.
      if (facts.derived !== undefined && handoffChannel() !== "host") {
        try {
          const { spec, model, guards } = facts.derived;
          await d.post(repoRoot, issue, spec, model, guards, facts.notConfigured);
        } catch (err) {
          traceDerive(issue, "unposted", withoutRule((err as Error).message));
        }
      }
      return {
        kind,
        // The base sha rides only with a derived contract: every step already reads the
        // run's base off the record the SEED wrote, and this step's `ok` record is one
        // the byte-identity golden pins.
        ...(facts.derived === undefined || facts.baseSha === undefined
          ? {}
          : { baseSha: facts.baseSha }),
        ...(facts.derived === undefined ? {} : { derivedSpec: facts.derived }),
        ...(facts.notConfigured ? { notConfigured: true } : {}),
        ...rowsField(facts),
      };
    }
    if (facts.infra === true)
      return {
        kind: "infra",
        reason: facts.failedRules.join("; "),
        ...(facts.refusedQuote === undefined ? {} : { refusedQuote: facts.refusedQuote }),
        ...rowsField(facts),
      };
    const reason = facts.reason === undefined ? {} : { reason: facts.reason };
    return {
      kind,
      ...reason,
      failedRules: facts.failedRules,
      ...rowsField(facts),
    };
  };
  handlers.ready = (ctx) =>
    bindRefusal(repoRoot, d.fetchBody, (fetchBody) => ready(ctx, fetchBody));
  handlers.direct = directHandlerEntry(headless, repoRoot);
  // The two post-publish steps, in the same one-line shape as the ones above: the step body is
  // the algorithm and `<step>Deps()` is the production wiring.
  Object.assign(handlers, ciLandHandlers(repoRoot, issue, headless), publishHandler(headless));
  handlers.review = (ctx) => certifiedReview(ctx, reviewDeps(headless));
  // The two steps that REPORT how the run ended live in `lean/report-handlers.ts`: the only
  // handlers that read the host channel, claim `posted`, or send text outside the process.
  Object.assign(handlers, reportHandlers(repoRoot, issue));
  return withCallerCommands(handlers);
}

/**
 * The one-line summary the command prints.
 *
 * Exported for the behind-remote row (`smoke-tests/test-lean-base-fetch.ts`), which asserts the PRINTED line
 * names the base and its ref. The helper it delegates to is public and would pass on its own, so a row against
 * the helper alone could not see a printer that dropped the pair.
 */
export function summarize(result: RunLeanResult, issue: number, repoRoot?: string): string {
  const withheld = withheldReport(result.run.steps);
  const reason =
    withheld === undefined
      ? withUnprovenDisclosure(result.run.result?.reason ?? "no result recorded", result.run.steps)
      : withheld;
  // #2929 — an adoption is named in the line a host reads: the run took over existing bytes
  // instead of building them, and the host's one sentence has to say so (the record's `adopt` is
  // the fact; the summary never guesses from the step log).
  const adopted =
    result.run.adopt === undefined
      ? ""
      : ` — adopted existing head ${result.run.adopt.slice(0, 12)}`;
  // The base the cycle built on, with the ref it was read from, so an operator reading the launch line can
  // tell a fetched remote tip from a stale local ref without opening the state file.
  const summary = `work-lean #${issue}: ${result.state} (exit ${result.code}) — ${reason}${adopted}${baseSummary(result.run)}`;
  return hasUnprovenDisclosure(summary) ? publicUnprovenWords(summary, repoRoot) : summary;
}

/**
 * Run `/work-lean <issue>` to a terminal state and return the summary line.
 *
 * `headless` says which run this is: the headless verb passes `true`, so its children carry the
 * /work-cycle trust stamp their tool calls need there. The interactive command passes nothing.
 *
 * The run is seeded with the mainline sha (`leanSeed`) so the steps that read `ctx.run.baseSha`
 * have a base. `--base <branch>` (the headless verb's `base` option) replaces the mainline as what
 * the seed resolves: the fetched `origin/<branch>` only, and a branch the remote does not hold
 * leaves the seed empty so `ready` refuses the run with that reason before any step of work.
 * The seed lands only on a NEW run: `runLean` ignores it when a state file exists,
 * which is what keeps a resume on the commit its first round pinned.
 *
 * `timeoutMs` (the headless verb's `--timeout <minutes>`) is the THIRD input to the SAME deadline
 * contract `work` reads: `resolveCycleDeadline` weighs it as a duration below
 * `PI_ENSEMBLE_CYCLE_BUDGET_MS` and `PI_ENSEMBLE_CYCLE_DEADLINE`, resolves it to an absolute epoch
 * once, and the engine persists that arm on the record. It is passed as a value, not written to
 * `process.env`: one run's budget cannot arm a later run in the same process.
 *
 * `signal` is `start_lean_driver`'s job kill, handed to the engine's step boundaries.
 */
export async function runWorkLean(
  repoRoot: string,
  issue: number,
  opts: LeanRunOpts & { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<{ summary: string; result: RunLeanResult }> {
  const seed = await leanSeed(repoRoot, opts.base);
  const { callerMerge, unprepared, callerVerify, restart } = opts;
  // #2929 — the entry check runs BEFORE any record: the caller's rev is resolved and judged
  // against the run's base (`lean/adopt.ts`), and a refusal throws the caller's words — the verb
  // answers it at 40, the same refusal arm every other entry mistake has. A run only ever carries
  // the RESOLVED oid: nothing downstream re-reads the ref, so a salvage ref deleted after this
  // point cannot move the head under the walk.
  const adopt =
    opts.adopt === undefined
      ? undefined
      : await (async () => {
          const check = await adoptPrecheck(
            { repoRoot, issue, baseSha: seed.baseSha, rev: opts.adopt as string },
            adoptCheckDeps(repoRoot, issue),
          );
          if (!check.ok) throw new LeanAdoptRefusal(check.kind, check.message);
          return check.head;
        })();
  const result = await runLean({
    repoRoot,
    issue,
    handlers: handlersFor(repoRoot, issue, opts, seed),
    seed: {
      ...seed,
      callerMerge,
      unprepared,
      callerVerify,
      ...(adopt === undefined ? {} : { adopt }),
    },
    // The flag travels as a VALUE (`flagBudgetMs` mints the brand from the verb's parsed
    // minutes), never as an env write: one run's `--timeout` must not become the deadline of every
    // later dispatch this process makes.
    ...(opts.timeoutMs === undefined
      ? {}
      : { budgetMs: flagBudgetMs(opts.timeoutMs) as CycleBudgetMs }),
    ...(opts.signal === undefined ? {} : { signal: opts.signal }),
    // `--restart` rides the same under-the-lock seam: a finished record is superseded, an
    // unfinished one refuses (`restartSupersedes`). It is ORed LAST, so a record the existing
    // stale rules already drop never reaches the restart judgement. `--adopt` excludes `--restart`
    // and asks the same question of a record that is not of its head (`adoptSupersedes`).
    // `startsFresh` is awaited here: a bare promise is truthy, and ends the chain at its own answer.
    isStale: async (run) =>
      bringsSetup(opts, run) ||
      (await startsFresh(repoRoot, run, () => fetchIssueBody(repoRoot, issue))) ||
      restartSupersedes(run, restart) ||
      adoptSupersedes(run, adopt),
  });
  return { summary: summarize(result, issue, repoRoot), result };
}

/** The handler set one run is driven with: the phase-1 handlers plus the seed that run was given. */
export function handlersFor(
  repoRoot: string,
  issue: number,
  opts: LeanRunOpts,
  seed: LeanSeed,
): LeanHandlers {
  return phase1Handlers(repoRoot, issue, {
    ...opts,
    seedWhy: seed.why,
    seedInfra: seed.infra,
  });
}

// The `/work` and `/work-lean` slash registrations — the verb names, the classic-flag
// refusal and the argument-string parse — live in `lean/command-work-registration.ts`,
// which reaches `runWorkLean` here. This file owns the engine entry and the handler wiring.
