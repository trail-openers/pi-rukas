/**
 * Issue #2787 — the ATTRIBUTION and DEGRADED-GATE cases of the forge-isolation
 * canary, kept out of `test-verify-loop-forge-isolation.ts` under the AGENTS.md §12
 * line cap. Same judgement as every case there, same `assert`, run through
 * `verify-loop.sh` so the pool and the replay are the shipped ones; the rig in
 * `forge-isolation-attribution.ts` supplies the fixtures, the blocking driver and the
 * two mutants these cases are observed red on.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import {
  attributionEnv,
  attributionRun,
  degradedMutant,
  halfCopyDir,
  loopIn,
  resetCallerSync,
  sharedLogMutant,
} from "./forge-isolation-attribution.ts";
import {
  CALLER_FIXTURE,
  CFG_PROBE_FIXTURE,
  CLEAN_FIXTURE,
  INJECTED_TOKENS,
  ISOLATION,
  OWN_FAKE_FIXTURE,
  PROBE_FIXTURE,
  RECORDS,
  SCRIPT,
  SHIMS,
  baseEnvironment,
  buildClassifierMutant,
  envProbeFixture,
  harnessBin,
  harnessCalls,
  mutate,
  runLoop,
  shapeFixture,
} from "./forge-isolation-harness.ts";
import { forgeLogPath } from "./forge-log-path.ts";

/**
 * The shapes the shim must treat as READS: refused, logged as `FORGE-READ`, and NOT
 * counted against the test. Every one is a call CI showed the offline suite making
 * (run 47152802003: `gh view` 58 tests, `gh list` 23, the REST form of `gh api`
 * about 25) and every one is a call that cannot post anything.
 */
export const READ_SHAPES: string[][] = [
  ["gh", "issue", "view", "7"],
  ["gh", "pr", "view", "12", "--comments"],
  ["gh", "pr", "checks"],
  ["gh", "issue", "list", "--state", "open"],
  ["gh", "release", "list"],
  ["gh", "label", "list"],
  ["gh", "run", "list"],
  ["gh", "run", "view", "47152802003"],
  ["gh", "repo", "view"],
  ["gh", "api", "repos/o/r/issues/1"],
  ["gh", "api", "repos/o/r/pulls/3/reviews"],
  ["glab", "mr", "view", "4"],
  ["glab", "issue", "list"],
];

/**
 * The shapes the shim must keep FAILING as `FORGE-CALL`: every write the gate exists
 * to stop, every flag that can turn an otherwise-read `api` into a mutation, the two
 * paths the gate's own self-check probes, and an unknown verb nobody vouched for.
 */
export const WRITE_SHAPES: string[][] = [
  ["gh", "pr", "create", "--title", "t"],
  ["gh", "issue", "comment", "1", "--body", "x"],
  ["gh", "pr", "edit", "1", "--title", "t"],
  ["gh", "issue", "edit", "1", "--title", "t"],
  ["gh", "api", "-X", "POST", "repos/o/r/issues/1/comments"],
  ["gh", "api", "repos/o/r/issues/1/comments", "-f", "body=x"],
  ["gh", "api", "--method", "DELETE", "repos/o/r"],
  ["gh", "api", "graphql"],
  ["gh", "api", "user"],
  ["glab", "mr", "note", "4", "-m", "x"],
  ["glab", "issue", "close", "9"],
  ["gh", "frob", "thing"],
];

/** The note line the loop prints once, when any test made refused read-only calls. */
export const NOTE_PREFIX = "note: ";

/**
 * The classification mutant of the SHIM half, built from a copy directory holding
 * every library half under its real name.
 *
 * It is the mutation the read/write case is observed red on: it classifies EVERY call
 * as a read, so the gate counts nothing and never fails. The write fixtures must be
 * red under it; if they stay green, the read/write case proves nothing.
 *
 * The line it flips is the one place the shim decides a call's kind, and `mutate`
 * refuses an anchor that does not match exactly once — so a shim that stopped
 * classifying is a build error here, not a quietly unmutated copy.
 */
