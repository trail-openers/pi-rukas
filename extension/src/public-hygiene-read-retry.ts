/**
 * public-hygiene-read-retry — one more chance for a push-source read the WALL
 * CLOCK killed (#2762).
 *
 * The push scan turns each refspec source into a commit with
 * `git rev-parse --verify --quiet <src>^{commit}` (`git-oid-read.ts`). On a loaded
 * host that read is occasionally SIGKILLed by its own bound in milliseconds of
 * real work, and the resolver dropped the rejection: a killed read and a branch
 * that does not exist printed the SAME sentence, so the operator was told to fix a
 * refspec that was fine and the same push went through on the next try. The retry
 * is what the next try was doing by hand.
 *
 * ## Only the wall clock gets asked twice
 *
 * `killed` alone is not the predicate. `exec.ts` stamps a `maxBuffer` overflow with
 * `killed: true` and `signal: "SIGKILL"` too (its `groupKillError`, and
 * `isTimedOutKill` exists in this repo for exactly that distinction), so a retry
 * keyed on `killed` would re-issue a read that printed too much, at the same
 * `PUSH_SCAN_MAX_BUFFER`, and re-overflow it. So is a bare "no exit code" test on
 * its own: node reports an ENOENT spawn failure that way, and a git that cannot be
 * spawned fails identically twice. What separates a wall-clock kill from both is
 * that the process ran at all and was then ended — `timedOutKill` where the
 * executor stamps it, `killed` with no code and no `overflow` where it does not.
 *
 * ## The doubled bound is arithmetic, not a knob
 *
 * The guard wraps the whole scan in `boundedScan(PUSH_SCAN_TIMEOUT_MS * 4)`
 * (`public-hygiene-bounds.ts`). The read already sits behind that, so a second
 * `timeout` cannot make the hook run longer than it already may: it only decides
 * WHICH refusal the operator reads. Given the whole per-read bound twice, a slow
 * git that finally answers at 15 s spends the rest of the scan's budget answering
 * it and the generic outer sentence — "the outgoing range could not be read within
 * the scan's time limit" — replaces the specific cause. So each attempt is given
 * `Math.floor(timeout / 2)` (two attempts plus every other read in the scan stay
 * inside four bounds), and the bound a retry actually carried is what the tests
 * assert on, never elapsed wall clock.
 *
 * ## What never gets retried
 *
 * Under `--quiet` a ref that is simply not there in a readable clone exits 1 with
 * an EMPTY stderr, which is `verdictOf`'s absent arm. Retrying that would ask git
 * twice for every typo'd branch, so it does not happen: an exit code is git
 * ANSWERING, and a read that answered is never issued again. Same for a rejection
 * that carries no exit information at all — `readCommitOid` re-throws one so an
 * executor handed an argv nobody scripted fails loudly, and swallowing that
 * re-throw would turn an argv-shape drift into a verdict.
 *
 * ## The cause the retry did not clear
 *
 * {@link describeTimeout} is the sentence for a read whose retry was killed too.
 * The standing sentence still opens the refusal around it — every refusal of this
 * read has always opened with it, and the tests that match on it stay green — and
 * the clause after it names the cause and tells the operator to retry, which is
 * what a timeout deserves and a missing ref does not. Git's own wording is judged
 * against the operator's entries and the built-in generic tier RAW first, and only
 * the fragment that survives judging is run through `redactSecrets` — the order is
 * the rule, because redaction replaces a credential with a marker, so a denylist
 * term sitting inside the credential would otherwise be tested against text that no
 * longer holds it while the un-redacted bytes still printed. A fragment either
 * judge withholds prints no fragment at all.
 */

import { readCommitOid } from "./git-oid-read.ts";
import type { OidExec, OidRead, OidReadOptions } from "./git-oid-read.ts";
import { genericCategoryOf, matchDenylist } from "./public-denylist.ts";
import type { DenylistRead } from "./public-denylist.ts";
import { WITHHELD_NAME } from "./public-hygiene-push-source.ts";
import { redactSecrets } from "./secret-patterns.ts";

/** What git answered to a read that ran and did not resolve the ref. */
type FailedGit = Exclude<OidRead, { ok: true }>["git"];

/** The executor's own fields on a rejected read, read the way `exec.ts` stamps them. */
type KillShape = {
  code?: unknown;
  signal?: unknown;
  killed?: unknown;
  timedOutKill?: unknown;
  overflow?: unknown;
};

/** The numeric exit git's own answer, or `null` when the rejection carried none. */
function codeOf(e: KillShape): number | null {
  return typeof e.code === "number" ? e.code : null;
}

