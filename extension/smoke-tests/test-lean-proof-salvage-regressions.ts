#!/usr/bin/env bun
/** Regression rows for bounded proof-review salvage and reviewer-controlled redaction. */
import { boundClause } from "../src/lean-direct-proof-bound.ts";
import {
  ProofEvidence,
  RUN_TAIL_MAX,
  proofRecordLines,
  runRecord,
} from "../src/lean-direct-proof-record.ts";
import { proofSalvageText, PROOF_SALVAGE_MAX } from "../src/lean-direct-proof-review-normalise.ts";
import { keepBoundEndFindings } from "../src/lean-direct-proof-review-bound-end.ts";
import { proofReplyEvidence } from "../src/lean-direct-proof-review-checks.ts";
import { directReviewCause } from "../src/lean-direct-review-switch.ts";
import type { Step } from "../src/lean/state.ts";
import type { PiJsonEvent } from "../src/pi-event-shapes.ts";
import { createProofSalvage } from "../src/spawn-salvage.ts";
import { result } from "./lib/lean-review-fixtures.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const credential = "sk-ant-api03-aB3dE5fG7hJ9kL1mN2pQ4rS6tU8vW0xY2zA4bC6d";

function assistant(text: string, input: number): PiJsonEvent {
  return {
    type: "message_end",
    message: {
      role: "assistant",
      stopReason: "toolUse",
      content: [{ type: "text", text }],
      usage: { input },
    },
  };
}

// Input-window truncation is not retention exhaustion: a later turn still has room.
{
  const salvage = createProofSalvage();
  const first = `FINDING: HIGH | proof-checks/a.sh | sh proof-checks/a.sh | first turn\n${"x".repeat(PROOF_SALVAGE_MAX)}\n`;
  salvage.observe(assistant(first, 1));
  salvage.observe(
    assistant("FINDING: HIGH | proof-checks/b.sh | sh proof-checks/b.sh | second turn", 2),
  );
  assert(
    salvage.text().includes("first turn") && salvage.text().includes("second turn"),
    `an over-long input does not discard later findings (${salvage.text().slice(0, 300)})`,
  );
  assert(salvage.truncated(), "the input window truncation remains disclosed");
}

// A tail slice beginning just after a newline starts with a complete line, not a partial one.
{
  const half = Math.floor((PROOF_SALVAGE_MAX - 1) / 2);
  const finding =
    "FINDING: HIGH | proof-checks/b.sh | sh proof-checks/b.sh | tail boundary finding";
  const tail = `${finding}\n${"y".repeat(half - finding.length - 1)}`;
  const text = `${"x".repeat(PROOF_SALVAGE_MAX)}\n${tail}`;
  assert(text.slice(-half).startsWith(finding), "the fixture starts the tail on a line boundary");
  assert(
    proofSalvageText(text).includes("tail boundary finding"),
    "the complete first tail line is retained",
  );
}

// A raw tail slice must not turn the middle of a single line into a grammar finding.
{
  const prefix = "FINDING: HIGH | proof-checks/b.sh | sh proof-checks/b.sh | ";
  const finding = `${prefix}${"c".repeat(1000 - prefix.length)}`;
  const text = `${"x".repeat(PROOF_SALVAGE_MAX)}${finding}`;
  const evidence = proofReplyEvidence(proofSalvageText(text));
  assert(
    evidence.valid.length === 0 && evidence.shaped === 0,
    `a mid-line tail fragment is not fabricated evidence (${JSON.stringify(evidence)})`,
  );
}

// A finding outside the old fixed head/tail window is still evidence when a long reply is cut.
{
  const middle =
    "FINDING: HIGH | proof-checks/middle.sh | sh proof-checks/middle.sh | finding in the middle of a long review reply";
  const text = `Findings: none\n${"x".repeat(40_000)}\n${middle}\n${"y".repeat(20_000)}`;
  const kept = await keepBoundEndFindings(
    {
      exec: async () => {
        throw new Error("offline git stub");
      },
    } as never,
    {
      scratch: process.cwd(),
      head: "a".repeat(40),
      base: "b".repeat(40),
      result: result({
        role: "developer",
        ok: false,
        text,
        boundedPartial: {
          bound: "token-budget",
          turns: 2,
          tokens: 1001,
          budgetTokens: 1000,
        },
      }),
      preserveRows: true,
    },
  );
  assert(
    kept.total === 1,
    `AC2 does not turn a filed finding into findings=0 when a long reply is windowed; total=${String(kept.total)}`,
  );
  assert(
    kept.rows.some((row) => row.includes("finding in the middle")),
    `AC2 keeps a finding filed in the unread middle of a long reply; rows=${JSON.stringify(kept.rows)}`,
  );
  const salvage = createProofSalvage();
  salvage.observe(assistant(text, 1));
  assert(
    salvage.text().includes("finding in the middle"),
    "the streaming proof-seat accumulator keeps the same middle finding",
  );
}

