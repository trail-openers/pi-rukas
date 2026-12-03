/**
 * smoke-tests/test-lean-direct-proof-fix-loop — how the proof-fix loop goes on and ends (#2751), what
 * a dispute must quote, and what a gate that was already red may accept.
 *
 *  - (P3) a dispute quoting four words across two sentences is refused (`D` has the whole rule);
 *  - (P5) a dispute-only round is progress: the loop goes on to the other finding, and the disputed one
 *    is listed as disputed, not fixed; a later round that turns it green is rejected (P5b);
 *  - (L1) a rejected round's reason is handed to the next fixer, whose round is accepted; (L2) so is a
 *    refused dispute's; (L3) progress between two rejections starts the count again;
 *  - (R1) a round that takes a red gate from two failing tests to one is accepted, also when
 *    `verify.full` is the roster's own suite; (R2) a new failing test is rejected; (R3) without ids,
 *    or with another tier newly red, the strict rule holds and the reason says so;
 *  - (C) a round whose gate the clock or a wall cut is rejected whatever the verdict before, though an
 *    `unknown` with another cause is accepted;
 *  - (S) a child that never started is no round and no idle round: it ends the loop with its reason;
 *  - (K) findings on one check file with different commands are each run: one fixed does not fix the
 *    other, and a green one does not stand for a red one;
 *  - (M1) a decorated dispute is read, and a near miss is refused with a reason;
 *  - (D) `readDisputes`: one complete sentence or list item, four words or more;
 *  - (G) `gateProblem` over ids.
 */
import { gateProblem } from "../src/lean-direct-proof-fix-gate.ts";
import { readDisputes } from "../src/lean-direct-proof-fix-prompt.ts";
import type { WorkConfig } from "../src/lean/config.ts";
import { defaultConfig } from "../src/lean/config.ts";
import { renderPiSpec } from "../src/lean/spec.ts";
import { put } from "./lib/lean-build-fixture.ts";
import {
  ADD,
  A_FINDING,
  B_FINDING,
  ISSUE,
  KEEP_A,
  ON,
  children,
  isWitnessBrief,
} from "./lib/lean-direct-proof-fix-fixture.ts";
import {
  REGRESSION_CHECK,
  SUBTRACT_CHECK,
  direct,
  reviewer,
} from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { BRANCH, cleanupRoots, git } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const A = { "proof-checks/a.sh": REGRESSION_CHECK };
const B = { "proof-checks/b.sh": SUBTRACT_CHECK };
const DISPUTE_B = "DISPUTE: proof-checks/b.sh | Make add() add its two numbers.";
type Fixer = (wt: string) => string;
const edit =
  (files: Record<string, string>, say = "edited"): Fixer =>
  (wt) => {
    for (const [name, body] of Object.entries(files)) put(wt, name, body);
    return say;
  };

const both = (fixers: Fixer[], over: Parameters<typeof direct>[2] = {}) =>
  direct(
    children(reviewer({ ...A, ...B }, `${A_FINDING}\n${B_FINDING}\nREVIEW: DONE`), fixers),
    undefined,
    { fetchIssueBody: async () => ISSUE, ...over },
    () => {},
    () => {},
    ON,
  );

// (P5) round 1 only disputes b; round 2 fixes a.
{
  const r = await both([() => DISPUTE_B, edit({ "a.ts": KEEP_A })]);
  const reason = r.outcome?.reason ?? "";
  const second = r.briefs.filter((b) => !isWitnessBrief(b))[2]?.prompt ?? "";
  assert(
    /rounds=2 accepted=1 fixed=1 disputed=1 remaining=0/.test(reason) &&
      /REMAINING: none; DISPUTED: HIGH add subtracts \(proof-checks\/b\.sh\) \| Make add\(\)/.test(
        reason,
      ) &&
      !/proof-checks\/b\.sh/.test(second) &&
      git(r.wt, "rev-parse", "HEAD") === git(r.repoRoot, "rev-parse", `origin/${BRANCH}`) &&
      git(r.wt, "status", "--porcelain") === "",
    `(P5) a dispute-only round does not end the loop (${reason || r.threw?.message})`,
  );
}

// (P5b) b is disputed in round 1; round 2 does not repeat the dispute, fixes a and turns b green.
{
  const breaks = edit({ "a.ts": KEEP_A, "feature.ts": ADD });
  const r = await both([() => DISPUTE_B, breaks, breaks]);
  const reason = r.outcome?.reason ?? "";
  assert(
    r.sameHead &&
      r.sameTree &&
      /rounds=3 accepted=0 fixed=0 disputed=1 remaining=1/.test(reason) &&
      /round 2 rejected: a disputed check turned green: proof-checks\/b\.sh/.test(reason),
    `(P5b) an earlier round's dispute still holds (${reason || r.threw?.message})`,
  );
}

