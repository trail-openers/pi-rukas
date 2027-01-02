#!/usr/bin/env bun
/**
 * smoke-tests/test-lean-proof-bound-end-salvage — what a bound-ended proof review KEEPS, and the
 * two things round 1 of the #2969 review found unbounded or unguarded about it. Split from
 * `test-lean-proof-seat-bound.ts` along that seam (§12: split, never compress); the seat file keeps
 * the flag's own rows.
 *
 * The arm reads the ended child's WHOLE accumulated reply, and a wanderer the bound ends can hold
 * hundreds of finding-shaped lines and the same number of check files. So the salvage is bounded
 * the way the run path bounds itself — the cap on what it keeps, the remainder COUNTED rather than
 * dropped, and a disclosure with a length — and a bound end that also moved the reviewed ref is
 * reported as the moved ref, which the step's failure guard cannot see either.
 *
 * Rows: (S7) a reply filing more finding-shaped lines and more check files than the cap keeps at
 * most `PROOF_MAX_FINDINGS` of each, while `findings`/`proven`/`unproven` still count EVERY shaped
 * line; the reason's disclosure is a fixed number of rows plus one `+K more` clause and a bounded
 * length; the record and the `trackedAt`/`readChecks` probes see the cap too. (S9) a bound end whose
 * reviewed ref MOVED is the moved-ref incomplete, never a plain bound end. (S8) the "steered once,
 * then ended" clause belongs to the REPEAT bound alone — the only bound whose escalation steers —
 * and an `inactivity` or `token-budget` end carries its own `key=value` tokens without it.
 */
import { REGRESSION_CHECK, direct } from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import {
  BRANCH,
  type DispatchSpec,
  cleanupRoots,
  depsWith,
  result,
} from "./lib/lean-review-fixtures.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { REPEAT_BOUND_NAME } from "../src/review-repeat-detector.ts";
import {
  BOUND_END_DISCLOSURE_ROWS,
  BOUND_END_DISCLOSURE_STATED_ROWS,
  BOUND_END_REPLY_MAX,
} from "../src/lean-direct-proof-review-bound-end.ts";
import { PROOF_MAX_FINDINGS } from "../src/lean-direct-proof-review-checks.ts";
import type { DispatchResult } from "../src/types.ts";
import {
  BOUND,
  FINDING,
  WANDER,
  gitIn,
  seat,
  type Dispatch,
} from "./lib/lean-proof-seat-shared.ts";

// Installed BEFORE `keepBoundEndFindings` is first imported, so the arm resolves the SPYING
// `readChecks`: the check-file read is a synchronous `readFileSync` inside it, which neither the
// step's injected executor nor the spawner can see. The spy forwards every byte and records the
// paths it was handed.
const { spy } = await import("./lib/lean-proof-check-read-spy.ts");

const { assert, failures } = makeAssert();

