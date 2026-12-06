/**
 * lean/command — `/work-lean <issue>`, the phase-1 entry point.
 *
 * Every state the machine routes has a real handler here, and a handler may return only
 * the kinds `machine.ts` lists for its state — `test-lean-machine.ts` fails on any pair
 * the table does not cover.
 *
 * `ready` does three deterministic things, in this order:
 *   1. prove the run's base is a commit;
 *   2. judge the repository's setup at that base (`ready-setup.ts`) — a `setup`
 *      verdict, which ends the run handed-back and posts nothing;
 *   3. fetch the issue body, decide its contract, and judge `readiness` on it.
 * A failure at 1 or 3 goes through `decline`, which names the failed rules in one issue
 * comment before the run ends `not-ready`; `lean-refusal.ts` keeps it one per ticket text.
 */
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { execp } from "../exec.ts";
import { bringsSetup } from "../lean-caller-verify-args.ts";
import { withCallerCommands } from "../lean-caller-verify-run.ts";
import { directHandlerEntry } from "../lean-direct-wiring.ts";
import { withoutRule } from "../lean-public-words.ts";
import { bindRefusal } from "../lean-refusal.ts";
import { startsFresh } from "../lean-refused-tree.ts";
import type { UnpreparedRun } from "../lean-unprepared.ts";
import { type CycleBudgetMs, flagBudgetMs } from "../work-driver-deadline.ts";
import { handoffChannel } from "../work-driver-handoff-channel.ts";
import { proveBaseSha, unresolvedMainlineRule } from "./base-proof.ts";
import { ciLandHandlers, publishHandler } from "./command-post-publish.ts";
import { type Budget, type WorkConfig, loadWorkConfig } from "./config.ts";
import { type HandlerCtx, type LeanHandlers, type RunLeanResult, runLean } from "./engine.ts";
import { fetchIssueBody, mainlineSha, postDerivedSpec } from "./io.ts";
import { type LeanRunOpts, readySetup } from "./ready-setup.ts";
import { reportHandlers } from "./report-handlers.ts";
import { reviewDeps } from "./review-deps.ts";
import { reviewOutcome } from "./review.ts";
import { type LeanSeed, leanSeed } from "./seed.ts";
import { type DeriveDeps, type DeriveDispatch, deriveDeps, traceDerive } from "./spec-derive.ts";
import type { SpecIntake } from "./spec-intake-switch.ts";
import { contractOf } from "./spec-intake.ts";
import { NO_BLOCK_RULE, type PiSpec, readiness } from "./spec.ts";
import type { DerivedSpec } from "./state-derived-spec.ts";
import type { Outcome } from "./state.ts";
import type { BudgetArms, DispatchUsageRow } from "./step-budget.ts";
import { oneLine } from "./text-fence.ts";
import { verifyDeps } from "./verify-deps.ts";
import { verifyOutcome } from "./verify.ts";

// Re-exported so the seed stays a leaf: consumers reach for the run's base here.
export { leanSeed } from "./seed.ts";

/** What `ready` learned: kept for the run's seed and for the not-ready comment. */
interface ReadyFacts {
  /** The cost rows of the child the intake paid for, on whichever verdict records them. */
  dispatches?: DispatchUsageRow[];
  spec?: PiSpec;
  baseSha?: string;
  failedRules: string[];
  /** `NEEDS_DECISION` when the rules are the deriving child's questions. */
  reason?: string;
  /** A derivation FAILED: the issue was not at fault, the model call was, so the
   * handler routes to `handback` rather than `decline` and the run stays retryable.
   */
  infra?: boolean;
  /** The contract the run DERIVED for itself, when its issue carried no block and
   * intake mode is `derive`. Only `ready` mints one, and only through the accessor's
   * own gate — so a record carries a derived spec only because a `ready` validated it.
   */
  derived?: DerivedSpec;
  /** The base has no verify settings and the run goes on as a draft (`lean-unprepared.ts`). */
  notConfigured?: true;
}

