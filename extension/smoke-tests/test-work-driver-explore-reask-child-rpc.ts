#!/usr/bin/env bun
/**
 * The explore reply re-ask's child against a stub that exits on stdin's EOF the
 * way the pinned pi's rpc mode does.
 *
 * Same defect as its verdict sibling, same shape of proof: the old
 * `runExploreReaskChild` wrote its one prompt and closed stdin on the same tick,
 * and pi's rpc mode answers stdin's EOF with `shutdown()` — dispose, then exit —
 * without waiting for the prompt it started with `void`. The step therefore fell
 * through to a fresh re-dispatch (the 313-turn, 48.8M-cache-token recovery this
 * ask exists to avoid) over a child that was never given its turn.
 *
 * The rows mirror `test-adversarial-verdict-reask-child-rpc.ts`: the answer
 * arriving only because stdin stayed open; the failed row carrying the redacted
 * bounded stderr tail and the exit status; and the existing bound still ending a
 * child that never answers. The ask is driven through the production
 * `spawnExploreReaskChild`, with the child substituted by `PI_ENSEMBLE_PI_BIN`.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DispatchResult } from "../src/types.ts";
import type { CycleContext } from "../src/work-driver-context.ts";
import { reaskExploreSession } from "../src/work-driver-explore-dispatch.ts";
import { spawnExploreReaskChild } from "../src/work-driver-explore-reask.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import {
  type RpcStubStage,
  agentEndLine,
  createRpcStubStage,
  fillerBytes,
  pastCapFiller,
  subBoundFiller,
} from "./lib/rpc-eof-stub.ts";

const { assert, failures } = makeAssert();

const stage: RpcStubStage = createRpcStubStage("explore-rpc");
const dir = mkdtempSync(path.join(tmpdir(), "explore-rpc-tree-"));
const SESSION = path.join(dir, "explore-session.json");
writeFileSync(SESSION, '{"type":"session"}\n');
const TREE = path.join(dir, "worktree");
mkdirSync(TREE, { recursive: true });

const SPEC = "INTENT-VERDICT: proceed\n\n## Spec\n\n### Intent\nthe thing";

const ASK = {
  transcriptPath: SESSION,
  role: "explore",
  cwd: TREE,
  boundMs: 6_000,
  prompt: "reply with the verdict line and the spec",
};

const run = (cfg: Parameters<RpcStubStage["installStub"]>[0], over: object = {}) =>
  withEnv({ PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1" }, async () => {
    stage.installStub(cfg);
    return spawnExploreReaskChild({ ...ASK, ...over });
  });

/** The dispatch consumer's own context: no `exploreReask` seam, so the ask resolves
 *  to the PRODUCTION `spawnExploreReaskChild` and the failure line asserted below is
 *  the one the driver really emits, not one a stub provoked. */
const DISPATCH_CTX = { repoRoot: TREE } as unknown as CycleContext;
const REPLY = { role: "explore", transcriptPath: SESSION } as unknown as DispatchResult;

