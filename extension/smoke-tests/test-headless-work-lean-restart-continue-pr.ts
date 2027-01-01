#!/usr/bin/env bun
/**
 * #2982 — `work-lean` now accepts `--restart` and `--continue-pr`, the two verbs a lean-only
 * factory needs once the classic driver is gone. Two paths, pinned here:
 *
 *   - `--restart`: a TERMINAL record is superseded (a fresh attempt re-enters `ready`) and a
 *     non-terminal one is REFUSED (a run still in flight is not restarted). Driven through the
 *     real `runLean` over a temp `.pi/lean-state`, with the restart rule (`restart.ts`) composed
 *     on the `isStale` seam exactly as `command.ts` composes it, so the record is real and the
 *     engine — not a mock — decides fresh-vs-replay.
 *   - `--continue-pr`: the verb skips the engine and runs the entry routine, which the `ContinuePrDeps`
 *     seam scripts. The happy path (including the force-with-lease push bound to the observed origin
 *     sha) and each of the three entry failure kinds (`no-open-pr-for-issue`, `branch-gone`,
 *     `base-conflict`) are asserted, plus a forge that would not answer crashing rather than guessing.
 *     The refresh hard-resets the per-issue worktree, so it holds the same per-issue lean lock the
 *     engine takes: a held lock is refused at 40 without reaching the adopt path, and a finished
 *     refresh releases it. `--restart` and `--continue-pr` together are the parser's refusal.
 *
 * Observed red before the implementation: `--restart` was an unknown flag (exit 40) and `--continue-pr`
 * was refused the same way, so none of these rows could run; and the entry routine did not exist.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { VerbContext } from "../src/headless/verb.ts";
import { runWorkLeanVerb } from "../src/headless/work-lean.ts";
import {
  type ContinuePrDeps,
  type ContinuePrResult,
  continuePrAdopt,
} from "../src/lean/continue-pr.ts";
import { runLean } from "../src/lean/engine.ts";
import { acquireLock } from "../src/lean/lock.ts";
import { LeanRestartRefusal, restartSupersedes } from "../src/lean/restart.ts";
import { INITIAL_COUNTERS, type LeanRun, type LeanState, saveRun } from "../src/lean/state.ts";
import { makeAssert } from "./headless-verb-harness.ts";

const { assert, state } = makeAssert();
const now = () => 1000;
const HEAD = "0123456789abcdef0123456789abcdef01234567";
const BASE = "fedcba9876543210fedcba9876543210fedcba98";
const PR_URL = "https://github.com/o/r/pull/7";

function ctx(): VerbContext {
  return {
    repoRoot: mkdtempSync(path.join(tmpdir(), "lean-r2-")),
    host: { sendUserMessage: () => {} } as never,
  };
}

/** Seed a record at `repoRoot` with the given terminal state and stamp, then return the root. */
function seed(repoRoot: string, issue: number, st: LeanState, code: number, version: string): void {
  const run: LeanRun = {
    schema: 1,
    issue,
    version,
    models: {},
    baseSha: BASE,
    branch: "",
    state: st,
    counters: { ...INITIAL_COUNTERS },
    steps: [],
    result: { code, reason: "seeded" },
  };
  saveRun(repoRoot, run);
}

/** A `ready` handler that hands back without touching git; records that it RAN. */
function setupHandler(sink: { ran: boolean }) {
  return {
    ready: async () => {
      sink.ran = true;
      return { kind: "setup" as const, reason: "repo cannot run lean" };
    },
  };
}

// ── --restart ────────────────────────────────────────────────────────────────────────────────────
for (const [st, code] of [
  ["landed", 0],
  ["handed-back", 10],
  ["not-ready", 11],
] as const) {
  const repo = mkdtempSync(path.join(tmpdir(), "lean-restart-"));
  seed(repo, 7, st, code, "SEED-OLD");
  const sink = { ran: false };
  const r = await runLean({
    repoRoot: repo,
    issue: 7,
    handlers: setupHandler(sink),
    now,
    seed: { version: "RESTARTED", baseSha: BASE },
    isStale: async (run) => restartSupersedes(run, true),
  });
  assert(
    sink.ran && r.state === "handed-back" && r.run.version === "RESTARTED",
    `--restart supersedes a ${st} record and starts fresh (ran=${String(sink.ran)} state=${r.state} version=${r.run.version})`,
  );
}

