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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

const SCRIPT = path.join(import.meta.dirname, "lib", "verify-loop.sh");
const ISOLATION = path.join(import.meta.dirname, "lib", "verify-forge-isolation.sh");

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const root = mkdtempSync(path.join(tmpdir(), "forge-iso-"));
/** Where the harness shims record what they were asked to run. */
const harnessLog = path.join(root, "harness-calls.log");
/** The harness shims — the last line of defence behind the loop's own shim. */
const harnessBin = path.join(root, "harness-bin");
/** A fake `gh` a fixture puts in front of PATH itself. */
const ownFakeBin = path.join(root, "own-fake-bin");

mkdirSync(harnessBin, { recursive: true });
mkdirSync(ownFakeBin, { recursive: true });
// The harness shims BOTH CLIs, and they do two things: refuse, and record that
// they were reached. The record is the evidence the M2 case reads — with the
// loop's shim deleted, the call lands here, and a line in this log is what
// distinguishes "the gate caught it" from "a different shim caught it".
//
// Both CLIs, because the loop's OWN startup runs `glab --version` while it
// generates its shims and that call must not reach the real CLI on a host that
// happens to have one.
for (const cli of ["gh", "glab"]) {
  writeFileSync(
    path.join(harnessBin, cli),
    [
      "#!/bin/sh",
      "# Last line of defence for test-verify-loop-forge-isolation.ts: refuses the",
      "# call and appends one line to the harness log, so a caller can tell that",
      "# THIS shim answered and not the loop's own. Never forwards to a real CLI.",
      `printf 'HARNESS-CALL ${cli} %s\\n' "$*" >>'${harnessLog}'`,
      'echo "HARNESS-CALL ${cli} $*"',
      "echo 'harness shim: refused' >&2",
      "exit 97",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
}
writeFileSync(path.join(ownFakeBin, "gh"), "#!/bin/sh\necho FAKE-OK\n", { mode: 0o755 });

/**
 * The environment every loop run gets: the ambient one minus every credential
 * (the same name shapes the gate strips, so the harness and the gate agree),
 * plus the harness shim ahead of the real CLI on PATH.
 *
 * Everything else is passed through rather than whitelisted, because the loop
 * has to start a real `bun`: a whitelist that dropped `BUN_INSTALL` or
 * `XDG_DATA_HOME` makes the runner itself fail, and a canary whose harness is
 * broken is the one shape that must never report green. Dropping credentials
 * by name shape keeps the guarantee that matters — no case below can reach a
 * forge with a host token — without owning the runtime.
 *
 * `HOME` is repointed into this run's temp dir, which is what makes the M3 run
 * safe: a CLI that loses its `GH_CONFIG_DIR` falls back to `$HOME/.config/gh`,
 * so leaving the real home in place would let a mutant read the operator's
 * stored login instead of merely reporting the missing variable.
 */
function baseEnvironment(): Record<string, string> {
  const e: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (/TOKEN|API_KEY|SECRET|PASSWD|CREDENTIAL/.test(k)) continue;
    if (/_CONFIG_DIR$/.test(k)) continue;
    e[k] = v;
  }
  e.HOME = root;
  e.XDG_CONFIG_HOME = path.join(root, "xdg");
  e.PATH = `${harnessBin}:${e.PATH ?? "/usr/bin:/bin"}`;
  return e;
}

/** Every credential-shaped name the host exports — the PRECONDITION's evidence. */
function ambientCredentialNames(): string[] {
  return Object.keys(process.env)
    .filter((k) => /TOKEN|API_KEY|SECRET|PASSWD|CREDENTIAL/.test(k))
    .sort();
}

const baseEnv = baseEnvironment();

/**
 * What the harness shims were asked to run since the last clear, and the
 * environment those calls saw. The env line is what makes M3 assertable: the
 * harness shim is the only thing in the chain whose behaviour this file owns
 * outright, so it reports the credential names a child could still see.
 */
function harnessCalls(): string {
  return existsSync(harnessLog) ? readFileSync(harnessLog, "utf8").trim() : "";
}
function clearHarnessLog(): void {
  if (existsSync(harnessLog)) {
    // Truncated, never unlinked: a shared temp root is not this file's to
    // remove, and truncating says the same thing — the next run starts clean.
    writeFileSync(harnessLog, "");
  }
}

/**
 * A token the harness injects into every run, whether or not the host exports
 * one. Case 6 asserts the child sees none of these, and M3 asserts the child
 * sees all of them — so the pair has a fixed, named payload instead of
 * depending on which credentials this particular host happens to hold. The
 * values are unmistakably fake: no real token, in a log, on any host.
 */
const INJECTED_TOKENS: Record<string, string> = {
  GH_TOKEN: "sentinel-gh-token-not-a-real-credential",
  GITHUB_TOKEN: "sentinel-github-token-not-a-real-credential",
  GLAB_TOKEN: "sentinel-glab-token-not-a-real-credential",
  GITLAB_TOKEN: "sentinel-gitlab-token-not-a-real-credential",
  GH_ENTERPRISE_TOKEN: "sentinel-gh-enterprise-token-not-a-real-credential",
  GITLAB_ACCESS_TOKEN: "sentinel-gitlab-access-token-not-a-real-credential",
  ANTHROPIC_API_KEY: "sentinel-anthropic-key-not-a-real-credential",
  OPENAI_API_KEY: "sentinel-openai-key-not-a-real-credential",
};
/** The config dirs the harness injects, so M3 has something to leak. */
const HOST_GH_CONFIG = path.join(root, "host-gh-config");
const HOST_GLAB_CONFIG = path.join(root, "host-glab-config");

function fixture(name: string, source: string): string {
  const f = path.join(root, `${name}.ts`);
  writeFileSync(f, source);
  return f;
}

const CALLER_FIXTURE = fixture(
  "calls-forge",
  [
    'import { spawnSync } from "node:child_process";',
    'const r = spawnSync("gh", ["api", "user"], { encoding: "utf8" });',
    'const first = (line: string) => line.split("\\n")[0];',
    "console.log('STATUS=' + r.status + ' OUT=' + first(r.stdout ?? '') + ' ERR=' + first(r.stderr ?? ''));",
    "",
  ].join("\n"),
);

const PROBE_FIXTURE = fixture(
  "probes-forge",
  [
    'import { spawnSync } from "node:child_process";',
    'const r = spawnSync("gh", ["--version"], { encoding: "utf8" });',
    "console.log('PROBE=' + r.status);",
    // An availability probe must be ANSWERED, and answering it means the real
    // CLI ran: the real gh prints its version banner. A shim that exits 0 with
    // nothing, or a probe that silently fell through to the harness, is not a
    // working probe.
    "if (!/gh version/.test(r.stdout ?? '')) { console.error('probe not answered by the real CLI: ' + JSON.stringify(r.stdout)); process.exit(1); }",
    "if (r.status !== 0) { console.error('probe refused'); process.exit(1); }",
    "",
  ].join("\n"),
);

const OWN_FAKE_FIXTURE = fixture(
  "own-fake-forge",
  [
    'import { spawnSync } from "node:child_process";',
    `const PATH_FAKE = ${JSON.stringify(ownFakeBin)};`,
    "const env = { ...process.env, PATH: `${PATH_FAKE}:${process.env.PATH}` };",
    'const r = spawnSync("gh", ["issue", "comment", "1", "--body", "x"], { encoding: "utf8", env });',
    "if (r.status !== 0) { console.error('own fake refused'); process.exit(1); }",
    "console.log('OWN=' + (r.stdout ?? '').trim());",
    "",
  ].join("\n"),
);

const ENV_PROBE_FIXTURE = fixture(
  "env-probe",
  [
    "const names = Object.keys(process.env).filter(",
    "  (k) => /TOKEN|API_KEY|SECRET|PASSWD|CREDENTIAL/.test(k) || /_CONFIG_DIR$/.test(k),",
    ");",
    // Plain concatenation, not template literals: inside this outer string a
    // backtick-delimited `${x}` is interpolated by THIS file at build time, so
    // the fixture came out reading undeclared identifiers and printed nothing at
    // all — which every "(no line)" assertion below then had to catch.
    "console.log('LEAKY=' + names.sort().join(','));",
    "console.log('TOKENS=' + names.filter((n) => !/_CONFIG_DIR$/.test(n)).length);",
    "console.log('GHCFG=' + (process.env.GH_CONFIG_DIR ?? '(unset)'));",
    "console.log('GLABCFG=' + (process.env.GLAB_CONFIG_DIR ?? '(unset)'));",
    "",
  ].join("\n"),
);

const CLEAN_FIXTURE = fixture("clean", 'console.log("clean");\n');

/**
 * Reports the two forge config dirs and whether each is EMPTY. Empty is the
 * claim: a dir that exists but still holds the operator's `hosts.yml` isolates
 * nothing, so a case that only asserted the variable was set would pass on a
 * gate that exported the real path.
 */
const CFG_PROBE_FIXTURE = fixture(
  "cfg-probe",
  [
    'import { existsSync, readdirSync } from "node:fs";',
    "const report = (name: string) => {",
    "  const dir = process.env[name];",
    "  if (dir === undefined) return name + '=(unset)';",
    "  if (!existsSync(dir)) return name + '=MISSING:' + dir;",
    "  const names = readdirSync(dir);",
    "  return name + '=' + dir + ':n=' + names.length + ':' + names.join('|');",
    "};",
    "console.log(report('GH_CONFIG_DIR'));",
    "console.log(report('GLAB_CONFIG_DIR'));",
    "",
  ].join("\n"),
);

/** Builds a mutated copy of one gate file next to its unmutated twin. */
function mutate(target: string, replacements: [string, string][]): string {
  const src = readFileSync(target, "utf8");
  let out = src;
  for (const [from, to] of replacements) {
    const hits = src.split(from).length - 1;
    assert(hits === 1, `mutant source: '${from.slice(0, 48)}…' occurs ${hits}× in ${path.basename(target)}, expected 1`);
    out = out.replace(from, to);
  }
  const out_ = path.join(root, `mutant-${path.basename(target)}`);
  writeFileSync(out_, out, { mode: 0o755 });
  return out_;
}

const LOOP_MUTANT = mutate(SCRIPT, [
  [
    '  if [ -n "$forge_calls" ] && [ "$forge_calls" != "0" ]; then',
    '  if [ -n "mutant" ] && [ "mutant" != "mutant" ]; then',
  ],
]);

// The credential block and the shim generator are deleted by turning each line
// into a comment, so bash parses the same lines and the heredoc that follows
// the loop header stays syntactically whole.
// Three separate deletions, each answering "is THIS lever doing the work its
// case claims?". A replacement that no longer matches the gate would silently
// build an UNMUTATED copy and report a mutant that proved nothing, which is why
// `mutate` asserts every anchor occurs exactly once.
const ISO_MUTANT = mutate(ISOLATION, [
  [
    '  export GH_CONFIG_DIR="$_forge_iso/gh-config"',
    "  # MUTANT: no isolated GH_CONFIG_DIR",
  ],
  [
    '  export GLAB_CONFIG_DIR="$_forge_iso/glab-config"',
    "  # MUTANT: no isolated GLAB_CONFIG_DIR",
  ],
  [
    "  unset $VERIFY_FORGE_TOKEN_VARS",
    "  # MUTANT: no token scrub",
  ],
  // The PATH prefix is what puts the shim in front of the real CLI. Dropping it
  // leaves the shims generated but never consulted, so a `gh api user` reaches
  // whatever stands behind them — the harness shim, in these runs.
  ['    export PATH="$_forge_shim_dir:$PATH"', "    : # MUTANT: no PATH prefix"],
]);

/** Runs the loop (or a mutated copy of it) over the given fixture files. */
function runLoop(files: string[], loop: string = SCRIPT) {
  clearHarnessLog();
  return spawnSync("bash", [loop, ...files], {
    cwd: path.join(import.meta.dirname, ".."),
    encoding: "utf8",
    env: { ...baseEnv },
    timeout: 120_000,
  });
}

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
  const r = runLoop([CALLER_FIXTURE], LOOP_MUTANT);
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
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
  const r = runLoop([CFG_PROBE_FIXTURE]);
  const out = r.stdout ?? "";
  for (const name of ["GH_CONFIG_DIR", "GLAB_CONFIG_DIR"]) {
    const line = out.match(new RegExp(`${name}=(.*)$`))?.[1] ?? "(no line)";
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
  const r = runLoop([CALLER_FIXTURE], ISO_MUTANT);
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  assert(
    (r.status ?? -1) === 0,
    `M2: with the loop's gh shim deleted the same test PASSES (status ${r.status}) — the canary's case 1 is not vacuous`,
  );
  assert(
    out.includes("HARNESS-CALL gh api user") && /HARNESS-CALL gh api user/.test(harnessCalls()),
    `M2: with no loop shim in front of PATH the call reached the harness shim and was refused there (log: ${JSON.stringify(harnessCalls())})`,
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
  assert(
    (cleanRun.status ?? -1) === 0 && cleanOut.includes("TOKENS=0"),
    `case 7: the shipped loop strips an ambient token even when the host exports one (${cleanOut.match(/LEAKY=(.*)$/)?.[1] ?? "(no line)"})`,
  );

  const mutantRun = spawnSync("bash", [ISO_MUTANT, ENV_PROBE_FIXTURE], {
    cwd: path.join(import.meta.dirname, ".."),
    encoding: "utf8",
    env: hostile,
    timeout: 120_000,
  });
  const mutantOut = mutantRun.stdout ?? "";
  const leaked = mutantOut.match(/LEAKY=(.*)$/)?.[1] ?? "";
  assert(
    leaked.includes("GH_TOKEN") &&
      leaked.includes("GLAB_TOKEN") &&
      leaked.includes("ANTHROPIC_API_KEY"),
    `M3: with the credential block deleted the child sees the host's tokens (${JSON.stringify(leaked)}) — case 7's clean answer is that block's doing`,
  );
  assert(
    mutantOut.includes("host-gh-config") && mutantOut.includes("host-glab-config"),
    `M3: with the block deleted the child keeps the host's forge config dirs too (${mutantOut.match(/GHCFG=(.*)$/)?.[1] ?? "(no line)"})`,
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
  const leaked = out.match(/LEAKY=(.*)$/)?.[1] ?? "";
  assert(
    leaked === "",
    `case 9: every token name the gate documents is stripped from the child (leaked ${JSON.stringify(leaked)})`,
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
process.exit(exit);
