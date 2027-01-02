/**
 * lean-direct-certificate — the certificate of a direct head (#2676): is the head's OWN quality evidence
 * clean (gate, proof review, criteria, head identity), and if not, every reason why. The merge grant is
 * land's alone (lean-land-grant.ts) and is not here. The merge author and gate files are judged by land
 * too, and are also withheld here: the certificate's gate-file predicate (`isGateFile`) is wider than
 * land's hold, so this is the guard that covers `.gitmodules` at any depth and doctrine prose below root.
 * `review` reads it to route, `land` to merge (lean-direct-land.ts).
 *
 * `certify` is the whole rule, over structured facts only (`lean-direct-certificate-read.ts` gathers
 * them), never over a reason's text. A fact nobody could read withholds, like a bad one, with two
 * exceptions this route has no read for: the PR's head and its author, recorded as `null`. The
 * project's CI is the certificate's other half and runs after `review`, so it is not in the record.
 *
 * One kind of finding withholds: a HIGH or CRITICAL whose check, run by the driver, fails at the head and
 * passes at the base. Every other finding, the ticket review's included, is listed in the PR and ships.
 *
 * On load the record is rebuilt from its facts and must come out byte for byte, seal included: a
 * hand-edited record, one written under another rule, and garbage are each DROPPED, which reads as no
 * certificate. Dropped and not refused, because a record nothing reads must not stop a run from
 * resuming. The seal finds an edit; it is a plain digest, not a signature.
 */
import { createHash } from "node:crypto";
import {
  type DirectMoved,
  type DirectRoster,
  type ProofBlocking,
  directRoster,
  isDirectHead,
  isSeconds,
} from "./lean-direct-fields.ts";
import { PROOF_MAX_FINDINGS, proofFindingRowRecord } from "./lean-direct-proof-review-checks.ts";
import type {
  DirectReviewSkipLanding,
  DirectReviewSwitchedOff,
} from "./lean-direct-proof-review-switch.ts";
import type { PrReadBack } from "./lean-pr-read-back.ts";
import { compactPassedNothing } from "./lean-roster-no-pass.ts";
import type { LeanState } from "./lean/state.ts";

/** Raised whenever the rule or the shape changes, so an older record is not read as a newer one's. */
const SCHEMA = 8;

/** Every reason a head gets no certificate, in the order `causes` lists them. */
export const CERTIFICATE_CAUSES = [
  "gate-absent",
  "gate-red",
  "gate-unknown",
  "gate-unreadable",
  "certify-switched-off",
  "gate-cut",
  "gate-not-at-head",
  "roster-missing",
  "roster-no-pass",
  "roster-land-rule",
  "review-switched-off",
  "review-incomplete",
  "ref-moved",
  "finding-remaining",
  "criteria-unread",
  "manual-criterion",
  "command-criterion-not-passed",
  "sha-unread",
  "shas-differ",
  "author-not-allowed",
  "touched-files-unread",
  "touches-gate-file",
] as const;
export type CertificateCause = (typeof CERTIFICATE_CAUSES)[number];

const VERDICTS = ["green", "red", "unknown", "absent", "unreadable"] as const;
const GATES = ["direct", "fix-loop"] as const;
const COMMAND_RESULTS = ["passed", "not-run", "unrecorded"] as const;
/** The seven commits that must be one commit, and the one no step of this route reads. */
const SHAS = ["direct", "gate", "reviewed", "published", "origin", "worktree", "pr"] as const;
const REVIEW_FLAGS = ["switchedOff", "complete", "refMoved"] as const;
const REVIEW_COUNTS = ["blocking", "unproven", "refused"] as const;

/** How many gate-file paths the record names, and how long each may be. */
const PATHS_MAX = 50;
const PATH_MAX_CHARS = 300;

