#!/usr/bin/env bun
/**
 * The facts the ready verdict reads (`lean-ready-facts.ts`), each recorded by the step that saw it.
 *  - (G) what the direct gate records of a change that may decide which tests run, over real commits;
 *  - (C) the runs of a check at the head: only a check green on every run refutes its finding;
 *  - (R) the review's buckets, over every shape a judged finding takes, at every severity;
 *  - (L) the loaders: a malformed or an older fact is dropped, a fact on the wrong step is refused;
 *  - (O) the handback reads origin's head once, whichever arm it takes.
 */
import { writeFileSync } from "node:fs";
import { execp } from "../src/exec.ts";
import { commandLeg } from "../src/lean-direct-command.ts";
import { type ProofVerdict, proveFinding } from "../src/lean-direct-proof-review-checks.ts";
import { gateReady, gateReadyField, readyFields, reviewReady } from "../src/lean-ready-facts.ts";
import { handbackOutcome } from "../src/lean/handback.ts";
import { renderPiSpec } from "../src/lean/spec.ts";
import { outcomeProblem } from "../src/lean/state-outcome.ts";
import { type Step, assertRunFile, createRun } from "../src/lean/state.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { git } from "./lib/lean-review-fixtures.ts";
import { tempGitRepo, worktreeCommit } from "./lib/lean-spec-intake-fixtures.ts";

const { assert, failures } = makeAssert();
const HEAD = "a".repeat(40);
const said = (v: unknown): string => JSON.stringify(v);

// ── (G) ────────────────────────────────────────────────────────────────────────────────────────────
{
  const { dir, cleanup } = tempGitRepo("ready-gate");
  const SAME = `${"x = 1\n".repeat(20)}`;
  const base = worktreeCommit(dir, {
    "src/a.py": "a = 1\n",
    "scripts/run.py": SAME,
    "tests/test_a.py": SAME,
    "conftest.py": `${SAME}y = 1\n`,
  });
  const verify = { test: "pytest {file}", testDir: "tests", testGlob: "test_*.py" };
  const config = { verify: { ...verify, roster: "python scripts/run.py {report}" } } as never;
  for (const [label, change, want, held] of [
    ["a source file", () => ({ "src/a.py": "a = 2\n" }), []],
    ["the script the roster runs", () => ({ "scripts/run.py": "y\n" }), ["scripts/run.py"]],
    ["a helper beside the tests", () => ({ "tests/helper.py": "y\n" }), ["tests/helper.py"]],
    ["a test helper elsewhere", () => ({ "src/testkit.py": "y\n" }), ["src/testkit.py"]],
    ["the runner's config", () => ({ "pytest.ini": "[pytest]\n" }), ["pytest.ini"]],
    ["a README and a document", () => ({ "README.md": "x\n", "docs/testing.md": "x\n" }), []],
    ["a document among the tests", () => ({ "tests/cases.md": "x\n" }), ["tests/cases.md"]],
    ["data a test may read", () => ({ "src/cases.json": "[]\n" }), ["src/cases.json"]],
    [
      "a renamed test",
      () => {
        git(dir, "mv", "tests/test_a.py", "src/kept.py");
        return {};
      },
      ["tests/test_a.py"],
    ],
    ["a gate file", () => ({ "AGENTS.md": "x\n" }), [], ["AGENTS.md"]],
  ] as [string, () => Record<string, string>, string[], string[]?][]) {
    git(dir, "reset", "-q", "--hard", base);
    const head = worktreeCommit(dir, change());
    const exec = ((cmd: string, o: object) => execp(cmd, o)) as never;
    const g = await gateReady(exec, { wt: dir, baseSha: base, head, config }, [], undefined);
    assert(said(g?.doubts) === said(want), `(G) ${label}: doubts ${said(want)} (${said(g)})`);
    assert(said(g?.heldPaths) === said(held ?? []), `(G) ${label}: held ${said(held ?? [])}`);
    assert(
      g?.ticket === undefined && said(g?.unproven) === '["no criteria"]',
      `(G) ${label}: no ticket without criteria`,
    );
  }
  // A leg's own doubts come first, and an unreadable diff is no fact at all.
  const exec = ((cmd: string, o: object) => execp(cmd, o)) as never;
  const legs = [{ doubts: ["verify.fast"] }, {}];
  const g = await gateReady(exec, { wt: dir, baseSha: base, head: base, config }, legs, undefined);
  assert(said(g?.doubts) === '["verify.fast"]', `(G) a leg's doubt is kept (${said(g)})`);
  const none = await gateReady(
    exec,
    { wt: dir, baseSha: base, head: "f".repeat(40), config },
    [],
    undefined,
  );
  assert(none === undefined, `(G) a diff git cannot read: no fact (${said(none)})`);
  // The ticket is only recorded where its commands could run: an unprepared run ran none.
  const criteria = [{ id: "AC1", text: "it works", verify: "command", command: "ok.sh" }] as never;
  writeFileSync(`${dir}/ok.sh`, "exit 0\n");
  const at = { wt: dir, baseSha: base, head: base, config };
  for (const [label, unprepared, ticket] of [
    ["a run with its setup", false, true],
    ["an unprepared run", true, false],
  ] as [string, boolean, boolean][]) {
    const leg = await commandLeg({
      criteria,
      unprepared,
      template: "sh {file}",
      wt: dir,
      baseSha: base,
      exec,
      left: () => 60_000,
      bounded: () => 60_000,
    });
    const r = await gateReady(exec, at, [], leg);
    assert(
      (typeof r?.ticket === "string") === ticket && said(r?.unproven) !== '["no criteria"]',
      `(G) ${label}: a ticket ${String(ticket)}, its criteria named (${said(r)})`,
    );
  }
  cleanup();
}

