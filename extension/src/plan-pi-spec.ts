/**
 * plan-pi-spec - the drafted /plan spec mapped onto the `pi-spec v1` contract
 * (epic #1883), so every issue the driver files carries the machine-readable
 * block the lean /work engine reads (`extension/src/lean/spec.ts`).
 *
 * BOUNDED BY CONSTRUCTION, PLACED AT THE TOP, READ BACK BEFORE FILING:
 *
 *   - `piSpecFromDraft` bounds every field it emits — `problem` is the drafted
 *     body's `Descriptor:` line clipped to 200 UTF-16 units (the one statement
 *     the /plan caller wrote), falling back to the TITLE when that line is
 *     absent or empty, and never some other paragraph of body prose. At most
 *     {@link MAX_CRITERIA} criteria at {@link CRITERION_MAX_CHARS} units each, no
 *     `scope` at all. Every criterion is
 *     `verify: "test"` with no command: the drafter never makes a criterion
 *     executable.
 *   - a CRITERION LONGER THAN THE BOUND IS NEVER CUT: the clip exists only so the
 *     bound can be checked, and `placePiSpecSection` omits the whole block when any
 *     criterion's text is not its bullet whole, with the filed body carrying the
 *     `PI_SPEC_OMISSION_PREFIX` line that names the criterion and its length. Lean
 *     then refuses the issue as not ready instead of building from half a sentence.
 *   - `placePiSpecSection` puts `## Spec (pi-spec v1)` at the TOP of the body
 *     (under the provenance italic line when the caller has one), above every
 *     drafted and disclosed section. Then it READS THE BLOCK BACK through the
 *     real parser and requires it to deep-equal the spec it embedded.
 *   - `piSpecReservation` is a CONSTANT per plan type, not a measurement: it can
 *     never under-count, and it needs no second render of the draft.
 *   - the drafted prose NEVER contributes a block: every `pi-spec v1` fence that
 *     was already in the body has its info string renamed to `pi-spec-example v1`
 *     before ours is placed, so a quoted example in an angle item can never become
 *     the contract.
 *   - every omission is TRACED, and the rendered section is MEASURED against
 *     `PI_SPEC_SECTION_MAX_CHARS` — a ceiling a reader has to take on faith is not
 *     a ceiling.
 *
 * Why the TOP, where the first draft appended at the END: the drafted body is
 * agent prose, and one unclosed code fence in it changes what `fencedBlocks`
 * sees. A fence opened ABOVE an appended block swallows it. Placing the block
 * first means no prose written below it can reach it, and the read-back catches
 * what remains.
 *
 * Why `problem` is the `Descriptor:` line and there is no `scope`: the descriptor
 * is the one statement of the problem the /plan caller actually wrote, and it is
 * the line `plan-draft.ts` renders into `## Context & motivation`. The other prose
 * of that section — and every other drafted section — is angle output that can
 * carry failure text and hedges the plan never promised, which is what a
 * free-form body-derived problem used to admit. The derived string goes through
 * the SAME `oneLine` + `neutraliseFenceRuns` + `clip` pipeline at the SAME 200-unit
 * bound as the title did, so neither `PI_SPEC_SECTION_MAX_CHARS` nor the budget
 * fitter's reservation depends on which of the two supplied it.
 *
 * An epic and a spike get no block: an epic's criteria belong to its sub-issues,
 * and a spike's criteria slot is the Expected deliverable — a decision or a proof
 * of concept. Promoting one into a verifiable criterion would be a claim the
 * draft never made.
 */
import type { PiSpec } from "./lean/spec.ts";
import {
  PI_SPEC_OVERFLOW_INFO as LEAN_PI_SPEC_OVERFLOW_INFO,
  SPEC_INFO,
  parsePiSpec,
  readiness,
  renderPiSpec,
} from "./lean/spec.ts";
import { withLineAboveOpenPoints } from "./open-points-contract.ts";
import {
  CRITERION_MAX_CHARS,
  MAX_CRITERIA,
  PROBLEM_MAX_CHARS,
  neutraliseFenceRuns as mapNeutraliseFenceRuns,
  piSpecFromBullets,
} from "./pi-spec-map.ts";
import { criteriaBullets, descriptorProblem } from "./plan-pi-spec-descriptor.ts";
import { neutraliseFenceInfo } from "./plan-pi-spec-fences.ts";
import { clip, oneLine } from "./plan-pi-spec-text.ts";
import type { PlanType } from "./plan-types.ts";
import { trace, traceWarn } from "./trace.ts";

