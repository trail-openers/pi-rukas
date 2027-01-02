/*
 * lean/publish — push the run's branch and open its PR.
 *
 * The step is the first one that writes OUTSIDE the clone, so its whole design is
 * "do not act on a claim you did not read". In order:
 *
 *   1. the tree is the run's, at a real commit, on its branch, and CLEAN — a dirty
 *      tree would be published as bytes no commit holds;
 *   2. the spec is re-read from the forge, because the body's criterion map is a
 *      claim about a contract that is editable while the run goes on;
 *   3. the head pushed is not checked against the delivered head here: the review's
 *      certificate compares every head it read, and a mismatch withholds the merge.
 *   4. origin is read first (`remoteBranchSha`), an OPEN PR on the branch is
 *      refused with its URL, and the push ALWAYS carries a lease bound to the sha
 *      that read returned — so a rewrite is legitimate only because it was bound to
 *      an observed sha and survived the PR check; success is decided afterwards by
 *      reading origin again, never by parsing porcelain. The one unsettled row this
 *      run opened itself may be exempted, but only against all three reads at once
 *      (origin's ref, this run's own step log, and the forge's rows), in
 *      `publish-republish.ts`. A PR already open on the branch is a draft, read back
 *      as one, BEFORE the push: a ready one would carry a head nobody has reviewed,
 *      and a repository that merges by itself could merge it.
 *   5. the forge is asked for an OPEN PR on the branch FIRST and only then told to
 *      create one. A `prList` that throws aborts the step: creating without looking
 *      is how a resumed run opens a second PR for the same work.
 *
 * Everything the step cannot observe is a `PublishInfraError` — the engine turns a
 * throw into a handed-back run. Once the push has landed, every such error names the
 * head and says the push succeeded, so a handoff never sends the next run looking in
 * the wrong place. The recorded outcome carries `prUrl` and nothing else:
 * `state-outcome.ts` refuses that field on any other step, so it stays the run's only
 * evidence that a PR exists at an address.
 */
import { existsSync } from "node:fs";
import type { NormalizedPullRequest } from "../forge-types.ts";
import { specBlockProblem } from "../issue-spec-block.ts";
import { type CommandRecord, certification, directGreenAt } from "../lean-certified-head.ts";
import { publicTextWithheldTrace } from "../lean-derive-publish.ts";
import { readyFromLog, readyLines } from "../lean-direct-attempts-ready.ts";
import { runTakenBack } from "../lean-direct-taken-back.ts";
import { ticketReviewForPublish } from "../lean-ticket-review.ts";
import { isUnprepared } from "../lean-unprepared.ts";
import { PublicHygieneError } from "../public-hygiene-config.ts";
import { ledgerPathFor } from "../review-ledger-path.ts";
import { readLedgerAt } from "../review-ledger-read.ts";
import { incompleteHeadSha } from "../review-ledger-round.ts";
import { trace } from "../trace.ts";
import { netRefProblem } from "../work-driver-net-git.ts";
import type { HandlerCtx } from "./engine.ts";
import { ownPr } from "./own-pr.ts";
import { type PublishBodyInput, publishBody, withheldInput } from "./publish-body.ts";
import { createOnce } from "./publish-create.ts";
import { type PublishDeps, PublishInfraError, assertPublishableBranch } from "./publish-deps.ts";
import type { PublishForge } from "./publish-deps.ts";
import { createdDraftState, reusedDraftState } from "./publish-draft.ts";
import { listOpenPrs, ownPublishRecord, pushLeaseTarget } from "./publish-republish.ts";
import { specFor, specSource } from "./spec-for.ts";
import { NO_HOOKS } from "./specify-reset.ts";
import { specifyBranch, specifyWorktreePath } from "./specify-tree.ts";
import { PR_URL, PR_URL_MAX_CHARS } from "./state-outcome.ts";
import { type Outcome, newestDecided } from "./state.ts";
import type { DispatchUsageRow } from "./step-budget.ts";

/** Run git in `wt`, rejecting a read that cannot answer as infrastructure. */
async function gitIn(
  deps: PublishDeps,
  wt: string,
  argv: string[],
  why: string,
  timeout = 30_000,
): Promise<string> {
  const ran = await deps
    .exec("git", {
      argv: [...NO_HOOKS, ...argv],
      cwd: wt,
      timeout,
      maxBuffer: 4 * 1024 * 1024,
    })
    .catch((err: unknown) => {
      throw new PublishInfraError(`${why}: ${(err as Error)?.message ?? String(err)}`);
    });
  return (ran?.stdout ?? "").trim();
}

