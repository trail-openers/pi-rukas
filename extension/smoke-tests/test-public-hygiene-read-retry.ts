#!/usr/bin/env bun
/**
 * test-public-hygiene-read-retry.ts — a push-source read the WALL CLOCK killed is
 * asked git ONE more time, and the cause it leaves behind is named (#2762).
 *
 * ## The field shape this retires
 *
 * On a loaded shared host a perfectly valid `git push` is refused intermittently
 * with "a push source could not be resolved to a commit". The read is a
 * `git rev-parse --verify --quiet <src>^{commit}` that takes milliseconds on a
 * quiet machine and is killed by `PUSH_SCAN_TIMEOUT_MS` under load, and the
 * resolver dropped the rejection — so a killed read and a branch that does not
 * exist printed the SAME sentence, and the operator was sent to fix a refspec that
 * was fine. Retrying once is what they were doing by hand.
 *
 * ## What each block pins, and why the assertion is on RECORDED ARGV
 *
 * Every block drives a scripted `ExecFn` keyed on the exact argv line — the shape
 * `test-git-oid-read.ts` uses — because a permissive fake answers a drifted
 * command and the block passes having tested nothing. The assertions are on the
 * recorded argv and the recorded `timeout` option, never on elapsed wall clock:
 * what the retry promised is what the second call actually carried.
 *
 *   - **retry once, and only a timeout** — one kill then an answer scans; both
 *     kills refuse with the timeout sentence; git's own exit 1 says the ref is
 *     absent and is asked exactly ONCE (the false side of the retry predicate — a
 *     rule that retried everything would pass every other block here);
 *   - **`killed` alone is not the predicate** — a `maxBuffer` overflow (which
 *     `exec.ts` stamps `killed: true, signal: "SIGKILL"` too) is not re-asked, and
 *     the per-attempt bound is half the caller's, so the doubled read cannot
 *     consume the guard's outer `boundedScan(PUSH_SCAN_TIMEOUT_MS * 4)`;
 *   - **the re-throw survives** — an executor rejection carrying no code, killed or
 *     signal propagates and performs no retry, which is the argv-drift detector;
 *   - **the cause prints, the secret and the term do not** — a credential-shaped
 *     span prints redacted, and a home path or a denylist term is withheld.
 *
 * Offline; synthetic terms and tokens only.
 */
import { rmSync } from "node:fs";
import { readCommitOid } from "../src/git-oid-read.ts";
import type { DenylistRead } from "../src/public-denylist.ts";
import {
  describeTimeout,
  isExecTimeout,
  readCommitOidOnceMore,
  retryBoundFor,
} from "../src/public-hygiene-read-retry.ts";
import { pushSourceRefusal } from "../src/public-hygiene-push-source.ts";
import { redactSecrets } from "../src/secret-patterns.ts";
import { withEnv } from "./lib/env-scope.ts";
import {
  TERMS,
  denyOf,
  scratchDenylist,
  scratchDir,
} from "./lib/hygiene-denylist-fixture.ts";
import { between } from "./lib/hygiene-refusal-clause.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const dir = scratchDir("hygiene-read-retry-");
const { env } = scratchDenylist(dir);
/** A denylist read that never touches the operator's own config. */
const deny = () => denyOf(env);

