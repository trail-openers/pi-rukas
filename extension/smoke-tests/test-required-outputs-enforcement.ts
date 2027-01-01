#!/usr/bin/env bun
/** Required-output enforcement, same-session re-ask, and harness verification. */
import { dispatchReportDone } from "../src/async-jobs-report.ts";
import { enforceRequiredOutputs } from "../src/required-outputs-dispatch.ts";
import { verifyRequiredOutputs } from "../src/required-outputs-verify.ts";
import { checkRequiredOutputs } from "../src/required-outputs.ts";
import type { DispatchResult } from "../src/types.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

function result(over: Partial<DispatchResult> = {}): DispatchResult {
  return {
    role: "developer",
    ok: true,
    text: "Task complete: done",
    toolUses: [],
    ms: 1,
    exitCode: 0,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 1 },
    ...over,
  };
}

const declaration = ["Gate table", "Mutant table"] as const;
const complete = [
  "Task complete: required outputs delivered.",
  "",
  "## Gate table",
  "| gate | exit |",
  "| smoke | 0 |",
  "",
  "## Mutant table",
  "| mutant | killed |",
  "| yes | yes |",
].join("\n");
const missing = complete.replace(/## Mutant table[\s\S]*$/, "");

// A pre-populated report cannot leave a failed declaration marked ok.
{
  const prepopulated = result({ text: missing });
  prepopulated.requiredOutputs = checkRequiredOutputs(prepopulated, declaration)!;
  const enforced = await enforceRequiredOutputs(prepopulated, {
    role: "developer",
    prompt: "p",
    requiredOutputs: declaration,
  });
  assert(!enforced.ok && enforced.requiredOutputs?.status === "missing", "a pre-populated miss is failed");
  let invalidThrew = false;
  try {
    await enforceRequiredOutputs(prepopulated, {
      role: "developer",
      prompt: "p",
      requiredOutputs: [],
    });
  } catch {
    invalidThrew = true;
  }
  assert(invalidThrew, "a pre-populated result does not bypass declaration validation");

  const staleComplete = result({ text: complete, stopReason: "length" });
  staleComplete.requiredOutputs = checkRequiredOutputs(
    result({ text: complete }),
    declaration,
  )!;
  const staleEnforced = await enforceRequiredOutputs(staleComplete, {
    role: "developer",
    prompt: "p",
    requiredOutputs: declaration,
  });
  assert(
    !staleEnforced.ok && staleEnforced.requiredOutputs?.status === "truncated",
    "a stale complete report cannot hide a cut-off result",
  );
}

// One same-session re-ask, and never a silent second retry.
{
  const first = result({
    text: missing,
    transcriptPath: "/tmp/required-output-session",
  });
  let calls = 0;
  const recovered = await enforceRequiredOutputs(
    first,
    { role: "developer", prompt: "p", requiredOutputs: declaration },
    {
      reask: async () => {
        calls++;
        return result({
          text: complete,
          transcriptPath: "/tmp/required-output-session",
        });
      },
    },
  );
  assert(
    calls === 1 && recovered.ok && recovered.requiredOutputs?.status === "complete",
    "one continuation can recover a missing report",
  );
  assert(recovered.requiredOutputs?.reasked === true, "the continuation is recorded");

  calls = 0;
  const secondMiss = await enforceRequiredOutputs(
    result({ text: missing, transcriptPath: "/tmp/required-output-session" }),
    { role: "developer", prompt: "p", requiredOutputs: declaration },
    {
      reask: async () => {
        calls++;
        return result({
          text: missing,
          transcriptPath: "/tmp/required-output-session",
        });
      },
    },
  );
  assert(
    calls === 1 && !secondMiss.ok && secondMiss.requiredOutputs?.status === "missing",
    "a second miss is reported, not retried",
  );
  assert(
    secondMiss.requiredOutputs?.reasked === true,
    "the second-miss result carries the re-ask fact",
  );

  const continuedCut = await enforceRequiredOutputs(
    result({ text: missing, transcriptPath: "/tmp/required-output-session" }),
    { role: "developer", prompt: "p", requiredOutputs: declaration },
    {
      reask: async () =>
        result({
          text: complete,
          ok: false,
          killCause: "inactivity",
          exitCode: 137,
          transcriptPath: "/tmp/required-output-session",
        }),
    },
  );
  assert(
    continuedCut.requiredOutputs?.status === "truncated" &&
      !continuedCut.ok &&
      continuedCut.exitCode === 137,
    "a continuation cut off by a bound stays cut off with its own exit code",
  );

  calls = 0;
  const otherRole = await enforceRequiredOutputs(
    result({
      role: "explore",
      text: missing,
      transcriptPath: "/tmp/required-output-session",
    }),
    { role: "explore", prompt: "p", requiredOutputs: declaration },
    {
      reask: async () => {
        calls++;
        return result({ text: complete });
      },
    },
  );
  assert(
    calls === 0 && !otherRole.ok,
    "a role without continuation support is reported without a re-ask",
  );

  calls = 0;
  const cut = await enforceRequiredOutputs(
    result({
      text: missing,
      stopReason: "length",
      transcriptPath: "/tmp/required-output-session",
    }),
    { role: "developer", prompt: "p", requiredOutputs: declaration },
    {
      reask: async () => {
        calls++;
        return result({ text: complete });
      },
    },
  );
  assert(
    calls === 0 && cut.requiredOutputs?.status === "truncated",
    "a cut-off report is not mislabeled as a missing-item refusal",
  );
}

// Harness-derived checks never compare the child's claimed body.
{
  const unverifiedDeclaration = [
    {
      name: "Changed files",
      verify: "changed-files" as const,
      expected: ["src/real.ts"],
    },
  ];
  const unverified = result({ text: "Task complete\n## Changed files\nchild claim" });
  unverified.requiredOutputs = checkRequiredOutputs(unverified, unverifiedDeclaration)!;
  assert(
    !dispatchReportDone(unverified),
    "a present but not-yet-verified harness item is not done",
  );
  const verifiedEnforced = await enforceRequiredOutputs(
    unverified,
    { role: "developer", prompt: "p", requiredOutputs: unverifiedDeclaration },
    { verify: { run: async () => ({ stdout: "src/real.ts\n" }) } },
  );
  assert(
    verifiedEnforced.ok && verifiedEnforced.requiredOutputs?.checks[0]?.verification === "verified",
    "enforcement runs a precomputed report's harness-derived verification",
  );

  const claimed = checkRequiredOutputs(
    result({ text: "Task complete\n## Gate table\nsmoke exit: 99" }),
    ["Gate table"],
  )!;
  const claimedVerified = await verifyRequiredOutputs(claimed, ["Gate table"], "/repo");
  assert(
    claimedVerified.status === "complete" &&
      claimedVerified.checks[0]?.verification === "claimed" &&
      claimedVerified.failed.length === 0,
    "a child-claimed gate result stays a claim, not harness truth",
  );

  const changedDeclaration = [
    {
      name: "Changed files",
      verify: "changed-files" as const,
      expected: ["src/real.ts"],
    },
  ];
  const changed = checkRequiredOutputs(
    result({
      text: "Task complete\n## Changed files\nchild says src/not-real.ts",
    }),
    changedDeclaration,
  )!;
  const verified = await verifyRequiredOutputs(changed, changedDeclaration, "/repo", {
    run: async () => ({ stdout: "src/other.ts\n" }),
  });
  assert(verified.failed.includes("Changed files"), "a harness-derived mismatch is not verified");
  assert(
    verified.checks[0]?.value?.join(",") === "src/other.ts",
    "the verifier records the git-derived list, not the child claim",
  );

  const lineDeclaration = [
    {
      name: "Line count",
      verify: "line-count" as const,
      path: "src/a.ts",
      expected: 2,
    },
  ];
  const line = checkRequiredOutputs(
    result({ text: "Task complete\n## Line count\n3" }),
    lineDeclaration,
  )!;
  const lineVerified = await verifyRequiredOutputs(line, lineDeclaration, "/repo", {
    read: async () => "one\ntwo\n",
  });
  assert(
    lineVerified.checks[0]?.verification === "verified" && lineVerified.checks[0]?.value === 2,
    "the harness reads the file line count itself",
  );
}

process.exit(exit);
