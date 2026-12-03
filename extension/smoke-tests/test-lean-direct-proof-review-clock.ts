/**
 * smoke-tests/test-lean-direct-proof-review-clock — the proof checks run inside the step's clock.
 *
 * The clock is read before EVERY check run, not once per finding; a stop ends the remaining runs.
 * A stop is incomplete, and what was proven before it is still disclosed on the reason. Each
 * run is bounded by its own per-run timeout; there is no fixed total across runs (#2759 retired the
 * 15-minute cap, which S3 used to pin).
 *
 * The step's own stop keeps the handoff allowance and the 30 s a child needs, and nothing for publish,
 * ci or land, which do not follow this review (#2751):
 *  - (C1) a reviewer that answers 20 min before the deadline has its checks run; 7 min before, none;
 *  - (C2) a child starts above the line, with its kill outside the allowance, and never at it;
 *  - (C3) the line is read again as the reviewer, and as a fixer, is sent;
 *  - (C4) the classic review still stops at 23 min;
 *  - (C6) with the caps master switch off the deadline stops nothing, and says nothing;
 *  - (C7) a re-ask is armed from what the deadline leaves when it is sent, not from the reviewer's arm;
 *  - (C5) a child the deadline ended is named so; one another bound ended is not.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { proofClock, proveFinding } from "../src/lean-direct-proof-review-checks.ts";
import { defaultConfig } from "../src/lean/config.ts";
import { stepBound } from "../src/lean/review-bound.ts";
import { ADD, ISSUE, ON, children } from "./lib/lean-direct-proof-fix-fixture.ts";
import {
  REGRESSION_CHECK,
  SUBTRACT_CHECK,
  direct,
  invariants,
  reviewer,
} from "./lib/lean-direct-proof-fixture.ts";
import { USAGE, seam, withSession } from "./lib/lean-direct-proof-reask-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots, ctxFor, depsWith, result } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const tmp = mkdtempSync(path.join(tmpdir(), "lean-proof-clock-"));

/** A clock that is live once `marker` exists: the cycle deadline is then inside the reserve. */
function clockAt(marker: string) {
  const deadline = 10 * 3_600_000;
  return (ctx: Parameters<NonNullable<Parameters<typeof direct>[4]>>[0]) => {
    ctx.run.deadlineMs = deadline;
    ctx.now = () => (existsSync(marker) ? deadline - 1 : 1);
  };
}

// (S1) the clock is read between the runs of one check: a stop after run 1 ends the step there.
{
  const marker = path.join(tmp, "s1");
  const count = path.join(tmp, "s1.count");
  const check = `echo x >> ${count}; touch ${marker}; echo "AssertionError: x"; exit 1\n`;
  const r = await direct(
    reviewer(
      { "proof-checks/s.sh": check },
      "FINDING: LOW | proof-checks/s.sh | sh proof-checks/s.sh | x\nREVIEW: DONE",
    ),
    undefined,
    {},
    () => {},
    clockAt(marker),
  );
  invariants(assert, "S1 stop between runs", r);
  const runs = readFileSync(count, "utf8").trim().split("\n").length;
  assert(runs === 1, `(S1) no run starts after the clock stops (${String(runs)} runs)`);
  assert(
    r.outcome?.kind === "error" && /^review incomplete/.test(r.outcome?.message ?? ""),
    `(S1) a stop mid-proof is incomplete (${r.outcome?.kind}: ${r.outcome?.message})`,
  );
}

// (S2) a stop after a proven CRITICAL regression is incomplete and still discloses the regression.
{
  const marker = path.join(tmp, "s2");
  const regress = REGRESSION_CHECK.replace(
    'grep -q "a = 1" a.ts ||',
    `grep -q "a = 1" a.ts && { touch ${marker}; exit 0; };`,
  );
  const r = await direct(
    reviewer(
      { "proof-checks/a.sh": regress, "proof-checks/l.sh": 'echo "AssertionError: l"; exit 1\n' },
      [
        "FINDING: CRITICAL | proof-checks/a.sh | sh proof-checks/a.sh | a changed",
        "FINDING: LOW | proof-checks/l.sh | sh proof-checks/l.sh | low",
        "REVIEW: DONE",
      ].join("\n"),
    ),
    undefined,
    {},
    () => {},
    clockAt(marker),
  );
  invariants(assert, "S2 regression then stop", r);
  assert(
    r.outcome?.kind === "error" &&
      /^review incomplete/.test(r.outcome?.message ?? "") &&
      /provenCritical=1/.test(r.outcome?.reason ?? "") &&
      /CRITICAL proven regression: a changed/.test(r.outcome?.reason ?? ""),
    `(S2) the stop is incomplete and the proven regression is disclosed (${r.outcome?.kind}: ${r.outcome?.reason})`,
  );
}