export interface CertificateFacts {
  /** The head the step delivers: the direct head (a head an older proof-fix loop moved to is recorded as it was). */
  head: string | null;
  /**
   * The gate's reading and the commit it was taken at: the `direct` step's record. The first is never
   * evidence about a moved head. `unreadable` is a record the state loader would refuse: nothing else of it is carried.
   * `certifySwitchedOff`: `PI_ENSEMBLE_LEAN_DIRECT_CERTIFY` was `0`, so no direct green certifies a head.
   */
  gate: {
    from: (typeof GATES)[number];
    head: string | null;
    verdict: (typeof VERDICTS)[number];
    cut: boolean;
    certifySwitchedOff: boolean;
    legSeconds: Record<string, number> | null;
    roster: DirectRoster | null;
  };
  /** `null`: no readable spec. `commands` is every `command` criterion, `unrecorded` in
   *  neither of the gate's two maps, which is what a failed run leaves; `manual` and `test` are counts. */
  criteria: {
    commands: Record<string, (typeof COMMAND_RESULTS)[number]>;
    manual: number;
    test: number;
  } | null;
  /**
   * `blocking`: HIGH/CRITICAL findings proven at the head and green at the base. `unproven`: HIGH/CRITICAL
   * findings no check proved, the refused ones and the ones whose check passed included. It is a count only.
   * `refused`: checks of any severity the driver would not run. `witnesses`: `null` when nobody was asked.
   */
  review: Record<(typeof REVIEW_FLAGS)[number], boolean> &
    Record<(typeof REVIEW_COUNTS)[number], number> & { witnesses: number | null };
  /** The independent ticket review's completeness on a skipped proof-review certificate. */
  ticketReviewComplete?: boolean;
  autoMerge: boolean | null;
  authorAllowed: boolean | null;
  /** The gate files `base..head` touches; `null` when the range could not be read. */
  gateFiles: string[] | null;
  shas: Record<(typeof SHAS)[number], string | null>;
}

export interface DirectCertificate extends CertificateFacts {
  schema: typeof SCHEMA;
  causes: CertificateCause[];
  /** All seven one commit; `null` when those that were read agree and one was not read. */
  shasEqual: boolean | null;
  seal: string;
}

/** What only a direct-only run's `review` step records on its outcome. */
export interface DirectReviewFields {
  /** The SHADOW certificate, which no step reads. */
  directCertificate?: DirectCertificate;
  /** The measurement arm that skipped this review, fixed on the step that read the switch. */
  directReviewSwitchedOff?: DirectReviewSwitchedOff;
  /** The separate landing opt-in and recorded operator decision for a skipped head. */
  directReviewSkipLanding?: DirectReviewSkipLanding;
  /** What the forge answered about the PR after this step marked it ready. Absent: not marked, or not read. */
  prReadBack?: PrReadBack;
  /** The head the branch moved to after the direct step. Absent: it did not move. */
  directMoved?: DirectMoved;
  /**
   * #2943 AC4 — the proof review's counts as NUMBERS on the outcome, not only inside the
   * reason string's `findings=N proven=P …` tail. A bench or a host that wants to say "the
   * reviewer spent its whole budget filing nothing" has to parse prose for the counts today,
   * and prose is the one thing the reason line is allowed to reword. The same three numbers
   * the reason line already carries, counted from the same `judged` rows by the same reader
   * (`lean-direct-proof-review.ts`), so the two cannot disagree. `unproven` is the complement
   * of `proven` among the findings the review filed — the ones its checks did not prove,
   * refused and over-cap included.
   */
  findings?: number;
  proven?: number;
  unproven?: number;
  /** The review's blocking findings as structured rows. The hand-back reads these rows rather than
   *  mining the reason's clipped `DISCLOSED:` clause; it neutralises and clips each row when rendering. */
  directFindings?: string[];
  /** #2996: the bound-cut arm's salvaged findings, one `severity claim` row each, already neutralised
   *   and clipped per row by `lean-direct-proof-review-bound-end.ts`. The review kept them but never
   *   judged them, so they are disclosure and nothing else — no cause, no blocking count and no
   *   witness read them. The handback lists them because it cannot read them back out of the reason:
   *   the `KEPT:` clause is clipped as a whole and a claim is free to hold `(`/`)` and `; `. */
  directSalvage?: string[];
  /** What a repair round is asked to fix: proven findings and their checks, or none for a red gate alone. */
  proofBlocking?: ProofBlocking[];
  /** #3425: why the repair this review would have bought could not finish before the deadline, so the
   *  review was the run's last. The handback states it beside the certificate's causes. */
  directNoRepair?: string;
}

function shasEqualOf(shas: CertificateFacts["shas"]): boolean | null {
  const read = SHAS.map((s) => shas[s]).filter((s) => s !== null);
  if (new Set(read).size > 1) return false;
  return read.length === SHAS.length ? true : null;
}

