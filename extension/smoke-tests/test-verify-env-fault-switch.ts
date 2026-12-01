#!/usr/bin/env bun
/**
 * #2679 — the consolidated run's ENVIRONMENT, and what each arm of the switch
 * (`PI_ENSEMBLE_VERIFY_ENV_FAULT`) is allowed to do.
 *
 * The two failures this pins are the two the field shape produced:
 *
 *   - the consolidated probe resolved the project command's executables off
 *     `PATH`, so a system interpreter (a different minor version than the
 *     lockfile environment, or a stale symlink to a deleted worktree) was
 *     judged instead of the worktree's own environment;
 *   - run1 and run2 of one gate ran with DIFFERENT environments, which would
 *     make the flake re-run a second, different gate whose pass says nothing
 *     about the run it re-ran.
 *
 * What is asserted, and how:
 *
 *   - the resolver's `{env, interpreter}` for a worktree that HAS a `.venv`
 *     (its `bin` first on `PATH`, `VIRTUAL_ENV` pinned) and for one that has
 *     none — the skip must be silent, never a new failure, because a project
 *     with no virtualenv keeps today's resolution byte for byte;
 *   - the probe's real `{cwd, env}` pair, observed on the counted executor over
 *     REAL git: the cwd stays `repoRoot` (the cherry-picked tree the gate
 *     exists to judge) while the env comes from the named source worktree —
 *     those are deliberately two different trees, and the pair is what the
 *     counted executor actually received, not what a caller claims it passed;
 *   - run1 and run2 carry the identical pair.
 *
 * The switch's off arm is byte-identical to the base: the pair the executor
 * receives on both runs, and the executed failure stream.
 *
 * Offline: temp git repos, a stub verify command, no interpreter needed.
 */
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { DriverContext } from "../src/work-driver-context.ts";
import { runConsolidatedVerify } from "../src/work-driver-consolidated-verify.ts";
import { rerunConsolidatedVerifyOnce } from "../src/work-driver-verify-flake.ts";
import { verifyChildEnv } from "../src/work-driver-verify-cmd.ts";
import {
  VERIFY_ENV_FAULT_ENV,
  verifyEnvFaultEnabled,
} from "../src/work-driver-verify-env-fault-switch.ts";
import { resolveVerifyEnv } from "../src/work-driver-verify-env-fault.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { withEnv } from "./lib/verify-pytest-switch.ts";
import { commitIn, fixture } from "./test-work-driver-verify-consolidated.ts";

const execFileP = promisify(execFile);

gitTestEnv();

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const root = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "pi-ens-2679-env-"));
const VERIFY_CMD = "sh -c 'echo run >> never-written.txt'";

