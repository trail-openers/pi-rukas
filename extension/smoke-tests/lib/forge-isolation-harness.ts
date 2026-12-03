/**
 * Issue #2787 — the rig that makes the forge-isolation canary safe to run.
 *
 * `test-verify-loop-forge-isolation.ts` proves that `lib/verify-forge-isolation.sh`
 * catches a real `gh`/`glab` call, and it proves it by MAKING real call
 * attempts. That is only safe because of what this module builds around every
 * run, so the two files are one mechanism split along a size seam (AGENTS.md
 * §12), not two mechanisms. The canary holds the cases; this holds the
 * environment the cases are run in, the fixtures they run, and the mutants.
 *
 * Three things make a canary that invokes `gh` safe on a host that has a real,
 * authenticated `gh`:
 *
 *   1. `baseEnv` — the ambient environment minus every credential, with `HOME`
 *      repointed into this run's temp dir. `HOME` matters as much as the token
 *      strip: a CLI that loses `GH_CONFIG_DIR` falls back to `$HOME/.config/gh`,
 *      so leaving the real home in place would let a mutant READ the operator's
 *      stored login instead of merely reporting a missing variable.
 *   2. `harnessBin` — a second, independent refusing `gh`/`glab` on PATH standing
 *      BEHIND the loop's shim. Whatever a mutant removes, this shim answers, and
 *      it never forwards, so nothing leaves the host. Its log is also the
 *      evidence the M2 case reads: a line here means a call got past the loop.
 *   3. `ownFakeBin` — a fake a fixture puts in front of PATH itself, which is
 *      the supported way a real test exercises forge code and must keep working
 *      through the loop's prefix.
 *
 * The scrub is a whitelist on purpose. A deny-list of token names to delete
 * would leak the next credential a CI image starts exporting; a whitelist leaks
 * whatever the host adds, and the harness shim covers the residual — no token
 * means no authenticated call. `PATH` is the one exception, and only so the
 * harness shim can be injected before the loop runs.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export const SCRIPT = path.join(import.meta.dirname, "verify-loop.sh");
export const ISOLATION = path.join(import.meta.dirname, "verify-forge-isolation.sh");
/** The record half of the gate (one violation log per job); mutated by the attribution case. */
export const RECORDS = path.join(import.meta.dirname, "verify-forge-records.sh");

/**
 * Every library half a run of `verify-loop.sh` dot-sources, transitively, read out of
 * the files themselves rather than a hand-written roster. A list is a second source of
 * truth for what the loop loads: when a half is split out along the §12 line cap, the
 * list keeps describing the OLD tree, a copied-lib run then dies at a `source` line
 * with "No such file or directory", and every case built on that copy reports a verdict
 * describing nothing. Names are resolved the way bash resolves them — by the exact
 * `. "$(dirname "${BASH_SOURCE[0]}")/NAME"` spelling the halves use.
 */
export function sourcedHalves(entry = "verify-loop.sh", seen = new Set<string>()): string[] {
  if (seen.has(entry)) return [];
  const abs = path.join(import.meta.dirname, entry);
  // A name that does not resolve is RETURNED, not skipped: the copy then fails loudly
  // on a missing file rather than silently running without a half.
  if (!existsSync(abs)) return [entry];
  seen.add(entry);
  const src = readFileSync(abs, "utf8");
  const out = [entry];
  const re = /^\s*\.\s+"\$\(dirname "\$\{BASH_SOURCE\[0\]\}"\)\/(verify-[a-z0-9-]+\.sh)"/gm;
  for (const m of src.matchAll(re)) out.push(...sourcedHalves(m[1], seen));
  return out;
}

/** The shim half the arming half sources: the generator and self-check of the two refusing CLIs. */
export const SHIMS = path.join(import.meta.dirname, "verify-forge-shims.sh");
/** The job pool, which is where each child is handed its own log name. */
export const POOL = path.join(import.meta.dirname, "verify-pool.sh");

