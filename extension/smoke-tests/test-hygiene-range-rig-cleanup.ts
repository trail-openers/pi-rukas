#!/usr/bin/env bun
/**
 * test-hygiene-range-rig-cleanup.ts — a rig scaffolding call that does not complete is a NAMED
 * failure and the suite keeps running its later rows (#2875).
 *
 * The push-range family died once on a SIGTERM-killed cleanup `git` in its own rig. The rig's
 * teardown (`reset()`: the hard reset, the clean, the branch and tag deletes) ran through the
 * production scan transport, which put the scan's 10 s bound on a call that had nothing to do with
 * a scan; when a loaded runner killed that call the rejection landed outside any `await`, node
 * ended the process, and every later block — and the suite's own `process.exit(exit)` — never ran.
 * A truncated run and a passing run looked the same.
 *
 * What is pinned, and the mutant each row answers to:
 *
 *   - **a call that rejects is one recorded failure row naming the call, the bound, the directory
 *     and the reason** — "cleanup failed" would leave a reader guessing which of the rig's dozen
 *     git calls died. Mutant: drop any one of the four from the sentence and its row reddens.
 *   - **a call past its bound is the same shape** — the field failure was a kill, and a wrapper that
 *     only handled a returned value, or that let the runner pick its own bound, would still let
 *     that one escape. Mutant: propagate the rejection instead of recording it and this file dies
 *     before its later rows; ignore the bound and the run hangs.
 *   - **the rows after each failure still run**, and the tally row counts them: a suite that ended
 *     early would report a shorter tally, and "short because the process died" must not be
 *     reportable as "short because there was nothing to say".
 *   - **a call that completes is green and returns git's stdout** — a wrapper that always failed
 *     would be as useless as one that never fired.
 *   - **the bound is the rig's own** and the transport hands the caller's bound through instead of
 *     defaulting one, so the fixture's budget cannot silently become the scan's.
 *   - **reset()'s real cleanup routes through the wrapper,** and the branch/tag deletes of
 *     possibly-absent refs keep their intentional swallow — otherwise these rows would describe a
 *     call the suite never makes, or "nothing to delete" would read as red.
 *
 * The runner is an argument rather than always-real git because the failure half cannot be shown
 * any other way: a real `git` finishes inside almost any bound a fixture could hand it, so "it did
 * not complete" needs a runner that does not complete. The green rows still go through the rig's
 * real path with the default runner, and the last block reads the rig's own source to hold the
 * production path to the wrapper.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { assert, assertCount } from "./lib/assert-rig.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { type RigRunner, RIG_GIT_TIMEOUT_MS, rigGitCall } from "./lib/hygiene-rig-git.ts";

/**
 * The suite's own verdict. `assert-rig`'s `exit` is not usable here: the failure rows this file
 * records ON PURPOSE would drive it to 1 and report the refutation as a broken suite. So the rows
 * that OBSERVE a recorded failure use this counter, and the rows that judge the wrapper's contract
 * keep `assert`. A real defect — a wrapper that stopped recording, or threw — reddens an outer row
 * and the run fails; only a row whose subject is a deliberate failure speaks through `expect`.
 */
let exit = 0;
const expect = (cond: boolean, msg: string): void => {
  if (cond) console.log("\u2713 " + msg);
  else {
    console.error("\u2717 " + msg);
    exit = 1;
  }
};

/** A call that fails the way `execp` fails a git that exited non-zero. */
const rejects = (message: string): RigRunner => () => Promise.reject(new Error(message));
/** A call that answers at once. */
const settles = (stdout: string): RigRunner => async () => ({ stdout });
/**
 * A call that does not answer until its own bound has passed — the shape of a git the wall clock
 * took down. It settles only once the bound has demonstrably expired, which is what makes the row
 * honest: the wrapper judges a call that had not completed by the time its bound fired, and the
 * file is not left hanging.
 */
const outlivesItsBound = (graceMs: number): RigRunner =>
  (argv, bound) =>
    new Promise<{ stdout: string }>((_resolve, reject) => {
      setTimeout(
        () => reject(new Error(`command timed out after ${String(bound)}ms: git ${argv.join(" ")}`)),
        Math.max(bound, 1) + graceMs,
      );
    });
/** A call that answers only after its bound had already fired. */
const answersLate = (graceMs: number): RigRunner =>
  (_argv, bound) =>
    new Promise<{ stdout: string }>((resolve) => {
      setTimeout(() => resolve({ stdout: "late\n" }), Math.max(bound, 1) + graceMs);
    });

