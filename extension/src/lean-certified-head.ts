/**
 * lean-certified-head — the ONE rule that says which commit one of this run's own gates certified,
 * and which refusal to hand a step when none did.
 *
 * `review`'s acceptance table, its entry guard and `publish`'s push all read one fact — "a gate of
 * this run looked at THESE bytes and said green, about this commit" — and three readers of one rule
 * is three chances to disagree, so the rule and both refusals live here and every caller quotes them.
 *
 * Two gates earn it, differently. The ordinary `verify`: its NEWEST decided row must be `green` and
 * name a full commit — a red, or an undecided write-ahead (the engine's replay marker), says nothing
 * about any head, and an older green does not survive a newer red over it. The direct attempt's own
 * gate (`directVerify` on the `direct` step) judges the head it delivered over an EMPTY frozen
 * contract, so its green discloses what the legs saw rather than certifying a tree: which is why
 * `verifiedHead` stays `verify`'s alone (`lean-direct-fields.ts`) and the head read here is the step's
 * own `directHead`, and why it counts only when that head IS the head the caller is acting on. It
 * runs behind `lean-direct-certify-switch.ts`; off, only `verify` certifies, as before the direct mode.
 * Nothing else certifies — `ci`'s green rides a head `verify` already named.
 */
import { isFullCommitSha } from "./commit-sha.ts";
import { leanDirectCertifyEnabled } from "./lean-direct-certify-switch.ts";
import type { DirectVerifyRecord } from "./lean-direct-fields.ts";
import { directVerdictOf } from "./lean-roster-no-pass.ts";
import type { Step } from "./lean/state.ts";
import { newestDecided } from "./lean/state.ts";

/** What a gate recorded about the spec's `command` criteria, by criterion id — the two maps the
 * acceptance table and `publish`'s PR body tabulate. */
export interface CommandRecord {
  /** The ids the gate EXECUTED and that exited 0. */
  commandCriteria?: Record<string, string>;
  /** Why each `command` criterion did not run. */
  commandNotRunnable?: Record<string, string>;
}

/** Why no gate certified a head — the two absences an operator must not confuse: a gate that ran and
 * FAILED the head, and a run that never ran one. */
export type NoCertification = "red" | "none";

/** The certification: the commit a gate came back green about, the `command` maps it recorded beside
 * that verdict, and `certifier` to tell the provenances apart. An unrun `command` criterion DRAFTS the
 * PR on either provenance; it never refuses the push (a refusal there kept a finished head local). */
export type Certification = CommandRecord & {
  head: string;
  certifier: "verify" | "direct";
  /** The gate's own words, when it left any. */
  reason?: string;
};

/** The `command` maps of a record, omitting the ones it kept none of. */
function commandsOf(
  record: Pick<CommandRecord, "commandCriteria" | "commandNotRunnable"> | undefined,
): CommandRecord {
  return {
    ...(record?.commandCriteria === undefined ? {} : { commandCriteria: record.commandCriteria }),
    ...(record?.commandNotRunnable === undefined
      ? {}
      : { commandNotRunnable: record.commandNotRunnable }),
  };
}

/** A reason the record left blank is no reason; everything else travels verbatim. */
function reasonOf(reason: string | undefined): { reason?: string } {
  return reason === undefined || reason.trim() === "" ? {} : { reason };
}

/**
 * The direct attempt's green of `head`, or `undefined` — the same absence a gate that never ran
 * leaves: no record, a `red`, an `unknown`, or a green naming no commit.
 *
 * `head` is the direct ROW's own `directHead`, not `verifiedHead`: that field is `verify`'s alone
 * (`state-outcome.ts` refuses it on any other step) precisely so a direct green cannot be read as the
 * ordinary gate's certificate.
 */
function directCertification(
  record: DirectVerifyRecord | undefined,
  head: string | undefined,
): Certification | undefined {
  // A record written before the gate refused it: a green no passing test stands behind is none.
  if (record === undefined || directVerdictOf(record) !== "green") return undefined;
  if (typeof head !== "string" || !isFullCommitSha(head)) return undefined;
  return { head, certifier: "direct", ...reasonOf(record.reason), ...commandsOf(record) };
}