/** A worktree-local environment: a `.venv` with a `bin` holding a stub interpreter. */
function makeVenv(tree: string, opts: { bin?: boolean } = {}): string {
  const venv = path.join(tree, ".venv");
  mkdirSync(venv, { recursive: true });
  writeFileSync(path.join(venv, "pyvenv.cfg"), "home = /usr/bin\n");
  if (opts.bin !== false) {
    mkdirSync(path.join(venv, "bin"), { recursive: true });
    writeFileSync(path.join(venv, "bin", "python3"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  }
  return venv;
}

/** A counted run: the pair the executor actually received. */
interface CountedRun {
  cwd: string;
  cmd: string;
  env?: NodeJS.ProcessEnv;
}

/**
 * Real git, a counted verify command. The counter keeps the executor's actual
 * `{cwd, env}` pair — the assertion is about what the run was handed, never
 * about what a caller says it passed. Both forms of the git branch run for real
 * (#1279: driver git calls arrive as `{argv}`, and a fake that runs the bare
 * `cmd` through a shell turns one into a usage error) and both keep the
 * sanctioned test env under the caller's own keys, so the probe's pinned
 * project environment can retarget the project command and never the driver's
 * own git reads.
 */
function countingExec(
  runs: CountedRun[],
  opts: { fail?: boolean; onCall?: () => void } = {},
): NonNullable<DriverContext["verifyExecFn"]> {
  return async (cmd, o) => {
    if (cmd === VERIFY_CMD) {
      runs.push({ cwd: o?.cwd ?? "?", cmd, env: o?.env });
      opts.onCall?.();
      if (opts.fail) {
        throw Object.assign(new Error("verify command exited non-zero"), {
          stdout: "",
          stderr: "✗ verify asserted\n",
        });
      }
      return { stdout: "" };
    }
    // `shell` is the caller's interpreter choice for the string form and is
    // never an execFile option: with it set, execFile joins its argv into one
    // string for that shell (#1981).
    const { shell, argv, ...rest } = o ?? {};
    const env = rest.env ? { ...gitTestEnv(), ...rest.env } : gitTestEnv();
    const maxBuffer = rest.maxBuffer ?? 8 * 1024 * 1024;
    const { stdout } = argv
      ? await execFileP(cmd, argv, { cwd: rest.cwd, maxBuffer, env })
      : await execFileP(shell ?? "/bin/sh", ["-c", cmd], { cwd: rest.cwd, maxBuffer, env });
    return { stdout };
  };
}

/** A two-workstream cycle with committed work on both sides. */
async function cycle(name: string) {
  const f = await fixture(root, name, ["a", "b"], {
    "file-a.ts": "export const a = 1;\n",
    "file-b.ts": "export const b = 2;\n",
  });
  writeFileSync(path.join(f.worktrees.a as string, "a.txt"), "a\n");
  await commitIn(f.worktrees.a as string, "task-a");
  writeFileSync(path.join(f.worktrees.b as string, "b.txt"), "b\n");
  await commitIn(f.worktrees.b as string, "task-b");
  return f;
}

const BASE_ENV = { PATH: "/usr/bin:/bin", HOME: "/home/op" };
const always = () => true;

try {
  // ─────────────────────────────────────────────────────────────────────────
  // 1. The resolver's truth table.
  {
    const wt = mkdtempSync(path.join(root, "wt-"));
    const venv = makeVenv(wt);
    const r = resolveVerifyEnv({ ...BASE_ENV }, wt, always);
    assert(
      r.env.PATH === `${venv}/bin:/usr/bin:/bin`,
      `AC1: the worktree's own bin is FIRST on PATH (got: ${r.env.PATH})`,
    );
    assert(r.env.VIRTUAL_ENV === venv, "VIRTUAL_ENV is pinned to the worktree's environment");
    assert(
      r.interpreter === `${venv}/bin`,
      `the interpreter names the resolved bin dir (got: ${r.interpreter})`,
    );
    assert(
      r.env.HOME === "/home/op",
      "the rest of the scrubbed child env is untouched — the pin is an addition, not a rebuild",
    );

    const bare = mkdtempSync(path.join(root, "bare-"));
    // `never` for the tree probes below: the cases ask what the resolver does
    // with an environment that is NOT there, so the filesystem must not be
    // allowed to answer for them (an earlier case already built a real .venv
    // under the same parent).
    const never = () => false;
    // The SAME object, not an equal one: a copy would make this assertion
    // unfalsifiable, and "skipped" has to mean the child env was not rebuilt.
    const noVenv = resolveVerifyEnv(BASE_ENV, bare, never);
    assert(
      noVenv.env === BASE_ENV && noVenv.interpreter === "PATH",
      "a tree with no .venv keeps PATH resolution and the SAME env object — skipped, not failed",
    );

    const empty = mkdtempSync(path.join(root, "empty-"));
    mkdirSync(path.join(empty, ".venv"), { recursive: true });
    assert(
      resolveVerifyEnv(BASE_ENV, empty, never).env === BASE_ENV,
      "an EMPTY .venv is not an environment — no pin is built from a dir with nothing in it",
    );
    // The real filesystem probe agrees: an empty dir is not a usable env.
    assert(
      resolveVerifyEnv(BASE_ENV, empty).env === BASE_ENV,
      "the real probe also refuses an empty .venv (the injected answer is not doing the work)",
    );

    assert(
      resolveVerifyEnv(BASE_ENV, "/does/not/exist", () => {
        throw new Error("EACCES");
      }).env === BASE_ENV,
      "a probe that throws drops the pin rather than rejecting the verify step",
    );
    assert(
      resolveVerifyEnv(BASE_ENV, undefined, always).env === BASE_ENV,
      "no named source worktree → the base behaviour, never a guessed tree",
    );

    const nobin = mkdtempSync(path.join(root, "nobin-"));
    makeVenv(nobin, { bin: false });
    assert(
      resolveVerifyEnv(BASE_ENV, nobin, (abs) => !abs.endsWith("/bin")).env === BASE_ENV,
      "a .venv with no bin/ resolves nothing — an interpreter cannot live there",
    );

    const real = resolveVerifyEnv({ ...BASE_ENV }, wt);
    assert(
      real.env.PATH?.startsWith(`${venv}/bin:`) === true,
      "the default probe reads the real filesystem (no injected answer)",
    );
    assert(
      resolveVerifyEnv(BASE_ENV, wt, () => {
        throw new Error("EIO");
      }).env === BASE_ENV,
      "a probe that throws on a tree that DOES have an env still drops the pin",
    );
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 2. The probe's real {cwd, env} pair over real git. The cwd and the
  //    environment name two DIFFERENT trees: the command runs at repoRoot (the
  //    transient cherry-picked tree the gate exists to judge) while its
  //    executables resolve from a named source worktree.
  {
    const f = await cycle("pair");
    const venv = makeVenv(f.worktrees.a as string);
    const resolved = {
      env: { ...BASE_ENV, PATH: `${venv}/bin:${BASE_ENV.PATH}`, VIRTUAL_ENV: venv },
      interpreter: `${venv}/bin`,
    };
    const runs: CountedRun[] = [];
    // `fail: true`: the interpreter is what the fault's reason cites, so it
    // rides on the FAILURE shape — a passing probe has no reason to name one.
    const res = await runConsolidatedVerify(countingExec(runs, { fail: true }), {
      repoRoot: f.repo,
      baseSha: f.baseSha,
      worktrees: f.worktrees,
      scratchDir: path.join(root, "scratch-pair"),
      verifyCmd: VERIFY_CMD,
      timeoutMs: 30_000,
      envResolver: () => resolved,
    });
    assert(res.status === "failed", `the failing probe reports failure (got ${res.status})`);
    const atRoot = runs.filter((r) => r.cmd === VERIFY_CMD);
    assert(
      atRoot.length === 1 && path.resolve(atRoot[0]?.cwd ?? "") === path.resolve(f.repo),
      `AC1: the consolidated run executed at repoRoot — the combined tree (${JSON.stringify(atRoot.map((r) => r.cwd))})`,
    );
    assert(
      atRoot.every((r) => r.env?.VIRTUAL_ENV === venv),
      "AC1: the run carried the SOURCE WORKTREE's environment — cwd and env name two different trees",
    );
    assert(
      atRoot.every((r) => r.env?.PATH?.startsWith(`${venv}/bin:`) === true),
      "AC1: the worktree's bin led PATH on the pair the executor actually received",
    );
    assert(
      res.status === "failed" && res.interpreter === `${venv}/bin`,
      `the interpreter the driver resolved rides on the failure structurally (got ${JSON.stringify((res as { interpreter?: string }).interpreter)})`,
    );
    assert(
      atRoot[0]?.cwd === f.repo && atRoot[0]?.env?.VIRTUAL_ENV === f.worktrees.a + "/.venv",
      `AC1: one exec, two trees — cwd ${atRoot[0]?.cwd} / env ${atRoot[0]?.env?.VIRTUAL_ENV}`,
    );
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 3. run1 and run2 of one gate are ONE gate. The re-run helper takes the env
  //    as an argument, so the pair equality is a property of the CALLER: the
  //    gate resolves once and hands the same env to both. The counter observes
  //    what each run was actually handed, never what a caller claims it passed.
  {
    const envA = { PATH: "/w/a/.venv/bin:/bin", VIRTUAL_ENV: "/w/a/.venv" };
    const observed: CountedRun[] = [];

    // One resolution per gate: the counter counts the EXECUTOR's calls, and
    // each run reads the resolver's value, so a third executor call would mean
    // the gate resolved a second environment for its re-run.
    let resolutions = 0;
    const exec = countingExec(observed, { fail: true, onCall: () => void ++resolutions });
    const resolved = { env: { ...envA }, interpreter: "/w/a/.venv/bin" };
    const firstRun = await exec(VERIFY_CMD, {
      cwd: "/combined/tree",
      env: resolved.env,
    }).then(
      () => undefined,
      (e) => (e as Error).message,
    );
    const secondRun = await rerunConsolidatedVerifyOnce(
      exec,
      VERIFY_CMD,
      "/combined/tree",
      5_000,
      undefined,
      undefined,
      resolved.env,
    );
    assert(firstRun !== undefined, "run1 failed, so the gate reaches its re-run");
    assert(secondRun?.raw !== undefined, "run2 also failed, so both runs are on record");
    assert(
      resolutions === 2 && observed.length === 2,
      `both runs came from one gate (executor calls: ${resolutions})`,
    );
    assert(
      observed[0]?.env === observed[1]?.env,
      "AC1: both runs were handed the SAME env object — the gate resolved once, not per run",
    );
    assert(
      observed.length === 2 &&
        observed[0]?.cwd === observed[1]?.cwd &&
        JSON.stringify(observed[0]?.env) === JSON.stringify(observed[1]?.env),
      `run1 and run2 carry one {cwd, env} pair (run1 ${JSON.stringify(observed[0])} / run2 ${JSON.stringify(observed[1])})`,
    );
    // The counterfactual that makes the assertion above falsifiable: had the
    // re-run resolved for itself, the pairs would differ and this would fail.
    const drifted: CountedRun[] = [];
    const driftExec = countingExec(drifted, { fail: true });
    await driftExec(VERIFY_CMD, { cwd: "/combined/tree", env: { PATH: "/a" } }).catch(() => {});
    await rerunConsolidatedVerifyOnce(driftExec, VERIFY_CMD, "/combined/tree", 5_000);
    assert(
      drifted.length === 2 && JSON.stringify(drifted[0]?.env) !== JSON.stringify(drifted[1]?.env),
      "control: a re-run that resolves for itself produces two DIFFERENT pairs (the bug)",
    );
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 4. The switch's truth table, and the off arm's bytes.
  {
    assert(verifyEnvFaultEnabled(), "absent means ON (the shipped default)");
    for (const value of ["1", "true", "on", "yes", "", " 0 ", "false", "off", "no", "00"]) {
      await withEnv(VERIFY_ENV_FAULT_ENV, value, async () => {
        assert(verifyEnvFaultEnabled(), `${JSON.stringify(value)} does not turn the arm off`);
      });
    }
    await withEnv(VERIFY_ENV_FAULT_ENV, "0", async () => {
      assert(!verifyEnvFaultEnabled(), 'only the literal "0" turns the arm off');
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 4b. The switch is registered and documented where the repo requires every
  //     `PI_ENSEMBLE_*` read to be named. The headless inventory is the one
  //     that keeps a driver knob out of the project's child env (#1642), and
  //     the docs row is the operator's only description of the off value.
  {
    const docs = readFileSync(
      path.resolve(import.meta.dirname, "..", "..", "docs", "configuration.md"),
      "utf8",
    );
    // Matched by its leading table cell: another knob's row may cite the name.
    const row = docs.split("\n").find((l) => l.startsWith(`| \`${VERIFY_ENV_FAULT_ENV}\` |`));
    assert(row !== undefined, "docs/configuration.md carries a row for the switch");
    for (const [needle, why] of [
      ['`"0"`', "names the one off value, so an operator can spell the disable"],
      ["verify-env:", "names the cap the fault parks, not verify-failed"],
      ["no corrective developer round", "says a corrective round is not dispatched"],
      [".venv/bin", "names the environment the executables resolve from"],
      ["skipped, never failed", "says a tree with no environment keeps today's resolution"],
      ["never installs", "says the gate does not repair the environment"],
    ] as const) {
      assert(row?.includes(needle) === true, `the docs row says ${why} (looks for ${needle})`);
    }

    // The headless inventory (`HEADLESS_INPUTS`) is what makes `verifyChildEnv`
    // drop the knob from the project's child env (#1642); the LIVE list is what
    // pins unset-means-on. A read that is in neither leaks the driver's own
    // configuration into a project's suite.
    const { HEADLESS_INPUTS } = await import("../src/headless/inputs.ts");
    assert(
      HEADLESS_INPUTS.some((e) => e.name === VERIFY_ENV_FAULT_ENV),
      "HEADLESS_INPUTS lists the flag, so verifyChildEnv scrubs it from the project's child env",
    );
    const { LIVE_INPUTS } = await import("./lib/headless-live-inputs.ts");
    assert(
      LIVE_INPUTS.some(([n]) => n === VERIFY_ENV_FAULT_ENV),
      "the live inventory lists the flag with its reader, so unset-means-on is pinned",
    );
  }

  {
    const f = await cycle("off-arm");
    const venv = makeVenv(f.worktrees.a as string);
    // The develop gate's resolver verbatim (`work-driver-verify-develop-cmd.ts`):
    // the same expression on both arms, so the ONLY difference between the
    // pairs below is the switch — and the off arm's pair is the byte-identical
    // result of `verifyChildEnv()` with no pin added.
    const gateResolver = (wt: string | undefined) => () =>
      verifyEnvFaultEnabled()
        ? resolveVerifyEnv(verifyChildEnv(BASE_ENV), wt)
        : { env: verifyChildEnv(BASE_ENV), interpreter: "PATH" };
    const offPair = await withEnv(VERIFY_ENV_FAULT_ENV, "0", async () =>
      gateResolver(f.worktrees.a as string)(),
    );
    const onPair = await withEnv(VERIFY_ENV_FAULT_ENV, undefined, async () =>
      gateResolver(f.worktrees.a as string)(),
    );
    const basePair = { env: verifyChildEnv(BASE_ENV), interpreter: "PATH" };

    assert(
      offPair.env.VIRTUAL_ENV === undefined &&
        offPair.env.PATH === BASE_ENV.PATH &&
        offPair.interpreter === "PATH",
      `AC5: with the switch off the pair is the base's bytes — no pin, PATH resolution (got ${JSON.stringify(offPair.env)})`,
    );
    assert(
      JSON.stringify(offPair.env) === JSON.stringify(basePair.env) &&
        offPair.interpreter === basePair.interpreter,
      "AC5: the off arm's env is byte-identical to what the base hands the executor",
    );
    assert(
      onPair.env.VIRTUAL_ENV === `${f.worktrees.a}/.venv` &&
        onPair.env.PATH === `${venv}/bin:${BASE_ENV.PATH}` &&
        onPair.interpreter === `${venv}/bin`,
      `AC5: with the switch on the same resolver pins the worktree env (got ${JSON.stringify(onPair.env)})`,
    );
    // And the arm the gate actually drives still executes the probe at repoRoot
    // with the pair it resolved. The whole drive — resolution included — is
    // inside the switch scope: reading the pair outside it would let the gate
    // resolve on-arm and make the assertion a tautology.
    let seq = 0;
    const off = await withEnv(VERIFY_ENV_FAULT_ENV, "0", async () => {
      const runs: CountedRun[] = [];
      const res = await runConsolidatedVerify(countingExec(runs, { fail: true }), {
        repoRoot: f.repo,
        baseSha: f.baseSha,
        worktrees: f.worktrees,
        scratchDir: path.join(root, `scratch-off-${seq++}`),
        verifyCmd: VERIFY_CMD,
        timeoutMs: 30_000,
        envResolver: gateResolver(f.worktrees.a as string),
      });
      return { res, runs: runs.filter((r) => r.cmd === VERIFY_CMD) };
    });
    assert(
      off.runs.length === 1 && path.resolve(off.runs[0]?.cwd ?? "") === path.resolve(f.repo),
      `AC5: the off arm still executes the probe at repoRoot (${JSON.stringify(off.runs.map((r) => r.cwd))})`,
    );
    assert(
      off.runs[0]?.env?.VIRTUAL_ENV === undefined && off.runs[0]?.env?.PATH === BASE_ENV.PATH,
      `AC5: the off arm's executed pair carries no pin (got ${JSON.stringify(off.runs[0]?.env)})`,
    );
    assert(
      (off.res as { interpreter?: string }).interpreter === "PATH",
      `AC5: the off arm reports PATH as its interpreter (got ${JSON.stringify((off.res as { interpreter?: string }).interpreter)})`,
    );
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}

process.exit(exit);
