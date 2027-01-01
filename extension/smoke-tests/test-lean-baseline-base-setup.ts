#!/usr/bin/env bun
/** The baseline probe provisions its disposable base like the run's own tree. */
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { execp } from "../src/exec.ts";
import {
  baselineProbeWorktreePath,
  classifyBaseRun,
  probeTierAtBase,
} from "../src/lean/verify-baseline.ts";
import type { VerifyExec } from "../src/lean/verify-types.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { ROOTS, git, makeRepo, outsideDir, put } from "./lib/lean-specify-fixture.ts";

const { assert, failures } = makeAssert();
const ENV = "PI_ENSEMBLE_LEAN_BASELINE_BASE_SETUP";
const MARK = "PI_RUKAS_TEST_HOOK_MARKS";
const TIER = `#!/bin/sh
if [ ! -f gen.txt ]; then
  echo "generated input missing" >&2
  exit 1
fi
echo "tier passed"
exit 0
`;
const MARKING_HOOK = `#!/bin/sh
[ -n "\${PI_RUKAS_TEST_HOOK_MARKS:-}" ] || exit 0
printf '%s\\n' "$PWD" >> "$PI_RUKAS_TEST_HOOK_MARKS/hook-paths"
printf generated > gen.txt
`;

function fixture(issue: number, hook: string, extra: Record<string, string> = {}) {
  const marks = outsideDir();
  const made = makeRepo({
    ".gitignore": ".worktrees/\ngen.txt\nnode_modules\n",
    ".pi/worktree-setup": hook,
    "pyproject.toml": "[project]\nname = 'p'\n",
    "tier.sh": TIER,
    ...extra,
  });
  return {
    ...made,
    issue,
    marks,
    probeDir: baselineProbeWorktreePath(made.repoRoot, issue),
  };
}

function markCount(f: ReturnType<typeof fixture>): number {
  const marker = path.join(f.marks, "hook-paths");
  if (!existsSync(marker)) return 0;
  return readFileSync(marker, "utf8")
    .split("\n")
    .filter((line) => line === f.probeDir).length;
}

async function probe(
  f: ReturnType<typeof fixture>,
  timeoutMs = 2_000,
  remainingMs?: () => number,
  exec: VerifyExec = execp,
) {
  return await probeTierAtBase({
    repoRoot: f.repoRoot,
    baseSha: f.baseSha,
    issue: f.issue,
    cmd: "sh tier.sh",
    timeoutMs,
    ...(remainingMs === undefined ? {} : { remainingMs }),
    exec,
  });
}

assert(
  classifyBaseRun({ code: 1, stdout: "Cannot find module 'x'", stderr: "" }).status === "unknown",
  "a dependency-starved base classifies as unknown, never red",
);

// The hook generates the input the tier needs. Its source-side precondition problem is not a
// hook failure: with no dependency tree at repoRoot the base commit has nothing to deliver.
await withEnv({ [ENV]: undefined }, async () => {
  const f = fixture(2666, MARKING_HOOK);
  await withEnv({ [MARK]: f.marks }, async () => {
    assert(markCount(f) === 0, "(on) the probe tree has no mark before the probe");
    const result = await probe(f);
    assert(
      result.status === "green",
      `(on) the hook-generated input makes the base green (got ${result.status}: ${"reason" in result ? result.reason : ""})`,
    );
    assert(markCount(f) === 1, "(on) the hook ran once in the probe's own tree");
    assert(!existsSync(f.probeDir), "(on) the dirty probe tree is removed");
  });
});

// Literal 0 restores the old symlink-only path and does not even read the hook deadline.
await withEnv({ [ENV]: "0" }, async () => {
  const f = fixture(2667, MARKING_HOOK);
  await withEnv({ [MARK]: f.marks }, async () => {
    let deadlineReads = 0;
    const result = await probe(f, 2_000, () => {
      deadlineReads++;
      return 50;
    });
    assert(result.status === "red", `(0) without provisioning the generated-input tier is red`);
    assert(markCount(f) === 0, "(0) the hook did not run in the probe tree");
    assert(deadlineReads === 0, "(0) the symlink path does not read the hook deadline");
  });
});

