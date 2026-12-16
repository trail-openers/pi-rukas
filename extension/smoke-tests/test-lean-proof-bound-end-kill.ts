#!/usr/bin/env bun
/**
 * smoke-tests/test-lean-proof-bound-end-kill — what an ENDED proof reviewer keeps when its end
 * arrived AS A KILL, the shape the bound-end arm could not see at all.
 *
 * A run bound (`inactivity`, `token-budget`, …) ends the child through the supervisor's kill, so
 * `failedByKill` set `killCause` and collapsed `ok` while `applyRunBoundPartial` stamped the bound
 * record on the SAME result. The step read the failure guard FIRST and returned its incomplete
 * before the salvage ran: the reviewer's last words held grammar-valid findings and the step still
 * said `findings=0`. Every existing bound-end row drove an `ok:true` result with a hand-written
 * bound record, a shape a real silence kill never produces — so the arm's `inactivity` member was
 * dead code against the live spawn and no row noticed.
 *
 * The rows here differ from those in two ways, and both are the point:
 *
 *  - the result comes from the spawn's OWN attribution — `createInactivityPoll.tick()` killing a
 *    live child through the `onKill` that sets the flags and `killedBudgetMs` `spawn.ts` reads,
 *    `resolveKillCause` resolving the cause off those flags, and `applyRunBoundPartial` stamping
 *    `boundedPartial` from the caller's `usage()` counters — and the assertions read back
 *    `killCause` set, `ok` false, and `boundedPartial.turns`/`tokens` equal to the supervisor's
 *    counters. No row writes a `boundedPartial` or an `ok` literal for a killed child;
 *  - the reason's channels are the ones the ended review was missing: `UNVERIFIED-CHECKS` naming
 *    the check files the salvage read without asking the head tree about them (and the per-finding
 *    `unverifiedCheck` field on the record), `CLAIMED` labelling an ended reviewer's own closing
 *    words as a claim, and NO `said=` quote of that prose as the reason a review has for anything.
 *
 * The guard rail stays where the old arm left it: `stall`, a token-budget breach, the step's own
 * clock, an abort, a timeout and a provider errorStop are the plain incomplete failed-child path —
 * a budget breach is never laundered into a salvaged done.
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { ChildProgress } from "../src/child-progress.ts";
import { defaultConfig } from "../src/lean/config.ts";
import { reviewCompleteOf } from "../src/headless/work-lean-pr.ts";
import { keepBoundEndFindings } from "../src/lean-direct-proof-review-bound-end.ts";
import { InFlightTools } from "../src/spawn-inflight.ts";
import { createInactivityPoll } from "../src/spawn-inactivity-poll.ts";
import { declareKillFlags } from "../src/spawn-watchdog.ts";
import { resolveKillCause } from "../src/spawn-kill-cause.ts";
import { applyRunBoundPartial } from "../src/spawn-repeat-bound.ts";
import type { Step } from "../src/lean/state.ts";
import type { DispatchResult } from "../src/types.ts";
// Installed BEFORE the arm's module is first imported, so the arm resolves the SPYING
// `readChecks` — the same seam the salvage suite watches, so the two suites see one reader.
const { spy } = await import("./lib/lean-proof-check-read-spy.ts");
import { REGRESSION_CHECK, direct } from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots, depsWith, result, type DispatchSpec } from "./lib/lean-review-fixtures.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { BOUND, FINDING, WANDER, seat, type Dispatch } from "./lib/lean-proof-seat-shared.ts";

const { assert, failures } = makeAssert();

/** The reply the killed reviewer was holding: one grammar-valid finding and its closing claim. */
const KILLED_REPLY = `${WANDER}\n${FINDING}\nReview complete. All three check files are deterministic`;
/** The supervisor's own counters — the row asserts these, never what it typed into a record. */
const SUPERVISOR_USAGE = { turns: 338, tokens: 12_345_678 };