/** The section heading the block renders under. */
export const PI_SPEC_HEADING = "## Spec (pi-spec v1)";

/** Prefix of the operator-visible readiness line. */
export const PI_SPEC_READINESS_PREFIX = "pi-spec readiness:";

/**
 * Prefix of the disclosure line a body files with when its block was left out.
 * Plain text at the end of the body, above any Open points section, never a
 * heading: the block's absence is a fact the operator reads, not a section they
 * skim past.
 */
export const PI_SPEC_OMISSION_PREFIX = "pi-spec block omitted:";

/**
 * What the info string of a DRAFTED `pi-spec v1` fence is renamed to: `SPEC_INFO`
 * plus `-example`. A body that QUOTES the contract (an angle item showing what a
 * block looks like) can therefore never be read as one — `parsePiSpec` matches the
 * info string exactly, so the example stays prose and our block is the only
 * contract in the file.
 */
export const PI_SPEC_EXAMPLE_INFO = `${SPEC_INFO}-example`;

/**
 * What the info string of a `pi-spec v1` fence is renamed to when the block TRAVELS as
 * an overflow comment: `PI_SPEC_OVERFLOW_INFO` in `lean/spec.ts`, the module that owns
 * the counter these labels are weighed against and states what makes one inert.
 *
 * A compacted filing keeps the contract block in the description and moves the full
 * drafted text to the issue's first comment; lean counts blocks over body AND comments
 * and refuses a ticket that carries two. So the copy that travels must not open a live
 * block — the label stops being a contract while every byte inside the fence, the
 * criteria included, survives.
 */
export const PI_SPEC_OVERFLOW_INFO = LEAN_PI_SPEC_OVERFLOW_INFO;

/** The problem field comes from the `Descriptor:` line (title fallback), and never renders longer than this. */
export const PI_SPEC_PROBLEM_MAX_CHARS = PROBLEM_MAX_CHARS;

/** The most criteria the block embeds; the size band still counts the original. */
export const PI_SPEC_MAX_CRITERIA = MAX_CRITERIA;

/** One criterion's text never renders longer. */
export const PI_SPEC_CRITERION_MAX_CHARS = CRITERION_MAX_CHARS;

/** An omission reason is clipped to this, like every other field the disclosure carries. */
export const PI_SPEC_OMISSION_REASON_MAX_CHARS = 200;

/** The most failed rules the readiness note prints, and how long one may be. */
const READINESS_NOTE_MAX_RULES = 3;
const READINESS_RULE_MAX_CHARS = 120;

/**
 * `renderPiSpec` is `JSON.stringify` at indent 2: one UTF-16 unit is one character,
 * except a quote or a backslash (two). The units that would take six (a control
 * character, a lone surrogate) are replaced by `oneLine` before any clip, and a valid
 * surrogate pair is written raw, so two is the worst a clipped unit can cost.
 */
const JSON_ESCAPE_FACTOR = 2;

/** `AC` and the digits of the largest embedded index: the widest id a block carries. */
const CRITERION_ID_MAX_CHARS = 2 + String(PI_SPEC_MAX_CRITERIA).length;

/**
 * One criterion's JSON at indent 2, with its id at its widest and its text empty:
 * the `{` line (6), `"id"` (13 + id + 3), `"text"` (15 + 3), `"verify": "test"` (23),
 * and the `},` close (7). Quotes and separators are counted; the text is not.
 */
const CRITERION_JSON_OVERHEAD = 70 + CRITERION_ID_MAX_CHARS;

/**
 * The block's JSON with the problem and every text empty: the opening brace (2),
 * the `"problem"` line (17), the `"criteria": [` line (16), the array close (5),
 * the `"size"` line (14) and the closing brace (1).
 */
const JSON_FIXED_CHARS = 55;