// (S3) a hung check run is ended by its own per-run timeout (the cap S3 pinned was retired, #2759).
{
  const root = mkdtempSync(path.join(tmpdir(), "lean-proof-cap-"));
  writeFileSync(path.join(root, "slow.sh"), 'sleep 3; echo "AssertionError: late"; exit 1\n');
  const t0 = Date.now();
  const v = await proveFinding(
    root,
    { severity: "LOW", check: "slow.sh", command: "sh slow.sh", claim: "x" },
    { timeoutMs: 300, clock: proofClock(() => undefined) },
  );
  assert(!v.proven && Date.now() - t0 < 2_000, `(S3) the per-run timeout cuts the run (${v.why})`);
  rmSync(root, { recursive: true, force: true });
}

const MIN = 60_000;
const DEADLINE = 10 * 60 * MIN;
const OFF = { PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX: "0" };
const DEADLINE_CLAUSE = /the child stopped at the deadline, not its row/;
type Ctx = Parameters<NonNullable<Parameters<typeof direct>[4]>>[0];
/** A hand-moved clock: `left` is what the deadline still leaves. */
function handClock(left: number) {
  const c = {
    left,
    on: (ctx: Ctx) => {
      ctx.run.deadlineMs = DEADLINE;
      ctx.now = () => DEADLINE - c.left;
    },
  };
  return c;
}
const B = { "proof-checks/b.sh": SUBTRACT_CHECK };
const B_REPLY =
  "FINDING: HIGH | proof-checks/b.sh | sh proof-checks/b.sh | subtracts\nREVIEW: DONE";
const A = { "proof-checks/a.sh": REGRESSION_CHECK };
const A_REPLY = "FINDING: LOW | proof-checks/a.sh | sh proof-checks/a.sh | a changed\nREVIEW: DONE";

// (C1) the reviewer answers with 20 min left: its check runs; with 7 min left nothing starts.
for (const left of [20, 7]) {
  const c = handClock(60 * MIN);
  const write = reviewer(A, A_REPLY);
  const r = await direct(
    async (spec) => {
      c.left = left * MIN;
      return write(spec);
    },
    undefined,
    {},
    undefined,
    c.on,
    OFF,
  );
  invariants(assert, `C1 ${left} min`, r);
  const reason = r.outcome?.reason ?? "";
  assert(
    left === 20
      ? r.outcome?.kind === "done" && /provenRegression=1/.test(reason)
      : r.outcome?.kind === "error" &&
          /^review incomplete: review STEP stopped: cycle deadline left 7 min/.test(reason) &&
          !/publish, ci/.test(reason),
    `(C1) a reply with ${left} min left (${r.outcome?.kind}: ${reason})`,
  );
}

// (C2) one second above the line a child starts, and its kill is outside the allowance; at it, none.
for (const [left, starts] of [
  [20 * MIN, true],
  [8 * MIN + 31_000, true],
  [8 * MIN + 30_000, false],
  [7 * MIN, false],
] as const) {
  const opts: { childBoundMs?: number; childBoundGraceMs?: number }[] = [];
  const write = reviewer(A, A_REPLY);
  const r = await direct(
    async (spec, o) => {
      opts.push(o ?? {});
      return write(spec);
    },
    undefined,
    {},
    undefined,
    handClock(left).on,
    OFF,
  );
  const kill = (opts[0]?.childBoundMs ?? Number.NaN) + (opts[0]?.childBoundGraceMs ?? Number.NaN);
  assert(
    r.children === (starts ? 1 : 0) && (!starts || kill <= left - 8 * MIN + 1_000),
    `(C2) ${left / 1_000} s left: ${r.children} child, killed ${kill} ms on (${r.outcome?.reason})`,
  );
}