try {
  // ── (1) THE ANSWER ARRIVES ONLY IF STDIN STAYS OPEN ───────────────────────
  {
    const out = await run({ stdoutLines: [agentEndLine(SPEC)], replyMs: 300 });
    assert(
      out.ok === true && out.text.includes("INTENT-VERDICT"),
      `(1) a child whose spec block exists only 300ms into its turn still answers (${JSON.stringify(out).slice(0, 120)})`,
    );
    assert(
      stage.readPrompt().includes(ASK.prompt),
      "(1) and the stub was the child that answered — it read the re-ask's own prompt",
    );
  }

  // ── (2) A FAILED CHILD LEAVES A DIAGNOSABLE ROW ───────────────────────────
  {
    const out = await run({
      stderrLines: ["FATAL model context overflow"],
      exitBeforeAnswer: true,
      exitCode: 4,
    });
    assert(
      out.ok === false && out.reason === "no-answer",
      `(2) a child that died before answering is still a no-answer (${JSON.stringify(out)})`,
    );
    assert(
      out.ok === false && out.stderrTail === "FATAL model context overflow",
      `(2) with the stderr that used to be discarded (${JSON.stringify(out.ok === false ? out.stderrTail : undefined)})`,
    );
    assert(
      out.ok === false && out.exit?.exitCode === 4,
      `(2) and the exit code (${JSON.stringify(out.ok === false ? out.exit : undefined)})`,
    );
  }

  // ── (3) THE TAIL IS PRESENT, BOUNDED AND THE CHILD'S OWN ─────────────────
  {
    // Well past the ring's bound, so the eviction runs. WHICH lines survive is
    // deliberately not asserted here: the ring evicts WHOLE CHUNKS
    // (`createStderrAppend`, spawn-support.ts) and never drops the newest, so which
    // lines a parent keeps is decided by how Node splits the child's stderr into
    // reads — a property of the runner's load, not of this contract (measured on CI,
    // where a loaded runner kept `line-312` as its last line and its head intact).
    // The eviction semantics themselves are pinned where they ARE deterministic: at
    // the ring, in `test-rpc-oneshot-child-stdout-bounds.ts` (7). Redaction is pinned at this
    // caller by (3b).
    const big = Array.from(
      { length: 3_000 },
      (_, i) => `line-${String(i)}-padding-padding-padding`,
    );
    const out = await run({ stderrLines: big, exitBeforeAnswer: true, exitCode: 1 });
    const tail = out.ok === false ? (out.stderrTail ?? "") : "";
    const printed = big.reduce((n, l) => n + l.length + 1, 0);
    assert(
      out.ok === false && tail !== "",
      `(3) a child that printed on stderr leaves a tail on the row (${String(tail.length)} kept of ${String(printed)} printed)`,
    );
    assert(
      out.ok === false && tail.length <= 64 * 1024,
      `(3) and the tail is bounded to the ring's bound (${String(tail.length)} bytes kept of ${String(printed)} printed)`,
    );
    assert(
      out.ok === false && /^line-\d+-padding-padding-padding$/u.test(tail.split("\n")[0] ?? ""),
      `(3) and what it kept really is the child's own output (${JSON.stringify(tail.slice(0, 40))})`,
    );
  }

  // ── (3b) THE SECRET IN THE STDERR ────────────────────────────────────────
  {
    const out = await run({
      stderrLines: ["key sk-ant-api03-ThIsIsAnApiKeyz leaked here"],
      exitBeforeAnswer: true,
      exitCode: 1,
    });
    const tail = out.ok === false ? (out.stderrTail ?? "") : "";
    assert(
      out.ok === false && tail.includes("[REDACTED]") && !tail.includes("sk-ant-api03-"),
      `(3b) a key-shaped token is redacted before the row is stored (${JSON.stringify(tail)})`,
    );
  }

  // ── (4) THE BOUND IS STILL THE BACKSTOP ──────────────────────────────────
  {
    const t0 = Date.now();
    const out = await run({ stdoutLines: [agentEndLine(SPEC)], hang: true }, { boundMs: 700 });
    const took = Date.now() - t0;
    assert(
      out.ok === false && out.reason === "timeout",
      `(4) a child that never answers is ended by the existing bound (${JSON.stringify(out)})`,
    );
    assert(took < 5_000, `(4) and the bound ended it — ${String(took)}ms for a 700ms bound`);
    assert(
      out.ok === false && out.exit === undefined,
      "(4) and a killed child's row claims no status the child never reported",
    );
    // A child the bound killed that HAD already printed its reply still answers —
    // the arm the sibling suite's case (5) pins, restated here against a real child.
    // The stub answers then waits for stdin's end exactly as pi's rpc mode does, so
    // what the bound ends is an ANSWERED child still holding its session open.
    const answered = await run(
      { stdoutLines: [agentEndLine(SPEC)], replyMs: 100 },
      { boundMs: 700 },
    );
    assert(
      answered.ok === true && answered.text.includes("## Spec"),
      `(4) and a child killed after it printed still answers with what arrived (${JSON.stringify(answered).slice(0, 80)})`,
    );
  }
  // ── (5) THE FAILURE LINE THE DISPATCH CONSUMER EMITS CARRIES THE DIAGNOSIS ─
  // The row's type-level fields are worth nothing if no consumer prints them: the
  // explore failure arm sat un-widened through the first pass of this change, so
  // `...detailFields(run)` type-checked and its fields were erased on the way out.
  // This drives the PRODUCTION consumer (`reaskExploreSession` → production
  // `spawnExploreReaskChild`) and reads what its trace line actually said.
  {
    const captured: string[] = [];
    const realWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string | Uint8Array): boolean => {
      captured.push(chunk.toString());
      return true;
    }) as typeof process.stderr.write;
    let asked: Awaited<ReturnType<typeof reaskExploreSession>> | undefined;
    try {
      asked = await withEnv(
        { PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1", PI_ENSEMBLE_DEBUG: "1" },
        async () => {
          stage.installStub({
            stderrLines: ["FATAL explore re-ask died line one", "line two of the death"],
            exitBeforeAnswer: true,
            exitCode: 9,
          });
          return reaskExploreSession({
            ctx: DISPATCH_CTX,
            reply: REPLY,
            firstJobId: "job-1",
            verdictParsed: false,
          });
        },
      );
    } finally {
      process.stderr.write = realWrite;
    }
    const line =
      captured.find(
        (l) => l.includes("work-driver-explore-reask") && l.includes("got no answer"),
      ) ?? "";
    // The child's OWN failure line is the second print of the same diagnosis: the
    // caller that decides what the step does next is the load-bearing one, and the
    // child's line is the one an operator greps when no consumer ran.
    const childLine =
      captured.find(
        (l) => l.includes("work-driver-explore-reask") && l.includes("answered nothing"),
      ) ?? "";
    assert(
      asked !== undefined && asked.asked === true && asked.answered === false,
      `(5) the dispatch consumer records a real ask that got nothing (${JSON.stringify(asked)})`,
    );
    assert(
      asked !== undefined && asked.reason === "no-answer",
      `(5) and names the reason the child died by (${JSON.stringify(asked?.reason)})`,
    );
    // An absent line is a dropped print, not an empty one: `""` carries none of the
    // substrings below, so a consumer that never traced fails here too.
    assert(
      line.includes("no-answer") && line.includes("exit=9"),
      `(5) the consumer's trace line carries the reason and the exit code the child reported (${JSON.stringify(line)})`,
    );
    assert(
      line.includes("line two of the death") && !line.includes("\n\n") && line.includes(" | "),
      `(5) and the redacted stderr tail, with its newlines flattened for one log line (${JSON.stringify(line)})`,
    );
    assert(
      line.includes("FATAL explore re-ask died"),
      `(5) and the head of the child's own words survive the clip (${JSON.stringify(line)})`,
    );
    assert(
      childLine.includes("answered nothing") &&
        childLine.includes("exit=9") &&
        childLine.includes("line two of the death"),
      `(5) and the child's own failure line carries the same diagnosis, not only the consumer's (${JSON.stringify(childLine)})`,
    );
  }
  // ── (6) THE OVER-CAP CHILD THAT NEVER ANSWERS IS STILL THE BOUND'S ───────
  {
    // The arm a naive "keep scanning past the cap" fix silently turns into an
    // unbounded read: a past-cap child that never prints a final `agent_end` must
    // still be ended by the bound, still report a timeout, and still claim no status.
    // (The answered arm is NOT pinned here — this caller answers with whatever arrived
    // on a timed-out run, so it cannot tell a fixed pump from an unfixed one; the
    // verdict-reask and continuation suites carry those rows.)
    const OVER_CAP = pastCapFiller();
    const OVER_CAP_BYTES = fillerBytes(OVER_CAP);
    const t0 = Date.now();
    const out = await run(
      {
        fillerLines: OVER_CAP.lines,
        fillerWidth: OVER_CAP.width,
        stdoutLines: [agentEndLine(SPEC)],
        hang: true,
      },
      { boundMs: 700 },
    );
    const took = Date.now() - t0;
    assert(
      out.ok === false && out.reason === "timeout",
      `(6) an over-cap child that never answers is ended by the existing bound (wrote ${String(OVER_CAP_BYTES)} bytes of filler) (${JSON.stringify(out).slice(0, 140)})`,
    );
    assert(
      out.ok === false && out.reason !== "spawn-failed" && stage.readPrompt() !== "",
      "(6) precondition: the over-cap child really ran and read its prompt, so the bound below really ended a live child and not a spawn that never started",
    );
    assert(
      out.ok === false && out.exit === undefined,
      "(6) and a killed child's row claims no status the child never reported",
    );
    assert(
      took < 5_000,
      `(6) and the bound ended it, not the suite — ${String(took)}ms for a 700ms bound`,
    );
  }
} finally {
  stage.dispose();
  rmSync(dir, { recursive: true, force: true });
}

console.log(
  `\nexplore re-ask rpc ${failures() === 0 ? "green" : "RED"} (${String(failures())} failing)`,
);
process.exit(failures());
