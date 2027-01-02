#!/usr/bin/env bun
/** #2756: the re-ask does not evaluate a deadline arm when its switch is off. */
import { VERDICT_REASK_BOUND_MS } from "../src/adversarial-verdict-reask-constants.ts";
import { reaskRoundOnce } from "../src/adversarial-verdict-reask.ts";
import type { DispatchResult } from "../src/types.ts";
import { captureWarns } from "./lib/capture-warns.ts";
import { withEnv } from "./lib/env-scope.ts";

const reviewer: DispatchResult = {
  role: "adversarial-developer",
  ok: true,
  text: "unreadable",
  toolUses: [],
  ms: 1,
  exitCode: 0,
  transcriptPath: "/tmp/reviewer-2756.jsonl",
};
const tally = { accumulateUsageOnly: () => {} };
let failures = 0;
const assert = (condition: boolean, message: string) => {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    failures++;
  }
};

{
  const asked: number[] = [];
  await reaskRoundOnce(
    reviewer,
    1,
    tally,
    {
      verdictReask: async (args) => {
        asked.push(args.boundMs);
        return { ok: false, reason: "no-answer" };
      },
      deadlineKillMs: () => 0,
    },
  );
  assert(asked[0] === 0, "an explicit zero deadline bound reaches the re-ask as zero");
}

{
  const asked: number[] = [];
  const warnings: string[] = [];
  await withEnv({ PI_ENSEMBLE_LEAN_STEP_DEADLINE_BOUND: "0" }, async () => {
    await captureWarns("WARN", warnings, async () => {
      await reaskRoundOnce(reviewer, 1, tally, {
        verdictReask: async (args) => {
          asked.push(args.boundMs);
          return { ok: false, reason: "no-answer" };
        },
        deadlineKillMs: () => {
          process.stderr.write("[pi-rukas] WARN deadline opts read\n");
          return 1;
        },
      });
    });
  });
  assert(
    asked[0] === VERDICT_REASK_BOUND_MS,
    "the off switch leaves the re-ask's own bound instead of evaluating the deadline arm",
  );
  assert(warnings.length === 0, "the off switch does not read the deadline opts or emit a WARN");
}

process.exit(failures === 0 ? 0 : 1);
