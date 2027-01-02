import { isPlanChildDurationShape } from "./plan-child-timing.ts";
import {
  EXCLUSION_DISCLOSURE_MAX_ROWS,
  EXCLUSION_REASON_MAX_CHARS,
  EXCLUSION_TITLE_MAX_CHARS,
} from "./plan-duplicate-disclosure.ts";
import { isIssueState } from "./plan-duplicate-self.ts";
import {
  PLAN_CUT_SHORT_FAILURE,
  PLAN_DEGRADED_FAILURE,
  PLAN_KILLED_FAILURE,
} from "./plan-findings.ts";
/**
 * plan-investigation-guard — the shape guard for a cached /plan dry run (#1377).
 *
 * Split from plan-investigation-cache.ts along the 500-line seam (AGENTS.md §12).
 * One job: decide whether bytes read back from the cache file are well-formed
 * enough for the pipeline to dereference. A malformed or hand-edited entry must
 * be a MISS, never a crash deep inside drafting or filing — and never a verbatim
 * filing of bytes no validator admitted.
 *
 * Two rules beyond "does the field exist", both from the #1377 review:
 *
 *   - **plain object**. An `Object.create({ line })` satisfies a bare `typeof
 *     o.line` while the object has no line of its own. The cache file is JSON,
 *     so `JSON.parse` cannot produce that shape — but the guard is the only
 *     thing standing between a hand-edited file and a filing.
 *   - **own keys only**. `Object.keys` — what the provenance render and the
 *     digest enumerate — ignores the prototype and symbol keys. A guard that
 *     reads inherited bytes while the render reads own ones calls an entry
 *     well-formed and then files something other than what it validated. The
 *     provenance half of this defers to the ONE validator the feature has
 *     (`validateProvenance`) rather than restating it, and defers to the whole
 *     of it: shape alone is not enough, because a hand-edited file can be a
 *     perfectly shaped object carrying a line terminator in `line` or a marker
 *     key nothing admitted — and shape-only here would file those bytes
 *     verbatim through the door the pre-dispatch gate closed.
 */
import type { InvestigationCacheEntry } from "./plan-investigation-cache.ts";
import { isPlainObject, validateProvenance } from "./plan-provenance.ts";

const isStr = (x: unknown): x is string => typeof x === "string";
const SEVERITIES = ["CRITICAL", "HIGH", "MEDIUM", "LOW"];

/**
 * #1856: the optional fields a duplicate-risk verdict gained. Optional, so an
 * entry written before the source-issue exclusion existed stays well-formed —
 * but when present they must be the shapes the disclosure renderer reads, and
 * the widths the disclosure is BUDGETED at. A hand-edited cache entry whose row
 * carries a 60,000-char reason would otherwise file through the door the fresh
 * path's clips closed, straight past the forge's body cap.
 *
 * `number` is a positive SAFE integer — `namedIssueRefs` only ever emits those,
 * so an entry naming an id the extractor could not have produced is not one this
 * filter wrote. `state` is one of the three values the union admits: the guard
 * reads bytes nobody normalised, so it admits the normalised form and nothing
 * else — a lower-case `"closed"` is a MISS, not a closed issue.
 */
const isExcludedDuplicate = (x: unknown): boolean =>
  isShape(x) &&
  Number.isSafeInteger(x.number) &&
  typeof x.number === "number" &&
  (x.number as number) > 0 &&
  isIssueState(x.state) &&
  isStr(x.title) &&
  x.title.length <= EXCLUSION_TITLE_MAX_CHARS &&
  isStr(x.reason) &&
  x.reason.length <= EXCLUSION_REASON_MAX_CHARS;

const isRiskLevel = (x: unknown): boolean =>
  x === "high" || x === "medium" || x === "low" || x === "none";

/** Fresh barriers carry this discriminant; absence is the legacy-cache compatibility case. */
const isDuplicateCheck = (x: unknown): boolean =>
  x === "ran" || x === "skipped-by-type" || x === "failed";

/**
 * How long an `excludedIssues` array may be before the guard refuses the entry.
 *
 * The renderer never reads more than {@link EXCLUSION_DISCLOSURE_MAX_ROWS} rows,
 * and the producer — `downgradeSelfDuplicate` — can name at most one row per
 * `#N` / `#N-k` token in one child reply. An array orders of magnitude past the
 * itemisation cap is therefore not a verdict this filter wrote: it is a
 * hand-edited (or corrupted) cache file, and the guard's job is to make that a
 * MISS. The bound also keeps `every(isExcludedDuplicate)` on a file nobody
 * authored from turning a cache read into unbounded work.
 */