export function shimMutant(tag: "all-as-read"): { dir: string; loop: string } {
  const shims = mutate(
    SHIMS,
    [
      // The anchor is the line AS IT APPEARS IN THE GENERATOR, backslash-escaped and
      // all: the shipped shim is written by a quoted heredoc, so its call sites carry
      // `\$` for the shell that will eventually run them. The mutant mutates the
      // GENERATOR, so it must anchor on the generator's bytes — the unescaped form
      // matches nothing, and `mutate` refuses that loudly rather than shipping a
      // mutant that describes nothing.
      //
      // The override goes AFTER the classifier call, on its own line, and does not
      // replace it. Replacing the operator instead would break the file's own
      // self-check — the generator probes `pr create` and requires a FORGE-CALL line
      // — and a shim that fails its self-check degrades the whole gate
      // (VERIFY_FORGE_GATE_DEGRADED), so the mutant's run would fail for having no
      // gate at all rather than for mis-classifying. Mutating what a CALLER sees
      // leaves what the GATE checks itself intact, which is the distinction this
      // mutant has to preserve to mean anything.
      [
        '_forge_argv_is_read "\\$FORGE_CLI_NAME" "\\$@" && FORGE_KIND=READ',
        // MUTANT-ANCHOR: every call is a read. Kept on the line the shipped file
        // keeps it on, so the anchor cannot silently stop matching.
        '_forge_argv_is_read "\\$FORGE_CLI_NAME" "\\$@" && FORGE_KIND=READ\nFORGE_KIND=READ # MUTANT: every call is classified as a read',
      ],
    ],
    tag,
  );
  // The classifier beside the mutant is part of the mutation. The generated shim
  // dot-sources `verify-forge-classify.sh` from its OWN directory, and `halfCopyDir`
  // fills that directory from the shipped library — so a mutant that only changed the
  // shim half would run against the shipped classifier, i.e. against the rule the
  // case is trying to break, and report the shipped behaviour while claiming to be the
  // mutant. The file comes from a generator rather than being hand-written because an
  // unparsable mutant is invisible here: the shim's dot-source fails, its fail-closed
  // fallback answers WRITE for everything, and the case observes the shipped gate while
  // believing it observes a mutant. The generator parses and probes its own output.
  const classify = buildClassifierMutant();
  const copy = halfCopyDir(shims, "verify-forge-shims.sh", [
    [classify, "verify-forge-classify.sh"],
  ]);
  return { dir: copy.dir, loop: loopIn(copy.dir) };
}

/**
 * The credential names the gate claims to strip, read from the gate ITSELF: the
 * enumerated forge names plus the shapes any name must match to count. Deriving them
 * makes drift between gate and probe impossible — the probe used to carry its own
 * list, which proved only that eight names this file had chosen did not leak, not
 * that the gate's do. An empty or unparseable answer fails loudly here rather than
 * turning every credential assertion below into a vacuous one.
 */
export function watchlist(assert: (cond: boolean, msg: string) => void): string[] {
  const src = readFileSync(ISOLATION, "utf8");
  const listed = src.match(/^VERIFY_FORGE_TOKEN_VARS="([^"]*)"/m)?.[1] ?? "";
  const shapes = src.match(/^VERIFY_FORGE_TOKEN_PATTERNS="([^"]*)"/m)?.[1] ?? "";
  const names = listed.split(/\s+/).filter(Boolean);
  const shaped = shapes
    .split(/\s+/)
    .filter(Boolean)
    .map((s) => `CANARY_SENTINEL_${s}`);
  assert(
    names.length >= 6 && shaped.length >= 5,
    `could not read the credential strip list/shapes from ${path.basename(ISOLATION)} (names ${JSON.stringify(names)}, shapes ${JSON.stringify(shaped)}) — every credential assertion below would pass for free`,
  );
  return [...names, ...shaped, "CANARY_SENTINEL_CONFIG_DIR"];
}

/**
 * Generate the mutant's own `gh` shim by running its shim half as a script, and return
 * the path it wrote.
 *
 * The mutant's run arms no shims — a classifier that vouches for everything fails the
 * generator's self-check, and the gate degrades rather than arming half a gate — so the
 * only way to ask the mutant which token it writes for a write is to drive its
 * generation half directly, in a directory holding the mutant's two halves and nothing
 * else's. The halves find each other through `dirname BASH_SOURCE`, which is why they
 * are siblings here; the rest of the library is irrelevant to generation and is not
 * copied.
 */
function generatedMutantShim(dir: string): string {
  const gen = mkdtempSync(path.join(dir, "gen-"));
  const r = spawnSync(
    process.execPath,
    ["--experimental-strip-types", path.join(import.meta.dirname, "forge-shim-generate.ts"), dir],
    { env: { ...baseEnvironment(), FORGE_MUTANT_TMP: gen }, encoding: "utf8" },
  );
  const out = (r.stdout ?? "").trim();
  return out && existsSync(out) ? out : path.join(gen, "no-such-shim");
}

