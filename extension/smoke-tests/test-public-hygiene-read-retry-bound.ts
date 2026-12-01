/**
 * test-public-hygiene-read-retry-bound.ts — the bound a retried read is handed.
 *
 * `retryBoundFor` exists to make the doubled per-read bound smaller than the
 * guard's outer scan clock. Two facts make it more than a division:
 *
 *   - **node reads `timeout: 0` as NO timeout.** A bound that floored to zero is not
 *     a short second read, it is an UNBOUNDED one — the opposite of what the number
 *     is for. So the floor is 1 ms.
 *   - **`0` then means "do not retry".** A caller whose per-read bound cannot afford
 *     a second read at all (below 2 ms) gets `0`, and `readCommitOidOnceMore` asks
 *     git nothing more.
 *
 * The pre-fix shape (`Math.floor(timeoutMs / 2)`) is restated here as `preFixBound`
 * and asserted red on its own: it returned 0 for a 1 ms bound, which the executor
 * would have read as "no bound".
 */
import { readCommitOidOnceMore, retryBoundFor } from "../src/public-hygiene-read-retry.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const OID40 = "b".repeat(40);
const argvOf = (ref: string): string[] => ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`];
const lineOf = (ref: string): string => `git ${argvOf(ref).join(" ")}`;
const HEX = (s: string): boolean => /^[0-9a-f]{40,64}$/.test(s);
const OPTS = { accept: HEX, timeoutMs: 8_000, maxBuffer: 4096, peel: "commit", quiet: true } as const;

/** Node's own non-`killGroup` exec-timeout rejection (see the sibling suite). */
const wallClockKill = (): Error & { code: null; killed: true; signal: string; stderr: string } =>
  Object.assign(new Error("Command failed: git rev-parse"), {
    code: null,
    killed: true,
    signal: "SIGTERM",
    stderr: "",
  });

type Call = { line: string; timeout: number | undefined };

function scripted(routes: Array<{ line: string; answer: { stdout: string } | { error: unknown } }>): {
  exec: (cmd: string, o?: { argv?: string[]; cwd?: string; timeout?: number }) => Promise<{ stdout: string }>;
  calls: Call[];
} {
  const calls: Call[] = [];
  const at = new Map<string, number>();
  const exec = async (
    cmd: string,
    o?: { argv?: string[]; cwd?: string; timeout?: number },
  ): Promise<{ stdout: string }> => {
    const line = [cmd, ...(o?.argv ?? [])].join(" ");
    calls.push({ line, timeout: o?.timeout });
    const n = at.get(line) ?? 0;
    const route = routes.filter((r) => r.line === line)[n];
    if (route === undefined) throw new Error(`unscripted call: ${line} (call ${String(n + 1)})`);
    at.set(line, n + 1);
    if ("error" in route.answer) throw route.answer.error;
    return route.answer;
  };
  return { exec, calls };
}

/**
 * What the function used to be, kept only so the row below can name what it replaces.
 * `Math.floor(timeoutMs / 2)` with no floor handed node a `0`, and node reads a
 * `0` timeout as NO timeout at all.
 */
const preFixBound = (timeoutMs: number): number => Math.floor(timeoutMs / 2);

assert(
  preFixBound(1) === 0,
  "pre-fix: a 1 ms bound floored to 0, which node reads as NO timeout",
);
assert(
  retryBoundFor(1) === 0,
  "a 1 ms bound still answers 0, and 0 now MEANS do not retry rather than do not bound",
);
assert(
  retryBoundFor(2) === 1 && retryBoundFor(3) === 1,
  "a bound that affords only a millisecond gets a millisecond, never zero",
);
assert(
  retryBoundFor(0) === 0 && retryBoundFor(8_000) === 4_000 && retryBoundFor(10_001) === 5_000,
  "and the ordinary bounds are half the caller's, floored",
);

// ── The outer budget decides whether a second read is asked at all.
//
// `budgetMs` is the wall clock the whole scan still has. A retry is asked only when
// it leaves one full per-read bound; a second read that cannot finish inside the
// scan spends the rest of the clock and the guard's generic outer sentence replaces
// the specific cause the retry exists to print.
{
  const { exec, calls } = scripted([
    { line: lineOf("feature/b"), answer: { error: wallClockKill() } },
    { line: lineOf("feature/b"), answer: { error: wallClockKill() } },
  ]);
  const read = await readCommitOidOnceMore(exec, "/repo", "feature/b", {
    ...OPTS,
    budgetMs: OPTS.timeoutMs - 1,
  });
  assert(
    calls.length === 1,
    `an exhausted outer budget makes NO second git call (${String(calls.length)})`,
  );
  assert(
    !read.ok && read.retriedAfterTimeout === true,
    "and the read still carries the timeout as its cause, so the refusal never blames the ref",
  );
}
{
  const { exec, calls } = scripted([
    { line: lineOf("feature/c"), answer: { error: wallClockKill() } },
    { line: lineOf("feature/c"), answer: { stdout: `${OID40}\n` } },
  ]);
  const read = await readCommitOidOnceMore(exec, "/repo", "feature/c", {
    ...OPTS,
    budgetMs: OPTS.timeoutMs,
  });
  assert(
    calls.length === 2 && read.ok,
    `a budget leaving one full per-read bound asks twice (${String(calls.length)})`,
  );
  assert(
    calls[1]?.timeout === 4_000,
    `and the retry carried the floored half-bound (${String(calls[1]?.timeout)})`,
  );
}

process.exit(exit);
