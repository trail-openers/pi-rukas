/**
 * lean-direct-certificate-read — gathers the facts of the shadow certificate (`lean-direct-certificate.ts`,
 * #2676) around the `review` step of a direct-only run, and puts the certificate on its outcome.
 *
 * Everything comes from values the run already holds: the `direct` and `publish` steps' records and what
 * the proof review left in {@link ProofFacts}. The only reads of its own are two local git ones, the
 * worktree's HEAD and the paths the range touches. No network, no forge, no child. A read that fails is
 * a fact nobody has; a gathering that fails leaves the outcome as it was, without a certificate. A
 * review that THROWS has none either, as a run killed inside it has none.
 */
import {
  type CertificateFacts,
  type DirectCertificate,
  boundedPaths,
  certify,
} from "./lean-direct-certificate.ts";
import { leanDirectCertifyEnabled } from "./lean-direct-certify-switch.ts";
import {
  type DirectVerifyRecord,
  buildDirectVerify,
  directVerifyProblem,
  isDirectHead,
} from "./lean-direct-fields.ts";
import { leanDirectLandEnabled } from "./lean-direct-land-switch.ts";
import { certifiedHead } from "./lean-direct-land.ts";
import { type ProofFixFacts, blockingOf, isBlockingSeverity } from "./lean-direct-proof-fix.ts";
import type { ProofFinding, ProofVerdict } from "./lean-direct-proof-review-checks.ts";
import { directProofReview } from "./lean-direct-proof-review.ts";
import { isDirectOnlyRun, leanDirectReviewEnabled } from "./lean-direct-review-switch.ts";
import type { HandlerCtx } from "./lean/engine.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { ReviewInfraError } from "./lean/review-errors.ts";
import { specFor } from "./lean/spec-for.ts";
import { gitQuiet } from "./lean/specify-reset.ts";
import { specifyBranch, specifyWorktreePath } from "./lean/specify-tree.ts";
import { type Outcome, newestDecided } from "./lean/state.ts";
import { trace } from "./trace.ts";
import { isDoctrineProsePath, isProtectedPath } from "./work-driver-doctrine.ts";

/** What the proof review leaves behind as it goes; a field it never reached is absent. */
export interface ProofFacts {
  head?: string;
  issueBody?: string;
  autoMerge?: boolean;
  /** Origin's head of the run's branch before the reviewer ran, which no later snapshot saw move. */
  origin?: string;
  refMoved?: true;
  judged?: readonly { finding: ProofFinding; verdict: ProofVerdict }[];
  fix?: ProofFixFacts;
  /** The review read every finding to its end. */
  complete?: true;
}

/** The paths that decide what a later run is checked by: the run's protected set, and these. */
const isGateFile = (rel: string): boolean =>
  isProtectedPath(rel) || isDoctrineProsePath(rel) || /(^|\/)\.gitmodules$/i.test(rel);

const shaOrNull = (v: unknown): string | null => (isDirectHead(v) ? v : null);

/**
 * A gate's in-memory record as a save and a load would give it back, so a certificate made in the run is
 * the one made from the run's file. What the loader refuses is `"unreadable"`, and none of it is carried.
 */
function recordOf(raw: unknown): DirectVerifyRecord | "unreadable" | undefined {
  if (raw === undefined) return undefined;
  const saved: unknown = JSON.parse(JSON.stringify(raw));
  return directVerifyProblem(saved) === undefined ? buildDirectVerify(saved) : "unreadable";
}

/**
 * The `review` step: the proof review of a direct-only run, which carries the shadow certificate. The
 * six-lens review that once ran on every other run is retired, so a run the proof review does not
 * cover has no review to run; it is refused here, named, rather than reviewed some other way.
 */
export async function certifiedReview(ctx: HandlerCtx, deps: ReviewDeps): Promise<Outcome> {
  const facts: ProofFacts = {};
  const proof = await directProofReview(ctx, deps, facts);
  if (proof === undefined) {
    if (leanDirectReviewEnabled() || !isDirectOnlyRun(ctx.steps))
      throw new ReviewInfraError(
        "the proof review did not run: the run is not direct-only, or PI_ENSEMBLE_LEAN_DIRECT_REVIEW=0",
      );
    // The switch is off on a direct-only run: the head is delivered unreviewed, and the certificate
    // records that the review was switched off rather than the review being refused.
    const reason = "direct proof review switched off: the head is delivered unreviewed";
    try {
      return {
        kind: "done",
        reason,
        directCertificate: await gatherCertificate(ctx, deps, facts, true),
      };
    } catch (err) {
      trace(`lean/direct: no shadow certificate (${String((err as Error)?.message ?? err)})`);
      return { kind: "done", reason };
    }
  }
  let directCertificate: DirectCertificate;
  try {
    directCertificate = await gatherCertificate(ctx, deps, facts, false);
  } catch (err) {
    trace(`lean/direct: no shadow certificate (${String((err as Error)?.message ?? err)})`);
    return proof;
  }
  const out: Outcome = { ...proof, directCertificate };
  // A clean certificate is what puts the PR up for merge, so it is marked ready here, before `ci` runs.
  if (leanDirectLandEnabled() && certifiedHead(out) !== undefined) await markReady(ctx, deps);
  return out;
}

