#!/usr/bin/env bun
/**
 * #3074 — a child that exits NORMALLY still has its process group reaped before
 * the spawn's scratch directory goes.
 *
 * The incident: an adversarial reviewer's probe ignored SIGTERM, the review
 * deleted its scratch directory and reaped nothing, and six bun processes burned
 * 94% CPU each for hours with parents reparented to init. Every kill route ends
 * at `killProcessTree`, and the one exit that fires no kill at all — the child
 * that finishes its work, prints its result and exits — left the whole tree
 * running. So the reap lives in `spawn-kill.reapProcessGroup` and runs from
 * `settleChildExit` on the NORMAL settle, and the re-ask children were given the
 * group they never led.
 *
 * Mutant discipline (#2954's rule): the fixture traps SIGTERM and its helper
 * ignores it, so deleting the SIGKILL escalation inside `reapProcessGroup`
 * reddens rows 2–4 (the group is still there at the bound), and deleting the
 * reap call in `settleChildExit` — or either reaper in the two re-ask sites —
 * reddens them the same way.
 *
 * Row 1 is the healthy control: a child that starts no helper must pay only the
 * settle probe and must still exit 0, so an implementation that signalled the
 * group unconditionally cannot be told apart from the real one, and the
 * harness's own clean children are never crash-killed.
 *
 * Rows 2 and 4 drive `spawnSpecialist` / the re-ask spawners with stdin CLAIMING
 * a TTY and `processGroup: true` — the route `adversarial-tool.ts` and
 * `lens-review-tool.ts` take, and the only route where the harness, not the
 * terminal, owns the group. Interactive Ctrl-C is unchanged: the group the
 * harness makes is the group it reaps. Rows 2 and 4 are red on main
 * (`1cdcef7bef`), where nothing signalled a group on a normal exit and neither
 * re-ask child ever led one.
 */
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
// Must stay before the src imports: it points the role prompts at a test-owned
// dir before `src/roles.ts` resolves them at module load (#1579).
import "./lib/cancel-prompts.ts";
import { spawnVerdictReaskChild } from "../src/adversarial-verdict-reask-child.ts";
import { _resetPiBinaryCache } from "../src/pi-binary-resolve.ts";
import { spawnSpecialist } from "../src/spawn.ts";
import { spawnExploreReaskChild } from "../src/work-driver-explore-reask.ts";
import { withEnv } from "./lib/env-scope.ts";

let exitCode = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`\u2713 ${msg}`);
  else {
    console.error(`\u2717 ${msg}`);
    exitCode = 1;
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
/** Is the group this pid leads still there? */
function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}
/** Bounded poll: the hung case is a `false`, never an unbounded wait. */
async function gone(pid: number, boundMs: number): Promise<boolean> {
  const end = Date.now() + boundMs;
  while (Date.now() < end) {
    if (!alive(pid) && !groupAlive(pid)) return true;
    await sleep(25);
  }
  return !alive(pid) && !groupAlive(pid);
}
function setStdinTTY(value: boolean | undefined): void {
  Object.defineProperty(process.stdin, "isTTY", { value, configurable: true, writable: true });
}
const originalTTY = process.stdin.isTTY;

const dir = mkdtempSync(path.join(tmpdir(), "reap-group-3074-"));
const SESSION = path.join(dir, "session.json");
writeFileSync(SESSION, '{"type":"session"}\n');

/** One `agent_end` carrying one reply — the stream shape the readers take. */
const agentEnd = (text: string): string =>
  JSON.stringify({
    type: "agent_end",
    messages: [{ role: "assistant", content: [{ type: "text", text }] }],
  });

