import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { reviewedDigestOf } from "../src/plan-filing-claim.ts";
import { setPlanForge } from "../src/plan-filing.ts";
import { fileKeptSpec } from "../src/plan-kept-filing.ts";
import { writeKeptSpec } from "../src/plan-kept-spec.ts";
import { classifyPlanType, planTitle } from "../src/plan-types.ts";

const root = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "proof-kept-collision-"));
const repo = path.join(root, "repo");
const home = path.join(root, "home", "dev");
const created: { title: string; body: string }[] = [];
setPlanForge(() =>
  Promise.resolve({
    issueCreate: (title: string, body: string) => {
      created.push({ title, body });
      return Promise.resolve({ url: "https://example.test/issues/1", number: 1 });
    },
  } as never),
);
try {
  const descriptor = `fix ${home}/a`;
  const type = classifyPlanType(descriptor, "chore");
  const rawTitle = planTitle(descriptor, type);
  const otherTitle = rawTitle.replace(home, "<home>");
  const otherKept = await writeKeptSpec(repo, otherTitle, "OTHER PLAN BYTES", "other");
  assert.ok(otherKept, "the other plan's kept fixture must exist");
  await fileKeptSpec({ descriptor, type }, repo, () => [], undefined, {
    repoRoot: repo,
    homeDir: home,
    realpath: (dir: string) => dir,
  });
  assert.equal(
    created.length,
    0,
    "a scrubbed title must not claim and file another plan's kept bytes",
  );
  assert.equal(existsSync(otherKept), true, "the other plan's kept artifact must remain untouched");
  await fileKeptSpec(
    { descriptor, type, reviewedDigest: reviewedDigestOf(rawTitle, "EXPECTED PLAN BYTES") },
    repo,
    () => [],
    undefined,
    { repoRoot: repo, homeDir: home, realpath: (dir: string) => dir },
  );
  assert.equal(created.length, 0, "a digest confirm must not claim a colliding kept artifact");
  assert.equal(existsSync(otherKept), true, "the colliding artifact must be restored");
} finally {
  setPlanForge(null);
  rmSync(root, { recursive: true, force: true });
}