const spawned: ChildProcess[] = [];
const envSaved: Array<[string, string | undefined]> = [];
/** The env a poll-driven case arms, restored in `finally` whatever the case does. */
function env(key: string, value: string | undefined): void {
  if (!envSaved.some(([k]) => k === key)) envSaved.push([key, process.env[key]]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}
function restoreEnv(): void {
  for (const [k, v] of envSaved) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  envSaved.length = 0;
}
function killSpawned(): void {
  for (const child of spawned) {
    try {
      if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
    } catch {
      /* gone */
    }
  }
  restoreEnv();
  cleanupRoots();
}

/** A child that never emits a line: the silence the inactivity poll exists to end. */
async function silentChild(): Promise<ChildProcess> {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 10_000_000)"], {
    stdio: ["pipe", "pipe", "pipe"],
    detached: true,
  });
  spawned.push(child);
  child.stdout?.on("data", () => {});
  child.stderr?.on("data", () => {});
  await new Promise((r) => setTimeout(r, 150));
  return child;
}

/**
 * Drive a REAL silence kill and hand back the result the supervisor stamps.
 *
 * The poll's `onKill` is `spawn.ts`'s own handler shape — set the flag, record the armed budget —
 * and `resolveKillCause` is the same priority the spawn's attribution pass runs, so `killCause`
 * here is what the flags say, not a literal. `applyRunBoundPartial` then stamps the bound record
 * from the counters the caller supplies, exactly as `wireReviewSupervisors` calls it last.
 */
async function killedBySilence(reply: string): Promise<DispatchResult> {
  env("PI_ENSEMBLE_INACTIVITY_TIMEOUT_MS", "300");
  env("PI_ENSEMBLE_TOOL_INACTIVITY_TIMEOUT_MS", undefined);
  env("PI_ENSEMBLE_PROGRESS_SILENCE_MS", undefined);
  const child = await silentChild();
  const flags = declareKillFlags();
  let cause = "";
  let budgetMs = 0;
  const poll = createInactivityPoll({
    child,
    inFlightTools: new InFlightTools(),
    lastActivityAt: () => Date.now() - 5_000,
    childProgress: new ChildProgress(),
    onKill: (c, ms) => {
      cause = c;
      budgetMs = ms;
      // `spawn.ts`'s onKill: the flag the cause is resolved FROM, and the budget the bound had.
      flags.setInactivityKilled(true);
      flags.setKilledBudgetMs(ms);
    },
  });
  // One pass decides it; the timer's cadence never carries a verdict in a row that asserts one.
  poll.tick();
  poll.stop();
  assert(
    cause === "inactivity" && budgetMs === 300,
    `(premise) the poll fired its own inactivity arm on the armed budget (got "${cause}", ${String(budgetMs)})`,
  );
  const end = result({
    role: "developer",
    text: reply,
    exitCode: null,
    // The kill's shape, attributed where the spawn attributes it: `failedByKill` collapses `ok`
    // for any `killCause`, and the cause comes from the flags the poll's onKill set.
    ok: false,
    killCause: resolveKillCause({
      loopKilled: false,
      inactivityKilled: flags.inactivityKilled(),
      toolInactivityKilled: flags.toolInactivityKilled(),
      timedOut: false,
      tokenBudgetKilled: false,
      aborted: flags.aborted(),
    }),
    killBudgetMs: flags.killedBudgetMs(),
  });
  assert(
    end.killCause === "inactivity",
    `(premise) the resolver read the kill's cause off the flags (${String(end.killCause)})`,
  );
  applyRunBoundPartial(end, {
    role: "developer",
    reviewerSeat: true,
    usage: () => SUPERVISOR_USAGE,
  });
  return end;
}

/** The step over one driven result — the reviewer child returns the attributed result as-is. */
async function stepOver(end: DispatchResult) {
  const dispatch: Dispatch = async (spec: DispatchSpec) => {
    put(spec.cwd as string, "proof-checks/b.sh", REGRESSION_CHECK);
    return end;
  };
  return await direct(dispatch);
}

/** The proof record the step wrote beside the run, concatenated. */
function proofRecords(repoRoot: string): string {
  const stateDir = path.join(repoRoot, ".pi", "lean-state");
  return (existsSync(stateDir) ? readdirSync(stateDir) : [])
    .filter((n) => /^7-proof-.*\.jsonl$/.test(n))
    .map((n) => readFileSync(path.join(stateDir, n), "utf8"))
    .join("");
}

