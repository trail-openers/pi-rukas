/**
 * smoke-tests/test-lean-direct-early-review — `PI_ENSEMBLE_LEAN_DIRECT_EARLY_REVIEW`: the proof reviewer
 * bought at the direct head, while the direct gate runs, and claimed by the review step (#2676, #2800).
 *
 *  (1) off (unset or `0`) buys nothing early, and the review step's brief and reason are the serial ones;
 *  (2) on, with head, base, issue body and config unchanged, the review claims the early reply: no second
 *      child, its checks run by the driver, publish's own ref change accepted, the reviewer's own start
 *      and end on the reason;
 *  (3) any of the four changed discards it — aborted, its scratch tree gone, its row billed,
 *      `earlyDiscarded=<why>` — and reviews serially as today;
 *  (4) a ref publish does not move, or another sha on the branch, discards it and reviews serially;
 *  (5) one early reviewer per run, and only with at least 4 cores.
 */
import { endEarlyReview } from "../src/lean-direct-early-review.ts";
import { defaultConfig } from "../src/lean/config.ts";
import { BODY, earlyRow, held } from "./lib/lean-direct-early-fixture.ts";
import { REGRESSION_CHECK, reviewer } from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots, git } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const CLEAN = "REVIEW: DONE";
const FINDING =
  "FINDING: CRITICAL | proof-checks/add.sh | sh proof-checks/add.sh | a is no longer 1\nREVIEW: DONE";

// (1) off: unset and "0" buy nothing early, and the review's reason carries no early token.
for (const env of [undefined, "0"]) {
  const r = await earlyRow({ env, early: reviewer({}, CLEAN) });
  assert(
    r.earlyBriefs.length === 0 && r.serialBriefs.length === 1,
    `(1 ${String(env)}) off: no early child, the review buys its one reviewer (${r.earlyBriefs.length}/${r.serialBriefs.length})`,
  );
  assert(
    r.outcome?.kind === "done" && !/early/i.test(r.reason),
    `(1 ${String(env)}) off: the serial review's reason, with no early token (${r.reason})`,
  );
  assert(
    r.serialBriefs[0]?.prompt.includes("tier unit: green at head") === true &&
      !/still running/.test(r.serialBriefs[0]?.prompt ?? ""),
    `(1 ${String(env)}) off: the brief quotes the gate's verdict, as before`,
  );
}

// (2) claimed: one child, bought early; its proven regression is the driver's; publish's push accepted.
{
  const r = await earlyRow({
    env: "1",
    early: reviewer({ "proof-checks/add.sh": REGRESSION_CHECK }, FINDING),
  });
  assert(
    r.earlyBriefs.length === 1 && r.serialBriefs.length === 0,
    `(2) the review claims the early reply and buys nobody (${r.earlyBriefs.length}/${r.serialBriefs.length}: ${r.reason})`,
  );
  assert(
    r.outcome?.kind === "done" &&
      /CRITICAL proven regression: a is no longer 1/.test(r.reason) &&
      /provenCritical=1/.test(r.reason),
    `(2) the driver ran the claimed reviewer's check: proven at the head, green at the base (${r.reason})`,
  );
  assert(
    / earlyStartedAt=\d+ earlyEndedAt=\d+/.test(r.reason) && !/earlyDiscarded/.test(r.reason),
    `(2) the reason carries the early reviewer's own start and end (${r.reason})`,
  );
  assert(
    /still running/.test(r.earlyBriefs[0]?.prompt ?? "") &&
      !(r.earlyBriefs[0]?.prompt ?? "").includes("tier unit: green at head") &&
      (r.earlyBriefs[0]?.prompt ?? "").includes(r.head),
    "(2) the early brief says the gate is still running, and names the head",
  );
  assert(
    /\.worktrees\/lean-7-proof-/.test(r.earlyBriefs[0]?.cwd ?? ""),
    `(2) the early child works in a proof scratch tree (${r.earlyBriefs[0]?.cwd})`,
  );
  assert(
    r.rows.filter((x) => x === "proof-reviewer").length === 1,
    `(2) the claimed reviewer is billed once (${r.rows.join()})`,
  );
  assert(r.leftovers.length === 0, `(2) no scratch tree is left (${r.leftovers.join()})`);
  assert(
    r.sidecar.length === 1 &&
      r.sidecar[0]?.fate === "claimed" &&
      (r.sidecar[0]?.row as { role?: string } | undefined)?.role === "proof-reviewer",
    `(2) the claim is recorded with its cost row (${JSON.stringify(r.sidecar)})`,
  );
}