/**
 * The readiness note at its widest: `\n\n` and the prefix and a space, the three
 * rules of `READINESS_RULE_MAX_CHARS` joined by `; `, and the closing newline. The
 * note is the one part of the section a failed rule can widen, so it is bounded
 * here rather than assumed to be one line.
 */
const READINESS_NOTE_MAX_CHARS =
  2 +
  PI_SPEC_READINESS_PREFIX.length +
  1 +
  READINESS_NOTE_MAX_RULES * READINESS_RULE_MAX_CHARS +
  (READINESS_NOTE_MAX_RULES - 1) * 2 +
  1;

/**
 * The optional `"original": {"id", "sha256"}` at its widest (`plan --original`): the
 * comma and line break after `size`, then the field at indent 2, with a 64-char id and
 * the 64 hex digits. Both are minted (plan-original.ts) and need no escape.
 */
const ORIGINAL_REF_MAX_CHARS =
  2 +
  JSON.stringify({ original: { id: "x".repeat(64), sha256: "0".repeat(64) } }, null, 2).length -
  4;

/**
 * The ceiling the rendered section stays under — and so the most the reservation
 * can ever cost the fitter. Counted in UTF-16 units, the units `.length` counts.
 *
 * Each term is one piece of the section as it is written: the heading and the
 * blank line under it, the fence open (`` ```pi-spec v1\n ``), the JSON structure,
 * the fence close, the newline before the note, the note, then the two clipped
 * fields at `JSON_ESCAPE_FACTOR`, and every criterion's structure and text.
 *
 * The sibling smoke tests render the worst case (every unit a quote or a backslash,
 * the two that JSON doubles) and assert it sits under this number, so widening a bound
 * fails a test instead of quietly widening the reservation. `placePiSpecSection`
 * still MEASURES the render and refuses it when it is over, so a mis-derived
 * ceiling cannot file an over-budget body.
 */
export const PI_SPEC_SECTION_MAX_CHARS =
  PI_SPEC_HEADING.length +
  2 +
  (3 + SPEC_INFO.length + 1) +
  JSON_FIXED_CHARS +
  4 +
  1 +
  READINESS_NOTE_MAX_CHARS +
  ORIGINAL_REF_MAX_CHARS +
  JSON_ESCAPE_FACTOR * PI_SPEC_PROBLEM_MAX_CHARS +
  PI_SPEC_MAX_CRITERIA *
    (CRITERION_JSON_OVERHEAD + JSON_ESCAPE_FACTOR * PI_SPEC_CRITERION_MAX_CHARS);

/** The width of the omission line: its prefix, a reason clipped to the reason bound, and the join. */
export const PI_SPEC_OMISSION_LINE_MAX_CHARS =
  PI_SPEC_OMISSION_PREFIX.length + 1 + PI_SPEC_OMISSION_REASON_MAX_CHARS + 2;

/** The fields the mapper reads - all of them sections the draft really renders. */
export interface PiSpecDraft {
  type: PlanType;
  /** The drafted body, which carries `## Acceptance criteria`. */
  body: string;
  /** The filed title (`Phase3Fitted.title`); the `problem` fallback when the draft states no descriptor. */
  title: string;
}

/**
 * The readiness rules the operator IS sent to fix: `readiness` is the ONLY
 * statement of them, with no local duplicate and no filter — `size L` stays in the
 * note so the operator actually sees "split it" rather than a block that quietly
 * promises a thirteen-criterion run.
 */
export function piSpecFailedRules(spec: PiSpec): string[] {
  return readiness(spec);
}

/**
 * Every run of three or more backticks or tildes in `s` replaced by look-alikes,
 * so the text can sit inside the block's JSON without ever opening or closing a
 * fence. The mapping's own implementation is `pi-spec-map.ts`'s — re-exported
 * here because the read-back guards in this file and its siblings weigh a
 * bullet's form against the block's, and `/plan`'s callers have always reached
 * the primitive by this name.
 */

/**
 * Every run of three or more backticks or tildes in `s` replaced by look-alikes, so
 * the text can sit inside the block's JSON without ever opening or closing a fence.
 * The implementation is `pi-spec-map.ts`'s — the ONE mapper both /plan and
 * `work-lean`'s spec-intake mode run — re-exported here because this file's
 * read-back guard weighs a bullet's form against the block's, and /plan's callers
 * and sibling tests have always reached the primitive by this name.
 */