// (L1) the reason of a rejected round reaches the next fixer.
{
  const r = await both([
    edit({ "feature.ts": "// gone\n", "a.ts": KEEP_A }),
    edit({ "a.ts": KEEP_A, "feature.ts": ADD }),
  ]);
  const reason = r.outcome?.reason ?? "";
  const fixers = r.briefs.filter((b) => b.cwd === r.wt).map((b) => b.prompt ?? "");
  assert(
    /rounds=2 accepted=1 fixed=2 disputed=0 remaining=0/.test(reason) &&
      !/The round before this one/.test(fixers[0] ?? "") &&
      /The round before this one[\s\S]*a witness of the requested behaviour turned red: proof-witness\/w\.sh/.test(
        fixers[1] ?? "",
      ),
    `(L1) one rejection does not end the loop (${reason || r.threw?.message})`,
  );
}

// (P3, L2) a fragment across two sentences is no quote, and a refused dispute is told, so the next fixer can quote the issue properly.
{
  const r = await both([() => "DISPUTE: proof-checks/b.sh | add its two numbers. The value"]);
  const second = r.briefs.filter((b) => b.cwd === r.wt)[1]?.prompt ?? "";
  assert(
    /no source change; the dispute of proof-checks\/b\.sh was refused: its quote is not one complete sentence/.test(
      second,
    ) && /rounds=2 accepted=0/.test(r.outcome?.reason ?? ""),
    `(P3, L2) a refused dispute is explained (${second.slice(0, 200)}; ${r.outcome?.reason})`,
  );
}

// (L3) rejected, accepted, rejected, rejected: the count is of rounds IN A ROW.
{
  const r = await both([() => "", edit({ "a.ts": KEEP_A }), () => "", edit({ "feature.ts": ADD })]);
  assert(
    /rounds=4 accepted=2 fixed=2 disputed=0 remaining=0/.test(r.outcome?.reason ?? ""),
    `(L3) progress starts the count again (${r.outcome?.reason ?? r.threw?.message})`,
  );
}

// (S) a dispatch that throws started nobody: the loop ends there, however many rounds it had left.
for (const [tag, before, rounds] of [
  ["first", [], 0],
  ["after a rejection", [() => ""], 1],
] as const) {
  const late: Fixer = () => {
    throw new Error("review STEP stopped: cycle deadline left 8 min");
  };
  const r = await both([...before, late, edit({ "feature.ts": ADD })]);
  const reason = r.outcome?.reason ?? "";
  assert(
    r.sameHead &&
      r.sameTree &&
      r.briefs.filter((b) => b.cwd === r.wt).length === rounds + 1 &&
      reason.includes(`rounds=${String(rounds)} accepted=0`) &&
      /the loop ended: the fixer was not started: review STEP stopped: cycle deadline left 8 min/.test(
        reason,
      ) &&
      !new RegExp(`round ${String(rounds + 1)} rejected`).test(reason),
    `(S ${tag}) a fixer that never started is not a round (${reason || r.threw?.message})`,
  );
}

// (S) the same for the witness child: it is not asked again.
{
  const r = await direct(
    children(
      reviewer(B, `${B_FINDING}\nREVIEW: DONE`),
      [],
      [],
      [
        () => {
          throw new Error("review STEP stopped: no room");
        },
      ],
    ),
    undefined,
    { fetchIssueBody: async () => ISSUE },
    () => {},
    () => {},
    ON,
  );
  assert(
    r.children === 2 &&
      r.sameHead &&
      /UNFIXED, no witness .*the witness child was not started: review STEP stopped: no room/.test(
        r.outcome?.reason ?? "",
      ),
    `(S witness) not asked again (${r.children}: ${r.outcome?.reason ?? r.threw?.message})`,
  );
}

