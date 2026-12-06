import { leanDirectLandEnabled } from "./lean-direct-land-switch.ts";
/**
 * lean-direct-land — the readings that let a CERTIFIED direct head go on to `ci` and `land` (behind
 * `lean-direct-land-switch.ts`). The certificate (`lean-direct-certificate.ts`) is the one judge of the
 * head's own quality; these functions only ask it, and name its causes when it withholds. Permission
 * (merge grant, merge author, gate files) stays with `land`.
 *
 * `review` decides the route from the certificate on its outcome (`certifiedHead`); `land` and `ci` take
 * their head from `landableHead`, which is the verified head an ordinary run has or the direct head of a
 * direct-only run; `landReviewRefusal` (lean-land-review.ts) asks `directLandRefusal` for a direct head.
 */
import { isDirectOnlyRun } from "./lean-direct-review-switch.ts";
import type { Outcome, Step } from "./lean/state.ts";
import { newestDecided, newestVerifiedHead } from "./lean/state.ts";

/** The head a clean certificate on a completed `review` covers, or `undefined` for any other outcome. */
export function certifiedHead(outcome: Outcome | undefined): string | undefined {
  const cert = outcome?.kind === "done" ? outcome.directCertificate : undefined;
  return cert !== undefined && cert.causes.length === 0 && cert.head !== null
    ? cert.head
    : undefined;
}

/** The head a run lands: its verified head, or on a direct-only run with the switch on, the direct head. */
export function landableHead(steps: readonly Step[]): string | undefined {
  const verified = newestVerifiedHead([...steps]);
  if (verified !== undefined || !leanDirectLandEnabled() || !isDirectOnlyRun(steps))
    return verified;
  const direct = newestDecided([...steps], "direct")?.outcome?.directHead;
  return typeof direct === "string" ? direct : undefined;
}

/** The causes the newest completed review's certificate withholds, or `undefined` when none does. */
export function certificateWithholds(steps: readonly Step[]): string | undefined {
  const oc = newestDecided([...steps], "review")?.outcome;
  const causes = oc?.directCertificate?.causes ?? [];
  return causes.length === 0 ? undefined : causes.join(", ");
}

/** Why a direct head may not land, naming the cause, or `undefined` when its certificate is clean for `head`. */
export function directLandRefusal(steps: readonly Step[], head: string): string | undefined {
  const oc = newestDecided([...steps], "review")?.outcome;
  if (oc === undefined) return "the direct head was never reviewed";
  if (oc.kind !== "done")
    return `the review ended ${oc.kind}, so the direct head was not certified`;
  const cert = oc.directCertificate;
  if (cert === undefined) return "the review recorded no certificate for the direct head";
  if (cert.causes.length > 0)
    return `the direct head's certificate withholds it: ${cert.causes.join(", ")}`;
  if (cert.head !== head)
    return `the certificate covers ${String(cert.head).slice(0, 12)}, not ${head.slice(0, 12)}`;
  return undefined;
}

/** Has a direct-only run earned the merge: a clean certificate for its direct head, and CI green. */
export function directLandEarned(steps: readonly Step[]): boolean {
  if (!leanDirectLandEnabled() || !isDirectOnlyRun(steps)) return false;
  const head = landableHead(steps);
  if (head === undefined || directLandRefusal([...steps], head) !== undefined) return false;
  return newestDecided([...steps], "ci")?.outcome?.kind === "green";
}
