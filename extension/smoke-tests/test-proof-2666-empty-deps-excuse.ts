#!/usr/bin/env bun
import assert from "node:assert";
import { rmSync } from "node:fs";
import { execp } from "../src/exec.ts";
import type { CiDeps } from "../src/lean/ci-deps.ts";
import { fullTierExcuse } from "../src/lean/ci-excuse.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { ROOTS, git, makeRepo, put } from "./lib/lean-specify-fixture.ts";

const FAILURE = "FAIL tests/t.sh > dependency";
const made = makeRepo({
  ".gitignore": ".worktrees/\n",
  ".pi/worktree-setup": "#!/bin/sh\nrm -rf node_modules\nmkdir node_modules\n",
  "tier.sh": `#!/bin/sh\nif [ -f node_modules/dep/index.js ]; then exit 0; fi\necho '${FAILURE}' >&2\nexit 1\n`,
});
const { repoRoot } = made;
put(repoRoot, "node_modules/dep/index.js", "export const dep = 1;\n");
git(repoRoot, "add", "-f", "node_modules/dep/index.js");
git(repoRoot, "commit", "-q", "-m", "track dependency");
const baseSha = git(repoRoot, "rev-parse", "HEAD");
let hookRan = false;
const exec = ((cmd: string, opts: Record<string, unknown> = {}) => {
  if (cmd.includes(".pi/worktree-setup")) hookRan = true;
  return execp(cmd, opts as never);
}) as never;

try {
  const ctx = { repoRoot, issue: 2666, run: { baseSha }, now: () => 0 } as HandlerCtx;
  const result = await fullTierExcuse({
    deps: { exec } as CiDeps,
    ctx,
    full: "sh tier.sh",
    wt: repoRoot,
    stream: FAILURE,
    ran: { code: 1, stdout: FAILURE, stderr: "" },
    timeoutMs: 5_000,
  });
  if (hookRan)
    assert.equal(result.kind, "refused", "an emptied dependency tree must never license a full-tier excuse");
} finally {
  for (const dir of ROOTS) rmSync(dir, { recursive: true, force: true });
}
