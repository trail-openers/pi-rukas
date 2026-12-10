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
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { type DispatchSpec, cleanupRoots, result } from "./lib/lean-review-fixtures.ts";
import { certify } from "../src/lean-direct-certificate.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { createRepeatDetector } from "../src/review-repeat-detector.ts";
import type { PiJsonEvent } from "../src/pi-event-shapes.ts";
import type { DispatchResult } from "../src/types.ts";

const { assert, failures } = makeAssert();

const WANDER = "I will start by orienting on the repository.";
const BOUND = { bound: "repeat", turns: 212, tokens: 40_000_000, unchangedTurns: 120 } as const;
const FINDING =
  "FINDING: HIGH | proof-checks/b.sh | sh proof-checks/b.sh | add() subtracts its operands";

type Opts = Parameters<Parameters<typeof direct>[0]>[1];
type Dispatch = Parameters<typeof direct>[0];

/** The reviewer's reply, ending on the bound: what the spawn hands back when the detector
 *  steered once and then ended the child (#2943 sets no killCause and leaves `ok` alone). */
function boundedEnd(extra: Partial<DispatchResult> = {}): DispatchResult {
  return result({
    role: "developer",
    text: `${WANDER}\n${FINDING}`,
    boundedPartial: BOUND,
    ...extra,
  });
}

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

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-proof-seat-bound");