/**
 * The commit the branch's latest COMPLETED lens review covered, off the review ledger. The
 * ledger's own rule picks it (`incompleteHeadSha`: carried and incomplete rows reviewed nothing).
 * A ledger that cannot be located or read is no review on file — the body then says so; it
 * never borrows a head.
 */
async function lensReviewedHead(
  deps: PublishDeps,
  repoRoot: string,
  branch: string,
): Promise<string | undefined> {
  const file = await ledgerPathFor(deps.exec, repoRoot).catch(() => undefined);
  return file === undefined ? undefined : incompleteHeadSha(readLedgerAt(file), branch);
}

/** The run's head, and the claims the tree must satisfy before anything is pushed. */
async function assertTree(deps: PublishDeps, wt: string, branch: string): Promise<string> {
  const head = await gitIn(deps, wt, ["rev-parse", "HEAD"], `could not read HEAD in ${wt}`);
  if (!/^[0-9a-f]{40}$/.test(head))
    throw new PublishInfraError(`could not read HEAD in ${wt} (got ${head.slice(0, 40)})`);
  const on = await gitIn(
    deps,
    wt,
    ["symbolic-ref", "--short", "-q", "HEAD"],
    "could not read the worktree's branch",
  );
  if (on !== branch) throw new PublishInfraError(`the worktree is not on ${branch}`);
  const status = await gitIn(
    deps,
    wt,
    ["status", "--porcelain", "--untracked-files=all"],
    "could not check whether the tree is clean",
  );
  if (status !== "")
    throw new PublishInfraError(
      `the worktree ${wt} is not clean — refusing to publish uncommitted bytes: ${status.slice(0, 500)}`,
    );
  return head;
}

/**
 * What origin's branch points at, or `undefined` when absent. A read that
 * cannot answer is infrastructure, never "absent".
 */
async function remoteBranchSha(
  deps: PublishDeps,
  wt: string,
  branch: string,
): Promise<string | undefined> {
  const [ref, why] = [`refs/heads/${branch}`, `could not read origin's ${branch}`];
  const out = await gitIn(deps, wt, ["ls-remote", "--heads", "origin", ref], why, 60_000);
  if (out === "") return undefined;
  // One line `<sha>\t<ref>`; a reply not naming the ref asked for is refused,
  // not read as "absent".
  const [sha = "", gotRef = ""] = out.split(/\s+/);
  if (gotRef !== ref || !/^[0-9a-f]{40}$/.test(sha))
    throw new PublishInfraError(`${why} (got ${out.slice(0, 120)})`);
  return sha;
}

/**
 * The head pushed to origin's branch under a lease bound to `remote` — the sha this
 * step read from origin moments before, or `""` when the read said the branch is
 * absent (git then requires the ref to STILL not exist).
 *
 * A forced update is legitimate here for exactly one reason: the lease binds the
 * rewrite to the sha we observed and the open-PR check passed on that same branch,
 * so nothing moves that this step did not read and clear. Hence no `--no-verify`, no
 * unconditional `--force`, and no `rev-list` heuristic about how far apart the tips
 * are — a realistic stale branch is 2-6 commits deep, and a count gate admitting only
 * 1 never replaces one.
 *
 * Success is origin, read back after the push — never porcelain. `git push
 * --porcelain` prints a fast-forward UNBRACKETED (`abc..def`), so flag regexes have
 * been observed reporting a landed push as "no success flag", and a rejection exits 0.
 * Origin decides; the porcelain travels only as a diagnostic.
 */
