import { spawnSync } from "node:child_process";
// Issue #2787 — a generated shim for a mutated shim half, outside any run.
//
// Why this exists: the gate's own self-check refuses to arm a shim that does not
// classify a write as a write, so a classification mutant arms NO shims and its run
// leaves nothing to inspect. Asking the mutant "which token did you write for a write?"
// therefore has to drive its generation half directly, with the mutant's classifier
// beside it — which is exactly what `halfCopyDir` builds, and what `shimMutant` returns.
//
// This is a SCRIPT, run as a child, and it prints the generated path on stdout. Run in
// a child because `verify-forge-shims.sh` is a generator with top-level side effects: it
// dot-sources the classifier, allocates its own temp dir from TMPDIR, and stamps
// `_forge_shim_ok` into the shell that sources it. Importing it into the canary would
// leave a mutant's state in the process that judges every other case.
//
// argv: <dir holding the mutant's halves> — prints the generated `gh` path, or nothing.
//
// The shim half is not a stand-alone program: it is sourced by the arming half, which
// allocates the isolation dir, creates `shims/` under it, and sets `_forge_shim_dir`,
// `_forge_system_path` and `_forge_log_dir` first. Running the shim half on its own
// writes to an unset directory and "generates" nothing, which reads as a mutant that
// builds no shim — a wrong answer that looks like a real one. So this runs the ARMING
// half, whose top-level body performs generation and the self-check before the PATH
// line (see the MUTANT-ANCHOR there) and therefore reaches its output without needing
// anything a loop would have to supply.
import { readdirSync } from "node:fs";
import path from "node:path";

const dir = process.argv[2] ?? "";
if (!dir) {
  console.error("usage: forge-shim-generate.ts <dir with the mutant halves>");
  process.exit(2);
}
// A temp root INSIDE `dir`, so the generated tree is bounded by the scratch root the
// harness cleans and cannot land in a location the canary has no claim on.
const gen = process.env.FORGE_MUTANT_TMP ?? dir;
const env: Record<string, string> = {};
for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
env.TMPDIR = gen;
spawnSync("bash", [path.join(dir, "verify-forge-isolation.sh")], { env, encoding: "utf8" });
// The arming half creates the isolation dir itself (`mktemp -d` from TMPDIR) and puts
// the shims under it, so the walk is over the temp root it was given rather than a
// path this file invents. A name that is not found is printed as nothing and the
// caller asserts on the missing file — a guessed path that reads as "no token" would
// be read as an answer.
for (const candidate of readdirSync(gen, { recursive: true, encoding: "utf8" })) {
  const rel = String(candidate);
  if (rel.endsWith(`${path.sep}shims${path.sep}gh`)) {
    console.log(path.join(gen, rel));
    break;
  }
}
