/**
 * smoke-tests/test-lean-direct-proof-check-tails — the proof review's shared judge reads the
 * house assert rig's failure form, and the six recorded run tails of the first lean cycle on
 * #2952 keep classifying as they were classified.
 *
 * The tails of `fixtures/lean-direct/proof-check-tails-2952.jsonl` were recorded from the lean run
 * of #2952 and sanitised by hand: every machine-specific location in each tail is a neutral
 * placeholder, so the file holds no host path or account name.
 *
 * Every row drives the ONE judge (`notAnAssertion`, through `proveFinding` / `atBase` /
 * `checkState`) and names the symbol it pins: the assertion pattern (`ASSERTION`), the
 * not-reached pattern (`NOT_REACHED`), or the order of the two inside the judge. Each row carries
 * its own before/after half: `preFixRedNotAnAssertion`,
 * `preFixUnorderedRedNotAnAssertion` and `preFixCrBlindRedNotAnAssertion`
 * (`smoke-tests/lib/lean-proof-classifier-mutant-2952.ts`) are the classifier restored to its
 * pre-#2952 text, in the pre-fix order and in the fixed order, plus the candidate's own judge whose
 * cut ended a rig row at `\n` only, and the row states what the same
 * bytes were judged as there and what they are judged as on the fix. `lib/` is never executed on
 * its own, so the file's own check is one row below: a row that pins `ASSERTION` or the order is
 * red when its restored call agrees with the fix, and the two restores must not collapse to one.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type ProofFinding,
  atBase,
  checkState,
  proveFinding,
} from "../src/lean-direct-proof-review-checks.ts";
import { redNotAnAssertion } from "../src/lean-direct-proof-verdict.ts";
import { direct, reviewer } from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { preFixRedNotAnAssertion } from "./lib/lean-proof-classifier-mutant-2952.ts";
import {
  preFixCrBlindRedNotAnAssertion,
  preFixUnorderedRedNotAnAssertion,
} from "./lib/lean-proof-classifier-mutant-2952.ts";

const PROOF_RUNS = 3;

/** One recorded run replayed `PROOF_RUNS` times: the driver asks the judge once per run, and each
 *  run carried the same recorded tail bytes before it exited with the recorded code. The tail goes
 *  through `printf %b` with every `%` doubled, so the bytes the run printed are the recorded ones. */
function replay(run: { tail: string; exit: number | null }): string {
  const printed = run.tail
    .replace(/%/g, "%%")
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r");
  return `${[
    `printf '%b' ${JSON.stringify(printed)} >&2`,
    ...Array.from({ length: PROOF_RUNS - 1 }, () => "true"),
    `exit ${String(run.exit)}`,
  ].join("; ")}\n`;
}

const { assert, failures } = makeAssert();
const scratch = mkdtempSync(path.join(tmpdir(), "lean-proof-tails-"));

/** The assert rig's own mark (`lib/assert-rig.ts`, `makeAssert` in `lib/lean-engine-fixtures.ts`). */
const MARK = "✗";

/** A check file in the scratch tree and the finding that names it. */
function check(name: string, body: string): ProofFinding {
  writeFileSync(path.join(scratch, name), body);
  return { severity: "HIGH", check: name, command: `sh ${name}`, claim: name };
}

/** The rig's shape: a passing row, a cross-mark row naming the failure, exit 1. */
function rigBody(message: string): string {
  return `echo "\u2713 a row that passed"; echo "${MARK} ${message}" >&2; exit 1\n`;
}

// (T-ASSERTION-1) the assert rig's failure form is an assertion failure: proven (#2952 AC1).
{
  const v = await proveFinding(
    scratch,
    check("rig.sh", rigBody("add() subtracts: expected 5 got -1")),
    {
      timeoutMs: 10_000,
    },
  );
  assert(
    v.proven && preFixRedNotAnAssertion(`\n  ${MARK} add() subtracts\n`) !== undefined,
    `(T-ASSERTION-1) a house cross-mark red in every run is proven on the fix and unproven on the restored pattern (${v.why})`,
  );
}