// ── (C) ────────────────────────────────────────────────────────────────────────────────────────────
{
  const { dir, cleanup } = tempGitRepo("ready-check");
  const RED = 'echo "AssertionError: x"; exit 1\n';
  for (const [label, text, green] of [
    ["green on every run", "exit 0\n", true],
    ["green once and then red", `[ -e seen ] && { ${RED}}; touch seen; exit 0\n`, false],
    ["a timeout", "sleep 5\n", false],
    ["exit 127", "exit 127\n", false],
    ["no assertion", "echo boom; exit 3\n", false],
    ["red once and then green", `[ -e once ] && exit 0; touch once; ${RED}`, false],
    ["red on every run", RED, false],
  ] as [string, string, boolean][]) {
    worktreeCommit(dir, { "check.sh": text });
    const finding = { severity: "HIGH", check: "check.sh", command: "sh check.sh", claim: "x" };
    const v = await proveFinding(dir, finding as never, { timeoutMs: 1000 });
    assert(
      (v.greenAtHead === true) === green,
      `(C) ${label}: green at the head ${String(green)} (${said(v)})`,
    );
  }
  cleanup();
}

// ── (R) ────────────────────────────────────────────────────────────────────────────────────────────
const body = renderPiSpec({
  problem: "the work",
  size: "S",
  criteria: [{ id: "AC1", text: "it works", verify: "command", command: "tests/a.test.sh" }],
} as Parameters<typeof renderPiSpec>[0]);
const SHAPES: [string, Partial<ProofVerdict>, string, string][] = [
  // shape, verdict, bucket for CRITICAL/HIGH, bucket for MEDIUM/LOW
  ["a proven regression", { proven: true, regression: true }, "regressions", "regressions"],
  ["proven, red at the base too", { proven: true, regression: false }, "holding", "disclosed"],
  ["proven, the base never asked", { proven: true }, "holding", "disclosed"],
  // The readers would list it and the change ships, but it is still a proven fault at the head.
  ["proven, listed", { proven: true, regression: false, listed: true }, "holding", "disclosed"],
  [
    "a listed regression",
    { proven: true, regression: true, listed: true },
    "regressions",
    "regressions",
  ],
  ["green at the head", { greenAtHead: true }, "refuted", "refuted"],
  ["red without an assertion", {}, "unjudged", "unjudged"],
  ["a flaky red", {}, "unjudged", "unjudged"],
  ["refused", { refused: true }, "unjudged", "unjudged"],
  ["refused, though it passed", { refused: true, greenAtHead: true }, "unjudged", "unjudged"],
  ["not run", { notRun: true }, "unjudged", "unjudged"],
  ["stopped by the clock", { stopped: "the step's stop" }, "unjudged", "unjudged"],
];
for (const severity of ["CRITICAL", "HIGH", "MEDIUM", "LOW"]) {
  for (const [shape, over, severe, minor] of SHAPES) {
    const want = ["CRITICAL", "HIGH"].includes(severity) ? severe : minor;
    const verdict = { proven: false, why: "x", ...over } as ProofVerdict;
    const judged = [
      { finding: { severity, check: "c", command: "sh c", claim: "x" }, verdict },
    ] as never;
    for (const last of [false, true]) {
      const r = reviewReady({}, { head: HEAD, issueBody: body, judged, complete: true }, last);
      const counts = {
        regressions: r?.regressions,
        holding: r?.holding,
        unjudged: r?.unjudged,
        disclosed: r?.disclosed,
      };
      const total = Object.values(counts).reduce((a, b) => (a ?? 0) + (b ?? 0), 0);
      const ok =
        r?.last === last &&
        (want === "refuted"
          ? total === 0
          : total === 1 && counts[want as keyof typeof counts] === 1);
      assert(
        ok,
        `(R) ${severity}, ${shape}${last ? ", the last review" : ""}: ${want} (${said(r)})`,
      );
    }
  }
}
{
  const judged = [] as never;
  const moved = reviewReady(
    {},
    { head: HEAD, issueBody: body, judged, complete: true, refMoved: true },
    false,
  );
  assert(moved?.complete === false, `(R) a moved ref: not complete (${said(moved)})`);
  const unread = reviewReady({}, { head: HEAD, issueBody: "prose", judged, complete: true }, false);
  assert(unread === undefined, "(R) an unreadable contract: no fact");
  const derived = {
    derivedSpec: {
      spec: { problem: "p", size: "S", criteria: [{ id: "AC1", text: "t", verify: "test" }] },
      model: "m",
      at: 1,
    },
  };
  const d = reviewReady(
    derived as never,
    { head: HEAD, issueBody: "prose", judged, complete: true },
    false,
  );
  assert(
    d?.noCommand === true && typeof d.ticket === "string",
    `(R) a derived contract: its ticket, no command (${said(d)})`,
  );
}

