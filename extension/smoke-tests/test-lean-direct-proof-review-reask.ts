import { adversarialChildBoundMs } from "../src/review-bounds.ts";
import {
  type ProofRow,
  REGRESSION_CHECK,
  direct,
  invariants as holds,
  reviewer,
} from "./lib/lean-direct-proof-fixture.ts";
/**
 * smoke-tests/test-lean-direct-proof-review-reask — #2757: an unreadable proof-review reply is asked
 * ONCE more, on the reviewer's own session, for the finding lines and the done line alone.
 *
 *  - a reply whose findings sit under a heading the strict grammar refuses ends with the findings
 *    read from the re-ask, `reask=true` on the reason, the re-ask billed as its own proof-reviewer
 *    row, and the re-ask asked in the scratch tree with the reviewer's checks still in it;
 *  - an unreadable re-ask, a failed re-ask and a missing session stay `review incomplete`, naming
 *    both reasons;
 *  - a readable first reply never re-asks.
 */
import {
  CHECK,
  FINDING,
  HEADED,
  SESSION,
  USAGE,
  seam,
  withSession,
} from "./lib/lean-direct-proof-reask-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const invariants = (tag: string, r: ProofRow) => holds(assert, tag, r);

/** One headed (or other) first reply, re-asked into `answer`. */
async function reasked(first: string, answer: string) {
  const s = seam({ ok: true, text: answer, usage: USAGE, ms: 9 });
  const r = await direct(reviewer({ [CHECK]: REGRESSION_CHECK }, first, withSession), undefined, {
    continueSession: s.fn,
  });
  return { r, s, reason: r.outcome?.reason ?? "" };
}

// (R1) a headed reply + a readable re-ask → done, findings read via the re-ask.
{
  const s = seam({ ok: true, text: `${FINDING}\nREVIEW: DONE`, usage: USAGE, ms: 9 });
  const r = await direct(reviewer({ [CHECK]: REGRESSION_CHECK }, HEADED, withSession), undefined, {
    continueSession: s.fn,
  });
  invariants("R1 re-asked", r);
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done",
    `(R1) the re-asked review is done (${r.outcome?.kind}: ${reason} ${r.threw?.message ?? ""})`,
  );
  assert(
    /findings=1 proven=1 provenRegression=1/.test(reason) &&
      /reask=true reaskFirstShaped=2/.test(reason),
    `(R1) the findings came from the re-ask and the reason says so (${reason})`,
  );
  assert(s.asks.length === 1, `(R1) exactly one re-ask (got ${s.asks.length})`);
  const ask = s.asks[0];
  assert(
    ask !== undefined &&
      ask.transcriptPath === SESSION &&
      ask.role === "developer" &&
      /\.worktrees\/lean-7-proof-/.test(ask.cwd) &&
      ask.prompt.includes("REVIEW: DONE") &&
      ask.prompt.includes("FINDING:") &&
      ask.boundMs === adversarialChildBoundMs(),
    "(R1) the re-ask resumes the reviewer's own session in the scratch tree, at the reviewer's bound",
  );
  assert(ask?.checkPresent === true, "(R1) the scratch tree still holds the reviewer's check");
  const rows = r.outcome?.dispatches ?? [];
  assert(
    rows.length === 2 &&
      rows.every((d) => d.role === "proof-reviewer") &&
      rows[1]?.usage.input === 11 &&
      rows[1]?.usage.output === 7,
    `(R1) the re-ask is billed as its own proof-reviewer row (${JSON.stringify(rows)})`,
  );
}

// (R2) the re-ask is unreadable too → incomplete, naming both reasons, both billed.
{
  const s = seam({
    ok: true,
    text: "Findings:\n- HIGH: a is 2\nREVIEW: DONE",
    usage: USAGE,
    ms: 9,
  });
  const r = await direct(reviewer({ [CHECK]: REGRESSION_CHECK }, HEADED, withSession), undefined, {
    continueSession: s.fn,
  });
  invariants("R2 unreadable re-ask", r);
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "error" &&
      /review incomplete: the reviewer's reply was unreadable: an unreadable finding line: Findings \(all red/.test(
        reason,
      ) &&
      /re-ask/.test(reason) &&
      /an unreadable finding line: Findings:/.test(reason) &&
      !/reask=true/.test(reason),
    `(R2) an unreadable re-ask stays incomplete, naming both reasons (${reason})`,
  );
  assert(s.asks.length === 1, "(R2) one try only");
  assert((r.outcome?.dispatches ?? []).length === 2, "(R2) the re-ask that ran is billed");
}

// (R3) the re-ask child fails → incomplete, naming both reasons.
{
  const s = seam({ ok: false, reason: "spawn-failed" });
  const r = await direct(reviewer({ [CHECK]: REGRESSION_CHECK }, HEADED, withSession), undefined, {
    continueSession: s.fn,
  });
  invariants("R3 failed re-ask", r);
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "error" &&
      /the reviewer's reply was unreadable/.test(reason) &&
      /re-ask.*spawn-failed/.test(reason),
    `(R3) a failed re-ask stays incomplete, naming both reasons (${reason})`,
  );
}