// (T-ASSERTION-2) a cross-mark row whose message carries more than one blank after the mark is
// still a cross-mark row (#2952 AC1, the gap the first draft left open).
{
  const body = `printf '%s\\n' '  ${MARK}   add()   subtracts   badly' >&2; exit 1\n`;
  const v = await proveFinding(scratch, check("wide.sh", body), { timeoutMs: 10_000 });
  assert(
    v.proven,
    `(T-ASSERTION-2) a cross-mark row with several blanks after the mark is proven (${v.why})`,
  );
  assert(
    preFixRedNotAnAssertion(`\n  ${MARK}   add()   subtracts\n`) !== undefined,
    "(T-ASSERTION-2) the same row is unproven on the restored pattern",
  );
}

// (T-ASSERTION-3) a mark that sits mid-line, or alone, is not an assertion form (edge case).
{
  const mid = await proveFinding(
    scratch,
    check("mid.sh", 'echo "the wrapper reported \u2717 for the child"; exit 1\n'),
    { timeoutMs: 10_000 },
  );
  const bare = await proveFinding(scratch, check("bare.sh", `echo "${MARK}" >&2; exit 1\n`), {
    timeoutMs: 10_000,
  });
  assert(
    !mid.proven && /without an assertion/.test(mid.why),
    `(T-ASSERTION-3) a mark inside a wrapper sentence stays unproven (${mid.why})`,
  );
  assert(
    !bare.proven && /without an assertion/.test(bare.why),
    `(T-ASSERTION-3) a cross mark with no message stays unproven (${bare.why})`,
  );
}

// (T-ORDER-1) a not-reached word INSIDE the cross-mark message is still an assertion failure
// (#2952 AC2): the order inside the judge, not the pattern text, is what the row pins.
{
  const v = await proveFinding(
    scratch,
    check(
      "quoted.sh",
      rigBody("the check reports the missing dependency: Cannot find module 'zod'"),
    ),
    { timeoutMs: 10_000 },
  );
  assert(
    v.proven &&
      preFixRedNotAnAssertion(`\n${MARK} deps: Cannot find module 'zod'\n`) !== undefined &&
      redNotAnAssertion(`${MARK} deps: Cannot find module 'zod'\n`) === undefined,
    `(T-ORDER-1) a rig row quoting a missing module is proven on the fix and unproven on the restored order (${v.why})`,
  );
}

// (T-ORDER-2) a not-reached word on its OWN line is never hidden by a well-formed rig row beside
// it: the row that is cut is only the row the judge would accept as an assertion (#2952).
{
  const v = await proveFinding(
    scratch,
    check(
      "beside.sh",
      `echo "${MARK} a row that failed" >&2; echo "Cannot find module 'zod'" >&2; exit 1\n`,
    ),
    { timeoutMs: 10_000 },
  );
  assert(
    !v.proven && /collection|import/.test(v.why),
    `(T-ORDER-2) a not-reached word on its own line beside a rig row stays unproven (${v.why})`,
  );
}

// (T-NOT_REACHED-1) a not-reached word with no cross-mark row is still a collection error.
{
  const v = await proveFinding(
    scratch,
    check("import.sh", "echo \"ModuleNotFoundError: No module named 'feature'\"; exit 1\n"),
    { timeoutMs: 10_000 },
  );
  assert(
    !v.proven &&
      /collection|import/.test(v.why) &&
      preFixRedNotAnAssertion("\nModuleNotFoundError: x\n") ===
        redNotAnAssertion("\nModuleNotFoundError: x\n"),
    `(T-NOT_REACHED-1) a bare import error stays unproven on the fix and on the restored pattern (${v.why})`,
  );
}

// (T-PRECEDENCE-1) the arms before the two vocabularies keep their precedence: a cross-mark tail
// that exits 126 is still "could not run the command", never proven.
{
  const v = await proveFinding(
    scratch,
    check("exit126.sh", `echo "${MARK} the harness gave up" >&2; exit 126\n`),
    { timeoutMs: 10_000 },
  );
  assert(
    !v.proven && /could not run the command/.test(v.why),
    `(T-PRECEDENCE-1) a cross-mark tail with exit 126 stays unproven (${v.why})`,
  );
}