/**
 * Would asking git again plausibly answer? True for one read the WALL CLOCK ended
 * and false for everything git itself answered or the harness ended for another
 * reason — so the test is the executor's OWN rejection (`OidRead.cause`), which is
 * where these fields live; `OidGitAnswer` mirrors them for a caller with no
 * question about the cause.
 *
 * The two executor paths stamp a wall-clock kill differently and both must read as
 * one fact, and the ONE place that fact is decided is the last line of this
 * function — `public-hygiene-push-source.ts`'s `verdictOf` tests the same two
 * fields (`killed === true` or a `signal` that is neither null nor undefined) to
 * call a read "not git answering", so a rejection that names a signal and no
 * `killed` is a kill to the classifier and, keyed on `killed` alone, not a kill
 * here: it would be classified as killed, never retried, and refused as a timeout
 * that was never asked twice. A kill is therefore **`killed === true` OR a signal
 * is present**, and in both cases the read must carry **no numeric exit code** —
 * git's own exit alongside a signal is somebody else's kill, not this read's clock.
 *
 * What each path carries: `execp`'s non-`killGroup` path — the one the push scan
 * takes, since nothing in `public-hygiene-*.ts` sets `killGroup` — is
 * `promisify(execFile)`, and node's own timeout ends the direct child with
 * **`killed: true, signal: "SIGTERM"` and code `null`**; the `killGroup` path
 * SIGKILLs the group and stamps **`timedOutKill: true, signal: "SIGKILL"` and code
 * `null`** itself (`exec.ts`'s `groupKillError`). `timedOutKill` is the honest
 * field where it exists; where it does not, a kill with no exit code is node's own
 * timeout.
 *
 * A `code` that is a STRING is not a wall-clock kill either, and that is a separate
 * arm from the `overflow` marker: node reports an output overflow as
 * `ERR_CHILD_PROCESS_STDIO_MAXBUFFER` and a git that cannot be spawned as `ENOENT`,
 * both with a string `code` and neither of them a bound that expired. The `overflow`
 * field is stamped only on the group path the push scan does not take, so a
 * predicate that keyed on the marker alone would call node's own overflow a timeout
 * and re-ask a chatty read for a second bound's worth of output it cannot get.
 */
export function isExecTimeout(e: unknown): boolean {
  if (e === null || typeof e !== "object") return false;
  const k = e as KillShape;
  if (k.timedOutKill !== undefined) return k.timedOutKill === true;
  if (k.overflow !== undefined) return false;
  if (typeof k.code === "string") return false;
  const killed = k.killed === true || (k.signal !== null && k.signal !== undefined);
  return killed && codeOf(k) === null;
}

/**
 * The wall clock ONE attempt of a retried read runs under. See the module header.
 *
 * Floored at 1 ms, because node reads `timeout: 0` as NO timeout at all: an
 * unbounded retry is the opposite of what a bound is for, and it is what a caller
 * with a degenerate bound would otherwise hand the executor. A caller whose bound
 * leaves no room for a second read at all (below 2 ms) gets `0` back and must not
 * retry — see {@link readCommitOidOnceMore}.
 */
export function retryBoundFor(timeoutMs: number): number {
  if (timeoutMs < 2) return 0;
  return Math.max(1, Math.floor(timeoutMs / 2));
}

/** `readCommitOid`'s verdict for a read that never ran (a ref beginning with `-`). */
function neverRan(read: Exclude<OidRead, { ok: true }>): boolean {
  return read.kind === "refused" || read.git === undefined;
}

/** One attempt's answer: the read git gave, or the rejection it threw. */
type Attempt = { read: OidRead } | { thrown: unknown };

/** {@link readCommitOidOnceMore}'s answer, plus the one fact the read shape lost. */
export type OnceMoreRead = OidRead & {
  /**
   * True when THIS read is the second attempt: the first was killed by its own
   * bound, so the read was asked twice. Carried as data rather than inferred from
   * the returned read, because the second attempt answers with git's own exit —
   * `128`, `1`, anything — and an exit code says nothing about the kill that came
   * before it. Without it, a first attempt the wall clock ended followed by a
   * second that exited 128 prints "git could not be asked", which sends the
   * operator to their git for a host that was merely loaded, when the truth is a
   * read that timed out once and then answered badly.
   */
  retriedAfterTimeout?: boolean;
};

/**
 * `readCommitOid`, retried ONCE when the first read was killed by its own bound.
 *
 * The two reads are asked with the same options object except the bound, so the
 * argv is byte-identical across the pair — `--quiet` and the peel suffix are
 * load-bearing for the callers that read argv slots back (see
 * `public-hygiene-refspecs.ts`), and a retry that drifted either would resolve one
 * question and report on another. Exactly two calls are recorded when both attempts
 * are killed, which is what the tests assert on rather than on a verdict.
 *
 * When the first attempt was killed and the second answered with a code, the
 * second answer is returned: it is git's own answer, and an absent ref has to read
 * as absent even when the read before it timed out. It comes back marked
 * {@link OnceMoreRead.retriedAfterTimeout} so the sentence can still name the kill.
 *
 * The caller's `budgetMs` is the wall clock the WHOLE scan still has, and a retry
 * is asked only when it leaves one full per-read bound (`timeoutMs`) ahead of the
 * pair. A second read that cannot finish inside the scan is worse than no second
 * read: it burns the rest of the budget and the guard's generic outer sentence
 * replaces the specific cause the retry exists to print. So the retry is refused
 * outright when the budget is short, and the first read's timeout sentence is what
 * the operator gets, with no second git call at all. `budgetMs` is optional because
 * a caller with no outer clock has nothing to say, and gets the plain half-bound
 * retry.
 */
