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
import { type RpcStubStage, agentEndLine, createRpcStubStage } from "./lib/rpc-eof-stub.ts";
import { spawnExploreReaskChild } from "../src/work-driver-explore-reask.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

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

  // ── (3) THE TAIL IS BOUNDED AND REDACTED ─────────────────────────────────
  {
    // Well past the ring's bound, so the eviction is what is under test: the row
    // keeps what the child said LAST, because the last thing a dying child prints
    // is the thing that names why it died.
    // Well past the ring's bound, so what is under test is the eviction: the row
    // keeps what the child said LAST, because the last thing a dying child prints is
    // the thing that names why it died.
    const big = Array.from({ length: 3_000 }, (_, i) => `line-${String(i)}-padding-padding-padding`);
    const out = await run({ stderrLines: big, exitBeforeAnswer: true, exitCode: 1 });
    const tail = out.ok === false ? (out.stderrTail ?? "") : "";
    assert(
      out.ok === false && tail.length > 0 && tail.length <= 64 * 1024,
      `(3) the stored stderr tail is bounded to the ring's bound (${String(tail.length)} bytes kept of ${String(big.reduce((n, l) => n + l.length + 1, 0))} printed)`,
    );
    // What is assertable about an evicting ring is its SHAPE, not which numbered
    // lines survived: how the child's writes split into chunks decides that, and a
    // row keyed on a line number would be a row about Node's read scheduling. The
    // two properties the bound exists for are that the tail reaches the END of what
    // the child printed, and that the head was dropped rather than kept beside it.
    const kept = tail.split("\n");
    assert(
      /^line-\d+-padding-padding-padding$/.test(kept[kept.length - 1] ?? "") &&
        Number((kept[kept.length - 1] ?? "").match(/line-(\d+)/)?.[1]) >= 2_900,
      `(3) and the tail runs to the last lines the child printed, not to a point mid-stream (${JSON.stringify(kept[kept.length - 1])})`,
    );
    assert(
      !tail.includes("line-0-padding"),
      `(3) and the child's first lines were the ones dropped (${JSON.stringify(tail.slice(0, 30))})`,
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
    const answered = await run(
      { stdoutLines: [agentEndLine(SPEC)], replyMs: 100, lingerMs: 30_000 },
      { boundMs: 700 },
    );
    assert(
      answered.ok === true && answered.text.includes("## Spec"),
      `(4) and a child killed after it printed still answers with what arrived (${JSON.stringify(answered).slice(0, 80)})`,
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
