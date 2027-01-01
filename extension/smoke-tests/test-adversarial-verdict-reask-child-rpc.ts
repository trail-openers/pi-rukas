#!/usr/bin/env bun
/**
 * The verdict re-ask's child against a stub that exits on stdin's EOF the way the
 * pinned pi's rpc mode does — the behaviour that made this child answer nothing.
 *
 * Pi's rpc mode starts a `prompt` with `void session.prompt(...)` and returns at
 * once, and its `process.stdin.on("end", …)` runs `shutdown()` — dispose, then
 * `process.exit` — without waiting for the in-flight prompt. The old
 * `runReaskChild` wrote its one prompt and called `child.stdin.end()` on the same
 * tick, so the child was gone before its first model turn and the round recorded
 * `no-answer` with zero turns. Field evidence: two offline-graded re-asks, 13.8 s
 * and 14.0 s each, both `ok false`, both with the child's stderr discarded.
 *
 * `test-adversarial-verdict-reask-spawn.ts` drives this function over a stub that
 * prints its answer immediately and then hangs — exactly the shape that hides the
 * defect, because a child that wrote its reply before stdin ends answers whether
 * or not the parent held the handle open. These rows use a stub whose reply exists
 * only after its "prompt" has been in flight for a moment, so the answer depends on
 * the parent keeping stdin open until `agent_end`.
 *
 * The child is substituted through `PI_ENSEMBLE_PI_BIN` (the seam
 * `pi-binary-resolve.ts` exists for), so no `pi` is spawned and no token is spent;
 * the offline live-spawn fence is bypassed for these cases the way
 * `test-work-driver-explore-reask-child.ts` does, because the stub is not a `pi`.
 */

// Must stay first: point role prompts at a test-owned dir before src/roles.ts resolves them.
import "./lib/cancel-prompts.ts";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnVerdictReaskChild } from "../src/adversarial-verdict-reask-child.ts";
import { reaskRoundVerdict } from "../src/adversarial-verdict-reask.ts";
import { NOOP_TALLY, createReaskSpawnStage } from "./lib/adversarial-reask-spawn-fixtures.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import {
  type RpcStubStage,
  agentEndLine,
  createRpcStubStage,
  fillerBytes,
  pastCapFiller,
} from "./lib/rpc-eof-stub.ts";

const { assert, failures } = makeAssert();

const stage: RpcStubStage = createRpcStubStage("verdict-rpc");
const dir = mkdtempSync(path.join(tmpdir(), "verdict-rpc-tree-"));
const SESSION = path.join(dir, "review-session.json");
writeFileSync(SESSION, '{"type":"session"}\n');
const TREE = path.join(dir, "reviewed-tree");
mkdirSync(TREE, { recursive: true });

/** One round's ask; the bound is short so the hung-child row finishes quickly. */
const ASK = {
  transcriptPath: SESSION,
  role: "adversarial-developer",
  model: "reviewer-model-1",
  cwd: TREE,
  boundMs: 6_000,
  prompt: "reply with just your VERDICT line",
};

const ANSWER = "VERDICT: ISSUES_FOUND";

/** The volume the past-cap rows hand the stub: derived from the cap itself, so the row
 *  says what its child really wrote and the bound it is timed against stays the
 *  convention its sibling rows use (bound/3) rather than a literal that can drift. */
const OVER_CAP = pastCapFiller();
const OVER_CAP_BYTES = fillerBytes(OVER_CAP);
/** The wall clock an ANSWERED past-cap child must finish inside. An unfixed parent
 *  drains to the row's own bound, which is far above this; a child that never spawned
 *  would also be fast, which is why each timing arm sits beside an `out.ok` /
 *  `out.reason` assertion that a spawn failure cannot satisfy. */
const promptBoundMs = 9_000;
const promptArmMs = Math.floor(promptBoundMs / 3);
/** The hung-child rows' bound, and the arm that says the BOUND ended the child rather
 *  than the suite ending it: well above the bound, so a bound that did not fire (the
 *  suite's own clock) is what the arm would catch, but reachable by a real bound kill. */
const hangBoundMs = 700;
const hangArmMs = 5_000;

const run = (cfg: Parameters<RpcStubStage["installStub"]>[0], over: object = {}) =>
  withEnv({ PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1" }, async () => {
    stage.installStub(cfg);
    return spawnVerdictReaskChild({ ...ASK, ...over });
  });