/** What `ready` needs from the outside world: the seam a case drives the step itself through. */
export interface ReadyDeps {
  /** The issue body, as the forge answers it. */
  fetchBody: (repoRoot: string, issue: number) => Promise<string>;
  /** The issue's TITLE, read by the deriving child's brief. */
  issueTitle: (repoRoot: string, issue: number) => Promise<string>;
  /** The run's config at its base, for the mode and the child's budget. */
  loadConfig: (repoRoot: string, baseSha: string) => Promise<WorkConfig>;
  /** One read-only drafting child, armed with its own budget. */
  dispatch: DeriveDispatch;
  /** The budget arms; `armBudget` in production, injectable so a case can force a stop. */
  arm?: (budget: Budget | undefined) => BudgetArms;
  /** Why the mainline probe failed, for a record whose seed carried no cause. */
  mainlineWhy: (repoRoot: string) => Promise<string | undefined>;
  /** Post the derived contract where an author will read it. */
  post: (
    repoRoot: string,
    issue: number,
    spec: PiSpec,
    model: string,
    guards?: DerivedSpec["guards"],
    notConfigured?: boolean,
  ) => Promise<void>;
}

/** Production wiring: the real forge reads, the real config load, the real child. */
export function readyDeps(headless: boolean): ReadyDeps {
  const derive = deriveDeps(headless);
  return {
    fetchBody: fetchIssueBody,
    issueTitle: derive.issueTitle,
    loadConfig: (repoRoot, baseSha) => loadWorkConfig(execp, repoRoot, baseSha),
    dispatch: derive.dispatch,
    ...(derive.arm === undefined ? {} : { arm: derive.arm }),
    mainlineWhy: async (repoRoot) => (await mainlineSha(repoRoot)).why,
    post: postDerivedSpec,
  };
}

/**
 * The `ready` verdict: prove the base, judge the repository's setup there, then the issue.
 *
 * `baseSha` is the run's own — the seed's answer, read back off the record (`ctx.run.baseSha`),
 * not a fresh probe — and `seedWhy` is what the seed reports when that answer is empty. The
 * base is pinned when the run starts so a config read, a diff and a verify all mean the same
 * commit.
 *
 * A non-empty base is PROVEN to be a commit before anything reads it — see
 * `lean/base-proof.ts`. The config loader cannot make that distinction: `gitType`/`gitShow`
 * catch every git failure and report "absent", which for a loader means "use the defaults" — so
 * a base that names no object at all would otherwise read as an ordinary repo with no
 * `.pi/work.json` and go green.
 *
 * Throws on a git INFRASTRUCTURE fault, and only there. A spec that is not ready, an empty base
 * and a base that names no commit all come back as `fail` with the rules named, because a run
 * that cannot start still has to say why on the issue — but a run whose git could not be asked
 * is not an unready issue, and posting "your base is not a commit" on an issue whose clone
 * merely had a locked index would tell the operator to fix something that is not broken.
 * The third kind, `infra`, is the intake's: a derivation that failed, which is not the
 * author's fault, so the machine routes it to `handback` rather than `decline`. The fourth,
 * `setup`, is the repository's (`ready-setup.ts`) and posts nothing; the fifth, `no-spec`, is an issue
 * with no block and none derived, which `decline` reports.
 */
