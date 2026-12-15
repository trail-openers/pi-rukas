import { adoptGateRun } from "./lean-direct-adopt-gate.ts";
/**
 * lean-direct-proof-review — on a direct-only run, `review` is ONE test-grounded reviewer whose
 * checks the driver runs. The review itself only discloses; what it proves may go to a fix loop.
 *
 * The review is one reviewer child that writes and runs its own checks, not a panel of text-only lenses:
 * a text-only panel ran no code and cost far more than it caught. On a direct-only run the review is:
 *
 *  1. ONE reviewer child (`FIXER_ROLE`, because the seat must write its checks and the adversarial
 *     role cannot write; its wall clock is the adversarial reviewer's own `adversarialChildBoundMs`,
 *     tightened by the step's armed budget), in a SCRATCH clone detached at the head with no remote —
 *     never the run's worktree (`lean-direct-proof-review-tree.ts`) — briefed with the problem and
 *     criteria, the range `base..head` as the seat's whole scope and checklist (#3011), and the direct step's own gate record, and told to write one check per finding and reply in a fixed grammar;
 *  2. the DRIVER running each check (`lean-direct-proof-review-checks.ts`) in that tree, reset to the
 *     head with only the checks laid back on top;
 *  3. a verdict that itself only DISCLOSES: a mechanical check cannot tell a regression from a change
 *     the issue asked for (an "old behaviour" check is green at the base and red at the head either
 *     way), so a regression is handed to the fix loop below, whose fixer may dispute it. A completed
 *     review is `done` with every finding disclosed on the reason, proven or not, with why; an
 *     unreadable reply, a failed child, a budget or clock stop, or a moved ref is `review
 *     incomplete`, an `error` with a non-empty `reason` — never `done`. An unreadable reply is
 *     first asked once more on the reviewer's own session (#2757, `lean-direct-proof-review-reask.ts`);
 *     findings read from that answer add `reask=true` to the reason, and every re-ask adds
 *     `reaskFirstShaped=N`, the first reply's finding-shaped line count it was held to. An absolute
 *     check path inside the tree is read as its relative one; a readable reply's HIGH/CRITICAL
 *     finding refused on its check PATH is re-asked into a new untracked file
 *     (#2761, `lean-direct-proof-review-repath.ts`; the reason adds `reaskPaths=N repathed=M`).
 *     One re-ask per review in total, whichever trigger spends it.
 *  4. the per-check evidence written, one JSON line per stated finding, beside the run record before
 *     the scratch tree closes (#2758, `lean-direct-proof-record.ts`); the reason names the file as
 *     `checks=<path>`, or a failed write as `checksUnwritten=<path> (<why>)`, and nothing else moves.
 *
 * Every arm's reason carries `findings=N proven=P provenRegression=R redAtBase=B provenCritical=C
 * selfReview=true`: the reviewer is
 * the builder's model family, which a reading of its precision must know. The scratch tree is removed
 * on every arm; nothing it holds reaches the branch. Off (`"0"`), `review` runs as before. Only `"0"`
 * turns it off; read when the review step starts.
 *
 * A completed review's proven HIGH/CRITICAL regressions then go to the progress-bounded fix loop
 * (`lean-direct-proof-fix.ts`, `PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX`), which the shipped default leaves
 * off: with the switch not at `"1"`, or with nothing blocking, the record is the disclose-only one
 * above.
 */
