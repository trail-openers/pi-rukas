/**
 * smoke-tests/test-lean-direct-proof-fix-loop-red-gate — what a gate that was already red
 * may accept (#2751).
 *
 *  - (R1) a round that takes a red gate from two failing tests to one is accepted, also when
 *    `verify.full` is the roster's own suite; (R2) a new failing test is rejected; (R3) without ids,
 *    or with another tier newly red, the strict rule holds and the reason says so;
 *  - (G) `gateProblem` over ids.
 */
import { gateProblem } from "../src/lean-direct-proof-fix-gate.ts";
import type { WorkConfig } from "../src/lean/config.ts";
import { defaultConfig } from "../src/lean/config.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { ADD, B_FINDING, ISSUE, ON, children } from "./lib/lean-direct-proof-fix-fixture.ts";
import { direct, reviewer } from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots, git } from "./lib/lean-review-fixtures.ts";
import { B, type Fixer, edit } from "./lib/lean-direct-proof-fix-loop-rig.ts";

const { assert, failures } = makeAssert();

// ── The gate that was already red ───────────────────────────────────────────────
/** Runs tests/*_test.sh; writes a JUnit report when asked for one, as pytest does. */
const RUNNER = `R=""; for a in "$@"; do case "$a" in --junitxml=*) R="\${a#--junitxml=}";; esac; done
out="<testsuite>"; bad=0
for f in tests/*_test.sh; do n=$(basename "$f"); if sh "$f" >/dev/null 2>&1; then out="$out<testcase name=\\"$n\\"/>"; else bad=1; echo "FAILED $n"; out="$out<testcase name=\\"$n\\"><failure/></testcase>"; fi; done
[ -z "$R" ] || printf "%s</testsuite>" "$out" > "$R"
exit $bad
`;
const SUITE = {
  test: "sh {file}",
  testDir: "tests",
  testGlob: "*_test.sh",
  roster: "sh run.sh --junitxml={report} {dir}",
};

/** a and b are red at the head (both green at the base), c is green at both. */
const redGate = (verify: Partial<WorkConfig["verify"]>, fixers: Fixer[]) =>
  direct(
    children(reviewer(B, `${B_FINDING}\nREVIEW: DONE`), fixers),
    undefined,
    {
      fetchIssueBody: async () => ISSUE,
      loadConfig: async () => ({ ...defaultConfig(), verify: { ...SUITE, ...verify } }),
    },
    (repoRoot) => {
      put(repoRoot, "run.sh", RUNNER);
      put(repoRoot, "tests/a_test.sh", 'grep -q "a = 1" a.ts\n');
      put(repoRoot, "tests/b_test.sh", '! grep -qs "a - b" feature.ts\n');
      put(repoRoot, "tests/c_test.sh", "! grep -qs LINT feature.ts && [ ! -e c.ts ]\n");
      git(repoRoot, "add", "-A");
      git(repoRoot, "commit", "-q", "-m", "test: a suite");
      git(repoRoot, "push", "-q", "origin", "main");
    },
    (ctx) => {
      const d = ctx.steps.find((s) => s.state === "direct");
      if (d?.outcome?.kind === "delivered")
        d.outcome.directVerify = { verdict: "red", reason: "project roster: two tests fail" };
    },
    ON,
  );
const fixB = edit({ "feature.ts": ADD });
const newRed = edit({ "feature.ts": ADD, "c.ts": "export {};\n" });
const strict = /red → red for another reason; without test ids to compare, only the same reason/;

for (const [tag, verify, fixer, want] of [
  ["R1 two to one", {}, fixB, /accepted=1 fixed=1 .*gate=red→red/],
  ["R1 full is the suite", { full: "sh run.sh" }, fixB, /accepted=1 fixed=1/],
  [
    "R2 a new failing test",
    {},
    newRed,
    /accepted=0 .*red → red with a new failure: [^;]*c_test\.sh/,
  ],
  ["R3 another tier newly red", { fast: "! grep -q 'a + b' feature.ts" }, fixB, strict],
  // The roster writes no report, so it is refused and the red tier has no test ids to compare.
  [
    "R3 no roster",
    { full: "sh run.sh", roster: "true {report} {dir}" },
    fixB,
    strict,
  ],
] as const) {
  const r = await redGate(verify, [fixer, fixer]);
  assert(
    want.test(r.outcome?.reason ?? "") && (/accepted=1/.test(String(want)) || r.sameHead),
    `(${tag}) (${r.outcome?.reason ?? r.threw?.message})`,
  );
}

// (G) the rule itself.
{
  const red = (reason: string, failed: string[], criteria: string[] = []) =>
    ({ verdict: "red", reason, ids: { failed, criteria } }) as const;
  const was = red("x", ["a", "b"], ["AC1"]);
  assert(
    gateProblem(was, red("y", ["b"], ["AC1"])) === undefined &&
      /new failure: c/.test(gateProblem(was, red("y", ["c"], ["AC1"])) ?? "") &&
      /new failure: AC1/.test(gateProblem(was, red("y", ["b"])) ?? "") &&
      strict.test(gateProblem(was, { verdict: "red", reason: "y" }) ?? "") &&
      strict.test(gateProblem({ verdict: "red", reason: "x" }, red("y", [])) ?? "") &&
      gateProblem({ verdict: "red", reason: "x" }, { verdict: "red", reason: "x" }) === undefined &&
      /green → red/.test(gateProblem({ verdict: "green", reason: "" }, red("y", [])) ?? "") &&
      /was cut/.test(gateProblem(was, { ...was, cut: true }) ?? "") &&
      /absent → unknown/.test(gateProblem(undefined, { verdict: "unknown", reason: "x" }) ?? ""),
    "(G) red → red is judged by its ids, and strictly without them",
  );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-fix-loop-red-gate");