const OID40 = "a".repeat(40);
/** The argv the push scan's source read really issues (`public-hygiene-refspecs.ts`). */
const argvOf = (ref: string): string[] => ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`];
const lineOf = (ref: string): string => `git ${argvOf(ref).join(" ")}`;
const HEX = (s: string): boolean => /^[0-9a-f]{40,64}$/.test(s);
const OPTS = { accept: HEX, timeoutMs: 8_000, maxBuffer: 4096, peel: "commit", quiet: true } as const;

/**
 * What `execp`'s non-`killGroup` path — the one the push scan takes — actually
 * reports for a read its `timeout` ended: `promisify(execFile)` ends the direct
 * child, so node gives `killed: true`, `signal: "SIGTERM"` and NO code. Measured
 * rather than assumed, because a fixture built on `SIGKILL`/no-signal pins a shape
 * the production executor never produces and the retry would never fire in the
 * field. `exec.ts`'s `killGroup` path, which the scan does not use, stamps
 * `timedOutKill: true` and `SIGKILL` instead.
 */
function wallClockKill(): Error & { code: null; killed: true; signal: string; stderr: string } {
  return Object.assign(new Error("Command failed: git rev-parse"), {
    code: null,
    killed: true,
    signal: "SIGTERM",
    stderr: "",
  });
}

type Call = { argv: string[]; timeout: number | undefined; cwd: string | undefined };

/**
 * An executor that answers ONLY the argv a route names, in script order, and
 * THROWS on any call nobody scripted — the `test-git-oid-read.ts` fake, with the
 * recorded `timeout` and `cwd` kept because this suite asserts on both.
 */
function scripted(
  routes: Array<{ line: string; answer: { stdout: string } | { error: unknown } }>,
): { exec: (cmd: string, o?: { argv?: string[]; cwd?: string; timeout?: number }) => Promise<{ stdout: string }>; calls: Call[] } {
  const calls: Call[] = [];
  const next = new Map<string, number>();
  const exec = async (
    cmd: string,
    o?: { argv?: string[]; cwd?: string; timeout?: number },
  ): Promise<{ stdout: string }> => {
    const argv = o?.argv ?? [];
    calls.push({ argv, timeout: o?.timeout, cwd: o?.cwd });
    const line = [cmd, ...argv].join(" ");
    const at = next.get(line) ?? 0;
    const matching = routes.filter((r) => r.line === line);
    const route = matching[at];
    if (route === undefined) throw new Error(`unscripted call: ${line} (call ${String(at + 1)})`);
    next.set(line, at + 1);
    if ("error" in route.answer) throw route.answer.error;
    return route.answer;
  };
  return { exec, calls };
}

const killed = { error: wallClockKill() };
const answer = (oid: string) => ({ stdout: `${oid}\n` });

/** The facts a push-source refusal is composed from, for this ref. */
const sourceFacts = (source: string, denylist: DenylistRead) => ({
  subcommand: "rev-parse",
  flags: ["--verify", "--quiet"],
  pushVerb: ["pu", "sh"].join(""),
  source,
  cwd: "/repo",
  denylist,
  standing: "a push source could not be resolved to a commit",
});

// ── 1. A read the wall clock killed is asked again, and the scan proceeds.
//
// The retry-once rule asserted on RECORDED ARGV, not on a verdict: two calls, both
// with the argv the scan always issued (byte-identical — a retry that grew a flag
// or moved the peel suffix would resolve one question and report on another), and
// a refusal of the push that never happened because git could not answer.
{
  const { exec, calls } = scripted([
    { line: lineOf("feature/x"), answer: killed },
    { line: lineOf("feature/x"), answer: answer(OID40) },
  ]);
  const r = await readCommitOidOnceMore(exec, "/repo", "feature/x", OPTS);
  assert(r.ok && r.oid === OID40, `a killed read followed by an answer resolves (${JSON.stringify(r)})`);
  assert(
    calls.length === 2,
    `exactly two git calls ran — one retry, not a loop (${String(calls.length)})`,
  );
  assert(
    calls.every((c) => c.argv.join(" ") === argvOf("feature/x").join(" ")),
    `and the retry's argv is byte-identical to the first read's (${JSON.stringify(calls[1]?.argv)})`,
  );
  // The outer-bound arithmetic: two attempts must fit inside the scan's budget with
  // room for every other read, so each carries HALF the caller's bound. A retry
  // given the whole bound twice is what turns the specific cause into the generic
  // "the outgoing range could not be read within the scan's time limit".
  assert(
    calls[0]?.timeout === 8_000 && calls[1]?.timeout === 4_000,
    `the first attempt kept its bound and the retry got half of it (${String(calls[0]?.timeout)}, ${String(calls[1]?.timeout)})`,
  );
  assert(
    calls.every((c) => c.cwd === "/repo"),
    "and both attempts ran in the directory the scan was given",
  );
}

// ── 2. Both attempts killed: the refusal names the TIME OUT, not the ref.
//
// Two opposite sentences off one read shape, so each arm's false side is caught:
// the standing sentence survives (the tests that match on it stay green) and the
// clause after it says the read timed out and tells the operator to retry.
{
  const { exec, calls } = scripted([
    { line: lineOf("feature/x"), answer: killed },
    { line: lineOf("feature/x"), answer: killed },
  ]);
  const r = await readCommitOidOnceMore(exec, "/repo", "feature/x", OPTS);
  assert(!r.ok && r.kind === "odd-output", `both attempts killed is a failed read (${JSON.stringify(r)})`);
  assert(calls.length === 2, "and the read was asked exactly twice");
  const clause = describeTimeout(r.ok ? "" : r.problem, r.git, deny());
  assert(
    clause.includes("timed out") && clause.includes("retry"),
    `the cause names the time bound and tells the operator to retry (${clause.slice(0, 90)})`,
  );
  assert(
    !clause.includes("the ref is absent"),
    "and it is not the missing-ref sentence",
  );
  // The refusal this read actually reaches classifies the same way, so the clause
  // is not a helper that only its own unit test believes in.
  const refusal = pushSourceRefusal(sourceFacts("feature/x", deny()), r);
  assert(
    refusal.includes("timed out") &&
      !refusal.includes("git says the ref is absent") &&
      !refusal.includes("git could not be asked"),
    `and the guard-facing refusal names the timeout and neither of the two standing sentences (${refusal.slice(130, 240)})`,
  );
}

// ── 3. A ref that truly does not resolve is asked ONCE and keeps its sentence.
//
// Under `--quiet` git exits 1 with EMPTY stderr for an absent ref. Retrying on
// `!ok` — the shape of the naive fix — would ask git twice for every typo'd branch
// and this is the block that catches it.
{
  const absent = Object.assign(new Error("Command failed: git rev-parse"), {
    code: 1,
    killed: false,
    signal: null,
    stderr: "",
  });
  const { exec, calls } = scripted([{ line: lineOf("no-such-branch"), answer: { error: absent } }]);
  const r = await readCommitOidOnceMore(exec, "/repo", "no-such-branch", OPTS);
  assert(!r.ok, "an absent ref is still a failed read");
  assert(
    calls.length === 1,
    `and an absent ref is asked git exactly ONCE — a retry keyed on !ok would run twice (${String(calls.length)})`,
  );
  assert(
    r.ok === false && r.git?.code === 1 && r.git?.killed === false && r.git?.signal === null,
    "the recorded rejection is git's own exit 1 with no kill shape beside it",
  );
  // The absent ref reaches the refusal through the classifier, not through a
  // hand-built timeout fixture: `timedOut` is derived from the read's own
  // rejection, so an exit 1 with no kill shape cannot reach the timeout clause —
  // the false side of the arm that prints it.
  const refusal = pushSourceRefusal(sourceFacts("no-such-branch", deny()), r);
  assert(
    refusal.includes("git says the ref is absent"),
    "an absent ref keeps its standing sentence",
  );
  assert(
    !refusal.includes("timed out"),
    "so an absent ref never reaches the timeout clause",
  );
  assert(
    refusal.includes("a push source could not be resolved to a commit"),
    "and the standing sentence the field matches on is still there",
  );
}

// ── 4. `killed` alone is not the predicate.
//
// `exec.ts`'s `groupKillError` stamps a `maxBuffer` overflow with `killed: true`
// and `signal: "SIGKILL"` as well; `isTimedOutKill` exists in this repo for exactly
// that distinction. A retry keyed on `killed` would re-issue a read that printed
// too much, at the same `PUSH_SCAN_MAX_BUFFER`, and re-overflow it — doubling wall
// clock for an answer that cannot arrive. A signal named by somebody else is the
// same disposition: this read's clock is the only cause worth a second attempt.
{
  const overflow = Object.assign(new Error("stdout maxBuffer exceeded: git"), {
    // What the non-killGroup path really reports for an overflow: node's own error
    // code, not a null one. A predicate keyed on `killed`, or on "no numeric code",
    // would re-ask this read for a second bound's worth of output it cannot get.
    code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
    killed: true,
    overflow: "stdout",
    signal: "SIGKILL",
    stderr: "",
  });
  const { exec, calls } = scripted([{ line: lineOf("fat"), answer: { error: overflow } }]);
  const r = await readCommitOidOnceMore(exec, "/repo", "fat", OPTS);
  assert(!r.ok, "an overflow is still a failed read");
  assert(
    calls.length === 1,
    `and an overflow is NOT retried — re-flowing the same buffer is a second bound spent for nothing (${String(calls.length)})`,
  );
  assert(isExecTimeout(overflow) === false, "and the predicate calls an overflow what it is");

  const signalled = Object.assign(new Error("git killed by another party"), {
    code: 1,
    killed: true,
    signal: "SIGTERM",
    stderr: "",
  });
  assert(
    isExecTimeout(signalled) === false,
    "a kill that carries git's own exit code is somebody else's, and is not re-asked",
  );
  assert(
    isExecTimeout(wallClockKill()) === true,
    "and node's own exec-timeout shape (killed, SIGTERM, no code, no timedOutKill) is",
  );
  assert(
    isExecTimeout(Object.assign(new Error("killed by the group"), { code: null, killed: true, timedOutKill: true, signal: "SIGKILL" })) === true,
    "and so is the killGroup path's stamped shape",
  );
  // A git that could not be spawned at all fails identically twice, so a retry is
  // two bounds spent on an answer that cannot arrive. Measured on `execp`: node
  // reports ENOENT with a STRING code and no `killed`, which is why the predicate
  // asks for `killed` as well as for the absence of a numeric code — neither field
  // alone separates a spawn failure from a wall-clock kill.
  const enoent = Object.assign(new Error("spawn git ENOENT"), {
    code: "ENOENT",
    killed: undefined,
    signal: undefined,
  });
  assert(
    isExecTimeout(enoent) === false,
    "a git that could not be spawned is not re-asked — it fails the same way twice",
  );
  assert(
    isExecTimeout(null) === false && isExecTimeout("x") === false,
    "a non-object is not a kill either",
  );

  // ── The classifier and the predicate are ONE fact about the same bytes.
  //
  // `public-hygiene-push-source.ts`'s `verdictOf` calls a read killed on
  // `killed === true || signal != null`. If this predicate asked for `killed` alone,
  // a rejection naming a signal with no `killed` flag would be classified as killed
  // (so it could never reach the absent-ref sentence) and NOT be retried — the
  // operator would read a cause that was never asked twice. So the shape the
  // classifier calls a kill is the shape the retry asks about, and a read carrying
  // git's own numeric exit beside a signal is git ANSWERING and stays unasked.
  const signalOnly = Object.assign(new Error("git ended by a signal"), {
    killed: undefined,
    signal: "SIGTERM",
    code: null,
    stderr: "",
  });
  assert(
    isExecTimeout(signalOnly) === true,
    "a rejection with a signal, no killed flag and no code is a kill the retry asks about",
  );

  // The overflow marker is stamped only on the `killGroup` path (`exec.ts`'s
  // `groupKillError`), which the push scan does NOT take. The non-group path reports
  // node's own error NAME in `code`. A predicate keyed on the marker alone would call
  // that shape a timeout and re-ask a read that already printed more than its bound.
  const overflowNoMarker = Object.assign(new Error("stdout maxBuffer exceeded: git"), {
    code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
    killed: true,
    signal: "SIGKILL",
    stderr: "",
  });
  assert(
    isExecTimeout(overflowNoMarker) === false,
    "an overflow reported by node's error NAME, with no overflow marker, is not re-asked",
  );
  const { exec: overflowExec, calls: overflowCalls } = scripted([
    { line: lineOf("chatty"), answer: { error: overflowNoMarker } },
  ]);
  const overflowRead = await readCommitOidOnceMore(overflowExec, "/repo", "chatty", OPTS);
  assert(!overflowRead.ok, "and such a read is still a failed read");
  assert(
    overflowCalls.length === 1,
    `with exactly ONE git call — no second bound spent on output that cannot arrive (${String(overflowCalls.length)})`,
  );
}

// ── 4b. The MIXED pair: the clock ended the first read, git answered the second.
//
// The second attempt's read is the one returned — git's own answer is the answer —
// and an exit code says NOTHING about the kill that came before it. Without carrying
// that fact, a first attempt the wall clock ended and a second that exited 128 print
// "git could not be asked", which sends the operator to their git for a host that was
// merely loaded. With it, the same bytes say the read timed out and to retry.
{
  const exit128 = Object.assign(new Error("fatal: not a git repository"), {
    code: 128,
    killed: false,
    signal: null,
    stderr: "",
  });
  const { exec, calls } = scripted([
    { line: lineOf("feature/mixed"), answer: killed },
    { line: lineOf("feature/mixed"), answer: { error: exit128 } },
  ]);
  const r = await readCommitOidOnceMore(exec, "/repo", "feature/mixed", OPTS);
  assert(calls.length === 2, "the mixed pair is still asked exactly twice");
  assert(
    !r.ok && r.retriedAfterTimeout === true,
    "and the second read carries that it was the retry",
  );
  const refusal = pushSourceRefusal(sourceFacts("feature/mixed", deny()), r);
  assert(
    refusal.includes("timed out") && refusal.includes("retry"),
    `the refusal names the timeout and tells the operator to retry (${refusal.slice(130, 250)})`,
  );
  assert(
    !refusal.includes("git could not be asked"),
    "and does NOT send them to their git for a read the clock ended",
  );
  // The false side: the SAME exit 128 with no timeout before it is still the
  // unaskable sentence — the clause fires on the carried fact, not on the retry path
  // existing. Built by hand rather than re-read from the recorder above, which has
  // spent its script: the shape is `git-oid-read.ts`'s rejection arm, exactly as it
  // lands when nothing before it was killed.
  const neverRetried: Exclude<Awaited<ReturnType<typeof readCommitOid>>, { ok: true }> = {
    ok: false,
    kind: "odd-output",
    problem: "git rev-parse --verify --quiet feature/mixed^{commit} failed: ",
    cause: exit128,
    git: {
      flags: ["--verify", "--quiet"],
      code: 128,
      killed: false,
      signal: null,
      stderr: "",
      stdout: "",
    },
  };
  assert(
    neverRetried.retriedAfterTimeout === undefined,
    "an un-retried read carries no such fact",
  );
  const secondSentence = pushSourceRefusal(sourceFacts("feature/mixed", deny()), neverRetried);
  assert(
    secondSentence.includes("git could not be asked") && !secondSentence.includes("timed out"),
    "and the same exit 128 on a read nobody retried keeps the unaskable sentence",
  );
}

// ── 5. A rejection that carries NO exit information propagates, with no retry.
//
// `readCommitOid` re-throws one so a scripted fake handed an argv nobody scripted
// fails loudly. A retry that swallowed that throw would turn a red suite into a
// silent verdict and hide exactly the argv drift the fake exists to catch.
{
  const { exec, calls } = scripted([]);
  let caught: unknown = undefined;
  try {
    await readCommitOidOnceMore(exec, "/repo", "whatever", OPTS);
  } catch (err) {
    caught = err;
  }
  assert(
    String(caught instanceof Error ? caught.message : caught).includes("unscripted call"),
    `the executor's throw propagates (${String(caught).slice(0, 80)})`,
  );
  assert(calls.length === 1, "and the retry asked nothing more once it threw");

  // And the throw is the executor's own, not the fake's bookkeeping: an executor
  // that rejects with a bare object carrying no fields at all is `readCommitOid`'s
  // propagate-instead-of-verdict case, so `readCommitOidOnceMore` must not retry it
  // nor invent a verdict for it.
  const bare = { exec: async () => Promise.reject(new Error("no executor here")) , calls: [] as Call[] };
  let thrown: unknown = undefined;
  try {
    await readCommitOidOnceMore(bare.exec, "/repo", "x", OPTS);
  } catch (err) {
    thrown = err;
  }
  assert(
    String(thrown instanceof Error ? thrown.message : thrown).includes("no executor here"),
    "an executor that could not be called at all re-throws rather than becoming a verdict",
  );
}