try {
  // ── (1) THE ANSWER ARRIVES ONLY IF STDIN STAYS OPEN ───────────────────────
  {
    const out = await run({ stdoutLines: [agentEndLine(ANSWER)], replyMs: 300 });
    assert(
      out.ok === true && out.text.includes(ANSWER),
      `(1) a child whose reply exists only 300ms into its turn still answers — the parent held stdin open to the agent_end (${JSON.stringify(out)})`,
    );
    // The premise: the child really did read the prompt the caller wrote.
    assert(
      stage.readPrompt().includes(ASK.prompt),
      `(1) and the stub was the child that answered — it read the re-ask's own prompt (${JSON.stringify(stage.readPrompt().slice(0, 60))})`,
    );
  }

  // ── (2) A FAILED CHILD LEAVES A DIAGNOSABLE ROW ───────────────────────────
  {
    const out = await run({
      stderrLines: ["FATAL provider returned 503 upstream"],
      exitBeforeAnswer: true,
      exitCode: 3,
    });
    assert(
      out.ok === false && out.reason === "no-answer",
      `(2) a child that died before answering is a no-answer, unchanged (${JSON.stringify(out)})`,
    );
    assert(
      out.ok === false && out.stderrTail === "FATAL provider returned 503 upstream",
      `(2) and the row carries the stderr that used to be discarded (${JSON.stringify(out.ok === false ? out.stderrTail : undefined)})`,
    );
    assert(
      out.ok === false && out.exit?.exitCode === 3,
      `(2) and the exit code the child reported (${JSON.stringify(out.ok === false ? out.exit : undefined)})`,
    );
  }

  // ── (3) A SIGNAL, AND A SECRET IN THAT STDERR ────────────────────────────
  {
    const out = await run({
      stderrLines: ["boom"],
      raiseSignal: "SIGKILL",
    });
    assert(
      out.ok === false && out.exit?.signal === "SIGKILL" && out.exit.exitCode === undefined,
      `(3) a child killed by a signal records the signal and no code (${JSON.stringify(out.ok === false ? out.exit : undefined)})`,
    );

    const leaked = await run({
      stderrLines: ["auth failed for sk-ant-api03-ThIsIsAnApiKeys"],
      exitBeforeAnswer: true,
      exitCode: 1,
    });
    const tail = leaked.ok === false ? (leaked.stderrTail ?? "") : "";
    assert(
      leaked.ok === false && tail.includes("[REDACTED]") && !tail.includes("sk-ant-api03-"),
      `(3) a key-shaped token in the child's stderr is redacted before it is stored (${JSON.stringify(tail)})`,
    );
  }

  // ── (4) THE BOUND IS STILL THE BACKSTOP ───────────────────────────────────
  {
    const t0 = Date.now();
    const out = await run(
      { stdoutLines: [agentEndLine(ANSWER)], hang: true },
      { boundMs: hangBoundMs },
    );
    const took = Date.now() - t0;
    // The reason FIRST: a child that never spawned would also return fast, so the
    // timing arm below only means "the bound ended it" once the row has established
    // this is a timeout and not a spawn failure.
    assert(
      out.ok === false && out.reason === "timeout",
      `(4) a child that never answers is ended by the existing bound (${JSON.stringify(out)})`,
    );
    assert(
      out.ok === false && out.reason !== "spawn-failed" && stage.readPrompt() !== "",
      `(4) precondition: the stub child really ran — it read the re-ask's prompt, so the timing below is a bound and not a spawn that never started (${JSON.stringify(stage.readPrompt().slice(0, 40))})`,
    );
    assert(
      took < hangArmMs,
      `(4) and the bound, not the suite, ended it — ${String(took)}ms for a ${String(hangBoundMs)}ms bound`,
    );
    assert(
      out.ok === false && out.exit === undefined,
      `(4) and a killed child's row claims no status the child never reported (${JSON.stringify(out.ok === false ? out.exit : undefined)})`,
    );
  }

  // ── (5) THE CONSUMER'S FAILURE LINE CARRIES THE DIAGNOSIS ────────────────
  // The row's type-level fields are worth nothing if no consumer prints them: the
  // verdict re-ask's own consumer traced only `out.reason` through the first pass
  // of this change, so a real child's exit and stderr reached no log line. This
  // drives the PRODUCTION consumer (`reaskRoundVerdict` → production
  // `spawnVerdictReaskChild`) and reads what its trace line actually said — the
  // mirror of the explore suite's row (5).
  {
    // The session file and reviewed tree the consumer's ask needs come from the
    // shared spawn stage; the child it runs is the rpc EOF stub below, not the
    // recording stub of `lib/adversarial-reask-spawn-fixtures.ts` — that one answers
    // and exits 0, and an ask that answered is not the failure this row is about.
    const stage2 = createReaskSpawnStage("verdict-rpc-consumer");
    const eof = createRpcStubStage("verdict-rpc-consumer");
    const captured: string[] = [];
    const realWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string | Uint8Array): boolean => {
      captured.push(chunk.toString());
      return true;
    }) as typeof process.stderr.write;
    let recovered: Awaited<ReturnType<typeof reaskRoundVerdict>>;
    try {
      eof.installStub({
        // Two lines, so the flattened tail is evidence of the flattening, and one
        // key-shaped token, so the row proves the tail printed is the redacted one.
        stderrLines: [
          "FATAL the verdict child died on its provider",
          "tail two auth failed for sk-ant-api03-ThIsIsAnApiKeyz",
        ],
        exitBeforeAnswer: true,
        exitCode: 7,
      });
      recovered = await withEnv(
        { PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1", PI_ENSEMBLE_DEBUG: "1" },
        async () =>
          reaskRoundVerdict(
            stage2.reviewerRound(),
            1,
            NOOP_TALLY,
            undefined, // no seam: the real child, substituted only by PI_ENSEMBLE_PI_BIN
            "job-consumer-line",
            stage2.REVIEW_TREE,
          ),
      );
    } finally {
      process.stderr.write = realWrite;
      stage2.dispose();
      eof.dispose();
    }
    const line = captured.find((l) => l.includes("verdict re-ask got no answer")) ?? "";
    assert(
      recovered === undefined,
      `(5) the consumer recorded a real ask that got nothing (${JSON.stringify(recovered)})`,
    );
    // An absent line is a dropped print, not an empty one: `""` carries none of the
    // substrings below, so a consumer that never traced fails here too.
    assert(
      line.includes("adversarial: verdict re-ask got no answer (no-answer") &&
        line.includes(`for ${stage2.SESSION}`),
      `(5) the consumer's line keeps its prefix, its reason and the transcript path (${JSON.stringify(line)})`,
    );
    assert(
      line.includes("exit=7"),
      `(5) and carries the exit code the child reported (${JSON.stringify(line)})`,
    );
    assert(
      line.includes("the verdict child died") && line.includes("tail two") && line.includes(" | "),
      `(5) and the child's own stderr, with its newlines flattened for one log line (${JSON.stringify(line)})`,
    );
    assert(
      line.includes("[REDACTED]") && !line.includes("sk-ant-api03-"),
      `(5) with the key-shaped token in that stderr redacted (${JSON.stringify(line)})`,
    );
    assert(
      !line.includes("\n\n") && line.trimEnd().split("\n").length === 1,
      `(5) and it is still ONE physical log line (${String(line.split("\n").length)} newline-separated parts)`,
    );
  }
  // ── (6) A PAST-CAP CHILD THAT ANSWERS ENDS PROMPTLY ──────────────────────
  {
    // The regression this pins: a resumed session's replay passes the parent's stdout
    // cap, and a pump that stopped reading there never saw the final `agent_end`, never
    // closed stdin, and billed an ANSWERED child as a bound kill with nothing kept. The
    // discriminating arm is the wall clock: an unfixed parent waits the whole bound.
    const t0 = Date.now();
    const out = await run(
      {
        fillerLines: OVER_CAP.lines,
        fillerWidth: OVER_CAP.width,
        stdoutLines: [agentEndLine(ANSWER)],
        replyMs: 100,
      },
      { boundMs: promptBoundMs },
    );
    const took = Date.now() - t0;
    // The answer FIRST — the timing below cannot be the only evidence, because a child
    // that never spawned also returns fast. `ok` true is the fixed behaviour; the
    // unfixed parent reports a timeout after the whole bound.
    assert(
      out.ok === true && out.text.includes(ANSWER),
      `(6) a child whose answer arrives past the stdout cap still answers, read from the retained tail (wrote ${String(OVER_CAP_BYTES)} bytes of filler) (${JSON.stringify(out).slice(0, 140)})`,
    );
    assert(
      out.ok === true && stage.readPrompt().includes(ASK.prompt),
      `(6) precondition: the past-cap stub really ran — it read the re-ask's prompt, so the early end below is the pump's close and not a child that never started`,
    );
    assert(
      took < promptArmMs,
      `(6) and it ended on its own agent_end, not on the ${String(promptBoundMs)}ms bound — ${String(took)}ms, under bound/3`,
    );
  }

  // ── (7) THE OVER-CAP CHILD THAT NEVER ANSWERS IS STILL THE BOUND'S ────────
  {
    const t0 = Date.now();
    const out = await run(
      {
        fillerLines: OVER_CAP.lines,
        fillerWidth: OVER_CAP.width,
        stdoutLines: [agentEndLine(ANSWER)],
        hang: true,
      },
      { boundMs: hangBoundMs },
    );
    const took = Date.now() - t0;
    assert(
      out.ok === false && out.reason === "timeout",
      `(7) an over-cap child that never prints a final agent_end is still reported as a timeout (${JSON.stringify(out).slice(0, 140)})`,
    );
    assert(
      out.ok === false && out.reason !== "spawn-failed" && stage.readPrompt() !== "",
      "(7) precondition: the over-cap child really ran and read its prompt, so the bound below really ended a live child",
    );
    assert(
      out.ok === false && out.exit === undefined,
      "(7) and it claims no status the killed child never reported",
    );
    assert(
      took < hangArmMs,
      `(7) and the bound ended it, not the suite — ${String(took)}ms for a ${String(hangBoundMs)}ms bound, so draining past the cap did not stall the read`,
    );
  }
} finally {
  stage.dispose();
  rmSync(dir, { recursive: true, force: true });
}

console.log(
  `\nverdict re-ask rpc ${failures() === 0 ? "green" : "RED"} (${String(failures())} failing)`,
);
process.exit(failures());
