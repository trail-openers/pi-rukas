#!/usr/bin/env bun
/**
 * The developer session continuation against a child that exits on stdin's EOF the
 * way the pinned pi's rpc mode does.
 *
 * Sibling of `test-adversarial-verdict-reask-child-rpc.ts` and
 * `test-work-driver-explore-reask-child-rpc.ts`, and the third of the three
 * one-shot children that wrote their single rpc prompt and closed stdin on the
 * same tick. The continuation is the one that costs the most when it dies this way:
 * the wave has already paid for the first child, and `no-change` is the handback
 * the step produces when the second one never got its turn.
 *
 * `test-lean-review-fixer-bound.ts` drives this function through the `spawn` seam
 * with a fake that prints its whole stream from a microtask, which is the shape
 * that hides the defect: a child that has already answered before stdin ends
 * answers either way. Here the child is a real process whose reply exists only
 * 300 ms into its turn, so the answer can only arrive if the parent held stdin
 * open to the `agent_end`. The child is substituted through
 * `PI_ENSEMBLE_PI_BIN`, so no `pi` is spawned and no token is spent; the
 * continuation has no live-spawn fence of its own, but `preflightChildGuards` must
 * find the guard companion, which it does in this checkout.
 */

import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type ContinuationOutcome,
  continuationChildArgs,
  spawnDeveloperContinuationChild,
} from "../src/developer-session-continuation.ts";
import { FIXER_ROLE } from "../src/lean/step-budget.ts";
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

const stage: RpcStubStage = createRpcStubStage("continuation-rpc");
const dir = mkdtempSync(path.join(tmpdir(), "continuation-rpc-tree-"));
const SESSION = path.join(dir, "fixer-session.json");
writeFileSync(SESSION, '{"type":"user","message":"the fixer read this"}\n');
const TREE = path.join(dir, "fix-tree");
mkdirSync(TREE, { recursive: true });

const FENCE = {
  root: TREE,
  repo: dir,
  scratch: path.join(dir, "tmp", "issue-9"),
};

/** A filler line prefix the stub closes with its sequence number and a brace, sized so a
 *  few thousand of them put the child's stream past the parent's stdout cap. This is the
 *  caller the field report names — a continuation reaches the cap after roughly a quarter
 *  of its own unique tool output, because each tool result is replayed in several events. */
const OVER_CAP = pastCapFiller();
const OVER_CAP_BYTES = fillerBytes(OVER_CAP);
/** Well under it — the arm that pins the retained stream stays byte-identical. */
const SUB_BOUND = subBoundFiller();
const SUB_BOUND_BYTES = fillerBytes(SUB_BOUND);
/** The wall clock an ANSWERED past-cap child must finish inside; an unfixed parent sits
 *  all of it. Timing arms are paired with an `out.ok`/`out.reason` assertion so a child
 *  that never spawned (also fast) cannot pass a timing arm alone. */
const promptBoundMs = 9_000;
const promptArmMs = Math.floor(promptBoundMs / 3);
const hangBoundMs = 700;
const hangArmMs = 5_000;

const baseArgs = (over: object = {}) => ({
  transcriptPath: SESSION,
  role: FIXER_ROLE,
  cwd: TREE,
  writeFence: { ...FENCE },
  boundMs: 6_000,
  prompt: "Your previous turn was cut off — go straight to the edit.",
  ...over,
});

/** The real production path: `deps.spawn` is left out, so the child is resolved
 *  through `getPiInvocation` and lands on the stub. */
const ask = async (
  cfg: Parameters<RpcStubStage["installStub"]>[0],
  over: object = {},
): Promise<ContinuationOutcome> => {
  stage.installStub(cfg);
  return spawnDeveloperContinuationChild(baseArgs(over), {});
};

