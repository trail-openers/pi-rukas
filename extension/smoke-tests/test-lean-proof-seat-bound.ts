#!/usr/bin/env bun
/**
 * smoke-tests/test-lean-proof-seat-bound — #2969: the lean proof reviewer falls under the
 * repetition bound, and a review the bound ends is reported as a bound end.
 *
 * The seat's problem is that the proof reviewer runs under the `developer` role (it must WRITE
 * its proof checks), so the role-keyed repeat bound never armed in the one seat the field
 * evidence names as the wanderer. The fix is a named `SpawnOptions` seat flag carried by that
 * ONE dispatch, and the step's own bound-end arm: what the child already filed is kept, the
 * reason names the bound, and the outcome is `incomplete` — never a pass, never an unexplained
 * no-verdict — so the lean review gate stays fail-closed.
 *
 * Rows: (S1) the proof-seat dispatch carries the flag, is steered once then ended, and the
 * result it came back on stamps `boundedPartial` with no `killCause`; (S2) the fixer and the
 * witness of the same step carry no flag; (S3) a converging reviewer is neither steered nor
 * ended; (S4) the bound end keeps its findings, names the bound numerically, and stays
 * fail-closed on the certificate; (S5) `PI_ENSEMBLE_DISPATCH_CAPS=0` builds no detector;
 * (S6) seat identity: spawned as `developer`, billed as `proof-reviewer`, never re-asked.
 */
import {
  REGRESSION_CHECK,
  type ProofRow,
  direct,
  reviewer,
} from "./lib/lean-direct-proof-fixture.ts";
import { ON, children } from "./lib/lean-direct-proof-fix-fixture.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import {
  BRANCH,
  type DispatchSpec,
  cleanupRoots,
  depsWith,
  git,
  result,
} from "./lib/lean-review-fixtures.ts";
import { certify } from "../src/lean-direct-certificate.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  REPEAT_BOUND_NAME,
  createRepeatDetector,
} from "../src/review-repeat-detector.ts";
import { BOUND_END_DISCLOSURE_ROWS } from "../src/lean-direct-proof-review-bound-end.ts";
import { PROOF_MAX_FINDINGS } from "../src/lean-direct-proof-review-checks.ts";
import type { PiJsonEvent } from "../src/pi-event-shapes.ts";
import type { DispatchResult } from "../src/types.ts";

// Installed BEFORE `keepBoundEndFindings` is first imported, so the arm resolves the SPYING
// `readChecks` — the check-file read is a synchronous `readFileSync` inside it, and neither the
// step's executor nor the spawner can see it. The spy forwards every byte and records the paths.
const { spy } = await import("./lib/lean-proof-check-read-spy.ts");
const { keepBoundEndFindings } = await import("../src/lean-direct-proof-review-bound-end.ts");
void keepBoundEndFindings;

const { assert, failures } = makeAssert();

const WANDER = "I will start by orienting on the repository.";
const BOUND = { bound: "repeat", turns: 212, tokens: 40_000_000, unchangedTurns: 120 } as const;
const FINDING =
  "FINDING: HIGH | proof-checks/b.sh | sh proof-checks/b.sh | add() subtracts its operands";

type Opts = Parameters<Parameters<typeof direct>[0]>[1];
type Dispatch = Parameters<typeof direct>[0];

/** The one dispatch of a plain review row, with the reply `reply` and the bound record `bound`. */
async function seat(
  reply: string,
  bound: DispatchResult["boundedPartial"],
  over: Partial<DispatchResult> = {},
): Promise<{ r: ProofRow; o: Opts | undefined }> {
  let seen: Opts | undefined;
  const dispatch: Dispatch = async (spec: DispatchSpec, o) => {
    seen = o;
    put(spec.cwd as string, "proof-checks/b.sh", REGRESSION_CHECK);
    return result({
      role: "developer",
      text: reply,
      ...(bound === undefined ? {} : { boundedPartial: bound }),
      ...over,
    });
  };
  return { r: await direct(dispatch), o: seen };
}