const EXCLUDED_ISSUES_MAX = EXCLUSION_DISCLOSURE_MAX_ROWS * 10;

/** An `excludedIssues` array the disclosure can be budgeted to render. */
const isExcludedIssues = (x: unknown): x is unknown[] =>
  Array.isArray(x) && x.length <= EXCLUDED_ISSUES_MAX && x.every(isExcludedDuplicate);

const isDuplicateRisk = (x: unknown): boolean =>
  isShape(x) &&
  isRiskLevel(x.level) &&
  isStr(x.rationale) &&
  // A downgrade is a CLAIM the operator reads, so it must be internally
  // consistent: only a HIGH becomes medium, and only when the filter can name
  // what it suppressed. An inconsistent cached verdict is a miss, not a filing
  // whose disclosure asserts a suppression nothing produced.
  (x.downgradedFrom === undefined ||
    (x.downgradedFrom === "high" &&
      x.level === "medium" &&
      isExcludedIssues(x.excludedIssues) &&
      (x.excludedIssues as unknown[]).length > 0)) &&
  // #1856 review round 4: the pair holds in the other direction too. Rows with
  // no `downgradedFrom` are bytes no producer emits — `downgradeSelfDuplicate`
  // sets both together — and a verdict that suppresses candidates while claiming
  // nobody suppressed them is the disclosure asserting the opposite of the bytes
  // it carries. So the pair is required in both directions: the array is only
  // ever admitted alongside the downgrade that produced it.
  (x.excludedIssues === undefined ||
    (x.downgradedFrom !== undefined && isExcludedIssues(x.excludedIssues))) &&
  (x.downgradeReason === undefined || isStr(x.downgradeReason));

/**
 * A plain object — an `Object` prototype (or a bare `Object.create(null)`) and
 * not an array. This is what excludes the shapes `JSON.parse` of a well-formed
 * file cannot produce but a hand-edited cache file can: an object whose fields
 * live on the prototype rather than on the object itself.
 *
 * The ONE copy lives in `plan-provenance.ts` and is imported here: this guard
 * and that validator judge the same provenance bytes, and two definitions of
 * "plain object" drift on exactly the exotic-prototype case they exist to catch.
 */
const isPlainObj = isPlainObject;

/**
 * Every OWN key of an object is an enumerable string key. `JSON.parse` routes a
 * `"__proto__"` member onto the prototype, where `Object.keys` never sees it —
 * which is exactly the inconsistency this rejects: a field the guard reads and
 * the render does not. Symbol keys are excluded too, because
 * `Object.getOwnPropertyNames` does not list them while `hasOwnProperty` accepts
 * them, so a symbol-keyed pair would validate and then never render.
 */
const isOwnKeyed = (o: Record<string, unknown>): boolean =>
  Object.getOwnPropertyNames(o).every((k) => Object.prototype.propertyIsEnumerable.call(o, k)) &&
  Object.getOwnPropertySymbols(o).length === 0;

/** Plain and own-keyed — the pair every nested object in an entry must satisfy. */
const isShape = (x: unknown): x is Record<string, unknown> => isPlainObj(x) && isOwnKeyed(x);

const isToolUse = (x: unknown): boolean =>
  isShape(x) && isStr(x.kind) && isStr(x.text) && isStr(x.angle);

/**
 * #2703 — the delivery marker is ONE claim ("this angle made reporter calls and
 * delivered nothing"), carried by `delivered`; optional usage figures are
 * validated separately below. Absence is a
 * real answer (the pre-#2703 shape and fixtures without the marker), so a
 * finding carrying `delivered: false` on an angle that reported itself ok
 * asserts a hole the barrier cannot have written, and a `delivered` that is not
 * the literal `false` is no marker this producer emits.
 *
 * A marker requires `ok: false` and a producer-compatible failure. The exact
 * degraded failure requires the marker, no retained items and a zero count.
 * Older producers also wrote the marker on transport and preflight shapes, so
 * those legacy entries remain readable; kills, cuts and arbitrary verdict pairs
 * are misses. `extractedItems` is validated in every finding: it is a nonnegative
 * integer, never smaller than the post-filter item count, and cannot be zero on
 * an ok finding. Older entries without it remain valid. Other stray fields remain
 * inert. The optional `usage` figures, including cost, are validated separately
 * because the reviewer summary and operator report read them.
 */
