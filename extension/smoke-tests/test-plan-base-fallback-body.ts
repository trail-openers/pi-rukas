#!/usr/bin/env bun
/**
 * #3421 — the base fallback reason carries git output (the checkout folder, the
 * git arguments, git's own error text, which can name a remote address). None
 * of it may reach the drafted body, in either probe mode: the body says only
 * that the base could not be resolved and the spec was drafted from the local
 * checkout. The detail stays on the run's result and in the operator report.
 *
 * Offline: a temp repo whose `symbolic-ref` is answered by a fake git with an
 * error naming a remote address; every other git call goes to the real git.
 * The forge and gh are stubs.
 */

import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { runPlanPipeline, setPlanDispatch } from "../src/plan-driver.ts";
import { renderPlanResult } from "../src/plan-report.ts";
import {
  forgeStub,
  installForgeStub,
  installNoPlanCacheStub,
  installOfflineVipuneStub,
  makeDispatchStub,
} from "./plan-test-stubs.ts";

const execFileP = promisify(execFile);

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const REMOTE = "https://git.example.invalid/private-org/hidden-repo.git";
const GIT_ERROR = `fatal: unable to access '${REMOTE}/': Could not resolve host`;

const savedPath = process.env.PATH;
const savedCache = process.env.PI_ENSEMBLE_PLAN_CACHE;
const savedProbe = process.env.PI_ENSEMBLE_PLAN_BASE_PROBE;
const root = await fs.mkdtemp(path.join(os.tmpdir(), "plan-base-fallback-body-"));
try {
  const realGit = (await execFileP("which", ["git"])).stdout.trim();
  const bin = path.join(root, "bin");
  await fs.mkdir(bin);
  await fs.writeFile(
    path.join(bin, "git"),
    `#!/bin/sh\nfor a in "$@"; do\n  if [ "$a" = "symbolic-ref" ]; then\n    printf '%s\\n' "${GIT_ERROR}" >&2\n    exit 128\n  fi\ndone\nexec ${realGit} "$@"\n`,
  );
  await fs.chmod(path.join(bin, "git"), 0o755);
  await fs.writeFile(
    path.join(bin, "gh"),
    "#!/bin/sh\nprintf '%s\\n' 'gh unavailable' >&2\nexit 1\n",
  );
  await fs.chmod(path.join(bin, "gh"), 0o755);

  const solo = path.join(root, "checkout");
  await execFileP(realGit, ["init", "-q", "-b", "main", solo]);
  await fs.writeFile(path.join(solo, "a.txt"), "x\n");
  await execFileP(realGit, ["-C", solo, "add", "-A"]);
  await execFileP(realGit, [
    "-C",
    solo,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-q",
    "-m",
    "init",
  ]);
  await execFileP(realGit, ["-C", solo, "remote", "add", "origin", REMOTE]);

  process.env.PI_ENSEMBLE_PLAN_CACHE = "1";
  process.env.PATH = `${bin}:${savedPath ?? ""}`;
  installForgeStub();
  installOfflineVipuneStub();
  installNoPlanCacheStub();
  const clean = "All sections are sound. Nothing to flag.\nVERDICT: READY";

  function leaks(body: string): string[] {
    const found: string[] = [];
    if (body.includes(root)) found.push("checkout folder");
    if (body.includes("git.example.invalid")) found.push("remote address");
    if (body.includes("fatal:") || body.includes("Could not resolve host"))
      found.push("git error text");
    if (body.includes("symbolic-ref")) found.push("git arguments");
    return found;
  }

  for (const probe of ["1", "0"]) {
    process.env.PI_ENSEMBLE_PLAN_BASE_PROBE = probe;
    for (const dryRun of [true, false]) {
      forgeStub.created.length = 0;
      forgeStub.mode = "ok";
      setPlanDispatch(makeDispatchStub(clean) as never);
      const r = await runPlanPipeline(
        {} as never,
        { descriptor: "add a start_plan_driver tool for the plan pipeline in extension", dryRun },
        solo,
      ).finally(() => setPlanDispatch(null));
      const label = `probe=${probe} ${dryRun ? "dry run" : "filed"}`;
      const body = dryRun ? r.spec : (forgeStub.created[0]?.body ?? "");
      assert(
        body.includes("## Base fallback") &&
          body.includes(
            "drafted from the local checkout because origin/<default> could not be resolved.",
          ),
        `${label}: the body carries the fixed Base fallback section`,
      );
      const found = leaks(body);
      assert(found.length === 0, `${label}: the body carries no git detail (found: ${found.join(", ") || "none"})`);
      const reason = r.baseFallback ?? "";
      assert(
        reason.includes("fatal: unable to access") && reason.includes("git.example.invalid"),
        `${label}: the run's result keeps the git detail for the operator`,
      );
      if (probe === "1")
        assert(reason.includes(solo), `${label}: the probe reason still names the checkout`);
      assert(
        renderPlanResult(r, dryRun).includes(`=== BASE FALLBACK ===`) &&
          renderPlanResult(r, dryRun).includes(reason),
        `${label}: the operator report shows the full reason`,
      );
    }
  }
} finally {
  setPlanDispatch(null);
  if (savedPath === undefined) delete process.env.PATH;
  else process.env.PATH = savedPath;
  if (savedCache === undefined) delete process.env.PI_ENSEMBLE_PLAN_CACHE;
  else process.env.PI_ENSEMBLE_PLAN_CACHE = savedCache;
  if (savedProbe === undefined) delete process.env.PI_ENSEMBLE_PLAN_BASE_PROBE;
  else process.env.PI_ENSEMBLE_PLAN_BASE_PROBE = savedProbe;
  await fs.rm(root, { recursive: true, force: true });
}

process.exit(exit);