export async function readyOutcome(
  repoRoot: string,
  issue: number,
  base: Pick<LeanSeed, "baseSha" | "why" | "infra"> &
    UnpreparedRun & {
      specIntake?: SpecIntake;
      /** See {@link LeanRunOpts.noRoster} (`run-opts.ts`): the run-start roster rule is skipped. */
      noRoster?: boolean;
    },
  deps: ReadyDeps = readyDeps(false),
): Promise<{ kind: "ok" | "fail" | "infra" | "setup" | "no-spec"; facts: ReadyFacts }> {
  const d = deps;
  // The base is the run's, resolved once by `leanSeed` and pinned on the run record: re-probing
  // here would let a `ready` that ran after origin/HEAD moved judge the run against a commit the
  // rest of it never saw.
  if (!base.baseSha) {
    // The refs probed and why each failed are the seed's — see `leanSeed`. When the seed never
    // carried a cause (a resumed run, or one that carried `""`), ask once. The probe is a git
    // read, so it is guarded: an unguarded throw here would turn a refusal-with-a-reason into a
    // handler error, and there is no git fact left to verify.
    let why = base.why;
    if (!why) {
      try {
        why = (await mainlineSha(repoRoot)).why;
      } catch (err) {
        why = oneLine(err instanceof Error ? err.message : String(err), 160);
      }
    }
    // A seed that FAILED rather than found nothing hands back, it does not refuse — see
    // `LeanSeed.infra`. Deliberately symmetric with the non-empty branch below, which lets
    // `proveBaseSha` throw for the same fault.
    if (base.infra === true) {
      // CLIPPED because `why` is git's text put into a thrown message an operator sees verbatim,
      // exactly as `unresolvedMainlineRule` clips the same string on the refusal path.
      throw new Error(
        `could not seed the run's base: ${oneLine(why ?? "no reason recorded", 160)}`,
      );
    }
    // Never an empty tail: with no seed cause and no probe cause the rule still names the
    // refs the probe asked for (`NO_MAINLINE_WHY`).
    return { kind: "fail", facts: { failedRules: [unresolvedMainlineRule(why)] } };
  }
  // Non-empty is not enough: prove the base IS the commit before the config read, whose blanket
  // catch would otherwise turn "no such object" into "no config file" and hand the run defaults
  // it never earned. The proof lives in `lean/base-proof.ts`; it throws on a git fault, which
  // this handler's caller turns into a handback. The refused value is deliberately absent from
  // the facts: it is untrusted text from a record this process did not write, and it is already
  // inside the rule where it is clipped.
  const baseSha = base.baseSha;
  const proof = await proveBaseSha(repoRoot, baseSha);
  if (!proof.ok) return { kind: "fail", facts: { failedRules: [proof.rule] } };
  // The repository's setup, before the issue is read and before any child is billed.
  const load = () => d.loadConfig(repoRoot, baseSha);
  const setup = await readySetup(load, base.noRoster === true, base);
  if ("rule" in setup) return { kind: "setup", facts: { failedRules: [setup.rule] } };
  let body: string;
  try {
    body = await d.fetchBody(repoRoot, issue);
  } catch (err) {
    return {
      kind: "fail",
      facts: { failedRules: [`could not read the issue: ${(err as Error).message}`] },
    };
  }
  const derive: DeriveDeps = {
    issueTitle: d.issueTitle,
    loadConfig: d.loadConfig,
    dispatch: d.dispatch,
    ...(d.arm === undefined ? {} : { arm: d.arm }),
  };
  const contract = await contractOf(repoRoot, issue, body, base, setup.config, derive);
  // The rows of every child the INTAKE paid for — the drafting child on a contract, and
  // on the `infra` rule the child whose derivation failed: a dead child still spent
  // tokens, and this step's record is the only place the run can still account for them.
  const rows = contract.dispatches ?? [];
  const rowsFacts = rows.length === 0 ? {} : { dispatches: rows };
  if ("rule" in contract)
    return {
      kind:
        contract.infra === true ? "infra" : contract.rule === NO_BLOCK_RULE ? "no-spec" : "fail",
      facts: {
        failedRules: contract.questions ?? [contract.rule],
        ...(contract.questions === undefined ? {} : { reason: contract.rule }),
        ...(contract.infra === true ? { infra: true } : {}),
        ...rowsFacts,
      },
    };
  const failed = readiness(contract.spec);
  if (failed.length > 0)
    return { kind: "fail", facts: { spec: contract.spec, failedRules: failed } };
  return {
    kind: "ok",
    facts: {
      spec: contract.spec,
      // Only the commit the config was read at goes on the record, so a run names
      // the base it was JUDGED by. The config itself stays off it: every step reads
      // it through the loader at this same commit, so a persisted copy would be a
      // second answer to one question — one a hand edit could change.
      baseSha,
      failedRules: [],
      ...(contract.derived === undefined ? {} : { derived: contract.derived }),
      ...(setup.notConfigured ? { notConfigured: true } : {}),
      ...rowsFacts,
    },
  };
}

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
      },
      { ...d, fetchBody },
    );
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
      return { kind: "infra", reason: facts.failedRules.join("; "), ...rowsField(facts) };
    const reason = facts.reason === undefined ? {} : { reason: facts.reason };
    return { kind, ...reason, failedRules: facts.failedRules, ...rowsField(facts) };
  };
  handlers.ready = (ctx) =>
    bindRefusal(repoRoot, d.fetchBody, (fetchBody) => ready(ctx, fetchBody));
  handlers.direct = directHandlerEntry(headless, repoRoot, issue);
  handlers.verify = (ctx) =>
    verifyOutcome(ctx, {
      ...verifyDeps(),
      // The pre-roster arm of the specify goldens: the release they record had no project-test
      // roster at all, so the step skips it. Production never sets the flag.
      ...(opts.noRoster === true ? { skipRoster: true } : {}),
    });
  // The two post-publish steps, in the same one-line shape as the ones above: the step body is
  // the algorithm and `<step>Deps()` is the production wiring.
  Object.assign(handlers, ciLandHandlers(repoRoot, issue, headless), publishHandler(headless));
  handlers.review = (ctx) => reviewOutcome(ctx, reviewDeps(headless));
  // The two steps that REPORT how the run ended live in `lean/report-handlers.ts`: the only
  // handlers that read the host channel, claim `posted`, or send text outside the process.
  Object.assign(handlers, reportHandlers(repoRoot, issue));
  return withCallerCommands(handlers);
}

