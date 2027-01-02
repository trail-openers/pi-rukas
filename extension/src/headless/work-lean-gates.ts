/**
 * headless/work-lean-gates — the gate events a lean run put on its record, projected
 * onto the host's result document (`issues[].gates`).
 *
 * The host reads `pi-rukas-result.json`; `.pi/lean-state/<issue>.json` is the driver's
 * private persistence and carries no stability promise (docs/headless.md). A benchmark
 * or a dashboard that wanted to know WHICH files froze per criterion, what the
 * which tier went red at which criterion, what each review round
 * found, which head the fix wave pushed, and what the handback actually shipped had to
 * parse the private file for it.
 * This module publishes the events on the record that promises them.
 *
 * Three rules, each of which the sibling test file exists to break:
 *
 *   - **read the record, never the prose.** Every value here comes from a typed
 *     `Outcome` field written by the step that observed it. A `reason` line is the
 *     operator's sentence and gets clipped, reworded and folded; a host that branched
 *     on one would branch on wording. Where the record holds no value the field is an
 *     explicit `null` — a host must tell "this run never reached that step" apart from
 *     "the step found nothing", and an omitted key cannot make that distinction.
 *   - **re-check what you print.** The loader judges a state file, but the log this
 *     projection reads is a `Step[]` a finished run never passed through the loader
 *     with. So heads go through `isFullCommitSha` and severities through the
 *     published list again, exactly as `prUrlOf` revalidates a URL.
 *   - **the heads cannot disagree with `prState`.** `handback.head` is the head the step
 *     says it shipped, and `handback.verified` is that head put back through the gate
 *     `prStateOf` asks — `gateClearedPublishedHead` — rather than the step's own
 *     `shippedVerified` printed on its word. So one run cannot tell the host `ready` in
 *     one field and certify an uncertified head in another: a claim the run's newest
 *     `verify` does not back is published `false`, and only a claim the record never
 *     made is `null`. A reader that wants the verdict reads `prState`; a reader that
 *     wants the evidence reads these.
 *
 * The object is additive: the projection builds it separately and the caller attaches it
 * whole, so the document either carries the key or does not.
 */

import { isFullCommitSha } from "../commit-sha.ts";
import { type Outcome, type Step, newestDecided } from "../lean/state.ts";
import { gateClearedPublishedHead, publishedHeadOf } from "./work-lean-pr.ts";

/** How many entries of one list a host may be handed. The record caps its own writes;
 * this is the print cap, and the smaller of the two governs what a host parses.
 *
 * Exported because a list cut at it prints exactly `LIST_MAX` entries, and the only thing
 * telling a host that happened is the sibling count written beside it.
 */
export const LIST_MAX = 16;
/** How long one published string may be. Same bound the projection applies to the
 * handback reason elsewhere: redact first, then clip, so a cut cannot strand a token. */
const TEXT_MAX = 500;

/** A list and its pre-cut count, with the pair's null rule: no record, then `null` for
 * BOTH halves — never a `0` beside a null list, which would be a positive claim that the
 * run held an empty list, a different fact and the wrong one. */
interface Cap<T> {
  items: T[] | null;
  total: number | null;
}

/** A list clipped to the print cap beside its pre-cut count — the whole rule in one place,
 * so no capped field can ship a cut it does not declare. An empty list is the record's
 * null, as it was before the marker: a field that held nothing published nothing. */
function clipped<T>(items: T[] | null): Cap<T> {
  if (items === null || items.length === 0) return { items: null, total: null };
  return { items: items.slice(0, LIST_MAX), total: items.length };
}

/**
 * A gate's verdict and, for a red, the attribution its step recorded.
 *
 * `kind` carries three words and the third is not a judgement of the work: `green` and
 * `red` are the gate's verdicts, and `error` is the engine's record of a gate whose handler
 * threw (`lean/error-outcome.ts`) — the infrastructure died and nothing was judged. A host
 * that read an `error` as a red would blame the work for a harness failure and go re-check a
 * criterion nobody ran, so an error entry publishes null attributions.
 */
