/**
 * smoke-tests/test-lean-direct-proof-review — on a direct-only run, review is ONE test-grounded
 * reviewer whose checks the driver runs, report-only.
 *
 * Acceptance checks 1 (end to end) and 2 of `PI_ENSEMBLE_LEAN_DIRECT_PROOF_REVIEW`, and the off arm:
 *
 *  - a seeded defect the stub reviewer's check proves red at head is a proven finding; a proven
 *    CRITICAL hands back naming it, a proven HIGH is disclosed on a `done`;
 *  - across clean / proven CRITICAL / unreadable reply / budget stop, exactly one child is
 *    dispatched, the branch head and the run's worktree are byte-identical before and after, the
 *    scratch tree is gone, and the unreadable and stopped rows are `error` with a non-empty
 *    `reason`, never `done`;
 *  - `"0"` runs today's adversarial + six-lens review.
 */
import { defaultConfig } from "../src/lean/config.ts";
import {
  NEW_BEHAVIOUR_CHECK,
  type ProofRow,
  REGRESSION_CHECK,
  direct,
  invariants as holds,
  reviewer,
} from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const invariants = (tag: string, r: ProofRow, o?: { moved?: boolean }) => holds(assert, tag, r, o);

// (B1) clean: no findings → done, with the telemetry on the reason.
{
  const r = await direct(reviewer({}, "REVIEW: DONE"), undefined);
  invariants("B1 clean", r);
  assert(
    r.outcome?.kind === "done",
    `(B1) a clean reply is done (${r.outcome?.kind} ${r.threw?.message ?? ""})`,
  );
  assert(
    /findings=0 proven=0 provenRegression=0 redAtBase=0 provenCritical=0 selfReview=true/.test(
      r.outcome?.reason ?? "",
    ),
    `(B1) the reason carries the telemetry (${r.outcome?.reason})`,
  );
  const brief = r.briefs[0];
  assert(
    brief !== undefined &&
      /\.worktrees\/lean-7-proof-/.test(brief.cwd ?? "") &&
      brief.prompt.includes(r.head) &&
      brief.prompt.includes("tier unit: green at head") &&
      brief.prompt.includes("FINDING:") &&
      brief.prompt.includes("REVIEW: DONE"),
    "(B1) the one child is briefed in a scratch tree with the range, the direct gate record and the reply format",
  );
}

// (A/B2) a seeded defect, proven CRITICAL → the report-only handback naming it; never done.
{
  const r = await direct(
    reviewer(
      { "proof-checks/add.sh": REGRESSION_CHECK },
      "FINDING: CRITICAL | proof-checks/add.sh | sh proof-checks/add.sh | add() subtracts its operands\nREVIEW: DONE",
    ),
    undefined,
  );
  invariants("B2 proven CRITICAL", r);
  assert(
    r.outcome?.kind === "error" &&
      /review blocked the direct head \(proven CRITICAL regression: add\(\) subtracts its operands/.test(
        r.outcome?.message ?? "",
      ) &&
      /provenCritical=1/.test(r.outcome?.reason ?? ""),
    `(B2) a proven CRITICAL hands back naming it (${r.outcome?.kind}: ${r.outcome?.message ?? r.threw?.message})`,
  );
  assert(
    (r.outcome?.dispatches ?? []).length === 1,
    "(B2) the reviewer's cost row rides the record",
  );
}

// (A) the same defect at HIGH, plus an unproven green CRITICAL: done, both disclosed.
{
  const r = await direct(
    reviewer(
      { "proof-checks/add.sh": NEW_BEHAVIOUR_CHECK, "proof-checks/ok.sh": "exit 0\n" },
      [
        "FINDING: HIGH | proof-checks/add.sh | sh proof-checks/add.sh | add() subtracts",
        "FINDING: CRITICAL | proof-checks/ok.sh | sh proof-checks/ok.sh | imagined bug",
        "REVIEW: DONE",
      ].join("\n"),
    ),
    undefined,
  );
  invariants("A high", r);
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" &&
      /findings=2 proven=1 provenRegression=0 redAtBase=1 provenCritical=0/.test(reason) &&
      /HIGH red at base too.*add\(\) subtracts/.test(reason) &&
      /CRITICAL unproven.*imagined bug/.test(reason),
    `(A) a HIGH red at base too and an unproven CRITICAL ship the head, disclosed (${r.outcome?.kind}: ${reason})`,
  );
}

// (B3) an unreadable reply → error with a non-empty reason, never done.
{
  const r = await direct(reviewer({}, "I read the diff and it looks fine."), undefined);
  invariants("B3 unreadable", r);
  assert(
    r.outcome?.kind === "error" &&
      /review incomplete/.test(r.outcome?.reason ?? "") &&
      /selfReview=true/.test(r.outcome?.reason ?? ""),
    `(B3) an unreadable reply is incomplete with a reason (${r.outcome?.kind}: ${r.outcome?.reason})`,
  );
}

// (B4) a budget stop → error with a non-empty reason, never done.
{
  const cfg = defaultConfig();
  cfg.budgets.review = { turns: 0, tokens: 0, minutes: 1 };
  const r = await direct(
    reviewer({}, "REVIEW: DONE", { killCause: "child-bound", ms: 2 * 60_000 }),
    undefined,
    { loadConfig: async () => cfg },
  );
  invariants("B4 budget", r);
  assert(
    r.outcome?.kind === "error" &&
      /review incomplete: review stopped: minutes budget 1 exceeded/.test(r.outcome?.reason ?? ""),
    `(B4) a budget stop is incomplete with a reason (${r.outcome?.kind}: ${r.outcome?.reason ?? r.threw?.message})`,
  );
}

// (C) off: today's adversarial + six-lens review runs, and no proof reviewer.
{
  const r = await direct(reviewer({}, "REVIEW: DONE"), "0");
  assert(r.children >= 2, `(C) off: the old seats run (${r.children} children)`);
  assert(r.briefs.length === 0, "(C) off: no proof reviewer is dispatched");
  assert(
    r.outcome?.kind === "done",
    `(C) off: the old clean pass (${r.outcome?.kind} ${r.threw?.message ?? ""})`,
  );
  assert(
    /adversarial and six-lens review clean/.test(r.outcome?.reason ?? ""),
    "(C) off: the old reason",
  );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-review");
