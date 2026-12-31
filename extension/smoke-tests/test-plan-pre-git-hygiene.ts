#!/usr/bin/env bun
/** Plan hygiene precedes CLI git discovery, source-issue forge detection, and dispatch. */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runPlanVerb } from "../src/headless/plan.ts";
import { newSession, writeSession } from "../src/headless/plan-session.ts";
import { runPlanTurn } from "../src/headless/plan-turn.ts";
import { setPlanDispatch } from "../src/plan-driver.ts";
import { setPlanForge } from "../src/plan-filing.ts";
import { resetDenylistCacheForTests } from "../src/public-denylist.ts";
import { makeAssert } from "./headless-verb-harness.ts";
import { withEnv } from "./lib/env-scope.ts";
import { leaks, term } from "./lib/hygiene-denylist-fixture.ts";
import { installNoPlanCacheStub, installOfflineVipuneStub } from "./plan-test-stubs.ts";

const { assert, state } = makeAssert();
installNoPlanCacheStub();
installOfflineVipuneStub();
let dispatches = 0;
setPlanDispatch((() => {
  dispatches++;
  return Promise.resolve({ role: "explore", ok: true, text: "", toolUses: [], ms: 1, exitCode: 0 });
}) as never);
setPlanForge(null);

const root = await mkdtemp(path.join(os.tmpdir(), "plan-pre-git-hygiene-"));
const repo = path.join(root, "repo");
const bin = path.join(root, "bin");
const sessions = path.join(root, "sessions");
await mkdir(path.join(repo, ".git"), { recursive: true });
await mkdir(path.join(repo, ".pi"), { recursive: true });
await mkdir(bin, { recursive: true });
await writeFile(
  path.join(repo, ".git", "config"),
  '[remote "origin"]\n\turl = https://gitlab.example.com/group/project.git\n',
);
await writeFile(path.join(repo, ".pi", "forge"), "type=gitlab\nhost=gitlab.example.com\n");
const marker = path.join(root, "git-called");
const git = path.join(bin, "git");
await writeFile(git, `#!/bin/sh\nprintf called > ${JSON.stringify(marker)}\n`);
await chmod(git, 0o755);
const issueJson = JSON.stringify({ iid: 1, description: `source ${term(1)}`, state: "opened" });
const glab = path.join(bin, "glab");
await writeFile(glab, `#!/bin/sh\nprintf '%s' '${issueJson}'\n`);
await chmod(glab, 0o755);
const env = {
  PATH: `${bin}:${process.env.PATH ?? ""}`,
  PI_ENSEMBLE_PUBLIC_DENYLIST: path.join(root, "absent-denylist"),
  PI_ENSEMBLE_PUBLIC_HYGIENE: "1",
};
const host = { sendUserMessage: () => undefined } as never;
const cli = path.resolve(import.meta.dirname, "../src/headless/cli.ts");

// The real CLI must not even rev-parse before a descriptor refusal.
{
  const result = spawnSync(
    process.execPath,
    [cli, "plan", `fix the plan driver ${term(1)}`, "--dry-run", "--json"],
    {
      cwd: repo,
      env: { ...process.env, ...env, PI_ENSEMBLE_FORGE: "none" },
      encoding: "utf8",
      timeout: 10_000,
    },
  );
  assert(result.status === 40, `CLI bootstrap: refused exit 40 (got ${result.status})`);
  const doc = JSON.parse(result.stdout) as { failure?: { reason?: string; detail?: string } };
  assert(doc.failure?.reason === "public-hygiene-refused", "CLI bootstrap: discriminated reason");
  assert(
    doc.failure?.detail?.includes("descriptor") &&
      doc.failure.detail.includes("private network address"),
    "CLI bootstrap: refusal names descriptor and rule",
  );
  assert(!existsSync(marker), "CLI bootstrap: no git command ran");
  leaks(result.stdout, "CLI bootstrap: output");
}

// A source issue is folded into context before any git-based forge detection.
{
  await rm(marker, { force: true });
  dispatches = 0;
  resetDenylistCacheForTests();
  await withEnv({ ...env, PI_ENSEMBLE_FORGE: undefined }, async () => {
    const outcome = await runPlanVerb(
      ["fix the plan driver with enough detail", "--file", "--issue", "1", "--json"],
      { repoRoot: repo, host },
    );
    assert(outcome.exitCode === 40, `source issue: refused exit 40 (got ${outcome.exitCode})`);
    const doc = outcome.doc as { failure?: { reason?: string; detail?: string } };
    assert(doc.failure?.reason === "public-hygiene-refused", "source issue: discriminated reason");
    assert(
      doc.failure?.detail?.includes("context") &&
        doc.failure.detail.includes("private network address"),
      "source issue: folded body is checked as context",
    );
    assert(!existsSync(marker), "source issue: no git command ran before refusal");
    assert(dispatches === 0, "source issue: zero children dispatched");
    leaks(JSON.stringify(outcome.doc), "source issue: output");
  });
}

// A stored non-string context is still operator context, not an unchecked bypass.
{
  await rm(marker, { force: true });
  dispatches = 0;
  resetDenylistCacheForTests();
  const stored = newSession("fix the plan driver with enough detail");
  await writeSession(sessions, { ...stored, context: [term(1)] } as never);
  await withEnv({ ...env, PI_ENSEMBLE_PLAN_SESSION_DIR: sessions }, async () => {
    const outcome = await runPlanTurn({ kind: "retry", id: stored.id }, { repoRoot: repo, host });
    assert(outcome.exitCode === 40, `stored context: refused exit 40 (got ${outcome.exitCode})`);
    const doc = outcome.doc as { failure?: { reason?: string; detail?: string } };
    assert(doc.failure?.reason === "public-hygiene-refused", "stored context: discriminated reason");
    assert(
      doc.failure?.detail?.includes("context") &&
        doc.failure.detail.includes("private network address"),
      "stored context: non-string value is scanned as context",
    );
    assert(!existsSync(marker), "stored context: no git command ran before refusal");
    assert(dispatches === 0, "stored context: zero children dispatched");
    leaks(JSON.stringify(outcome.doc), "stored context: output");
  });
}

setPlanDispatch(null);
setPlanForge(null);
await rm(root, { recursive: true, force: true });
console.log(`\nexit ${state.exit}`);
process.exit(state.exit);