export interface GatesRed {
  state: "verify" | "ci";
  /** `green`, `red`, or `error` — an infrastructure throw, which is not a verdict. */
  kind: string;
  tiers: string[] | null;
  /** The full `tiers` count before the print cut; `null` exactly when `tiers` is. A host
   * detects a cut with `tiersTotal > tiers.length`. */
  tiersTotal: number | null;
  criteria: string[] | null;
  /** The full `criteria` count before the print cut; `null` exactly when `criteria` is. */
  criteriaTotal: number | null;
  /** How many project tests the step's roster ran at head; `null` when the step recorded no roster. */
  projectTestsRan: number | null;
  /**
   * The roster's head failures the base did not also fail, print-capped: on a roster red, the tests that
   * turned it red. `null` when the step recorded no roster, or — beside a `projectTestsRan` count — when
   * the record's base list is at its cap and cannot make the comparison.
   */
  newlyFailing: string[] | null;
  /** The full `newlyFailing` count before the print cut; `null` exactly when it is. */
  newlyFailingTotal: number | null;
  /**
   * On a `ci` GREEN that excused a red full tier: the failing names the base commit also printed, the true
   * count, and the base sha. Absent on every other gate, so a host that never reads it sees no new key.
   */
  excused?: { names: string[]; total: number; baseSha: string };
}

/** The review step's account of what it judged, as published. */
export interface GatesReview {
  kind: string;
  /** True when the review was skipped by the measurement-arm switch, not completed. */
  skipped: boolean;
}

/** What the handback shipped, and whether its own gate saw it. */
export interface GatesHandback {
  reason: string | null;
  head: string | null;
  verified: boolean | null;
}

/** `issues[].gates`: the gate events of one lean run. */
export interface GatesResult {
  verify: GatesRed[];
  review: GatesReview | null;
  handback: GatesHandback;
}

/** The newest step of one state by LOG POSITION, decided or not.
 * `newestDecided` would skip a crash mid-step and let an older verdict speak for a
 * gate that died, which is the wrong question for "what did this gate answer". */
function newestStep(steps: Step[], state: Step["state"]): Step | undefined {
  for (let i = steps.length - 1; i >= 0; i--) {
    if (steps[i]?.state === state) return steps[i];
  }
  return undefined;
}

/** Every step of one state, in the order the run walked them. */
function stepsOf(steps: Step[], state: Step["state"]): Step[] {
  return steps.filter((s) => s.state === state);
}

/** A head the record may name: full, hex, and nothing else. */
function headOf(value: unknown): string | null {
  return typeof value === "string" && isFullCommitSha(value) ? value : null;
}

/** A short piece of prose the run wrote, published at the projection's bound. */
function textOf(value: unknown, redact: (s: string) => string): string | null {
  if (typeof value !== "string") return null;
  const text = redact(value).trim();
  if (text === "") return null;
  return text.length > TEXT_MAX ? `${text.slice(0, TEXT_MAX)}…` : text;
}

/**
 * Every `verify` and `ci` verdict the run recorded, in the order it recorded them, each
 * red with the tier that failed and the criteria the failing checks answer for.
 *
 * A list rather than one field because a run genuinely carries more than one red — a
 * first red, a fix round, and a pipeline that then fails — and a host triaging the run
 * needs to see which gate ended it, not only the last one to speak.
 *
 * Every published string here goes through `textOf`, the tier names included. The loader
 * bounds a tier name's LENGTH but says nothing about its CONTENT, and the writer's tier
 * names come off reason lines this step composed — so the projection is the last place a
 * credential-shaped or oversized name can be stopped before a host parses it.
 *
 * The `Total` beside each list counts what survives THAT filter, before the cut, so
 * `Total > length` means one thing here — entries this document cut for LENGTH.
 */
