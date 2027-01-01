import { overflowComment, overflowMarker } from "./forge-overflow.ts";
/**
 * plan-filing — Phase 5 of the compiled /plan pipeline.
 *
 * Split out of plan-driver.ts at the same seam as forge-ci.ts / plan-gaps.ts
 * (the 500-line hard limit, AGENTS.md §12). Owns:
 *
 *   - `fileIssue`: the filing seam (forge resolve → kept spec on disk → byte
 *     budget → discriminated failure reasons),
 *   - `planForgeFor`: forge adapter resolution (the driver's shared guarded
 *     detection, `resolveCycleForge`),
 *   - `setPlanForge`: the injectable forge-resolution seam (tests),
 *   - the `FilingFailure` / `FilingResult` types (D7: discriminated reasons).
 *
 * The label existence gate that runs before the create call lives in
 * `plan-labels.ts` and takes the SAME adapter object `fileIssue` was handed, so
 * one filing resolves its forge once. This module declares no label path of its
 * own — labels reach the forge as `fileIssue`'s `opts`, which is the single
 * channel (#1377), and `FileIssueOpts` itself is declared once, in
 * `forge-types.ts`, and imported from there.
 *
 * The `FilingFailure.reason` union is declared ONCE here and re-exported;
 * `PlanResult.filingFailure` (plan-types.ts) references this type, so a
 * reason added on the filing side is forced onto the type side.
 *
 * ## What a filing does, in order
 *
 * 1. Keep the drafted spec on disk, uncompacted, before touching the forge
 *    (`plan-kept-spec.ts`) — the artefact a rerun files when the create fails,
 *    and the reason a refused plan run no longer pays its investigation twice.
 * 2. Measure the description in UTF-8 bytes against the issue-body budget
 *    (`plan-body-budget.ts`). Under it, the body is filed UNCHANGED. Over it, the
 *    description is the compact body and the full text becomes the issue's first
 *    comment.
 * 3. On a refusal the transport classified as a proxy / body-too-large refusal
 *    (`forge-refusal-classify.ts`), retry the create ONCE with the compact body.
 *    An unclassified create error is NEVER retried: it can mean the issue exists
 *    and only the read-back failed, and a retry files a duplicate in public.
 * 4. Report a distinct outcome for each thing that can go wrong — nothing filed,
 *    filed but the full text not posted, a placeholder left behind — never one
 *    collapsed error, because the remedies differ.
 */
import {
  type ForgeRefusal,
  classifyForgeRejection,
  refusalDetailLines,
  retryableRefusal,
} from "./forge-refusal-classify.ts";
import type { FileIssueOpts, NormalizedIssue } from "./forge-types.ts";
import type { Forge } from "./forge.ts";
import {
  type CompactBodies,
  type FiledBodiesFits,
  PLAN_BODY_BYTES_ENV,
  compactBodies,
  planBodyBytes,
  planFiledBodies,
  utf8Bytes,
} from "./plan-body-budget.ts";
import { provenanceMarkerAt, provenanceWrapper } from "./plan-body-readers.ts";
import { discardKeptSpec, planRunSuffix, writeKeptClaim, writeKeptSpec } from "./plan-kept-spec.ts";
import { isStubTitle, stubTitleFailure } from "./plan-types.ts";
import { trace } from "./trace.ts";
import { resolveCycleForge } from "./work-driver-forge-ctx.ts";

/**
 * A filing failure (or deliberate skip) with enough detail to diagnose it
 * WITHOUT setting PI_ENSEMBLE_DEBUG. Before D7, "filing failed or was
 * blocked" covered at least four situations (forge unresolved, create threw,
 * empty url, all-angles-failed skip) and the forge's stderr reached only a
 * trace() call behind PI_ENSEMBLE_DEBUG=1.
 *
 * `needs-clarification` and `draft-invalid` are the two DETERMINISTIC
 * skips: the pre-dispatch under-specification triage (plan-precheck.ts)
 * returned targeted questions instead of investigating, or the drafted
 * body failed mechanical validation (plan-validate.ts) before the gap gate
 * ever saw it. Both are policy skips, not failures.
 *
 * `label-missing` (#1377) is a third deterministic skip: a caller asked for
 * labels the target repo does not have. Nothing is filed and no label is
 * created — the detail names the missing ones.
 *
 * `label-list-unreadable` (#1377) is the fourth, and deliberately NOT folded
 * into `label-missing`: the two read the same in the log but say opposite things
 * to the operator. One means "create this label", the other means "the read
 * never answered — do not create anything" (the CLI failed, or the set is larger
 * than one page either CLI can enumerate). Reporting a failure to read as a
 * verdict about the labels would send the operator to fix a problem that does
 * not exist.
 *
 * `create-refused` is a create the transport refused with a CLASSIFIED proxy or
 * body-too-large page. It is not folded into `create-error` because the two have
 * different remedies: a refusal is a size problem the operator can act on (and
 * which the filing already retried once, compact), while a generic create error
 * is unknown and must not be retried at all.
 *
 * `created-comment-failed` is the filing that DID file the issue and could not
 * post the full text beside it. It is neither of the above: an issue exists, it
 * carries the contract, and the missing half is the overflow comment. Folding it
 * into a create error invites a retry that files a second issue.
 *
 * #1541 review (MEDIUM) — `cancelled` is the job aborted between phases. Not a
 * filing policy and not a forge fault: nothing was reviewed or drafted to the end,
 * and the only remedy is to run it again.
 */
