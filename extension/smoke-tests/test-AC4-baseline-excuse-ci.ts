#!/usr/bin/env bun
/** The ci full-tier excuse uses the same hook-provisioned base as the probe. */
import { rmSync } from "node:fs";
import { execp } from "../src/exec.ts";
import type { CiDeps } from "../src/lean/ci-deps.ts";
import { fullTierExcuse } from "../src/lean/ci-excuse.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { ROOTS, makeRepo } from "./lib/lean-specify-fixture.ts";

const { assert, failures } = makeAssert();
const ENV = "PI_ENSEMBLE_LEAN_BASELINE_BASE_SETUP";
const TIER = "sh tier.sh";
const FAILURE = "FAIL tests/t.sh > generated";
const TIER_SCRIPT = `#!/bin/sh
if [ ! -f gen.txt ]; then
  echo "generated input missing" >&2
  exit 1
fi
echo "${FAILURE}" >&2
exit 1
`;

async function excuse(
  lever: string | undefined,
  hook = "#!/bin/sh\nprintf generated > gen.txt\n",
  deadlineMs?: number,
) {
  const { repoRoot, baseSha } = makeRepo({
    ".gitignore": ".worktrees/\ngen.txt\n",
    ".pi/worktree-setup": hook,
    "tier.sh": TIER_SCRIPT,
  });
  const ctx = {
    repoRoot,
    issue: 2671,
    run: { baseSha, ...(deadlineMs === undefined ? {} : { deadlineMs }) },
    now: () => 0,
  } as HandlerCtx;
  const deps = { exec: execp } as CiDeps;
  return await withEnv({ [ENV]: lever }, async () =>
    fullTierExcuse({
      deps,
      ctx,
      full: TIER,
      wt: repoRoot,
      stream: FAILURE,
      ran: { code: 1, stdout: FAILURE, stderr: "" },
      timeoutMs: 5_000,
    }),
  );
}

const on = await excuse(undefined);
assert(
  on.kind === "excused" && on.record.cmd === TIER && on.record.names.includes(FAILURE),
  `(on) the full tier ${TIER} is excused over the hook-provisioned base (${JSON.stringify(on)})`,
);

const off = await excuse("0");
assert(
  off.kind === "refused" && off.why.includes("the head printed a line the base did not"),
  `(0) the full tier ${TIER} is not excused from the unprovisioned base (${JSON.stringify(off)})`,
);
assert(off.kind === "refused" && off.why.includes(FAILURE), "(0) the refusal names the full tier's failure");

const failed = await excuse(undefined, "#!/bin/sh\nexit 9\n");
assert(
  failed.kind === "refused" && failed.why.includes(".pi/worktree-setup failed (exit 9)"),
  `(failure) the full tier ${TIER} is not excused when its base hook fails (${JSON.stringify(failed)})`,
);

const timed = await withEnv({ PI_ENSEMBLE_HANDOFF_TIMEOUT_MS: "1000" }, async () =>
  excuse(undefined, "#!/bin/sh\nsleep 1\n", 1050),
);
assert(
  timed.kind === "refused" && timed.why.includes(".pi/worktree-setup exceeded its 50 ms"),
  `(deadline) the full tier ${TIER} is refused when the hook exceeds the remaining run time (${JSON.stringify(timed)})`,
);

for (const dir of ROOTS) rmSync(dir, { recursive: true, force: true });
process.exit(failures());
