#!/usr/bin/env bun
import { readyFromLog, readyLines } from "../src/lean-direct-attempts-ready.ts";
import {
  attemptTestTimeoutMs,
  cleanupScratches,
  runAttemptFiles,
} from "../src/lean-direct-attempts-step.ts";
import {
  type AttemptRuns,
  type AttemptsRecord,
  type Cell,
  attemptsProblem,
  judgeAttempts,
  readyVerdict,
  runnableTest,
  splitChanged,
  steersChecks,
} from "../src/lean-direct-attempts.ts";
import { directGateReserveMs } from "../src/lean-direct-gate-wall.ts";
/** Offline regression cases for the independent-attempts record, proof loop and log binding. */
import type { DirectCtx } from "../src/lean-direct-step.ts";
import { type Proof, TEST_TIMEOUT_MS, runTestFile } from "../src/lean/specify-proof.ts";
import { outcomeProblem } from "../src/lean/state-outcome.ts";
import type { Step } from "../src/lean/state.ts";
import { handoffAllowanceMs } from "../src/lean/deadline.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const soundRuns = (n: number, on: Record<number, Cell>): AttemptRuns => ({
  n,
  ran: true,
  changed: true,
  own: "pass",
  atBase: "fail",
  on,
  tokens: n,
});
const agreed = [
  soundRuns(1, { 2: "pass", 3: "pass" }),
  soundRuns(2, { 1: "pass", 3: "pass" }),
  soundRuns(3, { 1: "pass", 2: "pass" }),
];
const record = (runs: AttemptRuns[], extra: Partial<AttemptsRecord> = {}): AttemptsRecord => {
  const judged = judgeAttempts(runs);
  return {
    rows: judged.rows,
    agreement: judged.agreement,
    differing: 0,
    supportFiles: 0,
    personPaths: [],
    ...(judged.pick === undefined ? {} : { pick: judged.pick }),
    ...extra,
  };
};
const step = (state: Step["state"], outcome: Step["outcome"]): Step => ({
  key: `${state}:0`,
  state,
  startedAt: 0,
  outcome,
});
const head = "a".repeat(40);
// ── Classification and support files ────────────────────────────────────────
{
  const configured = runnableTest({ testDir: "tests", testGlob: "test_*.py" });
  const changed = [
    "src/a.py",
    "tests/helper.py",
    "tests/conftest.py",
    "tests/settings.cfg",
    "tests/test_setup.py",
    "tests/new-helper.py",
    "tests/test_ok.py",
  ];
  const seen: string[] = [];
  const split = splitChanged(changed, {
    isTest: (rel) => {
      seen.push(rel);
      return rel.startsWith("tests/");
    },
    runs: configured,
    exists: () => true,
  });
  assert(
    seen.length === changed.length && new Set(seen).size === changed.length,
    "splitChanged classifies every path once",
  );
  assert(
    split.support.join() ===
      "tests/helper.py,tests/conftest.py,tests/settings.cfg,tests/new-helper.py",
    `every test-side file that is not a runnable test is support, new or not (${split.support.join()})`,
  );
  assert(
    !split.support.includes("tests/test_setup.py") && split.run.includes("tests/test_setup.py"),
    "a runnable setup-named test is still a test",
  );
  assert(!runnableTest({})("-test.py"), "an option-looking test path is not runnable");
  const steers = steersChecks([
    "sh ./ci/roster.sh {report}",
    "cd web && npm test && sh check.sh",
    "python3 -m tools.roster {report}",
    "node scripts/run-tests",
    "sh ./a/../run.sh",
    "sh runtests {report}",
    "sh $ROOT/ci/all.sh",
    "python3 ci/pkg/",
    'sh "ci/my script.sh"',
    "cd ci && sh smoke",
    "node $ROOT/lib/start",
    "python -m pytest -q tests/{file}",
  ]);
  assert(
    [
      "web/check.sh",
      "tools/roster.py",
      "tools/roster/__main__.py",
      "scripts/run-tests.js",
      "run.sh",
      "runtests",
      "ci/my script.sh",
      "ci/smoke",
      "lib/start.js",
      "ci/all.sh",
      "ci/pkg/__main__.py",
      "jest.setup.js",
      ".cargo/config.toml",
      "vitest.workspace.ts",
    ].every(steers) && !["tests/test_a.py", "src/test.ts", "src/roster.py"].some(steers),
    "a script named from another directory, as a module or without its extension is recognised",
  );
  assert(
    ["ci/roster.sh", "pyproject.toml", "web/package.json", "jest.config.ts", ".mocharc.json"].every(
      steers,
    ) && !["src/a.py", "ci/other.sh", "src/config.ts", "docs/setup.md"].some(steers),
    "a file a check command names, and runner configuration anywhere, steer the checks",
  );
  const rewritten = splitChanged(["src/a.py", "ci/roster.sh"], {
    isTest: () => false,
    runs: configured,
    exists: () => true,
    steers,
  });
  assert(
    rewritten.support.join() === "ci/roster.sh" && rewritten.other.length === 2,
    "a rewritten check script travels with the change and withholds the yes",
  );
}