// ── (S7) the bound-end salvage is BOUNDED the way the run path bounds itself (#2969 review, HIGH).
{
  const N = PROOF_MAX_FINDINGS + 3;
  const many = (cap: number): string =>
    [
      WANDER,
      ...Array.from(
        { length: cap },
        (_, i) =>
          `FINDING: ${i === 0 ? "CRITICAL" : "HIGH"} | proof-checks/c${String(i)}.sh | sh proof-checks/c${String(i)}.sh | claim number ${String(i)}`,
      ),
      "REVIEW: DONE",
    ].join("\n");
  // No `REVIEW: DONE`: a bound ENDED this child, so its accumulated reply is mid-wander and the
  // strict parser calls it unreadable. The bound-end arm reads it anyway — and the row is only
  // honest if it goes through THAT arm, not through a readable answer the run path already caps.
  // `catFile` is counted through the REAL executor the step's git reads go through: the salvage
  // asks `trackedAt` (one `cat-file -e`) per finding it kept, so the count is what the arm did,
  // not what its code says.
  let catFile = 0;
  let childCheckFiles = 0;
  const baseExec = depsWith({}).exec;
  spy.reset();
  const dispatch: Dispatch = async (spec: DispatchSpec) => {
    const cwd = spec.cwd as string;
    for (let i = 0; i < N; i++) put(cwd, `proof-checks/c${String(i)}.sh`, `echo ${String(i)}\n`);
    childCheckFiles = N;
    return result({
      role: "developer",
      text: many(N).replace("REVIEW: DONE\n", ""),
      boundedPartial: BOUND,
    });
  };
  const r = await direct(dispatch, {
    exec: async (cmd, o) => {
      if ((o?.argv ?? []).includes("cat-file")) catFile++;
      return baseExec(cmd, o);
    },
  });
  const reason = (r.outcome?.reason ?? "") + (r.threw?.message ?? "");
  assert(
    r.outcome?.kind === "done" && r.outcome.findings === N,
    `(S7) every shaped line is still COUNTED as a finding (${String(r.outcome?.findings)} of ${String(N)})`,
  );
  assert(
    r.outcome?.proven === 0 && r.outcome?.unproven === N,
    `(S7) the remainder is counted, not dropped (${String(r.outcome?.proven)}/${String(r.outcome?.unproven)})`,
  );
  assert(
    r.outcome?.directUnproven?.length === N &&
      Array.from({ length: N }, (_, i) => `claim number ${String(i)}`).every((claim) =>
        r.outcome?.directUnproven?.some((row) => row.claim === claim),
      ),
    "(S7) the durable disclosure keeps every unproven finding, including those past the execution cap",
  );
  // The KEPT rows specifically — the run path's own `disclosure()` also lists the findings, with a
  // different why, and is bounded by DISCLOSURE_MAX on its own.
  const kept = (reason.match(/unproven \(ended by the repeat bound\)/g) ?? []).length;
  assert(
    kept === Math.min(BOUND_END_DISCLOSURE_ROWS, PROOF_MAX_FINDINGS),
    `(S7) the reason discloses at most the cap of kept findings (${String(kept)})`,
  );
  assert(
    /\+\d+ more/.test(reason),
    `(S7) what the salvage dropped is stated, not silently lost (${reason.slice(-120)})`,
  );
  assert(
    reason.length < 3_000,
    `(S7) the composed reason has a bounded length (${String(reason.length)})`,
  );
  assert(
    /proof-checks\/c0\.sh/.test(reason),
    "(S7) the most serious kept finding is disclosed (CRITICAL first, never skipped by the cap)",
  );
  // The durable record is written from what the arm KEPT, so the cap is observable there too.
  const stateDir = path.join(r.repoRoot, ".pi", "lean-state");
  const records = (existsSync(stateDir) ? readdirSync(stateDir) : [])
    .filter((n) => /^7-proof-.*\.jsonl$/.test(n))
    .map((n) => readFileSync(path.join(stateDir, n), "utf8"))
    .join("");
  const recordChecks = (records.match(/"kind":"finding"/g) ?? []).length;
  assert(
    recordChecks === PROOF_MAX_FINDINGS,
    `(S7) the record holds exactly the cap of kept findings (${String(recordChecks)})`,
  );
  assert(
    catFile === PROOF_MAX_FINDINGS * 2,
    `(S7) the salvage asked trackedAt for the cap of findings and no more (${String(catFile)})`,
  );
  const armCalls = spy.calls();
  const asked = armCalls.flat();
  assert(
    armCalls.every((c) => c.length <= PROOF_MAX_FINDINGS),
    `(S7) the salvage never asked for more check files than the cap (${String(asked.length)})`,
  );
  // The premise, read off the child's own reply (the scratch tree is closed before this row runs):
  // it filed one check per finding, more than the cap, so the bound below is a bound and not a row
  // that would also pass when nothing was bounded.
  assert(
    childCheckFiles > PROOF_MAX_FINDINGS,
    `(S7) the ended child really left more check files than the cap (${String(childCheckFiles)} of ${String(N)})`,
  );
  assert(
    asked.length === PROOF_MAX_FINDINGS,
    `(S7) and the read landed on exactly the cap of check files (${String(asked.length)})`,
  );
  // The findings past the cap are named by NO `cat-file` probe, so their check files were never
  // asked about and never laid — `readChecks` can only be handed checks the arm looked up first.
  const unasked = Array.from({ length: N }, (_, i) => `proof-checks/c${String(i)}.sh`).filter(
    (c) => !records.includes(`"${c}"`),
  );
  assert(
    unasked.length === N - PROOF_MAX_FINDINGS,
    `(S7) the findings past the cap are counted but never read or recorded (${String(unasked.length)} of ${String(N - PROOF_MAX_FINDINGS)})`,
  );
}

