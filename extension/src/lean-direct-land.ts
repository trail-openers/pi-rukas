/**
 * lean-direct-land — the readings that let a CERTIFIED direct head go on to `ci` and `land` (behind
 * `lean-direct-land-switch.ts`). The certificate (`lean-direct-certificate.ts`) is the one judge of the
 * head's own quality; these functions only ask it, and name its causes when it withholds. Permission
 * (merge grant, merge author, gate files) stays with `land`.
 *
 * `review` decides the route from its outcome (`landableReviewHead`); `land` and `ci` take
 * their head from `landableHead`, the direct head (or an adoption's seeded head, #2929 — the same
 * readers, the same certificate and CI rules, never a certificate an adoption could assert);
 * `landReviewRefusal` (lean-land-review.ts) asks `directLandRefusal` for it.
 */
import { isFullCommitSha } from "./commit-sha.ts";
import { leanDirectLandEnabled } from "./lean-direct-land-switch.ts";
import {
  directReviewSkipLandingProblem,
  directReviewSwitchedOffProblem,
} from "./lean-direct-proof-review-switch.ts";
import { directReviewSkipArm, isAdoptedRun, isDirectOnlyRun } from "./lean-direct-review-switch.ts";
import type { Outcome, Step } from "./lean/state.ts";
import { newestDecided } from "./lean/state.ts";

/** The head a clean certificate on a completed `review` covers, or `undefined` for any other outcome. */
export function certifiedHead(outcome: Outcome | undefined): string | undefined {
  const cert = outcome?.kind === "done" ? outcome.directCertificate : undefined;
  return cert !== undefined &&
    outcome?.directReviewSwitchedOff === undefined &&
    cert.review?.switchedOff === false &&
    Array.isArray(cert.causes) &&
    cert.causes.length === 0 &&
    cert.head !== null
    ? cert.head
    : undefined;
}

/** Whether the review was switched off rather than judged by a reviewer. */
export function reviewSkipped(outcome: Outcome | undefined): boolean {
  return directReviewSkipArm(outcome) !== undefined;
}

/** The head of a skipped review whose explicit landing opt-ins and recorded decision may use it.
 * This is pure certificate coverage; review and landing callers check the current merge grant. */
function skippedReviewCertificateHead(outcome: Outcome | undefined): string | undefined {
  if (outcome?.kind !== "done") return undefined;
  const arm = outcome.directReviewSwitchedOff;
  if (arm === undefined || directReviewSwitchedOffProblem(arm) !== undefined) return undefined;
  if (
    outcome.directReviewSkipLanding === undefined ||
    directReviewSkipLandingProblem(outcome.directReviewSkipLanding) !== undefined
  )
    return undefined;
  const cert = outcome.directCertificate;
  if (
    cert?.review?.switchedOff !== true ||
    cert.review.complete !== true ||
    !Array.isArray(cert.causes) ||
    cert.causes.length !== 1 ||
    cert.causes[0] !== "review-switched-off" ||
    cert.head === null
  )
    return undefined;
  return cert.head;
}

/** The head covered by a review certificate, without consulting the landing environment. */
export function reviewCertificateHead(outcome: Outcome | undefined): string | undefined {
  return certifiedHead(outcome) ?? skippedReviewCertificateHead(outcome);
}

/** The head a review may send through the explicit direct-landing route. */
export function landableReviewHead(outcome: Outcome | undefined): string | undefined {
  return (
    certifiedHead(outcome) ??
    (leanDirectLandEnabled() ? skippedReviewCertificateHead(outcome) : undefined)
  );
}

/** The newest attempt of a state, including one that started and never decided. */
function newestAttempt(steps: readonly Step[], state: Step["state"]): Step | undefined {
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (step?.state === state) return step;
  }
  return undefined;
}

