#!/usr/bin/env bun
/**
 * Extension registration target for install.sh.
 *
 * Pi discovers extensions by scanning its agent dir whatever `--extension`
 * says, so the `$PI_AGENT_DIR/extensions/pi-rukas` symlink — not the caller's
 * arguments — decides what a discovering session recompiles with a fresh
 * TMPDIR (~15 s for the TypeScript, under a second for the `build:aot`
 * bundles): a bare `pi -p` or an interactive pi; ensemble children spawn with
 * `--no-extensions` and never load this copy. install.sh therefore registers
 * `extension/aot` when a complete build exists and registers `extension/`
 * otherwise. The named function `pick_ext_registration()` is extracted from
 * install.sh by regex and driven in a fresh `bash -c` with a fixture
 * ENSEMBLE_DIR (same technique as test-os-guard.ts drives classify_os);
 * install.sh itself is never sourced, so no install side effects run.
 *
 * The completeness signal is `aot/.built`, which `build:aot` stamps last:
 * a build that died after emitting some bundles leaves no stamp, and the
 * registration keeps the TypeScript rather than registering a partial bundle
 * set that every child would then load silently.
 */

import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";

const INSTALL_SH = path.join(import.meta.dirname, "..", "..", "install.sh");

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

function extractFn(): string {
  const fnMatch = readInstall().match(/^pick_ext_registration\(\) \{[\s\S]*?^\}\n/m);
  if (!fnMatch) {
    throw new Error("install.sh: pick_ext_registration() not found — renamed or removed");
  }
  return fnMatch[0];
}

function readInstall(): string {
  return readFileSync(INSTALL_SH, "utf8");
}

interface Fixture {
  /** Value for PI_ENSEMBLE_REGISTER; undefined means the variable is absent. */
  register?: string;
  /** Whether the aot dir exists. */
  aotDir?: boolean;
  /** Whether aot/index.js exists (emitted mid-build). */
  indexJs?: boolean;
  /** Whether aot/.built exists (stamped on a complete build). */
  built?: boolean;
}

function pick(fx: Fixture): { stdout: string; stderr: string; status: number | null } {
  const root = mkdtempSync(path.join(tmpdir(), "pi-rukas-reg-"));
  try {
    mkdirSync(path.join(root, "extension"), { recursive: true });
    if (fx.aotDir) {
      mkdirSync(path.join(root, "extension", "aot"), { recursive: true });
      if (fx.indexJs) writeFileSync(path.join(root, "extension", "aot", "index.js"), "// bundle\n");
      if (fx.built) writeFileSync(path.join(root, "extension", "aot", ".built"), "");
    }
    const env = { ...process.env };
    if (fx.register === undefined) delete env.PI_ENSEMBLE_REGISTER;
    else env.PI_ENSEMBLE_REGISTER = fx.register;
    const code = `${extractFn()}\nENSEMBLE_DIR="${root}"\npick_ext_registration\n`;
    const run = spawnSync("bash", ["-c", code], { encoding: "utf8", env });
    const rel = (p: string) => p.replace(root, "<root>");
    return {
      stdout: rel(run.stdout.trim()),
      stderr: run.stderr,
      status: run.status,
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const AOT = "<root>/extension/aot";
const SRC = "<root>/extension";
const COMPLETE = { aotDir: true, indexJs: true, built: true };

// ---------------------------------------------- the picker itself

{
  const r = pick({ ...COMPLETE });
  assert(r.status === 0 && r.stdout === AOT, "complete build, knob unset → registers the bundles");
}

{
  const r = pick({ ...COMPLETE, register: "bundle" });
  assert(r.status === 0 && r.stdout === AOT, "complete build, PI_ENSEMBLE_REGISTER=bundle → bundles");
  assert(!r.stderr.includes("PI_ENSEMBLE_REGISTER"), "the known value prints no warning");
}

{
  const r = pick({ ...COMPLETE, register: "source" });
  assert(
    r.status === 0 && r.stdout === SRC,
    "complete build, PI_ENSEMBLE_REGISTER=source → keeps the TypeScript registration (developer in the checkout)",
  );
  assert(!r.stderr.includes("PI_ENSEMBLE_REGISTER"), "the other known value prints no warning");
}

{
  const r = pick({});
  assert(r.status === 0 && r.stdout === SRC, "no aot dir (npm path or failed build) → TypeScript");
}

{
  const r = pick({ ...COMPLETE, built: false });
  assert(
    r.status === 0 && r.stdout === SRC,
    "bundles emitted but the .built stamp missing (build died mid-way) → TypeScript, not a partial bundle set",
  );
}

{
  const r = pick({ register: "bundle" });
  assert(
    r.status === 0 && r.stdout === SRC,
    "PI_ENSEMBLE_REGISTER=bundle without a completed build → falls back to TypeScript",
  );
}

{
  const r = pick({ ...COMPLETE, register: "src" });
  assert(
    r.status === 0 && r.stdout === SRC,
    "a misspelled value fails in the safe direction: TypeScript, today's behaviour",
  );
  assert(
    r.stderr.includes("PI_ENSEMBLE_REGISTER"),
    "a misspelled value is warned about, never silently ignored",
  );
}

{
  const r = pick({ ...COMPLETE, register: "" });
  assert(
    r.status === 0 && r.stdout === SRC && r.stderr.includes("PI_ENSEMBLE_REGISTER"),
    "an explicitly empty value warns and registers the TypeScript, not the silent bundle default",
  );
}

// ---------------------------------------------- install.sh wiring

{
  const script = readInstall();
  assert(
    script.includes('ln -sfn "$ext_registration" "$ext_target"'),
    "the registration links the picker's answer, not a hardcoded folder",
  );
  assert(
    script.includes("Registered extension at $ext_target → $ext_registration"),
    "the install output names what the registration points at",
  );
  // Match the invocation, not the literal: the picker's own comment block
  // mentions build:aot and sits above the registration, so prose must not
  // satisfy the ordering check.
  const buildIdx = script.indexOf("bun run build:aot >/dev/null");
  const registerIdx = script.indexOf("$(pick_ext_registration)");
  assert(
    buildIdx !== -1 && registerIdx !== -1 && buildIdx < registerIdx,
    "the picker is consulted after build:aot has run, so the freshness stamp is this install's own",
  );
}

process.exit(exit);
