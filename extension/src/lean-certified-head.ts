/**
 * lean-certified-head — the ONE rule that says which commit one of this run's own gates certified,
 * and which refusal to hand a step when none did.
 *
 * `review`'s acceptance table, its entry guard and `publish`'s push all read one fact — "a gate of
 * this run looked at THESE bytes and said green, about this commit" — and three readers of one rule
 * is three chances to disagree, so the rule and both refusals live here and every caller quotes them.
 *
 * The one gate that earns it is the direct attempt's own gate (`directVerify` on the `direct` step). It
 * judges the head it delivered over an EMPTY frozen contract, so its green discloses what the legs saw
 * rather than certifying a tree, and it counts only when that head IS the head the caller is acting on.
 * It runs behind `lean-direct-certify-switch.ts`; off, nothing certifies.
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

/** Why no gate certified a head: the run's gate never came back green about it. */
export type NoCertification = "none";

/** The certification: the commit a gate came back green about, the `command` maps it recorded beside
 * that verdict. An unrun `command` criterion DRAFTS the
 * PR on either provenance; it never refuses the push (a refusal there kept a finished head local). */
export type Certification = CommandRecord & {
  head: string;
  /** The gate's own words, when it left any. */
  reason?: string;
  /** The head only when a passing test roster backs the green verdict. */
  testGateGreenAt?: string;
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
  // A gate that names a different head is not evidence about the direct head. Older
  // records without a head remain readable, but cannot supply a test-gate claim below.
  if (record.verifiedHead !== undefined && record.verifiedHead !== head) return undefined;
  const testGateGreenAt = testGateHead(record, head);
  return {
    head,
    ...(testGateGreenAt === undefined ? {} : { testGateGreenAt }),
    ...reasonOf(record.reason),
    ...commandsOf(record),
  };
}

/** The head a green test gate actually established, or no claim at all.
 * A verdict alone is not enough: the gate must name this head, have a non-empty
 * roster with a passing test, and not have been cut before every leg ran.
 */
export function testGateHead(
  record: DirectVerifyRecord | undefined,
  head: string,
): string | undefined {
  if (
    record?.verdict !== "green" ||
    record.verifiedHead !== head ||
    record.wallCut === true ||
    record.roster === undefined ||
    record.roster.total < 1 ||
    directVerdictOf(record) !== "green"
  )
    return undefined;
  return head;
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
  const direct = newestDecided(steps, "direct");
  const certified = leanDirectCertifyEnabled()
    ? directCertification(direct?.outcome?.directVerify, direct?.outcome?.directHead)
    : undefined;
  if (certified !== undefined && certified.head === head) return certified;
  return { absent: "none" };
}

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
  return gate !== undefined && "head" in gate ? directGreenAt(gate.head) : undefined;
}

/** Head clips to the 12 every lean reason line prints. */
const HEAD_CLIP = 12;

/**
 * The two refusals, word for word the sentences `review` has always thrown — so the rule can move and
 * the operator-facing text cannot drift. Both name the shas so the reader knows which move to look at.
 */
export const noGateCertified = (printedBranch: string, onOrigin: string): string =>
  `no decided green verify of this run named a verified head, and origin/${printedBranch} holds ${onOrigin.slice(0, HEAD_CLIP)} — the review cannot print results at a head no gate certified`;
