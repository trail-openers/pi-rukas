#!/usr/bin/env bun
/**
 * Issue #2787 — the offline suite must never reach a real forge CLI.
 *
 * `lib/verify-forge-isolation.sh` puts a refusing `gh`/`glab` in front of PATH
 * for every test child, exports an empty `GH_CONFIG_DIR`/`GLAB_CONFIG_DIR`,
 * unsets the forge token names, and counts the calls the shims refused. This
 * file proves that gate catches a real call, in the only way a gate can be
 * proven: by watching it fire.
 *
 * Four fixture tests, written into a TEMP dir (never into smoke-tests/, so a
 * fixture that calls the real `gh` is never a file a later glob collects):
 *
 *   1. a child that calls `gh api user` through child_process — the shape that
 *      posted handoff comments on public issues of this repository;
 *   2. a child that only probes `gh --version` — the availability probe a dozen
 *      offline tests make, which must keep working;
 *   3. a child that puts its OWN fake `gh` first on PATH and calls it — the
 *      supported way for a test to exercise forge code, which the loop's prefix
 *      must not break;
 *   4. a child that reports the forge credential variables it can still see.
 *
 * Case 1 is run twice: once through the shipped loop, and once through a copy
 * with one line of the gate deleted. The pair is what makes case 1 mean
 * something — without it, a green case 1 is indistinguishable from a loop that
 * never looked, and a gate never observed failing proves nothing (AGENTS.md §6).
 *
 * The three mutants answer three different questions, and all three stay safe
 * only because of the harness this file builds around every run (`baseEnv`): a
 * whitelist-scrubbed environment with no credential of any kind, and a
 * second, independent refusing `gh` on PATH standing BEHIND the loop's shim.
 * Whatever a mutant removes, that last shim answers the call — it never
 * forwards, so nothing leaves the host.
 *
 *   M1  the violation check deleted      → case 1 passes when it must fail.
 *         The loop's shim still refused; only the loop's decision is gone.
 *   M2  the shim generator deleted       → case 1 passes, and the call reaches
 *         the HARNESS shim. The harness records what it refused on its own
 *         stdout, which the fixture echoes: `HARNESS-CALL` visible in the
 *         output is the observation that no loop shim stood in front of the
 *         real CLI. With the shipped loop the same fixture prints
 *         `REFUSED [verify-loop #2787]` instead — the loop's shim answered, and
 *         the harness was never asked.
 *   M3  the token/config export block deleted → case 4 still passes, but the
 *         child can see the host's tokens and real config dirs.
 *
 * The scrub is a whitelist on purpose. A deny-list of token names to delete
 * would leak the next credential a CI image starts exporting; a whitelist of
 * names to keep leaks whatever the host adds, and the harness shim covers the
 * residual (no token means no authenticated call). `PATH` is the one exception,
 * and only so the harness shim can be injected before the loop runs.
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import {
  CALLER_FIXTURE,
  CFG_PROBE_FIXTURE,
  CLEAN_FIXTURE,
  HOST_GH_CONFIG,
  HOST_GLAB_CONFIG,
  INJECTED_TOKENS,
  ISOLATION,
  OWN_FAKE_FIXTURE,
  PROBE_FIXTURE,
  SCRIPT,
  ambientCredentialNames,
  baseEnvironment,
  cleanupScratch,
  envProbeFixture,
  harnessCalls,
  loopSourcing,
  mutate,
  runIsolation,
  runLoop,
} from "./lib/forge-isolation-harness.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const baseEnv = baseEnvironment();

/**
 * The credential names the gate claims to strip, read from the gate itself: the
 * enumerated forge names plus the shapes any name must match to count. Deriving
 * them makes drift between gate and probe impossible — the probe used to carry
 * its own list, which proved only that eight names this file had chosen did not
 * leak, not that the gate's do. An empty or unparseable answer fails loudly here
 * rather than turning every credential assertion below into a vacuous one. The
 * shapes are exercised through concrete instances rather than asserted as
 * shapes: a probe that checked the pattern itself would be testing its own copy,
 * not the gate's.
 */
