/**
 * work-driver-verify-rust — the Rust/cargo READER dialect of the failure-line
 * vocabulary: what a cargo/libtest line says about which TEST failed, and
 * which lines are too generic to name one.
 *
 * Split out of `work-driver-verify-shapes.ts` along the natural seam
 * (AGENTS.md §12 file-size cap): that module's own header reserves it for the
 * TABLE DATA — the shape entries, their priority order, the pre-veto exemption
 * pair. The #2341 fix wave added the predicates that have to SCAN a whole
 * stream and decide, per test name, whether the run reported it as PASSING
 * ({@link panicIsCapturedPrint}) or reported it AT ALL
 * ({@link panicCanExcuseChange}) — stream-scanning LOGIC, which does not
 * belong in the data module and which pushed it past the cap. The direction
 * stays one-way (shapes → here for the dialect regexes; failures → here for
 * the predicates; nothing here imports either), which is what keeps the module
 * graph a DAG.
 *
 * The rules this seam owns, each of which was a real defect (#2341):
 *
 *   - a panic header names its OWN test, and a `#[should_panic]` print from a
 *     passing test is the identical shape — the veto is name-correlated;
 *   - cargo's target-level `error:` summaries and the location-less rustc
 *     `error[E…]` lines are byte-identical across different failures, so they
 *     name no check and buy no "SAME assertion" claim;
 *   - a panic header clipped past its identity compares as NOTHING (`null`),
 *     never by falling back to substring containment.
 *
 * What this seam does NOT own is the panic HEADER. The five header regexes
 * (`RUST_PANIC_OPEN_SRC`, `RUST_PANIC_RE`, `RUST_PANIC_GLOBAL_RE`,
 * `RUST_PANIC_HEADER_FORM`, `PANIC_HEADER_LOOK_RE`), the name reader, the
 * anywhere-in-text recognizer and the per-thread id normaliser live in
 * `work-driver-verify-header-leaf.ts`; this module imports them and
 * `work-driver-verify-failures.ts` re-exports them from there, so that module's
 * vocabulary surface and its call sites do not change. A header is spelled in
 * exactly one file: this one asks questions OF a header, it never decides what
 * one is.
 */

/**
 * libtest's per-test verdict line, with the test NAME and its verdict both
 * captured. The name group is the WHOLE span between `test ` and ` ... `,
 * compared with `===`, so `a::t` is answered for by neither `a::t2` nor
 * `a::t::nested`, and a doctest's SPACED verdict path
 * (`test src/lib.rs - name (line 3) ... ok`) is read rather than silently
 * unmatched — a `\S+` group there would make that whole class undecidable, and
 * `test-verify-rust-veto-sweep.ts` carries one capture case with such a path so
 * the re-spell goes red. This line is the ONLY evidence
 * {@link panicIsCapturedPrint} and {@link panicCanExcuseChange} consult, and
 * each line speaks for exactly one test.
 *
 * The whole span is what libtest PRINTS, decoration included — a passing
 * `#[should_panic]` test's line carries ` - should panic` while its OWN panic
 * header does not. The fold that makes the two comparable lives in
 * {@link perTestVerdictLine}, the ONE reader of this regex.
 */
const LIBTEST_PER_TEST_VERDICT_RE = /^test\s+(.+?)\s+\.\.\.\s+(ok|FAILED)\b/;

/**
 * libtest's decoration on a `#[should_panic]` test's OWN verdict line, anchored
 * at the END of the captured name span (which stops before ` ... `), so it comes
 * off a name and never off a message or a path. A unit-test name cannot carry it
 * (Rust identifiers have no spaces) and a doctest name always ends in ` (line N)`,
 * so the only name this changes is one libtest itself decorated — the class whose
 * captured print the quote veto exists to refuse. Folding it therefore only ADDS
 * refusals for real streams; leaving it in made a passing should_panic capture
 * have no verdict line at all, which {@link panicIsCapturedPrint} answers `false`
 * for — the #746/#798 silent quote — and which is why
 * {@link changePanicsAreBaseFailures} never took its documented SKIP for the class.
 */
const LIBTEST_SHOULD_PANIC_DECORATION_RE = / - should panic$/;

/**
 * The name/verdict pair ONE line reports, or `undefined` when the line is not a
 * per-test verdict line. THE reader of {@link LIBTEST_PER_TEST_VERDICT_RE}: the
 * join guard and both views below go through it, so the monotone, the
 * non-monotone and the join decision cannot hold a decoration the other folds
 * (or fails to), which is the disagreement this module's header forbids.
 */
function perTestVerdictLine(line: string): { name: string; ok: boolean } | undefined {
  const m = LIBTEST_PER_TEST_VERDICT_RE.exec(line.trim());
  const printed = m?.[1];
  if (m === null || printed === undefined) return undefined;
  return { name: printed.replace(LIBTEST_SHOULD_PANIC_DECORATION_RE, ""), ok: m[2] === "ok" };
}

