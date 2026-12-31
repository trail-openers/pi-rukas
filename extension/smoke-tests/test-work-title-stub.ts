#!/usr/bin/env bun
/** Work subjects must not propagate a type-word-only issue title. */

import { primeMergeSubject } from "../src/lean-merge-subject.ts";
import { deriveConsolidationSubject } from "../src/work-driver-handoff-subject.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

for (const [title, expected] of [
  ["Bug: Bug", "fix(work): issue #818"],
  ["feat: Feature", "feat(work): issue #818"],
  ["chore: Chore", "chore(work): issue #818"],
  ["Bug:", "fix(work): issue #818"],
] as const) {
  assert(
    deriveConsolidationSubject(title, undefined, 818) === expected,
    `${JSON.stringify(title)} falls back to the issue number (got ${JSON.stringify(deriveConsolidationSubject(title, undefined, 818))})`,
  );
}
assert(
  deriveConsolidationSubject("Bug: the parser drops a row") ===
    "fix(work): the parser drops a row",
  "a readable plan title keeps its derived description",
);
assert(
  deriveConsolidationSubject("Bug: Bug: the parser drops a row", undefined, 818) ===
    "fix(work): the parser drops a row",
  "a doubled plan prefix is stripped before the subject is derived",
);
assert(
  deriveConsolidationSubject("fix(spawn): close stdin", undefined, 818) ===
    "fix(spawn): close stdin",
  "an existing conventional scope is preserved",
);

{
  const resolve = async () =>
    ({
      forge: "github" as const,
      issueView: async () => ({ title: "Bug: Bug" }),
    }) as never;
  const subject = await primeMergeSubject("/tmp/lean-title-stub", 818, resolve);
  assert(
    subject === "fix(work): issue #818",
    `primeMergeSubject uses the stub fallback (got ${JSON.stringify(subject)})`,
  );
}
{
  const previous = process.env.PI_ENSEMBLE_CONVENTIONAL_COMMITS;
  process.env.PI_ENSEMBLE_CONVENTIONAL_COMMITS = "0";
  const resolve = async () =>
    ({
      forge: "github" as const,
      issueView: async () => ({ title: "Bug: Bug" }),
    }) as never;
  const subject = await primeMergeSubject("/tmp/lean-title-stub-plain", 819, resolve);
  if (previous === undefined) delete process.env.PI_ENSEMBLE_CONVENTIONAL_COMMITS;
  else process.env.PI_ENSEMBLE_CONVENTIONAL_COMMITS = previous;
  assert(
    subject === "issue #819",
    `the non-conventional squash path also refuses the stub (got ${JSON.stringify(subject)})`,
  );
}

process.exit(exit);