// (R4) no session to resume → incomplete, naming both reasons; nothing is asked.
{
  const s = seam({ ok: true, text: `${FINDING}\nREVIEW: DONE` });
  const r = await direct(reviewer({ [CHECK]: REGRESSION_CHECK }, HEADED), undefined, {
    continueSession: s.fn,
  });
  invariants("R4 no session", r);
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "error" &&
      /the reviewer's reply was unreadable/.test(reason) &&
      /re-ask.*session/.test(reason),
    `(R4) a missing session stays incomplete, naming both reasons (${reason})`,
  );
  assert(s.asks.length === 0, "(R4) nothing is asked without a session");
}

// (R5) a readable first reply never re-asks.
{
  const s = seam({ ok: true, text: "REVIEW: DONE" });
  const r = await direct(
    reviewer({ [CHECK]: REGRESSION_CHECK }, `${FINDING}\nREVIEW: DONE`, withSession),
    undefined,
    { continueSession: s.fn },
  );
  invariants("R5 readable", r);
  assert(
    r.outcome?.kind === "done" && !/reask=true/.test(r.outcome?.reason ?? ""),
    `(R5) a readable reply is done without a re-ask (${r.outcome?.reason})`,
  );
  assert(s.asks.length === 0, "(R5) no re-ask on a readable reply");
  assert((r.outcome?.dispatches ?? []).length === 1, "(R5) one cost row");
}

// (F1a/b) a re-ask that answers no finding over a first reply that had finding-shaped lines is
// incomplete: `REVIEW: DONE` alone, or prose then done, can never read as a clean review.
for (const [tag, answer] of [
  ["F1a done alone", "REVIEW: DONE"],
  ["F1b prose then done", "On reflection the change is fine.\nREVIEW: DONE"],
] as const) {
  const { r, s, reason } = await reasked(HEADED, answer);
  invariants(tag, r);
  assert(
    r.outcome?.kind === "error" &&
      /the re-ask did not help: its answer fell short of the first reply: it reported no finding over a first reply with 2 finding-shaped line/.test(
        reason,
      ) &&
      /reaskFirstShaped=2/.test(reason) &&
      !/reask=true/.test(reason),
    `(${tag}) a re-ask to zero findings stays incomplete (${reason})`,
  );
  assert(s.asks.length === 1 && (r.outcome?.dispatches ?? []).length === 2, `(${tag}) billed once`);
}

// (F1c) a re-ask that downgrades the first reply's grammar-valid HIGH to LOW is incomplete.
{
  const { r, reason } = await reasked(HEADED, `${FINDING.replace("HIGH", "LOW")}\nREVIEW: DONE`);
  invariants("F1c downgrade", r);
  assert(
    r.outcome?.kind === "error" &&
      /dropped or downgraded the first reply's HIGH proof-checks\/add\.sh/.test(reason),
    `(F1c) a downgraded finding stays incomplete (${reason})`,
  );
}

// (F1d) a re-ask that returns fewer findings than the first reply wrote in grammar is incomplete,
// and one that keeps the count but swaps a check for another drops it.
{
  const other = "FINDING: MEDIUM | proof-checks/b.sh | sh proof-checks/b.sh | b is wrong";
  const first = `${HEADED.replace("REVIEW: DONE", other)}\nREVIEW: DONE`;
  const fewer = await reasked(first, `${FINDING}\nREVIEW: DONE`);
  invariants("F1d fewer", fewer.r);
  assert(
    fewer.r.outcome?.kind === "error" &&
      /it reported 1 finding\(s\) where the first reply wrote 2 in grammar/.test(fewer.reason) &&
      /reaskFirstShaped=3/.test(fewer.reason),
    `(F1d) a re-ask with fewer findings stays incomplete (${fewer.reason})`,
  );
  const swapped = await reasked(
    first,
    `${FINDING}\n${other.replace("b.sh", "c.sh").replace("b.sh", "c.sh")}\nREVIEW: DONE`,
  );
  assert(
    swapped.r.outcome?.kind === "error" &&
      /dropped or downgraded the first reply's MEDIUM proof-checks\/b\.sh/.test(swapped.reason),
    `(F1d) a re-ask that drops a check behind an equal count stays incomplete (${swapped.reason})`,
  );
}

// (F1e) the ONE reply that may re-ask to zero: no finding-shaped line, failed only on its done line.
{
  const { r, s, reason } = await reasked(
    "I could not prove any defect in this change.",
    "REVIEW: DONE",
  );
  invariants("F1e missing done line only", r);
  assert(
    r.outcome?.kind === "done" &&
      /findings=0 proven=0/.test(reason) &&
      /reask=true reaskFirstShaped=0/.test(reason),
    `(F1e) a reply missing only its done line may re-ask to a clean review (${reason})`,
  );
  assert(s.asks.length === 1, "(F1e) it was re-asked once");
}

// (F1f) a reply whose grammar-valid findings lack only the done line may NOT re-ask to zero.
{
  const { r, reason } = await reasked(`I wrote one check.\n${FINDING}`, "REVIEW: DONE");
  invariants("F1f findings without done", r);
  assert(
    r.outcome?.kind === "error" && /reaskFirstShaped=1/.test(reason) && !/reask=true/.test(reason),
    `(F1f) findings without a done line cannot re-ask to zero (${reason})`,
  );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-review-reask");