/**
 * The verdict libtest's per-test lines report for the EXACT `name` — `"ok"`
 * MONOTONICALLY (any `ok` wins, so a later `FAILED` for the same name cannot
 * unshield an earlier passing capture), `"FAILED"` when the name was seen
 * failing and never ok, `undefined` when NO per-test line names it. One scan
 * and one rule for both predicates below: they may never disagree about what
 * the stream said about a name.
 */
function perTestVerdictFor(stream: string, name: string): "ok" | "FAILED" | undefined {
  let verdict: "ok" | "FAILED" | undefined;
  for (const raw of stream.split("\n")) {
    const seen = perTestVerdictLine(raw);
    if (seen === undefined || seen.name !== name) continue;
    if (seen.ok) return "ok";
    verdict ??= "FAILED";
  }
  return verdict;
}

/**
 * The ONE question the `#[should_panic]` QUOTE gate asks (#2341): does the
 * stream report this `thread '<name>' panicked at …` print's OWN test as
 * passing? Its ONLY admissible evidence is one per-test verdict line for the
 * header's exact name, and it is the quote's only gate — the excuse has its own
 * rule ({@link panicCanExcuseChange}).
 * `true` means quoting it would be the #746/#798 class — a confident wrong
 * answer where honest absence was the truth. The directions are NOT
 * symmetric: `(no specific assertion could be extracted)` is loud, visible, and
 * costs one round, while a wrong quote spends the cycle's one corrective round
 * on a test that passes (silent, unrecoverable) — so every ambiguity resolves
 * toward NOT quoting. The two gates stay independent: even a print this gate
 * did not refuse cannot excuse anything, because {@link panicCanExcuseChange}
 * asks its own question of the same lines.
 *
 * The predicate IS the observed-passing question, asked over the WHOLE stream,
 * never a window (a window's elision is what made the verdict invisible; that
 * was fix wave 4's defect). Two observations, one answer:
 *
 *   - OBSERVED PASSING — MONOTONE. ANY per-test verdict line whose name
 *     equals `name` (after libtest's ` - should panic` verdict-line
 *     decoration is folded off — {@link perTestVerdictLine}) and reads `ok`
 *     vetoes. Not the last word
 *     for the name: a stream holding `test x ... ok` and a later
 *     `test x ... FAILED` printed the same-named test TWICE (two crates of
 *     one workspace run the same name), and under last-word semantics the
 *     later FAILED unshielded the FIRST test's passing capture — the exact
 *     #746 fold. Any-ok only ever ADDS refusals (the loud direction).
 *   - OBSERVED FAILING OR NOT REPORTED. With no `ok` line for the exact name —
 *     a `FAILED` line and no `ok`, or no verdict line at all — the answer is
 *     `false`, whatever surrounds the header. A `FAILED` verdict attributes a
 *     real failure to this name, so the print quotes; with NO verdict for the
 *     name there is simply no evidence that the print belongs to a passing
 *     test, and the predicate does not infer one from the surroundings. The
 *     target-level tally describes the TARGET and the `---- <name> stdout ----`
 *     label names the block's own test — neither says which test printed this
 *     header, so neither may attribute it away. Guessing from either was the
 *     unsound step, and the loud-safe direction is the one already taken
 *     everywhere else in this predicate.
 *
 * WHAT THIS PREDICATE DOES NOT DECIDE (the current state of the dialect, not a
 * parse failure): a panic on a NON-TEST thread inside an otherwise green target
 * (`worker-3`, `tokio-runtime-worker`, `<unnamed>`) and a `#[should_panic]`
 * DOCTEST (header `thread 'main' (2273955) panicked at src/lib.rs:5:1:`, verdict
 * line `test src/lib.rs - name (line 3) ... ok`) name no test the run reported,
 * so this predicate does not veto them and their captured prints are QUOTED. The
 * ask is genuinely made now — a header carrying cargo's per-thread id parses and
 * its name reads, so these classes reach this predicate and are answered `false`
 * on the evidence, not skipped for being unreadable — and what the shipped code
 * does about them instead of guessing is {@link panicCanExcuseChange}: they stay
 * quotable to the operator and never excuse a failure the change added. Refusing
 * the QUOTE too needs cargo's per-target banner identity (`     Running unittests
 * src/main.rs (…)`, `   Doc-tests pkg`) — the one thing that separates an
 * enclosing run's aggregate verdict, or a sibling crate's verdict, from this
 * header's own test — and cargo prints those banners on STDERR while libtest
 * prints headers and verdict lines on STDOUT, which the exec layer concatenates
 * stdout-then-stderr, so no banner ever precedes the verdict lines it would have
 * to bind. Target-scoped verdict lookup is therefore not available on the
 * production stream and stays deferred with the two refusal classes above.
 * The same absence is what makes a workspace in which two
 * crates use the same test name DELIBERATELY OVER-REFUSE the second crate's
 * real panic (see OBSERVED PASSING: any ok for the name wins).
 *
 * The #1762 counterweight follows from the same rule: an early green STAGE
 * followed by a later binary dying as `main` has no `test main ... ok` line,
 * so that panic anchors and quotes.
 */
