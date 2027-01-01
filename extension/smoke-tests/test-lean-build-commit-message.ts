#!/usr/bin/env bun
/** The fold's commit names the change, while the attempt stays in the message body. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildCommitMessage } from "../src/lean/build-normalise.ts";
import { resetDenylistCacheForTests } from "../src/public-denylist.ts";
import { FRESH_IMPLEMENTED, FRESH_SRC_REL, runFreshCase } from "./lib/lean-direct-fresh.ts";
import { spawnGit } from "./lib/lean-direct-git.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { withEnv } from "./lib/env-scope.ts";

const { assert, failures } = makeAssert();

assert(
  buildCommitMessage(7, 2, "Add ready PR status") ===
    "Add ready PR status\n\nattempt 2 for #7",
  "a plain issue title names the change in the subject",
);

for (const title of [undefined, "", "fix:", "#7", "issue #7"]) {
  let message: string | undefined;
  try {
    message = buildCommitMessage(7, 2, title);
  } catch {
    // Refusing to commit without a usable title is safer than an issue-only subject.
  }
  const subject = message?.split("\n", 1)[0] ?? "";
  const issueOnly = /^(?:[a-z]+(?:\([^)]*\))?!?:\s*)?(?:issue\s+)?#\d+$/i.test(subject);
  assert(
    message === undefined || !issueOnly,
    `a missing or stub title never produces an issue-only subject (${String(title)})`,
  );
}

for (const [conventional, expected] of [
  [false, "name the change in the commit subject"],
  [true, "fix(work): name the change in the commit subject"],
] as const) {
  const c = await withEnv(
    { PI_ENSEMBLE_CONVENTIONAL_COMMITS: conventional ? "1" : "0" },
    () =>
      runFreshCase({
        issueTitle: "fix: name the change in the commit subject",
        turns: [{ writes: { [FRESH_SRC_REL]: FRESH_IMPLEMENTED } }],
      }),
  );
  try {
    const subject = spawnGit(c.wt, "log", "-1", "--format=%s");
    const message = spawnGit(c.wt, "log", "-1", "--format=%B");
    assert(
      subject === expected &&
        message === `${expected}\n\nattempt 2 for #2776` &&
        !subject.includes("attempt"),
      `the production fold uses the issue title and keeps the attempt in the body (${subject}; ${message})`,
    );
  } finally {
    c.dispose();
  }
}

{
  const dir = mkdtempSync(path.join(tmpdir(), "lean-commit-hygiene-"));
  const denylist = path.join(dir, "denylist");
  const term = "example-private-host";
  writeFileSync(denylist, `${term}\n`, "utf8");
  resetDenylistCacheForTests();
  let c: Awaited<ReturnType<typeof runFreshCase>> | undefined;
  let failure: unknown;
  try {
    await withEnv({ PI_ENSEMBLE_PUBLIC_DENYLIST: denylist }, async () => {
      try {
        c = await runFreshCase({
          issueTitle: `fix: ${term}`,
          turns: [{ writes: { [FRESH_SRC_REL]: FRESH_IMPLEMENTED } }],
        });
      } catch (err) {
        failure = err;
      }
    });
    if (c !== undefined) {
      const subject = spawnGit(c.wt, "log", "-1", "--format=%s");
      assert(!subject.includes(term), `a denylisted issue title never reaches the commit (${subject})`);
    } else {
      assert(
        failure instanceof Error && /private|denylist|commit message|refus/i.test(failure.message),
        `a denylisted issue title is refused before the commit (${String(failure)})`,
      );
    }
  } finally {
    c?.dispose();
    rmSync(dir, { recursive: true, force: true });
    resetDenylistCacheForTests();
  }
}

process.exit(failures());