/** Marks the run's PR ready. A refusal is named and hands the run back: a PR `ci` ran over stays a draft. */
async function markReady(ctx: HandlerCtx, deps: ReviewDeps): Promise<void> {
  const branch = specifyBranch(ctx.run.branch, ctx.issue);
  if (deps.readyPr === undefined)
    throw new ReviewInfraError("the direct head is certified, but no seam marks the PR ready", []);
  try {
    await deps.readyPr(ctx.repoRoot, branch);
  } catch (err) {
    throw new ReviewInfraError(
      `could not mark the certified direct head's PR ready: ${(err as Error)?.message ?? String(err)}`,
      [],
    );
  }
}

/** The certificate from the run's records and `facts`; `switchedOff`: the proof review did not run. */
export async function gatherCertificate(
  ctx: HandlerCtx,
  deps: ReviewDeps,
  facts: ProofFacts,
  switchedOff: boolean,
): Promise<DirectCertificate> {
  const { repoRoot, issue } = ctx;
  const direct = newestDecided(ctx.steps, "direct")?.outcome;
  const { fix, judged = [] } = facts;
  const head = shaOrNull(fix?.head ?? facts.head);
  // The direct record is about the direct head alone. Once an accepted round moved the head, only the
  // loop's own reading is about these bytes, and without one there is none.
  const moved = fix !== undefined && fix.head !== facts.head;
  const read = recordOf(moved ? fix.gate : direct?.directVerify);
  const gate = read === "unreadable" ? undefined : read;
  const git = (cwd: string, argv: string[]) => gitQuiet(deps.exec, cwd, argv);
  const worktree = await git(specifyWorktreePath(repoRoot, issue), ["rev-parse", "HEAD"]);
  const range = ["diff", "--name-only", "--no-renames", "-z", ctx.run.baseSha, head ?? ""];
  const touched = head === null ? undefined : await git(repoRoot, range);
  const severe = judged.filter((j) => isBlockingSeverity(j.finding));
  const blocking = fix?.remaining ?? blockingOf(judged).length;
  return certify({
    head,
    gate: {
      from: moved ? "fix-loop" : "direct",
      head: shaOrNull(gate?.verifiedHead),
      verdict: read === "unreadable" ? read : (gate?.verdict ?? "absent"),
      cut: gate?.wallCut === true || fix?.gate?.cut === true,
      certifySwitchedOff: !leanDirectCertifyEnabled(),
      legSeconds: gate?.legSeconds ?? null,
      roster: gate?.roster ?? null,
    },
    criteria: criteriaOf(ctx, facts.issueBody, gate),
    review: {
      switchedOff,
      complete: facts.complete === true,
      refMoved: facts.refMoved === true,
      blocking,
      unfixed: fix?.unfixed ?? 0,
      disputed: fix?.disputed ?? 0,
      unproven: severe.filter((j) => !j.verdict.proven || j.verdict.regression === undefined)
        .length,
      refused: judged.filter((j) => j.verdict.refused === true).length,
      witnesses: fix?.witnesses ?? null,
    },
    autoMerge: facts.autoMerge ?? null,
    authorAllowed: null,
    gateFiles:
      touched === undefined ? null : boundedPaths(touched.stdout.split("\0").filter(isGateFile)),
    shas: {
      direct: shaOrNull(direct?.directHead),
      gate: shaOrNull(gate?.verifiedHead),
      reviewed: shaOrNull(facts.head),
      published: shaOrNull(newestDecided(ctx.steps, "publish")?.outcome?.publishedHead),
      origin: shaOrNull(fix?.origin ?? facts.origin),
      worktree: shaOrNull(worktree?.stdout.trim()),
      pr: null,
    },
  });
}

/** The spec's criteria against the gate's two maps. */
function criteriaOf(
  ctx: HandlerCtx,
  issueBody: string | undefined,
  gate: DirectVerifyRecord | undefined,
): CertificateFacts["criteria"] {
  const read = issueBody === undefined ? undefined : specFor(issueBody, ctx.run);
  if (read === undefined || !read.ok) return null;
  const of = (kind: string) => read.spec.criteria.filter((c) => c.verify === kind);
  return {
    commands: Object.fromEntries(
      of("command").map(({ id }) => [
        id,
        gate?.commandCriteria?.[id] !== undefined
          ? "passed"
          : gate?.commandNotRunnable?.[id] !== undefined
            ? "not-run"
            : "unrecorded",
      ]),
    ),
    manual: of("manual").length,
    test: of("test").length,
  };
}
