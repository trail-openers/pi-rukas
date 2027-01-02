import { isFullCommitSha } from "../commit-sha.ts";
/**
 * lean/ready — the `ready` verdict, split out of `command.ts` (AGENTS.md §12: one contract
 * per file; `command.ts` owns the engine entry and the handler wiring, this owns the judgement
 * the `ready` step asks).
 *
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
 * with no block and none derived, which `decline` reports. The sixth, `adopted` (#2929), is a
 * run that brought its own head — the entry check (`lean/adopt.ts`) judged the work, so this
 * judgement reads nothing and answers with the resolved head.
 */
import { execp } from "../exec.ts";
import type { UnpreparedRun } from "../lean-unprepared.ts";
import { proveBaseSha, unresolvedMainlineRule } from "./base-proof.ts";
import { type Budget, type WorkConfig, loadWorkConfig } from "./config.ts";
import { fetchIssueBody, mainlineSha, postDerivedSpec } from "./io.ts";
import { readySetup } from "./ready-setup.ts";
import type { LeanSeed } from "./seed.ts";
import { type DeriveDeps, type DeriveDispatch, deriveDeps } from "./spec-derive.ts";
import type { SpecIntake } from "./spec-intake-switch.ts";
import { contractOf } from "./spec-intake.ts";
import { NO_BLOCK_RULE, type PiSpec, readiness } from "./spec.ts";
import type { DerivedSpec } from "./state-derived-spec.ts";
import type { BudgetArms, DispatchUsageRow } from "./step-budget.ts";
import { oneLine } from "./text-fence.ts";
import { verifyCmdAtHead } from "./verify-reads.ts";

// Re-exported so the seed stays a leaf: consumers reach for the run's base here.
export { leanSeed } from "./seed.ts";

/** What `ready` learned: kept for the run's seed and for the not-ready comment. */
export interface ReadyFacts {
  /** The cost rows of the child the intake paid for, on whichever verdict records them. */
  dispatches?: DispatchUsageRow[];
  spec?: PiSpec;
  baseSha?: string;
  failedRules: string[];
  /** `NEEDS_DECISION` when the rules are the deriving child's questions. */
  reason?: string;
  /** A refused DECISION quote from the derivation, neutralised by the parser and recorded beside
   * the reason — which never carries it. No handback reader posts this field. */
  refusedQuote?: string;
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
  /** The committed full-tier fallback at the run's base, supplied by production. */
  readVerifyCmd?: (repoRoot: string, baseSha: string) => Promise<string | undefined>;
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
  /** Why a DECISION reply may not be published; production is `replyPublishProblem`, a case
   * injects the WITHHELD-shaped cause so its text can be driven to the trace. */
  publishProblem?: (reply: string) => Promise<string | undefined>;
}

/** Production wiring: the real forge reads, the real config load, the real child. */
export function readyDeps(headless: boolean): ReadyDeps {
  const derive = deriveDeps(headless);
  return {
    fetchBody: fetchIssueBody,
    issueTitle: derive.issueTitle,
    loadConfig: (repoRoot, baseSha) => loadWorkConfig(execp, repoRoot, baseSha, false),
    readVerifyCmd: (repoRoot, baseSha) => verifyCmdAtHead(execp, repoRoot, baseSha),
    dispatch: derive.dispatch,
    ...(derive.arm === undefined ? {} : { arm: derive.arm }),
    mainlineWhy: async (repoRoot) => (await mainlineSha(repoRoot)).why,
    post: postDerivedSpec,
  };
}

export async function readyOutcome(
  repoRoot: string,
  issue: number,
  base: Pick<LeanSeed, "baseSha" | "why" | "infra"> &
    UnpreparedRun & {
      specIntake?: SpecIntake;
      /** See {@link LeanRunOpts.noRoster} (`run-opts.ts`): the run-start roster rule is skipped. */
      noRoster?: boolean;
      /**
       * #2929 — the 40-hex head the verb's entry check resolved and cleared (`run-opts.ts`'s
       * `adopt`, off the run record): its presence IS the adoption — the answer below replaces
       * the readiness judgement and every read it would have made.
       */
      adopt?: string;
    },
  deps: ReadyDeps = readyDeps(false),
): Promise<{
  kind: "ok" | "fail" | "infra" | "setup" | "no-spec" | "adopted";
  facts: ReadyFacts;
}> {
  const d = deps;
  // Destructured with the rest of the inputs (a `base` bag, not a positional): the adoption is
  // one more run-start fact about the base the run built on, not another argument.
  const { adopt } = base;
  // #2929 — an adopted run answers `ready` with the head the verb's entry check resolved, and
  // reads nothing else: the entry check (`lean/adopt.ts`) already proved the WORK (descent, gate
  // files, a clean tree), and the spec belongs to `publish` and the proof review, which judge the
  // same bytes a direct run's attempt produced. Placed above every read — the issue body, the
  // config, the base proof — because none of them judges an adoption and none may run over it: a
  // `ready` that fetched the ticket here would report on bytes it never saw, and the verdict
  // carries only the head and its words (no contract, no rules, no child).
  if (adopt !== undefined) {
    if (!isFullCommitSha(adopt))
      throw new Error(
        `adopted head ${JSON.stringify(adopt.slice(0, 80))} is not a full commit sha`,
      );
    return {
      kind: "adopted",
      // No rules: the entry check refused everything an adoption can be refused for BEFORE this
      // answer, and a readiness refusal has no part in an adopted run — `failedRules` is the
      // decline comment's material, and this verdict never reaches `decline`.
      facts: {
        failedRules: [],
        reason: `adopted existing head ${adopt.slice(0, 12)} — an earlier run's work, taken over`,
      },
    };
  }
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
    return {
      kind: "fail",
      facts: { failedRules: [unresolvedMainlineRule(why)] },
    };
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
  const readVerifyCmd = d.readVerifyCmd;
  const setup = await readySetup(
    load,
    base.noRoster === true,
    base,
    readVerifyCmd === undefined ? undefined : () => readVerifyCmd(repoRoot, baseSha),
  );
  if ("rule" in setup) return { kind: "setup", facts: { failedRules: [setup.rule] } };
  let body: string;
  try {
    body = await d.fetchBody(repoRoot, issue);
  } catch (err) {
    return {
      kind: "fail",
      facts: {
        failedRules: [`could not read the issue: ${(err as Error).message}`],
      },
    };
  }
  const derive: DeriveDeps = {
    issueTitle: d.issueTitle,
    loadConfig: d.loadConfig,
    dispatch: d.dispatch,
    ...(d.arm === undefined ? {} : { arm: d.arm }),
    ...(d.publishProblem === undefined ? {} : { publishProblem: d.publishProblem }),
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
        // The refused quote rides beside the reason, never inside it: `reasonFor` and the handback
        // reader take `reason`, so the quote reaches the record and no posted or stamped line.
        ...(contract.refusedQuote === undefined ? {} : { refusedQuote: contract.refusedQuote }),
        ...(contract.infra === true ? { infra: true } : {}),
        ...rowsFacts,
      },
    };
  const failed = readiness(contract.spec);
  if (failed.length > 0)
    return {
      kind: "fail",
      facts: { spec: contract.spec, failedRules: failed },
    };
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