/**
 * The certification, or why there is none. `head` is the commit the caller is about to act on — the
 * one `publish` is pushing, or the one `review` resolved from origin. A `verify` green names its own
 * head and certifies it whatever the caller thinks; the direct arm discloses ONE commit, so it
 * certifies only the head the caller names, read off the newest decided `direct` row.
 */
export function certification(
  steps: Step[],
  head: string,
): Certification | { absent: NoCertification } {
  const verify = newestDecided(steps, "verify");
  const verifyHead = verify?.outcome?.verifiedHead;
  if (
    verify !== undefined &&
    verify.outcome?.kind === "green" &&
    typeof verifyHead === "string" &&
    isFullCommitSha(verifyHead)
  )
    return {
      head: verifyHead,
      certifier: "verify",
      ...reasonOf(verify.outcome.reason),
      ...commandsOf(verify.outcome),
    };
  const direct = newestDecided(steps, "direct");
  const certified = leanDirectCertifyEnabled()
    ? directCertification(direct?.outcome?.directVerify, direct?.outcome?.directHead)
    : undefined;
  if (certified !== undefined && certified.head === head) return certified;
  return { absent: verify?.outcome?.kind === "red" ? "red" : "none" };
}

/** What every executed row reads when no gate certified a head. "pass" with no head attached is the
 * one word the acceptance table exists to license, and the review step's entry guard refuses such a
 * log before pass 1; the renderer still refuses to print it, so no caller hands a seat an unanchored
 * `pass`. Exported so the suites pin this wording rather than a copy of it. */
export const NO_GREEN_VERIFY_CELL =
  "could-not-run — no decided green verify of this run covers a head";

/** The anchors a seat reads when no certification names a head — three facts, and the direct route
 * never borrows the no-gate sentence: a `verify` that ran and FAILED, no gate at all, and the direct
 * attempt's own gate, which looked at these bytes and named one. */
export const RED_VERIFY_ANCHOR =
  "Verified head: none — the newest decided `verify` of this run came back RED, so no green gate covers these rows.";
export const NO_GATE_ANCHOR =
  "Verified head: none — no decided green `verify` step of this run named one.";
export const DIRECT_VERIFY_ANCHOR =
  "Verified head: none — no `verify` step judged this run, and its direct gate has no green for this head.";

/**
 * The one sentence about a head only the direct gate came back green at. A direct green is not a verified
 * head, so every surface that mentions it (the acceptance table, the PR body, the handback) quotes this.
 */
export const directGreenAt = (head: string): string =>
  `no \`verify\` step judged this head; direct gate green at \`${head.slice(0, HEAD_CLIP)}\``;

/** {@link directGreenAt} for the head the newest direct step delivered, or `undefined` without a green. */
export function directGreenOf(steps: Step[]): string | undefined {
  const head = newestDecided(steps, "direct")?.outcome?.directHead;
  const gate = typeof head === "string" ? certification(steps, head) : undefined;
  return gate !== undefined && "head" in gate && gate.certifier === "direct"
    ? directGreenAt(gate.head)
    : undefined;
}

/** Head clips to the 12 every lean reason line prints. */
const HEAD_CLIP = 12;

/**
 * The two refusals, word for word the sentences `review` has always thrown — so the rule can move and
 * the operator-facing text cannot drift. Both name the shas so the reader knows which move to look at.
 */
export const noGateCertified = (printedBranch: string, onOrigin: string): string =>
  `no decided green verify of this run named a verified head, and origin/${printedBranch} holds ${onOrigin.slice(0, HEAD_CLIP)} — the review cannot print results at a head no gate certified`;

export const movedHead = (
  certified: string,
  printedBranch: string,
  onOrigin: string,
  resolved: string,
): string =>
  `the branch moved since the gate certified it: the newest green verify covers ${certified.slice(0, HEAD_CLIP)} but origin/${printedBranch} holds ${onOrigin.slice(0, HEAD_CLIP)} and the step resolved ${resolved} — those bytes have never been verified, and reviewing them is not verifying them`;
