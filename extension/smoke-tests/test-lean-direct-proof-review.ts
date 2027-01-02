/**
 * smoke-tests/test-lean-direct-proof-review — on a direct-only run, review is ONE test-grounded
 * reviewer whose checks the driver runs, report-only.
 *
 * Acceptance checks 1 (end to end) and 2 of the direct proof review, and the off arm:
 *
 *  - a seeded defect the stub reviewer's check proves red at head is a proven finding; a proven
 *    CRITICAL or HIGH is disclosed on a `done` and blocks the certificate;
 *  - across clean / proven CRITICAL / unreadable reply / budget stop, exactly one child is
 *    dispatched, the branch head and the run's worktree are byte-identical before and after, the
 *    scratch tree is gone, and the unreadable and stopped rows are `error` with a non-empty
 *    `reason`, never `done`;
 *  - `"0"` runs today's adversarial + six-lens review.
 */
import { defaultConfig } from "../src/lean/config.ts";
import type { Outcome } from "../src/lean/state.ts";
import { e2eReviewHandler } from "./lib/lean-direct-e2e-review.ts";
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
  const progress: Partial<Outcome>[] = [];
  const r = await direct(reviewer({}, "REVIEW: DONE"), {}, () => {}, (ctx) => {
    ctx.noteProgress = (fields) => {
      progress.push(fields);
    };
  });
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
  assert(
    progress.every((fields) => Object.keys(fields).length > 0),
    `(B1) a clean review does not request an empty progress write (${JSON.stringify(progress)})`,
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

// (A/B2) a seeded regression, proven CRITICAL → disclosed on a `done`: the certificate blocks.
{
  const r = await direct(
    reviewer(
      { "proof-checks/add.sh": REGRESSION_CHECK },
      "FINDING: CRITICAL | proof-checks/add.sh | sh proof-checks/add.sh | add() subtracts its operands\nREVIEW: DONE",
    ),
  );
  invariants("B2 proven CRITICAL", r);
  assert(
    r.outcome?.kind === "done" &&
      /CRITICAL proven regression: add\(\) subtracts its operands/.test(r.outcome?.reason ?? "") &&
      /provenCritical=1/.test(r.outcome?.reason ?? ""),
    `(B2) a proven CRITICAL regression is disclosed; the certificate blocks (${r.outcome?.kind}: ${r.outcome?.reason ?? r.threw?.message})`,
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
  );
  invariants("A high", r);
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" &&
      /findings=2 proven=1 provenRegression=0 redAtBase=1 provenCritical=0/.test(reason) &&
      /HIGH red at base too.*add\(\) subtracts/.test(reason) &&
      /CRITICAL unproven.*imagined bug/.test(reason),
    `(A) a HIGH red at base too and an unproven CRITICAL are disclosed; the HIGH blocks (${r.outcome?.kind}: ${reason})`,
  );
  assert(
    r.outcome?.directUnproven?.some(
      (row) =>
        row.severity === "CRITICAL" && row.claim === "imagined bug" && row.why.includes("passed"),
    ) === true,
    `(A) the unproven finding keeps its complete claim and verdict reason for later disclosures (${JSON.stringify(r.outcome?.directUnproven)})`,
  );
}

// (B3) an unreadable reply → error with a non-empty reason, never done.
{
  const writes: Partial<Outcome>[] = [];
  const oldRow = { severity: "LOW" as const, claim: "old", check: "old.sh", why: "passed" };
  const r = await direct(reviewer({}, "I read the diff and it looks fine."), {}, () => {}, (ctx) => {
    ctx.steps.push({
      key: ctx.stepKey,
      state: "review",
      startedAt: 1,
      progress: { directUnproven: [oldRow] },
    });
    ctx.noteProgress = (fields) => {
      writes.push(fields);
    };
  });
  invariants("B3 unreadable", r);
  assert(
    r.outcome?.kind === "error" &&
      /review incomplete/.test(r.outcome?.reason ?? "") &&
      /selfReview=true/.test(r.outcome?.reason ?? ""),
    `(B3) an unreadable reply is incomplete with a reason (${r.outcome?.kind}: ${r.outcome?.reason})`,
  );
  assert(
    writes.at(-1)?.directUnproven?.length === 0,
    `(B3) a clean retry clears an earlier disclosure (${JSON.stringify(writes)})`,
  );
}

// (B4) a budget stop → error with a non-empty reason, never done.
{
  const cfg = defaultConfig();
  cfg.budgets.review = { turns: 0, tokens: 0, minutes: 1 };
  const r = await direct(
    reviewer({}, "REVIEW: DONE", { killCause: "child-bound", ms: 2 * 60_000 }),
    { loadConfig: async () => cfg },
  );
  invariants("B4 budget", r);
  assert(
    r.outcome?.kind === "error" &&
      /review incomplete: review stopped: minutes budget 1 exceeded/.test(r.outcome?.reason ?? ""),
    `(B4) a budget stop is incomplete with a reason (${r.outcome?.kind}: ${r.outcome?.reason ?? r.threw?.message})`,
  );
}

// (E2E) the offline review fixture answers the proof reviewer in the current grammar.
{
  const r = await direct(
    async () => {
      throw new Error("the e2e fixture must answer the reviewer itself");
    },
    {},
    () => {},
    () => {},
    {},
    async (ctx, deps) => {
      try {
        return { outcome: await e2eReviewHandler(deps)(ctx) };
      } catch (err) {
        return { threw: err as Error };
      }
    },
  );
  assert(
    r.threw === undefined && r.outcome?.kind === "done",
    `(E2E) the offline reviewer completes the production review (${r.outcome?.kind}: ${r.threw?.message ?? r.outcome?.reason ?? ""})`,
  );
  assert(
    r.sameHead && r.sameTree && r.leftovers.length === 0,
    "(E2E) the offline review leaves the run tree and refs untouched",
  );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-review");
