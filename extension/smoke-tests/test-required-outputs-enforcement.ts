#!/usr/bin/env bun
/** Required-output enforcement, same-session re-ask, and harness verification. */
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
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

  const continuedFailure = await enforceRequiredOutputs(
    result({ text: missing, transcriptPath: "/tmp/required-output-session" }),
    { role: "developer", prompt: "p", requiredOutputs: declaration },
    {
      reask: async () =>
        result({
          text: complete,
          exitCode: 1,
          transcriptPath: "/tmp/required-output-session",
        }),
    },
  );
  assert(
    !continuedFailure.ok && continuedFailure.requiredOutputs?.status === "truncated",
    "a continuation that exits nonzero cannot turn into a successful dispatch",
  );

  const providerFailure = result({
    text: complete,
    errorStop: { reason: "error", message: "provider failed" },
  });
  providerFailure.requiredOutputs = checkRequiredOutputs(providerFailure, declaration)!;
  assert(!dispatchReportDone(providerFailure), "a provider error is never done");
  const nonzero = result({ text: complete, exitCode: 1 });
  nonzero.requiredOutputs = checkRequiredOutputs(nonzero, declaration)!;
  assert(!dispatchReportDone(nonzero), "a nonzero exit is never done");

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
    calls === 1 && cut.ok && cut.requiredOutputs?.status === "complete",
    "a cut-off report with missing labels gets one same-session re-ask",
  );

  calls = 0;
  const cutWithAllLabels = await enforceRequiredOutputs(
    result({
      text: complete,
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
    calls === 0 && cutWithAllLabels.requiredOutputs?.status === "truncated",
    "a cut-off report with every label is not retried",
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

  const untrackedDeclaration = [
    { name: "Changed files", verify: "changed-files" as const },
  ];
  const untracked = checkRequiredOutputs(
    result({ text: "Task complete\n## Changed files\nclaim" }),
    untrackedDeclaration,
  )!;
  const untrackedVerified = await verifyRequiredOutputs(untracked, untrackedDeclaration, "/repo", {
    run: async (_command, _cwd, argv) => ({
      stdout: argv?.[0] === "ls-files" ? "src/new.ts\n" : "",
    }),
  });
  assert(
    untrackedVerified.checks[0]?.value?.includes("src/new.ts") === true,
    "the harness changed-file list includes untracked files",
  );

  const baseDeclaration = [
    { name: "Changed files", verify: "changed-files" as const },
  ];
  const based = checkRequiredOutputs(
    result({ text: "Task complete\n## Changed files\nclaim" }),
    baseDeclaration,
  )!;
  let diffBase: string | undefined;
  const basedVerified = await verifyRequiredOutputs(based, baseDeclaration, "/repo", {
    base: "dispatch-base",
    run: async (_command, _cwd, argv) => {
      if (argv?.[0] === "diff") diffBase = argv.at(-1);
      return { stdout: "" };
    },
  });
  assert(
    diffBase === "dispatch-base" && basedVerified.checks[0]?.verification === "verified",
    "the harness can diff committed child work against the dispatch base",
  );

  const root = mkdtempSync(path.join(tmpdir(), "required-output-lines-"));
  try {
    mkdirSync(path.join(root, "src"));
    writeFileSync(path.join(root, "src", "a.ts"), "one\ntwo\n");
    const lineDeclaration = [
      { name: "Line count", verify: "line-count" as const, path: "src/a.ts", expected: 2 },
    ];
    const line = checkRequiredOutputs(
      result({ text: "Task complete\n## Line count\n3" }),
      lineDeclaration,
    )!;
    const lineVerified = await verifyRequiredOutputs(line, lineDeclaration, root);
    assert(
      lineVerified.checks[0]?.verification === "verified" && lineVerified.checks[0]?.value === 2,
      "the harness reads the file line count itself",
    );

    const outside = path.join(root, "outside.txt");
    writeFileSync(outside, "one\ntwo\n");
    symlinkSync(outside, path.join(root, "src", "link.ts"));
    const linkDeclaration = [
      { name: "Line count", verify: "line-count" as const, path: "src/link.ts", expected: 2 },
    ];
    const linked = checkRequiredOutputs(
      result({ text: "Task complete\n## Line count\n2" }),
      linkDeclaration,
    )!;
    const linkedVerified = await verifyRequiredOutputs(linked, linkDeclaration, root);
    assert(
      linkedVerified.checks[0]?.verification === "not-verified",
      "a symlink cannot escape the dispatch tree during line-count verification",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

process.exit(exit);
