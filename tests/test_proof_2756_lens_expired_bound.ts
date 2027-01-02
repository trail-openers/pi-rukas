import assert from "node:assert/strict";
import { mock } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isolateLedger } from "../extension/smoke-tests/lib/review-ledger-test-helpers.ts";

isolateLedger();
const root = mkdtempSync(path.join(tmpdir(), "lens-2756-expired-"));
const skillsDir = path.join(root, "skills");
const skillDir = path.join(skillsDir, "code-review-security");
mkdirSync(skillDir, { recursive: true });
writeFileSync(
  path.join(skillDir, "SKILL.md"),
  "---\nname: code-review-security\nprecedence: 10\n---\nReview the diff.\n",
);

const realNow = Date.now;
let now = 1_700_000_000_000;
Date.now = () => now;
const deadlineMs = now + 1_000;
const spawnBounds: Array<number | undefined> = [];
const failure = {
  role: "code-review-specialist",
  ok: false,
  text: "",
  toolUses: [],
  ms: 1,
  exitCode: 1,
} as const;
const success = { ...failure, ok: true, text: "reviewed", exitCode: 0 } as const;
const outcomes = [failure, success];
mock.module(new URL("../extension/src/spawn.ts", import.meta.url).href, () => ({
  makeRunId: () => "run-2756-expired-lens",
  spawnSpecialist: async (_spec: unknown, opts: { childBoundMs?: number }) => {
    spawnBounds.push(opts.childBoundMs);
    if (spawnBounds.length === 1) now += 1_000;
    return outcomes.shift() ?? success;
  },
}));
const taxonomy = await import("../extension/src/work-driver-failure-taxonomy.ts");
mock.module(new URL("../extension/src/work-driver-failure-taxonomy.ts", import.meta.url).href, () => ({
  ...taxonomy,
  jitteredMs: () => 0,
}));

try {
  const { runLensChild } = await import("../extension/src/lens-review-child.ts");
  const result = await runLensChild({
    lens: { name: "SECURITY", skill: "code-review-security", precedence: 10 },
    runId: "run-2756-expired-lens",
    skillsDir,
    context: "",
    roster: [],
    opts: {
      diff: "d",
      get childBoundMs() {
        return Math.floor(deadlineMs - now);
      },
    },
    bumpBatch: () => {},
  });
  assert.equal(
    result.ok,
    false,
    `a lens attempt started after its deadline must not return a successful review: ${JSON.stringify({ result, spawnBounds })}`,
  );
  console.log(`late lens attempt did not approve the review: ${JSON.stringify(spawnBounds)}`);
} finally {
  Date.now = realNow;
  rmSync(root, { recursive: true, force: true });
}