export interface FilingFailure {
  reason:
    | "forge-unresolved"
    | "create-error"
    | "create-refused"
    | "created-comment-failed"
    | "empty-url"
    | "skipped-all-angles-failed"
    | "gate-unavailable"
    | "needs-clarification"
    | "draft-invalid"
    | "home-path-in-public-text"
    | "duplicate-risk"
    | "review-unparseable"
    | "body-too-large"
    | "filing-in-progress"
    | "label-missing"
    | "label-list-unreadable"
    | "stub-title"
    | "cancelled";
  detail?: string;
  /** The issue that exists despite the failure, when one does. */
  issueUrl?: string;
  issueNumber?: number;
  /**
   * The kept-spec file this filing wrote, named by every failure report (and by
   * the success, whose description may be a compaction of these bytes). The
   * `FilingResult.keptSpec` twin is what the driver's result carries.
   */
  keptSpecFile?: string;
}

export interface FilingResult {
  url?: string;
  /**
   * #1377: the filed issue's number, from the forge's parsed response. Left
   * undefined when the forge gave a URL it could not number (the number is
   * convenience for the caller — `url` remains the authority).
   */
  number?: number;
  failure?: FilingFailure;
  /** The kept-spec path, on the SUCCESS arm too — the operator can find the bytes. */
  keptSpec?: string;
  /** How many acceptance criteria moved to the overflow comment (0 = unsplit filing). */
  criteriaMoved?: number;
}

/** One create attempt's outcome, kept rather than thrown so the caller chooses the reason. */
type CreateAttempt = { ok: true; issue: NormalizedIssue } | { ok: false; refusal: ForgeRefusal };

/** The create call, classified: the issue, or the refusal and any issue it left behind. */
async function tryCreate(
  forge: Forge,
  title: string,
  body: string,
  opts: FileIssueOpts,
): Promise<CreateAttempt> {
  let issue: NormalizedIssue;
  try {
    issue = await forge.issueCreate(title, body, opts);
  } catch (err) {
    return { ok: false, refusal: classifyForgeRejection(err, utf8Bytes(body)) };
  }
  // An empty url is a create that answered nothing usable. It is reported here
  // rather than thrown so the caller keeps the bytes it sent for the report.
  return { ok: true, issue };
}