/** Whether the newest CI attempt has answered, and is green when CI is required. */
function ciCleared(steps: readonly Step[], requireCi: boolean): boolean {
  const ci = newestAttempt(steps, "ci");
  return requireCi
    ? ci?.outcome?.kind === "green"
    : ci === undefined || ci.outcome?.kind === "green";
}

/**
 * Did this run's own gate clear exactly `head`? A clean review certificate answers for that head;
 * the direct gate's green is telemetry, not a completed certificate. A newest CI attempt that did
 * not decide rejects the claim. The handback asks for a green CI as well: PR readiness may be
 * reported before CI, but a shipped head is verified only after that gate has answered. The
 * certificate reader does not consult the landing environment; a skipped arm also needs the run's
 * current recorded merge decision before it can read ready.
 */
export function gateClearedHead(
  steps: readonly Step[],
  head: string | undefined,
  requireCi = false,
  callerMerge?: "allowed" | "never",
): boolean {
  if (head === undefined || !ciCleared(steps, requireCi)) return false;
  const review = newestAttempt(steps, "review")?.outcome;
  if (reviewSkipped(review) && callerMerge !== "allowed") return false;
  return reviewCertificateHead(review) === head;
}

/** A proof-reviewed head only: a skipped certificate identifies a head but never verifies it. */
export function gateVerifiedHead(
  steps: readonly Step[],
  head: string | undefined,
  requireCi = false,
): boolean {
  if (head === undefined || !ciCleared(steps, requireCi)) return false;
  return certifiedHead(newestAttempt(steps, "review")?.outcome) === head;
}

/** The head a run lands: the direct head, or an adoption's seeded head — with direct landing on, and only
 * for a run the proof review covers (a delivered direct head, or an adopted one: `isAdoptedRun`). */
export function landableHead(steps: readonly Step[]): string | undefined {
  if (!leanDirectLandEnabled() || !(isDirectOnlyRun([...steps]) || isAdoptedRun([...steps])))
    return undefined;
  const direct =
    newestDecided([...steps], "direct")?.outcome?.directHead ??
    newestDecided([...steps], "ready")?.outcome?.adoptedHead;
  return typeof direct === "string" && isFullCommitSha(direct) ? direct : undefined;
}

/** Why a direct head may not land, naming the cause, or `undefined` when its certificate is clean for `head`. */
export function directLandRefusal(steps: readonly Step[], head: string): string | undefined {
  const oc = newestDecided([...steps], "review")?.outcome;
  if (oc === undefined) return "the direct head was never reviewed";
  if (oc.kind !== "done")
    return `the review ended ${oc.kind}, so the direct head was not certified`;
  if (reviewSkipped(oc)) {
    const skippedHead = landableReviewHead(oc);
    if (skippedHead !== undefined) {
      if (skippedHead !== head)
        return `the certificate covers ${String(skippedHead).slice(0, 12)}, not ${head.slice(0, 12)}`;
      return undefined;
    }
    return "the direct head's proof review was switched off";
  }
  const cert = oc.directCertificate;
  if (cert === undefined) return "the review recorded no certificate for the direct head";
  if (!Array.isArray(cert.causes) || cert.review?.switchedOff !== false)
    return "the review recorded no readable certificate";
  if (cert.causes.length > 0)
    return `the direct head's certificate withholds it: ${cert.causes.join(", ")}`;
  if (cert.head !== head)
    return `the certificate covers ${String(cert.head).slice(0, 12)}, not ${head.slice(0, 12)}`;
  return undefined;
}

/** Has a direct or adopted run earned the merge: a clean certificate for its head, and CI green. */
export function directLandEarned(steps: readonly Step[]): boolean {
  if (!leanDirectLandEnabled() || !(isDirectOnlyRun([...steps]) || isAdoptedRun([...steps])))
    return false;
  const head = landableHead(steps);
  if (head === undefined || directLandRefusal([...steps], head) !== undefined) return false;
  return newestDecided([...steps], "ci")?.outcome?.kind === "green";
}