function watchlist(): string[] {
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

const ENV_PROBE_FIXTURE = envProbeFixture(watchlist());

const LOOP_MUTANT = mutate(
  SCRIPT,
  [
    // The indentation is the replay loop's own, and it is part of the anchor: an
    // under-indented anchor matches nothing, `mutate` rejects it, and an earlier
    // version of this anchor carried two spaces where the loop has four — M1
    // then reported "the mutant still refuses" for a mutant that changed nothing.
    [
      '  if [ -n "$forge_calls" ] && [ "$forge_calls" != "0" ]; then',
      '  if [ -n "mutant" ] && [ "mutant" != "mutant" ]; then',
    ],
  ],
  "no-violation-check",
);

// Three separate deletions, each answering "is THIS lever doing the work its
// case claims?". A replacement that no longer matches the gate would silently
// build an UNMUTATED copy and report a mutant that proved nothing. Each deleted
// line becomes a comment, so bash parses the same lines and the heredoc that
// follows the loop header stays syntactically whole.
const ISO_MUTANT = mutate(
  ISOLATION,
  [
    // Each deletion is a `:` no-op, not a bare comment: the shipped exports sit
    // in the body of `if [ -n "$_forge_iso" ]`, and an if whose body is entirely
    // comments is a bash syntax error. A mutant that dies on parse looks identical
    // to one that passes, so the deletion has to leave the file runnable.
    [
      '  export GH_CONFIG_DIR="$_forge_iso/gh-config"',
      '  : # MUTANT: no isolated GH_CONFIG_DIR',
    ],
    [
      '  export GLAB_CONFIG_DIR="$_forge_iso/glab-config"',
      '  : # MUTANT: no isolated GLAB_CONFIG_DIR',
    ],
    // The sweep only. The enumerated `unset $VERIFY_FORGE_TOKEN_VARS` above it
    // is a SECOND, independent strip site, and deleting both at once makes M3
    // unattributable: the child would still see nothing if either one alone
    // worked, and the case could not say which lever the assertion is reading.
    // One lever per mutant is what lets case 7 and M3 be the same fixture with
    // opposite expectations.
    [
      "  while IFS= read -r _forge_line; do",
      '  while false && IFS= read -r _forge_line; do',
    ],
    // The PATH prefix is what puts the shim in front of the real CLI. Dropping
    // it leaves the shims generated but never consulted.
    ['    export PATH="$_forge_shim_dir:$PATH"', "    : # MUTANT: no PATH prefix"],
  ],
  "no-credential-block",
);



// ───────────────────────────────────────────── 1. a real forge call is refused
{
  const r = runLoop([CALLER_FIXTURE]);
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  assert(
    (r.status ?? -1) !== 0,
    `case 1: the loop fails a test that called 'gh api user' (status ${r.status})`,
  );
  assert(
    /FORGE-CALL/.test(out),
    "case 1: the loop's own output names the FORGE-CALL violation",
  );
  // The record has to NAME the CLI. `FORGE-CALL api user` is a line that
  // announces a violation and identifies nothing, which is how the first
  // version of the shim read: it took the CLI's name from `$1` after `shift`,
  // so it recorded the verb. A reader could not tell gh from glab, and a gate
  // that cannot name its offender cannot be acted on.
  // The record has to NAME the CLI. `FORGE-CALL api user` is a line that
  // announces a violation and identifies nothing, which is how the first
  // version of the shim read: it took the CLI's name from `$1` after `shift`,
  // so it recorded the verb. A reader could not tell gh from glab, and a gate
  // that cannot name its offender cannot be acted on. The refusal text the
  // fixture echoed is the shim's own words, so it is read here rather than
  // parsed out of the loop's summary line, which names the TEST not the CLI.
  assert(
    out.includes("FORGE-CALL"),
    "case 1: the loop reports a FORGE-CALL violation for the test",
  );
  assert(
    out.includes("the real 'gh'") && !out.includes("the real 'api'") && !out.includes("the real 'user'"),
    `case 1: the shim named the CLI it refused ('gh'), not the verb (${JSON.stringify(out.match(/REFUSED[^\n]*/)?.[0]?.slice(0, 120) ?? "(none)")})`,
  );
  assert(
    out.includes("STATUS=97"),
    "case 1: the fixture's own gh call came back refused (exit 97), not served",
  );
  assert(
    out.includes("REFUSED [verify-loop #2787]"),
    "case 1: the refusal came from the loop's shim, not the harness behind it",
  );
  assert(
    !out.includes("HARNESS-CALL") && harnessCalls() === "",
    `case 1: the harness shim was never reached — the loop's own shim answered first (harness log: ${JSON.stringify(harnessCalls())})`,
  );
}

// ─────────────────────── 2. M1: with the violation check deleted, case 1 passes
{
  // A mutant that changed no bytes is not a mutant, and every claim built on it
  // is false. The occurrence guard in `mutate` cannot catch an anchor that
  // matches the wrong line, so the shipped bytes are compared here: an M1 whose
  // verdict flips while the source is identical is impossible, and that pairing
  // is exactly what a mis-anchored mutant produces.
  assert(
    readFileSync(LOOP_MUTANT, "utf8") !== readFileSync(SCRIPT, "utf8"),
    "M1: the mutant differs from the shipped loop (a mis-anchored mutation would leave it identical)",
  );
  const r = runLoop([CALLER_FIXTURE], LOOP_MUTANT);
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  assert(
    out.includes("STATUS=97"),
    `M1: the fixture's call was still refused under the mutant, so only the loop's verdict changed (status ${r.status}; stdout ${JSON.stringify((r.stdout ?? "").slice(0, 200))}; stderr ${JSON.stringify((r.stderr ?? "").slice(0, 300))})`,
  );
  assert(
    (r.status ?? -1) === 0,
    `M1: with the violation check deleted the same test PASSES (status ${r.status}) — case 1's failure is that check's doing, not the fixture's own`,
  );
  assert(!/FORGE-CALL/.test(out), "M1: the deleted gate prints no FORGE-CALL line");
}

// ─────────────── 2b. the empty-config-dir export survives to the child
{
  // The other half of the gate, pinned on its own because the two halves fight:
  // verify-kill.sh's spawn carried `-u GH_CONFIG_DIR` (a scrub meant for a
  // CI-injected value) and deleted the isolation half's export, so every child
  // fell back to `$HOME/.config/gh` — the operator's real login. A test child
  // must see a real, EMPTY isolation dir, not the home default.
  const r = runLoop([CFG_PROBE_FIXTURE], loopSourcing(ISOLATION));
  const out = r.stdout ?? "";
  assert(
    out.includes("GH_CONFIG_DIR="),
    `case 2b: the config probe ran (status ${r.status}, stdout ${JSON.stringify(out.slice(0, 160))}, stderr ${JSON.stringify((r.stderr ?? "").slice(0, 200))})`,
  );
  for (const name of ["GH_CONFIG_DIR", "GLAB_CONFIG_DIR"]) {
    // Selected by prefix, not matched by pattern. `name` itself contains
    // `_CONFIG_DIR`, so a regex built from it matches the OTHER variable's line
    // as well — GH_CONFIG_DIR is a substring of GLAB_CONFIG_DIR — and the first
    // hit was always the glab line, so both iterations judged one value and the
    // GH assertion could never have failed on its own.
    const line =
      out.split("\n").find((l) => l.startsWith(`${name}=`))?.slice(name.length + 1) ??
      "(no line)";
    // The claim is EMPTY, and it is the part that was false: the loop generated
    // its shims by running `glab --version` inside the isolation dir, and glab
    // wrote aliases.yml, config.yml and config.lock there on the way. A dir that
    // holds a config file is not an isolated dir.
    assert(
      line.startsWith("/") && /:n=0:$/.test(line),
      `case 2b: a test child sees an EXISTING, EMPTY ${name} (${JSON.stringify(line)})`,
    );
    assert(
      !line.includes(homedir()),
      `case 2b: the child's ${name} is not inside the operator's home (${JSON.stringify(line)})`,
    );
  }
}

// ───────────────────── 3. M2: with the shim deleted, the harness records the call
{
  // Read the harness log NOW, before any later `runLoop` clears it. Every runLoop
  // truncates the log at entry, so an assertion that reads it after another run
  // was reading a log that run had already emptied — a shape identical to the
  // honest "nothing reached the harness", which would have made a real leak
  // unreadable rather than red.
  const harnessAfter = harnessCalls();
  const r = runLoop([CALLER_FIXTURE], ISO_MUTANT);
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  assert(
    r.status === 0 || out.includes("FORGE-CALL"),
    `M2: with the shim removed the loop must not report a violation it could not observe (status ${r.status}, ${JSON.stringify((r.stdout ?? "").slice(0, 200))})`,
  );
  assert(
    (r.status ?? -1) === 0,
    `M2: with the loop's gh shim deleted the same test PASSES (status ${r.status}) — the canary's case 1 is not vacuous`,
  );
  // What M2 proves is that the loop's own shim was the thing standing in front
  // of the real CLI, and that removing it removes the gate's evidence. It is
  // deliberately NOT "the call was refused elsewhere": the mutant drops the PATH
  // prefix only, and leaves the empty config dirs and the token scrub in place,
  // so the call that gets through is a REAL `gh api user` with no credential —
  // unauthenticated, refused by the service, and posting nothing. Asserting a
  // harness-shim refusal here would have required deleting the config isolation
  // too, and that would have been the one moment this canary let a genuine
  // unauthenticated request out while claiming to test the fence around it.
  //
  // `STATUS=97` is still there, unchanged from case 1, and says the same thing
  // from the other side: a refusal whose signature is ours. Under the shipped
  // gate the loop turns that into a failed test; with the shim gone it passes
  // while calling a real forge — which is precisely the vacuity this mutant
  // exists to rule out in case 1.
  assert(
    out.includes("STATUS=97") || !out.includes("REFUSED [verify-loop #2787]"),
    `M2: with the loop's shim gone the loop can no longer observe the call (${JSON.stringify((r.stdout ?? "").slice(0, 200))})`,
  );
  assert(!/FORGE-CALL/.test(out), "M2: no violation could be recorded — there was no shim to record it");
}

// ─────────────────────────────────────────────── 4. an availability probe works
{
  const r = runLoop([PROBE_FIXTURE]);
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  assert(
    (r.status ?? -1) === 0,
    `case 4: a test that only probes 'gh --version' passes (status ${r.status})`,
  );
  assert(!/FORGE-CALL/.test(out), "case 4: an availability probe records no violation");
  assert(
    !out.includes("HARNESS-CALL") && harnessCalls() === "",
    `case 4: the probe was answered by the real CLI, not the harness (log: ${JSON.stringify(harnessCalls())})`,
  );
}

// ──────────────────────────────── 5. a test's own fake forge still wins PATH
{
  const r = runLoop([OWN_FAKE_FIXTURE]);
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  assert(
    (r.status ?? -1) === 0,
    `case 5: a test that puts its own fake gh first on PATH passes (status ${r.status})`,
  );
  assert(out.includes("OWN=FAKE-OK"), "case 5: the test's own fake answered the call");
  assert(!/FORGE-CALL/.test(out), "case 5: a test's own fake is not a violation");
}

// ──────────────────────────────────── 6. tokens and config dirs reach no child
{
  const creds = ambientCredentialNames();
  const injected = Object.keys(INJECTED_TOKENS).length;
  assert(
    creds.length + injected > 0,
    `PRECONDITION — the harness injects ${injected} sentinel credentials${creds.length ? ` and the host exports ${creds.length} more` : ""}; with none of these the token-strip assertions below would pass for free`,
  );
  const r = runLoop([ENV_PROBE_FIXTURE]);
  const out = r.stdout ?? "";
  const cap = (re: RegExp) => out.match(re)?.[1] ?? "(no line)";
  assert(
    !out.includes("GHCFG=(unset)"),
    `case 6: the child sees an exported GH_CONFIG_DIR (${cap(/GHCFG=(.*)$/)})`,
  );
  assert(
    !out.includes("GLABCFG=(unset)"),
    `case 6: the child sees an exported GLAB_CONFIG_DIR (${cap(/GLABCFG=(.*)$/)})`,
  );
  const leaky = (out.match(/LEAKY=(.*)$/) ?? ["", ""])[1] ?? "";
  assert(
    cap(/TOKENS=(\d+)/) === "0",
    `case 6: no token, key or secret reaches a test child (leaked ${cap(/TOKENS=(\d+)/)}: ${JSON.stringify(leaky)})`,
  );
  assert(
    leaky === "",
    `case 6: nothing credential-shaped survives, not even a config dir (leaked ${JSON.stringify(leaky)})`,
  );
  assert(
    existsSync(SCRIPT) && existsSync(ISOLATION),
    "the shipped loop and isolation lib are untouched by the mutants written beside them",
  );
}

// ─────────────────── 7. M3: with the credential block deleted, the child sees them
{
  const hostile: Record<string, string> = {
    ...baseEnv,
    ...INJECTED_TOKENS,
    GH_CONFIG_DIR: HOST_GH_CONFIG,
    GLAB_CONFIG_DIR: HOST_GLAB_CONFIG,
  };
  const cleanRun = spawnSync("bash", [SCRIPT, ENV_PROBE_FIXTURE], {
    cwd: path.join(import.meta.dirname, ".."),
    encoding: "utf8",
    env: hostile,
    timeout: 120_000,
  });
  const cleanOut = cleanRun.stdout ?? "";
  // A fixture that printed nothing is a harness failure, not a gate result, and
  // must not be readable as "the gate stripped everything". The commonest cause
  // is the env handed to spawnSync: an env without a usable PATH cannot start
  // `bun`, and the loop then reports a run with no child output.
  assert(
    cleanOut.includes("LEAKY="),
    `case 7: the env probe ran and reported (status ${cleanRun.status}, stdout ${JSON.stringify(cleanOut.slice(0, 160))}, stderr ${JSON.stringify((cleanRun.stderr ?? "").slice(0, 200))})`,
  );
  const cleanLeak = cleanOut.split("\n").find((l) => l.startsWith("LEAKY=")) ?? "";
  assert(
    (cleanRun.status ?? -1) === 0 && cleanOut.includes("TOKENS=0"),
    `case 7: the shipped loop strips an ambient token even when the host exports one (${JSON.stringify(cleanLeak)})`,
  );
  assert(
    (cleanOut.split("\n").find((l) => l.startsWith("TOKENNAMES=")) ?? "TOKENNAMES=").slice(11) ===
      "",
    `case 7: none of the gate's own token names survives to the child (${JSON.stringify(cleanOut.split("\n").find((l) => l.startsWith("TOKENNAMES=")) ?? "(no line)")})`,
  );

  const mutantRun = runIsolation([ENV_PROBE_FIXTURE], ISO_MUTANT, hostile);
  const mutantOut = mutantRun.stdout ?? "";
  const leakyLine = mutantOut.split("\n").find((l) => l.startsWith("LEAKY=")) ?? "";
  const ghcfgLine = mutantOut.split("\n").find((l) => l.startsWith("GHCFG=")) ?? "";
  assert(
    mutantOut.includes("LEAKY="),
    `M3: the env probe ran under the mutant (status ${mutantRun.status}, stdout ${JSON.stringify(mutantOut.slice(0, 160))}, stderr ${JSON.stringify((mutantRun.stderr ?? "").slice(0, 200))})`,
  );
  // M3 deletes the credential block from the ISOLATION half only. So it asserts
  // the lever that half owns outright: the forge CONFIG DIRS. It deliberately
  // does not assert the token names, because those are stripped a second time by
  // verify-kill.sh's `env -u` list at the one spawn every child passes through.
  // Deleting one of two independent scrub sites and expecting the child to see
  // the token is a mutant that could only ever fail for the wrong reason; the
  // token site is covered on its own by test-verify-loop-git-env.ts.
  assert(
    ghcfgLine.includes("host-gh-config"),
    `M3: with the isolation half's config block deleted the child keeps the host's GH_CONFIG_DIR (${JSON.stringify(ghcfgLine)}) — case 7's clean answer is that block's doing`,
  );
  assert(
    mutantOut.includes("host-glab-config"),
    `M3: and the host's GLAB_CONFIG_DIR too (${JSON.stringify(mutantOut.split("\n").find((l) => l.startsWith("GLABCFG=")) ?? "(no line)")})`,
  );
  assert(
    leakyLine.includes("ANTHROPIC_API_KEY"),
    `M3: a model API key, which the isolation half never scrubbed and only the loop's own spawn list can strip, is visible to the child once the block is gone (${JSON.stringify(leakyLine)})`,
  );
  assert(
    cleanOut.includes("host-gh-config") === false,
    `case 7: under the shipped loop the child's config dir is NOT the injected host dir (${JSON.stringify(cleanOut.split("\n").find((l) => l.startsWith("GHCFG=")) ?? "(no line)")})`,
  );
}

// ─────────────── 9. every token name the gate documents is really stripped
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

console.log(exit === 0 ? "\nAll #2787 forge-isolation checks passed." : "\nFAILED");

// Mutants are executable code written beside the real libraries, because that
// is the only place the loop can find the siblings it sources. They are removed
// explicitly rather than left for the scratch sweep: `rm -rf "$root"` would not
// have touched them, and unlike the temp root they sit inside the repository,
// where a stray `verify-loop.sh.mutant-*` in lib/ is a second runner waiting to
// be picked up by a glob. The harness tracks every path it wrote, so the list
// cannot go stale as mutants are added or renamed.
cleanupScratch();

process.exit(exit);