const isDeliveryGroup = (x: Record<string, unknown>): boolean => {
  const count = x.extractedItems;
  if (
    count !== undefined &&
    (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0)
  ) {
    return false;
  }
  const itemCount = Array.isArray(x.toolUses) ? x.toolUses.length : 0;
  // The count is pre-filter evidence; post-filtering can only remove items.
  if (count !== undefined && (count < itemCount || (count === 0 && itemCount > 0))) {
    return false;
  }
  const failure = x.failure;
  const childReporterMissing = isStr(failure) && failure.startsWith("0 report_plan_item calls");
  const preflightReporterMissing =
    isStr(failure) && failure.startsWith("reporter extension missing:");
  if (
    (failure === PLAN_CUT_SHORT_FAILURE || childReporterMissing || preflightReporterMissing) &&
    ((count !== undefined && count !== 0) || itemCount > 0)
  ) {
    return false;
  }
  if (x.delivered === undefined) {
    if (failure === PLAN_DEGRADED_FAILURE || (x.ok === true && count === 0)) return false;
    return true;
  }
  if (x.delivered !== false || x.ok !== false) return false;
  if (failure === PLAN_KILLED_FAILURE || failure === PLAN_CUT_SHORT_FAILURE) return false;
  if (failure === PLAN_DEGRADED_FAILURE) {
    return (count === undefined || count === 0) && itemCount === 0;
  }
  // Older producers wrote the marker on transport failures and the preflight
  // shape. Those records remain readable, but kills, cuts, child reporter-
  // missing failures and arbitrary hand-edited verdicts were never producer-
  // written markers. A count beside those legacy markers was not written either.
  if (
    failure === "provider error mid-stream" ||
    (isStr(failure) && failure.startsWith("dispatch failed or timed out"))
  ) {
    return count === undefined;
  }
  return preflightReporterMissing && count === undefined && itemCount === 0;
};

const isNonNegativeFinite = (x: unknown): boolean =>
  x === undefined || (typeof x === "number" && Number.isFinite(x) && x >= 0);

const isAngleUsage = (x: unknown): boolean =>
  x === undefined ||
  (isShape(x) &&
    isNonNegativeFinite(x.turns) &&
    isNonNegativeFinite(x.toolCalls) &&
    isNonNegativeFinite(x.cost));

const isFinding = (x: unknown): boolean =>
  isShape(x) &&
  isStr(x.name) &&
  typeof x.ok === "boolean" &&
  isStr(x.text) &&
  Array.isArray(x.toolUses) &&
  x.toolUses.every(isToolUse) &&
  (x.failure === undefined || isStr(x.failure)) &&
  isNonNegativeFinite(x.elapsedMs) &&
  isNonNegativeFinite(x.graceMs) &&
  isNonNegativeFinite(x.extensionMs) &&
  isNonNegativeFinite(x.durationMs) &&
  (x.model === undefined || isStr(x.model)) &&
  isAngleUsage(x.usage) &&
  isDeliveryGroup(x) &&
  (x.failure !== PLAN_CUT_SHORT_FAILURE || (x.ok === false && x.delivered === undefined));

const isGap = (x: unknown): boolean =>
  isShape(x) &&
  typeof x.severity === "string" &&
  SEVERITIES.includes(x.severity) &&
  isStr(x.description) &&
  isStr(x.resolution);

const isFact = (x: unknown): boolean => isShape(x) && isStr(x.source) && isStr(x.fact);

const isDegradedAngles = (x: unknown): boolean =>
  x === undefined ||
  (Array.isArray(x) &&
    x.every(
      (a) =>
        isShape(a) &&
        isStr(a.name) &&
        isStr(a.detail) &&
        [a.turns, a.toolCalls, a.cost].every(
          (v) => v === undefined || (typeof v === "number" && Number.isFinite(v) && v >= 0),
        ),
    ));

