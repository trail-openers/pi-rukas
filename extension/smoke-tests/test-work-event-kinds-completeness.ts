#!/usr/bin/env bun
/**
 * #986 — mechanical guard: KNOWN_EVENT_KINDS and the WorkEvent["kind"] union
 * must stay in sync, in BOTH directions:
 *   1. Forward — every WorkEvent kind is in the tuple.
 *   2. Reverse — every tuple entry is a WorkEvent kind (checked here against
 *      the fixture-derived set). A true OMISSION (a union member absent from
 *      both the tuple and the fixtures) is NOT caught by this check; it is
 *      caught by the compile-time exhaustiveness assertion in
 *      src/workflow-state-validate.ts, which tsc checks. Smoke tests are not
 *      type-checked by extension/tsconfig.json.
 */

import type { WorkEvent } from "../src/workflow-state-events.ts";
import { KNOWN_EVENT_KINDS } from "../src/workflow-state-validate.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

// Full, well-typed instance of every WorkEvent union member, typed as the
// union itself so a dropped or renamed kind fails a type-check.
// The four kinds the pre-fix KNOWN_EVENT_KINDS tuple omitted — the live
// bug of #986: worktree-provisioned (#558, 8b226a5), safety-net-commit
// (#625, b8af99d), handoff-consolidated (#674, handoff fragment),
// worktree-leftover-handled (#730 emitter, issue #735). Shared by the
// all-kinds array (via spread).
const incidentKindEvents: WorkEvent[] = [
  { kind: "worktree-provisioned", at: 1, worktreeId: "default", worktreePath: "/wt", outcome: "symlink" },
  { kind: "safety-net-commit", at: 1, workstreamId: "default", worktreePath: "/wt", commitSha: "abc", filesCommitted: 2 },
  { kind: "handoff-consolidated", at: 1, branchName: "feature/x", workstreams: ["default"] },
  { kind: "worktree-leftover-handled", at: 1, path: "/wt", action: "adopt", refs: [] },
];

/** #1652 — the plan step's refused report_workstream calls (one fixture, used once below). */
const workstreamCallsRefused: WorkEvent = {
  kind: "workstream-calls-refused",
  step: "plan",
  label: "plan",
  at: 1,
  accepted: 0,
  refused: [{ id: "x", reason: "schema" }],
};

