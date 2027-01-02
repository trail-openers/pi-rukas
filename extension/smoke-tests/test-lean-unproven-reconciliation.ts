#!/usr/bin/env bun
/** Distinct proof findings survive disclosure reconciliation; retries keep every durable row. */
import { ProofEvidence } from "../src/lean-direct-proof-record.ts";
import {
  newProofReviewState,
  noteUnprovenProgress,
} from "../src/lean-direct-proof-review-arms.ts";
import { disclosure } from "../src/lean-direct-proof-telemetry.ts";
import type { Judged } from "../src/lean-direct-proof-telemetry.ts";
import { summarize } from "../src/lean/command.ts";
import {
  unprovenDisclosureFromLog,
  withUnprovenDisclosure,
} from "../src/lean-direct-unproven-log.ts";
import {
  publicUnprovenRow,
  publicUnprovenWords,
  unprovenDisclosure,
  unprovenOutcomeField,
  unprovenRows,
} from "../src/lean-direct-unproven.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { engineFacts } from "../src/lean/engine-facts.ts";
import { createRun } from "../src/lean/state.ts";
import type { LeanRun, Outcome, Step } from "../src/lean/state.ts";
import { WITHHELD } from "../src/lean-public-words.ts";
import { renderLeanStatus } from "../src/work-status.ts";
import { withEnv } from "./lib/env-scope.ts";
import { pinned } from "./lib/hygiene-denylist-fixture.ts";
import { makeAssert, tempDir } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const finding = (command: string, claim = "same claim") => ({
  severity: "MEDIUM" as const,
  check: "proof-checks/serve.sh",
  command,
  claim,
});
const judged = (finding: ReturnType<typeof finding>, proven: boolean, why: string): Judged => ({
  finding,
  verdict: { proven, why },
});

// One command proving a finding does not prove another command with the same claim and check.
{
  const first = finding("sh first.sh");
  const second = finding("sh second.sh");
  const rows = unprovenRows(
    [judged(first, true, "first proved"), judged(second, false, "second did not run")],
    [first, second],
  );
  assert(rows.length === 1 && rows[0]?.why === "second did not run", "a different command remains disclosable");
}

// Repeated occurrences are separate findings, even when all their public fields coincide.
{
  const first = finding("sh same.sh");
  const second = { ...first };
  const rows = unprovenRows(
    [judged(first, false, "first reason"), judged(second, false, "second reason")],
    [first, second],
  );
  assert(rows.length === 2, "both occurrences are retained");
  assert(rows[0]?.why === "first reason" && rows[1]?.why === "second reason", "each occurrence keeps its own reason");
}

// A proven row in the same review cannot erase a different command's unproven row.
{
  const first = finding("sh first.sh");
  const second = finding("sh second.sh");
  const step = {
    key: "7:review:0",
    state: "review",
    startedAt: 1,
    outcome: {
      kind: "done",
      directProven: [{ ...first, why: "proven" }],
      directUnproven: [{ ...second, why: "second reason" }],
    },
  } as unknown as Step;
  assert(unprovenDisclosureFromLog([step]).includes("second reason"), "the same-review distinct row is disclosed");
}

// Formatting-only differences do not prevent a later proof from retiring an earlier row.
{
  const oldRow = { severity: "MEDIUM" as const, check: "check.sh", claim: "same\u200b claim", why: "old" };
  const proven = { severity: "MEDIUM" as const, check: "check.sh", claim: "same claim", why: "proven" };
  const earlier = { key: "7:review:0", state: "review", startedAt: 1, outcome: { kind: "done", directUnproven: [oldRow] } } as unknown as Step;
  const later = { key: "7:review:1", state: "review", startedAt: 2, outcome: { kind: "done", directProven: [proven] } } as unknown as Step;
  assert(unprovenDisclosureFromLog([earlier, later]) === "", "normalised claim identity retires the old row");
}

// A decided outcome is authoritative; stale write-ahead progress cannot resurrect a cleared row.
{
  const oldRow = { severity: "MEDIUM" as const, check: "check.sh", claim: "old claim", why: "old" };
  const step = {
    key: "7:review:0",
    state: "review",
    startedAt: 1,
    outcome: { kind: "done" },
    progress: { directUnproven: [oldRow] },
  } as unknown as Step;
  assert(unprovenDisclosureFromLog([step]) === "", "a decided clean outcome clears stale progress");
}