// (C) the gate's wall cuts it: at once, or its roster run mid-way (killed on a timeout the wall set, so
// the gate's own words name no wall).
for (const prior of ["unknown", "red", undefined] as const)
  for (const [how, wall, full] of [
    ["at once", "1", "true"],
    ["roster run killed", "4000", "true"],
  ] as const) {
    const r = await direct(
      children(reviewer(B, `${B_FINDING}\nREVIEW: DONE`), [edit({ "feature.ts": ADD })]),
      undefined,
      {
        fetchIssueBody: async () => ISSUE,
        loadConfig: async () => ({
          ...defaultConfig(),
          verify: {
            full,
            testDir: "tests",
            testGlob: "*.test.ts",
            roster: "tail -f {report} /dev/null",
          },
        }),
      },
      () => {},
      (ctx) => {
        const d = ctx.steps.find((s) => s.state === "direct");
        if (d?.outcome?.kind !== "delivered") return;
        if (prior === undefined)
          d.outcome = { kind: "delivered", directHead: d.outcome.directHead };
        else d.outcome.directVerify = { verdict: prior, reason: "an earlier reading" };
      },
      {
        ...ON,
        PI_ENSEMBLE_LEAN_PROJECT_ROSTER: undefined,
        PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS: wall,
      },
    );
    const reason = r.outcome?.reason ?? "";
    assert(
      r.sameHead &&
        /accepted=0 /.test(reason) &&
        /round 1 rejected: the direct gate was cut by the clock or a wall/.test(reason),
      `(C ${String(prior)}, ${how}) a cut gate is no reading (${reason || r.threw?.message})`,
    );
  }

// (K) one file, two commands.
{
  const M = "proof-checks/m.sh";
  const file = `case $1 in a) ${REGRESSION_CHECK.trim()} ;; b) ${SUBTRACT_CHECK.trim()} ;; esac\n`;
  const line = (sev: string, arg: string) =>
    `FINDING: ${sev} | ${M} | sh ${M} ${arg} | ${arg} broke`;
  const one = (lines: string[], fixers: Fixer[]) =>
    direct(
      children(reviewer({ [M]: file }, `${lines.join("\n")}\nREVIEW: DONE`), fixers),
      undefined,
      { fetchIssueBody: async () => ISSUE },
      () => {},
      () => {},
      ON,
    );
  const half = await one([line("HIGH", "a"), line("HIGH", "b")], [edit({ "a.ts": KEEP_A })]);
  assert(
    /accepted=1 fixed=1 disputed=0 remaining=1 /.test(half.outcome?.reason ?? "") &&
      /REMAINING: HIGH b broke/.test(half.outcome?.reason ?? ""),
    `(K) the second command is run, not assumed (${half.outcome?.reason ?? half.threw?.message})`,
  );
  const all = await one(
    [line("HIGH", "a"), line("HIGH", "b")],
    [edit({ "a.ts": KEEP_A }), edit({ "feature.ts": ADD })],
  );
  assert(
    /accepted=2 fixed=2 disputed=0 remaining=0 /.test(all.outcome?.reason ?? ""),
    `(K) both are fixed once both are green (${all.outcome?.reason ?? all.threw?.message})`,
  );
  const guarded = await one(
    [line("HIGH", "b"), line("LOW", "c")],
    [edit({ "other.ts": "export {};\n" })],
  );
  assert(
    guarded.sameHead && /fixed=0 disputed=0 remaining=1/.test(guarded.outcome?.reason ?? ""),
    `(K) a green command does not stand for a red one (${guarded.outcome?.reason ?? guarded.threw?.message})`,
  );
}

// ── The gate that was already red ───────────────────────────────────────────────
/** Runs tests/*_test.sh; writes a JUnit report when asked for one, as pytest does. */
const RUNNER = `R=""; for a in "$@"; do case "$a" in --junitxml=*) R="\${a#--junitxml=}";; esac; done
out="<testsuite>"; bad=0
for f in tests/*_test.sh; do n=$(basename "$f"); if sh "$f" >/dev/null 2>&1; then out="$out<testcase name=\\"$n\\"/>"; else bad=1; echo "FAILED $n"; out="$out<testcase name=\\"$n\\"><failure/></testcase>"; fi; done
[ -z "$R" ] || printf "%s</testsuite>" "$out" > "$R"
exit $bad
`;
const ROSTER_ON = { ...ON, PI_ENSEMBLE_LEAN_PROJECT_ROSTER: undefined };
const SUITE = {
  test: "sh {file}",
  testDir: "tests",
  testGlob: "*_test.sh",
  roster: "sh run.sh --junitxml={report} {dir}",
};

/** a and b are red at the head (both green at the base), c is green at both. */
const redGate = (verify: Partial<WorkConfig["verify"]>, fixers: Fixer[], env = ROSTER_ON) =>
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
    env,
  );
const fixB = edit({ "feature.ts": ADD });
const newRed = edit({ "feature.ts": ADD, "c.ts": "export {};\n" });
const strict = /red → red for another reason; without test ids to compare, only the same reason/;