try {
  // ── (1) THE ANSWER ARRIVES ONLY IF STDIN STAYS OPEN ───────────────────────
  {
    const forgeRoot = path.join(dir, "forge-tmp");
    mkdirSync(forgeRoot, { recursive: true });
    const countForgeDirs = (): number =>
      readdirSync(forgeRoot, { recursive: true, encoding: "utf8" }).filter((name) =>
        name.split(path.sep).some((part) => part.startsWith("pi-rukas-forge-")),
      ).length;
    const forgeBefore = countForgeDirs();
    const out = await withEnv({ TMPDIR: forgeRoot }, () =>
      ask({
        stdoutLines: [agentEndLine("edited and committed")],
        replyMs: 300,
      }),
    );
    assert(
      countForgeDirs() === forgeBefore,
      `(1) the continuation leaves no pi-rukas-forge-* dir (${forgeBefore} -> ${countForgeDirs()})`,
    );
    assert(
      out.ok === true && out.text.includes("edited and committed"),
      `(1) a resumed child whose reply exists only 300ms into its turn still answers — the wave's continuation is not spent on a child that never ran (${JSON.stringify(out).slice(0, 120)})`,
    );
    assert(
      stage.readPrompt().includes("go straight to the edit"),
      "(1) and the stub was the child that answered — it read the continuation's own prompt",
    );
    assert(
      out.ok === true && out.ms !== undefined,
      `(1) and the outcome keeps its own wall clock for the row (${JSON.stringify(out.ok === true ? out.ms : undefined)})`,
    );
  }

  // ── (2) A FAILED CONTINUATION LEAVES A DIAGNOSABLE ROW ───────────────────
  {
    const out = await ask({
      stderrLines: ["FATAL provider 503 after 4 attempts"],
      exitBeforeAnswer: true,
      exitCode: 7,
    });
    assert(
      out.ok === false && out.reason === "no-answer",
      `(2) a child that died before answering is still a no-answer with its own reason (${JSON.stringify(out)})`,
    );
    assert(
      out.ok === false && out.stderrTail === "FATAL provider 503 after 4 attempts",
      `(2) and the row carries the stderr the module used to discard (${JSON.stringify(out.ok === false ? out.stderrTail : undefined)})`,
    );
    assert(
      out.ok === false && out.exit?.exitCode === 7,
      `(2) and the exit code the child reported (${JSON.stringify(out.ok === false ? out.exit : undefined)})`,
    );
    // The row the wave bills is built from this outcome's `ok`/`ms`/`usage`, so an
    // outcome that gained fields must not have lost one: `reason` is the same
    // literal a wave's trace and row already read.
    assert(
      out.ok === false && "reason" in out,
      "(2) and no existing field of the failure arm was replaced",
    );
  }

  // ── (2b) THE FAILURE LINE THE WAVE READS CARRIES THE DIAGNOSIS ───────────
  // The row's fields are worth nothing if no consumer prints them, so the line the
  // review wave greps when a continuation dies is asserted, not assumed.
  {
    const captured: string[] = [];
    const realWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string | Uint8Array): boolean => {
      captured.push(chunk.toString());
      return true;
    }) as typeof process.stderr.write;
    try {
      await withEnv({ PI_ENSEMBLE_DEBUG: "1" }, () =>
        ask({
          stderrLines: ["FATAL resumed child died here", "second line"],
          exitBeforeAnswer: true,
          exitCode: 8,
        }),
      );
    } finally {
      process.stderr.write = realWrite;
    }
    const line = captured.find((l) => l.includes("developer-session-continuation")) ?? "";
    assert(
      line.includes("answered nothing") && line.includes("exit=8") && line.includes("second line"),
      `(2b) the continuation's failure line carries its reason, exit and stderr (${JSON.stringify(line)})`,
    );
    assert(
      !line.includes("\n\n"),
      `(2b) and it stays one log line — its newlines are flattened (${JSON.stringify(line)})`,
    );
  }

  // ── (3) A SIGNAL, AND A SECRET IN THE STDERR ─────────────────────────────
  {
    const signalled = await ask({ stderrLines: ["oom"], raiseSignal: "SIGKILL" });
    assert(
      signalled.ok === false &&
        signalled.exit?.signal === "SIGKILL" &&
        signalled.exit.exitCode === undefined,
      `(3) a child killed by a signal records the signal and no code (${JSON.stringify(signalled.ok === false ? signalled.exit : undefined)})`,
    );
    const leaked = await ask({
      stderrLines: ["token ghp_aB3dE5fG7hJ9kL1mN2pQ4rS6tU8v_0 accepted"],
      exitBeforeAnswer: true,
      exitCode: 1,
    });
    const tail = leaked.ok === false ? (leaked.stderrTail ?? "") : "";
    assert(
      leaked.ok === false && tail.includes("[REDACTED]") && !tail.includes("ghp_aB3dE5fG"),
      `(3) and a key-shaped token in that stderr is redacted before the row is stored (${JSON.stringify(tail)})`,
    );
  }

  // ── (4) THE BOUND IS STILL THE BACKSTOP, AND THE GROUP IS STILL KILLED ───
  {
    const t0 = Date.now();
    const out = await ask(
      { stdoutLines: [agentEndLine("stalled")], hang: true },
      { boundMs: hangBoundMs },
    );
    const took = Date.now() - t0;
    assert(
      out.ok === false && out.reason === "timeout",
      `(4) a child that never answers is ended by the caller's bound (${JSON.stringify(out)})`,
    );
    assert(
      out.ok === false && out.reason !== "spawn-failed" && stage.readPrompt() !== "",
      "(4) precondition: the hung child really ran and read its prompt, so the timing below is a bound and not a spawn that never started",
    );
    assert(took < hangArmMs, `(4) and the bound, not the suite, ended it — ${String(took)}ms`);
    assert(
      out.ok === false && out.exit === undefined,
      "(4) and a killed child's row claims no status the child never reported",
    );
  }
  // ── (5) A PAST-CAP CONTINUATION ANSWERS PROMPTLY, AND A SUB-BOUND ONE IS UNTOUCHED ──
  {
    // The field report's own path: the continuation whose stream passed the cap was
    // billed as a bound kill with nothing kept, because the pump stopped reading at the
    // cap and never saw the `agent_end` that would have closed stdin. The bound here is
    // long on purpose — an unfixed parent sits all of it.
    const t0 = Date.now();
    const out = await ask(
      {
        fillerLines: OVER_CAP.lines,
        fillerWidth: OVER_CAP.width,
        stdoutLines: [agentEndLine("continued past the cap")],
        replyMs: 100,
      },
      { boundMs: promptBoundMs },
    );
    const took = Date.now() - t0;
    assert(
      out.ok === true && out.text.includes("continued past the cap"),
      `(5) a continuation whose reply arrives past the stdout cap still answers, read from the retained tail (wrote ${String(OVER_CAP_BYTES)} bytes of filler) (${JSON.stringify(out).slice(0, 140)})`,
    );
    assert(
      out.ok === true && stage.readPrompt().includes("go straight to the edit"),
      "(5) precondition: the past-cap child really ran and read its prompt, so the early end below is the pump's close and not a child that never started",
    );
    assert(
      took < promptArmMs,
      `(5) and it ended on its own agent_end rather than the ${String(promptBoundMs)}ms bound — ${String(took)}ms, under bound/3`,
    );
    assert(
      out.ok === true && out.usage === undefined,
      `(5) and a tail whose earlier lines are fragments fabricates no usage (${JSON.stringify(out.ok === true ? out.usage : undefined)})`,
    );

    // The same ask at a stream the bound never touches behaves exactly as it did: the
    // ring has no reason to evict, so what the reader gets is the child's own bytes.
    const t1 = Date.now();
    const small = await ask({
      fillerLines: SUB_BOUND.lines,
      fillerWidth: SUB_BOUND.width,
      stdoutLines: [agentEndLine("sub-bound reply")],
      replyMs: 100,
    });
    const tookSmall = Date.now() - t1;
    assert(
      small.ok === true && small.text === "sub-bound reply\n",
      `(5) and the same child at ~${String(Math.round(SUB_BOUND_BYTES / 1024))} KiB (under the tail bound) still answers with its own reply unchanged (${JSON.stringify(small).slice(0, 140)})`,
    );
    assert(
      tookSmall < 3_000,
      `(5) and the sub-bound child ended on its agent_end too — ${String(tookSmall)}ms`,
    );
  }

  // ── (6) CANCELLATION REACHES THE CONTINUATION, AND ISOLATION SURVIVES ───
  {
    const controller = new AbortController();
    const pending = ask({ hang: true }, { signal: controller.signal, boundMs: 5_000 });
    setTimeout(() => controller.abort(), 100);
    const out = await pending;
    assert(
      out.ok === false && out.reason === "aborted",
      `(6) aborting the dispatch ends the active continuation (${JSON.stringify(out)})`,
    );
    assert(stage.readPrompt() !== "", "(6) the cancellation test actually spawned the continuation");
    const argv = continuationChildArgs({
      transcriptPath: SESSION,
      role: FIXER_ROLE,
      promptFile: "/tmp/prompt.md",
      extraArgs: ["--no-skills"],
    });
    assert(argv.includes("--no-skills"), "(6) the continuation preserves --no-skills isolation");
  }
} finally {
  stage.dispose();
  rmSync(dir, { recursive: true, force: true });
}

console.log(
  `\ncontinuation rpc ${failures() === 0 ? "green" : "RED"} (${String(failures())} failing)`,
);
process.exit(failures());