// (T-BASE-1) the base run reads a cross-mark tail as red at base, and exit 0 as green at base:
// the same shared judge decides the regression, so both readings are pinned (#2952).
{
  const rig = check("base-rig.sh", rigBody("add() subtracts"));
  const head = await proveFinding(scratch, rig, { timeoutMs: 10_000 });
  const red = await atBase(scratch, rig, { env: {}, timeoutMs: 10_000 });
  assert(
    head.proven && red.kind === "red",
    `(T-BASE-1) a cross-mark tail at the base is red at base too (${head.why} / ${red.kind}: ${red.why})`,
  );
  const green = await atBase(
    scratch,
    check("base-green.sh", `echo "${MARK} fails at head only" >&2; exit 0\n`),
    { env: {}, timeoutMs: 10_000 },
  );
  assert(
    green.kind === "green",
    `(T-BASE-1) a cross-mark tail that exits 0 at the base is green at base (${green.kind}: ${green.why})`,
  );
}

// (T-STATE-1) the fix loop's re-read counts a cross-mark red as red: the third consumer of the
// shared judge is pinned by a row, not by the classifier's unit tests alone.
{
  const s = await checkState(scratch, check("state-rig.sh", rigBody("still red")), { env: {} });
  assert(
    s.state === "red" && preFixRedNotAnAssertion(`\n${MARK} still red\n`) !== undefined,
    `(T-STATE-1) the fix loop reads a cross-mark red as red on the fix and as neither on the restored pattern (${s.state}: ${s.why})`,
  );
}

// (T-RECORDED-*) the six run tails the first lean cycle on #2952 recorded, read through the
// same judge. Each row states its verdict BEFORE (the restored pattern) and AFTER the fix.
const recorded = readFileSync(
  new URL("./fixtures/lean-direct/proof-check-tails-2952.jsonl", import.meta.url),
  "utf8",
)
  .split("\n")
  .filter((l) => l !== "")
  .map((l) => JSON.parse(l) as { id: string; exit: number | null; killed: boolean; tail: string });

/** What each recorded tail is judged as: `before` on the restored classifier, `after` on the fix. */
const EXPECTED: Record<
  string,
  { proven: boolean; why: RegExp; before: boolean; after: boolean; pins: string }
> = {
  "t1-bare-bun-import-error": {
    proven: false,
    why: /collection|import/,
    before: false,
    after: false,
    pins: "NOT_REACHED (classifier: a collection/import/setup error, not the record's never-run verdict)",
  },
  "t2-bare-bun-import-error-pi-tui": {
    proven: false,
    why: /collection|import/,
    before: false,
    after: false,
    pins: "NOT_REACHED (classifier) — a second bare traceback, so the arm is not one string",
  },
  "t3-bare-bun-import-error-repeat": {
    proven: false,
    why: /collection|import/,
    before: false,
    after: false,
    pins: "NOT_REACHED (classifier) — the recorded run repeated at the same exit",
  },
  "t4-house-rig-row": {
    proven: true,
    why: /red on an assertion/,
    before: false,
    after: true,
    pins: "ASSERTION (house cross-mark row: proven after the fix, unproven before)",
  },
  "t5-house-rig-row-quoting-a-missing-module": {
    proven: true,
    why: /red on an assertion/,
    before: false,
    after: true,
    pins: "the order inside the judge (a rig row quoting a missing module is an assertion, not a collection error)",
  },
  // The rig row terminated by CR rather than LF. The row ENDS at the CR, so the import error below it
  // is the run's own text and the run proves nothing. The cut that shipped with the assertion arm read
  // only `\n` as a line break, so it ran past the CR, swallowed the import error with the row and read
  // the run as PROVEN — the false pass this row pins, which the two whole-output restores do NOT
  // reproduce (they read the vocabulary first, so they stay unproven here).
  "t6-house-rig-row-cr-terminated": {
    proven: false,
    why: /collection|import/,
    before: true,
    after: false,
    pins: "the line break the cut follows (a CR-terminated rig row ends at the CR; the import error below it is not cut)",
  },
};

for (const row of recorded) {
  const want = EXPECTED[row.id];
  assert(want !== undefined, `(T-RECORDED) ${row.id} names an expectation (${row.id})`);
  if (want === undefined) continue;
  // The driver asks the same judge `PROOF_RUNS` times; each of its runs here carries the very
  // bytes that record line held (killed is false in every recorded row, so none timed out).
  const body = replay(row);
  const v = await proveFinding(scratch, check(`rec-${row.id}.sh`, body), { timeoutMs: 10_000 });
  // Which restore is the "before" for this row: every row but t6 is read on the whole-output restore
  // (`preFixRedNotAnAssertion`); t6's defect is the `\n`-only CUT that shipped with the assertion arm,
  // so its before is the CR-blind restore, which keeps that cut and reads the assertion form first.
  const before =
    (row.id === "t6-house-rig-row-cr-terminated"
      ? preFixCrBlindRedNotAnAssertion
      : preFixRedNotAnAssertion)(row.tail) === undefined;
  const after = redNotAnAssertion(row.tail) === undefined;
  assert(
    v.proven === want.proven &&
      want.why.test(v.why) &&
      after === want.after &&
      before === want.before,
    `(T-RECORDED) ${row.id}: ${want.pins} — proven before=${String(want.before)} proven after=${String(want.after)} (${v.why})`,
  );
}

