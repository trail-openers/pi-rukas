#!/usr/bin/env bun
/** The baseline probe provisions its disposable base like the run's own tree. */
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { execp } from "../src/exec.ts";
import { baselineProbeWorktreePath, probeTierAtBase } from "../src/lean/verify-baseline.ts";
import type { VerifyExec } from "../src/lean/verify-types.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { ROOTS, git, makeRepo, outsideDir } from "./lib/lean-specify-fixture.ts";

const { assert, failures } = makeAssert();
const ENV = "PI_ENSEMBLE_LEAN_BASELINE_BASE_SETUP";
const GREEN_TIER = `sh -c 'if [ -f gen.txt ]; then exit 0; else echo "FAILED tests/generated.py::test_input - missing" 1>&2; exit 1; fi'`;

async function probe(
  hook: string,
  lever?: string,
  remainingMs?: number,
  timeoutMs = 5_000,
  exec: VerifyExec = execp,
) {
  const { repoRoot, baseSha } = makeRepo({
    ".gitignore": ".worktrees/\ngen.txt\n",
    ".pi/worktree-setup": hook,
  });
  const marks = outsideDir();
  const before = readdirSync(marks).length;
  const result = await withEnv(
    { [ENV]: lever, PI_RUKAS_TEST_HOOK_MARKS: marks },
    () =>
      probeTierAtBase({
        repoRoot,
        baseSha,
        issue: 2666,
        cmd: GREEN_TIER,
        timeoutMs,
        exec,
        ...(remainingMs === undefined ? {} : { remainingMs: () => remainingMs }),
      }),
  );
  return { result, repoRoot, marks, before };
}

const generatedHook = `#!/bin/sh
printf '%s\\n' "$(basename "$PWD")" >> "$PI_RUKAS_TEST_HOOK_MARKS/marks"
echo generated > gen.txt
echo disposable > hook-scratch.txt
`;

{
  const { result, repoRoot, marks, before } = await probe(generatedHook);
  assert(before === 0, "the hook marker starts empty");
  const tree = baselineProbeWorktreePath(repoRoot, 2666);
  const seen = readdirSync(marks).includes("marks")
    ? readFileSync(path.join(marks, "marks"), "utf8").trim().split("\n")
    : [];
  assert(result.status === "green", `the hook-generated input makes the base green (got ${result.status}: ${"reason" in result ? result.reason : ""})`);
  assert(
    JSON.stringify(seen) === JSON.stringify([path.basename(tree)]),
    `the hook ran in the probe tree, not merely the run tree (${seen.join(",")})`,
  );
  assert(!existsSync(tree), "the hook-written disposable tree is removed after its verdict");
  assert(
    !git(repoRoot, "worktree", "list", "--porcelain").includes(`worktree ${tree}`),
    "the disposable tree's git registration is removed too",
  );
}

{
  const { result, marks } = await probe(generatedHook, "0");
  assert(result.status === "red", `literal 0 restores the symlink-only red (got ${result.status})`);
  assert(!readdirSync(marks).includes("marks"), "literal 0 does not run the hook");
}

// AC6: generated UNTRACKED inputs are provisioning, but a hook may not rewrite the base commit's
// tracked bytes (staged or not) and have that rewritten tree judged as the base.
for (const staged of [false, true]) {
  const { repoRoot, baseSha } = makeRepo({
    ".gitignore": ".worktrees/\ngen.txt\n",
    "src/value.txt": "base\n",
    ".pi/worktree-setup": `echo generated > gen.txt\necho changed > src/value.txt\n${staged ? "git add src/value.txt\n" : ""}`,
  });
  let tierRan = false;
  const exec: VerifyExec = (cmd, opts) => {
    if (cmd.includes("if [ -f gen.txt ]")) tierRan = true;
    return execp(cmd, opts);
  };
  const result = await probeTierAtBase({
    repoRoot,
    baseSha,
    issue: 2666,
    cmd: GREEN_TIER,
    timeoutMs: 5_000,
    exec,
  });
  assert(
    result.status === "unknown" && /tracked/.test(result.reason),
    `a hook ${staged ? "staged" : "unstaged"} tracked edit is no base colour (${result.status}: ${"reason" in result ? result.reason : ""})`,
  );
  assert(!tierRan, `a hook ${staged ? "staged" : "unstaged"} tracked edit is refused before the tier runs`);
}