for (const [tag, verify, fixer, want, env] of [
  ["R1 two to one", {}, fixB, /accepted=1 fixed=1 .*gate=red→red/, ROSTER_ON],
  ["R1 full is the suite", { full: "sh run.sh" }, fixB, /accepted=1 fixed=1/, ROSTER_ON],
  [
    "R2 a new failing test",
    {},
    newRed,
    /accepted=0 .*red → red with a new failure: [^;]*c_test\.sh/,
    ROSTER_ON,
  ],
  ["R3 another tier newly red", { fast: "! grep -q 'a + b' feature.ts" }, fixB, strict, ROSTER_ON],
  ["R3 no roster", { full: "sh run.sh" }, fixB, strict, ON],
] as const) {
  const r = await redGate(verify, [fixer, fixer], env);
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

// (D) what a dispute may quote.
{
  const body = [
    "# Change how add() works today",
    "",
    "Make add() add its two numbers,",
    "e.g. 1 and 2. The value of a must stay 1! Keep it.",
    "",
    "- [ ] callers of a() keep working",
    "  on every platform",
    "1. Drop the old flag. Then rename the module",
    "> Nobody should call `sub()` again.",
    "",
    "```python",
    "assert add(1, 2) == 3",
    "```",
    renderPiSpec({
      problem: "The sum is wrong. Fix the sum for floats.",
      size: "S",
      criteria: [{ id: "AC1", text: "floats are added without rounding", verify: "test" }],
    }),
  ].join("\n");
  const f = { severity: "HIGH", check: "c.sh", command: "sh c.sh", claim: "c" } as const;
  const rows: [string, boolean][] = [
    ["Make add() add its two numbers, e.g. 1 and 2.", true],
    ['"The value of a must stay 1"', true],
    ["callers of a() keep working on every platform", true],
    ["Drop the old flag. Then rename the module", true],
    ["Then rename the module", true],
    ["Nobody should call `sub()` again.", true],
    ["Fix the sum for floats.", true],
    ["floats are added without rounding", true],
    ["Make add() add its two", false],
    ["and 2. The value of a", false],
    ["The value of a must stay 1! Keep it.", false],
    ["Keep it.", false],
    ["Change how add() works today", false],
    ["assert add(1, 2) == 3", false],
    ["callers of a() keep working", false],
    ["Fix the sum", false],
    ["! ! ! ! !", false],
  ];
  for (const [quote, ok] of rows) {
    const d = readDisputes(`- no\nDISPUTE: c.sh | ${quote}`, [f], body);
    assert(
      d.honoured.length === (ok ? 1 : 0) && d.refused.length === (ok ? 0 : 1),
      `(D) ${ok ? "honoured" : "refused"}: ${quote}`,
    );
  }
  const other = readDisputes("DISPUTE: x.sh | Fix the sum for floats.", [f], body);
  assert(
    other.honoured.length === 0 && /no blocking check has that path/.test(other.refused.join()),
    "(D) a check that does not block is refused, and said to be",
  );
  // (M1) the dress of a dispute is read through; what only looks like one is refused, never dropped.
  const q = "Fix the sum for floats.";
  for (const line of [
    `- DISPUTE: c.sh | ${q}`,
    `**DISPUTE:** \`c.sh\` | ${q}`,
    `1. **DISPUTE: c.sh | ${q}**`,
    `Dispute: ./c.sh | "${q}"`,
    `DISPUTE: c.sh|${q}`,
    `DISPUTE c.sh | ${q}`,
    `> \`DISPUTE: c.sh | ${q}\``,
    `DISPUTE: c.sh | sh c.sh | ${q}`,
    `DISPUTE: c.sh | \`sh c.sh\` | ${q}`,
  ]) {
    const d = readDisputes(line, [f], body);
    assert(
      d.honoured.length === 1 && d.honoured[0]?.check === "c.sh" && d.refused.length === 0,
      `(M1) honoured: ${line} (${d.refused.join()})`,
    );
  }
  for (const line of [
    `DISPUTE: c.sh: ${q}`,
    "DISPUTE:",
    `I dispute c.sh, because the issue says: ${q}`,
    `DISPUTE: c.sh | sh other.sh | ${q}`,
  ]) {
    const d = readDisputes(line, [f], body);
    assert(d.honoured.length === 0 && d.refused.length === 1, `(M1) refused, and told: ${line}`);
  }
  assert(
    readDisputes("The indisputable fix is in. No dispute.", [f], body).refused.length === 0,
    "(M1) prose that names no check is no dispute",
  );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-fix-loop");
