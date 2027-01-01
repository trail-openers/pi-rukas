#!/usr/bin/env bun
/**
 * pi-spec-map — the shared bullets→`PiSpec` mapping.
 *
 * `/plan` and `work-lean`'s spec-intake both map plain-language bullets onto the
 * contract, and the point of the shared leaf is that they cannot disagree. So
 * this file pins the BOUNDS the mapper enforces (they are what `plan-pi-spec.ts`
 * reserves its budget against and what `readiness` later judges), and pins that
 * `lean/` can reach the mapper without reaching `/plan`.
 *
 * The round-trip case is the load-bearing one: `work-lean` validates a derived
 * spec by `parsePiSpec(renderPiSpec(spec))` deep-equaling the spec, so a mapping
 * whose output the parser cannot read back is a contract no run can execute.
 */

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { GUARD_MAX } from "../src/lean/derive-guards.ts";
import { DERIVE_MAX_CRITERIA } from "../src/lean/spec-derive.ts";
import { parsePiSpec, readiness, renderPiSpec } from "../src/lean/spec.ts";
import {
  CRITERION_MAX_CHARS,
  MAX_CRITERIA,
  PROBLEM_MAX_CHARS,
  SIZE_MEDIUM_MAX,
  clip,
  criterionText,
  mappingDisagrees,
  neutraliseFenceRuns,
  piSpecFromBullets,
  problemText,
  sizeOf,
} from "../src/pi-spec-map.ts";

let failed = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`\u2713 ${msg}`);
  else {
    console.error(`\u2717 ${msg}`);
    failed = 1;
  }
}

// ── The mapping's shape.
{
  const spec = piSpecFromBullets("the retry helper gives up too early", [
    "retries a transient failure twice",
    "gives up after the configured ceiling",
    "names the ceiling in the error",
    "a fourth bullet that sizes it M",
  ]);
  assert(spec !== undefined, "a problem and bullets yield a spec");
  assert(
    spec?.criteria.map((c) => c.id).join(",") === "AC1,AC2,AC3,AC4",
    `ids are positional AC1… (got ${JSON.stringify(spec?.criteria.map((c) => c.id))})`,
  );
  assert(
    spec?.criteria.every((c) => c.verify === "test") === true,
    "every criterion is verify: test",
  );
  assert(
    spec?.criteria.every((c) => c.command === undefined) === true,
    "no criterion carries a command — neither producer may make one executable",
  );
  assert(spec?.scope === undefined, `no scope is invented (got ${JSON.stringify(spec?.scope)})`);
  assert(spec?.size === "M", `four criteria size M (got ${String(spec?.size)})`);
}

// ── Nothing to contract is undefined, never an empty block.
for (const [problem, bullets, label] of [
  ["", ["a bullet"], "no statement"],
  ["   ", ["a bullet"], "a blank statement"],
  ["a problem", [], "no bullets"],
] as const) {
  assert(
    piSpecFromBullets(problem, bullets) === undefined,
    `${label}: undefined, so no empty contract is ever filed`,
  );
}

// ── The bounds.
{
  const longCriterion = "x".repeat(CRITERION_MAX_CHARS + 1);
  assert(
    criterionText(longCriterion).length === CRITERION_MAX_CHARS &&
      criterionText(longCriterion) !== longCriterion,
    `a criterion past the bound is cut to exactly ${CRITERION_MAX_CHARS} and differs from its input (got ${criterionText(longCriterion).length})`,
  );
  const marker = "\u2026";
  const clipped = problemText("x".repeat(PROBLEM_MAX_CHARS + 1));
  assert(
    clipped.length === PROBLEM_MAX_CHARS &&
      clipped.endsWith(marker) &&
      !clipped.slice(0, -1).includes(marker) &&
      problemText("x".repeat(PROBLEM_MAX_CHARS)) === "x".repeat(PROBLEM_MAX_CHARS),
    `the problem past its bound ends at the marker with the field exactly at ${PROBLEM_MAX_CHARS} units (marker included), and at the bound it is carried unchanged (got ${clipped.length})`,
  );
  const many = piSpecFromBullets(
    "p",
    Array.from({ length: 40 }, (_, i) => `b${String(i)}`),
  );
  assert(
    many?.criteria.length === MAX_CRITERIA,
    `at most ${MAX_CRITERIA} criteria embed (got ${String(many?.criteria.length)})`,
  );
  assert(many?.size === "L", `size counts the ORIGINAL 40, so L (got ${String(many?.size)})`);
  assert(
    sizeOf(3) === "S" && sizeOf(4) === "M" && sizeOf(8) === "M" && sizeOf(9) === "L",
    "the band boundaries are 3 and 8",
  );
}