{
  const { repoRoot, baseSha } = makeRepo({
    ".gitignore": ".worktrees/\ngen.txt\n",
    ".pi/worktree-setup": generatedHook,
  });
  const calls: Array<{ cmd: string; timeout?: number }> = [];
  const exec: VerifyExec = (cmd, opts) => {
    calls.push({ cmd, timeout: opts.timeout });
    return execp(cmd, opts);
  };
  const result = await withEnv({ [ENV]: "0" }, () =>
    probeTierAtBase({
      repoRoot,
      baseSha,
      issue: 2666,
      cmd: `sh -c 'sleep 1; echo "FAILED tests/generated.py::test_input - missing" 1>&2; exit 1'`,
      timeoutMs: 2_000,
      remainingMs: () => 20,
      exec,
    }),
  );
  const tier = calls.find((call) => call.cmd.includes("sleep 1"));
  assert(
    result.status === "red" && tier?.timeout === 2_000,
    `literal 0 leaves the tier's own bound and provisioning sequence unchanged (${JSON.stringify({ result, tier })})`,
  );
}

{
  const calls: Array<{ cmd: string; timeout?: number }> = [];
  const exec: VerifyExec = (cmd, opts) => {
    calls.push({ cmd, timeout: opts.timeout });
    return execp(cmd, opts);
  };
  const { result } = await probe(generatedHook, undefined, undefined, 1_200_000, exec);
  const hook = calls.find((call) => call.cmd.includes("worktree-setup"));
  assert(
    result.status === "green" && hook?.timeout === 600_000,
    `the probe keeps the hook runner's own wall-clock ceiling (${JSON.stringify({ result, hook })})`,
  );
}

{
  const { result } = await probe("#!/bin/sh\nexit 7\n");
  assert(
    result.status === "unusable" &&
      result.reason.includes(".pi/worktree-setup") &&
      result.reason.includes("exit 7"),
    `a failed hook is infrastructure, not a base colour (${JSON.stringify(result)})`,
  );
}

{
  const { repoRoot, baseSha } = makeRepo({
    ".gitignore": ".worktrees/\ngen.txt\n",
    ".pi/worktree-setup": "#!/bin/sh\nrm -rf node_modules\n",
    "node_modules/dep/index.js": "export const dep = 1;\n",
  });
  const result = await withEnv({ [ENV]: undefined }, () =>
    probeTierAtBase({
      repoRoot,
      baseSha,
      issue: 2666,
      cmd: `sh -c 'echo "FAILED tests/generated.py::test_input - missing" 1>&2; exit 1'`,
      timeoutMs: 5_000,
      exec: execp,
    }),
  );
  assert(
    result.status === "unknown" && result.reason.includes("dependenc"),
    `a tracked dependency the hook did not deliver never becomes an excuse-eligible colour (${JSON.stringify(result)})`,
  );
}

{
  const started = Date.now();
  const { result } = await probe("#!/bin/sh\nsleep 5\n", undefined, 50);
  assert(
    result.status === "unusable" && /worktree-setup/.test(result.reason) && /wall clock|timed out/i.test(result.reason),
    `a hook past the remaining deadline is infrastructure (${JSON.stringify(result)})`,
  );
  assert(Date.now() - started < 3_000, "the hook timeout actually bounds the child");
}

for (const dir of ROOTS) {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // best effort
  }
}
if (failures() !== 0) process.exit(1);