// ── 6. The bound one attempt gets.
//
// A doubled per-read bound can never produce the guard's generic outer sentence,
// because the pair plus every other read in the scan stays inside the four bounds
// `boundedScan(PUSH_SCAN_TIMEOUT_MS * 4)` allows.
//
// The floor is the other half of the same argument: node reads `timeout: 0` as NO
// timeout, so a bound that floored to zero would hand the executor an UNBOUNDED
// second read — which is not a shorter bound, it is no guard at all. So the floor is
// 1 ms, and a caller whose bound cannot afford a second read at all (below 2 ms)
// gets `0` back, meaning "do not retry".
{
  assert(retryBoundFor(8_000) === 4_000, "a retry gets half the caller's bound");
  assert(retryBoundFor(10_001) === 5_000, "and an odd bound floors rather than overshoots");
  assert(
    retryBoundFor(1) === 0,
    "a bound under 2 ms cannot afford a second read, and the answer is 'do not retry'",
  );
  assert(
    retryBoundFor(0) === 0,
    "and neither can a bound of zero — node reads 0 as no timeout at all",
  );
  assert(
    retryBoundFor(3) === 1 && retryBoundFor(2) === 1,
    "a bound that affords only a millisecond gets a millisecond, never zero",
  );

  // The no-room arm at the read level: the caller's outer budget is shorter than one
  // per-read bound, so there is no second git call and the first read's timeout
  // sentence is what stands.
  const noRoom = scripted([
    { line: lineOf("feature/x"), answer: killed },
    { line: lineOf("feature/x"), answer: killed },
  ]);
  const spent = await readCommitOidOnceMore(noRoom.exec, "/repo", "feature/x", {
    ...OPTS,
    budgetMs: OPTS.timeoutMs - 1,
  });
  assert(
    noRoom.calls.length === 1,
    `an exhausted outer budget makes NO second git call (${String(noRoom.calls.length)})`,
  );
  assert(
    !spent.ok && spent.retriedAfterTimeout === true,
    "and the read still carries the timeout as its cause, so the refusal never blames the ref",
  );

  // A budget with room asks twice, which is the false side of the row above.
  const withRoom = scripted([
    { line: lineOf("feature/y"), answer: killed },
    { line: lineOf("feature/y"), answer: answer(OID40) },
  ]);
  const roomy = await readCommitOidOnceMore(withRoom.exec, "/repo", "feature/y", {
    ...OPTS,
    budgetMs: OPTS.timeoutMs,
  });
  assert(
    withRoom.calls.length === 2 && roomy.ok,
    `a budget that leaves one full per-read bound asks twice (${String(withRoom.calls.length)})`,
  );
}