try {
  // ── (K1) AC1/AC2: a reviewer the SILENCE POLL killed keeps its grammar-valid findings — and the
  // kill attribution is the spawn's own, not a written literal.
  {
    const end = await killedBySilence(KILLED_REPLY);
    const r = await stepOver(end);
    const reason = (r.outcome?.reason ?? "") + (r.threw?.message ?? "");
    assert(
      end.ok === false && end.killCause === "inactivity",
      `(K1) the driven child arrived killed by the poll (ok=${String(end.ok)}, killCause=${String(end.killCause)})`,
    );
    assert(
      end.boundedPartial?.bound === "inactivity" &&
        end.boundedPartial.turns === SUPERVISOR_USAGE.turns &&
        end.boundedPartial.tokens === SUPERVISOR_USAGE.tokens,
      `(K1) the bound record carries the SUPERVISOR's counters, not hand-written ones (${JSON.stringify(end.boundedPartial)})`,
    );
    assert(
      end.boundedPartial?.budgetMs === 300,
      `(K1) and the budget the poll armed rides the record (${String(end.boundedPartial?.budgetMs)})`,
    );
    assert(
      r.outcome?.kind === "error" && /^review incomplete: /.test(r.outcome.message ?? ""),
      `(K1) a killed reviewer is an incomplete review, never a salvaged done (${r.outcome?.kind})`,
    );
    assert(
      r.outcome?.findings === 1 && r.outcome?.proven === 0 && r.outcome?.unproven === 1,
      `(K1) the killed reviewer's finding is KEPT, not findings=0 (${String(r.outcome?.findings)}/${String(r.outcome?.proven)}/${String(r.outcome?.unproven)})`,
    );
    assert(
      /the proof reviewer failed \(inactivity\)/.test(reason),
      `(K1) the reason attributes the end to the kill cause (${reason.slice(0, 160)})`,
    );
    assert(
      /DISCLOSED: HIGH unproven \(ended by the inactivity bound before its check ran\)/.test(reason),
      `(K1) and the kept finding is disclosed on the reason (${reason.slice(-220)})`,
    );
    assert(
      (r.outcome?.directSalvage ?? []).length === 0,
      `(K1) the incomplete arm records no salvage rows (${JSON.stringify(r.outcome?.directSalvage)})`,
    );
    const records = proofRecords(r.repoRoot);
    assert(
      /"kind":"finding"/.test(records) && records.includes("proof-checks/b.sh"),
      `(K1) the durable record holds the kept finding's row (${records.slice(0, 120)})`,
    );
  }

  // ── (K2) AC3: the check files a bound-end salvage read are reported UNVERIFIED — on the reason
  // clause AND the per-finding record field. Both channels are new: on main the reason carries no
  // such clause and no finding row carries such a field.
  {
    const end = await killedBySilence(KILLED_REPLY);
    const r = await stepOver(end);
    const reason = r.outcome?.reason ?? "";
    assert(
      /UNVERIFIED-CHECKS: proof-checks\/b\.sh/.test(reason),
      `(K2) the reason names the check file the salvage read without verifying it (${reason.slice(-260)})`,
    );
    assert(
      /never run, never checked against the head tree/.test(reason),
      "(K2) and says what unverified means — the head was never asked",
    );
    const records = proofRecords(r.repoRoot);
    const row = records.split("\n").find((l) => l.includes('"kind":"finding"')) ?? "";
    assert(
      /"unverifiedCheck":"proof-checks\/b\.sh"/.test(row),
      `(K2) the finding row's own field names it (${row.slice(0, 200)})`,
    );
    // A review that verified ALL its checks by running them states the channel on no row.
    const genuine = await direct(async (spec: DispatchSpec) => {
      put(spec.cwd as string, "proof-checks/b.sh", REGRESSION_CHECK);
      return result({ role: "developer", text: `${FINDING}\nREVIEW: DONE` });
    });
    assert(
      genuine.outcome?.kind === "done" &&
        !/UNVERIFIED-CHECKS/.test(genuine.outcome.reason ?? ""),
      `(K2) a review that RAN its checks carries no UNVERIFIED-CHECKS clause (${genuine.outcome?.kind}: ${(genuine.outcome?.reason ?? genuine.threw?.message ?? "").slice(-160)})`,
    );
  }

  // ── (K3) AC4: a bound-ended reviewer with NO parsable findings still hands back, and the handback
  // SAYS SO — the bound and its own counters are the reason, and the child's prose is never quoted
  // as it. The claim rides the reason labelled, because quoting it unlabelled is how a bound-ended
  // review read as a review that vouched for itself.
  {
    const claim =
      "Review complete. All three check files are deterministic and each turns green under a clean tree";
    const end = await killedBySilence(`${WANDER}\n${claim}`);
    const r = await stepOver(end);
    const reason = (r.outcome?.reason ?? "") + (r.threw?.message ?? "");
    assert(
      r.outcome?.kind === "error" && r.outcome?.findings === 0,
      `(K3) a killed reviewer that filed nothing hands back with no findings (${r.outcome?.kind}, ${String(r.outcome?.findings)})`,
    );
    assert(
      /the proof reviewer failed \(inactivity\)/.test(reason) &&
        /findings=0/.test(reason),
      `(K3) the handback names the cause and states no findings (${reason.slice(0, 220)})`,
    );
    assert(
      // The bound's own clause — with the bound's counters and NO `said=` — rides the incomplete
      // message, which is where `boundClause` lands when the failed arm writes it.
      (r.outcome?.message ?? "").includes(
        `bound=inactivity turns=${String(SUPERVISOR_USAGE.turns)} tokens=${String(SUPERVISOR_USAGE.tokens)}`,
      ) &&
        !/said="/.test(r.outcome?.message ?? ""),
      `(K3) and the reason carries the BOUND's own counters, not the dispatch's totals, with no quote (${r.outcome?.message})`,
    );
    assert(
      !/said="/.test(reason),
      `(K3) the child's prose is not quoted as the reason (${reason.slice(0, 260)})`,
    );
    assert(
      reason.includes(claim.split(" ").slice(0, 10).join(" ")),
      `(K3) the reviewer's own words ride the handback, in the CLAIMED row tail() builds (${reason.slice(0, 320)})`,
    );
    assert(
      /nothing was filed|check file/.test(reason),
      "(K3) and the arm states what it actually read",
    );
    // The plain (non-killed) bound end keeps the same rule: the incomplete bound-end reason is the
    // bound and its counters, and the bound's own quote of the child's last message is stripped.
    const { r: cut } = await seat(`${WANDER}\n${claim}`, {
      bound: "token-budget",
      turns: 9,
      tokens: 200_000,
      budgetTokens: 100_000,
      lastMessage: claim,
    });
    const cutReason = cut.outcome?.reason ?? "";
    assert(
      cut.outcome?.kind === "error" && !/said="/.test(cutReason),
      `(K3) a budget-ended no-findings review quotes no prose (${cutReason.slice(0, 260)})`,
    );
    assert(
      /bound=token-budget turns=9 tokens=200000/.test(cutReason) &&
        cutReason.includes(claim.split(" ").slice(0, 10).join(" ")),
      `(K3) and its words ride the reason as the arm's labelled claim row, beside the bound's counters (${cutReason.slice(0, 320)})`,
    );
  }

  // ── (K4) The guard rails: a breach and the ordinary failures stay the plain incomplete
  // failed-child path, whatever the bound-end arm now reads. The results ride the same attribution
  // seam as K1's rows.
  {
    // A token-budget breach is never a salvaged done: `applyRunBoundPartial` stamps the record
    // (a kill cause it owns), and the step's decision still refuses it.
    const end = result({
      role: "developer",
      text: KILLED_REPLY,
      ok: false,
      exitCode: null,
      killCause: "token-budget",
      tokenBudget: { budget: 100_000, used: 200_000 },
    });
    applyRunBoundPartial(end, {
      role: "developer",
      reviewerSeat: true,
      usage: () => SUPERVISOR_USAGE,
    });
    const r = await stepOver(end);
    assert(
      end.boundedPartial?.bound === "token-budget" &&
        end.boundedPartial.turns === SUPERVISOR_USAGE.turns &&
        end.boundedPartial.budgetTokens === 100_000,
      `(K4) the token-budget end is attributed by the supervisor (${JSON.stringify(end.boundedPartial)})`,
    );
    assert(
      r.outcome?.kind === "error" && (r.outcome?.directSalvage ?? []).length === 0,
      `(K4) a token-budget breach stays incomplete with no salvage rows (${r.outcome?.kind}: ${r.outcome?.reason ?? r.threw?.message})`,
    );
    // `stall` is the step's own lever (#2644): its breach belongs to the step's clock, and the
    // bound-end decision must never read a stall end as a review that returned — whatever the
    // salvage read, the OUTCOME of an ended child stays the incomplete failed-child path.
    const stall = result({
      role: "developer",
      text: KILLED_REPLY,
      ok: false,
      exitCode: null,
      killCause: "stall",
      killBudgetMs: 60_000,
    });
    applyRunBoundPartial(stall, {
      role: "developer",
      reviewerSeat: true,
      usage: () => SUPERVISOR_USAGE,
    });
    const rs = await stepOver(stall);
    assert(
      stall.boundedPartial?.bound === "stall" &&
        rs.outcome?.kind === "error" &&
        (rs.outcome?.directSalvage ?? []).length === 0,
      `(K4) a stall end is attributed and stays incomplete, never a salvaged done (${rs.outcome?.kind})`,
    );
    // The step's own clock, attributed the same way a kill is: the minutes lever's disclosure is
    // a `child-bound` kill with the bound stamped, and no `boundedPartial` is written for it.
    const clock = await direct(
      async (spec: DispatchSpec) => {
        put(spec.cwd as string, "proof-checks/b.sh", REGRESSION_CHECK);
        return result({
          role: "developer",
          text: KILLED_REPLY,
          killCause: "child-bound",
          killBudgetMs: 60_000,
          ms: 61_000,
        });
      },
      {
        loadConfig: async () => ({
          ...defaultConfig(),
          budgets: { ...defaultConfig().budgets, review: { turns: 0, tokens: 0, minutes: 1 } },
        }),
      },
    );
    assert(
      clock.outcome?.kind === "error" &&
        /^review incomplete: review stopped:/.test(clock.outcome.message ?? "") &&
        !/bound=/.test(clock.outcome.reason ?? ""),
      `(K4) the step's own clock stop stays the step's sentence, no bound (${clock.outcome?.kind}: ${clock.outcome?.reason ?? clock.threw?.message})`,
    );
    // abort / timeout / errorStop: the plain failed-child path, whatever the salvage read.
    for (const over of [
      { killCause: "abort" as const },
      { killCause: "timeout" as const },
      { errorStop: { reason: "error", message: "the provider refused the prompt" } },
    ] satisfies readonly Partial<DispatchResult>[]) {
      const tag = over.killCause ?? "errorStop";
      const e = result({ role: "developer", text: KILLED_REPLY, ok: false, exitCode: null, ...over });
      const rr = await stepOver(e);
      const why = over.errorStop?.message ?? tag;
      assert(
        rr.outcome?.kind === "error" &&
          (rr.outcome.reason ?? "").includes(`the proof reviewer failed (${why})`) &&
          (rr.outcome?.directSalvage ?? []).length === 0,
        `(K4) ${tag} stays the plain incomplete failed-child path (${rr.outcome?.kind}: ${rr.outcome?.reason ?? rr.threw?.message})`,
      );
    }
  }

  // ── (K5) The reader's contract under a real kill, and the host's answer. The reader reads the
  // killed child's findings whatever the flags — the STEP decides the outcome; and a review holding
  // salvage rows is never the complete review the host may merge on.
  {
    const end = await killedBySilence(KILLED_REPLY);
    spy.reset();
    const premise = await direct(async (spec: DispatchSpec) => {
      put(spec.cwd as string, "proof-checks/b.sh", REGRESSION_CHECK);
      return result({ role: "developer", text: `${WANDER}\n${FINDING}`, boundedPartial: BOUND });
    });
    // The arm's check-file read is the one seam a row cannot reach once the step's `finally` has
    // removed the scratch tree — the spy is how the read is observed, the way the salvage suite
    // reads it. The path on the spy is the arm's own read of the ended child's check.
    const asked = spy.calls().flat();
    assert(
      asked.includes("proof-checks/b.sh"),
      `(K5) the bound-end reader asked for the ended child's check file (${JSON.stringify(asked)})`,
    );
    assert(
      premise.outcome?.kind === "done" &&
        premise.outcome?.findings === 1 &&
        (premise.outcome?.directSalvage ?? []).length === 1,
      `(K5) and the ended review kept the finding it filed (${String(premise.outcome?.findings)}, ${JSON.stringify(premise.outcome?.directSalvage)})`,
    );
    // Every verdict the salvage states is never-run — the shape that keeps a kept finding from
    // certifying or triggering the fix loop, read off the same reader over a killed result.
    const kept = await keepBoundEndFindings(depsWith({}), {
      scratch: premise.wt,
      head: premise.head,
      base: premise.baseSha,
      result: end,
    });
    assert(
      kept.keptCount === 1,
      `(K5) over the killed reply the reader keeps the finding (${String(kept.keptCount)})`,
    );
    assert(
      kept.judged.every((j) => j.verdict.notRun === true && j.verdict.proven === false),
      "(K5) every kept verdict is never-run, so it can certify nothing",
    );
    const steps: Step[] = [
      { key: "7:direct:0", state: "direct", startedAt: 1, outcome: { kind: "delivered", directHead: premise.head } },
      { key: "7:publish:0", state: "publish", startedAt: 2, outcome: { kind: "ok", publishedHead: premise.head, prUrl: "https://example.invalid/pull/1" } },
      { key: "7:review:0", state: "review", startedAt: 3, outcome: { kind: "done", reason: "x", directSalvage: kept.rows } },
    ];
    assert(
      reviewCompleteOf(steps) === false,
      "(K5) a done carrying salvage rows is not a complete review to the host",
    );
  }
  // ── (T1/T2) #3043 AC4(b) + AC2: a reviewer the STEP's tokens lever stopped keeps the
  // findings it filed. The stop is driven the way the real one happens: the stub calls the
  // dispatch's own `onProgress` past the armed `budgets.review.tokens` ceiling (the ONLY seam
  // `armBudget` measures), the breach aborts the dispatch's `signal` — the abort the step's
  // own AbortController raises, the exact one `spawn.ts` turns into `killCause: "abort"` —
  // and the stub returns the shape that abort really leaves (`ok: false`, kill cause abort,
  // AC4's stub-shape ruling), never a hand-written token-budget cause. T2's reply closes with
  // the done sentinel: the stop is still never promoted to a salvaged done (the breach-stays-
  // a-breach invariant `test-lean-proof-bound-end-done.ts` D2 merged), while the counters carry
  // what the seat filed.
  const stopRows = [
    {
      tag: "T1",
      reply: `${FINDING}\n${FINDING.replace("add() subtracts", "add() never adds")}\nReview complete`,
      findings: 2,
    },
    { tag: "T2", reply: `${FINDING}\nREVIEW: DONE`, findings: 1 },
  ] as const;
  for (const row of stopRows) {
    const cfg = defaultConfig();
    cfg.budgets.review = { turns: 0, tokens: 10_000, minutes: 0 };
    let aborted = false;
    const r = await direct(
      async (spec: DispatchSpec, o) => {
        put(spec.cwd as string, "proof-checks/b.sh", REGRESSION_CHECK);
        o?.onProgress?.({
          role: "developer",
          turns: 3,
          toolUses: 0,
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 3 },
          totalTokens: 20_000,
          elapsedMs: 1_000,
          done: false,
        });
        aborted = o?.signal?.aborted === true;
        // The abort the step's own AbortController raises on the tokens breach —
        // the cause `spawn.ts`'s resolver reads off the abort flag (AC4's stub shape:
        // ok false, kill cause abort), never a hand-written token-budget cause.
        return result({
          role: "developer",
          text: row.reply,
          ok: false,
          exitCode: null,
          killCause: "abort",
        });
      },
      { loadConfig: async () => cfg },
    );
    const reason = (r.outcome?.reason ?? "") + (r.threw?.message ?? "");
    assert(
      aborted,
      `(${row.tag}) the tokens breach aborted the dispatch's signal before the child replied (${String(aborted)})`,
    );
    assert(
      r.outcome?.kind === "error" &&
        /^review incomplete: review stopped: tokens budget 10000 exceeded/.test(
          r.outcome?.message ?? "",
        ),
      `(${row.tag}) the tokens stop keeps the step's budget sentence, never a done (${r.outcome?.kind}: ${r.outcome?.reason ?? r.threw?.message})`,
    );
    assert(
      r.outcome?.findings === row.findings &&
        (r.outcome?.proven ?? 0) === 0 &&
        reason.includes(`findings=${String(row.findings)}`),
      `(${row.tag}) the stopped reviewer hands back naming its ${String(row.findings)} filed findings, in the counters and the reason (${String(r.outcome?.findings)}; ${reason.slice(0, 200)})`,
    );
    assert(
      (r.outcome?.directSalvage ?? []).length === 0,
      `(${row.tag}) the incomplete arm still publishes no salvage rows (${JSON.stringify(r.outcome?.directSalvage)})`,
    );
  }
} finally {
  killSpawned();
}

if (failures() > 0) process.exit(1);
console.log("✓ test-lean-proof-bound-end-kill");