/** A real repository, so the green rows describe the rig's own path over real git. */
function scratchRepo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "hygiene-rig-"));
  const env = gitTestEnv();
  const run = (args: string[]): void => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.trim()}`);
  };
  run(["init", "-q", "-b", "main"]);
  run(["config", "user.email", "t@example.invalid"]);
  run(["config", "user.name", "t"]);
  writeFileSync(path.join(dir, "a.txt"), "hello\n", "utf8");
  run(["add", "-A"]);
  run(["commit", "-q", "-m", "chore: the tree the rig's calls walk"]);
  return dir;
}

/** What one call recorded, read off the recorder's own output rather than trusted from it. */
async function rowsOf(
  call: readonly string[],
  cwd: string,
  bound: number,
  run: RigRunner,
): Promise<{ returned: string; rows: string[] }> {
  const rows: string[] = [];
  const log = console.log;
  const err = console.error;
  const keep = (...a: unknown[]) => {
    rows.push(a.map(String).join(" "));
  };
  console.log = keep as typeof console.log;
  console.error = keep as typeof console.error;
  const returned = await rigGitCall(call, cwd, bound, run);
  console.log = log;
  console.error = err;
  return { returned, rows };
}

const repo = scratchRepo();
const rowsBefore = assertCount();

// ── 1. A call that completes: a green row, and git's own stdout back.
{
  const head = await rigGitCall(["rev-parse", "--abbrev-ref", "HEAD"], repo, 5_000, settles("main\n"));
  assert(head === "main", `a completed call returns git's stdout (${JSON.stringify(head)})`);
  const sha = await rigGitCall(["rev-parse", "HEAD"], repo, 5_000, settles(`${"0".repeat(40)}\n`));
  assert(
    sha.length === 40,
    `and only git's trailing newline is removed — a sha keeps its 40 chars (${String(sha.length)})`,
  );
  const real = await rigGitCall(["rev-parse", "--abbrev-ref", "HEAD"], repo);
  assert(
    real === "main",
    `and the DEFAULT runner is real git under the rig's own bound (${JSON.stringify(real)})`,
  );
  expect(exit === 0, `a run whose calls all completed had reddened nothing (${String(exit)})`);
}

// ── 2. A call that REJECTS: one failure row naming call, bound, directory and reason; the call
// comes back as nothing; and the rows after it still run.
{
  const bound = 4_321;
  const call = ["reset", "--hard", "deadbeef"];
  const why = `Command failed: git ${call.join(" ")}`;
  const { returned, rows } = await rowsOf(call, repo, bound, rejects(why));
  const row = rows.find((l) => l.startsWith("✗")) ?? "";
  expect(
    returned === "",
    `a rejected call returns nothing rather than rejecting (${JSON.stringify(returned)})`,
  );
  expect(
    rows.length === 1 && row.startsWith("✗"),
    `exactly one failure row was recorded (${JSON.stringify(rows)})`,
  );
  expect(row.includes(`rig git ${call.join(" ")}`), `the failure NAMES the call (${row.slice(0, 170)})`);
  expect(row.includes(`within ${String(bound)} ms`), `and NAMES the bound it broke (${row.slice(0, 170)})`);
  expect(row.includes(repo), `and NAMES the directory whose call died (${row.slice(0, 170)})`);
  expect(row.includes(why), `and NAMES the reason it did not complete (${row.slice(0, 170)})`);
  // The wrapper records through the recorder every suite in this directory uses, which is what
  // puts the row in the run's own output rather than in a stack trace nobody parses.
  expect(
    rows.every((l) => l.startsWith("✓") || l.startsWith("✗")),
    `and it printed as a recorder row, not an unhandled throw (${JSON.stringify(rows.map((l) => l.slice(0, 14)))})`,
  );
  assert(true, "the suite reached the row AFTER a rejected scaffolding call");
}

