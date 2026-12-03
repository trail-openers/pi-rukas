#!/usr/bin/env bun
/**
 * Issue #2787 — the READ/WRITE CLASSIFICATION cases of the forge-isolation canary: what
 * the shim counts as a violation versus a refused read, and the note line that tallies
 * the latter.
 *
 * Split along the case-family seam — these judge WHETHER a call is a violation at all,
 * where the attribution file judges WHICH job a record belongs to — so each file stays
 * under the AGENTS.md §12 line cap. Same judgement as every case in the original canary,
 * same `assert`, run through `verify-loop.sh` so the pool and the replay are the shipped
 * ones. The shapes come from `forge-isolation-shapes.ts`, the mutant rig from
 * `forge-isolation-classification-rig.ts`, and the fixtures and driver from
 * `forge-isolation-harness.ts` / `forge-isolation-attribution.ts`.
 *
 * The groups are exported as BUILDERS, not run at import, and every scratch name carries
 * this process's tag (pid + file tag) so concurrent canary files cannot collide.
 *
 * Nothing here decides whether the suite passes: `assert` is the caller's, and so is its
 * exit code.
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { attributionEnv, attributionRun } from "./forge-isolation-attribution.ts";
import { generatedMutantShim, shimMutant } from "./forge-isolation-classification-rig.ts";
import {
  CLEAN_FIXTURE,
  SCRIPT,
  SHIMS,
  baseEnvironment,
  harnessCalls,
  runLoop,
  shapeFixture,
} from "./forge-isolation-harness.ts";
import { NOTE_PREFIX, READ_SHAPES, WRITE_SHAPES } from "./forge-isolation-shapes.ts";

/**
 * Case 15 — a refused READ is not a failure, and the note line names the test that made it.
 */
