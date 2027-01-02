#!/usr/bin/env bun
import { WITHHELD } from "../src/lean-public-words.ts";
/** Lean's forge-comment fallback uses the shared refusal diagnostic without leaking its rule. */
import { forgeDecline } from "../src/lean-report.ts";
import type { Step } from "../src/lean/state.ts";
import { withEnv } from "./lib/env-scope.ts";
import { ISSUE, container, fakeForge } from "./lib/lean-fake-forge.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const forge = fakeForge("gitlab", "ticket", "falcon");
const at = container(forge);
const steps: Step[] = [
  {
    key: `${ISSUE}:ready:0`,
    state: "ready",
    startedAt: 1,
    outcome: { kind: "fail", failedRules: ["falcon"] },
  },
];
const written: string[] = [];
const realWrite = process.stderr.write.bind(process.stderr);
process.stderr.write = ((chunk: string | Uint8Array): boolean => {
  written.push(typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk));
  return true;
}) as typeof process.stderr.write;
try {
  let outcome: Awaited<ReturnType<typeof forgeDecline>> | undefined;
  await withEnv({ ...forge.env, PI_ENSEMBLE_DEBUG: "1" }, async () => {
    outcome = await forgeDecline(at.dir, ISSUE, steps);
  });
  const trace = written.join("");
  assert(
    outcome?.posted === true,
    `the clean withheld comment is posted (${JSON.stringify(outcome)})`,
  );
  assert(
    (outcome?.report ?? "").includes(WITHHELD),
    `the published report is withheld (${JSON.stringify(outcome)})`,
  );
  assert(trace.includes("gitlab.com"), "the comment trace names the forge host");
  assert(trace.includes("surface=issue comment"), "the comment trace names the surface");
  assert(trace.includes("private denylist line"), "the comment trace names the category");
  assert(
    trace.includes("visibility=could-not-check"),
    "the comment trace names unknown visibility",
  );
  assert(
    trace.includes("Refused: this publish could not be checked"),
    "the comment trace carries the shared refusal wording",
  );
  assert(trace.includes("acme/widgets"), "the comment trace names the resolved target");
  assert(!trace.includes("falcon"), "the comment trace does not print the matched term");
} finally {
  process.stderr.write = realWrite;
  at.cleanup();
  forge.cleanup();
}

process.exit(exit);