// ── 3. A call past its bound that leaves no rejection at all — the killed-git shape — is judged
// the same way, and the run goes on.
{
  const { returned, rows } = await rowsOf(["clean", "-qfd"], repo, 4, outlivesItsBound(20));
  const row = rows.find((l) => l.startsWith("✗")) ?? "";
  expect(
    returned === "" && rows.length === 1 && row.startsWith("✗"),
    `a call past its bound is one recorded failure row, not a hang and not an escape (${JSON.stringify(rows)})`,
  );
  expect(
    row.includes("git clean -qfd") && row.includes("within 4 ms"),
    `naming the call and the bound (${row.slice(0, 170)})`,
  );
  const late = await rigGitCall(["status", "--porcelain"], repo, 3, answersLate(15));
  assert(
    late === "late",
    `and a call that answered only after its bound is judged by the bound, not by what eventually arrived (${JSON.stringify(late)})`,
  );
  assert(true, "the suite reached the row AFTER a call that never settled");
}

// ── 4. The bound is the rig's OWN, and the rig routes its real teardown through the wrapper.
{
  assert(
    RIG_GIT_TIMEOUT_MS > 10_000,
    `the rig's scaffolding bound is a fixture budget, not the scan's 10 s (${String(RIG_GIT_TIMEOUT_MS)})`,
  );
  const rig = readFileSync(path.join(import.meta.dirname, "lib", "hygiene-range-rig.ts"), "utf8");
  const own = readFileSync(path.join(import.meta.dirname, "lib", "hygiene-rig-git.ts"), "utf8");

  assert(
    !rig.includes("PUSH_SCAN_TIMEOUT_MS"),
    "the rig no longer imports the production scan bound for its own calls",
  );
  // The rig's transport is defined once, in this module; the suite-level `transport` the other
  // suites compose around is the same function re-exported, so a defaulted bound in here would
  // re-base the scan reads those rows measure.
  const cited = own
    .split("\n")
    .filter((l) => l.includes("PUSH_SCAN_TIMEOUT_MS"))
    .filter((l) => !/production|borrow|scan read|scan's|the bound the scan rows/.test(l));
  assert(
    cited.length === 0,
    `and the module that owns the rig's bound cites the scan's only where it refuses it (${JSON.stringify(cited)})`,
  );
  assert(
    /timeout: opts\?\.timeout,/.test(own),
    "and the rig's transport hands the CALLER's bound through rather than defaulting one",
  );
  assert(
    !/timeout: opts\?\.timeout \?\?/.test(own),
    "and never puts the rig's budget where the caller's was (a defaulted bound silently re-bases the scan rows)",
  );

  // The rig's scaffolding calls, held to the wrapper by the calls they actually make: each pair
  // below is the rigGit call that must be there and the plain-git call that must not. A row
  // reddens when the rig routes that step back through the rejecting `git`, which is the change
  // that let a killed cleanup take the whole suite down.
  for (const [label, wrapped, bare] of [
    ["reset()'s hard reset", 'rigGit(repo, "reset"', 'git("reset"'],
    ["reset()'s clean", 'rigGit(repo, "clean"', 'git("clean"'],
    ["the remote-tracking ref updates", 'rigGit(repo, "update-ref"', 'git("update-ref"'],
    ["the seed commit", 'rigGit(repo, "commit", "-q", "-m", "chore: seed', 'git("commit", "-q", "-m", "chore: seed'],
    ["the seed's own sha read", 'rigGit(repo, "rev-parse", "HEAD")', '(await git("rev-parse", "HEAD")).trim()'],
    ["the branch listing that drives teardown", 'rigGit(repo, "branch", "--list"', 'git("branch", "--list"'],
    ["the tag listing that drives teardown", 'rigGit(repo, "tag", "--list"', 'git("tag", "--list"'],
    ["the bulk revert", 'rigGit(repo, "revert"', 'git("revert"'],
  ] as const) {
    assert(rig.includes(wrapped), `${label} goes through the named wrapper`);
    assert(!rig.includes(bare), `and ${label} is not routed back through the rejecting plain git`);
  }
  assert(
    /git\("branch", "-D", name\)\.catch\(\(\) => \{\}\)/.test(rig) &&
      /git\("tag", "-d", tag\)\.catch\(\(\) => \{\}\)/.test(rig),
    "while the branch/tag deletes of possibly-absent refs keep their intentional swallow",
  );
}

// ── 5. Every row ran — both counters' worth. A suite that died half way through would print a
// shorter tally, and "short because the process ended" must not be reportable as "short because
// there was nothing to say".
{
  const judged = assertCount() - rowsBefore + exit;
  assert(judged >= 20, `every row ran — ${String(judged)} rows judged, none lost to an early exit`);
}

process.exit(exit); /* the verdict of every row above */
