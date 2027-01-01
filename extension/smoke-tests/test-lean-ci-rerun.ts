#!/usr/bin/env bun
/**
 * lean/ci: a red check on GitHub is a verdict only when it repeats.
 *
 * The rows drive the production poll over a recorded `gh` whose workflow run has attempts, and a clock that
 * only the injected sleep moves.
 */
import type { CiDeps } from "../src/lean/ci-deps.ts";
import type { GlForge } from "../src/lean/ci-forge-gl.ts";
import { checksRedReason } from "../src/lean/ci-tier.ts";
import { handoffAllowanceMs } from "../src/lean/deadline.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const HEAD = "a".repeat(40);
const POLL = 60_000;

interface Case {
  /** What each attempt of the workflow run ends with. */
  attempts: ("fail" | "pass" | "skipping")[];
  /** The attempt the run is at when the step starts. */
  from?: number;
  /** How long an attempt runs. A red row shows from its start. */
  takes?: number;
  /** A failed check of another app, which no workflow run owns. */
  foreign?: boolean;
  refuse?: "list" | "rerun";
  minutes?: number;
  deadlineMs?: number;
}

async function poll(c: Case) {
  let clock = 0;
  let attempt = c.from ?? 1;
  let startedAt = 0;
  const takes = c.takes ?? 0;
  const reruns: string[] = [];
  const lists: string[] = [];
  const over = () => clock - startedAt >= takes;
  const deps = {
    exec: async (cmd: string) => {
      const reply = (v: unknown) => ({ stdout: JSON.stringify(v) });
      if (cmd.startsWith("gh pr view "))
        return reply({ state: "OPEN", mergeStateStatus: "CLEAN", headRefOid: HEAD, baseRefName: "main" });
      if (cmd.startsWith("gh pr checks ")) {
        const bucket = c.attempts[attempt - 1];
        return reply([
          { name: "ci", bucket: bucket === "pass" && !over() ? "pending" : bucket },
          ...(c.foreign ? [{ name: "other", bucket: "fail" }] : []),
        ]);
      }
      const no = (what: string) => Object.assign(new Error(what), { code: 1, stdout: "", stderr: what });
      if (cmd.startsWith("gh run list ")) {
        lists.push(cmd);
        if (c.refuse === "list") throw no("HTTP 403");
        const conclusion = c.attempts[attempt - 1] === "fail" ? "failure" : "success";
        return reply([
          { databaseId: 5, attempt, status: over() ? "completed" : "in_progress", conclusion: over() ? conclusion : "" },
          { databaseId: 6, attempt: 1, status: "completed", conclusion: "success" },
        ]);
      }
      reruns.push(cmd);
      if (c.refuse === "rerun") throw no("HTTP 403");
      attempt += 1;
      startedAt = clock;
      return { stdout: "" };
    },
    now: () => clock,
    sleep: async (ms: number) => {
      clock += ms;
    },
  } as unknown as CiDeps;
  const ctx = { run: { deadlineMs: c.deadlineMs }, now: () => clock } as unknown as HandlerCtx;
  const said = await checksRedReason(deps, ctx, "/r", 7, HEAD, c.minutes ?? 30, false, {} as GlForge).catch(
    (err: unknown) => `threw ${(err as Error).message}`,
  );
  return { said, reruns, lists, waited: clock };
}

const RED = "checks not passing: ci";
{
  const r = await poll({ attempts: ["fail", "pass"], takes: 3 * POLL });
  assert(r.said === undefined, `a red that does not repeat is no red (${r.said})`);
  assert(r.reruns.join() === "gh run rerun 5 --failed", `only the failed run, once (${r.reruns.join()})`);
  assert(r.waited === 6 * POLL, `after the first attempt ended, and to the end of the second (${String(r.waited)} ms)`);
  assert(r.lists.every((l) => l.includes(HEAD)), "the runs asked for are those of the verified head");
}
{
  const r = await poll({ attempts: ["fail", "fail"], takes: 2 * POLL });
  assert(r.said === RED && r.reruns.length === 1, `a red that repeats stands (${r.said}; ${String(r.reruns.length)})`);
}
{
  const r = await poll({ attempts: ["fail", "fail"], from: 2 });
  assert(r.said === RED && r.reruns.length === 0, `a step that starts over asks for no third attempt (${r.said})`);
}
{
  const r = await poll({ attempts: ["pass"], foreign: true });
  assert(r.said === "checks not passing: other" && r.reruns.length === 0, `a red no workflow run owns stands (${r.said})`);
}
for (const refuse of ["list", "rerun"] as const) {
  const r = await poll({ attempts: ["fail", "pass"], refuse });
  assert(r.said === RED && r.waited === 0, `a refused ${refuse} leaves the red (${r.said})`);
}
{
  const r = await poll({ attempts: ["skipping"] });
  assert(r.said === RED && r.lists.length === 0, `a skipped check is not run again (${r.said})`);
}
{
  const short = await poll({ attempts: ["fail", "pass"], minutes: 1 });
  assert(short.said === RED && short.reruns.length === 0, `no time left in the wait: red, nothing started (${short.said})`);
  const late = await poll({ attempts: ["fail", "pass"], deadlineMs: handoffAllowanceMs() + 50_000 });
  assert(late.said === RED && late.reruns.length === 0, `none left in the run: the same (${late.said})`);
  const slow = await poll({ attempts: ["fail"], takes: 90 * POLL, minutes: 5 });
  assert(slow.said === RED, `a run that never ends is the red it showed, not a wait that expired (${slow.said})`);
}

if (exit === 0) console.log("✓ test-lean-ci-rerun");
process.exit(exit);
