/**
 * work-driver-verify-cmd — verify command discovery.
 *
 * Extracted from work-driver-verify.ts (issue #338, file-size cap).
 * Determines the project's verify command (typecheck / test) using
 * the PR17/PR18 precedence chain.
 */

import fs from "node:fs/promises";
import path from "node:path";
import { pyprojectConfiguresRuff, pyprojectNamesPytest } from "./agents-md/detect.ts";
import { HEADLESS_INPUTS } from "./headless/inputs.ts";
import { trace } from "./trace.ts";

// The driver's own knob names: every name the headless inventory lists. That
// list is kept equal to the names src/ reads (test-headless-inputs.ts), so it
// covers every knob this build consumes. Built on first use, not at import,
// because headless/inputs.ts is part of an import cycle with this module's
// callers.
let driverKnobs: ((key: string) => boolean) | undefined;

/**
 * A matcher for the inventory's names: a plain name matches exactly, a `<…>`
 * family matches every name with its prefix. A family is matched by prefix, not
 * expanded from `members`, because some families' members are only known at run
 * time (`<PROVIDER>` comes from models.json) and a member missing from this
 * process's list must still be scrubbed — `API_KEY_<PROVIDER>` carries a secret.
 */
export function buildDriverKnobMatcher(
  entries: ReadonlyArray<{ name: string }>,
): (key: string) => boolean {
  const names = new Set<string>();
  const prefixes: string[] = [];
  for (const { name } of entries) {
    const i = name.indexOf("<");
    if (i < 0) names.add(name);
    else prefixes.push(name.slice(0, i));
  }
  return (key) => names.has(key) || prefixes.some((p) => key.startsWith(p));
}

const tracedDrops = new Set<string>();

function isDriverKnob(key: string): boolean {
  driverKnobs ??= buildDriverKnobMatcher(HEADLESS_INPUTS);
  return driverKnobs(key);
}

/**
 * The ONE driver knob a host-side call keeps: it decides WHERE the driver
 * reports a handoff, so a call the DRIVER makes — its `git worktree` bookkeeping
 * around a project run — must keep it while the project's own command never
 * sees it. Named here rather than spelled at a call site so the scrub and the
 * one exception cannot drift apart.
 */
export const VERIFY_HOST_ENV_KEEP = "PI_ENSEMBLE_HANDOFF_CHANNEL";

/**
 * The environment a host-side `git`/`gh` call made by a verify seam runs with:
 * `base` (the driver's own `process.env` by default) minus the driver's knobs,
 * EXCEPT `VERIFY_HOST_ENV_KEEP`. Those calls are the driver's own, not the
 * project's, so scrubbing the channel knob would move a host-channel cycle's
 * handoff into the forge for the length of one call. A project command never
 * gets this env — it gets `verifyChildEnv`.
 */
export function verifyHostEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = verifyChildEnv(base);
  const kept = base[VERIFY_HOST_ENV_KEEP];
  if (kept !== undefined) env[VERIFY_HOST_ENV_KEEP] = kept;
  return env;
}

/**
 * The environment every project verify, smoke, verify-full and fast-tier command
 * runs with: `base` (the driver's own `process.env` by default) minus every
 * driver knob. Those configure the DRIVER — a headless runner exports
 * `PI_ENSEMBLE_HANDOFF_CHANNEL`, `PI_ENSEMBLE_PARALLEL_WORK`, and the like — and
 * the project's tests are not the driver's configuration: inherited, they
 * flipped behaviour in unrelated smoke tests and parked a correct change as
 * `change` (#1064, #1557). The verify loop's OWN knobs (`PI_ENSEMBLE_VERIFY_TEST_JOBS`,
 * `PI_ENSEMBLE_VERIFY_TEST_TIMEOUT_S`, `PI_ENSEMBLE_SMOKE_HOST_GIT`) are not in
 * the inventory: the shell loop reads them inside the child, so they pass
 * through. Everything else (PATH, HOME, GIT_*, locale) is kept.
 *
 * No exception list, and no `keep` parameter: the ONE knob a host-side call
 * keeps has its own named helper, `verifyHostEnv`. A free-form `keep` array let
 * any seam admit any driver knob into a project run, which is the leak this
 * scrub exists to close.
 */
export function verifyChildEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  const dropped: string[] = [];
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    if (isDriverKnob(key)) dropped.push(key);
    else env[key] = value;
  }
  // Names only, never values; each name traced once per process so a verify
  // failing for a missing knob is diagnosable from the trace.
  const fresh = dropped.filter((k) => !tracedDrops.has(k));
  if (fresh.length > 0) {
    for (const k of fresh) tracedDrops.add(k);
    trace(`work-driver: verify env drops driver knobs: ${fresh.join(", ")}`);
  }
  return env;
}

/** Read the first non-empty, non-comment line from a config file. */
export function readFirstConfigLine(content: string): string | undefined {
  return content
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0 && !l.startsWith("#"));
}

/** The Python arm's knob. Read at call time, so a driver process cannot be
 * talked out of it after load by a value it inherited. */
export const VERIFY_PYTEST_ENV = "PI_ENSEMBLE_VERIFY_PYTEST";

/**
 * Did the operator take the Python verify arm out? Only the exact string `"0"`
 * is an off switch — the same rule every other `PI_ENSEMBLE_*` kill-switch in
 * the driver answers, so a misspelled disable (`false`, `off`, a padded ` 0 `)
 * can never read as a deliberate one. Everything else, absent value included,
 * leaves the arm on.
 */
export function verifyPytestDisabled(): boolean {
  return process.env[VERIFY_PYTEST_ENV] === "0";
}