// A grammar-valid finding in the middle survives a crowd of prose-stated lines.
{
  const prose = (i: number) => `HIGH: prose ${String(i)} ${"x".repeat(120)}`;
  const valid = "FINDING: HIGH | proof-checks/b.sh | sh proof-checks/b.sh | valid middle finding";
  const text = [
    ...Array.from({ length: 120 }, (_, i) => prose(i)),
    valid,
    ...Array.from({ length: 150 }, (_, i) => prose(120 + i)),
  ].join("\n");
  const kept = await keepBoundEndFindings(
    {
      exec: async () => {
        throw new Error("offline git stub");
      },
    } as never,
    {
      scratch: process.cwd(),
      head: "a".repeat(40),
      base: "b".repeat(40),
      result: result({
        role: "developer",
        ok: false,
        text,
        boundedPartial: { bound: "inactivity", turns: 10, tokens: 1000 },
      }),
    },
  );
  assert(
    kept.stated.length === 1 && kept.rows.some((row) => row.includes("valid middle finding")),
    `the middle grammar finding is retained (${JSON.stringify(kept.rows)})`,
  );
}

// Reviewer prose in a bound record is redacted before it is quoted.
{
  const bounded = result({
    role: "developer",
    text: `exposed ${credential}`,
    boundedPartial: {
      bound: "token-budget",
      turns: 1,
      tokens: 100,
      budgetTokens: 100,
      lastMessage: `exposed ${credential}`,
    },
  });
  const clause = boundClause(bounded) ?? "";
  assert(
    !clause.includes(credential) && clause.includes("[REDACTED]"),
    `the bound quote redacts credentials (${clause})`,
  );
}

// The error handback does not return an unredacted outcome message verbatim.
{
  const steps: Step[] = [
    {
      key: "7:direct:0",
      state: "direct",
      startedAt: 1,
      outcome: { kind: "delivered", directHead: "a".repeat(40) },
    },
    {
      key: "7:review:0",
      state: "review",
      startedAt: 2,
      outcome: {
        kind: "error",
        message: `review incomplete: exposed ${credential}`,
        reason: `review incomplete: exposed ${credential}`,
        directSalvage: ["HIGH exposed finding"],
      },
    },
  ];
  const cause = directReviewCause(steps) ?? "";
  assert(
    !cause.includes(credential) && cause.includes("[REDACTED]"),
    `the error handback redacts its stop text (${cause})`,
  );
}

// Redaction sees the whole run output before the 8 KiB tail window is cut.
{
  const password = "Sup3rSecretValue99";
  const urlPrefix = "https://user:";
  const suffix = "@example.com";
  const output = `${urlPrefix}${password}${suffix}${"h".repeat(RUN_TAIL_MAX - password.length - suffix.length)}`;
  const finding = {
    severity: "HIGH" as const,
    check: "proof-checks/b.sh",
    command: "sh proof-checks/b.sh",
    claim: "boundary credential",
  };
  const evidence = new ProofEvidence();
  evidence.head.set(finding, [
    runRecord({ code: 1, timedOut: false, ms: 1, output }),
  ]);
  const row = proofRecordLines({
    repoRoot: "/repo",
    issue: 7,
    stamp: 1,
    head: "a".repeat(40),
    base: "b".repeat(40),
    findings: [finding],
    judged: [],
    checks: new Map(),
    evidence,
    firstReply: undefined,
  })[0] ?? "";
  assert(
    !row.includes(password) && row.includes("[REDACTED]"),
    `a credential straddling the tail clip is redacted before clipping (${row.slice(0, 300)})`,
  );
}

if (failures() > 0) process.exit(1);
console.log("✓ test-lean-proof-salvage-regressions");