// ── (S1) the seat dispatch carries the flag, and a seat child holding one message is steered
// once and then ended, with the record stamped and no kill cause.
{
  const { r, o } = await seat(`${WANDER}\n${FINDING}`, BOUND);
  assert(
    o?.reviewerSeat === true,
    `(S1) the proof reviewer's dispatch carries the seat flag (${String(o?.reviewerSeat)})`,
  );
  assert(
    r.outcome?.kind === "error" && /^review incomplete: /.test(r.outcome.message ?? ""),
    `(S1) a bound-ended proof review is incomplete, never done (${r.outcome?.kind}: ${r.outcome?.reason ?? r.threw?.message})`,
  );
  // The same child, through the REAL wiring the spawn builds: the seat is steered once, then
  // ended, and the end is a bound record rather than a kill.
  const { wireReviewSupervisors } = await import("../src/spawn-review-supervisors.ts");
  const { PassThrough } = await import("node:stream");
  const saved: [string, string | undefined][] = [
    ["PI_ENSEMBLE_REVIEW_REPEAT_STEER_TURNS", process.env.PI_ENSEMBLE_REVIEW_REPEAT_STEER_TURNS],
    ["PI_ENSEMBLE_REVIEW_REPEAT_KILL_TURNS", process.env.PI_ENSEMBLE_REVIEW_REPEAT_KILL_TURNS],
  ];
  process.env.PI_ENSEMBLE_REVIEW_REPEAT_STEER_TURNS = "2";
  process.env.PI_ENSEMBLE_REVIEW_REPEAT_KILL_TURNS = "1";
  try {
    const stdin = new PassThrough();
    const wrote: string[] = [];
    stdin.on("data", (c: Buffer) => wrote.push(c.toString("utf8")));
    let kills = 0;
    let armed = 0;
    const child = { kill: () => (kills++, true), stdin, on: () => undefined } as never;
    const wired = wireReviewSupervisors({
      child,
      role: "developer",
      opts: { reviewerSeat: true },
      completePrompt: () => undefined,
      armBound: () => {
        armed++;
      },
      boundArmed: () => armed > 0,
      reported: () => false,
      willRetry: () => false,
      usage: () => ({ turns: 212, tokens: 40_000_000 }),
      boundMs: 0,
      exited: () => false,
    });
    const said = (n: number): PiJsonEvent[] => [
      {
        type: "message_end",
        message: {
          role: "assistant",
          stopReason: "endTurn",
          content: [{ type: "text", text: WANDER }],
        },
      } as unknown as PiJsonEvent,
      {
        type: "message_end",
        message: {
          role: "assistant",
          stopReason: "toolUse",
          content: [
            {
              type: "toolCall",
              id: `t${String(n)}`,
              name: "bash",
              arguments: { command: `rg x${String(n)}` },
            },
          ],
        },
      } as unknown as PiJsonEvent,
    ];
    for (let i = 0; i < 12; i++) for (const e of said(i)) wired.supervisors.observe(e);
    const end: DispatchResult = {
      role: "developer",
      ok: true,
      exitCode: 0,
      ms: 1000,
      text: WANDER,
      toolUses: [],
    };
    wired.supervisors.apply(
      end,
      () => undefined,
      () => undefined,
    );
    assert(
      wrote.length === 1,
      `(S1) the seat child was steered exactly once (${String(wrote.length)})`,
    );
    assert(/"type":"steer"/.test(wrote.join("")), "(S1) the steer reached the child on stdin");
    assert(
      kills === 1 && armed === 1,
      `(S1) then ended once, arming the bound (${String(kills)}/${String(armed)})`,
    );
    assert(
      end.boundedPartial?.bound === "repeat",
      `(S1) the record names the bound (${String(end.boundedPartial?.bound)})`,
    );
    assert(end.killCause === undefined, "(S1) and the end sets NO killCause");
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

// ── (S2) the flag belongs to ONE dispatch: with the fix loop ON, the step dispatches its
// reviewer, its witness and its fixer, and only the reviewer's call carries the seat flag
// (AC4 arm b, per the resolutions — the mutant is the flag applied to the fixer or witness).
{
  const opts: Opts[] = [];
  const r = await direct(
    async (spec: DispatchSpec, o) => {
      opts.push(o);
      return children(
        reviewer({ "proof-checks/b.sh": REGRESSION_CHECK }, `${FINDING}\nREVIEW: DONE`),
        [() => "fixed add()"],
      )(spec, o);
    },
    {},
    () => {},
    () => {},
    ON,
  );
  assert(
    r.children >= 3,
    `(S2) the fix-loop row bought its reviewer, witness and fixer (${String(r.children)})`,
  );
  const marked = opts.filter((o) => o.reviewerSeat === true);
  assert(
    marked.length === 1 && opts.length === r.children,
    `(S2) exactly ONE dispatch of the step carries the seat flag (${String(marked.length)} of ${String(opts.length)})`,
  );
  assert(
    opts.filter((o) => o.reviewerSeat === undefined).length === opts.length - 1,
    "(S2) the fixer and the witness carry none, and stay outside the bound",
  );
  const detector = createRepeatDetector({ steer: 1, kill: 1 });
  let events = 0;
  for (let i = 0; i < 8; i++) {
    const e = {
      type: "message_end",
      message: {
        role: "assistant",
        stopReason: "endTurn",
        content: [{ type: "text", text: WANDER }],
      },
    } as unknown as PiJsonEvent;
    if (detector.observe(e) !== null) events++;
  }
  assert(
    events >= 2,
    "(S2) the wandering shape is the one the bound ends (the detector is not inert)",
  );
}

// ── (S3) AC3 — a converging proof reviewer is never steered and never ended.
{
  const { PassThrough } = await import("node:stream");
  const { wireReviewSupervisors } = await import("../src/spawn-review-supervisors.ts");
  const saved: [string, string | undefined][] = [
    ["PI_ENSEMBLE_REVIEW_REPEAT_STEER_TURNS", process.env.PI_ENSEMBLE_REVIEW_REPEAT_STEER_TURNS],
    ["PI_ENSEMBLE_REVIEW_REPEAT_KILL_TURNS", process.env.PI_ENSEMBLE_REVIEW_REPEAT_KILL_TURNS],
  ];
  process.env.PI_ENSEMBLE_REVIEW_REPEAT_STEER_TURNS = "2";
  process.env.PI_ENSEMBLE_REVIEW_REPEAT_KILL_TURNS = "1";
  try {
    const stdin = new PassThrough();
    const wrote: string[] = [];
    stdin.on("data", (c: Buffer) => wrote.push(c.toString("utf8")));
    let kills = 0;
    const child = { kill: () => (kills++, true), stdin, on: () => undefined } as never;
    const wired = wireReviewSupervisors({
      child,
      role: "developer",
      opts: { reviewerSeat: true },
      completePrompt: () => undefined,
      armBound: () => undefined,
      boundArmed: () => false,
      reported: () => false,
      willRetry: () => false,
      usage: () => ({ turns: 20, tokens: 1000 }),
      boundMs: 0,
      exited: () => false,
    });
    for (let i = 0; i < 20; i++) {
      wired.supervisors.observe({
        type: "message_end",
        message: {
          role: "assistant",
          stopReason: "endTurn",
          content: [{ type: "text", text: `Now reading ${String(i)} of the diff.` }],
        },
      } as unknown as PiJsonEvent);
      wired.supervisors.observe({
        type: "message_end",
        message: {
          role: "assistant",
          stopReason: "toolUse",
          content: [
            {
              type: "toolCall",
              id: `t${String(i)}`,
              name: "bash",
              arguments: { command: `cat f${String(i)}` },
            },
          ],
        },
      } as unknown as PiJsonEvent);
    }
    const end: DispatchResult = {
      role: "developer",
      ok: true,
      exitCode: 0,
      ms: 10,
      text: "REVIEW: DONE",
      toolUses: [],
    };
    wired.supervisors.apply(
      end,
      () => undefined,
      () => undefined,
    );
    assert(wrote.length === 0, "(S3) a converging reviewer earns no steer");
    assert(kills === 0, "(S3) earns no end");
    assert(end.boundedPartial === undefined, "(S3) and carries no bound record");
    assert(end.killCause === undefined, "(S3) and no killCause");
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

// ── (S4) AC2 — the bound end KEEPS the findings it filed, reports them numerically beside the
// named bound cause, and the gate stays fail-closed (the certificate raises review-incomplete).
{
  const { r } = await seat(`${WANDER}\n${FINDING}`, BOUND);
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "error" && r.outcome.findings === 1,
    `(S4) the filed finding survives on the outcome (${String(r.outcome?.findings)})`,
  );
  assert(
    r.outcome?.proven === 0 && r.outcome?.unproven === 1,
    `(S4) nothing was proven by the ended run (${String(r.outcome?.proven)}/${String(r.outcome?.unproven)})`,
  );
  assert(/bound=repeat/.test(reason), `(S4) the reason names the bound (${reason.slice(0, 120)})`);
  assert(/unchangedTurns=120/.test(reason), "(S4) with the unchanged count");
  assert(/findings=1 proven=0/.test(reason), "(S4) and the numeric telemetry");
  assert(/proof-checks\/b\.sh/.test(reason), "(S4) the kept finding is disclosed, not dropped");
  // The per-check evidence file the step writes before the scratch tree closes holds the kept
  // finding too — that is where a later reader counts what a bound-ended review filed.
  const stateDir = path.join(r.repoRoot, ".pi", "lean-state");
  const records = (existsSync(stateDir) ? readdirSync(stateDir) : [])
    .filter((n) => /^7-proof-.*\.jsonl$/.test(n))
    .map((n) => readFileSync(path.join(stateDir, n), "utf8"))
    .join("");
  assert(
    /"kind":"finding"[\s\S]*"check":"proof-checks\/b\.sh"/.test(records),
    `(S4) the record holds the kept finding (${records.slice(0, 160)})`,
  );
  const cert = certify({
    head: r.head,
    gate: {
      from: "direct",
      head: r.head,
      verdict: "green",
      cut: false,
      certifySwitchedOff: false,
      legSeconds: {},
      roster: { total: 1, failed: 0, baseVersionRed: 0, editedFiles: [] },
    },
    criteria: { commands: {}, manual: 0, test: 1 },
    review: {
      switchedOff: false,
      complete: false,
      refMoved: false,
      blocking: 0,
      unfixed: 0,
      disputed: 0,
      unproven: 1,
      refused: 0,
      witnesses: null,
    },
    autoMerge: true,
    authorAllowed: null,
    gateFiles: [],
    shas: {
      direct: r.head,
      gate: r.head,
      reviewed: r.head,
      published: r.head,
      origin: r.head,
      worktree: r.head,
      pr: null,
    },
  });
  assert(
    cert.causes.includes("review-incomplete"),
    `(S4) the lean review gate stays fail-closed on a bound end (${cert.causes.join(",")})`,
  );
}

// ── (S5) the master switch: `PI_ENSEMBLE_DISPATCH_CAPS=0` builds no detector in the seat, so
// no steer lands and nothing is ended — the seat is bounded by nothing, like every sibling bound.
{
  const saved = process.env.PI_ENSEMBLE_DISPATCH_CAPS;
  process.env.PI_ENSEMBLE_DISPATCH_CAPS = "0";
  try {
    const d = createRepeatDetector({ steer: 1, kill: 1 });
    let due = 0;
    for (let i = 0; i < 10; i++) {
      const e = {
        type: "message_end",
        message: {
          role: "assistant",
          stopReason: "endTurn",
          content: [{ type: "text", text: WANDER }],
        },
      } as unknown as PiJsonEvent;
      if (d.observe(e) !== null) due++;
    }
    assert(
      due === 0 && !d.steerTriggered() && !d.killTriggered(),
      "(S5) caps off: the seat builds no detector",
    );
  } finally {
    if (saved === undefined) delete process.env.PI_ENSEMBLE_DISPATCH_CAPS;
    else process.env.PI_ENSEMBLE_DISPATCH_CAPS = saved;
  }
}

// ── (S6) seat identity and the no-re-ask policy: the child is still spawned under the developer
// role (it must write its checks) while its cost row keeps the proof-reviewer label, and a bound
// end is NOT re-asked.
{
  let asked = 0;
  const dispatch: Dispatch = async (spec: DispatchSpec) => {
    seenRoles.push(spec.role);
    put(spec.cwd as string, "proof-checks/b.sh", REGRESSION_CHECK);
    return result({ role: "developer", text: `${WANDER}\n${FINDING}`, boundedPartial: BOUND });
  };
  const seenRoles: string[] = [];
  const r = await direct(dispatch, {
    continueSession: async () => {
      asked++;
      return { ok: true, text: `${FINDING}\nREVIEW: DONE` };
    },
  });
  assert(
    seenRoles.length === 1 && seenRoles[0] === "developer",
    `(S6) the seat is still spawned as developer (${seenRoles.join(",")})`,
  );
  assert(
    (r.outcome?.dispatches ?? []).some((row) => row.role === "proof-reviewer"),
    `(S6) while its cost row keeps the proof-reviewer label (${(r.outcome?.dispatches ?? []).map((x) => x.role).join(",")})`,
  );
  assert(asked === 0, `(S6) a bound-ended proof review is NOT re-asked (${String(asked)} asks)`);
}

// ── (S7) the bound-end salvage is BOUNDED the way the run path bounds itself (#2969 review, HIGH):
// a wanderer ended by the bound can hold more finding-shaped lines than the cap and the same
// number of check files, and this arm reads the child's WHOLE accumulated reply. What it keeps is
// at most PROOF_MAX_FINDINGS findings and that many check files; what it does NOT keep is still
// COUNTED, so findings/proven/unproven stay truthful; and the reason's disclosure is a fixed
// number of rows plus one `+K more` clause.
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
  // strict parser calls it unreadable. The bound-end arm is what reads it anyway — and the row is
  // only honest if it goes through THAT arm, not through a readable answer the run path caps.
  // Counted through the REAL executor the step's git reads go through: the salvage asks
  // `trackedAt` (one `cat-file -e`) per finding it kept, then hands `readChecks` the checks it read.
  // Counting the file opens the row therefore measures what the arm actually reads — the cap of
  // them — and not merely what its code says.
  let catFile = 0;
  const baseExec = depsWith({}).exec;
  // Paths the arm asked `readChecks` for, taken through the spy at the top of the file.
  spy.reset();
  const dispatch: Dispatch = async (spec: DispatchSpec) => {
    const cwd = spec.cwd as string;
    for (let i = 0; i < N; i++) put(cwd, `proof-checks/c${String(i)}.sh`, `echo ${String(i)}\n`);
    childCheckFiles = N;
    return result({ role: "developer", text: many(N).replace("REVIEW: DONE\n", ""), boundedPartial: BOUND });
  };
  let childCheckFiles = 0;
  const r = await direct(dispatch, {
    exec: async (cmd, o) => {
      if ((o?.argv ?? []).includes("cat-file")) catFile++;
      return baseExec(cmd, o);
    },
  });
  const reason = (r.outcome?.reason ?? "") + (r.threw?.message ?? "");
  assert(
    r.outcome?.kind === "error" && r.outcome.findings === N,
    `(S7) every shaped line is still COUNTED as a finding (${String(r.outcome?.findings)} of ${String(N)})`,
  );
  assert(
    r.outcome?.proven === 0 && r.outcome?.unproven === N,
    `(S7) the remainder is counted, not dropped (${String(r.outcome?.proven)}/${String(r.outcome?.unproven)})`,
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
  // The durable record is written from what the arm KEPT, so the cap is observable there too — and
  // the record's `check` lines are exactly the findings the salvage kept, not the whole reply.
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
    armCalls.some((c) => c.length > PROOF_MAX_FINDINGS) === false,
    `(S7) the salvage never asked for more check files than the cap (${String(asked.length)})`,
  );
  // The premise, read off the child's own reply (the scratch tree is closed before this row runs):
  // it filed one check per finding, more than the cap, so the bound below is a bound and not a
  // row that would also pass when nothing was bounded.
  assert(
    childCheckFiles >= N,
    `(S7) the ended child really left more check files than the cap (${String(childCheckFiles)} of ${String(N)})`,
  );
  assert(
    asked.length <= PROOF_MAX_FINDINGS,
    `(S7) at most the cap of check files was READ out of the tree (${String(asked.length)})`,
  );
  assert(
    asked.length === PROOF_MAX_FINDINGS,
    `(S7) and the read really happened for the kept ones (${String(asked.length)} of ${String(PROOF_MAX_FINDINGS)})`,
  );
  // The tree's own bytes prove the cap reached the READ, not just the kept list: the two findings
  // past the cap are named by NO `cat-file` probe, so their check files were never asked about and
  // (below) never laid. `readChecks` can only be handed checks the arm looked up first.
  const unasked = Array.from({ length: N }, (_, i) => `proof-checks/c${String(i)}.sh`).filter(
    (c) => !records.includes(`"${c}"`),
  );
  assert(
    unasked.length === N - PROOF_MAX_FINDINGS,
    `(S7) the findings past the cap are counted but never read or recorded (${String(unasked.length)} of ${String(N - PROOF_MAX_FINDINGS)})`,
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
    drifted += 1;
    put(wtRef, `drift-${String(drifted)}.ts`, `export const drift = ${String(drifted)};\n`);
    git(wtRef, "add", "-A");
    git(wtRef, "commit", "-q", "-m", `chore: moved under the review ${String(drifted)}`);
    git(wtRef, "push", "-q", "origin", `refs/heads/${BRANCH}`);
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
{
  for (const bound of ["inactivity", "token-budget"] as const) {
    const { r } = await seat(`${WANDER}\n${FINDING}`, {
      bound,
      turns: 9,
      tokens: 200_000,
      ...(bound === "inactivity" ? { budgetMs: 60_000 } : { budgetTokens: 100_000 }),
    });
    const reason = r.outcome?.reason ?? "";
    assert(
      r.outcome?.kind === "error" && reason.includes(`bound=${bound}`),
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
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-proof-seat-bound");
