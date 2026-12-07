#!/usr/bin/env bun
/**
 * lean/ci — a red full tier is excused only when the base commit already printed every failure it printed.
 *
 * The rule is whole-line: every failure line the head tier printed must also appear, verbatim, in the output
 * of the same tier run at the run's base commit in a throwaway checkout. Every other shape stays red:
 *
 *   (1) every head failure line also printed at the base -> green, with the excuse recorded on the outcome
 *   (2) one head failure line the base did not print -> red (a failure this run introduced)
 *   (3) the base probe was not observed (killed, no exit code, overflowed) -> red
 *   (4) the head printed no failure line at all -> red (an empty set excuses nothing)
 *   (5) an excused name carrying a control character -> red
 *   (6) the disclosure record loads on a ci outcome and is refused elsewhere and when malformed
 *   (7) the head tier overflowed its output bound -> red, whatever the base printed
 *   (2b) a line the base printed that the head did not, (2c) a different exit code -> red
 */
import { buildOutcome, outcomeProblem } from "../src/lean/state-outcome.ts";
import { failureLinesOf } from "../src/lean/verify-baseline-excuse.ts";
import { cleanUp, run } from "./lib/lean-ci-recorder.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const FAIL = "FAIL src/math.test.ts > adds two numbers";
const OTHER = "FAIL src/other.test.ts > a different check";

// ── (1) every head failure line also printed at the base -> green, recorded ──
{
  const r = await run({
    full: "tier",
    tierExit: 1,
    tierStdout: `${FAIL}\n`,
    baseTierOutput: `${FAIL}\n`,
  });
  assert(
    r.outcome?.kind === "green",
    `(1) an excused red tier -> green (${JSON.stringify(r.outcome ?? r.threw?.message)})`,
  );
  assert(r.tierRuns === 2, "(1) the tier ran at the head AND at the base probe");
  const rec = r.outcome?.preexistingFailures?.full;
  assert(
    rec !== undefined && JSON.stringify(rec.names) === JSON.stringify([FAIL]),
    `(1) the record names the excused failure (${JSON.stringify(rec)})`,
  );
  assert(rec?.total === 1 && rec?.cmd === "tier", "(1) and carries its true total and command");
  assert(/^[0-9a-f]{40}$/.test(rec?.baseSha ?? ""), "(1) and the base sha it was judged at");
  assert(
    (r.outcome?.reason ?? "").includes("excused"),
    `(1) the green reason names the excuse (${r.outcome?.reason})`,
  );
}

// ── (1b) lines that share their first 200 characters fold to one name, and the total counts names ──
{
  const stem = `FAIL ${"x".repeat(220)}`;
  const out = `${stem}a\n${stem}b\n`;
  const r = await run({ full: "tier", tierExit: 1, tierStdout: out, baseTierOutput: out });
  const rec = r.outcome?.preexistingFailures?.full;
  assert(
    rec?.names.length === 1 && rec?.total === 1,
    `(1b) the total counts the folded names (${JSON.stringify({ n: rec?.names.length, total: rec?.total })})`,
  );
}

// ── (2) a head failure line the base did not print -> red ──
{
  const r = await run({
    full: "tier",
    tierExit: 1,
    tierStdout: `${FAIL}\n`,
    baseTierOutput: `${OTHER}\n`,
  });
  assert(
    r.outcome?.kind === "red",
    `(2) a head failure absent at the base -> red (${JSON.stringify(r.outcome ?? r.threw?.message)})`,
  );
  assert(
    r.outcome?.preexistingFailures === undefined,
    "(2) and nothing is disclosed as pre-existing",
  );
}

// ── (2b) the base printed a failure the head did not: a head that stopped early hides checks -> red ──
{
  const r = await run({
    full: "tier",
    tierExit: 1,
    tierStdout: `${FAIL}\n`,
    baseTierOutput: `${FAIL}\n${OTHER}\n`,
  });
  assert(
    r.outcome?.kind === "red",
    `(2b) a base line the head did not print -> red (${JSON.stringify(r.outcome ?? r.threw?.message)})`,
  );
}

// ── (2c) the same lines but a different exit code -> red ──
{
  const r = await run({
    full: "tier",
    tierExit: 1,
    tierStdout: `${FAIL}\n`,
    baseTierOutput: `${FAIL}\n`,
    baseTierExit: 2,
  });
  assert(
    r.outcome?.kind === "red",
    `(2c) a base exit code unlike the head's -> red (${JSON.stringify(r.outcome ?? r.threw?.message)})`,
  );
}