const isInventory = (x: unknown): boolean =>
  isShape(x) &&
  Array.isArray(x.memory) &&
  x.memory.every((m) => isShape(m) && isStr(m.content)) &&
  Array.isArray(x.related) &&
  x.related.every(
    (r) => isShape(r) && typeof r.number === "number" && isStr(r.title) && isStr(r.state),
  ) &&
  Array.isArray(x.errors) &&
  x.errors.every(isStr);

const isBarrier = (x: unknown): boolean =>
  isShape(x) &&
  Array.isArray(x.findings) &&
  x.findings.every(isFinding) &&
  isDegradedAngles(x.degradedAngles) &&
  Array.isArray(x.neverClaimDisclosure) &&
  x.neverClaimDisclosure.every(isStr) &&
  (x.duplicateCheck === undefined || isDuplicateCheck(x.duplicateCheck)) &&
  (x.duplicateRisk === undefined || isDuplicateRisk(x.duplicateRisk)) &&
  isNonNegativeFinite(x.duplicateRiskDurationMs) &&
  (x.duplicateRiskModel === undefined || isStr(x.duplicateRiskModel)) &&
  (x.childDurations === undefined ||
    (Array.isArray(x.childDurations) &&
      x.childDurations.every((row) => isShape(row) && isPlanChildDurationShape(row))));

/**
 * The provenance half defers to the ONE validator the feature has, rather than
 * restating it. The drift this prevents is invisible: this guard would call an
 * entry well-formed that `validateProvenance` refuses, and the verbatim filing
 * would render bytes no gate ever admitted.
 *
 * It defers to `validateProvenance` and not merely to `isProvenanceShape`, and
 * the difference is the whole point: the shape check answers "is this the right
 * KIND of object", and the cache file is JSON, so its shape is nearly always
 * right. What a hand-edited entry actually carries is a shaped object with a bad
 * VALUE — `line: "ok\n## Open points"`, or a marker key the pre-dispatch gate
 * refuses — and a shape-only guard files those verbatim while the same bytes are
 * refused on the fresh-call path. `!ok` is the miss, on every rule the tool's own
 * gate applies: line length, forbidden characters, marker key/value patterns and
 * the pair cap.
 */
const isProvenance = (x: unknown): boolean => validateProvenance(x).ok === true;

const isReviewed = (x: unknown): boolean => {
  if (!isShape(x)) return false;
  const { fileable, title, spec, priorContext, failedAngles, degradedAngles, labels, provenance } =
    x;
  return (
    typeof fileable === "boolean" &&
    isStr(title) &&
    isStr(spec) &&
    Array.isArray(priorContext) &&
    priorContext.every(isFact) &&
    (failedAngles === undefined ||
      (Array.isArray(failedAngles) &&
        failedAngles.every((a) => isShape(a) && isStr(a.name) && isStr(a.detail)))) &&
    isDegradedAngles(degradedAngles) &&
    // #1377: optional on both sides — an entry written before labels existed is
    // well-formed and files with no labels. But when they ARE present they must
    // be the shapes the digest and the create call assume, or a hand-edited
    // entry would send a malformed argv / hash a tuple nothing produced.
    (labels === undefined ||
      (Array.isArray(labels) && labels.every((l) => isStr(l) && l.trim().length > 0))) &&
    // #1854: the targeted repository — the canonical identity text, or absent.
    // A hand-edited entry naming another repo here cannot redirect a filing
    // (the run's own resolution decides the destination, and the lineage makes
    // a disagreement miss), but a byte this module hands to the digest is a byte
    // the guard reads rather than trusts.
    (x.target === undefined || (isStr(x.target) && x.target.length <= 200)) &&
    (provenance === undefined || isProvenance(provenance)) &&
    // A fileable entry must carry something to file.
    (!fileable || (title.trim().length > 0 && spec.trim().length > 0))
  );
};

/**
 * Whether parsed cache JSON is a well-formed entry — every field the pipeline
 * dereferences, including the barrier's findings and their tool uses, the gaps,
 * the inventory, the reviewed spec and its facts. Exported for the round-trip
 * test; the only production caller is `readEntryAt`.
 */
export function isCacheEntry(x: unknown): x is InvestigationCacheEntry {
  if (!isShape(x)) return false;
  return (
    isStr(x.key) &&
    typeof x.createdAt === "number" &&
    isInventory(x.inventory) &&
    isBarrier(x.barrier) &&
    Array.isArray(x.gaps) &&
    x.gaps.every(isGap) &&
    isReviewed(x.reviewed)
  );
}