export function panicIsCapturedPrint(stream: string, name: string | undefined): boolean {
  if (name === undefined) return false;
  return perTestVerdictFor(stream, name) === "ok";
}

/**
 * #2341 — cargo's TARGET-LEVEL `error:` lines: the lines cargo prints about a
 * whole target or a whole test process, byte-identical across the different
 * tests that failed inside it (`error: test failed, to rerun pass \`--bin
 * nessie\``, `error: process didn't exit successfully: …(signal: 6, SIGABRT)`,
 * `error: 1 target failed:`, `error: build failed`, `error: failed to run
 * custom build command for \`nessie v0.1.0\``). They name a TARGET or a
 * PROCESS, never a check, so the rule IS the dialect the sentence list only
 * imitated: any line opening in cargo's `error:` dialect that carries NEITHER
 * a file location NOR an identity code is target-level. That is what the
 * table's own `diagnostic` arm cannot decide on its own — that arm is one
 * regex over four unrelated compiler dialects and treats every `error:` line
 * as naming a check, which is how a generic line below the last panic both
 * stole the evidence anchor and became "the assertion at base", and how two
 * different Rust tests once compared as the SAME assertion.
 *
 * The two lookaheads are what keeps this from eating real evidence, and they
 * are NOT symmetric — the asymmetry is the rule: a file LOCATION is searched
 * for anywhere on the line (`src/a.rs:91:5`, `--> src/a.rs:9:5`,
 * `src/a.ts(9,5)`), because a diagnostic prints its location wherever the
 * gate laid it out; an identity CODE is checked only at the position right
 * after the opening `error:` token (`error[E0308]`, `error TS2345`), because
 * that position is where the COMPILER dialects print their own verdict, while
 * a code quoted later sits in cargo's target-level prose — which stays
 * target-level. A line whose identity code leads therefore stays a
 * `diagnostic` (or, location-less, `diagnostic-unlocated` — see the table);
 * a location-less, code-leading-free prose line names no check and does not
 * earn the quote — the handoff reports honest absence instead.
 *
 * #2341 fix wave (H2) and F1 / fix wave 4 (H4) — both alternatives are ONE
 * string source each: `FILE_LOCATION_SRC` is asked by this lookahead AND by
 * the location-less code-diagnostic test below, `DIAGNOSTIC_IDENTITY_SRC` by
 * this lookahead, that same test, AND by the table's `DIAGNOSTIC_RE`.
 * Two regex literals spelling "has a file location" or
 * "carries an identity code" differently is how the readers drift apart about
 * which lines name a check — H4 was exactly that drift, a private
 * `/error\[E\d+\]/` copy that let the tsc dialect through the rule built to
 * refuse it.
 */
const FILE_LOCATION_SRC = String.raw`\S+\.[A-Za-z]{1,6}:\d+|-->\s*\S+|\S+\([\d,]+\)`;
const HAS_FILE_LOCATION_RE = new RegExp(FILE_LOCATION_SRC);

/**
 * The identity arms of the driver's `diagnostic` dialect — rustc's error code
 * and tsc's — as the ONE source asked by the table's `DIAGNOSTIC_RE`
 * (`work-driver-verify-shapes.ts`) and by the target-summary lookahead above
 * (#2341 F1): whether a line carries a code that identifies the failed check
 * has exactly one answer across the table.
 */
export const DIAGNOSTIC_IDENTITY_SRC = String.raw`error\[E\d+\]|\bTS\d{4,}\b`;

export const CARGO_TARGET_SUMMARY_RE = new RegExp(
  String.raw`^error:?\s+(?![^\r\n]*(?:${FILE_LOCATION_SRC}))(?!(?:${DIAGNOSTIC_IDENTITY_SRC}))`,
);

/**
 * #2341 fix wave (H2) / fix wave 4 (H4) — an identity-code diagnostic line
 * (`error[E0308]: …`, `error TS2345: …`) WITHOUT a location. cargo prints the
 * `--> file:line:col` on a SEPARATE following line, and a flattening gate can
 * amputate tsc's prefix, so the bare line is byte-identical across failures
 * in different files: quoted as "the assertion" it folds them together, and
 * `baselineExplainsChange` excuses the regression the fold hides. The identity
 * test is the SHARED `DIAGNOSTIC_IDENTITY_SRC` — the one source the table's
 * `DIAGNOSTIC_RE` and the target-summary lookahead also ask — so every
 * identity dialect (rustc bracket AND tsc `TS\d{4,}`) meets the same rule;
 * the fix wave's defect was a private `/error\[E\d+\]/` that let the tsc
 * dialect slip through the rule built to refuse exactly it. Asked by the
 * table's location-split entries and by every sameness reader, so the two
 * cannot disagree.
 */
const DIAGNOSTIC_IDENTITY_RE = new RegExp(DIAGNOSTIC_IDENTITY_SRC);
export function isLocationlessCodeDiagnostic(line: string): boolean {
  return DIAGNOSTIC_IDENTITY_RE.test(line) && !HAS_FILE_LOCATION_RE.test(line);
}
