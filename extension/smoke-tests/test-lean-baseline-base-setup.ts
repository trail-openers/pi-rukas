#!/usr/bin/env bun
/** The baseline probe provisions its throwaway base like the run's own worktree. */
import { existsSync, readFileSync, symlinkSync } from "node:fs";
import path from "node:path";
import { execp } from "../src/exec.ts";
import {
  baselineProbeWorktreePath,
  classifyBaseRun,
  probeTierAtBase,
} from "../src/lean/verify-baseline.ts";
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
) {
  return await probeTierAtBase({
    repoRoot: f.repoRoot,
    baseSha: f.baseSha,
    issue: f.issue,
    cmd: "sh tier.sh",
    timeoutMs,
    ...(remainingMs === undefined ? {} : { remainingMs }),
    exec: execp,
  });
}

assert(
  classifyBaseRun({ code: 1, stdout: "Cannot find module 'x'", stderr: "" }).status === "unknown",
  "a dependency-starved base classifies as unknown, never red",
);

// The hook generates the input the tier needs, and its source-side precondition
// problem must not be mistaken for a hook failure.
await withEnv({ [ENV]: undefined, [MARK]: "" }, async () => {
  const f = fixture(2666, MARKING_HOOK);
  await withEnv({ [MARK]: f.marks }, async () => {
    assert(markCount(f) === 0, "(on) the probe tree has no mark before the probe");
    const result = await probe(f);
    assert(result.status === "green", `(on) the hook-generated input makes the base green (got ${result.status}: ${"reason" in result ? result.reason : ""})`);
    assert(markCount(f) === 1, "(on) the hook ran once in the probe's own tree");
    assert(!existsSync(f.probeDir), "(on) the dirty probe tree is removed");
  });
});

// A project with no hook keeps the original symlink provisioning.
await withEnv({ [ENV]: undefined }, async () => {
  const { repoRoot, baseSha } = makeRepo({
    ".gitignore": ".worktrees/\nnode_modules\n",
    "tier.sh": "#!/bin/sh\n[ -f node_modules/dep/index.js ] || { echo 'dependency missing' >&2; exit 1; }\n",
  });
  put(repoRoot, "node_modules/dep/index.js", "export const dep = 1;\n");
  const result = await probeTierAtBase({
    repoRoot,
    baseSha,
    issue: 2673,
    cmd: "sh tier.sh",
    timeoutMs: 2_000,
    exec: execp,
  });
  assert(result.status === "green", `(no hook) the symlinked dependency makes the base green (got ${result.status})`);
});

// Literal 0 restores the old symlink-only path, including not running the hook.
await withEnv({ [ENV]: "0" }, async () => {
  const f = fixture(2667, MARKING_HOOK);
  await withEnv({ [MARK]: f.marks }, async () => {
    let deadlineReads = 0;
    const result = await probe(f, 2_000, () => {
      deadlineReads++;
      return 50;
    });
    assert(result.status === "red", `(0) without provisioning the generated-input tier is red (got ${result.status})`);
    assert(markCount(f) === 0, "(0) the hook did not run in the probe tree");
    assert(deadlineReads === 0, "(0) the symlink path does not read the hook deadline");
  });
});

// Even with the lever off, a base commit's undelivered dependency is unknown,
// never a red that could license an excuse.
await withEnv({ [ENV]: "0" }, async () => {
  const f = fixture(2671, MARKING_HOOK);
  symlinkSync("missing-dependency", path.join(f.repoRoot, "node_modules"));
  git(f.repoRoot, "add", "-f", "node_modules");
  git(f.repoRoot, "commit", "-q", "-m", "track a broken dependency link");
  f.baseSha = git(f.repoRoot, "rev-parse", "HEAD");
  const result = await probe(f);
  assert(
    result.status === "unknown",
    `(0 deps) an undelivered tracked dependency stays unknown, not red (got ${result.status})`,
  );
});

// A hook's own non-zero exit is infrastructure, not a base colour.
await withEnv({ [ENV]: undefined }, async () => {
  const f = fixture(2668, "#!/bin/sh\nexit 7\n");
  const result = await probe(f);
  assert(result.status === "unusable", `(failure) a failed hook refuses the probe (got ${result.status})`);
  assert(
    result.status === "unusable" && result.reason.includes(".pi/worktree-setup failed (exit 7)"),
    `(failure) the refusal names the hook and its exit code (${result.status === "unusable" ? result.reason : ""})`,
  );
});

// The call-site bound also bounds the hook, rather than leaving it to its default.
await withEnv({ [ENV]: undefined }, async () => {
  const f = fixture(2669, "#!/bin/sh\nsleep 1\n");
  const result = await probe(f, 5_000, () => 50);
  assert(result.status === "unusable", `(timeout) a hook past the call-site bound refuses the probe (got ${result.status})`);
  assert(
    result.status === "unusable" && result.reason.includes(".pi/worktree-setup") && result.reason.includes("50"),
    `(timeout) the refusal names the hook and its bound (${result.status === "unusable" ? result.reason : ""})`,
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
    result.status === "unusable" && result.reason.includes("real cause") && result.reason.length < 1_000,
    `(chatty hook) the bounded refusal keeps the real cause (got ${result.status}: ${result.status === "unusable" ? result.reason.slice(0, 160) : ""})`,
  );
});

// No time left is a refused hook, not an unbounded hook.
await withEnv({ [ENV]: undefined }, async () => {
  const f = fixture(2672, "#!/bin/sh\nsleep 1\n");
  const result = await probe(f, 5_000, () => 0);
  assert(
    result.status === "unusable" && result.reason.includes(".pi/worktree-setup"),
    `(zero deadline) no remaining budget refuses provisioning (got ${result.status})`,
  );
});

// Ask the BASE COMMIT what dependencies it tracks. The source tree has one, but
// the hook removes it in the throwaway checkout, so the tier must not be judged.
await withEnv({ [ENV]: undefined }, async () => {
  const f = fixture(2670, "#!/bin/sh\nrm -rf node_modules\nprintf generated > gen.txt\n", {
    "node_modules/dep/index.js": "export const dep = 1;\n",
  });
  git(f.repoRoot, "add", "-f", "node_modules/dep/index.js");
  git(f.repoRoot, "commit", "-q", "-m", "track the dependency");
  f.baseSha = git(f.repoRoot, "rev-parse", "HEAD");
  const result = await probe(f);
  assert(result.status === "unknown", `(deps) an undelivered tracked dependency is unknown, not red (got ${result.status})`);
  assert(
    result.status === "unknown" && result.reason.includes("dependenc"),
    `(deps) the unknown reason names dependency delivery (${result.status === "unknown" ? result.reason : ""})`,
  );
});

for (const dir of ROOTS) {
  try {
    (await import("node:fs")).rmSync(dir, { recursive: true, force: true });
  } catch {
    // best effort
  }
}
process.exit(failures());