const everyKindEvent: WorkEvent[] = [
  { kind: "step-started", step: "explore", at: 1 },
  // #1094 — the one automatic explore re-dispatch after a reply with no `## Spec`.
  {
    kind: "explore-retried",
    step: "explore",
    at: 1,
    verdictParsed: true,
    firstJobId: "j1",
  },
  // #2611 — the same-session ask (answered, and unanswered with its reason), and
  // the record of which path produced the spec.
  { kind: "explore-reasked", step: "explore", at: 1, verdictParsed: false, answered: true, firstJobId: "j1" },
  { kind: "explore-reasked", step: "explore", at: 1, verdictParsed: false, answered: false, reason: "timeout", firstJobId: "j1" },
  { kind: "explore-spec-source", step: "explore", at: 1, source: "reask", channel: "prose" },
  { kind: "adversarial-approved", at: 1, jobId: "j1", rounds: 1 },
  {
    kind: "adversarial-rejected",
    at: 1,
    jobId: "j1",
    rounds: 2,
    findings: "f",
  },
  {
    kind: "adversarial-round",
    at: 1,
    round: 1,
    status: "APPROVED",
    verdictParsed: true,
  },
  {
    kind: "adversarial-workstream-outcome",
    at: 1,
    workstreamId: "default",
    outcome: "approved",
    roundsExecuted: 1,
  },
  {
    kind: "dispatch-started",
    step: "develop",
    role: "developer",
    jobId: "j1",
    label: "l",
    at: 1,
  },
  {
    kind: "dispatch-completed",
    step: "develop",
    role: "developer",
    jobId: "j1",
    label: "l",
    ok: true,
    ms: 10,
    at: 1,
  },
  {
    kind: "dispatch-failed-provider",
    step: "develop",
    role: "developer",
    jobId: "j1",
    label: "l",
    ms: 10,
    at: 1,
  },
  {
    kind: "dispatch-failed",
    step: "develop",
    role: "developer",
    jobId: "j1",
    label: "l",
    ms: 10,
    at: 1,
  },
  { kind: "lens-approved", at: 1, jobId: "j1", round: 1 },
  {
    kind: "lens-issues-found",
    at: 1,
    jobId: "j1",
    round: 1,
    findings: "f",
    verdict: "ISSUES_FOUND",
  },
  { kind: "lens-skipped-empty-diff", at: 1, round: 1 },
  {
    kind: "lens-fix-empty-resend",
    at: 1,
    jobId: "j1",
    round: 1,
    worktree: "/wt",
    evidence: "clean",
  },
  // #1852 — the lens-fix step's own record that this round's fence could not be
  // built. In the fixture because an event kind absent here is a kind no
  // validator has ever seen, and the gate that catches that (the tsc assertion
  // on MissingEventKinds) only fires for kinds the union carries.
  {
    kind: "lens-fix-fence-unavailable",
    at: 1,
    round: 1,
    worktree: "/wt",
    reason: "git rev-parse failed",
  },
  { kind: "issue-comments", at: 1, read: true, count: 2, bytes: 300, dropped: 0 },
  {
    kind: "adversarial-skipped-empty-diff",
    at: 1,
    workstreamId: "default",
  },
  // #1667 — the develop step's corrective round record.
  {
    kind: "corrective-round",
    at: 1,
    step: "develop",
    workstreamId: "default",
    attempt: 1,
    command: "bun test",
    evidenceLines: ["\u2717 x"],
  },
  {
    kind: "adversarial-fix-requested",
    at: 1,
    workstreamId: "default",
    round: 1,
    findings: "f",
  },
  { kind: "adversarial-fix-applied", at: 1, workstreamId: "default", round: 1 },
  { kind: "converge-redispatch", step: "develop", at: 1 },
  { kind: "cap-hit", at: 1, cap: "round-cap", reviewRound: 3, nextStep: "ci" },
  {
    kind: "plumb-report",
    at: 1,
    step: "develop",
    role: "developer",
    body: "b",
  },
  { kind: "step-back-triggered", at: 1, theme: "t" },
  {
    kind: "step-back-completed",
    at: 1,
    jobId: "j1",
    sddElement: "constraints",
    diagnosis: "d",
    proposedRevision: "p",
  },
  { kind: "handoff-emitted", at: 1, labelApplied: true },
  {
    kind: "handoff-consolidated",
    at: 1,
    branchName: "feature/x",
    workstreams: ["default"],
  },
  { kind: "ci-status", at: 1, status: "pending" },
  { kind: "merged", at: 1, prNumber: 1 },
  {
    kind: "branches-fanned-out",
    step: "develop",
    workstreams: ["a", "b"],
    at: 1,
  },
  {
    kind: "branch-completed",
    step: "develop",
    workstreamId: "a",
    ok: true,
    ms: 10,
    at: 1,
  },
  {
    kind: "branches-converged",
    step: "develop",
    verdicts: [{ id: "a", ok: true }],
    at: 1,
  },
  { kind: "verify-full-status", at: 1, status: "success", ms: 100 },
  { kind: "verify-flake-recovered", at: 1, step: "develop" },
  workstreamCallsRefused,
  // #1240 — the consolidated verify skipped its duplicate run. Its kind must
  // be in the fixture set or KNOWN_EVENT_KINDS reads as carrying a stale entry.
  {
    kind: "consolidated-verify-skipped",
    at: 1,
    step: "develop",
    treeHash: "0".repeat(40),
    worktree: "/tmp/wt-default",
    workstreamCount: 1,
  },
  // #1415 — the develop gate's verify run, bracketed.
  {
    kind: "verify-started",
    at: 1,
    step: "develop",
    command: "bash scripts/verify.sh",
    target: { kind: "consolidated" },
  },
  {
    kind: "verify-completed",
    at: 2,
    step: "develop",
    command: "bash scripts/verify.sh",
    target: { kind: "consolidated" },
    status: "success",
    ok: true,
    ms: 1,
  },
  // The beat between the pair: the gate still waiting on a command it started.
  // A log carrying only this kind must still validate and resume, so the kind is
  // in the fixture set beside its bracket.
  {
    kind: "verify-heartbeat",
    at: 3,
    step: "develop",
    command: "bash scripts/verify.sh",
    elapsedSeconds: 300,
  },
  // #2450 — what the #1647 selector decided for a develop round. Both directions
  // are carried: a selected run and a reasoned fallback are different verdicts, and
  // the second is the one that was invisible while the selector was inert.
  {
    kind: "verify-select",
    at: 1,
    step: "develop",
    mode: "selected",
    selected: 12,
    alwaysRun: 395,
  },
  {
    kind: "verify-select",
    at: 1,
    step: "develop",
    mode: "full",
    fallbackReason: "unlexable:src/worktree-loss.ts",
    selected: 0,
    alwaysRun: 395,
  },
  // #1404 — the consolidated verify failed and the cycle pushed anyway, every
  // failing test red at base. Same reason as the skip above: an absent kind
  // makes the validator's tuple stale, and this event is the only record a
  // red-gate-pushed cycle leaves in the state file.
  {
    kind: "consolidated-verify-pre-existing",
    at: 1,
    step: "commit-pr",
    failures: ["extension/smoke-tests/test-a.ts"],
    baseSha: "1".repeat(40),
  },
  { kind: "widening-scan", at: 1, findings: [] },
  {
    kind: "memory-write",
    at: 1,
    outcome: "written",
    id: "m1",
    memoryType: "fact",
  },
  {
    kind: "memory-inject",
    at: 1,
    step: "develop",
    queries: ["q"],
    hits: 1,
    emptyBrief: false,
    ids: ["m1"],
  },
  // The four #986 incident kinds (shared constant above).
  ...incidentKindEvents,
  {
    kind: "branch-reset",
    at: 1,
    branch: "feature/x",
    oldSha: "a",
    newSha: "b",
  },
  {
    kind: "retry-tree-clean",
    at: 1,
    step: "lens-fix",
    attempt: 1,
    outcome: "cleaned",
    worktree: "/wt",
    files: ["a.ts"],
    fileCount: 1,
    ref: "refs/pi-rukas/retry-preserved/issue-1/lens-fix-1",
    patch: "/r/tmp/issue-1/retry-lens-fix-1.patch",
  },
  {
    kind: "dispatch-slow",
    at: 1,
    step: "develop",
    role: "developer",
    jobId: "j1",
    label: "l",
    elapsedMs: 1000,
    turns: 1,
    tokens: 10,
  },
  { kind: "fence-recovery-started", at: 1, workstreamId: "a", owners: ["b"] },
  {
    kind: "fence-lifted",
    at: 1,
    workstreamId: "a",
    file: "f.ts",
    line: "- f.ts",
    source: "precheck",
  },
  // S4a (#1162) — the interrupt record.
  { kind: "interrupted", at: 1, reason: "signal" },
  {
    kind: "cycle-interrupted",
    at: 1,
    step: "lens-fix",
    reason: "quit",
    // #1247 round 2 — a signal origin, not just `unknown`: the all-kinds pass
    // asserts ZERO findings, so a tuple/re-validator that rejected a legal
    // `signal:SIGTERM` would fail here instead of refusing real state files.
    origin: "signal:SIGTERM",
    resumable: true,
  },
  {
    kind: "lens-residuals-post-failed",
    at: 1,
    round: 1,
    prNumber: 7,
    reason: "residual-findings disclosure FAILED: x",
    issueFallback: "posted",
    detail: "https://example.invalid/issues/1#issuecomment-1",
  },
  {
    // #1398 — the positive counterpart: a disclosure that DID reach the PR,
    // keyed on the patch it describes. The draft-ready gate holds on this.
    kind: "lens-residuals-posted",
    at: 1,
    round: 1,
    prNumber: 7,
    branch: "feature/issue-1398-x",
    patchId: "3f2a9c1e0b7d4a58f6c1e0d9b8a7c6d5e4f3a2b1",
    target: "pr",
  },
  {
    // #1846 — the fix pass reverted its own out-of-fence files instead of parking.
    // The preserved ref and the patch path are load-bearing: a reader of the state
    // must be able to find the reverted content.
    kind: "fix-pass-strays-reverted",
    at: 1,
    workstreamId: "default",
    paths: ["extension/src/helper.ts"],
    preservedRef: "refs/pi-rukas/fix-pass-strays/1846-default-1",
    patchPath: "/tmp/pi-rukas/fix-pass-strays-1846-default-1.patch",
  },
];

// The union-derived kind set: the source of truth both directions check
// against (derived, never a second hand-maintained list).
const unionKinds = new Set<string>(everyKindEvent.map((e) => e.kind));
// 1. Forward: the tuple holds every kind of the fixture set.
{
  const missing = [...unionKinds].filter((k) => !(KNOWN_EVENT_KINDS as readonly string[]).includes(k));
  assert(missing.length === 0, `every WorkEvent kind is in KNOWN_EVENT_KINDS (${missing.join(", ")})`);
}

// 2. Reverse: the tuple has exactly the fixture set's kinds — no more (a
// stale/typo'd entry that no fixture can produce), no fewer. This is a
// STALE-ENTRY BACKSTOP relative to this test's fixture set.
assert(
  (KNOWN_EVENT_KINDS as readonly unknown[]).length === unionKinds.size,
  `KNOWN_EVENT_KINDS (${(KNOWN_EVENT_KINDS as readonly unknown[]).length} entries) has exactly the fixture set's ${unionKinds.size} kinds (stale-entry backstop; omissions are caught by the src-side tsc assertion)`,
);

console.log(`\nexit ${exit}`);
process.exit(exit);