async function pushHead(
  deps: PublishDeps,
  wt: string,
  head: string,
  branch: string,
  remote: string,
): Promise<void> {
  const ran = await deps
    .exec("git", {
      argv: [
        ...NO_HOOKS,
        "push",
        "--porcelain",
        `--force-with-lease=refs/heads/${branch}:${remote}`,
        "origin",
        `${head}:refs/heads/${branch}`,
      ],
      cwd: wt,
      timeout: 120_000,
      maxBuffer: 4 * 1024 * 1024,
      killGroup: true,
    })
    .catch((err: unknown) => {
      const e = err as { stderr?: unknown; message?: string };
      const why = String(e?.stderr ?? e?.message ?? err).slice(0, 500);
      throw new PublishInfraError(`could not push ${branch}: ${why}`);
    });
  // Origin is read FIRST: if it holds this head the push landed whatever the
  // porcelain says, so the two rejection shapes git prints for one (`! [rejected]
  // …` and any `!`-flagged ref line) cannot refute an observed fact.
  const after = await remoteBranchSha(deps, wt, branch);
  if (after === head) return;
  // Only a ref that did NOT move is judged on its output, and then the porcelain
  // is a diagnostic appended to the refusal, never the reason for it.
  const out = typeof ran?.stdout === "string" ? ran.stdout : "";
  const porcelain =
    /\[rejected\]/.test(out) || /^\s*!/m.test(out)
      ? `; porcelain reported a rejection: ${out.slice(0, 500)}`
      : "";
  throw new PublishInfraError(
    `origin's ${branch} is ${after === undefined ? "absent" : after} after the push, expected ${head}${porcelain}`,
  );
}

/** The PR's description, and the one that stands in when the public-text check refuses it. */
interface PrBody {
  own: string;
  withheld: string;
}

/**
 * Reuse an open PR on the branch, or create one. Never both, also when a create lost its answer
 * (`publish-create.ts`).
 *
 * A created PR is titled with the issue's WHOLE title, never cut, as the classic driver's PR and the lean
 * squash subject are: a cut title is a sentence that stops. It is an argv value, not markdown, so nothing in
 * it is escaped; only whitespace runs fold, because a title is one line.
 *
 * `baseBranch` is present only for a run started with `--base`: the PR then opens against that
 * branch, stacking the work on the pull request it belongs to. A run nobody gave a base passes no
 * base at all and the forge answers with the repository default, exactly as before.
 */
async function openPr(
  f: PublishForge,
  branch: string,
  issue: number,
  body: () => Promise<PrBody>,
  draft: boolean,
  sleep: PublishDeps["sleep"],
  baseBranch?: string,
): Promise<NormalizedPullRequest> {
  const open = await listOpenPrs(f, branch);
  const found = ownPr(open, branch, baseBranch);
  if (found === undefined) {
    const title = (await f.issueView(issue)).title.replace(/\s+/g, " ").trim();
    if (title === "")
      throw new PublishInfraError(`issue #${issue} has no title to open the PR with`);
    // Built only here: a reused PR keeps its creation body, so nothing is paid for it.
    const text = await body();
    const create = (words: string) =>
      createOnce(f, branch, baseBranch, sleep, () =>
        f.prCreate(`work-lean #${issue}: ${title}`, branch, words, {
          draft,
          ...(baseBranch === undefined ? {} : { baseBranch }),
        }),
      );
    // The public-text check throws before anything is sent, so a second create opens no second PR.
    const opened = await create(text.own).catch((err: unknown) => {
      if (!(err instanceof PublicHygieneError)) throw err;
      trace(`lean: public text withheld: ${publicTextWithheldTrace(err, text.own)}`);
      return create(text.withheld);
    });
    if ("found" in opened) return reusedDraftState(f, opened.found, draft);
    return {
      ...opened.created,
      isDraft: await createdDraftState(f, opened.created),
    };
  }
  return reusedDraftState(f, found, draft);
}

/**
 * The `publish` step. Returns `ok` with `prUrl`; THROWS on infrastructure.
 *
 * `deps.forge` is the seam a test drives: production resolves the real adapter
 * and a case hands in a recorder, so the push assertions stay against a real
 * bare origin while the forge calls stay observable.
 */