/** The one-line summary the command prints. */
function summarize(result: RunLeanResult, issue: number): string {
  const reason = result.run.result?.reason ?? "no result recorded";
  return `work-lean #${issue}: ${result.state} (exit ${result.code}) — ${reason}`;
}

/**
 * Run `/work-lean <issue>` to a terminal state and return the summary line.
 *
 * `headless` says which run this is: the headless verb passes `true`, so its children carry the
 * /work-cycle trust stamp their tool calls need there. The interactive command passes nothing.
 *
 * The run is seeded with the mainline sha (`leanSeed`) so the steps that read `ctx.run.baseSha`
 * have a base. The seed lands only on a NEW run: `runLean` ignores it when a state file exists,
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
  const seed = await leanSeed(repoRoot);
  const { callerMerge, unprepared, callerVerify } = opts;
  const result = await runLean({
    repoRoot,
    issue,
    handlers: handlersFor(repoRoot, issue, opts, seed),
    seed: { ...seed, callerMerge, unprepared, callerVerify },
    // The flag travels as a VALUE (`flagBudgetMs` mints the brand from the verb's parsed
    // minutes), never as an env write: one run's `--timeout` must not become the deadline of every
    // later dispatch this process makes.
    ...(opts.timeoutMs === undefined
      ? {}
      : { budgetMs: flagBudgetMs(opts.timeoutMs) as CycleBudgetMs }),
    ...(opts.signal === undefined ? {} : { signal: opts.signal }),
    isStale: async (run) =>
      bringsSetup(opts, run) || startsFresh(repoRoot, run, () => fetchIssueBody(repoRoot, issue)),
  });
  return { summary: summarize(result, issue), result };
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

/** Register the lean work commands: `/work`, `/work-lean` (the same entry, #2837)
 * and the classic bridge `/work-classic`.
 *
 * `/work` accepts exactly what `/work-lean` accepts — one issue number and the
 * `--timeout <minutes>` the headless verb takes. The three classic-only arguments
 * (`--restart`, `--merge`, `--allow-protected <path>`) are refused with a message
 * naming `/work-classic`, because the lean engine has no such switch; all three
 * belong to the bridge verb, whose parser is unchanged.
 */
