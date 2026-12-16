/**
 * smoke-tests/test-lean-direct-certificate-run — the shadow certificate on a real review step (#2676).
 *
 * A real repo and a real proof review, only the children stubbed. (T), (N) and (I) are
 * `test-lean-direct-certificate-same-run.ts`:
 *  - (R) what the step met is what the record says: a clean head is certified; findings left, unfixed,
 *    disputed, unproven and refused are counted; a head a fix round moved carries the gate read at the
 *    new head and differing shas; an incomplete review, a moved ref and the switched-off route each say so;
 *  - (M) a moved head with no reading of its own has no gate, whatever the direct record says;
 */
import { gatherCertificate } from "../src/lean-direct-certificate-read.ts";
import { defaultConfig } from "../src/lean/config.ts";
import { A_FINDING, B_FINDING, G_FINDING } from "./lib/lean-direct-proof-fix-fixture.ts";
import { reviewer } from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { BRANCH, cleanupRoots, ctxFor, depsWith, git } from "./lib/lean-review-fixtures.ts";
import {
  DONE,
  A,
  B,
  G,
  issue,
  fixAdd,
  gated,
  run,
  certOf,
  row,
} from "./lib/lean-direct-certificate-run-rig.ts";

const { assert, failures } = makeAssert();

await row(assert, "R1 clean", {}, "", (d, r) => {
  const { pr, ...six } = d.shas;
  return (
    d.certified.unprovenWithholds &&
    d.head === r.head &&
    pr === null &&
    Object.values(six).every((s) => s === r.head) &&
    d.review.witnesses === null &&
    d.criteria?.test === 1
  );
});
await row(
  assert,
  "R2 fix loop off",
  { checks: A, findings: A_FINDING, fix: false },
  "finding-remaining",
  (d) => d.review.blocking === 1,
);
await row(
  assert,
  "R3 unproven HIGH alone",
  { checks: G, findings: G_FINDING.replace("LOW", "HIGH") },
  "unproven-high-critical",
  (d) => d.withheldOnlyByUnproven && d.certified.unprovenDisclosed && d.review.unproven === 1,
);
await row(assert, "R3 unproven LOW", { checks: G, findings: G_FINDING }, "");
await row(
  assert,
  "R4 a refused check",
  { findings: "FINDING: LOW | a.ts | sh a.ts | tracked" },
  "",
  (d) => d.review.refused === 1 && d.review.unproven === 0,
);
await row(
  assert,
  "R5 no witness",
  { checks: B, findings: B_FINDING, witnesses: [] },
  "finding-unfixed,finding-remaining",
  (d) => d.review.witnesses === 0,
);
await row(
  assert,
  "R6 disputed",
  {
    checks: B,
    findings: B_FINDING,
    fixers: [() => "DISPUTE: proof-checks/b.sh | Make add() add its two numbers."],
  },
  "finding-disputed",
  (d) => d.review.disputed === 1 && d.review.witnesses === 1,
);
await row(
  assert,
  "R7 a fix round moved the head",
  { checks: B, findings: B_FINDING, fixers: [fixAdd] },
  "shas-differ",
  (d, r) =>
    d.head !== r.head &&
    d.head === git(r.repoRoot, "rev-parse", `origin/${BRANCH}`) &&
    d.shas.gate === d.head &&
    d.shas.origin === d.head &&
    d.shas.worktree === d.head &&
    d.shas.direct === r.head &&
    d.gate.from === "fix-loop" &&
    d.gate.head === d.head &&
    d.gate.legSeconds?.roster !== undefined &&
    d.gate.verdict === "green" &&
    d.gate.roster?.total === 1 &&
    d.shasEqual === false,
);
await row(
  assert,
  "R7b the direct record read another head than the direct head",
  { onCtx: gated({ verifiedHead: "b".repeat(40) }) },
  "gate-not-at-head,shas-differ",
);
await row(
  assert,
  "R8 the reviewer failed",
  { reply: { ok: false, exitCode: 1 } },
  "review-incomplete",
  (_d, r) => r.outcome?.kind === "error",
);
await row(
  assert,
  "R9 a ref moved under the reviewer",
  {
    over: {
      dispatch: async (spec) => {
        git(String(spec.cwd).replace(/\/\.worktrees\/.*/, ""), "update-ref", "refs/heads/main", "HEAD~1");
        return reviewer({}, DONE)(spec);
      },
    },
  },
  "review-incomplete,ref-moved",
);
// The other half of the pair (AC4): a move of a ref the run does not depend on — a tag — keeps the
// certificate clean: neither `ref-moved` nor `review-incomplete` fires for it.
await row(
  assert,
  "R9 an unrelated tag under the reviewer",
  {
    over: {
      dispatch: async (spec) => {
        git(String(spec.cwd).replace(/\/\.worktrees\/.*/, ""), "tag", "v9.9.9", "HEAD~1");
        return reviewer({}, DONE)(spec);
      },
    },
  },
  "",
  (_d, r) => r.outcome?.kind === "done",
);
await row(assert, "R10 a gate with no roster", { onCtx: gated({ roster: undefined }) }, "roster-missing");
await row(
  assert,
  "R10 a cut gate",
  { onCtx: gated({ verdict: "unknown", wallCut: true }) },
  "gate-unknown,gate-cut",
);
await row(
  assert,
  "R11 manual and unrun criteria",
  {
    body: issue([
      { id: "AC1", text: "t", verify: "manual" },
      { id: "AC2", text: "t", verify: "command", command: "tests/x.sh" },
      { id: "AC3", text: "t", verify: "command", command: "tests/y.sh" },
      { id: "AC4", text: "t", verify: "command", command: "tests/z.sh" },
    ]),
    onCtx: gated({ commandCriteria: { AC2: "passed" }, commandNotRunnable: { AC3: "absent" } }),
  },
  "manual-criterion,command-criterion-not-passed",
  (d) =>
    JSON.stringify(d.criteria) ===
    '{"commands":{"AC2":"passed","AC3":"not-run","AC4":"unrecorded"},"manual":1,"test":0}',
);
await row(
  assert,
  "R12 autoMerge off and no spec",
  { body: "no spec", over: { loadConfig: async () => defaultConfig() } },
  "criteria-unread",
);
// (M) a moved head is never vouched for by the direct record, also when the loop left no reading.
{
  const r = await run();
  const facts = { head: r.head, complete: true as const, judged: [] };
  const head = "c".repeat(40);
  const loop = { head, remaining: 0, unfixed: 0, disputed: 0, witnesses: 1, origin: head };
  const steps = [
    {
      key: "7:direct:0",
      state: "direct" as const,
      startedAt: 1,
      outcome: {
        kind: "delivered",
        directHead: r.head,
        directVerify: { verdict: "green" as const, verifiedHead: r.head, reason: "green" },
      },
    },
  ];
  const d = await gatherCertificate(
    { ...ctxFor(r.repoRoot, r.baseSha, BRANCH), steps },
    depsWith({}),
    { ...facts, fix: loop },
  );
  assert(
    d.gate.verdict === "absent" && d.gate.head === null && d.causes.includes("gate-absent"),
    `(M) the direct green at the old head is not the moved head's (${JSON.stringify(d.gate)})`,
  );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-certificate-run");