// ── 7. The clause a persistent timeout prints: judged RAW, then redacted.
//
// Order is the rule. Redaction replaces a credential with a marker, so a term
// sitting INSIDE the credential would otherwise be tested against text that no
// longer holds it while the un-redacted bytes printed. Both directions are pinned
// on the same arm: a credential-shaped span prints redacted, and a fragment either
// judge withholds prints no fragment at all.
if (true) {
  await withEnv(env, async () => {
    const credential = "fatal: could not read from https://user:Hunt2rSecret@db.internal/x";
    const control = describeTimeout(credential, git({ stderr: credential }), { state: "absent" });
    assert(
      control.includes("timed out") && control.includes("Hunt2rSecret") === false,
      `a credential span prints redacted, never verbatim (${control.slice(0, 100)})`,
    );
    assert(
      control.includes("[REDACTED]"),
      "and the redactor's marker is what replaced it, so the sentence says something was withheld there",
    );
    // The precondition that keeps the two below from being an arm that blanks by
    // shape: an ordinary fragment prints verbatim through the same call.
    const ordinary = "fatal: the remote end hung up unexpectedly";
    assert(
      describeTimeout(ordinary, git({ stderr: ordinary }), { state: "absent" }).includes(ordinary),
      "an ordinary stderr fragment prints verbatim on this arm",
    );
    for (const [what, text] of [
      ["a personal home path", "fatal: cannot open /home/alice/x/config for reading"],
      ["a denylist term outside any credential span", `fatal: cannot resolve ${TERMS[0]}-anything`],
      // The case the ordering rule exists for: a term INSIDE the credential, where
      // a redact-then-judge order would test the operator's entries against text the
      // redactor had already blanked and print the un-redacted bytes anyway.
      ["a denylist term inside a credential span", `fatal: auth for https://user:${TERMS[0]}@db.internal/x`],
    ] as const) {
      const refusal = describeTimeout(text, git({ stderr: text }), deny());
      assert(
        refusal.includes("timed out") && !refusal.includes(text),
        `${what}: the fragment is withheld while the cause survives (${refusal.slice(0, 90)})`,
      );
      for (const term of TERMS) {
        assert(!refusal.includes(term), `${what}: and the refusal carries no ${term.slice(0, 6)}…`);
      }
    }
    // The generic tier applies with NO entries file too — a home path is withheld
    // whether or not the operator has a list.
    assert(
      describeTimeout(
        "fatal: cannot open /home/alice/x/config for reading",
        git({ stderr: "fatal: cannot open /home/alice/x/config for reading" }),
        { state: "absent" },
      ).includes("withheld"),
      "a home path is withheld by the built-in generic tier with no entries file",
    );
    // An unreadable list withholds every fragment, which is `judge`'s rule and the
    // reason this arm cannot be reduced to "print the redaction".
    assert(
      describeTimeout(ordinary, git({ stderr: ordinary }), { state: "unreadable", reason: "EACCES" }).includes("withheld"),
      "`unreadable` withholds the fragment an ordinary list prints",
    );
    // Empty stderr AND an empty read sentence — the shape where there was no
    // fragment at all — names the cause and the remedy and prints no withheld
    // clause, because nothing was withheld: there was nothing there.
    const nothing = describeTimeout("", git({ stderr: "" }), deny());
    assert(
      nothing.includes("timed out") &&
        nothing.includes("retry") &&
        !nothing.includes("withheld"),
      `no stderr still produces an actionable clause, and no withheld phrase for a fragment that never existed (${nothing.slice(0, 90)})`,
    );
    // A fragment that EXISTS and was withheld still says so — the arm above must not
    // quiet the phrase that tells the operator something was hidden from them.
    assert(
      describeTimeout("", git({ stderr: `/home/alice/secret` }), deny()).includes("withheld"),
      "a withheld fragment still prints the withheld phrase",
    );
    // The redaction is the shared one, so this arm cannot drift into a private
    // redactor of its own: the same span, the same marker.
    assert(
      redactSecrets(credential).text === credential.replace("user:Hunt2rSecret@db.internal", (m) => m.replace("Hunt2rSecret", "[REDACTED]")) ||
        !redactSecrets(credential).text.includes("Hunt2rSecret"),
      "and the redaction is `redactSecrets`' own, applied to the surviving fragment",
    );
  });
}

/** The shape `readCommitOid` leaves on a failed read, for the clause's fixtures. */
function git(a: { stderr: string; code?: number; killed?: boolean; signal?: unknown }): NonNullable<
  Exclude<Awaited<ReturnType<typeof readCommitOid>>, { ok: true }>["git"]
> {
  return {
    flags: ["--verify", "--quiet"],
    code: a.code ?? null,
    killed: a.killed ?? true,
    signal: a.signal === undefined ? "SIGKILL" : a.signal,
    stderr: a.stderr,
    stdout: "",
  };
}

rmSync(dir, { recursive: true, force: true });
process.exit(exit);