// With no hook, on and off issue the identical executor sequence and preserve the symlink path.
async function noHookCalls(
  repoRoot: string,
  baseSha: string,
  lever: string | undefined,
) {
  const calls: unknown[] = [];
  const exec: VerifyExec = (cmd, opts) => {
    calls.push({
      cmd,
      argv: opts?.argv,
      cwd: opts?.cwd,
      timeout: opts?.timeout,
      maxBuffer: opts?.maxBuffer,
      killGroup: opts?.killGroup,
    });
    return execp(cmd, opts);
  };
  await withEnv({ [ENV]: lever }, () =>
    probeTierAtBase({
      repoRoot,
      baseSha,
      issue: 2673,
      cmd: "sh tier.sh",
      timeoutMs: 2_000,
      remainingMs: () => {
        throw new Error("the no-hook path must not read the hook deadline");
      },
      exec,
    }),
  );
  return calls;
}
{
  const { repoRoot, baseSha } = makeRepo({
    ".gitignore": ".worktrees/\nnode_modules\n",
    "tier.sh": "#!/bin/sh\nexit 0\n",
  });
  put(repoRoot, "node_modules/dep/index.js", "export const dep = 1;\n");
  const on = await noHookCalls(repoRoot, baseSha, undefined);
  const off = await noHookCalls(repoRoot, baseSha, "0");
  assert(
    JSON.stringify(on) === JSON.stringify(off),
    "(no hook) literal 0 preserves the symlink-only executor sequence byte for byte",
  );
}

// The no-hook path really does link a dependency into the base checkout.
{
  const { repoRoot, baseSha } = makeRepo({
    ".gitignore": ".worktrees/\nnode_modules\n",
    "tier.sh": "#!/bin/sh\n[ -f node_modules/dep/index.js ] || { echo 'dependency missing' >&2; exit 1; }\necho 'tier passed'\n",
  });
  put(repoRoot, "node_modules/dep/index.js", "export const dep = 1;\n");
  const result = await probeTierAtBase({
    repoRoot,
    baseSha,
    issue: 2677,
    cmd: "sh tier.sh",
    timeoutMs: 2_000,
    exec: execp,
  });
  assert(result.status === "green", `(no hook) the symlinked dependency makes the base green`);
}

// A symlink provisioning failure cannot become an excuse-eligible red base.
{
  const { repoRoot, baseSha } = makeRepo({
    ".gitignore": ".worktrees/\nnode_modules\n",
    "tier.sh": "#!/bin/sh\necho ordinary failure >&2\nexit 1\n",
  });
  put(repoRoot, "node_modules/dep/index.js", "export const dep = 1;\n");
  const issue = 2679;
  const probeDir = baselineProbeWorktreePath(repoRoot, issue);
  const exec: VerifyExec = async (cmd, opts) => {
    const result = await execp(cmd, opts);
    if (cmd === "git" && opts?.argv?.includes("worktree") && opts.argv.includes("add"))
      mkdirSync(path.join(probeDir, "node_modules"), { recursive: true });
    return result;
  };
  const result = await probeTierAtBase({
    repoRoot,
    baseSha,
    issue,
    cmd: "sh tier.sh",
    timeoutMs: 2_000,
    exec,
  });
  assert(
    result.status === "unknown" && result.reason.includes("dependenc"),
    `(symlink failure) a provisioning problem is unknown, not an excuse-eligible red (${result.status})`,
  );
}

// A hook's own non-zero exit is infrastructure, not a base colour.
await withEnv({ [ENV]: undefined }, async () => {
  const f = fixture(2668, "#!/bin/sh\nexit 7\n");
  const result = await probe(f);
  assert(result.status === "unusable", `(failure) a failed hook refuses the probe`);
  assert(
    result.status === "unusable" && result.reason.includes(".pi/worktree-setup failed (exit 7)"),
    `(failure) the refusal names the hook and its exit code`,
  );
});

// The call-site bound also bounds the hook, rather than leaving it to its default.
await withEnv({ [ENV]: undefined }, async () => {
  const f = fixture(2669, "#!/bin/sh\nsleep 1\n");
  const result = await probe(f, 5_000, () => 50);
  assert(result.status === "unusable", `(timeout) a hook past the call-site bound refuses`);
  assert(
    result.status === "unusable" &&
      result.reason.includes(".pi/worktree-setup") &&
      result.reason.includes("50"),
    `(timeout) the refusal names the hook and its bound`,
  );
});

// Precondition git probes share the run budget, and the hook gets what remains after them.
await withEnv({ [ENV]: undefined }, async () => {
  const f = fixture(2678, "#!/bin/sh\nexit 0\n");
  put(f.repoRoot, "node_modules/dep/index.js", "export const dep = 1;\n");
  let now = 0;
  let preconditionReads = 0;
  let probeTimeout: number | undefined;
  let hookTimeout: number | undefined;
  const exec: VerifyExec = (cmd, opts) => {
    if (cmd === "git" && opts?.argv?.includes("check-ignore")) {
      probeTimeout = opts.timeout;
      if (preconditionReads++ === 0) now += 80;
    }
    if (cmd.includes("worktree-setup")) hookTimeout = opts?.timeout;
    return execp(cmd, opts);
  };
  await probe(f, 5_000, () => Math.max(0, 100 - now), exec);
  assert(
    probeTimeout === 100,
    `(precondition) the git probe inherits the remaining bound (got ${String(probeTimeout)})`,
  );
  assert(
    hookTimeout !== undefined && hookTimeout <= 20,
    `(precondition) slow provisioning reduces the hook bound (got ${String(hookTimeout)})`,
  );
});

