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
 *     {@link PI_SPEC_MAX_CRITERIA} criteria at {@link PI_SPEC_CRITERION_MAX_CHARS} units
 *     each, no `scope` at all. Every criterion is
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
 *   - `piSpecReservation` derives an upper bound from the drafted criteria and
 *     problem without a second render; epic and spike still reserve zero.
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
 * bound as the title did, so the section ceiling is independent of which supplied
 * it; the fitter's reservation uses the mapped problem's actual width.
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
  criterionText,
  neutraliseFenceRuns as mapNeutraliseFenceRuns,
  piSpecFromBullets,
} from "./pi-spec-map.ts";
import {
  criteriaBullets,
  criteriaBulletsForReservation,
  descriptorProblem,
} from "./plan-pi-spec-descriptor.ts";
import { neutraliseFenceInfo } from "./plan-pi-spec-fences.ts";
import {
  PI_SPEC_CRITERION_MAX_CHARS,
  PI_SPEC_HEADING,
  PI_SPEC_OMISSION_LINE_MAX_CHARS,
  PI_SPEC_OMISSION_PREFIX,
  PI_SPEC_OMISSION_REASON_MAX_CHARS,
  PI_SPEC_PROBLEM_MAX_CHARS,
  PI_SPEC_READINESS_PREFIX,
  PI_SPEC_SECTION_MAX_CHARS,
  READINESS_NOTE_MAX_RULES,
  READINESS_RULE_MAX_CHARS,
  draftedPiLabelGrowth,
  hasCorrectiveWriteback,
  reservationForSpec,
  withoutCorrectiveWriteback,
} from "./plan-pi-spec-reservation.ts";
import { clip, oneLine } from "./plan-pi-spec-text.ts";
import type { PlanType } from "./plan-types.ts";
import { trace, traceWarn } from "./trace.ts";

export {
  PI_SPEC_CRITERION_MAX_CHARS,
  PI_SPEC_HEADING,
  PI_SPEC_MAX_CRITERIA,
  PI_SPEC_OMISSION_LINE_MAX_CHARS,
  PI_SPEC_OMISSION_PREFIX,
  PI_SPEC_OMISSION_REASON_MAX_CHARS,
  PI_SPEC_PROBLEM_MAX_CHARS,
  PI_SPEC_READINESS_PREFIX,
  PI_SPEC_SECTION_MAX_CHARS,
} from "./plan-pi-spec-reservation.ts";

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

/** The fields the mapper reads - all of them sections the draft really renders. */
export interface PiSpecDraft {
  type: PlanType;
  /** The drafted body, which carries `## Acceptance criteria`. */
  body: string;
  /** The filed title (`Phase3Fitted.title`); the `problem` fallback when the draft states no descriptor. */
  title: string;
  /** Extra pre-render AC candidates that a later budget render can retain. */
  reservationCriteria?: readonly string[];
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
  // A corrective gate round can add AC bullets after the fitter reserved this
  // block. Re-check the real append against the pre-writeback reservation and
  // fail closed with a disclosure rather than filing a body over its budget.
  if (hasCorrectiveWriteback(body)) {
    const reserved = piSpecReservation(type, withoutCorrectiveWriteback(body), title, original);
    if (candidate.length - body.length > reserved) {
      return omit(body, type, title, "pi-spec block exceeds the reserved width", true, true);
    }
  }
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
 * The section term is derived from the drafted criteria and problem by
 * `reservationForSpec`; the second term still pays for the disclosure line an
 * omitted filing can carry. The earlier version RENDERED the block to measure it,
 * which cost a third `draftSpec` call per run and — because it rendered the stage-0
 * probe — corrupted the dropped-render holder (#1383). This arithmetic uses the
 * same ceiling terms without another render. A draft with no possible spec, or
 * with an over-bound criterion that makes every render omit the block, pays only
 * for the possible omission line and its paragraph boundary. The placer checks
 * any later corrective writeback against this reservation before filing.
 */
export function piSpecReservation(
  type: PlanType,
  body: string,
  title: string,
  original?: PiSpec["original"],
  additionalCriteria: readonly string[] = [],
): number {
  if (type === "epic" || type === "spike") return 0;
  const labelGrowth = draftedPiLabelGrowth(body);
  const omission = PI_SPEC_OMISSION_LINE_MAX_CHARS + 4 + labelGrowth;
  // Clipping can turn a closed fence into an unterminated one and expose
  // bullets that this render's fence-aware reader skipped. Reserve the union of
  // both readings only when a fence is present; ordinary drafts keep the cheap
  // actual-criteria calculation. The placer still uses only `spec` below.
  const fenced = /^(?: {0,3})(?:`{3,}|~{3,})/m.test(body);
  const spec = piSpecFromDraft({ type, body, title });
  const bullets = criteriaBullets(body);
  const possibleBullets = [
    ...(fenced ? criteriaBulletsForReservation(body) : bullets),
    ...additionalCriteria,
  ];
  const reservationSpec =
    spec ??
    ((fenced || additionalCriteria.length > 0) && title.trim() !== ""
      ? piSpecFromBullets(descriptorProblem(body) || title, possibleBullets)
      : undefined);
  const overLong = bullets.some(
    (bullet) => neutraliseFenceRuns(oneLine(bullet)).length > PI_SPEC_CRITERION_MAX_CHARS,
  );
  if (!reservationSpec || (overLong && !fenced)) return omission;
  return (
    reservationForSpec(
      reservationSpec,
      original,
      possibleBullets.map(criterionText),
      fenced ? PI_SPEC_PROBLEM_MAX_CHARS : reservationSpec.problem.length,
    ) +
    2 +
    PI_SPEC_OMISSION_LINE_MAX_CHARS +
    labelGrowth
  );
}