/**
 * PR17 — Discover the project's verify command (typecheck/test) for the
 * driver-side outcome-verification gate.
 *
 * Precedence (PR18/R6 shape):
 *   1. `.pi/verify-cmd` file at the target repo root — first non-empty,
 *      non-comment line is the command verbatim. The explicit escape
 *      valve for projects whose gate isn't derivable.
 *   2. `package.json` `typecheck` script — an intentional project-level
 *      signal; wins even next to a Cargo.toml. Runner detected from
 *      lockfile: bun.lock(b) → bun, pnpm-lock.yaml → pnpm, yarn.lock →
 *      yarn, else npm.
 *   3. `Cargo.toml` → `cargo check --quiet`. Beats a bare package.json
 *      `test` script — a Rust repo with a tooling package.json (docs
 *      build, hooks) must not run `npm run test` as its gate.
 *   4. `package.json` `test` script (non-Rust repos only).
 *   5. A Python repo: `pyproject.toml` whose manifest (or a root `pytest.ini`
 *      / `conftest.py`) names pytest. `uv.lock` present → `uv run pytest -q`
 *      (prefixed `uv run ruff check . && ` when ruff is configured); otherwise
 *      `python3 -m pytest -q` (prefixed `ruff check . && `). The interpreter
 *      form is fixed: never a bare `python`, which is absent on python3-only
 *      hosts, where such a command exits 127 without judging anything. A
 *      missing prerequisite (no interpreter, no pytest, no ruff) is a gate
 *      FAILURE carrying the executor's own error text — the command runs and
 *      its non-zero exit is the verdict, never a skip.
 *      `PI_ENSEMBLE_VERIFY_PYTEST=0` takes this arm out, restoring the
 *      pre-#2282 discovery byte-for-byte. A DERIVED command, so the #1012
 *      frontend-only skip covers it exactly like `cargo check --quiet`.
 *   6. Nothing found → undefined; the gate skips command verification
 *      and checks diff/commit/PR evidence only (note emitted).
 */
export async function verifyCmdFor(repoRoot: string): Promise<string | undefined> {
  const has = async (f: string) =>
    fs
      .access(path.join(repoRoot, f))
      .then(() => true)
      .catch(() => false);
  try {
    const raw = await fs.readFile(path.join(repoRoot, ".pi", "verify-cmd"), "utf8");
    const line = readFirstConfigLine(raw);
    if (line) return line;
  } catch {
    // No explicit file — try derivation.
  }
  // PR18 (R6 fix) — Cargo.toml wins over package.json UNLESS package.json
  // has an explicit `typecheck` script. Pre-PR18 package.json won
  // unconditionally, so a Rust repo with any tooling package.json (docs
  // build, git hooks, frontend fragment) discovered `npm run test`
  // instead of `cargo check` and ran the wrong build in every worktree —
  // guaranteed spurious verify-failures on Rust projects. A `typecheck`
  // script is treated as an intentional project-level signal; a bare
  // `test` script next to a Cargo.toml is almost always tooling.
  const isRust = await has("Cargo.toml");
  try {
    const pkgRaw = await fs.readFile(path.join(repoRoot, "package.json"), "utf8");
    const pkg = JSON.parse(pkgRaw) as { scripts?: Record<string, string> };
    const script = pkg.scripts?.typecheck
      ? "typecheck"
      : !isRust && pkg.scripts?.test
        ? "test"
        : undefined;
    if (script) {
      let runner = "npm run";
      if ((await has("bun.lock")) || (await has("bun.lockb"))) runner = "bun run";
      else if (await has("pnpm-lock.yaml")) runner = "pnpm run";
      else if (await has("yarn.lock")) runner = "yarn";
      return `${runner} ${script}`;
    }
  } catch {
    // No package.json or malformed — fall through.
  }
  if (isRust) return "cargo check --quiet";
  const pythonCmd = await pythonVerifyCmdFor(repoRoot);
  if (pythonCmd !== undefined) return pythonCmd;
  return undefined;
}

/**
 * The Python arm's command, or `undefined` when this repo is not a pytest
 * project or the operator took the arm out.
 *
 * Two reads decide the string, both from files already known to exist or
 * already read: `uv.lock` picks the interpreter form (a `uv` project runs its
 * tools through `uv run`, which is how the pinned environment is the one
 * judged), and ruff's configuration decides whether the lint half is in the
 * command. Predicates come from `agents-md/detect.ts` — the same site that
 * renders AGENTS.md's Testing Standards section — so a repo cannot be a pytest
 * project to one seam and not to the other.
 */
async function pythonVerifyCmdFor(repoRoot: string): Promise<string | undefined> {
  if (verifyPytestDisabled()) return undefined;
  let py: string;
  try {
    py = await fs.readFile(path.join(repoRoot, "pyproject.toml"), "utf8");
  } catch {
    // No pyproject.toml: no Python manifest to speak for the repo. A bare
    // `conftest.py` with no manifest is not a discoverable gate — the manifest
    // is the signal every arm of this resolver reads.
    return undefined;
  }
  if (!pyprojectNamesPytest(py, repoRoot)) return undefined;
  const viaUv = await fs
    .access(path.join(repoRoot, "uv.lock"))
    .then(() => true)
    .catch(() => false);
  // One interpreter form, both halves of the command. A uv project runs each
  // tool through `uv run` so the pinned environment is the one judged;
  // otherwise pytest is invoked as `python3 -m pytest`, never a bare `python`,
  // which does not exist on a python3-only host — there such a command exits
  // 127 and the gate reports a verdict on nothing while looking like a gate.
  const pytest = viaUv ? "uv run pytest -q" : "python3 -m pytest -q";
  const lint = viaUv ? "uv run ruff check ." : "ruff check .";
  return pyprojectConfiguresRuff(py, repoRoot) ? `${lint} && ${pytest}` : pytest;
}