export async function attributionCases(
  assert: (cond: boolean, msg: string) => void,
): Promise<void> {
  const ENV_PROBE_FIXTURE = envProbeFixture(watchlist(assert));
  const baseEnv = baseEnvironment();
  // ──── 11. attribution: two CONCURRENT jobs, only B calls — the count is B's
  //
  // The CI shape this closes: four shards, each failing on its FIRST test with a byte
  // count that test never produced, because the whole shard's violations sat in one
  // shared log and the replay charged them to whichever slot drained first. Sequential
  // fixtures cannot show that — case 8's offender finishes and its log is read before
  // the next job starts, so even a shared log attributes correctly there. A's bytes
  // have to still be in the log when B is charged for them, so A blocks after its own
  // call and B runs beside it, released by the rig only once A's call is on record.
  {
    const r = await attributionRun();
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    const failed = out
      .split("\n")
      .filter((l) => l.startsWith("FAILED:"))
      .join(" ");
    assert(
      out.includes("BLOCKED_CALLED=97"),
      `case 11: the caller called the forge and then blocked, so the clean job ran alongside it (out ${JSON.stringify(out.slice(0, 260))}) — without that line the two jobs never overlapped and the case judged nothing`,
    );
    assert(
      (r.status ?? -1) !== 0,
      `case 11: the run fails when one of two concurrent jobs called the forge (status ${r.status})`,
    );
    assert(
      failed.includes("calls-then-blocks.ts"),
      `case 11: the offending job is named (${JSON.stringify(failed)})`,
    );
    assert(
      !failed.includes("clean.ts"),
      `case 11: the innocent concurrent job is NOT named — a shared log charges it for the other job's bytes (${JSON.stringify(failed)})`,
    );
    const charged = out.match(/FORGE-CALL \S+ — [^\n]*/g) ?? [];
    assert(
      charged.length === 1 &&
        /calls-then-blocks\.ts — .* [1-9][0-9]* byte\(s\)/.test(charged[0] ?? ""),
      `case 11: exactly one job is charged, and the byte count belongs to the caller alone (${JSON.stringify(charged)})`,
    );
    // The line is only self-explaining if it NAMES what was reached: a byte count
    // with no verb is the shape a reader cannot act on, and it is the half of the
    // CI report that told nobody anything.
    assert(
      /FORGE-CALL gh \S/.test(out),
      `case 11: the failure names the CLI and the verb it refused (${JSON.stringify(out.match(/FORGE-CALL[^\n]*/g) ?? "(none)")})`,
    );
  }

  // ──── 11m. the same run under a shared-log mutant: the innocent job IS charged
  //
  // The red-on-a-mutant half of case 11, because a gate never observed failing proves
  // nothing (AGENTS.md §6). The mutant restores the pre-fix shape — one log per run,
  // counted for every job — and then the innocent job MUST be the one the loop names.
  // If it stays silent under the mutant, case 11 proved nothing.
  {
    const shared = sharedLogMutant();
    const r = await attributionRun(shared.loop, attributionEnv());
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    const charged = (out.match(/FORGE-CALL \S+ — [^\n]*/g) ?? []).filter((l) =>
      l.includes("clean.ts"),
    );
    assert(
      out.includes("BLOCKED_CALLED=97"),
      `M5: the two jobs overlapped under the mutant too (out ${JSON.stringify(out.slice(0, 200))})`,
    );
    assert(
      (r.status ?? -1) !== 0,
      `M5: the shared-log mutant still fails the run (status ${r.status}) — it mutates attribution, not the gate`,
    );
    assert(
      charged.length > 0,
      `M5: under one shared violation log the innocent concurrent job IS charged for the other's bytes (${JSON.stringify(out.match(/FORGE-CALL [^\n]*/g) ?? "(none)")}) — if this stays green, case 11 proves nothing`,
    );
  }

  // ──── 12. the gate's own self-check leaves bytes in nobody's log
  //
  // The gate verifies its shims by calling `gh api user` through them, and that call
  // is a real refusal the shim records. Unless the per-job names are cleared BEFORE
  // the self-check, the first job the replay charges owns bytes it never wrote — the
  // second half of the CI failure, where a test that touched nothing failed with a
  // 3-4 digit byte count. Judged on the log files themselves, not on the loop's
  // summary: the summary is equally empty when the gate recorded nothing at all, which
  // is the shape every case here has to be able to tell apart.
  {
    const r = await attributionRun();
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    const offender = r.logs.find((l) => l.index === 0);
    const innocent = r.logs.find((l) => l.index === 1);
    assert(
      out.includes("BLOCKED_CALLED=97"),
      `case 12: the two jobs overlapped (out ${JSON.stringify(out.slice(0, 200))}) — without the overlap this case judges a sequential run`,
    );
    assert(
      offender !== undefined && /FORGE-CALL gh \S/.test(offender.text),
      `case 12: the caller's OWN log names the CLI and the verb it called (${JSON.stringify(r.logs.map((l) => [l.index, l.bytes]))}) — a gate whose per-job log stays empty can name no offender`,
    );
    assert(
      innocent === undefined,
      `case 12: the job that touched no forge has NO log at all — its index is absent, not created-and-zero-filled by the gate's self-check (${JSON.stringify(r.logs.map((l) => [l.index, l.bytes]))})`,
    );
    assert(
      !/FORGE-CALL .*clean\.ts —/.test(out),
      `case 12: the self-check's own call is not charged to the clean test (${JSON.stringify(out.match(/FORGE-CALL [^\n]*/g) ?? "(none)")})`,
    );
  }

  // ──── 12b. the SHIPPED default placement: two concurrent jobs, NO log-dir
  // override, judged on the loop's own verdict stream
  //
  // Every other attribution case runs the loop with `--job-log-dir`, because it has
  // to read the records after the run. That is also why the placement the whole
  // suite actually uses — records inside the loop's own per-run directory — was
  // never judged under concurrency: with one override shared by every case, a run
  // that put all its jobs' records in one directory could still attribute
  // correctly, because the case read what it asked for rather than what the shipped
  // default produced. This case passes NO override and reads only what the loop
  // itself printed: the FAILED names and the `✗ FORGE-CALL` line. Red on the
  // shared-log mutant (M5) for the same reason case 11 is, and it is the case that
  // a FORGE_JOB_LOG_DIR inherited from the environment would make meaningless —
  // which is why that variable is unset at entry.
  {
    resetCallerSync();
    // `attributionRun` always names a directory; this case must not, so it drives
    // the blocking pair directly and leaves the loop's default placement alone.
    const r = await attributionRun(SCRIPT, attributionEnv(), true);
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    const failed = out
      .split("\n")
      .filter((l) => l.startsWith("FAILED:"))
      .join(" ");
    assert(
      out.includes("BLOCKED_CALLED=97"),
      `case 12b: the caller called and blocked so the bystander ran alongside it (out ${JSON.stringify(out.slice(0, 240))}) — no overlap, no judgement`,
    );
    assert(
      (r.status ?? -1) !== 0,
      `case 12b: the run fails when one of two concurrent jobs called the forge (status ${r.status})`,
    );
    assert(
      failed.includes("calls-then-blocks.ts"),
      `case 12b: the offender is named by the shipped default placement (${JSON.stringify(failed)})`,
    );
    assert(
      !failed.includes("clean.ts"),
      `case 12b: the bystander is NOT named under the shipped default — one directory per run is what makes a count belong to the job that wrote it (${JSON.stringify(failed)})`,
    );
    assert(
      (out.match(/✗ FORGE-CALL \S+ —/g) ?? []).length === 1,
      `case 12b: exactly one FORGE-CALL line on the loop's own stream (${JSON.stringify(out.match(/FORGE-CALL [^\n]*/g) ?? "(none)")})`,
    );
    assert(
      r.logs.length === 0,
      `case 12b: with no --job-log-dir the records live in the run dir and are gone with it — the case judges the loop's verdict, never a log it asked for (${JSON.stringify(r.logs.map((l) => [l.index, l.bytes]))})`,
    );
  }

  // ──── 12bm. the same no-override run under the shared-log mutant
  //
  // The red half of 12b. Under one log shared by every job, the bystander must be
  // the one the shipped placement charges. A case that never fails is not a gate.
  {
    resetCallerSync();
    const shared = sharedLogMutant();
    const r = await attributionRun(shared.loop, attributionEnv(), true);
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    assert(
      out.includes("BLOCKED_CALLED=97"),
      `M5b: the two jobs overlapped under the mutant too (out ${JSON.stringify(out.slice(0, 200))})`,
    );
    assert(
      (r.status ?? -1) !== 0,
      `M5b: the shared-log mutant still fails the run under the default placement (status ${r.status})`,
    );
    assert(
      (out.match(/✗ FORGE-CALL \S*clean\.ts —/g) ?? []).length > 0,
      `M5b: under one shared log the shipped placement charges the bystander (${JSON.stringify(out.match(/FORGE-CALL [^\n]*/g) ?? "(none)")}) — if this stays green, case 12b proves nothing`,
    );
  }

  // ──── 13. a clean job run first, straight after the gate's self-check, passes
  {
    const r = runLoop([CLEAN_FIXTURE]);
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    assert(
      (r.status ?? -1) === 0,
      `case 13: a clean test run first after the gate's self-check passes (status ${r.status}, out ${JSON.stringify(out.slice(0, 240))})`,
    );
    assert(
      !/FORGE-CALL/.test(out),
      `case 13: the self-check's own call is nowhere in the verdict (${JSON.stringify(out.match(/FORGE-CALL [^\n]*/g) ?? "(none)")})`,
    );
    // The cases above judge log files by name. If the arming half and the record half
    // ever stop agreeing on that name, every one of them silently reads an empty set
    // and reports success — so the pairing is asserted, not assumed. It is asserted
    // by EXECUTING the naming: `forge_job_log_path 0` is what the pool hands the
    // child, and the arming half's start-up sweep must delete exactly the files that
    // name produces. A substring check on two hand-written spellings passed while the
    // two halves disagreed about where the log went, because the check compared words
    // and the halves compare paths.
    const named = forgeLogPath(0);
    assert(
      named !== null && /(^|\/)violations\.0\.violations$/.test(named),
      `case 13: forge_job_log_path names the per-job log the gate's own prefix shape (got ${JSON.stringify(named)})`,
    );
    assert(
      readFileSync(ISOLATION, "utf8").includes('"$FORGE_JOB_LOG_PREFIX".*.violations'),
      "case 13: the arming half's start-up sweep globs the same prefix the record half builds names from",
    );
    assert(
      !readFileSync(ISOLATION, "utf8").includes("FORGE_JOB_LOG_GLOB"),
      "case 13: nothing assigns FORGE_JOB_LOG_GLOB — the sweep that read it is gone, and the start-up clear is written out from the prefix directly",
    );
    // The directory the records go to is named on ARGV, never read from the
    // environment: an inherited value is how a nested run wrote somewhere the outer
    // run had pointed, and the shipped default placement then went unjudged.
    assert(
      readFileSync(ISOLATION, "utf8").includes("unset FORGE_JOB_LOG_DIR") &&
        !readFileSync(ISOLATION, "utf8").includes("${FORGE_JOB_LOG_DIR:-}"),
      "case 13: the ambient FORGE_JOB_LOG_DIR is cleared at entry and never read — only --job-log-dir on argv moves the records",
    );
    // ─────── 9. every token name the gate documents is really stripped
    {
      // The gate's token list is finite, so it is asserted by name rather than by
      // shape: a name added to VERIFY_FORGE_TOKEN_VARS without the scrub following
      // it, or a name the gate dropped, fails here. `HOME` is repointed by the
      // harness, so no case can reach a stored login even under M3.
      const hostile: Record<string, string> = { ...baseEnv, ...INJECTED_TOKENS };
      const r = spawnSync("bash", [SCRIPT, ENV_PROBE_FIXTURE], {
        cwd: path.join(import.meta.dirname, ".."),
        encoding: "utf8",
        env: hostile,
        timeout: 120_000,
      });
      const out = r.stdout ?? "";
      assert(
        out.includes("LEAKY="),
        `case 9: the env probe ran and reported (status ${r.status}, stdout ${JSON.stringify(out.slice(0, 160))}, stderr ${JSON.stringify((r.stderr ?? "").slice(0, 200))})`,
      );
      assert(
        !out.includes(homedir()),
        "case 9: no child reports a forge config dir inside the operator's real home",
      );
    }

    // ──────── 8. a violation record does not leak to the test that ran after it
    {
      const r = runLoop([CALLER_FIXTURE, CLEAN_FIXTURE]);
      const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
      const offenders = out
        .split("\n")
        .filter((l) => l.startsWith("FAILED:"))
        .join(" ");
      assert(
        offenders.includes("calls-forge.ts") && !offenders.includes("clean.ts"),
        `case 8: only the offending test is named, not the one that ran after it (${JSON.stringify(offenders)})`,
      );
    }
  }

  // ──── 14. a degraded forge gate must not let the run exit 0
  //
  // The gate arms itself on one path out of many. On every other one — no temp dir, a
  // failed mkdir, a shim that refused its own probe or answered `api user`, a PATH
  // prefix that never went on — it printed one warn and let the tests' own verdict
  // stand, so the rest of the offline suite went green with a real, logged-in `gh`
  // reachable. The verdict-level failure is the fix, and the mutant is the cheapest
  // honest proof of it: delete the PATH line and the run must still fail.
  {
    // The arm needs a real `gh` reachable, or "the gate is off" and "there was nothing
    // to guard" are the same observation. baseEnv puts the harness's refusing gh first
    // on PATH; this drops that entry so the host's real CLI is what a run without the
    // gate's prefix would find.
    // Only the harness's OWN entries come off: `harness-bin` holds the refusing
    // `gh`/`glab`, and the attribution rig's `joblogs-*` directories hold the fixtures
    // and the caller/go-ahead files. Everything else the harness put on PATH stays —
    // including the directory holding `bun` itself. Dropping "every temp-root entry"
    // instead, as an earlier draft did, produced a PATH the loop could run under but
    // not a single test: every job died with `env: 'bun': No such file or directory`,
    // the degraded run failed for the wrong reason, and the shipped-gate control
    // "failed" too, which is what the control assertion below exists to catch.
    const realPath = (baseEnv.PATH ?? "")
      .split(":")
      .filter((d) => d && d !== harnessBin && !d.includes("joblogs-"))
      .join(":");
    assert(
      realPath.length > 0,
      "PRECONDITION — case 14 needs a real gh on PATH, so a degraded gate has something to fail closed about",
    );
    const degraded = degradedMutant();
    const env = { ...baseEnv, PATH: realPath };
    const degradedRun = runLoop([CLEAN_FIXTURE], degraded.loop, env);
    const degradedOut = `${degradedRun.stdout ?? ""}${degradedRun.stderr ?? ""}`;
    assert(
      (degradedRun.status ?? -1) !== 0,
      `case 14: a run whose forge gate never armed the PATH prefix FAILS (status ${degradedRun.status}) — the offline suite must not report a pass with a real gh reachable (${JSON.stringify(degradedOut.slice(0, 260))})`,
    );
    assert(
      degradedOut.includes("FORGE-GATE"),
      `case 14: the degradation is named in the verdict, not merely warned (${JSON.stringify(degradedOut.slice(0, 260))})`,
    );
    const control = runLoop([CLEAN_FIXTURE], SCRIPT, env);
    assert(
      (control.status ?? -1) === 0,
      `case 14: the same fixture under the shipped gate passes (status ${control.status}) — so case 14's failure is the degradation's doing, not the fixture's`,
    );
  }

  // ──── 15. a refused READ is not a failure; the note line names the test that made it
  //
  // CI's run 47152802003 flagged 110 test files FORGE-CALL on calls that could not
  // post anything — `gh issue view`, `gh pr list`, the REST form of `gh api` — and the
  // suite passed only because the shim refuses everything anyway. The gate cannot tell
  // a read from a write, so a green suite could not say whether the boundary had been
  // crossed or merely touched. This case asks for both halves of the answer at once:
  // the run is GREEN (a read is hermeticity debt, not a violation), and the run SAYS
  // which tests accumulated that debt. An absent note line here is not a pass — it is
  // a gate that stopped recording what it refused.
  {
    const readFixture = shapeFixture("makes-reads", READ_SHAPES);
    const r = runLoop([readFixture, CLEAN_FIXTURE]);
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    assert(
      (r.status ?? -1) === 0,
      `case 15: a test that made ONLY read-shaped forge calls passes (status ${r.status}, out ${JSON.stringify(out.slice(0, 240))})`,
    );
    assert(
      !/FORGE-CALL/.test(out),
      `case 15: a read is never reported as a violation (${JSON.stringify(out.match(/FORGE-CALL[^\n]*/g) ?? "(none)")})`,
    );
    assert(
      !out.includes("FAILED: "),
      `case 15: no test is named as a failure (${JSON.stringify(out.split("\n").filter((l) => l.startsWith("FAILED:")))})`,
    );
    // Every read the fixture attempted is refused by the loop's shim rather than
    // served by anything further down PATH — classification may change the verdict,
    // never what executes.
    const refused = (out.match(/=> 97/g) ?? []).length;
    assert(
      refused === READ_SHAPES.length,
      `case 15: all ${READ_SHAPES.length} read shapes were REFUSED with exit 97 (saw ${refused}) — a classified read that reached a real CLI is the exposure this gate exists to close`,
    );
    assert(
      harnessCalls() === "",
      `case 15: nothing fell through to the harness shim (log: ${JSON.stringify(harnessCalls().slice(0, 200))})`,
    );
    const note = (out.split("\n").find((l) => l.startsWith(NOTE_PREFIX)) ?? "").trim();
    assert(
      /^note: \d+ test\(s\) made refused read-only forge calls \(hermeticity debt, not a failure\): .*/.test(
        note,
      ),
      `case 15: the run prints ONE note line tallying read-only calls (${JSON.stringify(note || "(no note line)")})`,
    );
    assert(
      note.includes("makes-reads.ts"),
      `case 15: the note line names the test that made the reads (${JSON.stringify(note)})`,
    );
    assert(
      !note.includes("clean.ts"),
      `case 15: a test that touched no forge is not tallied in the note (${JSON.stringify(note)})`,
    );
    assert(
      (out.match(/note: \d+ test\(s\) made refused read-only/g) ?? []).length === 1,
      `case 15: exactly one note line for the whole run (${JSON.stringify(out.match(/note:[^\n]*/g) ?? "(none)")})`,
    );
    // The debt itself has to be in the job's own log, not only in the summary, or a
    // reader cannot tell `gh issue view` from forty of them. The attribution rig's
    // `--job-log-dir` is what keeps the log past the loop's EXIT trap.
    const pair = await attributionRun(SCRIPT, attributionEnv(), false, [
      readFixture,
      CLEAN_FIXTURE,
    ]);
    const readLogs = pair.logs.filter((l) => l.text.includes("FORGE-READ "));
    // The bytes a read costs are the same instrument that decided a violation before
    // classification, so a read that left NO record at all would make the note line
    // above a print statement nobody could cross-check. Per-shape counts are judged
    // from the count, never from one line of text: the loop keeps only the first
    // distinct lines of a log for the failure report, and this is the log itself.
    assert(
      readLogs.length === 1,
      `case 15: exactly one job's log carries FORGE-READ lines (${JSON.stringify(pair.logs.map((l) => [l.index, l.bytes]))})`,
    );
    assert(
      readLogs[0] !== undefined &&
        (readLogs[0].text.match(/FORGE-READ /g) ?? []).length === READ_SHAPES.length,
      `case 15: every read shape is logged in the job's own log (${JSON.stringify([readLogs[0]?.bytes ?? "(no log)", readLogs[0]?.text.slice(0, 160) ?? ""])})`,
    );
    assert(
      pair.logs.every((l) => !l.text.includes("FORGE-CALL ")),
      `case 15: no read was logged as a violation (${JSON.stringify(pair.logs.map((l) => l.text.slice(0, 120)))})`,
    );
  }

  // ──── 15m. the same run when the shim classifies EVERYTHING as a read
  //
  // The red half of case 15, and the only proof that the note line and the green
  // verdict above mean anything: flip the classifier and a write must still be a
  // write. Under the mutant the WRITE fixtures are green for the wrong reason, so
  // this case asserts the opposite — every write shape FAILS, and names itself.
  {
    const mutant = shimMutant("all-as-read");
    assert(
      existsSync(path.join(mutant.dir, "verify-forge-shims.sh")) &&
        readFileSync(path.join(mutant.dir, "verify-forge-shims.sh"), "utf8") !==
          readFileSync(SHIMS, "utf8"),
      "M6: the classification mutant differs from the shipped shim half (a mis-anchored mutation would leave it identical)",
    );
    const writeFixture = shapeFixture("makes-writes", WRITE_SHAPES);
    const r = runLoop([writeFixture], mutant.loop);
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    // The gate warns with each specific reason BEFORE it degrades, so those lines say
    // WHICH of the shim's checks the mutant tripped — the difference between a mutant
    // that mis-classifies and one that is broken in some unrelated way. Printed in the
    // assertion's diagnostic because it is evidence nobody can re-derive afterwards:
    // the mutant's files are cleaned with the scratch root.
    const why = out
      .split("\n")
      .filter((l) => l.startsWith("warn: verify-loop: the "))
      .slice(0, 3);
    // The fixture's path is handed to the loop on argv, so it appears in the run's
    // output on any verdict. What says a test was CHARGED is a `FAILED:` line naming it
    // — that is the shape `report_results` uses for an offender — so the assertion
    // looks for its OWN path inside the failure entries rather than anywhere in the
    // transcript, and the diagnostic prints the entries it judged.
    const failedLines = () =>
      out.split("\n").filter((l) => l.startsWith("FAILED:") || l.startsWith("✗ FAILED"));
    // Under the mutant the run must fail for ONE reason and that reason alone: the
    // gate degraded. A classifier that vouches for every shape cannot pass the
    // generator's own self-check — which probes a write shape and requires a
    // FORGE-CALL line — so the gate refuses to arm, `forge_gate_verdict` fails the run,
    // and no violation is ever counted. Asserting `status === 0` here asserted the
    // opposite of what the gate is built to do: it demanded a pass from a run whose
    // boundary the mutant removed, which is the silent-green shape #2787 exists to
    // delete. The wanted observation is that the OFFENDER is unnamed — no test is
    // charged — while the missing gate is announced.
    assert(
      (r.status ?? -1) === 1,
      `M6: the mutant's run fails (status ${r.status}) — it must fail on the degraded gate, not pass`,
    );
    assert(
      out.includes("FORGE-GATE") &&
        out.includes("self-check") &&
        why.some((l) => l.includes("did not record")),
      `M6: the mutant's run names the degraded gate AND the classifier check it tripped (${JSON.stringify(why)}, head ${out.slice(0, 200)})`,
    );
    // No test is charged for the write fixture. This is the mutant's whole point: with
    // everything classified as a read there is nothing to attribute, so the offender is
    // unnamed — the exact contrast case 15w draws under the shipped gate, where the same
    // fixture is named and fails on its own record. The degraded-gate entry is allowed:
    // it names the gate, not a file, and a run that fails ONLY on it is the wanted
    // shape here.
    assert(
      failedLines().every((l) => !l.includes("makes-writes.ts")),
      `M6: the write fixture is attributed under the mutant (${JSON.stringify(failedLines().slice(0, 2))})`,
    );
    // The gate's "not armed" warning contains FORGE-CALL as a substring, so the
    // violation assertions are anchored to the start of a line: an unanchored match
    // would have been satisfied by the warning itself, which is how an earlier version
    // of this check passed without judging anything.
    assert(
      out.split("\n").every((l) => !l.startsWith("FORGE-CALL ")),
      `M6: the mutant prints no FORGE-CALL failure for writes (${JSON.stringify(out.match(/FORGE-CALL[^\n]*/g) ?? "(none)")})`,
    );
    // A mutated classifier is not a gate, and the shipped generator says so: the
    // self-check probes a write shape and requires a FORGE-CALL line, so under this
    // mutant the gate degrades itself and arms NO shims at all. The positive evidence
    // therefore comes from a shim generated BY THIS FILE from the mutant's own two
    // halves, driven directly with a log of our own. The run's output cannot carry it:
    // a degraded gate prints a FORGE-GATE warning and writes no record, so an assertion
    // about "the write was tallied as a read" would be an assertion about the ABSENCE
    // of the gate — the wrong thing to be green about, and the mistake an earlier
    // version of this check made. The negative evidence above (the run passed) and this
    // positive evidence together say the classifier, and only the classifier, decided
    // the outcome.
    const probeLog = path.join(mutant.dir, "mutant-kind.log");
    const shimBin = generatedMutantShim(mutant.dir);
    rmSync(probeLog, { force: true });
    const probe = spawnSync("/bin/sh", [shimBin, "pr", "submit-thing", "--title", "t"], {
      env: { ...baseEnvironment(), FORGE_VIOLATION_LOG: probeLog },
      encoding: "utf8",
    });
    const probeLine = existsSync(probeLog) ? readFileSync(probeLog, "utf8").split("\n")[0] : "";
    assert(
      probe.status === 97,
      `M6: the mutant's own shim still REFUSES a write (status ${probe.status}) — a shim that serves is not a classification bug, it is no gate`,
    );
    assert(
      existsSync(shimBin),
      `M6: the mutant's shim half generated nothing at ${shimBin} — the case would be asserting on a missing file (${(probe.stderr ?? "").slice(0, 160)})`,
    );
    assert(
      existsSync(probeLog),
      `M6: the mutant's own shim wrote no record at ${probeLog} — a shim that logs nothing is not a mis-classifying shim, it is an uninstrumented one`,
    );
    assert(
      probeLine.startsWith("FORGE-READ "),
      `M6: the mutant's own shim records a write as a read (first log line ${JSON.stringify(probeLine)}) — if it does not, the mutation never took effect and the green run above means nothing`,
    );
    rmSync(probeLog, { force: true });
    // And the shipped gate under the SAME fixture is red, so the difference between
    // the two runs is the classifier and nothing else.
    const shipped = runLoop([writeFixture]);
    const shippedOut = `${shipped.stdout ?? ""}${shipped.stderr ?? ""}`;
    assert(
      (shipped.status ?? -1) !== 0,
      `case 15w: under the shipped gate the same write fixture FAILS (status ${shipped.status}) — a write is still a violation after classification exists`,
    );
    assert(
      shippedOut.includes("FAILED: ") && shippedOut.includes("makes-writes.ts"),
      `case 15w: the failing write fixture is named (${JSON.stringify(
        shippedOut
          .split("\n")
          .filter((l) => l.startsWith("FAILED:"))
          .slice(0, 3),
      )})`,
    );
    // Each write shape on its own fails the run and names the CLI and the verb, so a
    // reader can tell `gh pr create` from `gh api -X POST` without opening the log.
    //
    // The fixture name is the SHAPE INDEX, not the shape joined with dashes: a shape
    // carries a repository path (`repos/o/r/...`), and `fixture()` drops its name
    // straight into a path, so the slashes became directories and the write died on
    // ENOENT inside the harness — which surfaced only as this file exiting non-zero
    // with no `✗` line, since no assertion had failed.
    for (const [i, shape] of WRITE_SHAPES.entries()) {
      const one = runLoop([shapeFixture(`writes-${i}`, [shape])]);
      const oneOut = `${one.stdout ?? ""}${one.stderr ?? ""}`;
      assert(
        (one.status ?? -1) !== 0,
        `case 15w: '${shape.join(" ")}' fails the run (status ${one.status}, out ${JSON.stringify(oneOut.slice(0, 200))})`,
      );
      assert(
        new RegExp(`FORGE-CALL ${shape[0]} ${shape[1]}( ${shape[2]})?`).test(oneOut),
        `case 15w: '${shape.join(" ")}' is named as a FORGE-CALL with its CLI and verb (${JSON.stringify(oneOut.match(/FORGE-CALL[^\n]*/g) ?? "(none)")})`,
      );
    }
    // A read and a write in ONE job: the write owns the verdict, and the read is
    // still tallied. A gate that failed the job and dropped the reads, or counted
    // them and let the write through, would both be wrong here.
    const both = shapeFixture("mixes-read-and-write", [
      READ_SHAPES[0] ?? ["gh", "issue", "view", "1"],
      WRITE_SHAPES[0] ?? ["gh", "pr", "create"],
    ]);
    const mixed = runLoop([both]);
    const mixedOut = `${mixed.stdout ?? ""}${mixed.stderr ?? ""}`;
    assert(
      (mixed.status ?? -1) !== 0,
      `case 15x: one write in a job that also read FAILS the run (status ${mixed.status})`,
    );
    assert(
      (mixedOut.match(/note: \d+ test\(s\) made refused read-only/g) ?? []).length === 1 &&
        mixedOut.includes("mixes-read-and-write.ts"),
      `case 15x: the reads of a failing job are still tallied in the note (${JSON.stringify(mixedOut.match(/note:[^\n]*/g) ?? "(none)")})`,
    );
  }

  // ──── 15n. the note line is capped, and a run with no reads prints nothing
  {
    // The cap is a readability contract, not a cosmetic one: CI's 110 read files
    // would otherwise print one unbounded line into an 800-char tail window.
    const many: string[] = [];
    for (let i = 0; i < 12; i++) {
      many.push(shapeFixture(`reader-${i}`, [["gh", "issue", "view", String(i)]]));
    }
    const r = runLoop(many);
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    const note = (out.split("\n").find((l) => l.startsWith(NOTE_PREFIX)) ?? "").trim();
    assert(
      (r.status ?? -1) === 0 && note !== "",
      `case 15n: twelve read-only tests pass and print the note (status ${r.status}, note ${JSON.stringify(note.slice(0, 160))})`,
    );
    const listed = note
      .slice(note.indexOf("): ") + 3)
      .split(", ")
      .filter(Boolean);
    // The full paths the loop printed, reduced to the fixture basenames. The cap is
    // what this asserts, not the order: `reader-N.ts` is the name `shapeFixture` gives
    // the Nth reader, and the note caps at ten NAMES while still counting twelve TESTS
    // in its own tally.
    const bases = listed.map((l) =>
      l
        .trim()
        .replace(/^.*\//, "")
        .replace(/\s*\(first 10\)\.$/, ""),
    );
    assert(
      listed.length === 10 &&
        bases.every((b) => /^reader-\d+\.ts$/.test(b)) &&
        note.startsWith(NOTE_PREFIX) &&
        note.includes("12 test(s)"),
      `case 15n: the note caps at 10 of 12 readers while tallying all 12 (${JSON.stringify(listed)})`,
    );
    const clean = runLoop([CLEAN_FIXTURE]);
    const cleanOut = `${clean.stdout ?? ""}${clean.stderr ?? ""}`;
    assert(
      (clean.status ?? -1) === 0 && !cleanOut.includes(NOTE_PREFIX),
      `case 15n: a run where nothing read prints NO note line (${JSON.stringify(cleanOut.match(/note:[^\n]*/g) ?? "(none)")})`,
    );
  }
}
