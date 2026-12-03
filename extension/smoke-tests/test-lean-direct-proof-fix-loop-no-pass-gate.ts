/**
 * smoke-tests/test-lean-direct-proof-fix-loop-no-pass-gate — a round over a direct gate that was `unknown`
 * because no roster test passed at head (Refs #2676).
 *
 * The stored reading carries no test ids, so the loop reads the gate once more for them, as it does for a
 * red one: a round that fixes the finding and leaves the same tests failing is then judged by those ids,
 * not by a reason string that need not be byte-for-byte the stored one.
 */
import type { WorkConfig } from "../src/lean/config.ts";
import { defaultConfig } from "../src/lean/config.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { ADD, B_FINDING, ISSUE, ON, children } from "./lib/lean-direct-proof-fix-fixture.ts";
import { B, type Fixer, edit } from "./lib/lean-direct-proof-fix-loop-rig.ts";
import { direct, reviewer } from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots, git } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();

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
/** What an earlier binary stored: the same refusal, worded with the count. */
const STORED =
  "direct verify (telemetry only): project roster: not one test of the project roster passed at head (32 ran), so it proves nothing about the head, even where the base failed the same tests";

/** a and b fail at the head and at the base: no roster test passes anywhere. */
const noPassGate = (verify: Partial<WorkConfig["verify"]>, fixers: Fixer[]) =>
  direct(
    children(reviewer(B, `${B_FINDING}\nREVIEW: DONE`), fixers),
    undefined,
    {
      fetchIssueBody: async () => ISSUE,
      loadConfig: async () => ({ ...defaultConfig(), verify: { ...SUITE, ...verify } }),
    },
    (repoRoot) => {
      put(repoRoot, "run.sh", RUNNER);
      put(repoRoot, "tests/a_test.sh", "exit 1\n");
      put(repoRoot, "tests/b_test.sh", "exit 1\n");
      git(repoRoot, "add", "-A");
      git(repoRoot, "commit", "-q", "-m", "test: a suite that never passes");
      git(repoRoot, "push", "-q", "origin", "main");
    },
    (ctx) => {
      const d = ctx.steps.find((s) => s.state === "direct");
      if (d?.outcome?.kind === "delivered")
        d.outcome.directVerify = { verdict: "unknown", reason: STORED };
    },
    ON,
  );
const fixB = edit({ "feature.ts": ADD });

const r = await noPassGate({}, [fixB, fixB]);
assert(
  /accepted=1 fixed=1 .*gate=unknown→unknown/.test(r.outcome?.reason ?? ""),
  `(N1) a round over a no-pass gate is judged by the ids read again (${r.outcome?.reason ?? r.threw?.message})`,
);

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-fix-loop-no-pass-gate");
