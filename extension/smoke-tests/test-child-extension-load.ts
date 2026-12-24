/**
 * test-child-extension-load — the three ways a child gets the extension compiled
 * (`PI_ENSEMBLE_CHILD_EXTENSION_LOAD`), against the built files as well as the sources:
 *
 *   - the `build:aot` bundles carry no build-machine path, and every install path a child
 *     computes resolves from `aot/` to the same file it resolves to from `src/`;
 *   - the bundles import only packages pi supplies to an extension;
 *   - `source` (the default) changes nothing; `warm` links the parent's jiti cache into the
 *     child's temp root; `aot` swaps the source `--extension` values for their bundles;
 *   - both fast paths fall back to `source`: a stale or missing bundle keeps the source path.
 */

import assert from "node:assert";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { isBuiltin } from "node:module";
import os from "node:os";
import path from "node:path";
import {
  AOT_STAMP,
  _resetAotMemo,
  aotExtensionArgs,
  linkWarmJitiCache,
} from "../src/child-extension-load.ts";
import { AOT_DIR, EXTENSION_DIR, SRC_DIR } from "../src/extension-dir.ts";
import * as fromSource from "./fixtures/aot/path-probe.ts";

const run = (cmd: string, args: string[]): void => {
  const r = spawnSync(cmd, args, { cwd: EXTENSION_DIR, encoding: "utf8" });
  assert.equal(r.status, 0, `${cmd} ${args.join(" ")}\n${r.stdout}${r.stderr}`);
};

// Pi aliases these exact names. A bundle registered through the agent dir's symlink has no
// `node_modules` above it, so any other package, or a subpath of these, fails to load.
const PI_SUPPLIED = ["@earendil-works/pi-tui", "@sinclair/typebox"];

// --- The built files ---------------------------------------------------------
run("bun", ["run", "build:aot"]);
run("bun", [
  "build",
  "--target=node",
  "--format=esm",
  "--packages=external",
  "--outdir=aot",
  "smoke-tests/fixtures/aot/path-probe.ts",
]);
fs.utimesSync(AOT_STAMP, new Date(), new Date()); // the probe landed after the stamp

for (const f of fs.readdirSync(AOT_DIR).filter((f) => f.endsWith(".js"))) {
  const text = fs.readFileSync(path.join(AOT_DIR, f), "utf8");
  assert.ok(!text.includes(EXTENSION_DIR), `aot/${f} bakes in the build machine's path`);
  for (const [, spec] of text.matchAll(/^(?:import|export)\b[^;]*?\bfrom "([^".][^"]*)"/gm))
    assert.ok(
      PI_SUPPLIED.includes(spec) || isBuiltin(spec),
      `aot/${f} imports ${spec}, which pi does not supply to a registered bundle`,
    );
}

const fromBundle = await import(path.join(AOT_DIR, "path-probe.js"));
for (const [name, value] of Object.entries(fromSource)) {
  const [s, b] =
    typeof value === "function" ? [value(), fromBundle[name]()] : [value, fromBundle[name]];
  assert.equal(b, s, `${name} resolves elsewhere from a bundle`);
  if (typeof s === "string" && s.startsWith("/"))
    assert.ok(fs.existsSync(s), `${name}: ${s} missing`);
}
fs.rmSync(path.join(AOT_DIR, "path-probe.js"));

// --- The modes -------------------------------------------------------------------
const env = (mode?: string): NodeJS.ProcessEnv =>
  mode === undefined ? {} : { PI_ENSEMBLE_CHILD_EXTENSION_LOAD: mode };
const guards = path.join(SRC_DIR, "child-guards.ts");
const argv = ["--extension", guards, "--extension", EXTENSION_DIR, "--model", guards];

const savedTmp = process.env.TMPDIR;
const parentTmp = fs.mkdtempSync(path.join(os.tmpdir(), "ext-load-"));
process.env.TMPDIR = parentTmp;
try {
  for (const mode of [undefined, "", "bogus", "source", "warm"]) {
    const child = fs.mkdtempSync(path.join(parentTmp, "child-"));
    linkWarmJitiCache(child, env(mode));
    const linked = fs.existsSync(path.join(child, "jiti"));
    assert.equal(linked, mode === "warm", `mode ${mode}: jiti link ${linked}`);
    if (linked)
      assert.equal(
        fs.realpathSync(path.join(child, "jiti")),
        fs.realpathSync(path.join(parentTmp, "jiti")),
      );
  }
  // A cache dir another account can write is never linked: the child stays on source.
  fs.chmodSync(path.join(parentTmp, "jiti"), 0o777);
  const child = fs.mkdtempSync(path.join(parentTmp, "child-"));
  linkWarmJitiCache(child, env("warm"));
  assert.ok(!fs.existsSync(path.join(child, "jiti")), "a group/other-writable cache is not linked");
} finally {
  process.env.TMPDIR = savedTmp;
  fs.rmSync(parentTmp, { recursive: true, force: true });
}

for (const mode of [undefined, "", "bogus", "source", "warm"]) {
  assert.deepEqual(aotExtensionArgs(argv, env(mode)), argv, `mode ${mode} leaves the argv alone`);
}
_resetAotMemo();
assert.deepEqual(
  aotExtensionArgs(argv, env("aot")),
  [
    "--extension",
    path.join(AOT_DIR, "child-guards.js"),
    "--extension",
    path.join(AOT_DIR, "index.js"),
    "--model",
    guards,
  ],
  "aot swaps only --extension values",
);
const notAnEntry = ["--extension", path.join(SRC_DIR, "trace.ts")];
assert.deepEqual(aotExtensionArgs(notAnEntry, env("aot")), notAnEntry, "no bundle → source");

fs.utimesSync(AOT_STAMP, new Date(0), new Date(0));
_resetAotMemo();
assert.deepEqual(
  aotExtensionArgs(argv, env("aot")),
  argv,
  "bundles older than the sources → source",
);
fs.utimesSync(AOT_STAMP, new Date(), new Date());
_resetAotMemo();

console.log("test-child-extension-load: ok");