import { type ProofFacts, proofReviewRange } from "./lean-direct-certificate-read.ts";
import {
  boundClause,
  boundEndWithoutQuote,
  budgetStopped,
  failedChild,
} from "./lean-direct-proof-bound.ts";
import { directProofClock, unlessStopped } from "./lean-direct-proof-clock.ts";
import { blockingOf, leanDirectProofFixEnabled, proofFixLoop } from "./lean-direct-proof-fix.ts";
import { ProofEvidence } from "./lean-direct-proof-record.ts";
import { newProofReviewState, proofReviewArms } from "./lean-direct-proof-review-arms.ts";
import {
  boundEndDisclosure,
  boundEndIsDone,
  keepBoundEndFindings,
  unverifiedChecksClause,
} from "./lean-direct-proof-review-bound-end.ts";
import {
  PROOF_SEVERITIES,
  type ProofFinding,
  type ProofVerdict,
  parseProofReply,
  proofCheckEnv,
  proofClock,
  proofReplyEvidence,
  treeRelative,
} from "./lean-direct-proof-review-checks.ts";
import { judgeFindings } from "./lean-direct-proof-review-judge.ts";
import { proofReviewPrompt } from "./lean-direct-proof-review-prompt.ts";
import { type ReaskOpts, reaskProofReply } from "./lean-direct-proof-review-reask.ts";
import { pathRefusals, repathRefused } from "./lean-direct-proof-review-repath.ts";
import {
  closeScratch,
  openScratch,
  readChecks,
  refsMoved,
  refsSnapshot,
  sweepScratch,
  trackedAt,
} from "./lean-direct-proof-review-tree.ts";
import { isAdoptedRun, isDirectOnlyRun } from "./lean-direct-review-switch.ts";
import { runConfig } from "./lean-unprepared.ts";
import { leanChildOpts } from "./lean/child-opts.ts";
import type { HandlerCtx } from "./lean/engine.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { fixWriteFence } from "./lean/review-deps.ts";
import { assertReviewEntry } from "./lean/review-entry.ts";
import { ReviewInfraError } from "./lean/review-errors.ts";
import { reviewedHead } from "./lean/review-git.ts";
import { specifyBranch } from "./lean/specify-tree.ts";
import { type Outcome, newestDecided } from "./lean/state.ts";
import {
  type DispatchUsageRow,
  FIXER_ROLE,
  budgetFor,
  dispatchUsageRow,
} from "./lean/step-budget.ts";
import { adversarialChildBoundMs } from "./review-bounds.ts";
import { tighterBound } from "./spawn-child-bound.ts";
import { worktreePath } from "./worktree.ts";

/** The label the reviewer's cost row is billed under. */
export const PROOF_REVIEWER_ROLE = "proof-reviewer";

/**
 * The review step on a run the proof review covers — a delivered direct head, or an adopted one
 * (#3041) — or `undefined` for every other run, which the caller then reviews as before. An
 * adopted run's head came from the seeded `adopted` verdict rather than a delivered direct step,
 * and the land readers already judge that head by the SAME certificate rules, so the proof review
 * and the certificate's reads belong to it as they do to a direct run: an adoption that could not
 * reach `certify()` could never earn the merge.
 *
 * `facts` is filled on the way for the shadow certificate, and read
 * by nothing here.
 */
