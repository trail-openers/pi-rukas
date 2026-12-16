/**
 * smoke-tests/test-lean-direct-proof-witness — the witness that protects a correct head while the
 * proof-fix loop repairs a regression (#2751): a check of the behaviour the issue asks for, red on an
 * assertion at the base and green in every run at the head, re-run every round.
 *
 *  - (P1) a round that puts the old value back in other words is rejected: the witness turned red;
 *  - (P2) a round that removes the feature behind a comment is rejected the same way;
 *  - (P4) a regression whose fix is to put back a file the issue never needed is left unfixed, and said to
 *    be: the probe cannot tell it from undoing a requested change;
 *  - (N1) no witness: the failures go back once, the head is not moved, and the blocking findings
 *    lead the summary as unfixed; (N2) the second answer may give the witness;
 *  - (N3) a reviewer check that meets the definition counts; (N4) one green at the base does not;
 *  - (N5) what is no witness: green at the base, red at the head, flaky at the head, a tracked path, a
 *    reviewer's check path, a command naming the tree, no assertion at the base;
 *  - (N6) the witness child is independent and the fixer never sees its checks;
 *  - (N7) a ref the witness child moves is `review incomplete`;
 *  - (N9) every witness check is a `kind: "witness"` row of the proof record, after the findings' rows,
 *    with its runs and whether it qualified; a reviewer check asked as a witness says so on its own row;
 *  - (N8) any witness of several that turns red rejects the round.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { put } from "./lib/lean-build-fixture.ts";
import {
  ADD,
  A_FINDING,
  B_FINDING,
  GUARD_CHECK,
  G_FINDING,
  HAS_ADD,
  ISSUE,
  ON,
  at,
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
import { type Rec, type Run, records } from "./lib/lean-direct-proof-record-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { BRANCH, cleanupRoots, git } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const A = { "proof-checks/a.sh": REGRESSION_CHECK };
const B = { "proof-checks/b.sh": SUBTRACT_CHECK };
const W = "proof-witness/w.sh";
type Fixer = (wt: string) => string;

const run = (
  o: {
    checks?: Record<string, string>;
    findings?: string;
    issue?: string;
    witnesses?: Fixer[];
  },
  fixers: Fixer[],
) =>
  direct(
    children(
      reviewer(o.checks ?? B, `${o.findings ?? B_FINDING}\nREVIEW: DONE`),
      fixers,
      [],
      o.witnesses,
    ),
    { fetchIssueBody: async () => o.issue ?? ISSUE },
    () => {},
    () => {},
    ON,
  );
const fixAdd: Fixer = (wt) => {
  put(wt, "feature.ts", ADD);
  return "fixed add";
};

// (P1) the issue asks for a = 2; the check asserts the old value; the fixer restores it, padded.
{
  const undo: Fixer = (wt) => {
    put(wt, "a.ts", "export const a = 1;\n// padding\n");
    return "a is 1 again";
  };
  const r = await run(
    {
      checks: A,
      findings: A_FINDING,
      issue: "Change the value of a to 2.\n",
      witnesses: [witness({ [W]: GUARD_CHECK })],
    },
    [undo, undo, undo],
  );
  const reason = r.outcome?.reason ?? "";
  assert(
    r.sameHead &&
      r.sameTree &&
      /rounds=2 accepted=0 fixed=0 disputed=0 remaining=1/.test(reason) &&
      /round 1 rejected: a witness of the requested behaviour turned red: proof-witness\/w\.sh/.test(
        reason,
      ) &&
      /REMAINING: HIGH a changed/.test(reason),
    `(P1) undoing the requested change is rejected (${reason || r.threw?.message})`,
  );
}

// (P2) the feature is replaced by a comment: no check of the old kind is red, the witness is.
{
  const drop: Fixer = (wt) => {
    put(wt, "feature.ts", "// add() is gone\n");
    return "removed";
  };
  const r = await run({}, [drop, drop]);
  const reason = r.outcome?.reason ?? "";
  assert(
    r.sameHead &&
      r.sameTree &&
      /accepted=0 fixed=0/.test(reason) &&
      /a witness of the requested behaviour turned red/.test(reason) &&
      /REMAINING: HIGH add subtracts/.test(reason),
    `(P2) removing the feature is rejected (${reason || r.threw?.message})`,
  );
}

// (P4) a.ts was never the issue's to change, and putting it back byte for byte is the right fix. The
// probe cannot tell that from undoing a requested change, so the finding is left unfixed and leads.
{
  const none = () => "nothing more to check\nREVIEW: DONE";
  const r = await run(
    { checks: A, findings: A_FINDING, witnesses: [witness({ [W]: HAS_ADD }), none] },
    [
      (wt) => {
        put(wt, "a.ts", git(wt, "show", "HEAD~1:a.ts").concat("\n"));
        return "restored a.ts";
      },
    ],
  );
  const reason = r.outcome?.reason ?? "";
  assert(
    r.sameHead &&
      r.sameTree &&
      /UNFIXED, no witness of the requested behaviour covers it: HIGH a changed/.test(reason) &&
      /rounds=0 accepted=0 fixed=0 disputed=0 remaining=1/.test(reason),
    `(P4) a whole-file restore is not bought without a witness there (${reason || r.threw?.message})`,
  );
}

// (N1) no witness twice: no fixer is bought and the head stands.
{
  const bad = witness({ [W]: "exit 0\n" });
  const r = await run({ witnesses: [bad, bad, witness({ [W]: HAS_ADD })] }, [fixAdd]);
  const reason = r.outcome?.reason ?? "";
  const asks = r.briefs.filter(isWitnessBrief);
  assert(
    r.outcome?.kind === "done" &&
      r.sameHead &&
      r.sameTree &&
      r.children === 3 &&
      asks.length === 2 &&
      !/green at base/.test(asks[0]?.prompt ?? "") &&
      /proof-witness\/w\.sh holds \(proof-witness\/w\.sh\): green at base/.test(
        asks[1]?.prompt ?? "",
      ) &&
      /proof fix: UNFIXED, no witness of the requested behaviour so the head was not moved: HIGH add subtracts \(proof-checks\/b\.sh\) \(why: .*green at base.*\); rounds=0 accepted=0 fixed=0 disputed=0 remaining=1 /.test(
        reason,
      ),
    `(N1) without a witness the head is not moved and the findings lead (${r.children}: ${reason || r.threw?.message})`,
  );
  assert(r.leftovers.length === 0, `(N1) no scratch tree is left (${r.leftovers.join(",")})`);
}

// (N2) the failures handed back once can give the witness, in the same file.
{
  const r = await run({ witnesses: [() => "no checks, sorry", witness({ [W]: HAS_ADD })] }, [
    fixAdd,
  ]);
  const reason = r.outcome?.reason ?? "";
  assert(
    /rounds=1 accepted=1/.test(reason) &&
      /reply was unreadable/.test(r.briefs.filter(isWitnessBrief)[1]?.prompt ?? ""),
    `(N2) the second answer's witness opens the loop (${reason || r.threw?.message})`,
  );
}

// (N3) a reviewer check red at the base and green at the head is a witness; (N4) green at both is not.
for (const [tag, check, counts] of [
  ["N3", HAS_ADD, true],
  ["N4", "exit 0\n", false],
] as const) {
  const r = await run(
    {
      checks: { ...B, "proof-checks/g.sh": check },
      findings: `${B_FINDING}\n${G_FINDING}`,
      witnesses: [],
    },
    [fixAdd],
  );
  const reason = r.outcome?.reason ?? "";
  assert(
    counts
      ? /accepted=1/.test(reason) && /WITNESS [^:]*: a is 2 \(proof-checks\/g\.sh\)/.test(reason)
      : r.sameHead && /UNFIXED, no witness/.test(reason),
    `(${tag}) a reviewer check ${counts ? "that meets the definition counts" : "green at the base does not"} (${reason || r.threw?.message})`,
  );
}

// (N5) each shape that is no witness leaves the head alone, and says why.
{
  const red = '{ echo "AssertionError: x"; exit 1; }';
  const once = `n=\${TMPDIR}/n; [ -f a.ts ] && grep -q "a = 2" a.ts || ${red}; [ -f $n ] && ${red}; touch $n\n`;
  const rows: [string, Fixer, RegExp][] = [
    ["red at the head", witness({ [W]: `${red}\n` }), /0 green and 3 red|red on an assertion/],
    ["flaky at the head", witness({ [W]: once }), /1 green and 2 red of 3 runs/],
    [
      "no assertion at the base",
      witness({ [W]: "grep -q 'a = 2' a.ts\n" }),
      /without an assertion/,
    ],
    ["a tracked path", () => "FINDING: HIGH | a.ts | sh a.ts | x\nREVIEW: DONE", /tracked/],
    [
      "a reviewer's check path",
      witness({ "proof-checks/b.sh": HAS_ADD }),
      /names a path another check has/,
    ],
    [
      "a command naming the tree",
      (wt) => {
        put(wt, W, HAS_ADD);
        return `FINDING: HIGH | ${W} | cd ${wt} && sh ${W} | x\nREVIEW: DONE`;
      },
      /the command names the scratch tree/,
    ],
    [
      "a check file naming the tree",
      (wt) => witness({ [W]: `cd ${wt}\n${HAS_ADD}` })(wt),
      /the check file names the scratch tree/,
    ],
    [
      "a command not running the check",
      (wt) => {
        put(wt, W, HAS_ADD);
        return `FINDING: HIGH | ${W} | false | x\nREVIEW: DONE`;
      },
      /does not run the named check/,
    ],
  ];
  for (const [what, child, why] of rows) {
    const r = await run({ witnesses: [child, child] }, [fixAdd]);
    const second = r.briefs.filter(isWitnessBrief)[1]?.prompt ?? "";
    assert(
      r.sameHead && /UNFIXED, no witness/.test(r.outcome?.reason ?? "") && why.test(second),
      `(N5) ${what} is no witness (${r.outcome?.reason || r.threw?.message}; ${second.slice(-400)})`,
    );
  }
}

// (N6) the child sees the issue, the head and the base, not the findings; the fixer not its checks.
{
  let visible = true;
  const r = await run({}, [
    (wt) => {
      visible = existsSync(path.join(wt, W));
      return fixAdd(wt);
    },
  ]);
  const ask = r.briefs.find(isWitnessBrief);
  const prompt = ask?.prompt ?? "";
  assert(
    ask?.cwd !== r.wt &&
      prompt.includes("must stay 1") &&
      prompt.includes(r.head) &&
      prompt.includes(r.baseSha) &&
      !/add subtracts|proof-checks\/b\.sh/.test(prompt) &&
      !visible &&
      r.outcome?.dispatches?.map((d) => d.role).join(",") ===
        "proof-reviewer,proof-witness,developer",
    `(N6) the witness is independent and billed as its own row (${r.outcome?.dispatches?.map((d) => d.role).join(",")}; ${r.threw?.message})`,
  );
}

// (N7) a ref the witness child, or a check of its, moves that the review depends on ends the step
// as incomplete; a ref it does not depend on — a stray branch — leaves the run's verdict alone (AC4).
for (const [tag, child, moved] of [
  [
    "the child, a dependent ref",
    (wt: string) => {
      git(path.join(wt, "..", "lean-7"), "update-ref", "refs/heads/main", "HEAD~1");
      return witness({ [W]: HAS_ADD })(wt);
    },
    true,
  ],
  [
    "its check, a dependent ref",
    witness({ [W]: `git -C ../lean-7 update-ref refs/heads/main HEAD~1 2>/dev/null\n${HAS_ADD}` }),
    true,
  ],
  [
    "the child, a stray branch",
    (wt: string) => {
      git(path.join(wt, "..", "lean-7"), "branch", "stray");
      return witness({ [W]: HAS_ADD })(wt);
    },
    false,
  ],
] as const) {
  const r = await run(
    {
      witnesses: [child],
    },
    [fixAdd],
  );
  assert(
    moved
      ? r.outcome?.kind === "error" &&
          /^review incomplete: a ref of the run repo moved/.test(r.outcome.reason ?? "") &&
          (r.outcome.reason ?? "").includes("local refs/heads/main") &&
          git(r.repoRoot, "rev-parse", `origin/${BRANCH}`) === r.head
      : !/^review incomplete: a ref of the run repo moved/.test(r.outcome?.reason ?? "") &&
          git(r.repoRoot, "rev-parse", `origin/${BRANCH}`) !== r.head,
    `(N7 ${tag}) ${moved ? "a moved dependent ref is review incomplete" : "a stray branch is not"} (${r.outcome?.kind}: ${r.outcome?.reason})`,
  );
}

// (N8) two witnesses; the round breaks only the second.
{
  const both = witness({ [W]: HAS_ADD, "proof-witness/v.sh": GUARD_CHECK });
  const breaks: Fixer = (wt) => {
    put(wt, "a.ts", "export const a = 3;\nexport const two = 2;\n");
    return fixAdd(wt);
  };
  const r = await run({ witnesses: [both] }, [breaks, breaks]);
  assert(
    r.sameHead &&
      /a witness of the requested behaviour turned red: proof-witness\/v\.sh/.test(
        r.outcome?.reason ?? "",
      ),
    `(N8) every witness is re-run (${r.outcome?.reason})`,
  );
}

// (N9) the record: one refused, one that did not qualify, then one that did.
{
  const r = await run(
    {
      checks: { ...B, "proof-checks/g.sh": "exit 0\n" },
      findings: `${B_FINDING}\n${G_FINDING}`,
      witnesses: [
        (wt) =>
          witness({ "proof-witness/bad.sh": "exit 0\n" })(wt).replace(
            "REVIEW: DONE",
            "FINDING: HIGH | a.ts | sh a.ts | tracked\nREVIEW: DONE",
          ),
        witness({ [W]: HAS_ADD }),
      ],
    },
    [fixAdd],
  );
  const recs = records(r.repoRoot) as (Rec & {
    kind: string;
    qualified: boolean | null;
    witnessBaseRun: Run | null;
    attempt?: number;
  })[];
  const said = recs.map(
    (x) =>
      `${x.kind} ${x.severity} ${x.check} ${x.verdict} ${x.qualified} ${x.headRuns.length} ${x.baseRun?.exit}`,
  );
  assert(
    said.join("; ") ===
      [
        "finding HIGH proof-checks/b.sh regression null 3 0",
        "finding LOW proof-checks/g.sh unproven false 1 undefined",
        "witness WITNESS a.ts no-witness false 0 undefined",
        "witness WITNESS proof-witness/bad.sh no-witness false 3 0",
        `witness WITNESS ${W} witness true 3 1`,
      ].join("; "),
    `(N9) each check is a row with its runs and verdict (${said.join("; ")})`,
  );
  const [, g, tracked, bad, w] = recs;
  assert(
    g?.witnessBaseRun?.exit === 0 &&
      bad?.attempt === 1 &&
      bad.why === "green at base" &&
      bad.checkText === "exit 0\n" &&
      /tracked/.test(tracked?.why ?? "") &&
      tracked?.checkText === null &&
      w?.attempt === 2 &&
      w.checkText === HAS_ADD &&
      w.fixRounds.map((x) => `${x.round} ${x.state}`).join() === "1 green" &&
      recs.every((x) => Object.keys(recs[0] ?? {}).every((k) => k in x)),
    `(N9) with the text, the attempt, the rounds and every key the finding rows have (${JSON.stringify(recs.slice(1))})`,
  );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-witness");
