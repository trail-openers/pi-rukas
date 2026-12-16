/**
 * smoke-tests/test-lean-direct-proof-fix-guards — what REJECTS a proof-fix round (#2751).
 *
 *  - (X3) a round that turns an earlier green check red is rejected; round 1's head ships;
 *  - (X4) a round the direct gate grades red over a green head is rejected and the head restored;
 *  - (X5) two rounds in a row that turn no blocking check green end the loop with the head restored;
 *  - (X10) an `unknown` gate before and after is accepted only for the very same reason;
 *  - (X11) a reviewer check that was GREEN at the head (an unproven finding) is a guard: a round that
 *    turns it red is rejected;
 *  - (X12) red before and red after for another reason is rejected;
 *  - (X13) a ref the fixer moves ends the step as `review incomplete`, like the reviewer;
 *  - (X14) a fixer that COMMITS its fix moves only the run's own branch: the fold takes it;
 *  - (X15) guards are capped at six, CRITICAL first: a seventh green check guards nothing;
 *  - (X16) a guard reading the clock stops means no round runs, disclosed on a `done`;
 *  - (X17) a fixer that runs past 15 minutes does not spend the next pass's check clock: each check
 *    pass gets its own, so the round is accepted.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { defaultConfig } from "../src/lean/config.ts";
import { put } from "./lib/lean-build-fixture.ts";
import {
  ADD,
  A_FINDING,
  B_FINDING,
  GUARD_CHECK,
  G_FINDING,
  ISSUE,
  KEEP_A,
  ON,
  children,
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
const deps = { fetchIssueBody: async () => ISSUE };
const B = { "proof-checks/b.sh": SUBTRACT_CHECK };
const fixAdd =
  (extra = "") =>
  (wt: string) => {
    put(wt, "feature.ts", `${ADD}${extra}`);
    return "fixed add";
  };
type Ctx = { steps: { state: string; outcome?: { directVerify?: unknown } }[] };
const recordGate = (verdict: string, reason: string) => (ctx: Ctx) => {
  const d = ctx.steps.find((s) => s.state === "direct");
  if (d?.outcome !== undefined) d.outcome.directVerify = { verdict, reason };
};

// (X3) round 1 fixes a; round 2 fixes add but breaks a, so it is rejected: round 1's head ships.
{
  let round1 = "";
  const r = await direct(
    children(
      reviewer(
        { "proof-checks/a.sh": REGRESSION_CHECK, ...B },
        `${A_FINDING}\n${B_FINDING}\nREVIEW: DONE`,
      ),
      [
        (wt) => {
          put(wt, "a.ts", KEEP_A);
          return "fixed a";
        },
        (wt) => {
          round1 = git(wt, "rev-parse", "HEAD");
          put(wt, "feature.ts", ADD);
          put(wt, "a.ts", "export const a = 3;\nexport const two = 2;\n");
          return "fixed add";
        },
      ],
    ),
    deps,
    () => {},
    () => {},
    ON,
  );
  const origin = git(r.repoRoot, "rev-parse", `origin/${BRANCH}`);
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" && round1 !== "" && round1 !== r.head && origin === round1,
    `(X3) origin holds round 1's head (${reason || r.threw?.message})`,
  );
  assert(
    git(r.wt, "rev-parse", "HEAD") === round1 && git(r.wt, "status", "--porcelain") === "",
    "(X3) the run's worktree is back on round 1's head",
  );
  assert(
    /rounds=3 accepted=1 fixed=1 disputed=0 remaining=1/.test(reason) &&
      /REMAINING: HIGH add subtracts/.test(reason) &&
      /round 2 rejected: a green check turned red: proof-checks\/a\.sh/.test(reason),
    `(X3) the rejection is disclosed (${reason})`,
  );
}

// (X4) a fix the direct gate grades red over a green head is rejected, and the head restored.
{
  const r = await direct(
    children(reviewer(B, `${B_FINDING}\nREVIEW: DONE`), [fixAdd("// BROKEN\n")]),
    { ...deps, loadConfig: async () => defaultConfig("! grep -qs BROKEN feature.ts") },
    () => {},
    () => {},
    ON,
  );
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" && r.sameHead && r.sameTree,
    `(X4) the head and the worktree are restored (${reason || r.threw?.message})`,
  );
  assert(
    /accepted=0 fixed=0/.test(reason) &&
      /gate=green→green rejectedGate=red /.test(reason) &&
      /round 1 rejected: the direct gate went green → red/.test(reason),
    `(X4) the gate's red is the rejection (${reason})`,
  );
}

// (X5) two rounds that turn nothing green end the loop: two fixers, the third never runs, head restored.
{
  const tries = (wt: string) => {
    put(wt, "other.ts", "export const other = 1;\n");
    return "tried";
  };
  const r = await direct(
    children(reviewer(B, `${B_FINDING}\nREVIEW: DONE`), [tries, tries, fixAdd()]),
    deps,
    () => {},
    () => {},
    ON,
  );
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" && r.sameHead && r.sameTree && r.children === 4,
    `(X5) two fixers, the head restored (${r.children}: ${reason || r.threw?.message})`,
  );
  assert(
    /rounds=2 accepted=0/.test(reason) &&
      /round 1 rejected: no blocking check turned green; round 2 rejected/.test(reason),
    `(X5) the no-progress stop is disclosed (${reason})`,
  );
  assert(!existsSync(path.join(r.wt, "other.ts")), "(X5) the rejected round's bytes are gone");
}

// (X10) unknown before and after is accepted only when the gate says the very same thing.
for (const [reason10, accepted] of [
  [
    "direct verify (telemetry only): project roster: the project configured no verify.testDir (or verify.testDirs) + verify.testGlob pair, so the pre-existing test files this gate must run cannot be listed",
    true,
  ],
  ["no roster", false],
] as const) {
  const r = await direct(
    children(reviewer(B, `${B_FINDING}\nREVIEW: DONE`), [fixAdd()]),
    deps,
    () => {},
    recordGate("unknown", reason10) as never,
    ON,
    undefined,
    "none",
  );
  const reason = r.outcome?.reason ?? "";
  assert(
    accepted
      ? r.outcome?.kind === "done" && /accepted=1 .*gate=unknown→unknown/.test(reason)
      : r.sameHead &&
          /round 1 rejected: the direct gate went unknown → unknown for another reason/.test(
            reason,
          ),
    `(X10) unknown -> ${accepted ? "the same" : "another"} unknown (${reason || r.threw?.message})`,
  );
}

// (X11) a check green at the head before round 1 is a guard: turning it red rejects the round.
{
  const r = await direct(
    children(
      reviewer(
        {
          // Green at the base too, so a guard and no witness.
          "proof-checks/g.sh": '! grep -q "a = 3" a.ts || { echo "AssertionError: a"; exit 1; }\n',
          ...B,
        },
        `${G_FINDING}\n${B_FINDING}\nREVIEW: DONE`,
      ),
      [
        (wt) => {
          put(wt, "feature.ts", ADD);
          put(wt, "a.ts", "export const a = 3;\nexport const two = 2;\n");
          return "fixed add, moved a";
        },
      ],
    ),
    deps,
    () => {},
    () => {},
    ON,
  );
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" &&
      r.sameHead &&
      r.sameTree &&
      /round 1 rejected: a green check turned red: proof-checks\/g\.sh/.test(reason),
    `(X11) a broken guard rejects the round (${reason || r.threw?.message})`,
  );
}

// (X12) red before, red after for another reason: rejected.
{
  const r = await direct(
    children(reviewer(B, `${B_FINDING}\nREVIEW: DONE`), [fixAdd("// BROKEN\n")]),
    { ...deps, loadConfig: async () => defaultConfig("! grep -qs BROKEN feature.ts") },
    () => {},
    recordGate("red", "tier unit: an older red") as never,
    ON,
  );
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" &&
      r.sameHead &&
      /round 1 rejected: the direct gate went red → red/.test(reason),
    `(X12) a different red is rejected (${reason || r.threw?.message})`,
  );
}

// (X13) a ref the fixer moves that the review depends on is `review incomplete`, an error, as the
// reviewer's would be: the base ref, which every check is judged against.
{
  const r = await direct(
    children(reviewer(B, `${B_FINDING}\nREVIEW: DONE`), [
      (wt) => {
        git(wt, "update-ref", "refs/heads/main", "HEAD~1");
        put(wt, "feature.ts", ADD);
        return "fixed add";
      },
    ]),
    deps,
    () => {},
    () => {},
    ON,
  );
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "error" &&
      /^review incomplete: a ref of the run repo moved/.test(reason) &&
      reason.includes("local refs/heads/main") &&
      /proof fix: rounds=1 accepted=0 .*gate=green→green delivered=/.test(reason) &&
      !/rejectedGate=/.test(reason) &&
      git(r.repoRoot, "rev-parse", `origin/${BRANCH}`) === r.head,
    `(X13) a moved dependent ref is review incomplete and names the ref (${r.outcome?.kind}: ${reason || r.threw?.message})`,
  );
}

// (X13b) a ref the fixer moves that the review does NOT depend on — a stray branch — is no
// incomplete: the fixer is not watched for noise, only for the refs the review reads.
{
  const r = await direct(
    children(reviewer(B, `${B_FINDING}\nREVIEW: DONE`), [
      (wt) => {
        git(wt, "branch", "stray");
        put(wt, "feature.ts", ADD);
        return "fixed add";
      },
    ]),
    deps,
    () => {},
    () => {},
    ON,
  );
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" && /proof fix: rounds=1 accepted=1/.test(reason),
    `(X13b) a stray branch does not end the fix loop (${r.outcome?.kind}: ${reason || r.threw?.message})`,
  );
}

// (X13c) a fixer that runs `git stash` is named as its own: the stash is NOT in the fixer's
// exclude, so the relabel on the moved-`refs/stash` line can actually fire.
{
  const r = await direct(
    children(reviewer(B, `${B_FINDING}\nREVIEW: DONE`), [
      (wt) => {
        put(wt, "feature.ts", ADD);
        git(wt, "stash", "push", "-u", "-m", "swept away");
        return "fixed and stashed";
      },
    ]),
    deps,
    () => {},
    () => {},
    ON,
  );
  assert(
    r.outcome?.kind === "error" &&
      /^review incomplete: the fixer ran git stash: a ref of the run repo moved \(local refs\/stash/.test(
        r.outcome?.message ?? "",
      ),
    `(X13c) a fixer's stash is relabelled as the fixer's own, not a bare ref move (${r.outcome?.kind}: ${r.outcome?.message ?? r.threw?.message})`,
  );
}

// (X13d) the loop's own accepted push is no foreign move across rounds: round 1's accepted head
// is pushed, round 2 runs (a second blocking finding keeps the loop buying), and the snapshot pair
// around it — taken AFTER round 1's push landed — must read clean. Two accepted rounds are the proof.
{
  const r = await direct(
    children(
      reviewer(
        { "proof-checks/a.sh": REGRESSION_CHECK, ...B },
        `${A_FINDING}\n${B_FINDING}\nREVIEW: DONE`,
      ),
      [
        (wt) => {
          put(wt, "feature.ts", ADD);
          git(wt, "commit", "-qam", "fix: add adds");
          return "round 1 committed";
        },
        (wt) => {
          put(wt, "a.ts", KEEP_A);
          git(wt, "commit", "-qam", "fix: a is 1");
          return "round 2 committed";
        },
      ],
    ),
    deps,
    () => {},
    () => {},
    ON,
  );
  const reason = r.outcome?.reason ?? r.threw?.message ?? "";
  assert(
    r.outcome?.kind === "done" &&
      /rounds=2 accepted=2 fixed=2/.test(reason) &&
      !/review incomplete/.test(reason),
    `(X13d) two rounds each ending on the loop's own push are no foreign move (${r.outcome?.kind}: ${reason.slice(0, 220)})`,
  );
}

// (X14) a fixer that commits moves only the run's own branch and HEAD: the fold squashes it.
{
  const r = await direct(
    children(reviewer(B, `${B_FINDING}\nREVIEW: DONE`), [
      (wt) => {
        put(wt, "feature.ts", ADD);
        git(wt, "commit", "-qam", "fix: add adds");
        return "fixed and committed";
      },
    ]),
    deps,
    () => {},
    () => {},
    ON,
  );
  const reason = r.outcome?.reason ?? "";
  const origin = git(r.repoRoot, "rev-parse", `origin/${BRANCH}`);
  assert(
    r.outcome?.kind === "done" && /accepted=1/.test(reason) && origin !== r.head,
    `(X14) a committed fix is folded and accepted (${r.outcome?.kind}: ${reason || r.threw?.message})`,
  );
}

// (X15) at most six guards, CRITICAL first: a seventh green LOW check is not a guard.
{
  const greens: Record<string, string> = {};
  const lines: string[] = [];
  for (let n = 1; n <= 6; n++) {
    greens[`proof-checks/g${String(n)}.sh`] = "exit 0\n";
    lines.push(
      `FINDING: LOW | proof-checks/g${String(n)}.sh | sh proof-checks/g${String(n)}.sh | g${String(n)}`,
    );
  }
  greens["proof-checks/g7.sh"] = GUARD_CHECK;
  lines.push("FINDING: LOW | proof-checks/g7.sh | sh proof-checks/g7.sh | g7");
  const r = await direct(
    children(reviewer({ ...greens, ...B }, `${B_FINDING}\n${lines.join("\n")}\nREVIEW: DONE`), [
      (wt) => {
        put(wt, "feature.ts", ADD);
        put(wt, "a.ts", "export const a = 3;\nexport const two = 2;\n");
        return "fixed add, moved a";
      },
    ]),
    deps,
    () => {},
    () => {},
    ON,
  );
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" && /accepted=1/.test(reason),
    `(X15) the seventh green check is past the guard cap (${reason || r.threw?.message})`,
  );
}

// (X16) the guard reading runs out of clock: no round runs, and the reason says so.
{
  const tmp = mkdtempSync(path.join(tmpdir(), "lean-proof-fix-clock-"));
  const marker = path.join(tmp, "stop");
  const count = path.join(tmp, "count");
  // Green every run; from its second run on (the first guard reading) it makes the clock live.
  const guard = `echo x >> ${count}; [ "$(wc -l < ${count})" -ge 2 ] && touch ${marker}; exit 0\n`;
  const deadline = 10 * 3_600_000;
  const r = await direct(
    children(
      reviewer({ "proof-checks/g.sh": guard, ...B }, `${B_FINDING}\n${G_FINDING}\nREVIEW: DONE`),
      [fixAdd()],
    ),
    deps,
    () => {},
    ((ctx: { run: { deadlineMs?: number }; now: () => number }) => {
      ctx.run.deadlineMs = deadline;
      ctx.now = () => (existsSync(marker) ? deadline - 1 : 1);
    }) as never,
    ON,
  );
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" &&
      r.children === 1 &&
      r.sameHead &&
      /rounds=0 /.test(reason) &&
      /the loop did not run: the guards could not be read: stopped/.test(reason),
    `(X16) a guard reading cut by the clock runs no round (${r.children}: ${reason || r.threw?.message})`,
  );
  rmSync(tmp, { recursive: true, force: true });
}

// (X17) a slow fixer (the stub moves the wall clock 16 minutes on) is followed by an accepted round.
{
  const realNow = Date.now;
  try {
    const r = await direct(
      children(reviewer(B, `${B_FINDING}\nREVIEW: DONE`), [
        (wt) => {
          const skew = 16 * 60_000;
          Date.now = () => realNow() + skew;
          return fixAdd()(wt);
        },
      ]),
      deps,
      () => {},
      () => {},
      ON,
    );
    const reason = r.outcome?.reason ?? "";
    assert(
      r.outcome?.kind === "done" && /rounds=1 accepted=1/.test(reason),
      `(X17) a slow fixer's round is still judged and accepted (${reason || r.threw?.message})`,
    );
  } finally {
    Date.now = realNow;
  }
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-fix-guards");