// ── (3) an unobserved base probe is never an excuse ──
{
  // The unobserved probe prints what the head printed, so the whole-line check passes and the observation
  // rule alone decides the row.
  const base = `${FAIL}\n`;
  const printed = { stdout: base, stderr: "boom from the full tier\n" };
  const killed = await run({
    full: "tier",
    tierExit: 1,
    tierStdout: base,
    baseTierOutput: base,
    baseTierFails: Object.assign(new Error("killed"), { killed: true, ...printed }),
  });
  assert(
    killed.outcome?.kind === "red",
    `(3a) a base probe killed at its bound -> red (${JSON.stringify(killed.outcome ?? killed.threw?.message)})`,
  );
  const noCode = await run({
    full: "tier",
    tierExit: 1,
    tierStdout: base,
    baseTierOutput: base,
    baseTierFails: Object.assign(new Error("no exit code"), printed),
  });
  assert(noCode.outcome?.kind === "red", "(3b) a base probe with no numeric exit code -> red");
  const overflow = await run({
    full: "tier",
    tierExit: 1,
    tierStdout: base,
    baseTierOutput: base,
    baseTierFails: Object.assign(new Error("maxBuffer"), {
      code: 1,
      overflow: "stdout",
      ...printed,
    }),
  });
  assert(
    overflow.outcome?.kind === "red",
    "(3c) a base probe that overflowed its output bound -> red",
  );
}

// ── (4) the head printed no failure line -> red, an empty set excuses nothing ──
{
  const r = await run({
    full: "tier",
    tierExit: 1,
    tierStdout: "the run stopped early\n",
    baseTierOutput: "the run stopped early\n",
  });
  assert(
    r.outcome?.kind === "red",
    `(4) no head failure line -> red (${JSON.stringify(r.outcome ?? r.threw?.message)})`,
  );
}

// ── (5) a control character in an excused name -> red ──
{
  const named = "FAIL src/math.test.ts > adds\u0007two";
  assert(
    failureLinesOf(`${named}\n`).length === 1,
    "(5) the marked line is one the classifier reads, so the refusal is the control character's",
  );
  const r = await run({
    full: "tier",
    tierExit: 1,
    tierStdout: `${named}\n`,
    baseTierOutput: `${named}\n`,
  });
  assert(
    r.outcome?.kind === "red",
    `(5) a control character in the excused name -> red (${JSON.stringify(r.outcome ?? r.threw?.message)})`,
  );
}

// ── (6) the record loads on ci, and is refused elsewhere or when malformed ──
{
  const r = await run({
    full: "tier",
    tierExit: 1,
    tierStdout: `${FAIL}\n`,
    baseTierOutput: `${FAIL}\n`,
  });
  const loaded = JSON.parse(JSON.stringify(r.outcome)) as Record<string, unknown>;
  assert(
    loaded.preexistingFailures !== undefined,
    "(6) the excused outcome carries the record to load",
  );
  assert(
    outcomeProblem(loaded, "ci") === undefined,
    "(6) the excused ci outcome passes the load validator",
  );
  assert(
    JSON.stringify(buildOutcome(loaded, "ci").preexistingFailures) ===
      JSON.stringify(r.outcome?.preexistingFailures),
    "(6) and rebuilds the record unchanged",
  );
  const rec = { cmd: "tier", names: [FAIL], total: 1, baseSha: "a".repeat(40) };
  const green = (preexistingFailures: unknown) => ({ kind: "green", preexistingFailures });
  assert(
    outcomeProblem(green({ full: rec }), "verify") !== undefined,
    "(6) a record on a verify step is refused",
  );
  assert(
    outcomeProblem(green({ full: { ...rec, names: [] } }), "ci") !== undefined,
    "(6) an empty name set is refused",
  );
  assert(
    outcomeProblem(green({ full: { ...rec, names: ["a\u0007b"] } }), "ci") !== undefined,
    "(6) a control character in a name is refused",
  );
  assert(
    outcomeProblem(green({ full: { ...rec, names: [FAIL, FAIL] } }), "ci") !== undefined,
    "(6) a duplicate name is refused",
  );
  assert(
    outcomeProblem(green({ fast: rec }), "ci") !== undefined,
    "(6) a record keyed by a tier other than full is refused",
  );
}

// ── (7) the head overflowed its output bound -> red, whatever the base printed ──
{
  const r = await run({
    full: "tier",
    baseTierOutput: `${FAIL}\n`,
    tierFails: Object.assign(new Error("maxBuffer"), {
      code: 1,
      stdout: `${FAIL}\n`,
      overflow: "stdout",
    }),
  });
  assert(
    r.outcome?.kind === "red",
    `(7) a head tier that overflowed its bound -> red (${JSON.stringify(r.outcome ?? r.threw?.message)})`,
  );
}

cleanUp();
process.exit(exit);