// ── (S10) the bound-end salvage bounds its INPUT, not just its output (#2969 scoped re-review,
// micro-fix-2969-salvage-input-cap). The cap above bounds what the arm KEEPS and DISCLOSES; it never
// bounded what it READ: `proofReplyEvidence` ran over the child's WHOLE accumulated reply — a scan
// O(valid x stated) — and every prose-stated line it found rode into the reason as its own SKIPPED
// row, so a 300-line prose reply made a ~48 KB reason. Rows: the arm reads at most the cap of the
// reply, observed AT the parser's seam and through the step; the reason has a ceiling whatever the
// reply held; and what it read stays truthful — every shaped line of the tail is counted,
// `proven + unproven === findings`, and the arm still returns `incomplete`.
{
  // Far past the cap, so no row can pass on a reply the cap never touched: prose-stated lines only,
  // no grammar finding and no `REVIEW: DONE` — the shape the bound ends a wanderer on, and the one
  // that made the SKIPPED clause grow with the reply.
  const N = Math.ceil((BOUND_END_REPLY_MAX * 3) / 120);
  const prose = (i: number): string =>
    `HIGH: the parser in a.ts drops the trailing newline on line ${String(i)} and the caller cannot tell it is gone at all, so the report on line 2 is wrong`;
  const long = Array.from({ length: N }, (_, i) => prose(i)).join("\n");
  const tail = long.slice(-BOUND_END_REPLY_MAX);
  const whole = tail.slice(tail.indexOf("\n") + 1).split("\n");
  const dispatch: Dispatch = async (spec: DispatchSpec) => {
    put(spec.cwd as string, "proof-checks/b.sh", REGRESSION_CHECK);
    return result({ role: "developer", text: long, boundedPartial: BOUND });
  };
  const r = await direct(dispatch);
  const reason = (r.outcome?.reason ?? "") + (r.threw?.message ?? "");
  const skipped = reason.slice(reason.indexOf("; SKIPPED:"));
  assert(
    long.length > BOUND_END_REPLY_MAX * 2,
    `(S10) the reply really is past the input cap (${String(long.length)} bytes)`,
  );
  assert(
    r.outcome?.kind === "error",
    `(S10) the over-long reply still returns incomplete (${String(r.outcome?.kind)})`,
  );
  assert(
    reason.length < 4_000,
    `(S10) the reason has a ceiling whatever the reply held (${String(reason.length)} for a ${String(long.length)}-byte reply)`,
  );
  // The arithmetic of the row cap: rows x the per-row clip, so one long claim cannot push the rest
  // off and the whole clause still has a length (`BOUND_END_DISCLOSURE_STATED_ROWS` x
  // `MAX_RENDERED_CHARS`).
  assert(
    skipped.startsWith("; SKIPPED: ") && skipped.length <= BOUND_END_DISCLOSURE_STATED_ROWS * 161 + 12,
    `(S10) the SKIPPED clause is bounded by the row cap and the per-row clip (${String(skipped.length)})`,
  );
  assert(
    /\+\d+ more prose-stated lines/.test(skipped),
    `(S10) the rows the cap dropped are counted, not silently lost (${skipped.slice(-60)})`,
  );
  assert(
    skipped.split(" / ").length <= Math.ceil(BOUND_END_REPLY_MAX / 160),
    `(S10) the SKIPPED row count is bounded by the input cap and the clip (${String(skipped.split(" / ").length)})`,
  );
  // Truthful about WHAT IT READ. `findings` is the reader's own shaped count of the tail, so
  // `proven + unproven === findings` holds by construction; what could go wrong is a cap that read
  // less than it counted, so the row pins the count to the tail's own whole lines.
  assert(
    r.outcome?.findings === whole.length,
    `(S10) findings counts exactly the shaped lines of the tail it read (${String(r.outcome?.findings)} of ${String(whole.length)})`,
  );
  assert(
    r.outcome?.proven === 0 &&
      r.outcome?.unproven === (r.outcome?.findings ?? -1) - (r.outcome?.proven ?? 0),
    `(S10) proven + unproven = findings for the tail that was read (${String(r.outcome?.findings)}/${String(r.outcome?.proven)}/${String(r.outcome?.unproven)})`,
  );
  assert(
    r.outcome?.findings !== undefined && r.outcome.findings < whole.length + 2,
    "(S10) the head of an over-long reply is not counted, because it was not read",
  );
}