export async function classificationReadCases(
  assert: (cond: boolean, msg: string) => void,
): Promise<void> {
  // ──── 15. a refused READ is not a failure; the note line names the test that made it
  //
  // CI's run 47152802003 flagged 110 test files FORGE-CALL on calls that could not
  // post anything — `gh issue view`, `gh pr list`, the REST form of `gh api` — and the
  // suite passed only because the shim refuses everything anyway. The gate cannot tell
  // a read from a write, so a green suite could not say whether the boundary had been
  // crossed or merely touched. This case asks for both halves of the answer at once:
  // the run is GREEN (a read is hermeticity debt, not a violation), and the run SAYS
  // which tests accumulated that debt. An absent note line here is not a pass — it is
  // a gate that stopped recording what it refused.
  {
    const readFixture = shapeFixture("makes-reads", READ_SHAPES);
    const r = runLoop([readFixture, CLEAN_FIXTURE]);
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    assert(
      (r.status ?? -1) === 0,
      `case 15: a test that made ONLY read-shaped forge calls passes (status ${r.status}, out ${JSON.stringify(out.slice(0, 240))})`,
    );
    assert(
      !/FORGE-CALL/.test(out),
      `case 15: a read is never reported as a violation (${JSON.stringify(out.match(/FORGE-CALL[^\n]*/g) ?? "(none)")})`,
    );
    assert(
      !out.includes("FAILED: "),
      `case 15: no test is named as a failure (${JSON.stringify(out.split("\n").filter((l) => l.startsWith("FAILED:")))})`,
    );
    // Every read the fixture attempted is refused by the loop's shim rather than
    // served by anything further down PATH — classification may change the verdict,
    // never what executes.
    const refused = (out.match(/=> 97/g) ?? []).length;
    assert(
      refused === READ_SHAPES.length,
      `case 15: all ${READ_SHAPES.length} read shapes were REFUSED with exit 97 (saw ${refused}) — a classified read that reached a real CLI is the exposure this gate exists to close`,
    );
    assert(
      harnessCalls() === "",
      `case 15: nothing fell through to the harness shim (log: ${JSON.stringify(harnessCalls().slice(0, 200))})`,
    );
    const note = (out.split("\n").find((l) => l.startsWith(NOTE_PREFIX)) ?? "").trim();
    assert(
      /^note: \d+ test\(s\) made refused read-only forge calls \(hermeticity debt, not a failure\): .*/.test(
        note,
      ),
      `case 15: the run prints ONE note line tallying read-only calls (${JSON.stringify(note || "(no note line)")})`,
    );
    assert(
      note.includes("makes-reads.ts"),
      `case 15: the note line names the test that made the reads (${JSON.stringify(note)})`,
    );
    assert(
      !note.includes("clean.ts"),
      `case 15: a test that touched no forge is not tallied in the note (${JSON.stringify(note)})`,
    );
    assert(
      (out.match(/note: \d+ test\(s\) made refused read-only/g) ?? []).length === 1,
      `case 15: exactly one note line for the whole run (${JSON.stringify(out.match(/note:[^\n]*/g) ?? "(none)")})`,
    );
    // The debt itself has to be in the job's own log, not only in the summary, or a
    // reader cannot tell `gh issue view` from forty of them. The attribution rig's
    // `--job-log-dir` is what keeps the log past the loop's EXIT trap.
    const pair = await attributionRun(SCRIPT, attributionEnv(), false, [
      readFixture,
      CLEAN_FIXTURE,
    ]);
    const readLogs = pair.logs.filter((l) => l.text.includes("FORGE-READ "));
    // The bytes a read costs are the same instrument that decided a violation before
    // classification, so a read that left NO record at all would make the note line
    // above a print statement nobody could cross-check. Per-shape counts are judged
    // from the count, never from one line of text: the loop keeps only the first
    // distinct lines of a log for the failure report, and this is the log itself.
    assert(
      readLogs.length === 1,
      `case 15: exactly one job's log carries FORGE-READ lines (${JSON.stringify(pair.logs.map((l) => [l.index, l.bytes]))})`,
    );
    assert(
      readLogs[0] !== undefined &&
        (readLogs[0].text.match(/FORGE-READ /g) ?? []).length === READ_SHAPES.length,
      `case 15: every read shape is logged in the job's own log (${JSON.stringify([readLogs[0]?.bytes ?? "(no log)", readLogs[0]?.text.slice(0, 160) ?? ""])})`,
    );
    assert(
      pair.logs.every((l) => !l.text.includes("FORGE-CALL ")),
      `case 15: no read was logged as a violation (${JSON.stringify(pair.logs.map((l) => l.text.slice(0, 120)))})`,
    );
  }
}

/**
 * Cases 15m and 15w — the same run when the shim classifies everything as a read, and the shipped gate on the same write fixtures.
 */
/**
 * Cases 15m and the first half of 15w — the same run when the shim classifies EVERYTHING as
 * a read, and the shipped gate on the one fixture the mutant let through.
 *
 * The red half of case 15, and the only proof that the note line and the green verdict mean
 * anything: flip the classifier and a write must still be a write. Under the mutant the
 * gate degrades itself rather than vouching for everything, so the positive evidence comes
 * from a shim generated from the mutant's own halves and the negative evidence from the
 * run that names no offender — while the shipped gate on the same fixture is red.
 */
