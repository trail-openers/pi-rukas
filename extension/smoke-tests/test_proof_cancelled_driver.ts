import { strict as assert } from "node:assert";
import { startJob } from "../src/async-jobs.ts";
import type { DispatchResult } from "../src/types.ts";

const reports: string[] = [];
const handle = startJob(
  {
    sendUserMessage: (content: string) => {
      reports.push(content);
    },
  } as never,
  {
    label: "plan-driver",
    role: "plan-driver",
    reportKind: "driver",
    skipDeck: true,
    work: async () =>
      ({
        role: "plan-driver",
        ok: false,
        text: "PLAN CANCELLED — killed during investigate",
        toolUses: [],
        ms: 0,
        exitCode: null,
        killCause: "abort",
      }) as DispatchResult,
  },
);
await handle.completion;
assert(
  reports.some((report) => report.includes("PLAN CANCELLED")),
  "the cancelled driver report must retain its report text",
);
assert(
  !reports.some((report) => report.includes("no child started")),
  "a cancelled driver aggregate is not a child that never started",
);