// An incomplete retry merges its new rows with the previous attempt's rows.
{
  const oldRow = { severity: "MEDIUM" as const, check: "old.sh", claim: "old claim", why: "old reason" };
  const previous = { key: "7:review:0", state: "review", startedAt: 1, progress: { directUnproven: [oldRow] } } as unknown as Step;
  const state = newProofReviewState(new ProofEvidence());
  const next = finding("sh next.sh", "next claim");
  state.judged = [judged(next, false, "next reason")];
  state.stated = [next];
  state.disclosureFindings = [next];
  let saved: Partial<Outcome> | undefined;
  const ctx = {
    steps: [previous],
    stepKey: previous.key,
    noteProgress: (fields: Partial<Outcome>) => { saved = fields; },
  } as unknown as HandlerCtx;
  noteUnprovenProgress(ctx, state);
  assert(saved?.directUnproven?.some((row) => row.claim === "old claim") === true, "the old row survives an incomplete retry");
  assert(saved?.directUnproven?.some((row) => row.claim === "next claim") === true, "the new row is saved too");
}

// The public-text check also sees text after invisible characters and whitespace are normalised.
{
  const dir = tempDir();
  const address = ["10", "1", "2", "3"].join(".");
  await withEnv(pinned(dir.dir, [address]).env, async () => {
    const hidden = `10.\u200b${["1", "2", "3"].join(".")}`;
    const text = `Unproven review findings — NOT PROVEN\n- ${hidden}`;
    const shown = publicUnprovenWords(text, "/repo");
    assert(shown.includes(WITHHELD) && !shown.includes(address), "normalised private text is withheld");
    const rendered = publicUnprovenRow({ severity: "MEDIUM", check: "check.sh", claim: hidden, why: "not run" });
    assert(rendered === WITHHELD, "the row renderer checks the normalised claim too");
  });
  dir.cleanup();
}

// Findings beyond the execution/salvage cap remain in the current durable disclosure.
{
  const all = Array.from({ length: 7 }, (_, i) => finding(`sh check-${i}.sh`, `claim ${i}`));
  const state = newProofReviewState(new ProofEvidence());
  state.judged = all.slice(0, 6).map((entry) => judged(entry, false, `reason ${entry.claim}`));
  state.stated = all.slice(0, 6);
  state.disclosureFindings = all;
  const fields = unprovenOutcomeField(state);
  assert(fields.directUnproven?.length === 7, "the durable rows include findings past the cap");
  assert(unprovenDisclosure(fields.directUnproven ?? []).includes("claim 6"), "the capped-out finding is rendered");
}

// Path rewriting happens before the final public-text check on every printed summary/status.
{
  const privateHost = ["example", "private", "host"].join("-");
  const denied = ["<repo>", `/${privateHost}`].join("");
  const claim = `/repo/${privateHost}`;
  const row = { severity: "MEDIUM" as const, check: "check.sh", claim, why: "not run" };
  const review = {
    key: "7:review:0",
    state: "review",
    startedAt: 1,
    outcome: { kind: "done", directUnproven: [row] },
  } as unknown as Step;
  const dir = tempDir();
  await withEnv(pinned(dir.dir, [denied]).env, async () => {
    const reason = withUnprovenDisclosure("handed back", [review]);
    const run: LeanRun = {
      ...createRun({ issue: 7, version: "test", models: {}, baseSha: "a".repeat(40), branch: "lean/issue-7" }),
      state: "handed-back",
      result: { code: 10, reason },
      steps: [review],
    };
    const summary = summarize({ run, code: 10, state: "handed-back" }, 7, "/repo");
    const status = renderLeanStatus(run, "/repo");
    const bounded = disclosure([
      { finding: { ...row, command: "sh check.sh" }, verdict: { proven: false, why: row.why } },
    ]);
    const shownBounded = publicUnprovenWords(bounded, "/repo");
    assert(!shownBounded.includes(claim) && shownBounded.includes(WITHHELD), "the bounded row is checked after path rewriting");
    for (const text of [summary, status])
      assert(!text.includes(claim) && text.includes(WITHHELD), "post-normalisation disclosure is withheld");
    const withheld = {
      key: "7:handback:0",
      state: "handback",
      startedAt: 2,
      outcome: { kind: "done", withheld: WITHHELD },
    } as unknown as Step;
    assert(!withUnprovenDisclosure("handed back", [review, withheld]).includes("Unproven review findings"), "a withheld report is not re-disclosed");
    const terminal = engineFacts.reasonFor("handed-back", { kind: "done", reason: "handed back" }, [review, withheld]);
    assert(!terminal.includes("Unproven review findings"), "the terminal reason respects the withheld report");
  });
  dir.cleanup();
}

if (failures() > 0) process.exit(1);
console.log("✓ test-lean-unproven-reconciliation");
