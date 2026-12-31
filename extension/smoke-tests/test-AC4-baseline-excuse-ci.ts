#!/usr/bin/env bun
/** CI's base excuse sees the same hook-provisioned base as the tier probe. */
import { rmSync } from "node:fs";
import { execp } from "../src/exec.ts";
import { fullTierExcuse } from "../src/lean/ci-excuse.ts";
import { VerifyInfraError } from "../src/lean/verify-types.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { ROOTS, makeRepo } from "./lib/lean-specify-fixture.ts";

const { assert, failures } = makeAssert();
const ENV = "PI_ENSEMBLE_LEAN_BASELINE_BASE_SETUP";
const FAIL = "FAIL src/math.test.ts > adds two numbers\n";
const TIER = `sh -c 'if [ ! -f gen.txt ]; then echo "FAILED tests/generated.py::test_input - missing" 1>&2; exit 1; fi; echo "FAIL src/math.test.ts > adds two numbers" 1>&2; exit 1'`;

async function excuse(
  lever?: string,
  hook = "#!/bin/sh\necho generated > gen.txt\necho disposable > hook-scratch.txt\n",
) {
  const { repoRoot, baseSha } = makeRepo({
    ".gitignore": ".worktrees/\ngen.txt\n",
    "src/value.txt": "base\n",
    ".pi/worktree-setup": hook,
  });
  const ctx = {
    repoRoot,
    issue: 2666,
    run: { baseSha, deadlineMs: undefined },
    now: () => 0,
  } as never;
  return await withEnv({ [ENV]: lever }, () =>
    fullTierExcuse({
      deps: { exec: execp } as never,
      ctx,
      full: TIER,
      wt: repoRoot,
      stream: FAIL,
      ran: { code: 1, stdout: FAIL, stderr: "" },
      timeoutMs: 5_000,
    }),
  );
}

{
  const on = await excuse();
  assert(on.kind === "excused", `the hook lets the base reach the same red and the tier is excused (${JSON.stringify(on)})`);
  const off = await excuse("0");
  assert(off.kind === "refused", `literal 0 leaves the hook-dependent base unexcused (${JSON.stringify(off)})`);
}

{
  const dirty = await excuse(
    undefined,
    "#!/bin/sh\necho generated > gen.txt\necho changed > src/value.txt\n",
  );
  assert(
    dirty.kind === "refused" && dirty.why.includes("tracked"),
    `a hook that rewrites a tracked base file cannot license an excuse (${JSON.stringify(dirty)})`,
  );
}

{
  let thrown: unknown;
  try {
    await excuse(undefined, "#!/bin/sh\nexit 9\n");
  } catch (err) {
    thrown = err;
  }
  assert(
    thrown instanceof VerifyInfraError &&
      thrown.message.includes(".pi/worktree-setup") &&
      thrown.message.includes("exit 9"),
    `a failed hook is a CI infrastructure refusal, never an excuse (${String(thrown)})`,
  );
}

for (const dir of ROOTS) {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // best effort
  }
}
process.exit(failures());