// ── (S9) the moved-ref arm of the bound end (#2969 review, MEDIUM). A bound end sets no
// `killCause` and leaves `ok` true by design, so NEITHER of the step's two guards sees it: the
// only reader of a moved ref for such a child is the one the step runs BEFORE it salvages.
// A bound end on a clean ref stays a plain bound end (every row above holds it).
{
  let wtRef = "";
  let drifted = 0;
  const dispatch: Dispatch = async (spec: DispatchSpec) => {
    // The child commits in the RUN's worktree and pushes it while the review is under way — the
    // drift the step's ref snapshot exists to catch. Only the reviewer child does it, and only
    // once: an empty commit exits non-zero and would throw the step out of its own setup.
    if (!/-proof-/.test(spec.cwd as string)) return result({ role: "developer", text: "" });
    if (wtRef === "") throw new Error("S9 ran before the run's worktree path was captured");
    drifted += 1;
    put(wtRef, `drift-${String(drifted)}.ts`, `export const drift = ${String(drifted)};\n`);
    gitIn(wtRef, "add", "-A");
    gitIn(wtRef, "commit", "-q", "-m", `chore: moved under the review ${String(drifted)}`);
    gitIn(wtRef, "push", "-q", "origin", `refs/heads/${BRANCH}`);
    put(spec.cwd as string, "proof-checks/b.sh", REGRESSION_CHECK);
    return result({ role: "developer", text: `${WANDER}\n${FINDING}`, boundedPartial: BOUND });
  };
  // The child needs the run's worktree path before the fixture returns, so `arrange` captures it.
  const r = await direct(dispatch, {}, (repoRoot) => {
    wtRef = path.join(repoRoot, ".worktrees", "lean-7");
  });
  const reason = (r.outcome?.reason ?? "") + (r.threw?.message ?? "");
  assert(
    r.outcome?.kind === "error" && /moved/.test(reason),
    `(S9) a bound end that moved the reviewed ref reports the moved ref (${reason.slice(0, 140)})`,
  );
  assert(
    !/KEPT:/.test(reason),
    "(S9) and the salvage does not dress it up as a plain bound end",
  );
  assert(
    r.outcome?.findings === 0 && r.outcome?.unproven === 0,
    `(S9) the moved-ref arm files no kept-finding counts (${String(r.outcome?.findings)}/${String(r.outcome?.unproven)})`,
  );
}

// ── (S8) the other bounds keep their own clause: only the REPEAT bound steers before it ends, so
// an `inactivity` or `token-budget` end says so plainly and carries NO "steered once, then ended".
for (const bound of ["inactivity", "token-budget"] as const) {
  const { r } = await seat(`${WANDER}\n${FINDING}`, {
    bound,
    turns: 9,
    tokens: 200_000,
    ...(bound === "inactivity" ? { budgetMs: 60_000 } : { budgetTokens: 100_000 }),
  });
  const reason = r.outcome?.reason ?? "";
  // The `inactivity` end is on #2996's done list and the `token-budget` end is its refused member:
  // both are still BOUND ENDS — the clause, the tokens and the absence of a steer are the facts here.
  assert(
    reason.includes(`bound=${bound}`) &&
      (bound === "inactivity"
        ? r.outcome?.kind === "done"
        : r.outcome?.kind === "error" && /^review incomplete: /.test(r.outcome.message ?? "")),
    `(S8) the ${bound} end is still a bound end (${reason.slice(0, 90)})`,
  );
  assert(
    !/steered once/.test(reason),
    `(S8) a ${bound} end claims no steer that never landed (${reason.slice(0, 140)})`,
  );
  assert(
    bound === "inactivity" ? /boundMs=60000/.test(reason) : /boundTokens=100000/.test(reason),
    `(S8) the ${bound} end keeps its own key=value tokens`,
  );
}
// The repeat row keeps the clause — the mutant that drops it for EVERY bound goes red here.
{
  const { r } = await seat(`${WANDER}\n${FINDING}`, BOUND);
  assert(
    (r.outcome?.reason ?? "").includes(
      `ended by its ${REPEAT_BOUND_NAME} bound (steered once, then ended)`,
    ),
    "(S8) the repeat bound keeps its steered-then-ended clause",
  );
}

void (null as unknown as DispatchResult);
cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-proof-bound-end-salvage");