export function neutraliseFenceRuns(s: string): string {
  return mapNeutraliseFenceRuns(s);
}

/**
 * The problem field's source text: the descriptor if the draft states one, the
 * filed title otherwise. Both go through the same pipeline at the same bound.
 * The parsing of the statement out of the body is `plan-pi-spec-descriptor.ts`'s.
 */
function problemTextOf(draft: PiSpecDraft): string {
  return descriptorProblem(draft.body) || draft.title;
}

/**
 * The drafted body + title → the contract, bounded by construction. The mapping
 * itself is `pi-spec-map.ts`'s — the SAME one `work-lean`'s spec-intake mode
 * applies to a deriving child's bullets — so the two producers cannot drift on
 * the bound, the neutralisation order, or the `verify`/`size` rules. Criteria are
 * the draft's own `## Acceptance criteria` bullets, in order, with positional ids
 * `AC1...`, and every one is `verify: "test"` with no command. A backticked command
 * in the prose is text a reviewer reads, never something the executor runs: only a
 * human writing the block by hand can make a criterion a command, which is why the
 * drafter does not get to. At most `PI_SPEC_MAX_CRITERIA` are embedded, but `size`
 * counts the ORIGINAL set - a thirteen-criterion plan is honestly `L` even though
 * twelve ride in the block. `problem` is the descriptor line (title fallback);
 * there is no `scope`.
 *
 * Returns undefined when there is nothing to contract: an epic, a spike, zero
 * criteria, or neither a descriptor nor a title to state (`parsePiSpec` refuses a
 * spec with an empty problem, so one must not be filed).
 */
export function piSpecFromDraft(draft: PiSpecDraft): PiSpec | undefined {
  if (draft.type === "spike" || draft.type === "epic") return undefined;
  if (draft.title.trim() === "") return undefined;
  return piSpecFromBullets(problemTextOf(draft), criteriaBullets(draft.body));
}

/** The heading, the fenced block, and (when not ready) the readiness line. */
export function renderPiSpecSection(spec: PiSpec): string {
  const rendered = renderPiSpec(spec);
  // The note is BOUNDED too: an unbounded `join("; ")` over every failed rule made
  // the section's width a function of how broken the spec is, which is the one
  // input a ceiling must not have.
  const failed = piSpecFailedRules(spec)
    .slice(0, READINESS_NOTE_MAX_RULES)
    .map((r) => clip(oneLine(r), READINESS_RULE_MAX_CHARS));
  const note = failed.length > 0 ? `\n\n${PI_SPEC_READINESS_PREFIX} ${failed.join("; ")}\n` : "\n";
  return `${PI_SPEC_HEADING}\n\n${rendered}\n${note}`;
}

/**
 * Rename EVERY line that opens a `pi-spec v1` fence to `pi-spec-example v1`.
 *
 * Without this the drafted prose can supply the contract: an angle item that
 * QUOTES the block format puts a real `pi-spec v1` fence in the body, and the
 * example — written to illustrate, not to promise — becomes what the executor runs
 * against. So the info string of every such line is renamed BEFORE ours is placed,
 * and our block is always the only one.
 *
 * Fence-aware: a `pi-spec v1` line that sits inside another fence's content is
 * quoted text, already inert to every reader, and passes through verbatim. A
 * closing fence carries no info string, so it is never rewritten.
 */
export function neutraliseDraftedPiSpecFences(body: string): string {
  return neutraliseFenceInfo(body, SPEC_INFO, PI_SPEC_EXAMPLE_INFO);
}

/**
 * The body with the section inserted at the TOP: after the provenance italic
 * first line when the caller supplied one, otherwise first. The drafted prose
 * follows it untouched, so a fence the prose opens below can never swallow the
 * block above it.
 */
function placeSection(body: string, section: string, provenanceLine: string | undefined): string {
  if (body.trim() === "") {
    return provenanceLine ? `${provenanceLine}\n\n${section}` : section;
  }
  const tail = body.trimStart();
  const head = provenanceLine ? `${provenanceLine}\n\n${section}` : section;
  // Exactly one blank line between the block and the prose beneath it, whatever
  // the draft ended with: the section already carries its own trailing newline.
  return `${head}\n${tail}`.replace(/\n{3,}(?=\S)/g, "\n\n");
}