// (T-END-1) end to end: a reviewer whose check fails in the rig's own form is counted as PROVEN on
// the review outcome's reason line. The committed fixtures in `lib/lean-direct-proof-fixture.ts`
// spell red as `echo "AssertionError: …"`, so without this row the whole `direct()` harness keeps
// proving through that one word (`ASSERTION`).
{
  const rigCheck = `! grep -qs "a - b" feature.ts || { echo "${MARK} add() subtracts" >&2; exit 1; }\n`;
  const r = await direct(
    reviewer(
      { "proof-checks/rig-add.sh": rigCheck },
      "FINDING: HIGH | proof-checks/rig-add.sh | sh proof-checks/rig-add.sh | add() subtracts\nREVIEW: DONE",
    ),
  );
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" &&
      /findings=1 proven=1/.test(reason) &&
      /HIGH (red at base too|proven regression).*add\(\) subtracts/.test(reason),
    `(T-END-1) the direct harness counts a cross-mark check as proven (${r.outcome?.kind}: ${reason || r.threw?.message})`,
  );
  assert(
    preFixRedNotAnAssertion(`\n${MARK} add() subtracts\n`) !== undefined,
    "(T-END-1) the same check body proved nothing on the restored pattern",
  );
}

// (T-DOC-1) the sentence that lists the recognised failure forms names the assert rig's form, and
// the proof-fix row points at it: the documentation half of #2952 AC5, pinned here rather than left
// to a reader of two docs.
{
  const docs = path.resolve(import.meta.dirname ?? ".", "..", "..", "docs");
  const leanDoc = readFileSync(path.join(docs, "lean.md"), "utf8");
  const configDoc = readFileSync(path.join(docs, "configuration.md"), "utf8");
  const reviewRow = leanDoc.split("\n").find((l) => l.startsWith("| `review` | driver |")) ?? "";
  assert(
    reviewRow.includes("\u2717") &&
      /exit code 1/.test(reviewRow) &&
      /AssertionError/.test(reviewRow) &&
      /expect\(received\)/.test(reviewRow) &&
      /--- FAIL:/.test(reviewRow),
    "(T-DOC-1) the review row of docs/lean.md lists the recognised failure forms and names the cross-mark form with exit code 1",
  );
  assert(
    /failed on an assertion in all three runs at the head \([^)]*cross-mark[^)]*lean\.md\)/.test(
      configDoc,
    ),
    "(T-DOC-1) the proof-fix row of docs/configuration.md points at that list",
  );
}

// (T-MUTANT-1) the two restores are two different judges, or every "red on the mutant" row above
// is one assertion: the whole pre-fix judge reads a rig row quoting a not-reached word as a
// collection error, the same patterns in the fixed order do not, and neither recognises a bare
// cross-mark row. `lib/` files never run their own cases, so this is the mutant lib's check.
{
  const quoted = `\n${MARK} deps: Cannot find module 'zod'\n`;
  const house = `\n  ${MARK} add() subtracts\n`;
  assert(
    preFixRedNotAnAssertion(quoted) !== undefined &&
      preFixUnorderedRedNotAnAssertion(quoted) !== preFixRedNotAnAssertion(quoted) &&
      preFixUnorderedRedNotAnAssertion(house) !== undefined &&
      preFixRedNotAnAssertion(house) !== undefined &&
      redNotAnAssertion(house) === undefined &&
      redNotAnAssertion(quoted) === undefined,
    `(T-MUTANT-1) the restored judges differ on the quoted rig row and agree only that a bare cross-mark row proves nothing (${String(preFixRedNotAnAssertion(quoted))} / ${String(preFixUnorderedRedNotAnAssertion(quoted))})`,
  );
}

rmSync(scratch, { recursive: true, force: true });
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-check-tails");
