/**
 * smoke-tests/test-lean-direct-proof-fix-judge — the proof-fix loop against a fix that only looks like
 * one (#2751).
 *
 *  - (H1) the gate: a reading that is worse than, or cannot be compared with, the one before rejects;
 *  - (H2) the probe: a blocking check that one file put back at its base turns green, with no witness
 *    turning red, is not worked on; the witness child is told once; other findings go on;
 *  - (H2o) a witness of incidental behaviour blocks the right fix twice, and the reason names it;
 *  - (M2) a dispute is keyed by file AND command; (L1) ids come before the same-reason rule;
 *  - (L2) a flaky check stated twice is never counted as fixed; (L3) a `git stash` is named;
 *  - (L5) a later round's brief says what the last readings were;
 *  - (E) review -> handback through the engine after an accepted round.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type GateRead, gateProblem } from "../src/lean-direct-proof-fix-gate.ts";
import { defaultConfig } from "../src/lean/config.ts";
import { runLean } from "../src/lean/engine.ts";
import { handbackOutcome } from "../src/lean/handback.ts";
import { certifiedReview as reviewOutcome } from "../src/lean-direct-certificate-read.ts";
import { put } from "./lib/lean-build-fixture.ts";
import {
  ADD,
  A_FINDING,
  B_FINDING,
  HAS_ADD,
  ISSUE,
  KEEP_A,
  ON,
  children,
  isWitnessBrief,
  witness,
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
type Fixer = (wt: string) => string;
const A = { "proof-checks/a.sh": REGRESSION_CHECK };
const B = { "proof-checks/b.sh": SUBTRACT_CHECK };
const W = "proof-witness/w.sh";
const edit =
  (files: Record<string, string>, say = "edited"): Fixer =>
  (wt) => {
    for (const [name, body] of Object.entries(files)) put(wt, name, body);
    return say;
  };
const fixAdd = edit({ "feature.ts": ADD });

const run = (
  o: {
    checks: Record<string, string>;
    findings: string;
    issue?: string;
    witnesses?: Fixer[];
    over?: Parameters<typeof direct>[2];
    arrange?: (repoRoot: string) => void;
    onCtx?: Parameters<typeof direct>[4];
    step?: Parameters<typeof direct>[6];
    suite?: Parameters<typeof direct>[7];
  },
  fixers: Fixer[],
) =>
  direct(
    children(reviewer(o.checks, `${o.findings}\nREVIEW: DONE`), fixers, [], o.witnesses),
    undefined,
    { fetchIssueBody: async () => o.issue ?? ISSUE, ...o.over },
    o.arrange,
    o.onCtx,
    ON,
    o.step,
    o.suite,
  );
const said = (r: Awaited<ReturnType<typeof run>>): string =>
  r.outcome?.reason ?? r.threw?.message ?? "";
const recorded =
  (g: GateRead | undefined): Parameters<typeof direct>[4] =>
  (ctx) => {
    const d = ctx.steps.find((s) => s.state === "direct");
    if (d?.outcome?.kind !== "delivered") return;
    if (g === undefined) d.outcome = { kind: "delivered", directHead: d.outcome.directHead };
    else d.outcome.directVerify = g;
  };

// (H1) the rule.
{
  const u = (reason: string, over: Partial<GateRead> = {}): GateRead => ({
    verdict: "unknown",
    reason,
    ...over,
  });
  const red = (reason: string, failed?: string[]): GateRead => ({
    verdict: "red",
    reason,
    ...(failed === undefined ? {} : { ids: { failed, criteria: [] } }),
  });
  const rows: [string, GateRead | undefined, GateRead, RegExp | undefined][] = [
    ["red → unknown", red("x"), u("x"), /red → unknown/],
    ["unknown → another unknown", u("x"), u("y"), /unknown → unknown for another reason/],
    ["unknown → the same unknown", u("x"), u("x"), undefined],
    ["absent → unknown", undefined, u("x"), /absent → unknown/],
    ["absent → green", undefined, { verdict: "green", reason: "" }, undefined],
    ["unknown → green", u("x"), { verdict: "green", reason: "" }, undefined],
    [
      "a green that cannot judge",
      { verdict: "green", reason: "" },
      { verdict: "green", reason: "", unjudged: "verify.full is red at the base too" },
      /cannot judge the round: verify\.full is red at the base too/,
    ],
    ["(L1) the same reason over a new id", red("x", ["a"]), red("x", ["b"]), /new failure: b/],
    ["(L1) the same reason without ids", red("x"), red("x", ["b"]), undefined],
  ];
  for (const [what, before, after, want] of rows) {
    const got = gateProblem(before, after);
    assert(want === undefined ? got === undefined : want.test(got ?? ""), `(H1) ${what} (${got})`);
  }
}

// (H1) live: two roster tests fail at the head; the fixer's runner dies before its report.
{
  const runner = `grep -qs DIE feature.ts && exit 7
R=""; for a in "$@"; do case "$a" in --junitxml=*) R="\${a#--junitxml=}";; esac; done
out="<testsuite>"; bad=0
for f in tests/*_test.sh; do n=$(basename "$f"); if sh "$f" >/dev/null 2>&1; then out="$out<testcase name=\\"$n\\"/>"; else bad=1; out="$out<testcase name=\\"$n\\"><failure/></testcase>"; fi; done
[ -z "$R" ] || printf "%s</testsuite>" "$out" > "$R"
exit $bad
`;
  const r = await run(
    {
      checks: B,
      findings: B_FINDING,
      over: {
        loadConfig: async () => ({
          ...defaultConfig(),
          verify: {
            test: "sh {file}",
            testDir: "tests",
            testGlob: "*_test.sh",
            roster: "sh run.sh --junitxml={report} {dir}",
          },
        }),
      },
      arrange: (repoRoot) => {
        put(repoRoot, "run.sh", runner);
        put(repoRoot, "tests/a_test.sh", 'grep -q "a = 1" a.ts\n');
        put(repoRoot, "tests/b_test.sh", '! grep -qs "a - b" feature.ts\n');
        git(repoRoot, "add", "-A");
        git(repoRoot, "commit", "-q", "-m", "test: a suite");
        git(repoRoot, "push", "-q", "origin", "main");
      },
      onCtx: recorded({ verdict: "red", reason: "project roster: two tests fail" }),
    },
    [edit({ "feature.ts": `${ADD}// DIE\n` })],
  );
  assert(
    r.sameHead && /round 1 rejected: the direct gate went red → unknown/.test(said(r)),
    `(H1) a runner that dies before its report is no better reading (${said(r)})`,
  );
}

// (H1) verify.full was red at the base and there are no ids (the project has no suite to list, so both
// readings are the same `unknown`): the excuse hides a new failure. With output the base also printed,
// the same gate judges the round.
for (const [tag, full, accepted] of [
  ["a new failure", 'echo "✗ old"; grep -qs "a + b" feature.ts && echo "✗ new"; exit 1', false],
  ["the same output", 'echo "✗ old"; exit 1', true],
  ["a moving line", 'echo "✗ old"; date +%N; exit 1', false],
] as const) {
  const r = await run(
    {
      checks: B,
      findings: B_FINDING,
      over: { loadConfig: async () => ({ ...defaultConfig(), verify: { full } }) },
      suite: "none",
      onCtx: recorded({
        verdict: "unknown",
        reason:
          "direct verify (telemetry only): project roster: the project configured no verify.testDir (or verify.testDirs) + verify.testGlob pair, so the pre-existing test files this gate must run cannot be listed",
      }),
    },
    [fixAdd],
  );
  assert(
    accepted
      ? /accepted=1 /.test(said(r))
      : r.sameHead &&
          /round 1 rejected: the direct gate cannot judge the round: verify\.full is red at the base too and no test ids/.test(
            said(r),
          ),
    `(H1 ${tag}) an excused tier without ids (${said(r)})`,
  );
}

// (H2) the judge's case: the witness covers only add(), the HIGH check asserts the old a.
{
  const issue = "Change a to 2. Also add an add() helper.\n";
  const undo = edit({ "a.ts": "export const a = 1; // restored\nexport const two = 2;\n" });
  const narrow = { checks: A, findings: A_FINDING, issue };
  const r = await run({ ...narrow, witnesses: [witness({ [W]: HAS_ADD })] }, [undo]);
  const asks = r.briefs.filter(isWitnessBrief);
  assert(
    r.sameHead &&
      asks.length === 2 &&
      /putting a\.ts back at its base makes proof-checks\/a\.sh pass and no witness fails/.test(
        asks[1]?.prompt ?? "",
      ) &&
      !r.briefs.some((b) => b.cwd === r.wt) &&
      /proof fix: UNFIXED, no witness of the requested behaviour covers it: HIGH a changed \(proof-checks\/a\.sh\) \(why: putting a\.ts back/.test(
        said(r),
      ) &&
      /rounds=0 accepted=0 fixed=0 disputed=0 remaining=1 .*REMAINING: HIGH a changed/.test(
        said(r),
      ),
    `(H2) a finding no witness covers is not worked on (${asks.length}: ${said(r)})`,
  );
  const retold = await run(
    {
      ...narrow,
      witnesses: [
        witness({ [W]: HAS_ADD }),
        witness({
          "proof-witness/a.sh": 'grep -q "a = 2" a.ts || { echo AssertionError; exit 1; }\n',
        }),
      ],
    },
    [undo, undo],
  );
  assert(
    retold.sameHead &&
      /rounds=2 accepted=0 /.test(said(retold)) &&
      /a witness of the requested behaviour turned red: proof-witness\/a\.sh/.test(said(retold)) &&
      /WITNESS [^:]*: proof-witness\/w\.sh holds .* \/ proof-witness\/a\.sh holds/.test(
        said(retold),
      ),
    `(H2) the one retry can bring the missing witness, beside the first (${said(retold)})`,
  );
}

// (H2) beside an uncovered finding the covered one is fixed; a round that also turns the uncovered
// check green is rejected, and its fixer is not briefed with it.
{
  const o = {
    checks: { ...A, ...B },
    findings: `${A_FINDING}\n${B_FINDING}`,
    witnesses: [witness({ [W]: HAS_ADD })],
  };
  const r = await run(o, [edit({ "feature.ts": ADD, "a.ts": KEEP_A }), fixAdd]);
  const fixer = r.briefs.find((b) => b.cwd === r.wt)?.prompt ?? "";
  assert(
    /UNFIXED, no witness of the requested behaviour covers it: HIGH a changed/.test(said(r)) &&
      !/proof-checks\/a\.sh/.test(fixer) &&
      /round 1 rejected: a check no witness covers turned green: proof-checks\/a\.sh/.test(
        said(r),
      ) &&
      /rounds=2 accepted=1 fixed=1 disputed=0 remaining=1 /.test(said(r)),
    `(H2) the loop goes on with what is covered (${said(r)})`,
  );
}

// (H2) the clock goes live inside the probe: a finding not yet cleared is uncovered, never waved through.
for (const [tag, live] of [
  // Touched by b's red run with a.ts put back: the next file's first run is stopped.
  ["between checks", { "proof-checks/b.sh": 'grep -q "a = 1" a.ts' }],
  // Touched by b's green run over the last file: its witness run is stopped, and nothing runs after.
  ["before a witness", { "proof-checks/b.sh": "[ ! -e feature.ts ]" }],
] as const) {
  const tmp = mkdtempSync(path.join(tmpdir(), "lean-proof-probe-"));
  const marker = path.join(tmp, "stop");
  const deadline = 10 * 3_600_000;
  const checks = Object.fromEntries(
    Object.entries({ ...A, ...B }).map(([name, body]) => {
      const when = (live as Record<string, string>)[name];
      return [
        name,
        when === undefined
          ? body
          : `case "$PWD" in *-base) ;; *) ${when} && touch ${marker} ;; esac\n${body}`,
      ];
    }),
  );
  const r = await run(
    {
      checks,
      findings: tag === "before a witness" ? B_FINDING : `${A_FINDING}\n${B_FINDING}`,
      onCtx: (ctx) => {
        ctx.run.deadlineMs = deadline;
        ctx.now = () => (existsSync(marker) ? deadline - 1 : 1);
      },
    },
    [edit({ "a.ts": KEEP_A, "feature.ts": ADD })],
  );
  assert(
    r.sameHead &&
      !r.briefs.some((b) => b.cwd === r.wt) &&
      /UNFIXED, no witness of the requested behaviour covers it: (?:HIGH a changed .*the probe was stopped: .* \/ )?HIGH add subtracts .*the probe was stopped/.test(
        said(r),
      ),
    `(H2 ${tag}) a stopped probe covers nothing (${said(r)})`,
  );
  rmSync(tmp, { recursive: true, force: true });
}

// (H2o) the witness asserts the defect itself.
{
  const bad = 'grep -qs "a - b" feature.ts || { echo AssertionError; exit 1; }\n';
  const r = await run({ checks: B, findings: B_FINDING, witnesses: [witness({ [W]: bad })] }, [
    fixAdd,
    fixAdd,
    fixAdd,
  ]);
  assert(
    r.sameHead &&
      /rounds=2 accepted=0 /.test(said(r)) &&
      /the loop ended: two rounds in a row made no progress; the last was blocked by the witness proof-witness\/w\.sh \(proof-witness\/w\.sh holds\)/.test(
        said(r),
      ),
    `(H2o) the reason names the witness that blocked the fix (${said(r)})`,
  );
}

// (M2) two findings on one file: one asserts old behaviour, the other is a real regression.
{
  const M = "proof-checks/m.sh";
  const file = `case $1 in a) ${REGRESSION_CHECK.trim()} ;; b) ${SUBTRACT_CHECK.trim()} ;; esac\n`;
  const line = (arg: string) => `FINDING: HIGH | ${M} | sh ${M} ${arg} | ${arg} broke`;
  const o = { checks: { [M]: file }, findings: `${line("a")}\n${line("b")}` };
  const quote = "Make add() add its two numbers.";
  const named = await run(o, [
    () => `DISPUTE: ${M} | sh ${M} b | ${quote}`,
    edit({ "a.ts": KEEP_A }),
  ]);
  assert(
    /accepted=1 fixed=1 disputed=1 remaining=0 /.test(said(named)) &&
      /DISPUTED: HIGH b broke \(proof-checks\/m\.sh\) \| Make/.test(said(named)),
    `(M2) a dispute with its command removes that finding alone (${said(named)})`,
  );
  const bare = await run(o, [() => `DISPUTE: ${M} | ${quote}`]);
  assert(
    /disputed=0 remaining=2 /.test(said(bare)) &&
      /2 blocking checks have this file; name the command/.test(
        bare.briefs.filter((b) => b.cwd === bare.wt)[1]?.prompt ?? "",
      ),
    `(M2) without it nothing is removed, and the next fixer is told (${said(bare)})`,
  );
}

// (L2) one flaky check stated as a HIGH and again as a LOW: proven once, green the next time.
{
  const r = await run(
    {
      checks: {
        // Red on its first three runs at the head, green at the base, and green ever after.
        "proof-checks/f.sh": `grep -q "a = 1" a.ts && exit 0; c=../f-count; echo x >> $c; [ $(wc -l < $c) -gt 3 ] || { echo AssertionError; exit 1; }\n`,
      },
      findings: [
        "FINDING: HIGH | proof-checks/f.sh | sh proof-checks/f.sh | flaky",
        "FINDING: LOW | proof-checks/f.sh | sh proof-checks/f.sh | flaky again",
      ].join("\n"),
    },
    [],
  );
  assert(
    /rounds=\d accepted=0 fixed=0 /.test(said(r)),
    `(L2) a check the review proved red is never counted as fixed by its own flake (${said(r)})`,
  );
}

// (L3) a fixer that stashes: the brief forbids it, and the reason says what moved the ref.
{
  const r = await run({ checks: B, findings: B_FINDING }, [
    (wt) => {
      fixAdd(wt);
      git(wt, "stash");
      return "stashed";
    },
  ]);
  assert(
    r.outcome?.kind === "error" &&
      /^review incomplete: the fixer ran git stash: a ref of the run repo moved \(local refs\/stash/.test(
        said(r),
      ) &&
      /git stash/.test(r.briefs.find((b) => b.cwd === r.wt)?.prompt ?? ""),
    `(L3) a fixer's stash is disclosed as its own (${said(r)})`,
  );
}

// (L5) after an accepted round the brief states the last reading, not the review's.
{
  const r = await run({ checks: { ...A, ...B }, findings: `${A_FINDING}\n${B_FINDING}` }, [
    edit({ "a.ts": KEEP_A }),
    fixAdd,
  ]);
  const [first, second] = r.briefs.filter((b) => b.cwd === r.wt).map((b) => b.prompt ?? "");
  assert(
    /accepted=2 /.test(said(r)) &&
      /all three runs at this head failed/.test(first ?? "") &&
      !/all three runs at this head failed/.test(second ?? "") &&
      (second ?? "").includes(`all three runs at the delivered head ${r.head} failed`) &&
      /at this head: red on an assertion in every run/.test(second ?? ""),
    `(L5) the second brief does not claim what was not run (${second?.slice(0, 500)})`,
  );
}

// (E) the engine: direct and publish scripted, review and handback real.
{
  let body = "";
  let end: Awaited<ReturnType<typeof runLean>> | undefined;
  const r = await run(
    {
      checks: B,
      findings: B_FINDING,
      step: async (ctx, deps) => {
        const outcomeOf = (state: string) => {
          const o = ctx.steps.find((s) => s.state === state)?.outcome;
          if (o === undefined) throw new Error(`no ${state} step`);
          return async () => o;
        };
        end = await runLean({
          repoRoot: ctx.repoRoot,
          issue: ctx.issue,
          seed: { version: "test", baseSha: ctx.run.baseSha, branch: BRANCH, directFirst: true },
          now: () => 1,
          handlers: {
            ready: async () => ({ kind: "ok" }),
            direct: outcomeOf("direct"),
            publish: outcomeOf("publish"),
            review: (c) => reviewOutcome(c, deps),
            handback: (c) =>
              handbackOutcome(c, async (_r, _i, b) => {
                body = b;
              }),
          },
        });
        const o = end.run.steps.find((s) => s.state === "review")?.outcome;
        return o === undefined ? {} : { outcome: o };
      },
    },
    [fixAdd],
  );
  const origin = git(r.repoRoot, "rev-parse", `origin/${BRANCH}`);
  const back = end?.run.steps.find((s) => s.state === "handback")?.outcome;
  const file = path.join(r.repoRoot, ".pi/lean-state/7.json");
  assert(
    end?.code === 10 &&
      end.state === "handed-back" &&
      end.run.steps.map((s) => s.state).join(",") === "ready,direct,publish,review,handback" &&
      origin !== r.head &&
      back?.shippedHead === origin &&
      back.shippedVerified === false &&
      body.includes(origin) &&
      /review's proof fix: rounds=1 accepted=1 fixed=1/.test(body) &&
      (!existsSync(file) || readFileSync(file, "utf8").includes(origin)),
    `(E) the handback ships the accepted head with the loop's line (${end?.state} ${end?.run.steps.map((s) => `${s.state}:${s.outcome?.kind}`).join()}: ${body.slice(0, 500)}; ${said(r)})`,
  );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-fix-judge");
