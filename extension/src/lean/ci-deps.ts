/**
 * lean/ci-deps — the outside world `lean/ci` reaches, in production form.
 *
 * As in `publish-deps.ts`: the step body is the algorithm and its preconditions,
 * this file is the wiring to the forge CLI and the project's verify tier. A test
 * injects a recorder here and stays offline.
 */
import { execp } from "../exec.ts";
import { mergeEvidenceViewCmd, prChecksCmd, shq } from "../forge-commands.ts";
import type { Forge } from "../forge-types.ts";
import { type WorkConfig, loadWorkConfig } from "./config.ts";
import type { HandlerCtx } from "./engine.ts";
import { forgeFor } from "./io.ts";
import { mustBeFromHere } from "./own-pr.ts";
import { reusedDraftState } from "./publish-draft.ts";
import { draftRunPublishBody } from "./run-pr-body.ts";
import type { VerifyExec } from "./verify-types.ts";

/** What `ci` reaches outside itself. Everything is argv-or-CLI, never a model. */
export interface CiDeps {
  /**
   * The executor seam (`execp` in production): argv form when `argv` is given.
   * A `killGroup` run is the one form that does not reach a shell, so a test can
   * answer a kill-group command while the rest run for real.
   */
  exec: VerifyExec;
  /**
   * The project's config, read at the run's base sha — the doctrine rule `config.ts`
   * enforces. Injected so a case can name a full tier without rewriting the commit the
   * frozen tests were hashed at.
   */
  loadConfig: (repoRoot: string, baseSha: string) => Promise<WorkConfig>;
  /**
   * The committed `.pi/verify-cmd` at the head CI observes, or `undefined` when the
   * project keeps its command in `.pi/work.json`.
   */
  readVerifyCmd?: (wt: string, head: string) => Promise<string | undefined>;
  /**
   * The full tier's wall clock, in ms. Production leaves it unset and the step takes
   * the `ci` budget's minutes, so a hung suite is an observed timeout rather than a
   * wedged run. It bounds the TIER alone: the forge wait has its own bound of the
   * same size ({@link CiDeps.waitTimeoutMs}) and the two run in sequence.
   */
  tierTimeoutMs?: number;
  /**
   * The wait between two forge reads. Defaults to a REAL timer — a poll loop whose
   * sleep degenerates to a no-op hammers `gh` for the whole budget. Offline tests
   * inject an advancing no-op, so only the production default can be wrong that way.
   */
  sleep: (ms: number) => Promise<void>;
  /**
   * The poll's clock, in epoch ms, advanced only by {@link CiDeps.sleep} in a
   * test. The wait bound is `now() - start`, so the injected pair must move
   * together or the budget can never be exhausted.
   */
  now: () => number;
  /**
   * Override for the wait bound, in ms. Production leaves it unset and the step
   * reads `budgets.ci.minutes` through `budgetFor`; a test sets it so a 30-minute
   * budget does not take 30 minutes of injected sleeps.
   */
  waitTimeoutMs?: number;
  /**
   * The forge adapter for the run's repository, or `undefined` when none can be
   * resolved. Production is `io.ts`'s ONE detection seam (`detectForge` →
   * `createForge`), so the step obeys the same answer `publish` and `land` obey.
   * `undefined` is an ANSWER — the step refuses rather than falling back to `gh`,
   * which is how a GitLab project whose detection failed would be graded on GitHub
   * commands it never ran.
   */
  forge: (repoRoot: string) => PromiseLike<Forge | undefined>;
  /** Reconcile a ready PR after a red verdict; tests may omit this forge write seam. */
  redPr?: (ctx: HandlerCtx, prNumber: number, head: string) => Promise<void>;
}

/** The real timer: the poll's default sleep, never a zero-delay loop. */
function realSleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Production dependencies: the real executor, config read, timer and clock. */
export function ciDeps(): CiDeps {
  return {
    exec: (cmd, opts) => execp(cmd, opts ?? {}),
    loadConfig: (repoRoot, baseSha) => loadWorkConfig(execp, repoRoot, baseSha),
    sleep: realSleep,
    now: Date.now,
    forge: forgeFor,
    redPr: async (ctx, prNumber, head) => {
      const f = await forgeFor(ctx.repoRoot);
      // With no adapter there is no PR write to reconcile; the red verdict still stands.
      if (f === undefined) return;
      const current = await f.prView(prNumber);
      mustBeFromHere(current);
      if (current.state !== "OPEN" || current.headRefOid !== head) return;
      await reusedDraftState(f, current, true, (pr) => draftRunPublishBody(ctx, pr, head));
    },
  };
}

/**
 * The two `gh` reads the CI verdict is made of, in their pinned argv form.
 *
 * ONE read carries `mergeStateStatus`, `headRefOid` and `mergeable` — the fields
 * `gh pr view --json` actually exposes — so head and verdict come from the same moment:
 * a green about another head is no evidence about this one. That is
 * `mergeEvidenceViewCmd`, the read the merge-evidence gate runs too.
 *
 * The check rows are a SEPARATE read, and `--json` is load-bearing: without it
 * `gh pr checks` prints a human table, every row is discarded, and the
 * `skipped`/`neutral` treatment is unreachable from production code. `prChecksCmd`
 * requests only `name,state,bucket` — `conclusion` is not a field `gh` supports, and
 * the field list is pinned by `test-gh-argv.ts` alongside the rule that `isRequired`
 * must never come back. `mergeable` is the field `gh pr view --json` exposes; there is
 * no `isMergeable` on that subcommand.
 */
export function ghReads(prNumber: number): { view: string; checks: string } {
  return {
    view: mergeEvidenceViewCmd(prNumber),
    checks: prChecksCmd("github", prNumber),
  };
}

/** The most rules one page of the rules endpoint holds. */
export const RULES_PAGE = 100;

/**
 * The two `gh` reads that name the checks a branch requires: classic branch protection, then rulesets.
 * GitHub keeps them apart and neither read reports the other's. Both answer to plain read access, unlike
 * the `/protection` endpoint. `gh` fills in `{owner}` and `{repo}` for the clone it runs in.
 */
export function ghRequiredReads(base: string): { branch: string; rules: string } {
  const repo = "repos/{owner}/{repo}";
  const at = `branches/${encodeURIComponent(base)}`;
  return {
    branch: `gh api ${shq(`${repo}/${at}`)}`,
    rules: `gh api ${shq(`${repo}/rules/${at}?per_page=${String(RULES_PAGE)}`)}`,
  };
}