// (3) each of the four identities changed: discarded and reviewed serially.
const discards: [string, Parameters<typeof earlyRow>[0]["over"], string][] = [
  ["issue-body", { fetchIssueBody: async () => `${BODY} (edited)` }, "issue-body"],
  [
    "config",
    {
      loadConfig: async () => ({ ...defaultConfig(), autoMerge: true }),
    },
    "config",
  ],
];
for (const [tag, over, why] of discards) {
  const child = held(CLEAN);
  const r = await earlyRow({ env: "1", early: child.dispatch, over, between: () => child.started });
  assert(
    child.aborted() && r.serialBriefs.length === 1,
    `(3 ${tag}) the early child is aborted and the review buys its own (${child.aborted()} ${r.serialBriefs.length})`,
  );
  assert(
    r.reason.includes(` earlyDiscarded=${why}`),
    `(3 ${tag}) the reason says why (${r.reason})`,
  );
  assert(
    r.rows.filter((x) => x === "proof-reviewer").length === 2,
    `(3 ${tag}) the discarded child is billed beside the serial one (${r.rows.join()})`,
  );
  assert(r.leftovers.length === 0, `(3 ${tag}) its scratch tree is gone (${r.leftovers.join()})`);
}
{
  // Publish pushed another head: the review's head is not the one bought for.
  const child = held(CLEAN);
  const r = await earlyRow({
    env: "1",
    early: child.dispatch,
    between: () => child.started,
    publish: ({ wt }) => {
      git(wt, "commit", "-q", "--allow-empty", "-m", "another");
      return git(wt, "rev-parse", "HEAD");
    },
  });
  assert(
    child.aborted() && r.serialBriefs.length === 1 && r.reason.includes(" earlyDiscarded=head"),
    `(3 head) another published head discards the early reviewer (${r.reason})`,
  );
}
{
  // The run's base is another commit than the one the early reviewer was bought against.
  const child = held(CLEAN);
  const r = await earlyRow({
    env: "1",
    early: child.dispatch,
    between: async ({ repoRoot, ctx }) => {
      await child.started;
      ctx.run.baseSha = git(repoRoot, "rev-parse", "main~1");
    },
  });
  assert(
    child.aborted() && r.serialBriefs.length === 1 && r.reason.includes(" earlyDiscarded=base"),
    `(3 base) another base discards the early reviewer (${r.reason})`,
  );
}

// (4) a ref publish did not move, or another sha on the run's branch: the early reply is dropped and the
//     review starts fresh, as it would have without the early start.
const moves: [string, (r: { repoRoot: string; wt: string }) => void][] = [
  ["stray ref", ({ repoRoot }) => git(repoRoot, "branch", "stray")],
  // The run's branch and tree go to a sha publish never pushed; origin still gets the head.
  [
    "branch sha",
    ({ wt }) => git(wt, "commit", "-q", "--allow-empty", "-m", "a sha publish never pushed"),
  ],
];
for (const [tag, move] of moves) {
  const r = await earlyRow({ env: "1", early: reviewer({}, CLEAN), between: move });
  assert(
    r.reason.includes(" earlyDiscarded=refs") && r.serialBriefs.length === 1,
    `(4 ${tag}) discarded and reviewed serially (${r.outcome?.kind}: ${r.reason})`,
  );
  assert(
    r.rows.filter((x) => x === "proof-reviewer").length === 2 &&
      r.sidecar.some((l) => l.fate === "discarded" && l.why === "refs" && l.row !== undefined),
    `(4 ${tag}) the dropped child is billed and recorded (${r.rows.join()} ${JSON.stringify(r.sidecar)})`,
  );
}

// (5) one per run, and at least 4 cores.
{
  const r = await earlyRow({ env: "1", early: reviewer({}, CLEAN), twice: true });
  assert(
    r.earlyBriefs.length === 1 &&
      r.starts[0]?.started === true &&
      r.starts[1]?.started === false &&
      r.starts[1]?.why === "one-per-run",
    `(5) a second early start in the run buys nobody (${JSON.stringify(r.starts)})`,
  );
}
{
  // The run's end (`endEarlyReview`, the engine's `finally`) releases the bound: a resume buys afresh.
  const r = await earlyRow({
    env: "1",
    early: reviewer({}, CLEAN),
    beforeReview: async (repoRoot) => {
      await endEarlyReview(repoRoot, 7);
    },
  });
  assert(
    / earlyReview=none/.test(r.reason) && r.serialBriefs.length === 1,
    `(5) after the run's end the review finds none and reviews serially (${r.reason})`,
  );
}
for (const [cpus, buys] of [
  [3, false],
  [4, true],
] as [number, boolean][]) {
  const r = await earlyRow({ env: "1", early: reviewer({}, CLEAN), cpus });
  assert(
    (r.earlyBriefs.length === 1) === buys && r.serialBriefs.length === (buys ? 0 : 1),
    `(5 ${cpus} cores) ${buys ? "buys" : "does not buy"} the early reviewer (${JSON.stringify(r.starts)})`,
  );
  if (!buys)
    assert(
      r.starts[0]?.started === false &&
        r.starts[0]?.why === "cores" &&
        / earlyReview=none/.test(r.reason),
      `(5 ${cpus} cores) the review says none was bought (${r.reason})`,
    );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("test-lean-direct-early-review: all assertions passed");