// ── The boundary clip: whole words, a whole code span, the marker inside the bound.
{
  const marker = "\u2026";
  const at = (unit: string, units: number) => unit.repeat(units);
  // Prefix 100 units, then 10-unit "looooooooong" tokens every 11 units: 199
  // sits inside a token and is never a boundary (a word end sits at even
  // offsets), so a raw slice there cuts mid-word by construction — the row is
  // red on the raw-slice mutant and green on any boundary-aware clip.
  const sentence =
    "the driver files a contract that reads as a fragment. " +
    "tail " +
    "x".repeat(12) +
    " " +
    "looooooooong".repeat(1) +
    " looooooooong".repeat(60);
  // The clip is idempotent because a clipped field is short enough for the
  // carried-unchanged path, not because re-entry is a no-op — so the assertion
  // reads the inner call as the input it really is.
  const clippedSentence = problemText(sentence);
  assert(
    clippedSentence.length <= PROBLEM_MAX_CHARS && clippedSentence.endsWith(marker),
    `AC1: a long problem ends at the marker inside the bound (got ${clippedSentence.length})`,
  );
  const before = clippedSentence.slice(0, -marker.length);
  assert(
    before === sentence.slice(0, before.length) &&
      sentence[before.length] === " " &&
      sentence[before.length - 1] !== " ",
    `AC1: the clip keeps whole words — the retained head ends in letters and the next source character is a space (never a cut inside a token, never a space before the marker) (got ${JSON.stringify(before.slice(-16))} then ${JSON.stringify(sentence.slice(before.length, before.length + 13))})`,
  );
  // The 200-unit raw slice keeps unit 199 — `n`, the middle of the token that
  // starts at 187 — where the boundary clip cuts: a raw slice is mid-word here
  // by construction, which is what makes the boundary rows above red on it.
  assert(
    sentence[PROBLEM_MAX_CHARS - 1] === "n" && sentence[PROBLEM_MAX_CHARS - 2] === "o",
    `AC3: the raw 200-unit cut lands INSIDE the straddling token (units before the bound are its middle), so the boundary rows are red on a raw-slice mutant by construction (got ${JSON.stringify(sentence.slice(PROBLEM_MAX_CHARS - 6, PROBLEM_MAX_CHARS + 5))})`,
  );
  const spanStraddle =
    "the pi-spec block has " +
    "a name here " +
    "`" +
    at("code", PROBLEM_MAX_CHARS) +
    "` tail words";
  const clippedSpan = problemText(spanStraddle);
  assert(
    clippedSpan.length <= PROBLEM_MAX_CHARS &&
      clippedSpan.endsWith(marker) &&
      ((clippedSpan.match(/(?<!`)`(?!`)/g) ?? []).length % 2 === 0),
    `AC1: a bound that lands inside a backtick code span backs off before the span — no open span survives the clip (got ${JSON.stringify(clippedSpan)})`,
  );
  const escaped = problemText('a"b\\c '.repeat(80));
  assert(
    escaped.length <= PROBLEM_MAX_CHARS &&
      escaped.endsWith(marker) &&
      !escaped.slice(0, -1).endsWith("\\") &&
      JSON.parse(`{"problem":${JSON.stringify(escaped)}}`).problem === escaped,
    `AC1/AC2: a clip never lands between a backslash and the character it escapes, and the field still serialises as valid JSON`,
  );
  assert(
    problemText("x".repeat(PROBLEM_MAX_CHARS + 1)) ===
      problemText(problemText("x".repeat(PROBLEM_MAX_CHARS + 1))),
    "AC1: the clip is idempotent — re-clipping a clipped problem changes nothing",
  );
  // The wordy fixture is the boundary path's own output; a fix that altered the
  // retained head on re-entry (e.g. re-stripping before the marker) fails here
  // where the uniform "x" fixture stays blind.
  assert(
    problemText(clippedSentence) === clippedSentence,
    `AC1: the clip is idempotent on the wordy boundary fixture (got ${JSON.stringify(problemText(clippedSentence).slice(-14))} vs ${JSON.stringify(clippedSentence.slice(-14))})`,
  );
  // Units 198–199 are `on` — the middle of the token that runs 187–199 — so a
  // raw 200-unit slice has no space at its end: it cannot satisfy the whole-word
  // row above, which is what makes that row red on the raw-slice mutant.
  assert(
    sentence[PROBLEM_MAX_CHARS - 2] === "o" && sentence[PROBLEM_MAX_CHARS - 1] === "n",
    `AC3: this fixture's raw 200-unit slice ends mid-token — not at a word boundary — so a raw-slice clip cannot satisfy the whole-word row above (got ${JSON.stringify(sentence.slice(PROBLEM_MAX_CHARS - 12, PROBLEM_MAX_CHARS + 3))})`,
  );
  // The unbounded trailing-punctuation strip walks back through a delimiter
  // run of any length when the double backoff leaves the run's own space at
  // the tail: this head strips to nothing on the unbounded strip and the
  // fallback hands the field back with the dangling space in it — the field
  // must keep content, never a bare marker, and never a space before the
  // marker, at most the bound.
  const punctOnly = problemText(`${at("!", PROBLEM_MAX_CHARS - 2)} ${at("!", 220)}`);
  assert(
    punctOnly.length > 1 &&
      punctOnly !== marker &&
      punctOnly.length <= PROBLEM_MAX_CHARS &&
      punctOnly.endsWith(marker) &&
      !punctOnly.slice(0, -marker.length).endsWith(" "),
    `AC1: a punctuation-only descriptor keeps real content and no space before the marker — never a bare marker or an empty field (got ${JSON.stringify(punctOnly.slice(-6))})`,
  );
  // An unmatched single backtick the backoff cannot retreat past (no space
  // before it) reaches the plain clip() fallback, whose raw slice can open a
  // span it never closes — the guarantee must hold on every path, fallbacks
  // included, so the row feeds a backtick-led token and checks the field.
  const backtickToken = problemText(`\`${at("a", PROBLEM_MAX_CHARS + 50)}`);
  assert(
    backtickToken.length <= PROBLEM_MAX_CHARS &&
      ((backtickToken.match(/(?<!`)`(?!`)/g) ?? []).length % 2 === 0),
    `AC1: a backtick-led token with no space before the offending backtick files no unmatched single backtick (got ${JSON.stringify(backtickToken.slice(0, 12))})`,
  );
  // "a" + the astral run puts the plain cut between a pair's two units: the
  // fallback reuses clip(), so the orphaned high surrogate is dropped, never kept.
  // The bound is an EXACT 200: a 199-unit clip mutant (the marker counted twice)
  // has to fail this row, and the surrogate-pair regex below is what makes the
  // row reject a raw slice that kept a dangling half of a pair.
  const astral = problemText(`a${at("\ud83e\uddea", PROBLEM_MAX_CHARS + 300)}`);
  assert(
    astral.length === PROBLEM_MAX_CHARS &&
      astral.endsWith(marker) &&
      !/(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(astral) &&
      !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(astral),
    "AC1: with no word boundary at all the clip falls back to the plain cut plus marker, never a split surrogate pair or a zero-length field",
  );
}

// ── Whitespace and control characters collapse to one line.
{
  const spec = piSpecFromBullets("a\n problem\twith\nruns", ["  a\n  bullet\twith\vruns  "]);
  assert(
    spec?.problem === "a problem with runs",
    `the problem collapses to one line (got ${JSON.stringify(spec?.problem)})`,
  );
  assert(
    spec?.criteria[0]?.text === "a bullet with runs",
    `a bullet collapses to one line (got ${JSON.stringify(spec?.criteria[0]?.text)})`,
  );
}

// ── Fence runs are disarmed BEFORE the clip, and the block still reads back.
{
  const fenced = "run ```bun test``` and it exits 0";
  const neutralised = neutraliseFenceRuns(fenced);
  assert(
    neutralised.length === fenced.length,
    `neutralising is 1:1 in width (got ${neutralised.length} for ${fenced.length})`,
  );
  assert(neutralised.includes("```") === false, "a 3-run cannot survive neutralisation");
  assert(!/`/.test(neutraliseFenceRuns("~~~")), "a tilde run is disarmed too");
  assert(
    neutraliseFenceRuns("run `bun test` here") === "run `bun test` here",
    "a single backtick is left alone — it cannot fence anything",
  );
  const spec = piSpecFromBullets("the `problem` with ~~~~ fences", [
    fenced,
    "a tilde run ```` inside ~~~~ a bullet",
    "a path `extension/src/lean/spec.ts` is quoted",
  ]);
  if (spec === undefined) {
    assert(false, "a fence-bearing reply yields a spec");
  } else {
    const rendered = renderPiSpec(spec);
    const back = parsePiSpec(rendered);
    assert(
      back.ok && JSON.stringify(back.spec) === JSON.stringify(spec),
      `parsePiSpec(renderPiSpec(spec)) deep-equals the spec even with backtick runs (got ${back.ok ? "a different spec" : back.reason})`,
    );
    assert(
      readiness(spec).length === 0,
      `…and readiness passes it (got ${JSON.stringify(readiness(spec))})`,
    );
    // A clip that landed mid-stand-in would leave a real backtick at the tail;
    // the width-preserving order is what makes that impossible.
    for (const c of spec.criteria) {
      assert(
        !c.text.endsWith("`") || !c.text.endsWith("```"),
        `criterion text does not end in a live fence run (${JSON.stringify(c.text.slice(-8))})`,
      );
    }
  }
}

// ── A bullet whose CLIP took something is detectable by the caller's guard:
// `criterionText` is idempotent-stable against its own neutralised form, which is
// how `placePiSpecSection` decides a bullet was cut.
{
  const whole = "a".repeat(CRITERION_MAX_CHARS);
  assert(criterionText(whole) === whole, "a bullet exactly at the bound is not cut");
  const over = "a".repeat(CRITERION_MAX_CHARS + 1);
  assert(
    criterionText(over) === whole && criterionText(over).length === CRITERION_MAX_CHARS,
    "a bullet past the bound IS cut, and visibly: one unit taken, the rest returned byte for byte",
  );
}

// ── clip never splits a surrogate pair.
{
  const astral = "😀".repeat(3) + "a".repeat(CRITERION_MAX_CHARS);
  const cut = clip(astral, CRITERION_MAX_CHARS);
  assert(cut.length <= CRITERION_MAX_CHARS, "clip honours its bound in code units");
  assert(
    !/[\ud800-\udbff]$/.test(cut),
    "a trailing high surrogate is dropped rather than left dangling",
  );
}

// ── `mappingDisagrees` is what a persisted contract is checked against: only what
// the mapper itself enforces, so it cannot refuse a contract the mapper produces.
{
  const built = piSpecFromBullets(
    "p",
    Array.from({ length: 12 }, (_, i) => `b${String(i)}`),
  );
  assert(
    built !== undefined && mappingDisagrees(built) === undefined,
    "a spec the mapper produced never disagrees with the mapper — 12 bullets and all",
  );
  const mk = (n: number, size: "S" | "M" | "L") => ({
    criteria: Array.from({ length: n }, (_, i) => ({
      id: `AC${String(i + 1)}`,
      text: `c${String(i)}`,
      verify: "test" as const,
    })),
    size,
  });
  assert(
    mappingDisagrees(mk(9, "L")) === undefined,
    "a 9-criterion block honestly stamped L agrees with the mapper — whether that is too big for one run is `readiness`'s call, not this leaf's",
  );
  assert(
    mappingDisagrees(mk(9, "M"))?.includes("stamped") === true,
    "…but the same count stamped M is refused: a mapping counts the embedded criteria, so the band is derived, not declared",
  );
  assert(
    mappingDisagrees(mk(13, "L")) !== undefined,
    "…but a count past the embedding ceiling is, whatever band it carries",
  );
  assert(
    mappingDisagrees(mk(2, "M"))?.includes("stamped") === true,
    "…and a band that disagrees with the count names the stamp",
  );
}

// ── The derive and guard ceilings are the top of the M band, below the plan cap.
assert(
  DERIVE_MAX_CRITERIA === GUARD_MAX && GUARD_MAX === SIZE_MEDIUM_MAX,
  `derive, guard and M-band ceilings agree (${DERIVE_MAX_CRITERIA}/${GUARD_MAX}/${SIZE_MEDIUM_MAX})`,
);
assert(
  GUARD_MAX < MAX_CRITERIA && sizeOf(GUARD_MAX) === "M" && sizeOf(GUARD_MAX + 1) === "L",
  `the shared ceiling stays below the plan ceiling and at the M/L boundary (${GUARD_MAX} < ${MAX_CRITERIA})`,
);

// ── The leaf rule: this module imports only ./lean/spec.ts, and lean/ never
// reaches /plan through it. A leaf that gained an import would let `lean/` pull
// the whole drafting stack (model calls, forge, vipune) into the engine.
{
  const src = readFileSync(path.join(import.meta.dirname, "..", "src", "pi-spec-map.ts"), "utf8");
  const imports = [...src.matchAll(/^import[\s\S]*?from "([^"]+)";/gm)].map((m) => m[1] as string);
  assert(
    imports.every((i) => i === "./lean/spec.ts"),
    `pi-spec-map imports only ./lean/spec.ts (got ${JSON.stringify(imports)})`,
  );
  const leanDir = path.join(import.meta.dirname, "..", "src", "lean");
  // Only the /plan drafting stack (and vipune) is out of bounds for `lean/` — the
  // forge modules are a separate matter: the lean steps already read the forge
  // through `lean/io.ts`. This gate exists for the one edge the brief forbids,
  // namely `lean/` reaching /plan's exec/vipune/forge stack through the mapper.
  const reachers = readdirSync(leanDir)
    .filter((f) => f.endsWith(".ts"))
    .filter((f) => /from "..\/plan-|vipune/.test(readFileSync(path.join(leanDir, f), "utf8")));
  assert(
    reachers.length === 0,
    `no module under src/lean imports a /plan drafting module or vipune (got ${JSON.stringify(reachers)})`,
  );
}

process.exit(failed);
