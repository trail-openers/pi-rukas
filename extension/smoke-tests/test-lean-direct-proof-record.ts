/**
 * smoke-tests/test-lean-direct-proof-record — #2758: the direct proof review's per-check evidence is
 * persisted, one JSONL record per stated finding, beside the run record, before the scratch tree
 * closes; the reason names the file.
 *
 *  - (P1) every field: the finding as stated, each head run and the base run (exit, killed, ms,
 *    output tail), the verdict and why, and the check file's text;
 *  - (P2) a finding over the cap is recorded as not run;
 *  - (P3) a finding the re-ask's answer added is flagged, a first-reply finding is not;
 *  - (P4) a failed write is named on the reason and changes nothing else;
 *  - (P5) the fix loop's rounds are recorded per check, with the head and the runs;
 *  - (P6) an output tail is clipped at 8 KB and the check text at 64 KB, on a character boundary.
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  CHECK_TEXT_MAX,
  RUN_TAIL_MAX,
  clipUtf8,
  proofRecordFile,
} from "../src/lean-direct-proof-record.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { ADD, GUARD_CHECK, ISSUE, ON, children } from "./lib/lean-direct-proof-fix-fixture.ts";
import {
  NEW_BEHAVIOUR_CHECK,
  REGRESSION_CHECK,
  direct,
  reviewer,
} from "./lib/lean-direct-proof-fixture.ts";
import { CHECK, FINDING, USAGE, seam, withSession } from "./lib/lean-direct-proof-reask-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const REL = ".pi/lean-state/7-proof-1.jsonl";
type Run = {
  exit: number | null;
  killed: boolean;
  ms: number;
  tail: string;
  tailTruncated: boolean;
};
type Rec = {
  issue: number;
  head: string;
  base: string;
  severity: string;
  check: string;
  command: string;
  claim: string;
  reask: boolean;
  reviewReasked: boolean;
  verdict: string;
  why: string;
  headRuns: Run[];
  baseRun: Run | null;
  checkText: string | null;
  checkTextTruncated: boolean;
  fixRounds: { round: number; head: string; state: string; why: string; runs: Run[] }[];
};
const records = (repoRoot: string): Rec[] => {
  const file = path.join(repoRoot, REL);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as Rec);
};
const byCheck = (recs: Rec[], check: string) => recs.find((r) => r.check === check);

assert(
  proofRecordFile("/repo", 7, 1) === path.join("/repo", REL),
  "(P0) the record sits beside the run record",
);

// (P1) every field, on a regression, a red-at-base and an unproven finding.
{
  const r = await direct(
    reviewer(
      {
        "proof-checks/a.sh": REGRESSION_CHECK,
        "proof-checks/b.sh": NEW_BEHAVIOUR_CHECK,
        "proof-checks/ok.sh": "exit 0\n",
      },
      [
        "FINDING: CRITICAL | proof-checks/a.sh | sh proof-checks/a.sh | a changed",
        "FINDING: HIGH | proof-checks/b.sh | sh proof-checks/b.sh | add subtracts",
        "FINDING: LOW | proof-checks/ok.sh | sh proof-checks/ok.sh | imagined",
        "REVIEW: DONE",
      ].join("\n"),
    ),
    undefined,
  );
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" && reason.includes(`selfReview=true checks=${REL};`),
    `(P1) the review is done and the reason names the file (${reason})`,
  );
  const recs = records(r.repoRoot);
  assert(recs.length === 3, `(P1) one record per stated finding (${recs.length})`);
  const a = byCheck(recs, "proof-checks/a.sh");
  assert(
    a !== undefined &&
      a.issue === 7 &&
      a.head === r.head &&
      a.base === r.baseSha &&
      a.severity === "CRITICAL" &&
      a.command === "sh proof-checks/a.sh" &&
      a.claim === "a changed" &&
      a.reask === false &&
      a.reviewReasked === false &&
      a.verdict === "regression" &&
      a.why === "green at base" &&
      a.checkText === REGRESSION_CHECK &&
      a.checkTextTruncated === false &&
      a.fixRounds.length === 0,
    `(P1) the regression's fields (${JSON.stringify(a)})`,
  );
  assert(
    a?.headRuns.length === 3 &&
      a.headRuns.every(
        (h) =>
          h.exit === 1 &&
          h.killed === false &&
          typeof h.ms === "number" &&
          h.ms >= 0 &&
          h.tail.includes("AssertionError: a is no longer 1") &&
          h.tailTruncated === false,
      ) &&
      a.baseRun?.exit === 0 &&
      a.baseRun.killed === false,
    `(P1) three head runs red on an assertion, one base run green (${JSON.stringify(a?.headRuns)})`,
  );
  const b = byCheck(recs, "proof-checks/b.sh");
  assert(
    b?.verdict === "red-at-base" && b.baseRun?.exit === 1 && b.headRuns.length === 3,
    `(P1) the red-at-base finding (${JSON.stringify(b)})`,
  );
  const ok = byCheck(recs, "proof-checks/ok.sh");
  assert(
    ok?.verdict === "unproven" &&
      ok.why === "run 1 of 3 passed" &&
      ok.headRuns.length === 1 &&
      ok.headRuns[0]?.exit === 0 &&
      ok.baseRun === null,
    `(P1) the unproven finding and why (${JSON.stringify(ok)})`,
  );
}

// (P2) a finding over the cap of six checks is recorded as not run.
{
  const checks: Record<string, string> = {};
  const lines: string[] = [];
  for (let n = 1; n <= 7; n++) {
    checks[`proof-checks/c${n}.sh`] = "exit 0\n";
    lines.push(`FINDING: LOW | proof-checks/c${n}.sh | sh proof-checks/c${n}.sh | claim ${n}`);
  }
  const r = await direct(reviewer(checks, `${lines.join("\n")}\nREVIEW: DONE`), undefined);
  const recs = records(r.repoRoot);
  const last = byCheck(recs, "proof-checks/c7.sh");
  assert(
    recs.length === 7 &&
      last?.verdict === "not-run" &&
      /over the cap of 6 checks, not run/.test(last.why) &&
      last.headRuns.length === 0 &&
      last.baseRun === null &&
      last.checkText === "exit 0\n",
    `(P2) the seventh finding is recorded, not run (${JSON.stringify(last)})`,
  );
}

// (P3) a re-ask: the first reply's grammar-valid finding is not flagged; the answer's addition is.
{
  const extra = "FINDING: LOW | proof-checks/g.sh | sh proof-checks/g.sh | a is 2";
  const first = `Findings (a heading the grammar refuses):\n${FINDING}\nREVIEW: DONE`;
  const s = seam({ ok: true, text: `${FINDING}\n${extra}\nREVIEW: DONE`, usage: USAGE, ms: 9 });
  const r = await direct(
    reviewer({ [CHECK]: REGRESSION_CHECK, "proof-checks/g.sh": GUARD_CHECK }, first, withSession),
    undefined,
    { continueSession: s.fn },
  );
  const reason = r.outcome?.reason ?? "";
  const recs = records(r.repoRoot);
  const kept = byCheck(recs, CHECK);
  const added = byCheck(recs, "proof-checks/g.sh");
  assert(
    /reask=true reaskFirstShaped=2 checks=/.test(reason) &&
      kept?.reask === false &&
      kept.reviewReasked === true &&
      added?.reask === true &&
      added.reviewReasked === true,
    `(P3) the re-ask's addition is flagged (${reason} ${JSON.stringify(recs.map((x) => [x.check, x.reask]))})`,
  );
}

// (P4) a write that fails is named on the reason, and nothing else about the outcome changes.
{
  const dispatch = () =>
    reviewer(
      { "proof-checks/a.sh": REGRESSION_CHECK },
      "FINDING: CRITICAL | proof-checks/a.sh | sh proof-checks/a.sh | a changed\nREVIEW: DONE",
    );
  const good = await direct(dispatch(), undefined);
  const bad = await direct(dispatch(), undefined, {}, (repoRoot) => {
    mkdirSync(path.join(repoRoot, REL), { recursive: true });
  });
  const okReason = good.outcome?.reason ?? "";
  const badReason = bad.outcome?.reason ?? "";
  const failTag = new RegExp(` checksUnwritten=${REL.replace(/\./g, "\\.")} \\([^)]+\\)`);
  assert(
    failTag.test(badReason),
    `(P4) the failed write is named on the reason (${badReason || bad.threw?.message})`,
  );
  assert(
    bad.outcome?.kind === good.outcome?.kind &&
      badReason.replace(failTag, "") === okReason.replace(` checks=${REL}`, "") &&
      bad.sameHead &&
      bad.sameTree,
    `(P4) the outcome is otherwise unchanged (${okReason} | ${badReason})`,
  );
}

// (P5) the fix loop's rounds: the guard reading (round 0) and round 1's re-run, per check.
{
  const r = await direct(
    children(
      reviewer(
        { "proof-checks/b.sh": NEW_BEHAVIOUR_CHECK, "proof-checks/g.sh": GUARD_CHECK },
        [
          "FINDING: HIGH | proof-checks/b.sh | sh proof-checks/b.sh | add subtracts",
          "FINDING: LOW | proof-checks/g.sh | sh proof-checks/g.sh | a is 2",
          "REVIEW: DONE",
        ].join("\n"),
      ),
      [
        (wt) => {
          put(wt, "feature.ts", ADD);
          return "fixed add";
        },
      ],
    ),
    undefined,
    { fetchIssueBody: async () => ISSUE },
    () => {},
    () => {},
    ON,
  );
  const reason = r.outcome?.reason ?? "";
  const recs = records(r.repoRoot);
  const b = byCheck(recs, "proof-checks/b.sh");
  const g = byCheck(recs, "proof-checks/g.sh");
  assert(
    /accepted=1/.test(reason) && reason.includes(`checks=${REL}`),
    `(P5) the loop accepted a round and the reason names the file (${reason})`,
  );
  assert(
    b?.fixRounds.length === 1 &&
      b.fixRounds[0]?.round === 1 &&
      b.fixRounds[0].state === "green" &&
      /^[0-9a-f]{40}$/.test(b.fixRounds[0].head) &&
      b.fixRounds[0].head !== r.head &&
      b.fixRounds[0].runs.length === 3 &&
      b.fixRounds[0].runs.every((x) => x.exit === 0),
    `(P5) the blocking check's round 1 is recorded green (${JSON.stringify(b?.fixRounds)})`,
  );
  assert(
    g?.fixRounds.map((x) => `${String(x.round)}:${x.state}`).join(",") === "0:green,1:green" &&
      g.fixRounds[0]?.head === r.head,
    `(P5) the guard's reading before round 1 and its re-run are recorded (${JSON.stringify(g?.fixRounds)})`,
  );
}

// (P6) the caps: an output tail at 8 KB, the check text at 64 KB.
{
  const big = `# ${"x".repeat(70 * 1024)}\nhead -c 20000 /dev/zero | tr '\\0' y\necho\necho "AssertionError: big"\nexit 1\n`;
  const r = await direct(
    reviewer(
      { "proof-checks/big.sh": big },
      "FINDING: HIGH | proof-checks/big.sh | sh proof-checks/big.sh | big\nREVIEW: DONE",
    ),
    undefined,
  );
  const rec = byCheck(records(r.repoRoot), "proof-checks/big.sh");
  const run = rec?.headRuns[0];
  assert(
    run !== undefined &&
      Buffer.byteLength(run.tail) <= RUN_TAIL_MAX &&
      run.tailTruncated === true &&
      run.tail.includes("AssertionError: big"),
    `(P6) the output tail is clipped to ${RUN_TAIL_MAX} bytes (${run?.tail.length})`,
  );
  assert(
    rec?.checkText !== null &&
      rec !== undefined &&
      Buffer.byteLength(rec.checkText ?? "") <= CHECK_TEXT_MAX &&
      rec.checkTextTruncated === true &&
      (rec.checkText ?? "").startsWith("# xxx"),
    `(P6) the check text is clipped to ${CHECK_TEXT_MAX} bytes`,
  );
  const tail = clipUtf8("é".repeat(5000), 8191, "tail");
  const head = clipUtf8("é".repeat(5000), 8191, "head");
  assert(
    tail.truncated &&
      head.truncated &&
      Buffer.byteLength(tail.text) <= 8191 &&
      Buffer.byteLength(head.text) <= 8191 &&
      !tail.text.includes("�") &&
      !head.text.includes("�") &&
      clipUtf8("short", 10, "tail").truncated === false,
    "(P6) a clip never splits a character",
  );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-record");