/** What the placement did: where the section went, and whether to trust it. */
export interface PiSpecPlacement {
  /** The section placed at the top; byte-identical to `body` when there is none. */
  body: string;
  /** The spec that was embedded (undefined when no block was written). */
  spec: PiSpec | undefined;
  /** Why there is no block: nothing to contract, over the ceiling, or a failed read-back. */
  omitted: string | undefined;
}

/**
 * Put the block at the top of a body and READ IT BACK.
 *
 * The read-back is the gate, not a formality: `parsePiSpec` on the FINAL body
 * must be ok and must return a spec deep-equal to the one embedded. It is the
 * same reader the lean engine uses (`lean/command.ts`), so a body that fails here
 * is one whose issue the executor would reject - and the failure is invisible
 * otherwise, because the block still looks present to a human. A body that fails
 * files WITHOUT our section and carries one plain line naming the reason.
 *
 * The drafted body's own `pi-spec v1` fences are renamed before placement, so the
 * block this writes is the ONLY one, and a body that already carried a block — a
 * corrective re-draft, a hand-edited issue, an angle item that quotes the format —
 * can never supply the contract. Every omission is TRACED: a filed body with no
 * block is otherwise indistinguishable from one that never needed one.
 *
 * `provenanceLine` is the caller's RENDERED italic provenance line. It is passed
 * in because the caller may wrap this body with `withProvenance` afterwards, which
 * prepends that line unconditionally: without knowing it, this function's
 * `trimStart` would eat the copy the wrapper prepends and the line would land
 * twice. Knowing it, the placer emits the line once and the wrapper leaves it.
 */
export function placePiSpecSection(
  body: string,
  type: PlanType,
  title: string,
  provenanceLine?: string,
  original?: PiSpec["original"],
): PiSpecPlacement {
  const drafted = piSpecFromDraft({ type, body, title });
  if (!drafted) return omit(body, type, title, reasonWithoutSpec(type, title));
  // `plan --original`: the contract names the request the body keeps (plan-original.ts).
  const spec = original ? { ...drafted, original } : drafted;
  // A criterion longer than the bound is NEVER filed cut: `text` is `oneLine` +
  // `neutraliseFenceRuns` + `clip` of its bullet, all width-preserving except the
  // clip, so a text that differs from its own bullet is one the clip shortened.
  // Lean builds and tests against the block's text, so half a sentence is a
  // contract the drafter never made — the whole block is left out and the body
  // says why. The ONE list below is what the mapper bounds (same slicing, same
  // neutralise/one-line, no clip), so the guard cannot drift from the mapper and
  // checks EVERY bullet — including the ones past the embedded cap, whose
  // over-length still refuses the whole block. Every offender is named, so a
  // drafter told about one is not refused again for the next. An operator-authored
  // criterion (the verbatim OUTCOME / ACCEPTANCE CRITERIA channel, `operatorAcSource`
  // in plan-validate.ts) is authority, is never clipped or rewritten, and is bounded
  // by no bound but the item ceiling; a gate writeback splices a reviewer's
  // resolution in unclipped. Both are the intended residual: the block still drops
  // rather than file a cut promise.
  const forms = criteriaBullets(body).map((b) => neutraliseFenceRuns(oneLine(b)));
  const offenders = forms
    .map((form, i) => ({ id: `AC${i + 1}`, length: form.length }))
    .filter((form) => form.length > PI_SPEC_CRITERION_MAX_CHARS);
  if (offenders.length > 0) {
    return omit(body, type, title, overLongCriterionReason(offenders), true, true);
  }
  const section = renderPiSpecSection(spec);
  // The ceiling is asserted on the RENDER, not inferred from the mapper's bounds:
  // `PI_SPEC_SECTION_MAX_CHARS` must hold for ANY input, and the only honest way
  // to promise that is to measure what was actually produced and refuse it when it
  // is over.
  if (section.length > PI_SPEC_SECTION_MAX_CHARS) {
    return omit(body, type, title, "pi-spec block over its size ceiling", true);
  }
  const candidate = placeSection(neutraliseDraftedPiSpecFences(body), section, provenanceLine);
  const back = parsePiSpec(candidate);
  if (!back.ok) return omit(body, type, title, back.reason, true, true);
  if (JSON.stringify(back.spec) !== JSON.stringify(spec)) {
    return omit(
      body,
      type,
      title,
      "the block read back different from the one embedded",
      true,
      true,
    );
  }
  return { body: candidate, spec, omitted: undefined };
}