{
  // A non-terminal record is refused, not restarted: the run still owes work to the log.
  const repo = mkdtempSync(path.join(tmpdir(), "lean-restart-mid-"));
  seed(repo, 7, "direct", 10, "SEED-OLD");
  const sink = { ran: false };
  let threw: unknown;
  try {
    await runLean({
      repoRoot: repo,
      issue: 7,
      handlers: setupHandler(sink),
      now,
      seed: { version: "RESTARTED", baseSha: BASE },
      isStale: async (run) => restartSupersedes(run, true),
    });
  } catch (err) {
    threw = err;
  }
  assert(
    threw instanceof Error && threw.name === "LeanRestartRefusal" && !sink.ran,
    `--restart on a non-terminal record is refused before any handler runs (threw=${String((threw as Error)?.name)})`,
  );
}

{
  // The verb maps the refusal to exit 40 (a refusal, not a crash), and threads `restart` to the engine.
  let seen: boolean | undefined;
  const out = await runWorkLeanVerb(["7", "--restart"], ctx(), async (_repo, _issue, opts) => {
    seen = opts?.restart === true;
    throw new LeanRestartRefusal("still running");
  });
  assert(
    seen === true && out.exitCode === 40,
    `the verb threads --restart to the engine and answers the refusal at exit 40 (threaded=${String(seen)} code=${String(out.exitCode)})`,
  );
  // A crash from the engine (not a refusal) stays a crash, not a refusal.
  const crash = await runWorkLeanVerb(["7", "--restart"], ctx(), async () => {
    throw new Error("the engine blew up");
  });
  assert(
    crash.exitCode === 30 && (crash.doc?.error as { code?: string } | undefined)?.code === "crash",
    `an engine crash under --restart still answers 30 / error.code crash (code=${String(crash.exitCode)})`,
  );
}

// ── --continue-pr ──────────────────────────────────────────────────────────────────────────────────
/** A `ContinuePrDeps` whose `exec` is scripted by the joined argv; every other field is a fixed seam. */
function fakeDeps(
  over: Partial<ContinuePrDeps> & { exec: ContinuePrDeps["exec"] },
): ContinuePrDeps {
  return {
    forge: async () => ({
      prList: async () => [pr()],
      prView: async () => pr({ isDraft: true }),
      prDraft: async () => {},
    }),
    now,
    verify: async () => ({ verdict: "green", reason: "" }),
    ...over,
  };
}
function pr(over: Record<string, unknown> = {}): never {
  return {
    number: 7,
    title: "t",
    body: "",
    state: "OPEN",
    url: PR_URL,
    headRefName: "lean/issue-7",
    baseRefName: "main",
    crossRepository: false,
    author: "a",
    mergeable: null,
    mergeStateStatus: null,
    labels: [],
    createdAt: undefined,
    updatedAt: undefined,
    ...over,
  } as never;
}
const okExec: ContinuePrDeps["exec"] = async (_cmd, o) => {
  const a = (o?.argv ?? []).join(" ");
  if (a.includes("ls-remote")) return { stdout: `${HEAD}\trefs/heads/lean/issue-7` };
  if (a.includes("rev-parse refs/remotes/origin/main")) return { stdout: BASE };
  if (a.includes("rev-parse HEAD")) return { stdout: HEAD };
  return { stdout: "" };
};

async function adopt(deps: ContinuePrDeps): Promise<ContinuePrResult> {
  return await continuePrAdopt("/repo", 7, deps);
}

{
  // The push is a force-with-lease bound to the sha read from origin, to the PR's own branch ref.
  const pushes: string[] = [];
  const exec: ContinuePrDeps["exec"] = async (c, o) => {
    const a = (o?.argv ?? []).join(" ");
    if (a.includes("push")) pushes.push(a);
    return okExec(c, o);
  };
  const r = await adopt(fakeDeps({ exec, provision: async () => ({ wt: "/wt", linked: [] }) }));
  const lease = `--force-with-lease=refs/heads/lean/issue-7:${HEAD}`;
  assert(
    r.ok === true &&
      r.prUrl === PR_URL &&
      r.head === HEAD &&
      r.verifyVerdict === "green" &&
      pushes.length === 1 &&
      pushes[0].includes(lease) &&
      pushes[0].includes(`${HEAD}:refs/heads/lean/issue-7`),
    `--continue-pr happy path lands the refresh and force-with-lease-pushes ${HEAD.slice(0, 12)}…:refs/heads/lean/issue-7 under a lease on the observed sha (ok=${String(r.ok)} pushes=${String(pushes[0])})`,
  );
}

