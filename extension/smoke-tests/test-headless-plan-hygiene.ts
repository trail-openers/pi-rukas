#!/usr/bin/env bun
/** Headless plan hygiene refusals precede session git lookups and dispatch. */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runPlanTurn } from "../src/headless/plan-turn.ts";
import { newSession, planSessionDir, writeSession } from "../src/headless/plan-session.ts";
import { resetDenylistCacheForTests } from "../src/public-denylist.ts";
import { setPlanDispatch } from "../src/plan-driver.ts";
import { makeAssert, runVerb } from "./headless-verb-harness.ts";
import { withEnv } from "./lib/env-scope.ts";
import { leaks, term } from "./lib/hygiene-denylist-fixture.ts";
import { installNoPlanCacheStub, installOfflineVipuneStub } from "./plan-test-stubs.ts";

const { assert, state } = makeAssert();
installNoPlanCacheStub();
installOfflineVipuneStub();
const prompts: string[] = [];
setPlanDispatch(((_pi: unknown, spec: { prompt: string }) => {
  prompts.push(spec.prompt);
  return Promise.resolve({ role: "explore", ok: true, text: "", toolUses: [], ms: 1, exitCode: 0 });
}) as never);

const sessionDir = await mkdtemp(path.join(os.tmpdir(), "plan-hygiene-sessions-"));
const absentDenylist = path.join(sessionDir, "absent-denylist");

// An answer file is operator context and is refused on the turn that carries it.
{
  const session = newSession("fix login bug");
  await writeSession(sessionDir, session);
  const answer = path.join(sessionDir, "answer.md");
  await writeFile(answer, `operator answer ${term(1)}`);
  await withEnv(
    {
      PI_ENSEMBLE_PLAN_SESSION_DIR: sessionDir,
      PI_ENSEMBLE_PUBLIC_DENYLIST: absentDenylist,
      PI_ENSEMBLE_PUBLIC_HYGIENE: "1",
    },
    async () => {
      resetDenylistCacheForTests();
      const r = await runVerb(
        "plan",
        ["--resume", session.id, "--answer", answer, "--json"],
        process.cwd(),
      );
      assert(r.violations.length === 0, `answer: output contract (${r.violations.join("; ")})`);
      assert(r.code === 40, `answer: refused exit 40 (got ${r.code})`);
      const f = r.doc.failure as { reason?: string; detail?: string } | undefined;
      assert(f?.reason === "public-hygiene-refused", "answer: discriminated reason");
      assert(
        f?.detail?.includes("context") && f.detail.includes("private network address"),
        "answer: refusal names context and the rule",
      );
      leaks(JSON.stringify(r.doc), "answer: hygiene document");
      assert(prompts.length === 0, "answer: no child was dispatched");
    },
  );
}

// A stored session is checked without even rev-parse; a fake git records any call.
{
  const repo = await mkdtemp(path.join(os.tmpdir(), "plan-hygiene-repo-"));
  const bin = path.join(repo, "bin");
  await mkdir(path.join(repo, ".git"), { recursive: true });
  await mkdir(bin, { recursive: true });
  const storedDir = path.join(repo, ".git", "pi-plan-sessions");
  const stored = newSession(`fix the plan driver ${term(1)}`);
  await writeSession(storedDir, stored);
  const marker = path.join(repo, "git-called");
  const git = path.join(bin, "git");
  await writeFile(git, `#!/bin/sh\nprintf called > ${JSON.stringify(marker)}\n`);
  await chmod(git, 0o755);
  try {
    await withEnv(
      {
        PI_ENSEMBLE_PLAN_SESSION_DIR: undefined,
        PI_ENSEMBLE_PUBLIC_DENYLIST: absentDenylist,
        PI_ENSEMBLE_PUBLIC_HYGIENE: "1",
        PATH: `${bin}:${process.env.PATH ?? ""}`,
      },
      async () => {
        resetDenylistCacheForTests();
        prompts.length = 0;
        const outcome = await runPlanTurn(
          { kind: "retry", id: stored.id },
          {
            repoRoot: repo,
            host: { sendUserMessage: () => undefined } as never,
          },
        );
        const doc = outcome.doc ?? {};
        assert(outcome.exitCode === 40, `stored: refused exit 40 (got ${outcome.exitCode})`);
        const f = doc.failure as { reason?: string; detail?: string } | undefined;
        assert(f?.reason === "public-hygiene-refused", "stored: discriminated reason");
        assert(
          f?.detail?.includes("descriptor") && f.detail.includes("private network address"),
          "stored: refusal names descriptor and the rule",
        );
        leaks(JSON.stringify(doc), "stored: hygiene document");
        assert(prompts.length === 0, "stored: no child was dispatched");
        assert(!existsSync(marker), "stored: no git command ran before the refusal");
      },
    );
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
}

// Bare repositories keep their session directory beside HEAD, not below .git.
{
  const bare = await mkdtemp(path.join(os.tmpdir(), "plan-hygiene-bare-"));
  execFileSync("git", ["init", "--bare", bare]);
  assert(
    (await planSessionDir(bare, { allowGit: false })) === path.join(bare, "pi-plan-sessions"),
    "bare repository: filesystem session lookup preserves the existing location",
  );
  await rm(bare, { recursive: true, force: true });
}

setPlanDispatch(null);
await rm(sessionDir, { recursive: true, force: true });
console.log(`\nexit ${state.exit}`);
process.exit(state.exit);