/**
 * Every omission goes through here, so none of them is silent. A real failure —
 * over the ceiling, or a read-back that did not match — is a WARNING, because the
 * drafter expected a block and the operator needs to know it was not filed. An
 * expected exclusion (an epic, a spike, zero criteria, no title) is plain trace.
 * `disclosure` adds the plain line to the body; only a read-back failure carries
 * one, and the ceiling case files without it, as it always has.
 */
function omit(
  body: string,
  type: PlanType,
  title: string,
  reason: string,
  failed = false,
  disclosure = false,
): PiSpecPlacement {
  const shown = clip(oneLine(reason), PI_SPEC_OMISSION_REASON_MAX_CHARS);
  const msg = `plan-pi-spec: block omitted — reason=${shown} type=${type} titleLength=${title.length}`;
  if (failed) traceWarn(msg);
  else trace(msg);
  // The drafted prose, not a candidate, its `pi-spec v1` fences renamed (#3256): else a
  // body with no block of ours files the drafted one as its only live contract.
  const prose = neutraliseDraftedPiSpecFences(body);
  const line = `${PI_SPEC_OMISSION_PREFIX} ${shown}`;
  return {
    body: disclosure ? withLineAboveOpenPoints(prose, line) : prose,
    spec: undefined,
    omitted: shown,
  };
}

/**
 * The disclosure for over-long criteria: every offender by id and by the length the
 * bound was measured against, singular wording for one. The reason is clipped by
 * `omit`, so when the list itself would not fit, it names as many as fit and says
 * how many are unlisted — never a silent truncation of the offenders.
 */
function overLongCriterionReason(offenders: { id: string; length: number }[]): string {
  const word = offenders.length === 1 ? "is" : "are";
  const render = (shown: { id: string; length: number }[], rest: number): string =>
    `criteria ${shown.map((o) => `${o.id} (${o.length} chars)`).join(", ")}${rest > 0 ? ` and ${rest} more` : ""} ${word} over the ${PI_SPEC_CRITERION_MAX_CHARS}-char bound`;
  let shown = offenders;
  let rest = 0;
  while (
    shown.length > 1 &&
    render(shown, offenders.length - shown.length).length > PI_SPEC_OMISSION_REASON_MAX_CHARS
  ) {
    shown = shown.slice(0, shown.length - 1);
    rest = offenders.length - shown.length;
  }
  return render(shown, rest);
}

/** Why there is no block when the mapper produced no spec. */
function reasonWithoutSpec(type: PlanType, title: string): string {
  if (type === "epic" || type === "spike") return `a ${type} has no runnable acceptance criteria`;
  if (title.trim() === "") return "no issue title to state the problem";
  return "the drafted body has no acceptance criteria";
}

/**
 * The width the budget fitter holds back so the section placed at the top can
 * never push the filed body over the forge cap.
 *
 * It is a CONSTANT, not a measurement: the ceiling every field is bounded by is
 * known (`PI_SPEC_SECTION_MAX_CHARS`) and the second term bounds the disclosure
 * line an omitted filing carries (its prefix + a reason clipped to 200). The
 * earlier version RENDERED the block to measure it, which cost a third `draftSpec`
 * call per run and — because it rendered the stage-0 probe — corrupted the
 * dropped-render holder (#1383). A constant cannot under-count, cannot be measured
 * on the wrong render, and costs nothing.
 *
 * A plan with zero criteria over-reserves: it gets no block and pays for a block it
 * never filed. That is the honest direction — the alternative is a reservation that
 * under-counts, and an under-count is what lets a post-fit append blow the forge cap.
 */
export function piSpecReservation(type: PlanType): number {
  if (type === "epic" || type === "spike") return 0;
  return PI_SPEC_SECTION_MAX_CHARS + 2 + PI_SPEC_OMISSION_LINE_MAX_CHARS;
}