// ── Rows, agreement and support verdicts ───────────────────────────────────
{
  const rec = record(agreed);
  assert(attemptsProblem(rec) === undefined, "the three judged rows load");
  assert(
    attemptsProblem({ ...rec, rows: [rec.rows[0], rec.rows[0], rec.rows[2]] }) !== undefined &&
      attemptsProblem({ ...rec, rows: rec.rows.slice(0, 2) }) !== undefined &&
      attemptsProblem({ ...rec, rows: rec.rows.map((r) => ({ ...r, errors: undefined })) }) !==
        undefined,
    "duplicate, missing and unreadable error rows are refused",
  );
  assert(
    attemptsProblem({ ...rec, supportFiles: 1, supportPaths: ["tests/conftest.py"] }) ===
      undefined &&
      attemptsProblem({ ...rec, supportFiles: 0, supportPaths: ["tests/conftest.py"] }) !==
        undefined,
    "the support count and printable list load together or refuse a contradiction",
  );
  const contradiction = readyVerdict({
    record: record(agreed, { agreement: "unknown" }),
    gate: "green",
    ci: "green",
  });
  assert(
    contradiction.verdict === "could not verify" &&
      contradiction.reasons.some((r) => r.includes("contradicts")),
    "agreement that contradicts the rows is not a verdict from the record's prose",
  );
  const unverified = readyVerdict({
    record: record(agreed, { unverified: "the cross-check was cut" }),
    gate: "green",
    ci: "green",
  });
  assert(
    unverified.verdict === "could not verify" &&
      unverified.reasons.includes("the cross-check was cut"),
    "an unverified record never becomes yes",
  );
  const none = agreed.map((r) => ({ ...r, changed: false, own: undefined, atBase: undefined }));
  const contradicted = record(agreed);
  const facts = { gate: "green", ci: "green" } as const;
  assert(
    readyVerdict({ record: record(none, { unverified: "no runner" }), ...facts }).verdict ===
      "could not verify" &&
      readyVerdict({
        record: { ...contradicted, rows: contradicted.rows.map((r) => ({ ...r, errors: 1 })) },
        ...facts,
      }).verdict === "could not verify",
    "no runner is not proof of an empty change, and a run that errored is not agreement",
  );
  const support = readyVerdict({
    record: record(agreed, { supportFiles: 1, supportPaths: ["tests/conftest.py"] }),
    gate: "green",
    ci: "green",
  });
  assert(
    support.verdict === "could not verify" &&
      support.reasons.some((r) => r.includes("tests/conftest.py")),
    "the support count withholds yes and the printable path is named",
  );
  const errored = judgeAttempts([
    soundRuns(1, { 2: "error", 3: "pass" }),
    soundRuns(2, { 1: "pass", 3: "pass" }),
    soundRuns(3, { 1: "pass", 2: "pass" }),
  ]);
  assert(
    errored.rows.find((r) => r.n === 2)?.errors === 1,
    "an unreadable cell is counted as an error, not a failure",
  );
  assert(
    readyLines({
      ...readyVerdict({ record: record(agreed), gate: "green", ci: "green" }),
      record: rec,
    }).some((line) => line.includes("0 cross-check error(s)")),
    "readyLines prints the per-row error count",
  );
}