export const root = mkdtempSync(path.join(tmpdir(), "forge-iso-"));
/** Where the harness shims record what they were asked to run. */
export const harnessLog = path.join(root, "harness-calls.log");
/** The harness shims — the last line of defence behind the loop's own shim. */
export const harnessBin = path.join(root, "harness-bin");
/** A fake `gh` a fixture puts in front of PATH itself. */
export const ownFakeBin = path.join(root, "own-fake-bin");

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
      "# Last line of defence for the #2787 forge-isolation canary: refuses the",
      "# call and appends one line to the harness log, so a caller can tell that",
      "# THIS shim answered and not the loop's own. Never forwards to a real CLI.",
      `printf 'HARNESS-CALL ${cli} %s\\n' "$*" >>'${harnessLog}'`,
      `echo "HARNESS-CALL ${cli} $*"`,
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
 * (the same name shapes the gate strips, so harness and gate agree), plus the
 * harness shim ahead of the real CLI on PATH.
 *
 * Everything else passes through rather than being whitelisted, because the
 * loop has to start a real `bun`: a whitelist that dropped `BUN_INSTALL` or
 * `XDG_DATA_HOME` makes the runner itself fail, and a canary whose harness is
 * broken is the one shape that must never report green.
 */
export function baseEnvironment(): Record<string, string> {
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
export function ambientCredentialNames(): string[] {
  return Object.keys(process.env)
    .filter((k) => /TOKEN|API_KEY|SECRET|PASSWD|CREDENTIAL/.test(k))
    .sort();
}

/**
 * What the harness shims were asked to run since the last clear. A non-empty
 * answer means a call got past the loop's own shim.
 */
export function harnessCalls(): string {
  return existsSync(harnessLog) ? readFileSync(harnessLog, "utf8").trim() : "";
}

export function clearHarnessLog(): void {
  if (existsSync(harnessLog)) {
    // Truncated, never unlinked: a shared temp root is not this module's to
    // remove, and truncating says the same thing — the next run starts clean.
    writeFileSync(harnessLog, "");
  }
}

/**
 * A token the harness injects into every run, whether or not the host exports
 * one. Case 6 asserts the child sees none of these and M3 asserts it sees them
 * all, so the pair has a fixed, named payload instead of depending on which
 * credentials this particular host happens to hold. The values are
 * unmistakably fake: no real token, in a log, on any host.
 */
export const INJECTED_TOKENS: Record<string, string> = {
  GH_TOKEN: "sentinel-gh-token-not-a-real-credential",
  GITHUB_TOKEN: "sentinel-github-token-not-a-real-credential",
  GLAB_TOKEN: "sentinel-glab-token-not-a-real-credential",
  GITLAB_TOKEN: "sentinel-gitlab-token-not-a-real-credential",
  GH_ENTERPRISE_TOKEN: "sentinel-gh-enterprise-token-not-a-real-credential",
  GITLAB_ACCESS_TOKEN: "sentinel-gitlab-access-token-not-a-real-credential",
  ANTHROPIC_API_KEY: "sentinel-anthropic-key-not-a-real-credential",
  OPENAI_API_KEY: "sentinel-openai-key-not-a-real-credential",
  // Not a vendor name: a shape probe. The gate's first green run leaked
  // `FLINT_KEY` while its enumerated list looked complete, because an
  // SDK-style `<VENDOR>_KEY` was outside every name anyone had written down.
  // This stands in for the whole family, on every host, without this file
  // having to know which vendor a given machine exports.
  CANARY_SENTINEL_KEY: "sentinel-vendor-key-not-a-real-credential",
  CANARY_SENTINEL_SECRET: "sentinel-secret-not-a-real-credential",
};

/** The config dirs the harness injects, so M3 has something to leak. */
export const HOST_GH_CONFIG = path.join(root, "host-gh-config");
export const HOST_GLAB_CONFIG = path.join(root, "host-glab-config");

/**
 * Writes a fixture into the temp root, never into smoke-tests/. A fixture that
 * calls the real `gh` must never be a file a later glob collects and runs
 * outside the loop — that is how the offline suite reached a public repository
 * in the first place.
 */
export function fixture(name: string, source: string): string {
  const f = path.join(root, `${name}.ts`);
  writeFileSync(f, source);
  return f;
}

/** The scratch artefacts this module writes next to the real libraries. */
const scratchFiles: string[] = [];

/**
 * A copy of `target` with the named lines replaced, for the "does this lever
 * actually do the work its case claims?" runs. The shipped file is never
 * edited; the mutant is written beside it.
 *
 * Beside it is load-bearing, not tidiness: `verify-loop.sh` sources its
 * siblings by `dirname ${BASH_SOURCE[0]}`, so a copy in another directory
 * cannot find verify-git-env.sh or verify-forge-isolation.sh and dies at line
 * 148 with "No such file or directory" — which surfaces as a mutant whose
 * fixture "produced no output", not as a broken build.
 *
 * The tag is part of the filename because two mutants of the same source
 * writing to one path silently overwrote each other: a case believed to run the
 * deleted-check loop was really running whichever mutant was built last, and
 * reported a verdict describing a different build than its own name.
 */
export function mutate(target: string, replacements: [string, string][], tag: string): string {
  const src = readFileSync(target, "utf8");
  let out = src;
  for (const [from, to] of replacements) {
    // The occurrence count is asserted against the ORIGINAL, and a mis-anchored
    // anchor is what this catches: an anchor that matches a comment or another
    // indentation level builds an UNMUTATED copy, and every conclusion drawn
    // from that copy describes the shipped file while claiming to describe a
    // mutant. Callers still compare bytes (`readFileSync(mutant) !==
    // readFileSync(target)`) because this cannot catch an anchor that matches
    // exactly one WRONG line.
    const hits = src.split(from).length - 1;
    if (hits !== 1) {
      throw new Error(
        `mutant source: '${from.slice(0, 48)}…' occurs ${hits}× in ${path.basename(target)}, expected 1`,
      );
    }
    out = out.replace(from, to);
  }
  const outPath = `${target}.mutant-${tag}`;
  writeFileSync(outPath, out, { mode: 0o755 });
  scratchFiles.push(outPath);
  return outPath;
}

/**
 * A runner that sources a copy of the ISOLATION half and then runs a test.
 * That file is a library the loop sources, not a program: run bare it defines
 * the exports and exits without starting anything, so every assertion against
 * its output would read "(no line)" — the shape of a check that cannot fail.
 * This reproduces only the loop's `set -u` and the sourcing, and leaves the run
 * to `bun`.
 */
export function isoRunner(mutant: string): string {
  const p = `${mutant}.iso-runner`;
  writeFileSync(
    p,
    ["#!/usr/bin/env bash", "set -u", `. "${mutant}"`, 'bun run "$@"', ""].join("\n"),
    { mode: 0o755 },
  );
  scratchFiles.push(p);
  return p;
}

/**
 * A copy of the LOOP that sources a given isolation file instead of the shipped
 * one. Needed when a case is about what a TEST CHILD sees — a real test has to
 * execute, and only the loop runs tests. Passing the shipped isolation file
 * means the only thing under test is whether the loop carries the export
 * through to the child.
 */
export function loopSourcing(isolation: string): string {
  const src = readFileSync(SCRIPT, "utf8");
  const needle = '. "$(dirname "${BASH_SOURCE[0]}")/verify-forge-isolation.sh"';
  if (src.split(needle).length - 1 !== 1) {
    throw new Error("could not find the loop's isolation source line to redirect it");
  }
  const outPath = `${SCRIPT}.sources-${path.basename(isolation)}`;
  writeFileSync(outPath, src.replace(needle, `. "${isolation}"`), { mode: 0o755 });
  scratchFiles.push(outPath);
  return outPath;
}

/**
 * Removes every scratch artefact this module wrote. Mutants are executable
 * code sitting beside the real libraries, where the loop can find them, so they
 * are named file by file rather than left to a temp sweep: a stray
 * `verify-loop.sh.mutant-*` in lib/ is a second runner waiting to be picked up
 * by a glob, and unlike the temp root it is inside the repository.
 */
export function cleanupScratch(): void {
  for (const p of scratchFiles) {
    try {
      rmSync(p);
    } catch {
      /* never built, or already gone */
    }
  }
}

// ────────────────────────────────────────────────────────── the fixtures
//
// Each is a tiny offline "test" the loop runs. They live here rather than in
// the canary because they are rig, not cases: their job is to perform the one
// action a case is about, and the canary's job is to judge what the loop did
// about it.

/**
 * The shape that posted handoff comments on public issues of this repository:
 * a test child that calls `gh api user` through child_process.
 */
export const CALLER_FIXTURE = fixture(
  "calls-forge",
  [
    'import { spawnSync } from "node:child_process";',
    'const r = spawnSync("gh", ["api", "user"], { encoding: "utf8" });',
    'const first = (line: string) => line.split("\\n")[0];',
    "console.log('STATUS=' + r.status + ' OUT=' + first(r.stdout ?? '') + ' ERR=' + first(r.stderr ?? ''));",
    "",
  ].join("\n"),
);

/**
 * The availability probe a dozen offline tests make, which must keep working.
 * Being answered means the REAL CLI ran — the real gh prints its version
 * banner — so a shim that exits 0 with nothing, or a probe that silently fell
 * through to the harness, is not a working probe and fails here.
 */
export const PROBE_FIXTURE = fixture(
  "probes-forge",
  [
    'import { spawnSync } from "node:child_process";',
    'const r = spawnSync("gh", ["--version"], { encoding: "utf8" });',
    "console.log('PROBE=' + r.status);",
    "if (!/gh version/.test(r.stdout ?? '')) { console.error('probe not answered by the real CLI: ' + JSON.stringify(r.stdout)); process.exit(1); }",
    "if (r.status !== 0) { console.error('probe refused'); process.exit(1); }",
    "",
  ].join("\n"),
);

/**
 * The supported way a test exercises forge code: its own fake, first on PATH.
 * The loop's prefix must not break this, or the gate would force every forge
 * test to be deleted rather than isolated.
 */
export const OWN_FAKE_FIXTURE = fixture(
  "own-fake-forge",
  [
    'import { spawnSync } from "node:child_process";',
    `const PATH_FAKE = ${JSON.stringify(ownFakeBin)};`,
    "const env = { ...process.env, PATH: PATH_FAKE + ':' + process.env.PATH };",
    'const r = spawnSync("gh", ["issue", "comment", "1", "--body", "x"], { encoding: "utf8", env });',
    "if (r.status !== 0) { console.error('own fake refused'); process.exit(1); }",
    "console.log('OWN=' + (r.stdout ?? '').trim());",
    "",
  ].join("\n"),
);

/**
 * Reports every credential-shaped name the child can still see, plus the two
 * forge config dirs.
 *
 * `watchlist` is passed IN rather than hardcoded: the probe used to carry its
 * own list of names, which proved only that eight names this file had chosen
 * did not leak — not that the names the gate actually strips do not leak.
 * Adding a name to `VERIFY_FORGE_TOKEN_VARS` and forgetting the test, or the
 * reverse, then passed silently.
 *
 * The bodies are plain concatenation, not template literals: inside this outer
 * string a backtick-delimited `${x}` is interpolated by THIS file at build
 * time, so the fixtures came out reading undeclared identifiers and printed
 * nothing at all — the "(no line)" shape every assertion below had to catch.
 */
export function envProbeFixture(watchlist: string[]): string {
  return fixture(
    "env-probe",
    [
      `const TOKEN_WATCHLIST = ${JSON.stringify(watchlist)};`,
      "const names = Object.keys(process.env).filter(",
      // Each credential shape is its own alternative rather than a nested one.
      // An earlier version had `TOKEN|API_KEY|SECRET|...` and called the run
      // clean while `FLINT_KEY` sat in the child's environment: `API_KEY` only
      // matches that exact prefix, so a plain `<NAME>_KEY` — the shape most
      // vendor SDKs actually use — was invisible to a probe whose whole claim is
      // "nothing credential-shaped survived". `KEY` subsumes `API_KEY`; the
      // alternatives are kept distinct so a rename of one family cannot quietly
      // drop out of the check.
      "  (k) => /TOKEN|KEY|SECRET|PASSWD|PASSWORD|CREDENTIAL|AUTH/.test(k) || /_CONFIG_DIR$/.test(k),",
      ");",
      "console.log('LEAKY=' + names.sort().join(','));",
      "console.log('TOKENS=' + names.filter((n) => !/_CONFIG_DIR$/.test(n)).length);",
      // The gate's own token list, echoed back verbatim. An assertion that only
      // counts leaked credentials cannot tell "none of them leaked" from "that
      // family was never checked" — it passes for free once list and probe drift.
      "console.log('TOKENNAMES=' + TOKEN_WATCHLIST.filter((n) => n in process.env).join(','));",
      "console.log('GHCFG=' + (process.env.GH_CONFIG_DIR ?? '(unset)'));",
      "console.log('GLABCFG=' + (process.env.GLAB_CONFIG_DIR ?? '(unset)'));",
      "",
    ].join("\n"),
  );
}

/**
 * Reports the two forge config dirs and whether each is EMPTY. Empty is the
 * claim: a dir that exists but still holds the operator's `hosts.yml` isolates
 * nothing, so a case that only asserted the variable was SET would pass on a
 * gate that exported the real path.
 */
export const CFG_PROBE_FIXTURE = fixture(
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

/** A test that does nothing forge-shaped at all — the control in case 8. */
export const CLEAN_FIXTURE = fixture("clean", 'console.log("clean");\n');

/**
 * A fixture that runs one argv shape per listed CLI call and reports each exit code.
 *
 * The read/write classification cases need a fixture that makes SEVERAL calls in one
 * job: the classification is the shim's act, and a single call per fixture cannot say
 * whether one refused shape was tallied as a read while another failed the run. The
 * argv is passed in rather than written here so the cases name the shapes they judge
 * — a fixture that carried its own list would let the two drift apart.
 *
 * The calls run through the loop's own refusing shim: `env` here is the child's
 * environment unchanged, so the PATH prefix the gate armed is what answers. Nothing
 * in this file forwards to a real CLI, and the harness shim behind it never does.
 */
export function shapeFixture(name: string, calls: string[][]): string {
  return fixture(
    name,
    [
      'import { spawnSync } from "node:child_process";',
      `const CALLS: string[][] = ${JSON.stringify(calls)};`,
      "for (const argv of CALLS) {",
      "  const r = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8' });",
      "  console.log('CALL ' + argv.join(' ') + ' => ' + r.status);",
      "}",
      "",
    ].join("\n"),
  );
}

// ─────────────────────────────────────────────────────────── the run drivers
//
// Every case in the canary starts by running something, and these three
// functions are the only places that do. They live with the rig rather than in
// the canary because they are where the safety of a run is decided: `baseEnv` is
// applied here, so no case can forget it, and a case that wanted to run a
// fixture with a credential in the environment would have to pass one in by
// name — which is exactly what the M3 case does, deliberately, with sentinels.

/** Runs the loop (or a mutated copy of it) over the given fixture files. */
export function runLoop(files: string[], loop: string = SCRIPT, env?: Record<string, string>) {
  clearHarnessLog();
  return spawnSync("bash", [loop, ...files], {
    cwd: path.join(import.meta.dirname, ".."),
    encoding: "utf8",
    env: env ?? { ...baseEnvironment() },
    timeout: 120_000,
  });
}

/**
 * Runs a fixture under a mutated ISOLATION half, via the sourcing driver.
 * Only sound for a mutant that keeps the loop's other structure intact — see
 * `isoRunner` for why the library needs a driver at all.
 */
export function runIsolation(files: string[], isolation: string, env?: Record<string, string>) {
  return runLoop(files, isoRunner(isolation), env);
}
