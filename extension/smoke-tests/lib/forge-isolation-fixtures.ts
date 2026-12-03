/**
 * Issue #2787 — the fixtures the forge-isolation canary runs.
 *
 * Split out of `forge-isolation-harness.ts` along the seam its own jsdoc already named:
 * the harness holds the ENVIRONMENT a case runs in (the credential scrub, the harness
 * shims, the mutants); this holds the tiny offline "tests" the loop is pointed at. Each
 * fixture's job is to perform the one action a case is about and nothing else — no
 * assertion, no verdict — so the two halves never need each other's contracts.
 *
 * `root` and `ownFakeBin` are passed in rather than re-derived here: the fixtures must
 * land in the SAME scratch tree the harness points `HOME` at and its cleanup sweep
 * removes, and a second `mkdtempSync` would scatter them where nobody cleans.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";

export interface ForgeFixtures {
  CALLER_FIXTURE: string;
  PROBE_FIXTURE: string;
  OWN_FAKE_FIXTURE: string;
  CFG_PROBE_FIXTURE: string;
  CLEAN_FIXTURE: string;
  fixture: (name: string, source: string) => string;
  envProbeFixture: (watchlist: string[]) => string;
  shapeFixture: (name: string, calls: string[][]) => string;
}

export function buildFixtures(root: string, ownFakeBin: string): ForgeFixtures {
  const fixture = (name: string, source: string): string => {
    const f = path.join(root, `${name}.ts`);
    writeFileSync(f, source);
    return f;
  };

  /**
   * The shape that posted handoff comments on public issues of this repository:
   * a test child that calls `gh api user` through child_process.
   */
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

  /**
   * The availability probe a dozen offline tests make, which must keep working.
   * Being answered means the REAL CLI ran — the real gh prints its version
   * banner — so a shim that exits 0 with nothing, or a probe that silently fell
   * through to the harness, is not a working probe and fails here.
   */
  const PROBE_FIXTURE = fixture(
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
  const OWN_FAKE_FIXTURE = fixture(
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
   * string a backtick-delimited interpolation is evaluated by THIS file at build
   * time, so the fixtures came out reading undeclared identifiers and printed
   * nothing at all — the "(no line)" shape every assertion below had to catch.
   */
  function envProbeFixture(watchlist: string[]): string {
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

  /** A test that does nothing forge-shaped at all — the control in case 8. */
  const CLEAN_FIXTURE = fixture("clean", 'console.log("clean");\n');

  /**
   * A fixture that runs one argv shape per listed CLI call and reports each exit code.
   *
   * The read/write classification cases need a fixture that makes SEVERAL calls in one
   * job: the classification is the shim's act, and a single call per fixture cannot say
   * whether one refused shape was tallied as a read while another failed the run. The
   * argv is passed in rather than written here so the cases name the shapes they judge
   * — a fixture that carried its own list would let the two drift apart.
   *
   * The calls run through the loop's own refusing shim: `env` there is the child's
   * environment unchanged, so the PATH prefix the gate armed is what answers. Nothing
   * here forwards to a real CLI, and the harness shim behind it never does.
   *
   * Each call's line is prefixed with a word the LOOP never prints. The loop emits
   * FORGE-CALL, FORGE-READ, FAILED and TIME lines of its own, and a case that searched
   * this fixture's stdout for the token it was judging found the fixture's own echo
   * instead and concluded, wrongly, that a mutant had attributed the call. `call N =>
   * rc` is readable and collides with nothing the gate emits.
   */
  function shapeFixture(name: string, calls: string[][]): string {
    return fixture(
      name,
      [
        'import { spawnSync } from "node:child_process";',
        `const CALLS: string[][] = ${JSON.stringify(calls)};`,
        "for (let i = 0; i < CALLS.length; i++) {",
        "  const argv = CALLS[i];",
        "  const r = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8' });",
        "  console.log('call ' + i + ' => ' + r.status);",
        "}",
        "",
      ].join("\n"),
    );
  }

  return {
    CALLER_FIXTURE,
    PROBE_FIXTURE,
    OWN_FAKE_FIXTURE,
    CFG_PROBE_FIXTURE,
    CLEAN_FIXTURE,
    fixture,
    envProbeFixture,
    shapeFixture,
  };
}