// (C3) time spent on the trees: the line is read again as each child is sent.
{
  const c = handClock(9 * MIN);
  const real = depsWith({}).exec;
  const late = (hit: (cwd: string, argv: string[]) => boolean): typeof real =>
    ((cmd, o) => {
      if (hit(String(o?.cwd), o?.argv ?? [])) c.left = 8 * MIN + 10_000;
      return real(cmd, o);
    }) as typeof real;
  const r = await direct(
    reviewer(A, A_REPLY),
    undefined,
    { exec: late((_, argv) => argv.includes("clone")) },
    undefined,
    c.on,
    OFF,
  );
  assert(
    r.children === 0 && /^review incomplete: review STEP stopped/.test(r.outcome?.reason ?? ""),
    `(C3) no reviewer is sent past the line (${r.children}: ${r.outcome?.reason})`,
  );
  c.left = 9 * MIN;
  const f = await direct(
    children(reviewer(B, B_REPLY), [
      (wt) => {
        writeFileSync(path.join(wt, "feature.ts"), ADD);
        return "fixed";
      },
    ]),
    undefined,
    {
      fetchIssueBody: async () => ISSUE,
      exec: late((cwd, argv) => cwd.endsWith("/lean-7") && argv.includes("reset")),
    },
    undefined,
    c.on,
    ON,
  );
  assert(
    f.children === 2 &&
      !f.briefs.some((b) => b.cwd === f.wt) &&
      /the loop ended: the fixer was not started: review STEP stopped: cycle deadline/.test(
        f.outcome?.reason ?? "",
      ),
    `(C3) no fixer is sent past the line (${f.children}: ${f.outcome?.reason})`,
  );
  // The witness child is sent after the review's own trees: the line passes while its tree is readied,
  // or while the refs are read just before it goes out.
  for (const [when, hit] of [
    [
      "its tree",
      (cwd: string, argv: string[]) => cwd.includes("-proof-") && argv.includes("reset"),
    ],
    ["its refs", (_: string, argv: string[]) => argv.includes("ls-remote")],
  ] as const) {
    c.left = 9 * MIN;
    let reviewed = false;
    const w = await direct(
      children(async (spec) => {
        reviewed = true;
        return reviewer(B, B_REPLY)(spec);
      }, []),
      undefined,
      {
        fetchIssueBody: async () => ISSUE,
        // Past the checks' own resets and ref reads: only the witness ask is left to trip it.
        exec: (() => {
          let n = 0;
          return late((cwd, argv) => reviewed && hit(cwd, argv) && ++n === 3);
        })(),
      },
      undefined,
      c.on,
      ON,
    );
    assert(
      w.children === 1 &&
        /UNFIXED, no witness .*the witness child was not started: review STEP stopped: cycle deadline/.test(
          w.outcome?.reason ?? "",
        ),
      `(C3) no witness child is sent past the line, ${when} (${w.children}: ${w.outcome?.reason})`,
    );
  }
}

// (C3) time spent on the refs just before a child goes out is off its bound.
{
  const c = handClock(60 * MIN);
  const bounds: (number | undefined)[] = [];
  const real = depsWith({}).exec;
  let reviewed = false;
  let reads = 0;
  const kids = children(
    async (spec) => {
      reviewed = true;
      return reviewer(B, B_REPLY)(spec);
    },
    [() => ""],
  );
  await direct(
    async (spec, o) => {
      bounds.push(o?.childBoundMs);
      return kids(spec, o);
    },
    undefined,
    {
      fetchIssueBody: async () => ISSUE,
      exec: ((cmd, o) => {
        // Reads 1 and 2 are the review's own; 3 is the witness child's, 6 the first fixer's.
        if (reviewed && (o?.argv ?? []).includes("ls-remote")) {
          reads++;
          if (reads === 3) c.left = 30 * MIN;
          if (reads === 6) c.left = 20 * MIN;
        }
        return real(cmd, o);
      }) as typeof real,
    },
    undefined,
    c.on,
    ON,
  );
  assert(
    (bounds[1] ?? Number.POSITIVE_INFINITY) <= 12 * MIN &&
      (bounds[2] ?? Number.POSITIVE_INFINITY) <= 11 * MIN,
    `(C3) the witness child and the fixer are armed as they are sent (${bounds.join(", ")})`,
  );
}

// (C4) the classic route keeps the room publish, ci and land need.
{
  const ctx = ctxFor(tmp, "0".repeat(40), "x");
  ctx.run.deadlineMs = DEADLINE;
  assert(
    stepBound(ctx, 0, DEADLINE - 23 * MIN).live &&
      !stepBound(ctx, 0, DEADLINE - 23 * MIN - 1_000).live,
    "(C4) the classic review stops at 23 min",
  );
}

