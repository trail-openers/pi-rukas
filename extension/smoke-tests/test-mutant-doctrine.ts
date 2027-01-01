#!/usr/bin/env bun
/** Prompt-contract rows for checkpointing before a mutant and restoring one file. */

import { readFileSync } from "node:fs";
import path from "node:path";
import { buildFixPrompt } from "../src/adversarial-prompts.ts";
import {
  COMMIT_BEFORE_MUTANT_RULE,
  LEAN_CHECKPOINT_RULE,
  MUTANT_RESTORE_RULE,
} from "../src/developer-mutant-doctrine.ts";
import { directGateFixPrompt } from "../src/lean-direct-gate-fix-prompt.ts";
import {
  DIRECT_FINISHER_LEAD,
  directFinisherPrompt,
  directPrompt,
} from "../src/lean-direct-prompt.ts";
import { directRepairPrompt } from "../src/lean-direct-repair.ts";
import type { PiSpec } from "../src/lean/spec.ts";

let exit = 0;
const pins = (text: string, sentence: string): boolean => text.includes(sentence);
function requireSentence(text: string, sentence: string, message: string): void {
  if (!pins(text, sentence)) throw new Error(message);
}
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

const spec = {
  problem: "Add a scoped restore check.",
  size: "S",
  criteria: [{ id: "AC1", text: "preserve unrelated edits", verify: "test" }],
} as PiSpec;
const opts = { issue: 2927, spec, worktree: "/tmp/lean-2927" };
const head = "a".repeat(40);
const surfaces: Array<{ name: string; text: string; lean: boolean }> = [
  { name: "lean develop brief", text: directPrompt(opts), lean: true },
  { name: "lean finisher brief", text: directFinisherPrompt(opts), lean: true },
  {
    name: "lean gate-fix brief",
    text: directGateFixPrompt({
      issue: 2927,
      worktree: "/tmp/lean-2927",
      head,
      ids: [],
      truncated: false,
      reason: "red",
    }),
    lean: true,
  },
  {
    name: "lean proof-fix brief",
    text: directRepairPrompt({ ...opts, head, rows: [] }),
    lean: true,
  },
  {
    name: "lens-fix brief",
    text: buildFixPrompt({ findings: "finding", context: "context", diff: "", round: 1 }),
    lean: false,
  },
];

for (const surface of surfaces) {
  requireSentence(
    surface.text,
    COMMIT_BEFORE_MUTANT_RULE,
    `${surface.name} pins the commit-before-mutant sentence`,
  );
  assert(
    surface.text.includes(MUTANT_RESTORE_RULE),
    `${surface.name} pins the single-file restore rule`,
  );
  if (surface.lean) {
    assert(
      surface.text.includes(LEAN_CHECKPOINT_RULE),
      `${surface.name} carries the lean checkpoint command and branch rule`,
    );
  } else {
    assert(
      !surface.text.includes(LEAN_CHECKPOINT_RULE),
      `${surface.name} does not claim the lean branch rule`,
    );
  }
  assert(
    !/do not commit/i.test(surface.text),
    `${surface.name} no longer forbids checkpoint commits`,
  );
  const withoutSentence = surface.text.replace(COMMIT_BEFORE_MUTANT_RULE, "");
  let contractFailed = false;
  try {
    requireSentence(
      withoutSentence,
      COMMIT_BEFORE_MUTANT_RULE,
      `${surface.name} lost its checkpoint sentence`,
    );
  } catch {
    contractFailed = true;
  }
  assert(contractFailed, `${surface.name} canary fails when its sentence is removed`);
}
assert(
  LEAN_CHECKPOINT_RULE.includes("git add -A") &&
    LEAN_CHECKPOINT_RULE.indexOf("git add -A") < LEAN_CHECKPOINT_RULE.indexOf("git commit"),
  "the lean checkpoint stages unstaged work before committing",
);
assert(
  directPrompt(opts).includes(DIRECT_FINISHER_LEAD) === false,
  "the first-child brief is not the finisher brief",
);

const role = readFileSync(path.resolve(import.meta.dirname, "..", "..", "agents-base/developer.md"), "utf8");
assert(role.includes(COMMIT_BEFORE_MUTANT_RULE), "developer role prompt pins the checkpoint sentence");
assert(role.includes(MUTANT_RESTORE_RULE), "developer role prompt pins the scoped restore rule");
assert(role.includes("bare `git reset`"), "developer role prompt names bare reset as forbidden");
assert(role.includes("bare `git stash`"), "developer role prompt names bare stash as forbidden");
assert(
  role.includes("git restore --source=<ref> -- <file> <other-file>") &&
    role.includes("git stash push") &&
    role.includes("git clean --force"),
  "developer role prompt names multi-file, stash and clean restore forms",
);

console.log(`\nexit ${exit}`);
process.exit(exit);