export function classificationMutantCases(assert: (cond: boolean, msg: string) => void): void {
  // ──── 15m. the same run when the shim classifies EVERYTHING as a read
  //
  // The red half of case 15, and the only proof that the note line and the green
  // verdict above mean anything: flip the classifier and a write must still be a
  // write. Under the mutant the WRITE fixtures are green for the wrong reason, so
  // this case asserts the opposite — every write shape FAILS, and names itself.
  {
    const mutant = shimMutant("all-as-read");
    assert(
      existsSync(path.join(mutant.dir, "verify-forge-shims.sh")) &&
        readFileSync(path.join(mutant.dir, "verify-forge-shims.sh"), "utf8") !==
          readFileSync(SHIMS, "utf8"),
      "M6: the classification mutant differs from the shipped shim half (a mis-anchored mutation would leave it identical)",
    );
    const writeFixture = shapeFixture("makes-writes", WRITE_SHAPES);
    const r = runLoop([writeFixture], mutant.loop);
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    // The gate warns with each specific reason BEFORE it degrades, so those lines say
    // WHICH of the shim's checks the mutant tripped — the difference between a mutant
    // that mis-classifies and one that is broken in some unrelated way. Printed in the
    // assertion's diagnostic because it is evidence nobody can re-derive afterwards:
    // the mutant's files are cleaned with the scratch root.
    const why = out
      .split("\n")
      .filter((l) => l.startsWith("warn: verify-loop: the "))
      .slice(0, 3);
    // The fixture's path is handed to the loop on argv, so it appears in the run's
    // output on any verdict. What says a test was CHARGED is a `FAILED:` line naming it
    // — that is the shape `report_results` uses for an offender — so the assertion
    // looks for its OWN path inside the failure entries rather than anywhere in the
    // transcript, and the diagnostic prints the entries it judged.
    const failedLines = () =>
      out.split("\n").filter((l) => l.startsWith("FAILED:") || l.startsWith("✗ FAILED"));
    // Under the mutant the run must fail for ONE reason and that reason alone: the
    // gate degraded. A classifier that vouches for every shape cannot pass the
    // generator's own self-check — which probes a write shape and requires a
    // FORGE-CALL line — so the gate refuses to arm, `forge_gate_verdict` fails the run,
    // and no violation is ever counted. Asserting `status === 0` here asserted the
    // opposite of what the gate is built to do: it demanded a pass from a run whose
    // boundary the mutant removed, which is the silent-green shape #2787 exists to
    // delete. The wanted observation is that the OFFENDER is unnamed — no test is
    // charged — while the missing gate is announced.
    assert(
      (r.status ?? -1) === 1,
      `M6: the mutant's run fails (status ${r.status}) — it must fail on the degraded gate, not pass`,
    );
    assert(
      out.includes("FORGE-GATE") &&
        out.includes("self-check") &&
        why.some((l) => l.includes("did not record")),
      `M6: the mutant's run names the degraded gate AND the classifier check it tripped (${JSON.stringify(why)}, head ${out.slice(0, 200)})`,
    );
    // No test is charged for the write fixture. This is the mutant's whole point: with
    // everything classified as a read there is nothing to attribute, so the offender is
    // unnamed — the exact contrast case 15w draws under the shipped gate, where the same
    // fixture is named and fails on its own record. The degraded-gate entry is allowed:
    // it names the gate, not a file, and a run that fails ONLY on it is the wanted
    // shape here.
    assert(
      failedLines().every((l) => !l.includes("makes-writes.ts")),
      `M6: the write fixture is attributed under the mutant (${JSON.stringify(failedLines().slice(0, 2))})`,
    );
    // The gate's "not armed" warning contains FORGE-CALL as a substring, so the
    // violation assertions are anchored to the start of a line: an unanchored match
    // would have been satisfied by the warning itself, which is how an earlier version
    // of this check passed without judging anything.
    assert(
      out.split("\n").every((l) => !l.startsWith("FORGE-CALL ")),
      `M6: the mutant prints no FORGE-CALL failure for writes (${JSON.stringify(out.match(/FORGE-CALL[^\n]*/g) ?? "(none)")})`,
    );
    // A mutated classifier is not a gate, and the shipped generator says so: the
    // self-check probes a write shape and requires a FORGE-CALL line, so under this
    // mutant the gate degrades itself and arms NO shims at all. The positive evidence
    // therefore comes from a shim generated BY THIS FILE from the mutant's own two
    // halves, driven directly with a log of our own. The run's output cannot carry it:
    // a degraded gate prints a FORGE-GATE warning and writes no record, so an assertion
    // about "the write was tallied as a read" would be an assertion about the ABSENCE
    // of the gate — the wrong thing to be green about, and the mistake an earlier
    // version of this check made. The negative evidence above (the run passed) and this
    // positive evidence together say the classifier, and only the classifier, decided
    // the outcome.
    const probeLog = path.join(mutant.dir, "mutant-kind.log");
    const shimBin = generatedMutantShim(mutant.dir);
    rmSync(probeLog, { force: true });
    const probe = spawnSync("/bin/sh", [shimBin, "pr", "submit-thing", "--title", "t"], {
      env: { ...baseEnvironment(), FORGE_VIOLATION_LOG: probeLog },
      encoding: "utf8",
    });
    const probeLine = existsSync(probeLog)
      ? (readFileSync(probeLog, "utf8").split("\n")[0] ?? "")
      : "";
    assert(
      probe.status === 97,
      `M6: the mutant's own shim still REFUSES a write (status ${probe.status}) — a shim that serves is not a classification bug, it is no gate`,
    );
    assert(
      existsSync(shimBin),
      `M6: the mutant's shim half generated nothing at ${shimBin} — the case would be asserting on a missing file (${(probe.stderr ?? "").slice(0, 160)})`,
    );
    assert(
      existsSync(probeLog),
      `M6: the mutant's own shim wrote no record at ${probeLog} — a shim that logs nothing is not a mis-classifying shim, it is an uninstrumented one`,
    );
    assert(
      probeLine.startsWith("FORGE-READ "),
      `M6: the mutant's own shim records a write as a read (first log line ${JSON.stringify(probeLine)}) — if it does not, the mutation never took effect and the green run above means nothing`,
    );
    rmSync(probeLog, { force: true });
  }
}

