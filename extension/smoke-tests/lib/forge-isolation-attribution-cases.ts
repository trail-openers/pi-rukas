/**
 * Issue #2787 — the ATTRIBUTION and DEGRADED-GATE cases of the forge-isolation
 * canary, kept out of `test-verify-loop-forge-isolation.ts` under the AGENTS.md §12
 * line cap. Same judgement as every case there, same `assert`, run through
 * `verify-loop.sh` so the pool and the replay are the shipped ones; the rig in
 * `forge-isolation-attribution.ts` supplies the fixtures, the blocking driver and the
 * two mutants these cases are observed red on.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import {
  attributionEnv,
  attributionRun,
  degradedMutant,
  sharedLogMutant,
} from "./forge-isolation-attribution.ts";
import {
  CALLER_FIXTURE,
  CLEAN_FIXTURE,
  INJECTED_TOKENS,
  ISOLATION,
  RECORDS,
  SCRIPT,
  baseEnvironment,
  envProbeFixture,
  harnessBin,
  runLoop,
} from "./forge-isolation-harness.ts";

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
        /calls-then-blocks\.ts — .* [1-9][0-9]* forge call\(s\)/.test(charged[0] ?? ""),
      `case 11: exactly one job is charged, and the byte count belongs to the caller alone (${JSON.stringify(charged)})`,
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
    // and reports success — so the pairing is asserted, not assumed.
    assert(
      readFileSync(RECORDS, "utf8").includes(".violations'") &&
        readFileSync(ISOLATION, "utf8").includes('FORGE_JOB_LOG_GLOB="$FORGE_JOB_LOG_PREFIX"'),
      "case 13: the record half and the arming half still name the same per-job log",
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
}