function verifyGates(steps: Step[], redact: (s: string) => string): GatesRed[] {
  const out: GatesRed[] = [];
  for (const state of ["ci"] as const) {
    for (const step of stepsOf(steps, state)) {
      const kind = step.outcome?.kind;
      if (kind === undefined) continue;
      const red = step.outcome?.red;
      const tiers = clipped(
        Array.isArray(red?.tiers)
          ? red.tiers.map((t) => textOf(t, redact)).filter((t): t is string => t !== null)
          : null,
      );
      const criteria = clipped(
        Array.isArray(red?.criteria)
          ? red.criteria.filter((c): c is string => typeof c === "string" && /^AC\d+$/.test(c))
          : null,
      );
      const excused = step.outcome?.preexistingFailures?.full;
      out.push({
        state,
        kind,
        tiers: tiers.items,
        tiersTotal: tiers.total,
        criteria: criteria.items,
        criteriaTotal: criteria.total,
        // No gate records a project roster any more (`state-outcome.ts`), so these read as none.
        projectTestsRan: null,
        newlyFailing: null,
        newlyFailingTotal: null,
        ...(excused === undefined
          ? {}
          : {
              excused: {
                names: excused.names
                  .map((n) => textOf(n, redact))
                  .filter((n): n is string => n !== null),
                total: excused.total,
                baseSha: excused.baseSha,
              },
            }),
      });
    }
  }
  return out;
}

/** What the review step answered, as published: its kind, when it answered at all. */
function reviewGates(steps: Step[]): GatesResult["review"] {
  const oc = newestStep(steps, "review")?.outcome;
  if (oc === undefined) return null;
  const { kind } = oc;
  if (kind !== "done" && kind !== "error") return null;
  return {
    kind,
    skipped:
      kind === "done" &&
      (oc.directReviewSwitchedOff !== undefined ||
        oc.directCertificate?.review?.switchedOff === true),
  };
}

/**
 * What the handback shipped.
 *
 * `head` is the caller's own `prState` input, and `verified` is the step's claim about
 * that head tested against the same gate `prStateOf` stands on, so the two fields answer
 * the same question with the same evidence and cannot drift. `reason` is the step's own
 * line for why the run ended where it did; `handoff.body` is the full report, of which
 * this reason is the headline.
 */
function handbackGates(steps: Step[], redact: (s: string) => string): GatesResult["handback"] {
  const oc: Outcome | undefined = newestDecided(steps, "handback")?.outcome;
  // The handback's OWN record wins where it spoke: `shippedHead`/`shippedVerified` are what
  // this step wrote after its rewind settled, including the case the publish-side reading
  // cannot see, where the rewind moved origin back to the verified head.
  const own = headOf(oc?.shippedHead);
  if (own !== null) {
    // The step's `shippedVerified` is what IT believed about its own rewind, and nothing
    // in the record binds a `true` to a green about the head it names — a log whose every
    // gate went red would otherwise publish `verified: true` beside `prState: "draft"`,
    // two fields telling two stories about one commit and the mergeable one the field a
    // host reads. So the positive claim goes back through the gate `prStateOf` asks; the
    // cautious arms pass through, because a `false` needs no corroborating and a claim the
    // record never made is the projection's null, not the gate's answer.
    const claimed = typeof oc?.shippedVerified === "boolean" ? oc.shippedVerified : null;
    return {
      reason: textOf(oc?.reason, redact),
      head: own,
      verified: claimed === true ? gateClearedPublishedHead(steps, own) : claimed,
    };
  }
  // Where the step said nothing — a run that never reached handback, one whose rule never
  // fired, or one whose no-head recording switch is off — the PUBLISH-SIDE reading answers,
  // which is the same evidence `prState` stands on: the head the newest DECIDED `publish`
  // says it shipped, put back through the gate's own test. Both null when there is no PR to
  // read a head off. A host that read `prState: "ready"` beside `head: null` would be told
  // the run is mergeable and simultaneously that it shipped nothing, which is two surfaces
  // telling two stories about one commit — the failure this function's header exists to
  // prevent, and the reason the fallback is the publish-side head rather than silence.
  const published = publishedHeadOf(newestDecided(steps, "publish"));
  return {
    reason: textOf(oc?.reason, redact),
    head: published ?? null,
    verified: published === undefined ? null : gateClearedPublishedHead(steps, published),
  };
}

/**
 * The whole object for one run.
 *
 * The head fields are read through `work-lean-pr`'s helpers rather than re-derived here,
 * so there is exactly ONE reader of "which head did this run ship, and did its gate clear
 * it" across this projection and `prState`.
 */
export function leanGates(steps: Step[], redact: (s: string) => string): GatesResult {
  return {
    verify: verifyGates(steps, redact),
    review: reviewGates(steps),
    handback: handbackGates(steps, redact),
  };
}