export function registerWorkLeanCommand(pi: ExtensionAPI): void {
  pi.registerCommand("work-lean", {
    description: "<issue> [--timeout <minutes>] — run the lean /work engine (pi-spec v1 contract).",
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      await runLeanCommand(args, ctx, "/work-lean");
    },
  });
  // #2837 — `work` means lean at every entry point. A second command on the same
  // entry, not a second engine: same arguments, same `runWorkLean` call.
  pi.registerCommand("work", {
    description:
      "<issue> [--timeout <minutes>] — run the lean /work engine. Classic flags (--restart, --merge, --allow-protected) → /work-classic.",
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      // Each TOKEN is judged, never a substring of the argument string: a token
      // that merely contains a classic word (`--restart-foo`) is not the classic
      // flag, and refusing it as one would send an operator to a verb that
      // refuses it too. Exact match on the split, and nothing else.
      const classic = classifyWorkArgs(args);
      if (classic.classic !== undefined) {
        ctx.ui.notify(
          `${classic.classic} belongs to the classic driver — run /work-classic ${args.trim()} (the lean /work takes one issue number)`,
          "warning",
        );
        return;
      }
      if (classic.unknown !== undefined) {
        ctx.ui.notify(
          `${classic.unknown} is not a /work argument (the lean /work takes one issue number and --timeout <minutes>)`,
          "warning",
        );
        return;
      }
      await runLeanCommand(args, ctx, "/work");
    },
  });
}

/** The arguments `/work` refuses because only the classic driver implements them. */
const CLASSIC_ONLY = ["--restart", "--merge", "--allow-protected"] as const;

/**
 * What one `/work` argument string is: a classic flag, an unknown token, or a run.
 *
 * `/work` publishes one flag (`--timeout <minutes>`) and one positional (an
 * issue number), so the judgement is done on the WHOLE token — `--restart-foo`
 * is unknown, not the classic `--restart`, and a substring match here would
 * refuse a token the lean parser would simply not recognise, with prose that
 * sends the operator to a verb which refuses it as well. `known` is unused by
 * the caller and is not part of this contract, so only what is read is returned.
 */
export function classifyWorkArgs(args: string): { classic?: string; unknown?: string } {
  const tokens = args
    .trim()
    .split(/\s+/)
    .filter((t) => t !== "");
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i] as string;
    const classic = CLASSIC_ONLY.find((flag) => tok === flag);
    if (classic !== undefined) return { classic };
    if (/^\d+$/.test(tok)) continue;
    if (tok === "--timeout") {
      // The minutes are the flag's value, not a token of its own — judging it
      // here would call `5` an unknown argument for a flag that takes it.
      i++;
      continue;
    }
    return { unknown: tok };
  }
  return {};
}

/** One interactive lean run, driven from a slash command's argument string. */
async function runLeanCommand(
  args: string,
  ctx: ExtensionCommandContext,
  label: string,
): Promise<void> {
  const tokens = args
    .trim()
    .split(/\s+/)
    .filter((t) => t !== "");
  const arg = tokens[0] ?? "";
  if (!/^\d+$/.test(arg)) {
    ctx.ui.notify(`usage: ${label} <issue> [--timeout <minutes>]`, "warning");
    return;
  }
  const issue = Number.parseInt(arg, 10);
  // `--timeout <minutes>`, the same word the headless verb publishes and the same
  // meaning: minutes, resolved once into this run's deadline (`runWorkLean`).
  let timeoutMs: number | undefined;
  const at = tokens.indexOf("--timeout");
  if (at !== -1) {
    const minutes = Number(tokens[at + 1]);
    if (!Number.isFinite(minutes) || minutes <= 0) {
      ctx.ui.notify("--timeout needs minutes > 0", "warning");
      return;
    }
    timeoutMs = minutes * 60_000;
  }
  const { resolveRepoRoot } = await import("../work-entry.ts");
  const repoRoot = await resolveRepoRoot(ctx.cwd);
  try {
    const { summary } = await runWorkLean(repoRoot, issue, { timeoutMs });
    ctx.ui.notify(summary, "info");
  } catch (err) {
    ctx.ui.notify(`work-lean #${issue} failed: ${(err as Error).message}`, "error");
  }
}