// ── CI's not-run marker is owned and validated ─────────────────────────────
assert(outcomeProblem({ kind: "red", ciNotRun: true }, "ci") === undefined, "ci owns ciNotRun");
assert(
  outcomeProblem({ kind: "red", ciNotRun: true }, "direct")?.includes("ci") === true &&
    outcomeProblem({ kind: "red", ciNotRun: false }, "ci") !== undefined &&
    outcomeProblem({ kind: "green", ciNotRun: true }, "ci") !== undefined,
  "another step or a non-true value is refused",
);

// ── Proof kinds, argv and the deadline ─────────────────────────────────────
{
  const proof = (kind: Proof["kind"]): Proof =>
    kind === "infra"
      ? { kind, cmd: "runner", detail: "could not start", infraShape: "never-started" }
      : { kind, cmd: "runner", detail: kind };
  const seen: string[] = [];
  const errors: string[] = [];
  const result = await runAttemptFiles(
    ["red.test", "unclear.test", "green.test", "infra.test"],
    async (file) => {
      seen.push(file);
      return proof(
        file.startsWith("red")
          ? "red"
          : file.startsWith("unclear")
            ? "unclear"
            : file.startsWith("infra")
              ? "infra"
              : "green",
      );
    },
    (file) => errors.push(file),
  );
  assert(
    result === "error" && seen.length === 4 && errors.join() === "unclear.test,infra.test",
    "every file runs and any unclear/infra proof makes the cell an error",
  );
  assert(
    (await runAttemptFiles(
      ["red.test", "green.test"],
      async () => proof("red"),
      () => {},
    )) === "fail",
    "a real red is a failure when no error was observed",
  );
  const calls: Array<{ cmd: string; argv?: string[] }> = [];
  const exec = (async (cmd: string, opts?: { argv?: string[] }) => {
    calls.push({ cmd, ...(opts?.argv === undefined ? {} : { argv: opts.argv }) });
    return { stdout: "" };
  }) as never;
  await runTestFile(exec, {
    wt: "worktree",
    template: "runner --flag {file}",
    file: "tests/a file.test.sh",
  });
  assert(
    calls[0]?.argv?.join("|") === "--flag|tests/a file.test.sh",
    "a path with a space remains one argv word",
  );
  const before = calls.length;
  const dashed = await runTestFile(exec, {
    wt: "worktree",
    template: "runner {file}",
    file: "-bad.test.sh",
  });
  assert(dashed.kind === "infra" && calls.length === before, "a dash path is never executed");
  const noFile = await runTestFile(exec, {
    wt: "worktree",
    template: "runner --flag",
    file: "tests/a.test.sh",
  });
  assert(
    noFile.kind === "infra" && calls.length === before,
    "a template without {file} runs nothing",
  );
  const now = 1000;
  // 20 s above the review's stop line, of which the gate reserves half.
  const deadlineMs = now + handoffAllowanceMs() + directGateReserveMs(undefined, now) + 20_000;
  const ctx = { run: { deadlineMs }, now: () => now } as unknown as DirectCtx;
  const reserve = directGateReserveMs(deadlineMs, now);
  assert(
    attemptTestTimeoutMs(ctx) ===
      Math.min(TEST_TIMEOUT_MS, deadlineMs - now - handoffAllowanceMs() - reserve),
    "the test timeout is clamped to the deadline less the handoff allowance and the direct-gate reserve",
  );
  assert(
    attemptTestTimeoutMs({ run: { deadlineMs: now }, now: () => now } as unknown as DirectCtx) ===
      undefined,
    "no deadline room means no test run",
  );
}

