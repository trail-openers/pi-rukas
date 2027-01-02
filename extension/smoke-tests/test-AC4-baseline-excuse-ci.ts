#!/usr/bin/env bun
/** CI's full-tier excuse uses the same hook-provisioned base as the tier probe. */
import { rmSync } from "node:fs";
import { execp } from "../src/exec.ts";
import type { CiDeps } from "../src/lean/ci-deps.ts";
import { fullTierExcuse } from "../src/lean/ci-excuse.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { VerifyInfraError } from "../src/lean/verify-types.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { ROOTS, makeRepo } from "./lib/lean-specify-fixture.ts";

const { assert, failures } = makeAssert();
const ENV = "PI_ENSEMBLE_LEAN_BASELINE_BASE_SETUP";
const TIER = "sh tier.sh";
const FAILURE = "FAILED tests/generated.py::test_input - Assert";
const TIER_SCRIPT = `#!/bin/sh
if [ ! -f gen.txt ]; then
  echo "FAILED tests/generated.py::test_input - missing" >&2
  exit 1
fi
echo "${FAILURE}" >&2
exit 1
`;

async function excuse(lever?: string, hook = "#!/bin/sh\necho generated > gen.txt\n", deadlineMs?: number) {
  const { repoRoot, baseSha } = makeRepo({
    ".gitignore": ".worktrees/\ngen.txt\n",
    ".pi/worktree-setup": hook,
    "tier.sh": TIER_SCRIPT,
  });
  const ctx = {
    repoRoot,
    issue: 2666,
    run: { baseSha, ...(deadlineMs === undefined ? {} : { deadlineMs }) },
    now: () => 0,
  } as HandlerCtx;
  return await withEnv({ [ENV]: lever }, () =>
    fullTierExcuse({
      deps: { exec: execp } as CiDeps,
      ctx,
      full: TIER,
      baseFull: TIER,
      wt: repoRoot,
      stream: FAILURE,
      ran: { code: 1, stdout: FAILURE, stderr: "" },
      timeoutMs: 5_000,
    }),
  );
}

const on = await excuse();
assert(
  on.kind === "excused" && on.record.cmd === TIER && on.record.names.includes(FAILURE),
  `(on) the full tier ${TIER} is excused over the hook-provisioned base`,
);
const off = await excuse("0");
assert(
  off.kind === "refused" && off.why.includes("the head printed a line the base did not"),
  `(0) the full tier ${TIER} is not excused from the unprovisioned base`,
);
assert(off.kind === "refused" && off.why.includes(FAILURE), "(0) the refusal names the failure");

let failed: unknown;
try {
  await excuse(undefined, "#!/bin/sh\nexit 9\n");
} catch (err) {
  failed = err;
}
assert(
  failed instanceof VerifyInfraError && failed.message.includes(".pi/worktree-setup failed (exit 9)"),
  `(failure) a failed hook is a CI infrastructure refusal, never an excuse (${String(failed)})`,
);

let timed: unknown;
await withEnv({ PI_ENSEMBLE_HANDOFF_TIMEOUT_MS: "1000" }, async () => {
  try {
    await excuse(undefined, "#!/bin/sh\nsleep 1\n", 1050);
  } catch (err) {
    timed = err;
  }
});
assert(
  timed instanceof VerifyInfraError && timed.message.includes(".pi/worktree-setup exceeded its 50 ms"),
  `(deadline) the full tier is refused when the hook exceeds the remaining run time (${String(timed)})`,
);

for (const dir of ROOTS) rmSync(dir, { recursive: true, force: true });
process.exit(failures());