export async function directProofReview(
  ctx: HandlerCtx,
  deps: ReviewDeps,
  facts: ProofFacts = {},
): Promise<Outcome | undefined> {
  if (!(isDirectOnlyRun(ctx.steps) || isAdoptedRun(ctx.steps))) return undefined;
  const { repoRoot, issue } = ctx;
  const branch = specifyBranch(ctx.run.branch, issue);
  const base = ctx.run.baseSha;
  await assertReviewEntry({ repoRoot, branch, base, exec: deps.exec });
  const read = await deps.loadConfig(repoRoot, base).catch((err: unknown) => {
    throw new ReviewInfraError(`could not load the project config: ${(err as Error).message}`);
  });
  const config = runConfig(ctx.steps, read);
  const issueBody = await deps.fetchIssueBody(repoRoot, issue).catch((err: unknown) => {
    throw new ReviewInfraError(`could not read the issue: ${(err as Error).message}`);
  });
  const rows: DispatchUsageRow[] = [];
  const head = await reviewedHead(deps, repoRoot, branch, rows);
  Object.assign(facts, { head, issueBody, autoMerge: config.autoMerge });
  // An adopted head has no `direct` step, so nothing has run the project's gate over it yet, and a
  // head no gate of this run executed can only withhold (#3041): the reading is taken HERE, as
  // this review's own executed evidence, before any child is bought — a run that ends before the
  // reviewer answers has no certificate, and owes no record of a gate it never judged the head of.
  if (isAdoptedRun(ctx.steps)) facts.gateRun = await adoptGateRun(ctx, deps);
  // A head an earlier attempt of this step pushed, and may have died before saving.
  const saved = ctx.steps.find((s) => s.key === ctx.stepKey)?.progress?.directMoved?.head;
  if (head !== (saved ?? newestDecided(ctx.steps, "direct")?.outcome?.directHead))
    ctx.noteProgress?.({ directMoved: { head } });
  // Everything every arm reports from, and the three formatters over it, in `arms` — this body decides
  // what the review found; the arms module states it (the reason's clauses, the record, the error route).
  // This route's own stop: the handoff allowance, with no room for steps that do not follow it.
  const { stopped, arm, ended } = directProofClock(ctx, budgetFor(config, "review"));
  let stamp = 0;
  const { state, incomplete, tail, cost, numbers, counts } = proofReviewArms(
    newProofReviewState(new ProofEvidence()),
    ended,
    // The stamp is read when the record is written, which is after the scratch tree's exists.
    {
      repoRoot,
      issue,
      head,
      base,
      get stamp() {
        return stamp;
      },
    },
    rows,
  );
  const early = stopped();
  if (early !== undefined) return incomplete(early);

  const before = await refsSnapshot(deps, repoRoot, issue);
  facts.origin = before.get(`origin refs/heads/${branch}`);
  const moved = async (): Promise<string | undefined> => {
    const why = refsMoved(before, await refsSnapshot(deps, repoRoot, issue), branch);
    if (why !== undefined) facts.refMoved = true;
    return why;
  };
  stamp = ctx.now();
  await sweepScratch(deps, repoRoot, issue, stamp);
  const scratch = worktreePath(repoRoot, `lean-${String(issue)}-proof-${String(stamp)}`);
  let checkEnv: ReturnType<typeof proofCheckEnv> | undefined;
  // Everything from the scratch tree's creation on is inside the `try`, so no throw — a temp dir that
  // cannot be made, a git call that dies — leaves the tree behind.
  try {
    if (!(await openScratch(deps, repoRoot, scratch, head)))
      throw new ReviewInfraError(`could not make the proof review's scratch tree at ${head}`, rows);
    checkEnv = proofCheckEnv();
    const env = checkEnv.env;
    const directVerify = [...ctx.steps]
      .reverse()
      .find((s) => s.state === "direct" && s.outcome?.kind === "delivered")?.outcome?.directVerify;
    // Asked and armed as the child is sent: the snapshot and the scratch tree took their own time.
    const late = stopped();
    if (late !== undefined) return incomplete(late);
    const budget = arm();
    const { childBoundMs: budgetBoundMs, ...arms } = budget.opts;
    // The seat's whole scope, named by its merge-base (#3011, `proofReviewRange`).
    const range = await proofReviewRange(deps, repoRoot, base, head);
    let result: Awaited<ReturnType<ReviewDeps["dispatch"]>>;
    try {
      result = await deps.dispatch(
        {
          role: FIXER_ROLE,
          cwd: scratch,
          prompt: proofReviewPrompt({
            issue,
            issueBody,
            run: ctx.run,
            base,
            head,
            directVerify,
            testRunner: config.verify.test,
            range,
            // One source for the number the brief states: the arms' turns ceiling, also the
            // budget-progress steer's denominator, so brief and steer cannot disagree (#3011).
            ...(arms.budgetTurns === undefined ? {} : { turnBudget: arms.budgetTurns }),
          }),
        },
        {
          childBoundMs: tighterBound(budgetBoundMs, adversarialChildBoundMs()),
          writeFence: fixWriteFence(scratch, repoRoot, issue),
          // #2969 — the seat, not the role: this child IS a reviewer, dispatched under
          // `developer` only because it must write its proof checks. This one flag is what puts
          // it under the repeated-message bound (#2943); the fixer and the witness dispatch
          // without it and stay unbounded.
          reviewerSeat: true,
          ...arms,
        },
      );
    } catch (err) {
      throw new ReviewInfraError(
        `the proof reviewer could not be started: ${(err as Error)?.message ?? String(err)}`,
        rows,
      );
    }
    // Billed under its own label: the seat is a developer child so it can write its checks, but a
    // reader counting fixer rows as "a fix wave ran" must not count this one.
    // #3017 AC2 — `dispatchUsageRow` reads `ok`/`killCause`, so the row of a child the inactivity
    // bound ended already carries `ok: false` and the kill attribution: nothing here fabricates a
    // green row for a child the supervisor killed.
    rows.push({ ...dispatchUsageRow(result), role: PROOF_REVIEWER_ROLE });
    const fired = budget.fired(result);
    // #2943 AC4 — the budget sentence the step's clock produced, plus the bound's own
    // facts when a bound (rather than the step) ended the child.
    if (fired !== undefined) return incomplete(budgetStopped(result, fired));
    // #2969 AC2 — a bound that ENDED this child with its evidence kept set no `killCause` and
    // left `ok` alone (#2943), so the failure guard below would not see it and control would
    // fall through to `parseProofReply`: a reviewer cut mid-wander would read as a review that
    // ANSWERED. Name the bound HERE — never a pass, never an unexplained no-verdict — keeping
    // what the child already filed. `facts.complete` is set only on the done path, so the lean
    // review gate stays fail-closed (`review-incomplete`) as for any other incomplete review,
    // and the step is not re-asked: the bound ended the child, so an ask would go to a session
    // whose process is gone.
    const boundEnd = boundClause(result);
    // Read BEFORE the salvage: a bound end sets no `killCause` and leaves `ok` true by design
    // (#2943), so the failure guard cannot see a moved ref either — this is the only reader of that
    // fact for a bound-ended child. A bound end on a clean ref stays a plain bound end.
    // The failure guard reads FIRST, and that ordering is the arm's one rule: a bound record says
    // what ended the child and `ok`/`killCause`/`errorStop` say it FAILED (`failedChild`), and the
    // two are never both true for a bound that ended a working reviewer.
    const failed = failedChild(result, boundEnd);
    const afterChild = await moved();
    // #3017 AC1/AC2 — the salvage runs for a bound end that arrived AS a kill too. A run bound
    // (`inactivity`, `tool-inactivity`, `no-progress`, `stall`) ends the child through the
    // supervisor's kill, so `spawn.ts` set `killCause` and collapsed `ok` while
    // `applyRunBoundPartial` stamped the bound record: before, `failed` short-circuited here and
    // the review read `findings=0` although the reply held grammar-valid findings. The salvage is
    // read for every bound end — a failed child's findings ride the record and the counters as
    // never-run rows — while `failed` still decides the OUTCOME below: only a bound end that set no
    // kill cause salvages into the disclose-only `done`, so a real kill is never dressed up as a
    // review that returned.
    const kept =
      boundEnd === undefined
        ? undefined
        : await keepBoundEndFindings(deps, { scratch, head, base, result });
    if (kept !== undefined) {
      if (afterChild !== undefined) return incomplete(afterChild);
      state.normalised.push(...kept.normalised);
      state.stated = kept.stated;
      state.laid = kept.laid;
      state.judged = kept.judged;
      state.total = kept.total;
      state.unjudged = kept.unjudged;
      // The durable record carries the same fact the reason's UNVERIFIED-CHECKS clause states, per
      // row, so a bench reading the jsonl cannot take a salvaged check for one the head holds.
      state.unverifiedChecks = kept.laidPaths;
      state.claims = kept.claimRows;
      // The certificate's HIGH/refused counts are read from `facts.judged`, so the salvage states
      // them the way the check loop does — otherwise an ended review that filed a HIGH certifies as
      // though nothing severe had been reported (the two certificate rows of
      // `test-lean-proof-bound-end-done.ts` go red when this line is dropped).
      facts.judged = kept.judged;
      const bound = String(result.boundedPartial?.bound);
      // #2996 — a review the bound ENDED mid-work still filed findings, and reporting them beats
      // reporting nothing: the step ends `done` in the disclose-only form, with the bound's own
      // clause and the salvaged count on it. `facts.complete` is set only at the end of the review
      // — never here — so the certificate still raises `review-incomplete` and the host's answer
      // (`reviewComplete`) stays false, exactly as it was for these reviews.
      // Every salvaged verdict is `notRun`, so nothing here can prove a regression or satisfy a
      // witness. A salvage with nothing grammar-valid in it is today's `incomplete`, unchanged —
      // the kept COUNT decides, not the disclosure's row list (which is clipped, and a clip is a
      // rule about display), so an all-invalid reply stays an error with its SKIPPED rows. So is
      // every bound the decision excludes (`boundEndIsDone`): a budget breach stays a breach.
      // #3017 AC3/AC4 — the failed arm reads the salvage too, before its own sentence: the check
      // files the arm laid are disclosed as UNVERIFIED (a salvage runs nothing, so the head tree was
      // never asked about them), and the CLAIMED row `tail()` carries says a reply that filed no
      // finding-shaped line CLAIMED a review, instead of the step quoting its prose as the reason.
      // The bound and its own counters ride this sentence beside the cause — and its `said=` quote
      // never does: the reason is the bound, its counters and what the salvage read, never an ended
      // reviewer's prose quoted as the reason a review has for anything.
      if (failed !== undefined)
        return incomplete(
          `${failedChild(result, boundEnd === undefined ? undefined : boundEndWithoutQuote(boundEnd))}${unverifiedChecksClause(kept.laidPaths)}`,
        );
      if (kept.keptCount > 0 && boundEndIsDone(result.boundedPartial?.bound))
        return {
          kind: "done",
          // `boundEndDisclosure` LAST: its KEPT clause is the reason's last clause, so a row's own
          // `; ` or ` / ` cannot pull a later clause into the handback's reading of it (the arm's
          // own test in `test-lean-proof-bound-end-salvage.ts`).
          reason: `direct proof review at ${head.slice(0, 12)}, disclose-only${ended()}: ${boundEnd}; ${numbers()}${tail()}${unverifiedChecksClause(kept.laidPaths)}${boundEndDisclosure(kept.judged, bound)}`,
          ...counts(),
          ...cost(),
          // The rows the handback lists, built once from the same findings the KEPT clause was
          // built from, so the comment and the reason cannot describe two different sets.
          directSalvage: kept.rows,
        };
      return incomplete(
        `${boundEndWithoutQuote(boundEnd ?? "")}${unverifiedChecksClause(kept.laidPaths)}${boundEndDisclosure(kept.judged, bound)}`,
      );
    }
    if (failed !== undefined) return incomplete(failed);
    if (afterChild !== undefined) return incomplete(afterChild);
    // One re-ask per review, whichever trigger spends it (#2757's unreadable reply, #2761's paths);
    // each is on the reviewer's own session in the scratch tree, never reset before it.
    const reaskOpts = (): ReaskOpts => ({
      reviewer: result,
      cwd: scratch,
      writeFence: fixWriteFence(scratch, repoRoot, issue),
      budget: arm(),
      role: PROOF_REVIEWER_ROLE,
      rows,
      ...leanChildOpts(deps.headless),
    });
    let reasked = false;
    let reply = parseProofReply(result.text ?? "");
    if (!reply.ok) {
      // #2757: one re-ask on the reviewer's own session, read by the same strict grammar; the
      // scratch tree is NOT reset first — the checks the reviewer wrote are in it.
      const unreadable = `the reviewer's reply was unreadable: ${reply.why}`;
      // Until a readable answer replaces them, the first reply's grammar-valid findings are what the
      // record holds: stated, and never run.
      const first = proofReplyEvidence(result.text ?? "");
      state.normalised.push(first.normalised, { kinds: [], skipped: first.stated });
      state.stated = first.valid.map((f) => treeRelative(scratch, f));
      state.unjudged = { verdict: "not-checked", why: "review incomplete before checks ran" };
      // The check files the reviewer wrote, read by the same rule the run uses (untracked, inside
      // the tree): an unreadable review's checks are the record's most wanted bytes.
      const untracked: string[] = [];
      for (const f of state.stated)
        if (!(await trackedAt(deps, scratch, [head, base], f.check))) untracked.push(f.check);
      // Best-effort: an unreadable check file (the reviewer's own mode bits) must not turn the
      // re-ask path into a throw; the record simply goes without that text.
      try {
        state.laid = readChecks(scratch, untracked);
      } catch {
        state.laid = new Map();
      }
      const late = stopped();
      if (late !== undefined) return incomplete(`${unreadable}; no re-ask: ${late}`);
      const again = await reaskProofReply(deps, reaskOpts());
      reasked = true;
      state.reaskTag = ` reaskFirstShaped=${String(again.firstShaped)}`;
      if (again.ran) state.firstReply = state.stated;
      const failed = again.ok ? "" : `${unreadable}; the re-ask did not help: ${again.why}`;
      // A ref that moved is named on every arm, and says whether a re-ask child had run.
      const afterReask = await moved();
      if (afterReask !== undefined)
        return incomplete(
          `${afterReask}${again.ran ? " (after the proof reviewer's re-ask ran)" : ""}${failed === "" ? "" : `; ${failed}`}`,
        );
      if (!again.ok) return incomplete(failed);
      reply = again;
      state.reaskTag = ` reask=true${state.reaskTag}`;
    }
    state.normalised.push(reply.normalised);
    state.total = reply.findings.length;
    // CRITICAL first, so the cap never skips the most serious findings; a stable sort keeps
    // the reviewer's own order within a severity (after a re-ask, the first reply's verbatim
    // findings ahead of the re-ask's additions).
    // #2761: an absolute check path inside the tree is read as its tree-relative path.
    const sorted = reply.findings
      .map((f) => treeRelative(scratch, f))
      .sort((a, b) => PROOF_SEVERITIES.indexOf(a.severity) - PROOF_SEVERITIES.indexOf(b.severity));
    // #2761: a HIGH/CRITICAL refused on its path (tracked, missing, outside) is re-asked once into a
    // new untracked file, unless the review's one re-ask is spent; read before the tree is reset.
    let refusals = await pathRefusals(deps, scratch, [head, base], sorted);
    // Stated before the re-ask, so an incomplete after it still records and discloses them.
    state.stated = sorted;
    state.unjudged = { verdict: "not-checked", why: "review incomplete before checks ran" };
    state.laid = readChecks(
      scratch,
      sorted.filter((f) => !refusals.has(f)).map((f) => f.check),
    );
    const repath = await repathRefused(deps, {
      findings: sorted,
      refusals,
      spent: reasked,
      late: stopped,
      reask: reaskOpts(),
      testRunner: config.verify.test,
    });
    const findings = repath.findings;
    state.paths = repath.notes;
    state.normalised.push(repath.normalised);
    if (repath.asked > 0) {
      const n = [...repath.notes.values()].filter((p) => p.repathed).length;
      state.reaskTag += ` reaskPaths=${String(repath.asked)} repathed=${String(n)}`;
    }
    if (findings.some((f, i) => f !== sorted[i]))
      refusals = await pathRefusals(deps, scratch, [head, base], findings);
    // The checks run at the HEAD as committed: the tree is reset and cleaned, so nothing the reviewer
    // changed or left beside its checks survives, and only the named check files are laid back.
    const checks = readChecks(
      scratch,
      findings.filter((f) => !refusals.has(f)).map((f) => f.check),
    );
    state.stated = findings;
    state.laid = checks;
    if (repath.ran) {
      state.firstReply ??= sorted;
      const afterRepath = await moved();
      if (afterRepath !== undefined)
        return incomplete(`${afterRepath} (after the proof reviewer's path re-ask ran)`);
    }
    const refused = (f: ProofFinding): ProofVerdict => {
      const miss = state.paths.get(f)?.miss;
      const why = refusals.get(f)?.why ?? "";
      return {
        proven: false,
        refused: true,
        why: miss === undefined ? why : `${why}; not re-pathed: ${miss}`,
      };
    };
    state.unjudged = undefined;
    // The head runs, then the base for one that came back red — in `lean-direct-proof-review-judge.ts`,
    // which owns the base tree's lifecycle and remembers a stop instead of throwing it.
    const run = await judgeFindings(deps, {
      repoRoot,
      scratch,
      head,
      base,
      findings,
      checks,
      refusals,
      refused,
      testRunner: config.verify.test,
      env,
      clock: proofClock(stopped),
      evidence: state.evidence,
      rows,
    });
    state.judged = run.judged;
    facts.judged = run.judged;
    const afterChecks = await moved();
    if (afterChecks !== undefined) return incomplete(afterChecks);
    // A stop is incomplete and fixes nothing; what was proven before it rides the reason either way.
    if (run.stop !== undefined) return incomplete(run.stop);
    // #2751: proven HIGH/CRITICAL regressions are fixed in a progress-bounded loop. Nothing blocking,
    // or the switch at "0", is the disclose-only record byte for byte.
    const fix =
      leanDirectProofFixEnabled() && blockingOf(state.judged).length > 0
        ? await proofFixLoop({
            ctx,
            // The loop reads the stop before it readies the worktree; this reads it as a fixer is sent.
            deps: { ...deps, dispatch: unlessStopped(stopped, deps.dispatch) },
            arm,
            config,
            issueBody,
            branch,
            head,
            scratch,
            checks,
            judged: state.judged,
            env,
            stopped,
            rows,
            gate: directVerify,
            evidence: state.evidence,
          })
        : undefined;
    facts.fix = fix?.facts;
    if (fix?.incomplete !== undefined) facts.refMoved = true; // the only thing the loop calls incomplete
    if (fix?.incomplete !== undefined) return incomplete(`${fix.incomplete}; ${fix.summary}`);
    facts.complete = true;
    return {
      kind: "done",
      reason: `direct proof review at ${head.slice(0, 12)}, ${fix === undefined ? `disclose-only${ended()}:` : `${fix.summary}${ended()};`} ${numbers()}${tail()}`,
      ...counts(),
      ...cost(),
    };
  } finally {
    tail();
    checkEnv?.dispose();
    closeScratch(scratch);
  }
}