/** The whole rule: each cause and the facts that raise it. */
function holds(f: CertificateFacts): Record<CertificateCause, boolean> {
  const { gate, review, criteria, shas } = f;
  const roster = gate.roster;
  return {
    "gate-absent": gate.verdict === "absent",
    "gate-red": gate.verdict === "red",
    "gate-unknown": gate.verdict === "unknown",
    "gate-unreadable": gate.verdict === "unreadable",
    "certify-switched-off": gate.certifySwitchedOff,
    "gate-cut": gate.cut,
    "gate-not-at-head":
      gate.head !== shas.gate ||
      (gate.head !== null &&
        f.head !== null &&
        (gate.head !== f.head || (gate.from === "direct" && gate.head !== shas.direct))),
    // A green no test stands behind is no green: the same line `land` draws for a `verify`.
    "roster-missing": roster === null || roster.total < 1,
    // Every test it ran failed at head: excused at base or not, none of them judged the head.
    "roster-no-pass": roster !== null && roster.total >= 1 && compactPassedNothing(roster),
    // A weakened test. A test that fails at the base too is not the run's, whatever else it edited.
    "roster-land-rule": roster !== null && roster.baseVersionRed > 0,
    "review-switched-off": review.switchedOff,
    "review-incomplete":
      !review.complete && (!review.switchedOff || f.ticketReviewComplete === false),
    "ref-moved": review.refMoved,
    "finding-remaining": review.blocking > 0,
    "criteria-unread": criteria === null,
    "manual-criterion": criteria !== null && criteria.manual > 0,
    "command-criterion-not-passed":
      criteria !== null && Object.values(criteria.commands).some((r) => r !== "passed"),
    "sha-unread": f.head === null || SHAS.some((s) => s !== "pr" && shas[s] === null),
    "shas-differ": shasEqualOf(shas) === false,
    "author-not-allowed": f.authorAllowed === false,
    "touched-files-unread": f.gateFiles === null,
    "touches-gate-file": f.gateFiles !== null && f.gateFiles.length > 0,
  };
}

/** The certificate of `facts`, or why there is none. */
export function certify(facts: CertificateFacts): DirectCertificate {
  const { ticketReviewComplete, ...rest } = facts;
  const review = facts.review.switchedOff ? { ...facts.review, complete: false } : facts.review;
  const raised = holds({ ...facts, review });
  const causes = CERTIFICATE_CAUSES.filter((c) => raised[c]);
  const body = {
    schema: SCHEMA,
    causes,
    shasEqual: shasEqualOf(facts.shas),
    ...rest,
    review,
    // The optional independent ticket fact has a fixed seal position on every write.
    ...(ticketReviewComplete === undefined ? {} : { ticketReviewComplete }),
  } as const;
  return { ...body, seal: createHash("sha256").update(JSON.stringify(body)).digest("hex") };
}

type Raw = Record<string, unknown>;
const isMap = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const isFlagOrNull = (v: unknown): v is boolean | null => v === null || typeof v === "boolean";
const isShaOrNull = (v: unknown): v is string | null => v === null || isDirectHead(v);

/** The gate-file paths as the record holds them: bounded, so a wide change cannot grow the run record. */
export const boundedPaths = (paths: readonly string[]): string[] =>
  paths.slice(0, PATHS_MAX).map((p) => p.slice(0, PATH_MAX_CHARS));

/** How many keys each part has. Each is checked by name, so one more is a key the rule never wrote. */
const KEYS = { gate: 7, criteria: 3, review: REVIEW_FLAGS.length + REVIEW_COUNTS.length + 1 };
const hasKeys = (v: Raw, n: number): boolean => Object.keys(v).length === n;