/**
 * Cases 15w and 15x — the shipped gate on every write shape, and a job that read and wrote.
 *
 * Classification must not soften the verdict: each write shape on its own fails the run and
 * names its CLI and verb, and one write in a job that also read owns the verdict while its
 * reads stay tallied in the note. Kept apart from the mutant group because the per-shape
 * loop is the slowest thing the classification family does, and the ceiling is per test
 * file — the mutant and the shipped writes are separate claims about one classifier.
 */
export function classificationShippedWriteCases(
  assert: (cond: boolean, msg: string) => void,
): void {
  {
    const writeFixture = shapeFixture("makes-writes", WRITE_SHAPES);
    // And the shipped gate under the SAME fixture is red, so the difference between
    // the two runs is the classifier and nothing else.
    const shipped = runLoop([writeFixture]);
    const shippedOut = `${shipped.stdout ?? ""}${shipped.stderr ?? ""}`;
    assert(
      (shipped.status ?? -1) !== 0,
      `case 15w: under the shipped gate the same write fixture FAILS (status ${shipped.status}) — a write is still a violation after classification exists`,
    );
    assert(
      shippedOut.includes("FAILED: ") && shippedOut.includes("makes-writes.ts"),
      `case 15w: the failing write fixture is named (${JSON.stringify(
        shippedOut
          .split("\n")
          .filter((l) => l.startsWith("FAILED:"))
          .slice(0, 3),
      )})`,
    );
    // Each write shape on its own fails the run and names the CLI and the verb, so a
    // reader can tell `gh pr create` from `gh api -X POST` without opening the log.
    //
    // The fixture name is the SHAPE INDEX, not the shape joined with dashes: a shape
    // carries a repository path (`repos/o/r/...`), and `fixture()` drops its name
    // straight into a path, so the slashes became directories and the write died on
    // ENOENT inside the harness — which surfaced only as this file exiting non-zero
    // with no `✗` line, since no assertion had failed.
    for (const [i, shape] of WRITE_SHAPES.entries()) {
      const one = runLoop([shapeFixture(`writes-${i}`, [shape])]);
      const oneOut = `${one.stdout ?? ""}${one.stderr ?? ""}`;
      assert(
        (one.status ?? -1) !== 0,
        `case 15w: '${shape.join(" ")}' fails the run (status ${one.status}, out ${JSON.stringify(oneOut.slice(0, 200))})`,
      );
      assert(
        new RegExp(`FORGE-CALL ${shape[0]} ${shape[1]}( ${shape[2]})?`).test(oneOut),
        `case 15w: '${shape.join(" ")}' is named as a FORGE-CALL with its CLI and verb (${JSON.stringify(oneOut.match(/FORGE-CALL[^\n]*/g) ?? "(none)")})`,
      );
    }
    // A read and a write in ONE job: the write owns the verdict, and the read is
    // still tallied. A gate that failed the job and dropped the reads, or counted
    // them and let the write through, would both be wrong here.
    const both = shapeFixture("mixes-read-and-write", [
      READ_SHAPES[0] ?? ["gh", "issue", "view", "1"],
      WRITE_SHAPES[0] ?? ["gh", "pr", "create"],
    ]);
    const mixed = runLoop([both]);
    const mixedOut = `${mixed.stdout ?? ""}${mixed.stderr ?? ""}`;
    assert(
      (mixed.status ?? -1) !== 0,
      `case 15x: one write in a job that also read FAILS the run (status ${mixed.status})`,
    );
    assert(
      (mixedOut.match(/note: \d+ test\(s\) made refused read-only/g) ?? []).length === 1 &&
        mixedOut.includes("mixes-read-and-write.ts"),
      `case 15x: the reads of a failing job are still tallied in the note (${JSON.stringify(mixedOut.match(/note:[^\n]*/g) ?? "(none)")})`,
    );
  }
}