/**
 * A stub `pi` that is DRIVEN like one: it reads the parent's prompt line (Pi's
 * rpc mode holds stdin open for further commands, and its own EOF shutdown is
 * what ends a child the parent closed politely), prints its answer while still
 * alive, holds briefly so the parent reads that answer off a live process, and
 * exits NORMALLY — the one exit no supervisor ever kills.
 *
 * With `helper` it first backgrounds a `sleep 300` that ignores SIGTERM: the
 * orphan this issue is about, and the group's last member, so its death is the
 * proof the group is gone — read off the OS, never off a harness claim. The
 * helper is a `while` loop, NOT a lone `sleep`: a shell whose only job is a
 * backgrounded `exec`s it as its main process, and then the "helper" pid is the
 * leader's own pid and a leader-only kill appears to have worked. The loop keeps
 * the shell and the sleep as two members, so a group kill is the only thing that
 * can take them both. Both jobs read `</dev/null`: a background job inherits the
 * stub's stdin, and one that reached the pipe would consume the prompt line and
 * leave the stub sitting on `read` until the parent closed it.
 */
function installStubPi(opts: { channel: string; answer: string; helper: boolean }): string {
  const { channel, answer, helper } = opts;
  const stub = path.join(dir, `pi-stub-${channel}.sh`);
  const script = [
    "#!/bin/sh",
    `[ "$1" = "--version" ] && { echo 1.4.0; exit 0; }`,
    "IFS= read -r _ </dev/null",
    'trap "" TERM',
    ...(helper
      ? [
          "while :; do sleep 300 </dev/null; done &",
          `printf '%s ' $$ $! </dev/null > ${JSON.stringify(path.join(dir, `${channel}.pids`))}`,
        ]
      : [`printf '%s ' $$ $$ </dev/null > ${JSON.stringify(path.join(dir, `${channel}.pids`))}`]),
    // Printed before the hold, so the parent's pump sees the answer while the
    // child still runs: the answer is then evidence about the child's state.
    `printf '%s\\n' ${JSON.stringify(agentEnd(answer))}`,
    // Written by the child itself, into `dir` rather than `$TMPDIR`: the spawn's
    // temp root is the parent's at mode 0700, so a child-side write there is not
    // something a row may depend on. Its existence is "this stub ran".
    `mkdir -p ${JSON.stringify(`${dir}/started-${channel}`)}`,
    "sleep 3",
    "exit 0",
    "",
  ].join("\n");
  writeFileSync(stub, script, { mode: 0o755 });
  chmodSync(stub, 0o755);
  process.env.PI_ENSEMBLE_PI_BIN = stub;
  _resetPiBinaryCache();
  return stub;
}

/** The pids the stub wrote for `channel`, or -1 when the child never reported. */
function stubPids(channel: string): { childPid: number; grandchildPid: number } {
  let text = "";
  try {
    text = readFileSync(path.join(dir, `${channel}.pids`), "utf8");
  } catch {
    /* the child never started */
  }
  const m = text.match(/(\d+) (\d+)/);
  return { childPid: Number(m?.[1] ?? -1), grandchildPid: Number(m?.[2] ?? -1) };
}

/** Did the stub reach the middle of its own script? */
function ranMarker(channel: string): boolean {
  return existsSync(path.join(dir, `started-${channel}`));
}

/** Last-resort teardown so a red row never leaks a burner into the gate. */
function cleanup(...pids: number[]): void {
  for (const pid of pids) {
    if (pid <= 0) continue;
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      /* already gone */
    }
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
}

process.env.PI_ENSEMBLE_QUIET_STATUS = "1";
process.env.PI_ENSEMBLE_ALLOW_LIVE_SPAWN = "1";

/** Bound on the spawn's own settle: the reap plus its grace, never a hang. */
const SETTLE_BOUND_MS = 20_000;