// ── Cells' test files have a bounded parallel width ───────────────────────
{
  let active = 0;
  let widest = 0;
  const result = await runAttemptFiles(
    Array.from({ length: 12 }, (_, i) => `tests/${String(i)}.test`),
    async () => {
      active++;
      widest = Math.max(widest, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return { kind: "green", cmd: "runner", detail: "green" };
    },
    () => {},
  );
  assert(
    result === "pass" && widest > 1 && widest <= 4,
    `test files run in parallel with a bounded width (widest ${String(widest)})`,
  );
}

// ── A failed file does not strand its siblings ─────────────────────────────
{
  let slowFinished = false;
  let rejected = false;
  try {
    await runAttemptFiles(
      ["bad.test", "slow.test"],
      async (file) => {
        if (file === "bad.test") throw new Error("boom");
        await new Promise((resolve) => setTimeout(resolve, 20));
        slowFinished = true;
        return { kind: "green", cmd: "runner", detail: "green" };
      },
      () => {},
    );
  } catch {
    rejected = true;
  }
  assert(
    rejected && slowFinished,
    `a rejected file run waits for the other file tasks (rejected ${String(rejected)}, slow finished ${String(slowFinished)})`,
  );
}

// ── Cleanup continues after a refusal ──────────────────────────────────────
{
  const removed: string[] = [];
  cleanupScratches(["one", "two", "three"], (dir) => {
    removed.push(dir);
    if (dir === "one") throw new Error("refused");
  });
  assert(removed.join() === "one,two,three", "one failed cleanup does not skip the other trees");
}

// ── Log binding ────────────────────────────────────────────────────────────
{
  const rec = record(agreed);
  const delivered = step("direct", {
    kind: "delivered",
    directHead: head,
    attempts: rec,
    directVerify: { verdict: "green", verifiedHead: head, reason: "gate okay" },
  });
  const mismatch = step("direct", {
    kind: "delivered",
    directHead: head,
    attempts: rec,
    directVerify: { verdict: "green", verifiedHead: "b".repeat(40), reason: "wrong head" },
  });
  assert(
    readyFromLog([delivered, step("ci", { kind: "green" })])?.verdict === "yes",
    "a delivered head with its own green gate and later green CI can be yes",
  );
  assert(
    readyFromLog([mismatch, step("ci", { kind: "green" })])?.verdict === "could not verify",
    "a gate for another head is unknown",
  );
  assert(
    readyFromLog([step("ci", { kind: "green" }), delivered])?.verdict === "could not verify",
    "CI before the newest direct step is not evidence for this head",
  );
  assert(
    readyFromLog([
      delivered,
      step("ci", { kind: "green" }),
      { key: "direct:1", state: "direct", startedAt: 2 },
    ])?.verdict === "could not verify",
    "an undecided newer direct row also blocks an older CI result",
  );
  const notRun = readyFromLog([
    delivered,
    step("ci", { kind: "red", reason: "no full verify tier is configured", ciNotRun: true }),
  ]);
  assert(
    notRun?.verdict === "could not verify" &&
      notRun.reasons.some((r) => r.includes("no full verify tier")) &&
      !notRun.reasons.includes("CI is red on the head"),
    "CI that did not run keeps its reason instead of becoming a red verdict",
  );
  const unknownGate = readyFromLog([
    step("direct", {
      kind: "delivered",
      directHead: head,
      attempts: rec,
      directVerify: {
        verdict: "unknown",
        verifiedHead: head,
        reason: "no test location\u2028second line",
      },
    }),
    step("ci", { kind: "green" }),
  ]);
  assert(
    unknownGate?.verdict === "could not verify" &&
      unknownGate.reasons.some(
        (r) => r.includes("no test location second line") && !/[\n\u2028]/.test(r),
      ),
    "a gate that could not grade contributes its own recorded reason, on one line",
  );
}

if (failures() !== 0) process.exit(1);
console.log("\nAll lean-direct-attempts rule checks passed.");