{
  const r = await adopt(
    fakeDeps({
      exec: okExec,
      provision: async () => ({ wt: "/wt", linked: [] }),
      forge: async () => ({ prList: async () => [] }),
    }),
  );
  assert(
    r.ok === false && r.kind === "no-open-pr-for-issue",
    `--continue-pr with no open PR answers no-open-pr-for-issue (kind=${String((r as { kind?: string }).kind)})`,
  );
}

{
  // An absent forge is the same entry word as a missing PR: there is nothing to adopt.
  const r = await adopt(
    fakeDeps({
      exec: okExec,
      provision: async () => ({ wt: "/wt", linked: [] }),
      forge: async () => undefined,
    }),
  );
  assert(
    r.ok === false && r.kind === "no-open-pr-for-issue",
    `--continue-pr with no forge adapter answers no-open-pr-for-issue (kind=${String((r as { kind?: string }).kind)})`,
  );
}

{
  const exec: ContinuePrDeps["exec"] = async (_c, o) => {
    const a = (o?.argv ?? []).join(" ");
    if (a.includes("ls-remote")) return { stdout: "" }; // definitively absent
    return { stdout: "" };
  };
  const r = await adopt(fakeDeps({ exec, provision: async () => ({ wt: "/wt", linked: [] }) }));
  assert(
    r.ok === false && r.kind === "branch-gone",
    `--continue-pr whose branch is gone answers branch-gone (kind=${String((r as { kind?: string }).kind)})`,
  );
}

{
  let aborted = false;
  const exec: ContinuePrDeps["exec"] = async (_c, o) => {
    const a = (o?.argv ?? []).join(" ");
    if (a.includes("ls-remote")) return { stdout: `${HEAD}\trefs/heads/lean/issue-7` };
    if (a.includes("rev-parse refs/remotes/origin/main")) return { stdout: BASE };
    if (a.includes("merge --abort")) {
      aborted = true;
      return { stdout: "" };
    }
    if (a.includes("merge")) throw new Error("conflict");
    return { stdout: "" };
  };
  const r = await adopt(fakeDeps({ exec, provision: async () => ({ wt: "/wt", linked: [] }) }));
  assert(
    r.ok === false && r.kind === "base-conflict" && aborted,
    `--continue-pr whose base does not merge cleanly answers base-conflict and aborts (kind=${String((r as { kind?: string }).kind)} aborted=${String(aborted)})`,
  );
}

{
  // A gate that judges the merged head red keeps the refresh from pushing, on the ordinary `verify` word.
  let pushed = false;
  const exec: ContinuePrDeps["exec"] = async (_c, o) => {
    const a = (o?.argv ?? []).join(" ");
    if (a.includes("ls-remote")) return { stdout: `${HEAD}\trefs/heads/lean/issue-7` };
    if (a.includes("rev-parse refs/remotes/origin/main")) return { stdout: BASE };
    if (a.includes("rev-parse HEAD")) return { stdout: HEAD };
    if (a.includes("push")) pushed = true;
    return { stdout: "" };
  };
  const r = await adopt(
    fakeDeps({
      exec,
      provision: async () => ({ wt: "/wt", linked: [] }),
      verify: async () => ({ verdict: "red", reason: "tests failed" }),
    }),
  );
  assert(
    r.ok === false && r.kind === "verify" && !pushed,
    `--continue-pr whose gate is red does not push and answers verify (kind=${String((r as { kind?: string }).kind)} pushed=${String(pushed)})`,
  );
}

