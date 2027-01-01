#!/usr/bin/env bun
/**
 * #2793 — the forge-body proof for the criterion bound.
 *
 * The block is placed AFTER the budget fitter, so the fitter only ever fits the
 * drafted prose: it compares against `BODY_BUDGET - reserve`, where the reserve is
 * the section's criteria-derived upper bound plus the omission line. This test
 * asserts that inequality from the exported bounds and a real render, so widening
 * the criterion bound without paying for it fails here rather than at the forge.
 *
 * One property the issue's own numbers cannot state: its sample filed body is
 * 61,476 characters, which is over `BODY_BUDGET`, so it cannot have come from the
 * /plan fitter at all. What is asserted instead is the fail-closed property that
 * actually guards a filing — a body over `FORGE_BODY_MAX` is refused.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");
import { codeAppendReservation } from "../src/plan-driver-phase3.ts";
import { FEATURE_AC_CHARTER, PLAN_REPORTER_PROMPT } from "../src/plan-angles.ts";
import { FORGE_BODY_MAX, BODY_BUDGET, validateFinalSpec } from "../src/plan-validate.ts";
import {
  PI_SPEC_CRITERION_MAX_CHARS,
  PI_SPEC_HEADING,
  PI_SPEC_MAX_CRITERIA,
  PI_SPEC_OMISSION_LINE_MAX_CHARS,
  PI_SPEC_OMISSION_PREFIX,
  PI_SPEC_READINESS_PREFIX,
  PI_SPEC_SECTION_MAX_CHARS,
  placePiSpecSection,
  piSpecFromDraft,
  piSpecReservation,
  renderPiSpecSection,
} from "../src/plan-pi-spec.ts";
import { assert, draftBody, specExit } from "./lib/plan-pi-spec-fixture.ts";

const ordinaryBody = draftBody(["a", "b", "c"]);
const ordinaryDraft = { type: "feature" as const, body: ordinaryBody, title: "d" };

{
  // The reservation pays for the widest block the mapper can render: every
  // embedded criterion at the bound, doubled where JSON doubles a unit, plus the
  // disclosure line an omitted filing carries.
  const widestCriteria = PI_SPEC_MAX_CRITERIA * PI_SPEC_CRITERION_MAX_CHARS;
  assert(
    PI_SPEC_SECTION_MAX_CHARS > widestCriteria,
    `reservation: the section ceiling exceeds the criteria it bounds (${PI_SPEC_SECTION_MAX_CHARS} > ${widestCriteria})`,
  );
  const ordinaryReservation = piSpecReservation("feature", ordinaryBody, "d");
  assert(
    ordinaryReservation >=
      renderPiSpecSection(piSpecFromDraft(ordinaryDraft)!).length &&
      ordinaryReservation < PI_SPEC_SECTION_MAX_CHARS + 2 + PI_SPEC_OMISSION_LINE_MAX_CHARS,
    "reservation: short criteria pay a criteria-derived bound, not the full ceiling",
  );
  assert(
    codeAppendReservation(undefined, "feature", ordinaryDraft) === ordinaryReservation,
    "reservation: the fitter's hold-back IS the block's reservation when no provenance is filed",
  );
}

{
  // The inequality the fitter actually relies on. It compares the drafted body
  // against `BODY_BUDGET - reserve`, so the FINAL body — draft plus everything
  // appended after the fitter — stays under BODY_BUDGET, inside FORGE_BODY_MAX.
  // (The old form `BODY_BUDGET + reserve <= FORGE_BODY_MAX` measured a sum no
  // code path ever produces, and no bound would satisfy it: `BODY_BUDGET` is
  // already 4,096 under the cap and the reservation is larger than that.)
  const reserve = codeAppendReservation(undefined, "feature", ordinaryDraft);
  const maxDraft = BODY_BUDGET - reserve;
  assert(
    maxDraft > 0,
    `budget: the reservation leaves the fitter a draft to fit (${reserve} < ${BODY_BUDGET})`,
  );
  assert(
    maxDraft + reserve <= BODY_BUDGET && BODY_BUDGET < FORGE_BODY_MAX,
    `budget: max draft + reservation <= BODY_BUDGET <= the forge cap (${maxDraft} + ${reserve} <= ${BODY_BUDGET} < ${FORGE_BODY_MAX})`,
  );
}

{
  // Fail closed: a body over the forge cap is refused, whichever path tried to
  // file it. The fitter's own ceiling is BODY_BUDGET, so a body of the issue's
  // 61,476-character sample size is not a fitter output — the check that stands
  // between a too-large body and the forge is this one.
  const atCap = "x".repeat(FORGE_BODY_MAX);
  assert(
    validateFinalSpec("t", atCap, undefined).ok === true,
    "fail-closed: a body exactly at the forge cap is not refused",
  );
  const over = validateFinalSpec("t", `${atCap}x`, undefined);
  assert(
    over.ok === false && over.problems.some((p) => p.includes(`${FORGE_BODY_MAX}`)),
    `fail-closed: one character over the cap is refused (got ${JSON.stringify(over.problems)})`,
  );
}

{
  // MEASURED, not algebraic. The reservation is derived from the drafted criteria,
  // and what makes it honest is that it covers what the driver can actually append
  // after the fitter ran: the
  // widest filable render (`piSpecReservation` must cover `PI_SPEC_SECTION_MAX_CHARS`,
  // which `placePiSpecSection` measures and refuses above) AND the longest omission
  // line an omitted filing carries. Both bounds are paid for; widening the criterion
  // bound without paying for it fails the render row below.
  // (a) The widest block the mapper can file: every criterion at exactly the bound,
  // every unit a character JSON doubles (a quote or a backslash), so the render is at
  // its ceiling rather than an easy case.
  const widest = Array.from({ length: PI_SPEC_MAX_CRITERIA }, (_, i) => {
    const prefix = `c${i + 1}`;
    const rest = PI_SPEC_CRITERION_MAX_CHARS - prefix.length;
    const pairs = '"\\'.repeat(Math.floor(rest / 2));
    return `${prefix}${pairs}${rest % 2 ? "x" : ""}`;
  });
  assert(
    widest.every((b) => b.length === PI_SPEC_CRITERION_MAX_CHARS),
    "reservation: every widest-case criterion sits exactly at the bound",
  );
  const widestBody = draftBody([...widest, "one more so the size band is L"]);
  const reservation = piSpecReservation("feature", widestBody, "d");
  const placed = placePiSpecSection(widestBody, "feature", "d");
  assert(
    placed.omitted === undefined,
    `reservation: the widest-case body still files a block, not an omission (got ${JSON.stringify(placed.omitted)})`,
  );
  // The render the placement writes is the width the fitter never sees, so it is the
  // width the hold-back must cover. `startsWith` is what makes the inequality about
  // the FILED body: it proves the measured render is the bytes actually appended, so
  // the row cannot be satisfied by a re-derivation the placement never used.
  const section = renderPiSpecSection(
    piSpecFromDraft({ type: "feature", body: widestBody, title: "d" })!,
  );
  // The filed body opens with the render's own bytes (the placement collapses only
  // the blank run between the block and the prose beneath it), and the render's tail
  // is the readiness note — at its widest when every rule fails, clipped to the note
  // bound. So the render is the width the hold-back must cover, and the row below is
  // the inequality the fitter's criteria-derived reservation is judged by.
  // The ceiling is not decorative: `placePiSpecSection` measures this same render and
  // omits the block when it exceeds the ceiling, so tightening the ceiling below what
  // the mapper can produce silently drops real specs. Measured against it, the row is
  // red when the ceiling no longer matches the render.
  assert(
    section.length > PI_SPEC_SECTION_MAX_CHARS - 1000 &&
      section.length <= PI_SPEC_SECTION_MAX_CHARS,
    `reservation: the widest render sits in the band the enforced ceiling leaves it (${section.length} vs ${PI_SPEC_SECTION_MAX_CHARS})`,
  );
  const fenceEnd = section.lastIndexOf("```") + 3;
  // The note's ceiling, spelled with the constants this module exports: at most three
  // failed rules of 120 chars each joined by "; ", inside its prefix and newlines.
  const noteMax = 2 + PI_SPEC_READINESS_PREFIX.length + 1 + 3 * 120 + 2 * 2 + 1;
  assert(
    placed.body.startsWith(section.slice(0, fenceEnd)) &&
      section.length - fenceEnd <= noteMax,
    "reservation: the filed body opens with the render's own bytes, the rest bounded by the note",
  );
  assert(
    section.length <= reservation,
    `reservation: the WIDEST filable render fits the hold-back the fitter pays (${section.length} <= ${reservation})`,
  );

  // (b) The other thing appended post-fit: the omission line. Measured on a body the
  // mapper refuses, so the reason is as long as the mapper makes it.
  // The reason is the widest field of the line: every offender named, each longer
  // than the bound, and no rule left unfailed (a readiness note with every rule
  // listed is as long as a readiness note gets).
  const many = Array.from({ length: 8 }, () => "x".repeat(PI_SPEC_CRITERION_MAX_CHARS + 1));
  const omitted = placePiSpecSection(draftBody(many), "feature", "d");
  const line = omitted.body.split("\n").find((l) => l.startsWith(PI_SPEC_OMISSION_PREFIX)) ?? "";
  assert(
    line.length > 0 && line.length <= PI_SPEC_OMISSION_LINE_MAX_CHARS,
    `reservation: the longest omission line fits the bound it is held back for (${line.length} <= ${PI_SPEC_OMISSION_LINE_MAX_CHARS})`,
  );
  assert(
    line.length > PI_SPEC_OMISSION_PREFIX.length + 10,
    `reservation: the omission row measured a real line, not a stub (${line.length})`,
  );
}

{
  // The bound itself, pinned: it is the number the issue raised, and every row here
  // derives its fixtures from it, so a silent move would quietly re-arm (or disarm)
  // them all. One line, so the number is stated exactly once in the test tree.
  assert(
    PI_SPEC_CRITERION_MAX_CHARS === 500,
    `bound: the criterion bound is the value the issue set (got ${PI_SPEC_CRITERION_MAX_CHARS})`,
  );
  // The bound has ONE spelling. When it was raised from 200 to 500, four prose sites
  // kept the old literal and each read as a fact about a bound nothing else states —
  // the failure this row prevents. Nothing outside the constant's own definition may
  // state a criterion length as a number; `criterionBoundLiteral` reads the file for
  // a length claim beside a criterion word, so widening the bound in the constant and
  // leaving prose behind fails here rather than in a review round.
  const stale = criterionBoundLiterals();
  assert(
    stale.length === 0,
    `bound: no site restates the criterion bound as a literal other than its definition (found ${JSON.stringify(stale)})`,
  );
  // Canary: the census really reads these files — the current bound appears once it
  // is written as a literal, so an empty result above is a clean scan, not a gap.
  assert(
    scanForBoundLiterals("criteria at 200 units each").length === 1,
    "bound canary: the census finds a stale literal beside a criterion word (the scan is not vacuous)",
  );
}

{
  // The drafter is TOLD the bound, in both places an acceptance-criterion item is
  // chartered: the feature AC angle's charter and the shared reporter prompt's kind
  // menu. Both interpolate the constant, so each must carry its digits — a prompt
  // that dropped the sentence, or a bound the prompts never caught up with, leaves
  // the drafter writing criteria the block then refuses, and the only signal is a
  // filed ticket with no spec block.
  const digits = String(PI_SPEC_CRITERION_MAX_CHARS);
  assert(
    FEATURE_AC_CHARTER.includes(digits) &&
      PLAN_REPORTER_PROMPT.includes(`at most ${digits} characters`),
    `prompts: both drafter-facing sites state the bound from the constant (${FEATURE_AC_CHARTER.includes(digits)}, ${PLAN_REPORTER_PROMPT.includes(`at most ${digits} characters`)})`,
  );
}

/** Every prose site that states a criterion length as a number, excluding its definition. */
function criterionBoundLiterals(): string[] {
  const files = [
    "extension/src/plan-pi-spec.ts",
    "extension/src/pi-spec-map.ts",
    "extension/src/plan-angles.ts",
    "extension/src/plan-driver-phase3.ts",
    "docs/lean.md",
  ];
  return files.flatMap((f) => {
    const text = readFileSync(path.join(REPO_ROOT, f), "utf8");
    // The constant's own definition is the one place a number belongs.
    const body = f.endsWith("pi-spec-map.ts") ? text.replace(/export const CRITERION_MAX_CHARS = \d+;/, "") : text;
    return scanForBoundLiterals(body).map((m) => `${f}: ${m}`);
  });
}

/** A length stated beside a criterion word, in either direction. */
function scanForBoundLiterals(text: string): string[] {
  return text
    .split("\n")
    .filter((l) => /criteri|criteria/i.test(l))
    .flatMap((l) => {
      const m = l.match(/\b(\d{2,4})[ -](?:char|character|unit)s?\b/i) ?? null;
      const other = /\b(?:at|to|of|over|under)\s+(\d{2,4})\b[^\n]*criteri/i.exec(l);
      const found = m?.[1] ?? other?.[1];
      return found === undefined || Number(found) === PI_SPEC_CRITERION_MAX_CHARS
        ? []
        : [l.trim().slice(0, 80)];
    });
}

console.log(`${specExit() === 0 ? "PASS" : "FAIL"} test-plan-criterion-budget`);
process.exit(specExit());