/** Is every fact of a loaded record the shape `certify` reads? */
function hasFacts(v: Raw): v is Raw & CertificateFacts {
  const { gate, criteria, review, gateFiles, shas } = v;
  return (
    isShaOrNull(v.head) &&
    (v.ticketReviewComplete === undefined || typeof v.ticketReviewComplete === "boolean") &&
    isMap(gate) &&
    hasKeys(gate, KEYS.gate) &&
    VERDICTS.some((one) => one === gate.verdict) &&
    GATES.some((one) => one === gate.from) &&
    isShaOrNull(gate.head) &&
    typeof gate.cut === "boolean" &&
    typeof gate.certifySwitchedOff === "boolean" &&
    (gate.legSeconds === null || isSeconds(gate.legSeconds)) &&
    (gate.roster === null || directRoster(gate.roster) !== undefined) &&
    (criteria === null ||
      (isMap(criteria) &&
        hasKeys(criteria, KEYS.criteria) &&
        isMap(criteria.commands) &&
        Object.values(criteria.commands).every((r) => COMMAND_RESULTS.some((one) => one === r)) &&
        isCount(criteria.manual) &&
        isCount(criteria.test))) &&
    isMap(review) &&
    hasKeys(review, KEYS.review) &&
    REVIEW_FLAGS.every((k) => typeof review[k] === "boolean") &&
    REVIEW_COUNTS.every((k) => isCount(review[k])) &&
    (review.witnesses === null || isCount(review.witnesses)) &&
    isFlagOrNull(v.autoMerge) &&
    isFlagOrNull(v.authorAllowed) &&
    (gateFiles === null ||
      (Array.isArray(gateFiles) && gateFiles.every((p) => typeof p === "string"))) &&
    isMap(shas) &&
    hasKeys(shas, SHAS.length) &&
    SHAS.every((k) => isShaOrNull(shas[k]))
  );
}

/** A loaded certificate, or `undefined` for anything `certify` would not write from the same facts. */
export function loadedCertificate(value: unknown): DirectCertificate | undefined {
  if (!isMap(value) || !hasFacts(value)) return undefined;
  const {
    head,
    gate,
    criteria,
    review,
    ticketReviewComplete,
    autoMerge,
    authorAllowed,
    gateFiles,
    shas,
  } = value;
  const rebuilt = certify({
    head,
    ...(ticketReviewComplete === undefined ? {} : { ticketReviewComplete }),
    // The rule compares the roster's numbers, so it is given the compact form alone: a list in a
    // number's place compares as nothing failed.
    gate: { ...gate, roster: directRoster(gate.roster) ?? null },
    criteria,
    review,
    autoMerge,
    authorAllowed,
    gateFiles,
    shas,
  });
  return JSON.stringify(rebuilt) === JSON.stringify(value) ? rebuilt : undefined;
}

/** The kinds a `review` step ends on; a certificate on any other kind is dropped like garbage. */
const REVIEW_KINDS: readonly unknown[] = ["done", "error"];

/**
 * #2996 — the bound-cut arm's salvaged findings, rebuilt for the record: only a `review` step that
 * ended `done` may carry them, and each row is bounded to what the salvage module can emit (one
 * neutralised `severity claim` line, so never more than its per-row clip plus a severity). A row
 * that is not a plain string is dropped rather than carried: this text is printed into the handback
 * comment, and the record is untrusted input by the time it is read back.
 */
export function directSalvageField(
  oc: Raw,
  state: LeanState | undefined,
): { directSalvage?: string[] } {
  if (state !== "review" || oc.kind !== "done" || !Array.isArray(oc.directSalvage)) return {};
  const rows = oc.directSalvage
    .filter((r): r is string => typeof r === "string")
    .slice(0, PROOF_MAX_FINDINGS);
  return rows.length === 0 ? {} : { directSalvage: rows.map((r) => r.slice(0, SALVAGE_ROW_MAX)) };
}

/** The longest one row can be — the salvage module's per-row clip with room for a severity word, so
 *  a record cannot smuggle a wider row than the step that wrote it could ever have built. */
const SALVAGE_ROW_MAX = 200;

/** The blocking rows written by the review, rebuilt with review ownership and the same raw-row
 *  canonicalisation as the producer. The renderer applies the shared neutralisation and final clip. */
export function directFindingsField(
  oc: Raw,
  state: LeanState | undefined,
): { directFindings?: string[] } {
  if (state !== "review" || !REVIEW_KINDS.includes(oc.kind) || !Array.isArray(oc.directFindings))
    return {};
  const rows = oc.directFindings.filter((r): r is string => typeof r === "string");
  return rows.length === 0 ? {} : { directFindings: rows.map(proofFindingRowRecord) };
}

/**
 * The outcome field, for the record's rebuilder: the certificate when it stands on a `review` step, else
 * nothing. A copy of a valid one on another step is dropped.
 */
export function directCertificateField(
  oc: Raw,
  state: LeanState | undefined,
): { directCertificate?: DirectCertificate } {
  const held =
    state === "review" && REVIEW_KINDS.includes(oc.kind)
      ? loadedCertificate(oc.directCertificate)
      : undefined;
  return held === undefined ? {} : { directCertificate: held };
}