/** Post the full text as the issue's first comment. Failure is the caller's to classify. */
async function tryComment(forge: Forge, number: number, full: string): Promise<string | undefined> {
  try {
    await forge.issueComment(number, overflowComment(full));
    return undefined;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/**
 * File the spec via the forge adapter's `issueCreate`. The forge is resolved
 * through the seam `setPlanForge` (tests inject a stub; production uses
 * `planForgeFor`), and every failure path is DISCRIMINATED and carried on
 * the result — the forge's stderr (captured in the thrown Error message) is
 * included in the detail for `create-error` so the operator sees WHY the
 * issue did not file.
 *
 * The options type is `FileIssueOpts` from `forge-types.ts` — declared there,
 * imported from there, and deliberately NOT re-exported here: a re-export is a
 * second import path to one type, and the two drift. The declaration lives on
 * the forge side of the seam because the adapter must never import from the
 * plan layer.
 *
 * #1377: `opts.labels` is the ONLY channel labels travel — the adapter carries
 * none from construction (a `labels` field on `createForge` plus a per-call
 * `opts` meant two sources that could disagree, and the construction one won
 * silently). The adapter renders one `--label` per label on gh, `--label a,b`
 * on glab, and the created issue's number travels back on the result so a
 * caller does not have to parse the URL itself.
 *
 * `repoRoot` is the project the filing belongs to: it is where the kept spec and
 * its claim marker are written (under the same git-excluded kept-artefact tree as
 * the dropped-items file), so the path the report names is a path in the tree the
 * operator is holding, not in whatever directory the process happened to start in.
 */
export async function fileIssue(
  repoRoot: string,
  title: string,
  body: string,
  resolveForge: () => Promise<Forge | undefined>,
  opts: FileIssueOpts = {},
  descriptor?: string,
): Promise<FilingResult> {
  if (isStubTitle(title)) return stubTitleFailure(descriptor ?? title);
  const resolved = await resolveForge();
  if (!resolved) {
    trace("plan-driver: no forge resolved — issue filing skipped");
    return { failure: { reason: "forge-unresolved" } };
  }
  // The kept spec is written BEFORE the create, not after it fails. A rerun that
  // finds one files those bytes verbatim with no second investigation, and the
  // bytes it needs are the ones THIS run drafted — a file written only on the
  // failure arm would be written by the very code path whose failure it exists to
  // recover from, and a filing that died before reaching it would keep nothing.
  // What is kept is the FULL drafted text, never the compact description, so the
  // compact transform stays a property of the create and not of the artefact.
  // A filing that SUCCEEDED removes its own file (below): a rerun must find the
  // bytes of a filing that failed, never a stale draft of one that landed. One
  // suffix for everything this filing writes — the claim marker and the kept spec
  // — so two filings in flight cannot land on one another's files. A caller that owns
  // a claim of its own (the kept-spec rerun) passes its suffix in, so the marker it
  // refuses or restores is the marker this filing actually wrote.
  const suffix = opts.claimSuffix ?? planRunSuffix();
  await writeKeptClaim(repoRoot, suffix, { title, at: new Date().toISOString() });
  const kept = await writeKeptSpec(repoRoot, title, body, suffix);
  // The budget is taken ONCE for the whole filing and carried to the retry: the knob
  // is the filing's, not each call's, and a retry that re-read it would measure its
  // candidate against a number the transport never applied to the bytes it replaces.
  const budget = planBodyBytes();
  const bodies = planFiledBodies(body, overflowMarker(), budget);
  if (bodies.body === undefined) {
    // The budget cannot hold a description that is still a contract. Nothing was
    // sent, so this is the operator's own knob at fault: the detail names both
    // numbers and what to do about them. The kept spec is named like every other
    // failure, because the drafted bytes are on disk and are not lost.
    return failureResult(
      {
        reason: "body-too-large",
        detail: `the body budget cannot hold a description that is still a contract (the smallest one this filing can send is ${String(bodies.minimumBytes)} bytes, the budget is ${String(bodies.budgetBytes)}) — nothing was filed (raise ${PLAN_BODY_BYTES_ENV} above ${String(bodies.minimumBytes)} or re-run with the default)`,
      },
      kept,
    );
  }
  // The compact description is assembled from the drafted body's contract parts, and
  // the disclosure the drafter appended after its provenance marker (the compaction
  // note, the NEVER-CLAIM block) is not one of them. `planFiledBodies` carried that
  // tail through the rebuild; if it somehow did not (a body whose marker the wrapper
  // could not pair with an italic line), the note the run already wrote is put back
  // below the marker line — the position the drafter gave it — rather than lost.
  const note = trailingNote(body);
  const filedBody =
    note === "" || bodies.body.includes(note) ? bodies.body : appendAfterMarker(bodies.body, note);

  const first = await tryCreate(resolved, title, filedBody, opts);
  if (first.ok && !first.issue.url) {
    // A create that answered no URL is its own reason, never a generic create
    // error: the caller must not treat it as "the forge refused us" (nothing was
    // refused — an issue may well exist) and must not retry it. The bytes exist
    // nowhere else, so this filing keeps them too.
    return failureResult(
      {
        reason: "empty-url",
        detail: "the forge returned an issue with an empty url field",
      },
      kept,
    );
  }
  if (!first.ok && retryableRefusal(first.refusal)) {
    // One retry, one level of compaction: the refusal says the bytes were the problem,
    // and the compact body is the smallest description this seam files. A second retry
    // would be a guess, and a guess costs a duplicate issue.
    //
    // When the first send was a plain under-budget body, the retry sends the SMALLEST
    // compact description AND owes the full text as the issue's first comment — the two
    // are one filing, not a description that quietly lost its criteria. So the retry's
    // own pair (not the first send's `bodies`) is what the settle reads, and the note it
    // carries is its OWN body's note: the drafter's disclosure is a property of the text
    // being compacted, and re-appending the ORIGINAL body's note here is what made the
    // compact description grow back into the very bytes the proxy had just refused.
    //
    // A first send that was ALREADY a compact pair re-sends THAT pair — one level of
    // compaction is all the criteria offer, and a second would be a guess.
    const retry =
      bodies.overflow === undefined
        ? compactBodies(filedBody, overflowMarker(), budget)
        : { body: bodies.body, overflow: bodies.overflow };
    if (retry.body === undefined) {
      // No level carries a criterion inside the budget the first send was held to, so
      // there is nothing to send: re-sending the refused bytes would be a create that
      // changes nothing and may file a duplicate. The two numbers are the bytes the FIRST
      // SEND MEASURED and the budget in force.
      const sent = utf8Bytes(filedBody);
      return failureResult(
        {
          reason: "body-too-large",
          detail: `the compact retry was refused: no description that is still a contract fits ${String(retry.budgetBytes)} bytes (the first send carried ${String(sent)}) — nothing more was filed (raise ${PLAN_BODY_BYTES_ENV} above ${String(sent)})`,
        },
        kept,
      );
    }
    const second = await tryCreate(resolved, title, fallbackBody(retry), opts);
    return settle(resolved, second, { ...bodies, ...retry }, kept, true);
  }
  if (!first.ok) return failureOf(first.refusal, kept, false);
  const done = await settle(resolved, first, bodies, kept, false);
  // The filing landed: the rerun has nothing to recover, and a file left behind
  // here would file a COMPLETED plan's stale draft to a later run.
  if (done.url !== undefined && kept !== undefined) await discardKeptSpec(kept);
  // The kept path is named on the SUCCESS arm too: the description may be a
  // compaction of these bytes, and a reader of the ticket is owed the file that
  // holds the uncompacted text the operator reviewed.
  return kept === undefined || done.keptSpec !== undefined ? done : { ...done, keptSpec: kept };
}

/** The suffix a retried create adds to a failure's detail. */
function retriedNote(retried: boolean): string {
  return retried ? " (after one compact retry)" : "";
}

/**
 * Report a filing that did not land, naming the kept spec it left behind.
 *
 * The file was written before the create, so a failure at any point — including
 * one that never reached this function — still has bytes on disk. A write that
 * failed is never the failure the operator hears about: the create's own reason
 * is, and the detail says the spec could not be kept.
 */
function failureResult(
  failure: {
    reason: FilingFailure["reason"];
    detail: string;
    issueUrl?: string;
    issueNumber?: number;
  },
  kept: string | undefined,
): FilingResult {
  return {
    ...(kept === undefined ? {} : { keptSpec: kept }),
    failure: {
      ...failure,
      detail: `${failure.detail}; ${keptPointer(kept)}`,
      ...(kept === undefined ? {} : { keptSpecFile: kept }),
    },
  };
}

/** The kept-spec pointer every failed filing's report carries. */
function keptPointer(kept: string | undefined): string {
  return `the drafted spec is kept at ${kept ?? "(not kept — the write failed)"}`;
}

/**
 * The disclosure text a drafter appended AFTER its provenance marker, or "".
 *
 * `plan-driver` appends the compaction note and the NEVER-CLAIM disclosure after
 * `withProvenance` has written the pair, so on the filed body they sit below the marker
 * comment. They are disclosures, not framing: the compaction path must not silently
 * drop them, and moving one above the attribution line would say something the drafter
 * never said about where the disclosure belongs.
 */
function trailingNote(body: string): string {
  // The marker is the wrapper's: the last one outside every fence, never one quoted
  // inside a fence (see `provenanceMarkerAt`). `note` is "" when there is no marker.
  return provenanceWrapper(body).note;
}

/** Put `note` back below the compact description's marker line, where it was drafted. */
function appendAfterMarker(body: string, note: string): string {
  const lines = body.split("\n");
  const markerAt = provenanceMarkerAt(lines);
  if (markerAt < 0) return `${body}\n\n${note}`;
  return [...lines.slice(0, markerAt + 1), "", note, ...lines.slice(markerAt + 1)].join("\n");
}

/**
 * The description a refused create is retried with.
 *
 * `retry` is the pair the retry sends (see the caller), and its `body` is already the
 * compact description with the compaction's own provenance handling done — the note put
 * back is the note that belongs to the text being compacted, never the original body's.
 * When the first send was ALREADY a compact + overflow pair the retry re-sends that
 * pair: one level of compaction is all the criteria offer, and a second would be a guess
 * that costs a duplicate issue. The budget-of-one that used to express "compact this"
 * always refused, so the retry re-sent the refused bytes.
 */
function fallbackBody(retry: { body: string }): string {
  return retry.body;
}

/** The create landed: post the overflow when the body was split, then report. */
async function settle(
  forge: Forge,
  attempt: CreateAttempt,
  bodies: FiledBodiesFits,
  kept: string | undefined,
  retried: boolean,
): Promise<FilingResult> {
  if (!attempt.ok) return failureOf(attempt.refusal, kept, retried);
  const { issue } = attempt;
  if (!issue.url) {
    return failureResult(
      {
        reason: "empty-url",
        detail: `the forge returned an issue with an empty url field${retriedNote(retried)}`,
      },
      kept,
    );
  }
  if (bodies.overflow === undefined) {
    return { url: issue.url, number: issue.number, criteriaMoved: 0 };
  }
  const commentError = await tryComment(forge, issue.number, bodies.overflow);
  if (commentError === undefined) {
    return { url: issue.url, number: issue.number, criteriaMoved: bodies.criteriaMoved };
  }
  // The issue exists and carries the contract; only the full text is missing, and
  // the only complete copy of it left is the file this filing kept before the
  // create. A reader must be able to tell that from "nothing filed", so it is its
  // own outcome, naming the issue and the kept spec rather than a create error.
  trace(`plan-filing: issue ${issue.url} filed, its full-text comment failed (${commentError})`);
  const reported = failureResult(
    {
      reason: "created-comment-failed",
      detail: `the issue was filed as ${issue.url} with its compact description, but the full-text comment could not be posted (${commentError})`,
      issueUrl: issue.url,
      issueNumber: issue.number,
    },
    kept,
  );
  // The issue EXISTS, so the file is not a rerun's source — re-filing would
  // duplicate it. It is still named, because it holds the full text the comment
  // was meant to carry, and a reader with the report and nothing else can post it.
  // The kept path is carried on this arm too: the filing did not discard the file
  // (there is nothing to recover, but there is everything to post), so without this
  // the report would name no path for the one complete copy of the full spec.
  return { ...reported, url: issue.url, number: issue.number, keptSpec: kept };
}

/** The classified create failure, with the kept-spec path it must name. */
async function failureOf(
  refusal: ForgeRefusal,
  kept: string | undefined,
  retried: boolean,
): Promise<FilingResult> {
  const failure = {
    reason: (refusal.kind === "html-refusal" ? "create-refused" : "create-error") as
      | "create-refused"
      | "create-error",
    detail: `${refusalDetailLines(refusal, retried)}${retriedNote(retried)}`,
  };
  trace(`plan-driver: forge issueCreate failed: ${failure.detail}`);
  return failureResult(failure, kept);
}

/**
 * Resolve the forge adapter for the plan driver's filing step
 * (#612 S4 task-b) through the driver's one guarded detection, so /plan
 * files against the same forge a /work cycle would post to.
 * `PI_ENSEMBLE_FORGE=none` or an unresolvable repo returns `undefined` and
 * `fileIssue` reports `forge-unresolved`.
 *
 * #1377: no `labels` parameter. Labels are arguments to the create call, not
 * properties of the adapter, so a filing that resolved its forge once and then
 * filed under labels the gate never saw is not representable.
 */
export async function planForgeFor(repoRoot: string): Promise<Forge | undefined> {
  return resolveCycleForge(repoRoot, { traceLabel: "plan-filing" });
}

/**
 * The forge-resolution seam, injectable so the smoke test can drive the
 * filing step with a stubbed forge (the `setPlanDispatch`-style DI the
 * driver's dispatch seam already uses — ESM namespaces are not mutable in
 * Bun, so the seam is a module-level setter).
 */
let _forgeResolver: (() => Promise<Forge | undefined>) | null = null;

/** Set a forge resolver stub for the next run (tests). Pass `null` to clear. */
export function setPlanForge(fn: (() => Promise<Forge | undefined>) | null): void {
  _forgeResolver = fn;
}

/** The current forge resolver (for the driver to use). */
export function getPlanForge(): (() => Promise<Forge | undefined>) | null {
  return _forgeResolver;
}
