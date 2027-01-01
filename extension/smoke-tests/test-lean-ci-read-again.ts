#!/usr/bin/env bun
/**
 * lean/ci: a read of GitHub that fails is asked again, for a bounded time, and never becomes a verdict.
 *
 * The rows drive the production poll over a recorded `gh` and a clock that only the injected sleep moves.
 * A failed read starts the WHOLE poll again: a head and check rows from two moments are no evidence.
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
const failed = (stderr: string, code = 1) =>
  Object.assign(new Error(`Command failed: gh\n${stderr}`), { code, stdout: "", stderr });
const AWAY = failed("error connecting to api.github.com\ncheck your | connection\n");

type Read = "view" | "checks" | "branch" | "rules";
interface Case {
  /** What each read's first calls fail with; `undefined`, and a read past its list, answers. */
  fails?: Partial<Record<Read, (Error | undefined)[]>>;
  /** These reads fail on every call. */
  always?: Partial<Record<Read, Error>>;
  blocked?: boolean;
  /** The checks are pending on these poll numbers, counted from 0. */
  pendingAt?: number[];
  minutes?: number;
  deadlineMs?: number;
}

async function poll(c: Case) {
  let clock = 0;
  const reads: Read[] = [];
  const slept: number[] = [];
  const count = (r: Read) => reads.filter((x) => x === r).length;
  const answer = (read: Read): unknown => {
    if (read === "view")
      return {
        state: "OPEN",
        mergeStateStatus: c.blocked ? "BLOCKED" : "CLEAN",
        headRefOid: HEAD,
        baseRefName: "main",
      };
    if (read === "checks")
      return [{ name: "ci", bucket: c.pendingAt?.includes(count("checks") - 1) ? "pending" : "pass" }];
    return read === "branch" ? { protection: { required_status_checks: { contexts: ["ci"] } } } : [];
  };
  const deps = {
    exec: async (cmd: string) => {
      const read: Read = cmd.startsWith("gh pr view ")
        ? "view"
        : cmd.startsWith("gh pr checks ")
          ? "checks"
          : cmd.includes("/rules/")
            ? "rules"
            : "branch";
      reads.push(read);
      const err = c.always?.[read] ?? c.fails?.[read]?.[count(read) - 1];
      if (err !== undefined) throw err;
      return { stdout: JSON.stringify(answer(read)) };
    },
    now: () => clock,
    sleep: async (ms: number) => {
      slept.push(ms);
      clock += ms;
    },
  } as unknown as CiDeps;
  const ctx = { run: { deadlineMs: c.deadlineMs }, now: () => clock } as unknown as HandlerCtx;
  const said = await checksRedReason(deps, ctx, "/r", 7, HEAD, c.minutes ?? 30, false, {} as GlForge).catch(
    (err: unknown) => `threw ${(err as Error).name}: ${(err as Error).message}`,
  );
  return { said, reads, waited: slept.reduce((a, b) => a + b, 0), sleeps: slept.length, count };
}

{
  const r = await poll({ fails: { view: [AWAY, AWAY] } });
  assert(r.said === undefined && r.sleeps === 2, `a read that fails twice and then answers goes on (${r.said})`);
}
{
  const r = await poll({ fails: { checks: [AWAY] } });
  assert(
    r.said === undefined && r.reads.join() === "view,checks,view,checks",
    `a failed read of the checks reads the head again with them (${r.reads.join()}; ${r.said})`,
  );
}
for (const read of ["branch", "rules"] as const) {
  const r = await poll({ blocked: true, fails: { [read]: [AWAY] } });
  assert(r.said === undefined && r.sleeps === 1, `a failed read of the required checks (${read}) is asked again (${r.said})`);
}
for (const read of ["view", "checks", "branch", "rules"] as const) {
  const r = await poll({ blocked: true, always: { [read]: AWAY } });
  assert(
    /^threw VerifyInfraError: .*: asked 9 times, gh last wrote: check your \\\| connection$/.test(r.said ?? "") &&
      r.waited === 120_000,
    `${read} failing to the end hands back after two minutes, never a verdict (${r.said}; ${String(r.waited)} ms)`,
  );
}
for (const [name, err] of [
  ["login", failed("HTTP 401: Bad credentials (https://api.github.com/graphql)\n")],
  ["permission", failed("gh: Resource not accessible by integration (HTTP 403)\n")],
  ["line (exit 64)", failed("gh: 'api' is not in this gh subset, and nothing was asked\n", 64)],
] as [string, Error][])
  for (const read of ["view", "branch"] as const) {
    const r = await poll({ blocked: true, always: { [read]: err } });
    assert(
      r.count(read) === 1 && r.sleeps === 0 && /^threw VerifyInfraError: .*: asked once, gh last wrote: /.test(r.said ?? ""),
      `a refused ${name} on ${read} is asked once (${r.said})`,
    );
  }
{
  const r = await poll({ always: { view: AWAY }, minutes: 1 });
  assert(r.waited === 60_000, `never past the step's own bound (${String(r.waited)} ms)`);
  const none = await poll({ always: { view: AWAY }, minutes: 0 });
  assert(none.reads.length === 1, `a caller that gives no time asks once (${String(none.reads.length)})`);
  const late = await poll({ always: { view: AWAY }, deadlineMs: handoffAllowanceMs() + 50_000 });
  assert(late.waited === 45_000, `never into the run's handoff allowance (${String(late.waited)} ms)`);
}
{
  // Eight failures, a poll that answered, and eight more: each run of failures has its own two minutes.
  const eight = Array(8).fill(AWAY) as Error[];
  const r = await poll({ fails: { view: [...eight, undefined, ...eight] }, pendingAt: [0] });
  assert(r.said === undefined, `a poll that answered starts the count anew (${r.said})`);
}

if (exit === 0) console.log("✓ test-lean-ci-read-again");
process.exit(exit);