{
  // An unreadable origin is infrastructure, not the entry's `branch-gone`: the routine throws, and the
  // verb would crash rather than guess at a cause it never observed.
  const exec: ContinuePrDeps["exec"] = async (_c, o) => {
    const a = (o?.argv ?? []).join(" ");
    if (a.includes("ls-remote")) throw new Error("network down");
    return { stdout: "" };
  };
  let threw = false;
  try {
    await adopt(fakeDeps({ exec, provision: async () => ({ wt: "/wt", linked: [] }) }));
  } catch {
    threw = true;
  }
  assert(
    threw,
    "an unreadable origin throws (the verb turns it into a crash), not a guessed branch-gone",
  );
}

{
  // The verb skips the engine for --continue-pr and projects the refresh's own additive field.
  let engineRan = false;
  const out = await runWorkLeanVerb(
    ["7", "--continue-pr"],
    ctx(),
    async () => {
      engineRan = true;
      throw new Error("engine must not run");
    },
    async () => ({
      ok: true,
      prUrl: PR_URL,
      branch: "lean/issue-7",
      head: HEAD,
      verifyVerdict: "green",
    }),
  );
  const entry = (out.doc?.issues as { continuedPr?: unknown }[] | undefined)?.[0];
  assert(
    !engineRan && out.exitCode === 0 && entry?.continuedPr !== undefined,
    `--continue-pr skips the engine, exits 0, carries continuedPr (ran=${String(engineRan)} code=${String(out.exitCode)})`,
  );
  const failed = await runWorkLeanVerb(
    ["7", "--continue-pr"],
    ctx(),
    async () => {
      throw new Error("engine must not run");
    },
    async () => ({ ok: false, kind: "no-open-pr-for-issue" as const, message: "no open PR" }),
  );
  assert(
    failed.exitCode === 40 &&
      (failed.doc?.issues as { failure?: { kind?: string } }[])[0]?.failure?.kind ===
        "no-open-pr-for-issue",
    `--continue-pr entry failure exits 40 and names its failure.kind (code=${String(failed.exitCode)})`,
  );
}

{
  // The USAGE line renders --restart and --continue-pr as alternatives; asking for both is
  // refused by the parser, and neither path runs.
  let anyRan = false;
  const out = await runWorkLeanVerb(
    ["7", "--restart", "--continue-pr"],
    ctx(),
    async () => {
      anyRan = true;
      throw new Error("engine must not run");
    },
    async () => {
      anyRan = true;
      return { ok: true, prUrl: PR_URL, branch: "lean/issue-7", head: HEAD, verifyVerdict: "green" as const };
    },
  );
  assert(
    !anyRan &&
      out.exitCode === 40 &&
      (out.doc?.error as { code?: string } | undefined)?.code === "bad-arguments",
    `--restart with --continue-pr is refused by the parser at exit 40 / bad-arguments (ran=${String(anyRan)} code=${String(out.exitCode)})`,
  );
}

{
  // A live run holds the issue's lean lock: the refresh hard-resets that run's worktree, so the
  // verb takes the same lock the engine takes and a held one answers with the existing refusal.
  const c = ctx();
  const release = acquireLock(c.repoRoot, 7);
  let adoptRan = false;
  const held = await runWorkLeanVerb(
    ["7", "--continue-pr"],
    c,
    async () => {
      throw new Error("engine must not run");
    },
    async () => {
      adoptRan = true;
      return { ok: true, prUrl: PR_URL, branch: "lean/issue-7", head: HEAD, verifyVerdict: "green" as const };
    },
  );
  release();
  assert(
    !adoptRan &&
      held.exitCode === 40 &&
      (held.doc?.error as { code?: string } | undefined)?.code === "refused",
    `--continue-pr behind a live run is refused at 40 / refused without reaching the adopt path (ran=${String(adoptRan)} code=${String(held.exitCode)})`,
  );
}

{
  // The refresh releases the lock it took: the issue is lockable again once it finishes.
  const c = ctx();
  await runWorkLeanVerb(
    ["7", "--continue-pr"],
    c,
    async () => {
      throw new Error("engine must not run");
    },
    async () => ({
      ok: true,
      prUrl: PR_URL,
      branch: "lean/issue-7",
      head: HEAD,
      verifyVerdict: "green" as const,
    }),
  );
  let took = false;
  try {
    const rel = acquireLock(c.repoRoot, 7);
    rel();
    took = true;
  } catch {
    took = false;
  }
  assert(took, "the finished refresh releases the per-issue lock it took");
}

process.exit(state.exit);