// (C5) a child the deadline's bound ended says so, whichever child it was.
{
  const killed = (ms: number, killBudgetMs: number | undefined) =>
    result({
      role: "developer",
      ok: false,
      exitCode: null,
      killCause: "child-bound",
      ms,
      ...(killBudgetMs === undefined ? {} : { killBudgetMs }),
    });
  const reviewed = (env: Record<string, string>, minutes?: number) => {
    const cfg = defaultConfig();
    if (minutes !== undefined) cfg.budgets.review = { turns: 0, tokens: 0, minutes };
    return direct(
      async (_, o) => killed(25 * MIN, o?.childBoundMs),
      undefined,
      { loadConfig: async () => cfg },
      undefined,
      handClock(33 * MIN).on,
      { ...OFF, ...env },
    );
  };
  const clamped = await reviewed({});
  assert(
    /^review incomplete: review stopped: minutes budget 15 exceeded \(used 25\); the child stopped at the deadline, not its row/.test(
      clamped.outcome?.reason ?? "",
    ) && DEADLINE_CLAUSE.test(clamped.outcome?.message ?? ""),
    `(C5) a clamped reviewer is not read as a 15-minute seat budget (${clamped.outcome?.reason})`,
  );
  const own = await reviewed({ PI_ENSEMBLE_ADVERSARIAL_BOUND_MS: String(MIN) });
  const row = await reviewed({}, 2);
  assert(
    !DEADLINE_CLAUSE.test(own.outcome?.reason ?? "deadline") &&
      !DEADLINE_CLAUSE.test(row.outcome?.reason ?? "deadline") &&
      /minutes budget 2 exceeded/.test(row.outcome?.reason ?? ""),
    `(C5) an operator's bound and a configured row are not the deadline (${own.outcome?.reason} | ${row.outcome?.reason})`,
  );
  const unread = reviewer(A, A_REPLY.replace("\nREVIEW: DONE", ""), withSession);
  for (const [env, named] of [
    [{}, true],
    [{ PI_ENSEMBLE_ADVERSARIAL_BOUND_MS: String(MIN) }, false],
  ] as const) {
    const s = seam({ ok: false, reason: "timeout", usage: USAGE });
    const r = await direct(
      unread,
      undefined,
      { continueSession: s.fn },
      undefined,
      handClock(33 * MIN).on,
      { ...OFF, ...env },
    );
    assert(
      DEADLINE_CLAUSE.test(r.outcome?.reason ?? "") === named,
      `(C5) a re-ask ${named ? "the deadline" : "an operator's bound"} ended (${r.outcome?.reason})`,
    );
  }
  const f = await direct(
    async (spec, o) =>
      /-proof-/.test(spec.cwd as string)
        ? children(reviewer(B, B_REPLY), [])(spec)
        : killed(25 * MIN, o?.childBoundMs),
    undefined,
    {},
    undefined,
    handClock(33 * MIN).on,
    ON,
  );
  assert(
    f.outcome?.kind === "done" &&
      /round 1 rejected: review stopped: minutes budget/.test(f.outcome?.reason ?? "") &&
      DEADLINE_CLAUSE.test(f.outcome?.reason ?? ""),
    `(C5) a fixer the deadline ended (${f.outcome?.kind}: ${f.outcome?.reason})`,
  );
}

// (C6) PI_ENSEMBLE_DISPATCH_CAPS=0: the review runs, as the classic step does.
{
  const r = await direct(reviewer(A, A_REPLY), undefined, {}, undefined, handClock(7 * MIN).on, {
    ...OFF,
    PI_ENSEMBLE_DISPATCH_CAPS: "0",
  });
  assert(
    r.children === 1 &&
      r.outcome?.kind === "done" &&
      /provenRegression=1/.test(r.outcome.reason ?? ""),
    `(C6) caps off: the deadline stops nothing (${r.outcome?.reason})`,
  );
}

// (C7) the reviewer took 40 of 60 minutes: the re-ask gets what is left outside the allowance.
{
  const c = handClock(60 * MIN);
  const s = seam({ ok: true, text: A_REPLY, usage: USAGE, ms: 9 });
  const write = reviewer(A, A_REPLY.replace("\nREVIEW: DONE", ""), withSession);
  const r = await direct(
    async (spec) => {
      c.left = 20 * MIN;
      return write(spec);
    },
    undefined,
    { continueSession: s.fn },
    undefined,
    c.on,
    OFF,
  );
  const bound = s.asks[0]?.boundMs ?? Number.POSITIVE_INFINITY;
  assert(
    r.outcome?.kind === "done" && bound <= 12 * MIN,
    `(C7) the re-ask is armed as it is sent (${bound} ms: ${r.outcome?.reason})`,
  );
}

rmSync(tmp, { recursive: true, force: true });
cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-review-clock");