// Chatty output cannot crowd the hook's actionable cause out of the refusal.
await withEnv({ [ENV]: undefined }, async () => {
  const f = fixture(
    2674,
    "#!/bin/sh\nprintf 'worktree-setup: ERROR: real cause\\n' >&2\nprintf '%1100000s' x >&2\nexit 7\n",
  );
  const result = await probe(f);
  assert(
    result.status === "unusable" &&
      result.reason.includes("real cause") &&
      result.reason.length < 1_000,
    `(chatty hook) the bounded refusal keeps the real cause`,
  );
});

// No time left is a refused hook, not an unbounded hook.
await withEnv({ [ENV]: undefined }, async () => {
  const f = fixture(2672, "#!/bin/sh\nsleep 1\n");
  const result = await probe(f, 5_000, () => 0);
  assert(
    result.status === "unusable" && result.reason.includes(".pi/worktree-setup"),
    `(zero deadline) no remaining budget refuses provisioning`,
  );
});

// Ask the BASE COMMIT what dependencies it tracks. The hook removes the tracked tree in the
// throwaway checkout, so the tier must not become an excuse-eligible colour.
await withEnv({ [ENV]: undefined }, async () => {
  const f = fixture(2670, "#!/bin/sh\nrm -rf node_modules\nprintf generated > gen.txt\n");
  put(f.repoRoot, "node_modules/dep/index.js", "export const dep = 1;\n");
  git(f.repoRoot, "add", "-f", "node_modules/dep/index.js");
  git(f.repoRoot, "commit", "-q", "-m", "track the dependency");
  f.baseSha = git(f.repoRoot, "rev-parse", "HEAD");
  const result = await probe(f);
  assert(
    result.status === "unknown" && result.reason.includes("dependenc"),
    `(deps) an undelivered tracked dependency is unknown, not red`,
  );
});

// Provisioning consumes the same run budget as the tier; the tier is not given a stale bound.
await withEnv({ [ENV]: undefined }, async () => {
  const f = fixture(2676, "#!/bin/sh\nsleep 0.05\nprintf generated > gen.txt\n", {
    "tier.sh": "#!/bin/sh\nsleep 1\nexit 0\n",
  });
  let elapsed = 0;
  let tierTimeout: number | undefined;
  let tierRemaining: number | undefined;
  const exec: VerifyExec = (cmd, opts) => {
    if (cmd.includes("worktree-setup")) elapsed = 150;
    if (cmd === "sh tier.sh") {
      tierTimeout = opts?.timeout;
      tierRemaining = Math.max(0, 200 - elapsed);
    }
    return execp(cmd, opts);
  };
  await probe(f, 5_000, () => Math.max(0, 200 - elapsed), exec);
  assert(
    tierTimeout !== undefined && tierTimeout <= (tierRemaining ?? 0),
    `(deadline) the tier keeps only the time left after the hook (got ${String(tierTimeout)} vs ${String(tierRemaining)})`,
  );
});

// A hook may generate untracked inputs, but may not make the probe judge different tracked bytes.
for (const mode of ["unstaged", "staged", "assume-unchanged", "skip-worktree"] as const) {
  await withEnv({ [ENV]: undefined }, async () => {
    const flag =
      mode === "assume-unchanged"
        ? "git update-index --assume-unchanged src/value.txt\n"
        : mode === "skip-worktree"
          ? "git update-index --skip-worktree src/value.txt\n"
          : "";
    const stage = mode === "staged" ? "git add src/value.txt\n" : "";
    const f = fixture(2675, `#!/bin/sh\necho generated > gen.txt\necho changed > src/value.txt\n${stage}${flag}`, {
      "src/value.txt": "base\n",
    });
    let tierRan = false;
    const exec: VerifyExec = (cmd, opts) => {
      if (cmd === "sh tier.sh") tierRan = true;
      return execp(cmd, opts);
    };
    const result = await probe(f, 2_000, undefined, exec);
    assert(
      result.status === "unknown" && /tracked|index flag/.test(result.reason),
      `(${mode}) a tracked edit is no base colour (got ${result.status})`,
    );
    assert(!tierRan, `(${mode}) the tier is not run over rewritten tracked bytes`);
  });
}

for (const dir of ROOTS) rmSync(dir, { recursive: true, force: true });
process.exit(failures());