// ── (L) ────────────────────────────────────────────────────────────────────────────────────────────
{
  const good = {
    head: HEAD,
    complete: true,
    regressions: 0,
    holding: 0,
    unjudged: 0,
    disclosed: 1,
    last: false,
    ticket: "t",
  };
  assert(
    said(readyFields({ readyFacts: { ...good, extra: 1 } }).readyFacts) === said(good),
    "(L) a review fact loads, without a stray field",
  );
  for (const [label, bad] of [
    ["an older record's count", { ...good, holding: undefined, unsettled: 0 }],
    ["a negative count", { ...good, unjudged: -1 }],
    ["a short head", { ...good, head: "abc" }],
    ["no last flag", { ...good, last: undefined }],
    ["a text noCommand", { ...good, noCommand: "yes" }],
  ] as [string, object][])
    assert(readyFields({ readyFacts: bad }).readyFacts === undefined, `(L) ${label}: dropped`);
  assert(
    said(readyFields({ childEnded: "yes", originHead: "main" })) === "{}",
    "(L) a text childEnded and a short originHead are dropped",
  );
  const lists = {
    doubts: Array(40).fill("x".repeat(400)),
    heldPaths: [],
    failed: [],
    unproven: [],
  };
  const capped = gateReadyField(lists).ready;
  assert(
    capped?.doubts.length === 25 && capped.doubts[0]?.length === 300,
    "(L) the gate's lists are capped",
  );
  assert(
    gateReadyField({ ...lists, failed: [1] }).ready === undefined,
    "(L) a gate list of numbers is dropped",
  );
  for (const [field, value, owner] of [
    ["childEnded", true, "direct"],
    ["readyFacts", good, "review"],
    ["originHead", HEAD, "handback"],
  ] as [string, unknown, string][]) {
    const other = owner === "review" ? "ci" : "review";
    assert(
      outcomeProblem({ kind: "done", [field]: value }, owner as never) === undefined,
      `(L) ${field} loads on ${owner}`,
    );
    assert(
      outcomeProblem({ kind: "done", [field]: value }, other as never) !== undefined,
      `(L) ${field} is refused on ${other}`,
    );
  }
}
{
  const file = createRun({
    issue: 7,
    version: "1",
    models: {},
    baseSha: HEAD,
    branch: "lean/issue-7",
  });
  assert(
    assertRunFile(structuredClone(file), "good.json").issue === 7,
    "(L) the run file itself loads",
  );
  for (const callerBase of [5, "", null, {}]) {
    let got = "loaded";
    try {
      assertRunFile({ ...file, callerBase }, "bad.json");
    } catch (err) {
      got = (err as Error).message;
    }
    assert(
      got.includes("callerBase"),
      `(L) a malformed callerBase ${said(callerBase)} is refused (${got})`,
    );
  }
}

// ── (O) ────────────────────────────────────────────────────────────────────────────────────────────
{
  const [X, Y] = ["b".repeat(40), "c".repeat(40)];
  const direct = {
    key: "7:direct:0",
    state: "direct",
    startedAt: 1,
    outcome: { kind: "delivered", directHead: X },
  };
  const publish = {
    key: "7:publish:0",
    state: "publish",
    startedAt: 2,
    outcome: { kind: "done", publishedHead: X },
  };
  const review = { key: "7:review:0", state: "review", startedAt: 3, outcome: { kind: "done" } };
  const run = createRun({ issue: 7, version: "t", models: {}, baseSha: X, branch: "lean/issue-7" });
  for (const [label, steps, origin, want] of [
    ["a draft publish, origin read", [direct, publish], Y, Y],
    ["a review after a publish, origin read", [direct, publish, review], Y, Y],
    ["a review after a publish, origin unread", [direct, publish, review], undefined, undefined],
  ] as [string, Step[], string | undefined, string | undefined][]) {
    let reads = 0;
    const oc = await handbackOutcome(
      { repoRoot: "/nonexistent", issue: 7, run, steps, stepKey: "7:handback:0", now: () => 1 },
      async () => {},
      async () => {
        reads++;
        return origin;
      },
    );
    assert(
      reads === 1 && oc.originHead === want,
      `(O) ${label}: origin read once, ${String(want)} recorded (${String(reads)}, ${String(oc.originHead)})`,
    );
  }
}

process.exit(failures());