export async function publishOutcome(ctx: HandlerCtx, deps: PublishDeps): Promise<Outcome> {
  const { repoRoot, issue } = ctx;
  const branch = specifyBranch(ctx.run.branch, issue);
  // Before a single git read, let alone a push: the branch is state-file data,
  // and `assertSafeRef` inside the guard only says it is a legal ref — `main`
  // is. The guard lives in publish-deps so the step's decisions stay separate
  // from what it asks the outside world. The step's OWN executor is handed to the
  // guard so the probes it makes go the way the push goes — the same seam a suite
  // drives, and the same transport origin will be asked over.
  await assertPublishableBranch(repoRoot, branch, deps.exec);
  const wt = specifyWorktreePath(repoRoot, issue);
  if (!existsSync(wt)) throw new PublishInfraError(`the worktree ${wt} does not exist`);

  const head = await assertTree(deps, wt, branch);

  const fetched = await deps.fetchBody(repoRoot, issue).catch((err: unknown) => {
    throw new PublishInfraError(
      `could not read the issue: ${(err as Error)?.message ?? String(err)}`,
    );
  });
  // The accessor: this step prints the contract onto the PR, so the body must
  // describe the criteria the run was built and verified against — for a derived
  // run those live on the record, not on the issue.
  const read = specFor(fetched, ctx.run);
  if (!read.ok) throw new PublishInfraError(`the issue's spec is unusable: ${read.reason}`);
  const spec = read.spec;
  const approved = await deps.issueSpec(issue).catch((err: unknown) => {
    throw new PublishInfraError(
      `could not read the issue: ${(err as Error)?.message ?? String(err)}`,
    );
  });
  const dispatches: DispatchUsageRow[] = [];

  // Resolved ONCE: the stale-branch check and the PR check are two questions of
  // one adapter, and resolving twice is two chances to get two different answers.
  const f = await deps.forge(repoRoot);

  // The head's record: the direct gate's, through the one certification rule (`lean-certified-head.ts`).
  // A direct green that left a criterion unrun PUBLISHES, as a draft whose table names the criterion and
  // why: refusing here kept a finished head inside the clone.
  const certified = certification(ctx.steps, head);
  const commands: CommandRecord = "head" in certified ? certified : {};
  // No gate of this run judges a head verified, so the PR opens as a draft; `review` marks a certified
  // head ready.
  const draft = true;

  // Read origin, clear the branch against the forge, then push under a lease
  // bound to that read. A move between the read and the push makes the lease
  // refuse, which is the race the lease exists to close. When origin already holds
  // this head there is nothing to write, and the step says so rather than pushing
  // a no-op it cannot verify.
  if (f === undefined)
    throw new PublishInfraError(`no forge adapter: cannot check ${branch} is in review`);
  // The record of the run's OWN last push (its newest DECIDED publish) travels to the
  // lease check as data: the exemption it can grant is read against origin, the step
  // log and the forge's row list together, never from this record alone.
  const { remote, standing } = await pushLeaseTarget(
    deps,
    f,
    wt,
    head,
    branch,
    () => remoteBranchSha(deps, wt, branch),
    ownPublishRecord(ctx.steps),
    ctx.run.callerBase,
  );
  const wrote = remote !== head;
  if (wrote) {
    // `branch` is state-file data, and `assertSafeRef` admits names a network git call
    // will not take. Checked before the PR is touched, so a refused push changes nothing.
    const unsafe = netRefProblem(`refs/heads/${branch}`);
    if (unsafe !== undefined) throw new PublishInfraError(`refusing to push ${branch}: ${unsafe}`);
    // `openPr` asks again after the push: a PR can be opened or marked ready in between.
    if (standing !== undefined) await reusedDraftState(f, standing, draft);
    await pushHead(deps, wt, head, branch, remote);
  }
  // From here on the head is OUTSIDE the clone. Every refusal below is a
  // handback over a pushed branch, so it says so — an error that reads only
  // "could not open the PR" hides the one fact the operator needs first. When
  // origin already held this head nothing was written, so the text says so.
  // The rows ride on the error too: a spec-check child that ran before the refusal still spent its tokens.
  const pushed = (what: string) =>
    Object.assign(
      new PublishInfraError(
        `${wrote ? `pushed ${head.slice(0, 12)} to ${branch}` : `${branch} is already on origin`}, but ${what}`,
      ),
      { dispatches },
    );

  if (f === undefined) throw pushed("no forge adapter: cannot open the PR");
  const pr = await openPr(
    f,
    branch,
    issue,
    async () => {
      // The host's block: each requirement judged at this head by one read-only child.
      const block = approved?.block === 1 ? await deps.specBlock(approved, wt, head) : undefined;
      dispatches.push(...(block?.dispatches ?? []));
      const ready = readyFromLog(ctx.steps);
      const reviewedHead = await lensReviewedHead(deps, repoRoot, branch);
      const directOutcome = newestDecided(ctx.steps, "direct")?.outcome;
      const directTicketReview = directOutcome?.ticketReview;
      const directPreexisting = directOutcome?.directVerify?.preexistingFailures;
      // This probe isolates refusals; `prCreate` publishes the whole-body check's returned text.
      const checkReviewRow = async (text: string) => {
        try {
          return await f.checkPublicText("pull request body", text);
        } catch (err) {
          if (err instanceof PublicHygieneError) {
            trace(`lean: public text withheld: ${publicTextWithheldTrace(err, text)}`);
            return undefined;
          }
          throw err;
        }
      };
      const ticketReview =
        directTicketReview === undefined
          ? undefined
          : await ticketReviewForPublish(directTicketReview, checkReviewRow);
      const takenBack = runTakenBack(ctx.steps);
      const input: PublishBodyInput = {
        issue,
        spec,
        // Provenance off the RECORD, so a resumed run reports it too.
        specSource: specSource(ctx.run),
        ...("head" in certified ? { directGreen: directGreenAt(certified.head) } : {}),
        ...(commands.commandCriteria === undefined
          ? {}
          : { commandCriteria: Object.keys(commands.commandCriteria) }),
        ...(commands.commandNotRunnable === undefined
          ? {}
          : { commandNotRunnable: commands.commandNotRunnable }),
        // Read off the log, not a closure, so a resumed run prints the same line a live one would.
        // The readers' objects are WRAPPED here, never spread: spreading would hand `publishBody`
        // fields it never reads and drop the line without a sound.
        notConfigured: isUnprepared(ctx.steps),
        ...(ready === undefined ? {} : { ready: readyLines(ready) }),
        ...(directPreexisting === undefined ? {} : { preexistingFailures: directPreexisting }),
        ...(ticketReview === undefined ? {} : { ticketReview }),
        ...(takenBack === undefined ? {} : { takenBack }),
        ...(ctx.run.requiredOutputs === undefined
          ? {}
          : { requiredOutputs: ctx.run.requiredOutputs }),
        ...(directOutcome?.requiredOutputEvidence === undefined
          ? {}
          : { requiredOutputEvidence: directOutcome.requiredOutputEvidence }),
        draft,
        version: ctx.run.version,
        models: ctx.run.models,
        baseSha: ctx.run.baseSha,
        head,
        ...(reviewedHead === undefined ? {} : { reviewedHead }),
        ...(block === undefined ? {} : { specBlock: block.text }),
      };
      const own = publishBody(input);
      const problem = block && specBlockProblem(own);
      if (problem)
        throw new PublishInfraError(`the PR body's spec block is unreadable: ${problem}`);
      return { own, withheld: publishBody(withheldInput(input)) };
    },
    draft,
    deps.sleep,
    // Read off the RECORD, so a resumed run opens against the same branch its first
    // round was given. The forge layer's `baseBranch` is a branch name, and this is
    // the name as the caller named it; absent is the repository default.
    ctx.run.callerBase,
  ).catch((err: unknown) => {
    // `openPr` already raises PublishInfraErrors whose text names the failure
    // (a rejected list, a refused re-draft); the prefix says what the operator
    // must know first — the push landed.
    if (err instanceof PublishInfraError) throw pushed(err.message);
    throw pushed(`the forge could not open the PR: ${(err as Error)?.message ?? String(err)}`);
  });

  const prUrl = pr?.url;
  if (prUrl === undefined || !PR_URL.test(prUrl))
    throw pushed("the forge returned no usable PR URL");
  if (prUrl.length > PR_URL_MAX_CHARS)
    throw pushed(`the forge returned a PR URL longer than ${PR_URL_MAX_CHARS} characters`);

  return {
    kind: "ok",
    prUrl,
    // The FULL head this step pushed, not the 12-char prefix the reason line
    // prints. `prUrl` alone says a PR exists; this says which commit stands under
    // it, which is the half the host's `prState` compares to the certified head. Recorded from the same
    // `head` the push carried (`assertTree` proved it 40-hex before anything was
    // written), so `ready` never rests on prose.
    publishedHead: head,
    ...(dispatches.length === 0 ? {} : { dispatches }),
    // The state as the forge REPORTED it, never as this run asked for it: the
    // create path read the new PR back through `draftStateOf`, so a forge that
    // left a requested draft mergeable is recorded `false`; a reply that
    // already carried the flag is trusted as-is. A recorded `true` over a ready
    // PR is the lie the read-back exists to prevent, and guessing the requested
    // value would be the same lie in the other direction.
    ...(pr?.isDraft === undefined ? {} : { draft: pr.isDraft }),
    reason: `${wrote ? "published" : "already on origin, published"} ${draft ? "draft " : ""}PR ${prUrl} at ${head.slice(0, 12)}`,
  };
}