try {
  setStdinTTY(true);

  // ── 1. healthy control: a clean child is probed, not murdered ────────────
  {
    installStubPi({ channel: "spawn-clean", answer: "done", helper: false });
    const settled = await Promise.race([
      spawnSpecialist({ role: "developer", prompt: "stub", cwd: dir }, { skipDeck: true }),
      sleep(SETTLE_BOUND_MS).then(() => null),
    ]);
    assert(settled !== null, "1: the clean stub child settled");
    assert(stubPids("spawn-clean").childPid > 0, "1: the clean child really ran");
    assert(
      settled?.exitCode === 0,
      `1: it exited 0 on its own — the reap did not have to signal a healthy child (got ${String(settled?.exitCode)})`,
    );
    assert(settled?.ok === true, "1: and the dispatch still reported success");
  }

  // ── 2/3. a NORMAL exit reaps the group the child left behind ─────────────
  // Two rows for the two callers of the same route: row 2 is the bare spawn
  // seam, row 3 the caller that passes `processGroup: true` explicitly, which is
  // what the adversarial and lens tools now do. On a TTY parent the group exists
  // only because a caller asked for it, so `test-child-process-group.ts` case 2
  // (no flag → the terminal keeps the group) is not what these rows drive.
  const groupRows = [
    {
      n: 3,
      channel: "spawn-flag",
      opts: { skipDeck: true, processGroup: true } as Record<string, unknown>,
    },
  ];
  for (const row of groupRows) {
    installStubPi({ channel: row.channel, answer: "done", helper: true });
    const settled = await Promise.race([
      spawnSpecialist({ role: "developer", prompt: "stub", cwd: dir }, row.opts),
      sleep(SETTLE_BOUND_MS).then(() => null),
    ]);
    assert(settled !== null, "2: the child exited normally on its own");
    const pids = stubPids(row.channel);
    assert(
      pids.childPid > 0 && pids.grandchildPid > 0 && ranMarker(row.channel),
      "2 premise: the child ran, led a group and started a helper that ignores SIGTERM",
    );
    const reaped = await gone(pids.grandchildPid, 6_000);
    assert(
      reaped,
      `2: the spawn's settle killed the group the child left behind, via the SIGKILL escalation`,
    );
    cleanup(pids.childPid, pids.grandchildPid);
  }

  // ── 4. the two re-ask children: dead BEFORE the ask returns ───────────────
  // Each ask's own `finally` reaps the group before deleting the prompt dir, so
  // the load-bearing observation is AT THE RETURN, not merely after a poll. On
  // main neither child was registered as a group child and neither killed more
  // than its leader, so the helper is alive at this line and the row is red.
  const reaskRows = [
    {
      n: "4a",
      channel: "verdict-reask",
      answer: "VERDICT: APPROVED",
      run: (boundMs: number) =>
        withEnv({ PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1" }, () =>
          spawnVerdictReaskChild({
            role: "adversarial-developer",
            transcriptPath: SESSION,
            cwd: dir,
            boundMs,
            prompt: "answer",
          }),
        ),
    },
    {
      n: "4b",
      channel: "explore-reask",
      answer: "INTENT-VERDICT: proceed\n\n## Spec\n\n### Intent\nx",
      run: (boundMs: number) =>
        withEnv({ PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1" }, () =>
          spawnExploreReaskChild({
            transcriptPath: SESSION,
            role: "explore",
            cwd: dir,
            boundMs,
            prompt: "answer",
          }),
        ),
    },
  ];
  for (const row of reaskRows) {
    installStubPi({ channel: row.channel, answer: row.answer, helper: true });
    const out = await row.run(10_000);
    assert(out.ok === true, `${row.n}: the re-ask child answered (${out.reason ?? "ok"})`);
    const pids = stubPids(row.channel);
    assert(
      pids.childPid > 0 && pids.grandchildPid > 0 && ranMarker(row.channel),
      `${row.n} premise: the re-ask child ran and reported its group's pids`,
    );
    assert(
      !alive(pids.grandchildPid) && !groupAlive(pids.childPid),
      `${row.n}: the SIGTERM-proof helper and its group were already dead when the ask returned`,
    );
    const reaped = await gone(pids.grandchildPid, 6_000);
    assert(reaped, `${row.n}: and the group stays gone`);
    cleanup(pids.childPid, pids.grandchildPid);
  }
} finally {
  setStdinTTY(originalTTY);
  // Both restored on EVERY exit, so the file leaves no stub behind for a
  // later file in the same process — the offline loop runs test files in one
  // bun process, and a leaked PI_ENSEMBLE_PI_BIN makes another spawn test talk
  // to this file’s stub and report a child that never started.
  Reflect.deleteProperty(process.env, "PI_ENSEMBLE_PI_BIN");
  _resetPiBinaryCache();
  rmSync(dir, { recursive: true, force: true });
}

process.exit(exitCode);