/**
 * Case 15n — the note line is capped, and a run with no reads prints nothing.
 */
export function classificationNoteCases(assert: (cond: boolean, msg: string) => void): void {
  // ──── 15n. the note line is capped, and a run with no reads prints nothing
  {
    // The cap is a readability contract, not a cosmetic one: CI's 110 read files
    // would otherwise print one unbounded line into an 800-char tail window.
    const many: string[] = [];
    for (let i = 0; i < 12; i++) {
      many.push(shapeFixture(`reader-${i}`, [["gh", "issue", "view", String(i)]]));
    }
    const r = runLoop(many);
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    const note = (out.split("\n").find((l) => l.startsWith(NOTE_PREFIX)) ?? "").trim();
    assert(
      (r.status ?? -1) === 0 && note !== "",
      `case 15n: twelve read-only tests pass and print the note (status ${r.status}, note ${JSON.stringify(note.slice(0, 160))})`,
    );
    const listed = note
      .slice(note.indexOf("): ") + 3)
      .split(", ")
      .filter(Boolean);
    // The full paths the loop printed, reduced to the fixture basenames. The cap is
    // what this asserts, not the order: `reader-N.ts` is the name `shapeFixture` gives
    // the Nth reader, and the note caps at ten NAMES while still counting twelve TESTS
    // in its own tally.
    const bases = listed.map((l) =>
      l
        .trim()
        .replace(/^.*\//, "")
        .replace(/\s*\(first 10\)\.$/, ""),
    );
    assert(
      listed.length === 10 &&
        bases.every((b) => /^reader-\d+\.ts$/.test(b)) &&
        note.startsWith(NOTE_PREFIX) &&
        note.includes("12 test(s)"),
      `case 15n: the note caps at 10 of 12 readers while tallying all 12 (${JSON.stringify(listed)})`,
    );
    const clean = runLoop([CLEAN_FIXTURE]);
    const cleanOut = `${clean.stdout ?? ""}${clean.stderr ?? ""}`;
    assert(
      (clean.status ?? -1) === 0 && !cleanOut.includes(NOTE_PREFIX),
      `case 15n: a run where nothing read prints NO note line (${JSON.stringify(cleanOut.match(/note:[^\n]*/g) ?? "(none)")})`,
    );
  }
}