export async function readCommitOidOnceMore(
  exec: OidExec,
  cwd: string,
  ref: string,
  opts: OidReadOptions & { budgetMs?: number },
): Promise<OnceMoreRead> {
  const first = await attempt(exec, cwd, ref, opts);
  if ("read" in first) {
    const read = first.read;
    if (read.ok || neverRan(read) || !isExecTimeout(read.cause)) return read;
  } else {
    // The executor re-threw: no process answered, so there is no read to repeat and
    // no verdict to report. Propagating is what catches an argv nobody scripted.
    throw first.thrown;
  }
  const bound = retryBoundFor(opts.timeoutMs);
  const hasRoom =
    bound > 0 && (opts.budgetMs === undefined || opts.budgetMs >= opts.timeoutMs);
  if (!hasRoom) {
    // No second read, but the cause the first read already proved: its clock ended
    // it. Marked as the timed-out read it is, so the refusal says "timed out, retry"
    // rather than anything about the ref.
    return { ...first.read, retriedAfterTimeout: true };
  }
  const second = await attempt(exec, cwd, ref, { ...opts, timeoutMs: bound });
  if ("read" in second) return { ...second.read, retriedAfterTimeout: true };
  throw second.thrown;
}

/**
 * One attempt, with the rejection kept rather than lost.
 *
 * `readCommitOid` re-throws an executor rejection that carries no exit information
 * at all; swallowing that here would turn the argv-drift detector into a verdict,
 * so the throw is returned as data and the caller propagates it.
 */
async function attempt(
  exec: OidExec,
  cwd: string,
  ref: string,
  opts: OidReadOptions,
): Promise<Attempt> {
  try {
    return { read: await readCommitOid(exec, cwd, ref, opts) };
  } catch (err) {
    return { thrown: err };
  }
}

/**
 * The clause for a source read the retry could not clear: the cause is the time
 * bound, not the ref.
 *
 * `git` is what the last attempt carried and `problem` its own sentence, which is
 * what says anything at all on the arm where the killed process printed no stderr.
 * With no entries file the built-in generic tier alone decides whether the
 * fragment prints — `judge`'s rule, stated in its own module.
 */
export function describeTimeout(
  problem: string,
  git: FailedGit,
  denylist?: DenylistRead,
): string {
  const raw = (git?.stderr.trim() === "" ? problem : (git?.stderr ?? "")).trim();
  // The fallback arm IS `problem`, which `git-oid-read.ts` builds from the argv git
  // was handed and node builds the same way for a killed process: it carries the REF
  // being read, and a ref is agent-authored text that can itself BE the private term.
  // So it is judged on the caller's `denylist` through the one carry path below — a
  // denylisted term inside the ref name prints the withheld phrase here too, exactly
  // as it does for git's own stderr.
  const carried = carryFragment(raw, denylist);
  // `WITHHELD_NAME` is a clause about a fragment that EXISTS and was withheld. When
  // there was no fragment at all (empty argv, empty stderr) printing it would tell
  // the operator their ref was withheld when nothing was ever there to withhold.
  const fragment = carried === "" ? "" : ` (${carried})`;
  return `git was asked and its read timed out${fragment}; retry the push`;
}

/** The one printable fragment of a timed-out read, or nothing when it cannot print. */
function carryFragment(fragment: string, denylist: DenylistRead | undefined): string {
  const collapsed = fragment.replace(/\s+/g, " ").trim();
  if (collapsed === "") return "";
  const deny = denylist ?? { state: "absent" };
  if (deny.state === "unreadable") return WITHHELD_NAME;
  // The tier rule is `publicTextProblem`'s and `judge`'s: the OPERATOR'S ENTRIES
  // are consulted only when there is a list to consult, and the built-in generic
  // tier is consulted REGARDLESS of state — it needs no file, so the presence of
  // one is no reason to skip it. An `ok` list that skipped the generic tier would
  // print a home path for the operators who configured a denylist, which is
  // backwards.
  //
  // Judged RAW, then redacted — see the module header for why nothing else is the
  // right order.
  if (deny.state === "ok" && matchDenylist(deny.entries, collapsed) !== undefined) {
    return WITHHELD_NAME;
  }
  if (genericCategoryOf(collapsed)) return WITHHELD_NAME;
  return redactSecrets(collapsed).text.slice(0, 120);
}
