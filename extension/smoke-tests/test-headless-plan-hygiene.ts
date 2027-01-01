#!/usr/bin/env bun
/** Headless plan refusals happen before git discovery, forge detection, or dispatch. */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runPlanVerb } from "../src/headless/plan.ts";
import { newSession, writeSession } from "../src/headless/plan-session.ts";
import { runPlanTurn } from "../src/headless/plan-turn.ts";
import { resetDenylistCacheForTests } from "../src/public-denylist.ts";
import { setPlanDispatch } from "../src/plan-driver.ts";
import { setPlanForge } from "../src/plan-filing.ts";
import { makeAssert, runVerb } from "./headless-verb-harness.ts";
import { withEnv } from "./lib/env-scope.ts";
import { leaks, term } from "./lib/hygiene-denylist-fixture.ts";
import { mkTehasFake, tehasOkText } from "./lib/tehas-fake-forge.ts";
import {
  DESC,
  FILING_ROOT,
  installNoPlanCacheStub,
  installOfflineVipuneStub,
} from "./plan-test-stubs.ts";

const { assert, state } = makeAssert();
installNoPlanCacheStub();
installOfflineVipuneStub();
setPlanForge(null);
let dispatches = 0;
setPlanDispatch((() => {
  dispatches++;
  return Promise.resolve({ role: "explore", ok: true, text: "", toolUses: [], ms: 1, exitCode: 0 });
}) as never);

const root = await mkdtemp(path.join(os.tmpdir(), "headless-plan-hygiene-"));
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
await writeFile(
  glab,
  `#!/bin/sh\nif [ -z "$GITLAB_REPO" ]; then printf called > ${JSON.stringify(marker)}; fi\nprintf '%s' '${issueJson}'\n`,
);
await chmod(glab, 0o755);
const env = {
  PATH: `${bin}:${process.env.PATH ?? ""}`,
  PI_ENSEMBLE_PUBLIC_DENYLIST: path.join(root, "absent-denylist"),
  PI_ENSEMBLE_PUBLIC_HYGIENE: "1",
  GH_REPO: "",
  GITLAB_REPO: "",
};

{
  await rm(marker, { force: true });
  const cli = path.resolve(import.meta.dirname, "../src/headless/cli.ts");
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
  assert(result.status === 40, `CLI bootstrap exits 40 (got ${result.status})`);
  const doc = JSON.parse(result.stdout) as { failure?: { reason?: string; detail?: string } };
  assert(doc.failure?.reason === "public-hygiene-refused", "CLI bootstrap reason");
  assert(doc.failure?.detail?.includes("descriptor"), "CLI bootstrap names descriptor");
  assert(!existsSync(marker), "CLI bootstrap causes no git command");
  leaks(result.stdout, "CLI bootstrap output");
}

{
  dispatches = 0;
  await withEnv(env, async () => {
    resetDenylistCacheForTests();
    const r = await runVerb(
      "plan",
      [DESC, "--dry-run", "--context", `operator context ${term(1)}`, "--json"],
      await FILING_ROOT,
    );
    assert(r.code === 40, `direct context exits 40 (got ${r.code})`);
    assert(r.doc.status === "failed", "direct context is not a clarification");
    const f = r.doc.failure as { reason?: string; detail?: string } | undefined;
    assert(f?.reason === "public-hygiene-refused", "direct context reason");
    assert(f?.detail?.includes("context") && f.detail.includes("private network address"), "direct context names surface and rule");
    leaks(JSON.stringify(r.doc), "direct context document");
    assert(dispatches === 0, "direct context starts zero children");
  });
}

{
  const session = newSession("fix login bug");
  await writeSession(sessions, session);
  const answer = path.join(root, "answer.md");
  await writeFile(answer, `operator answer ${term(1)}`);
  dispatches = 0;
  await withEnv({ ...env, PI_ENSEMBLE_PLAN_SESSION_DIR: sessions }, async () => {
    resetDenylistCacheForTests();
    const r = await runVerb("plan", ["--resume", session.id, "--answer", answer, "--json"], repo);
    assert(r.code === 40, `answer exits 40 (got ${r.code})`);
    const f = r.doc.failure as { reason?: string; detail?: string } | undefined;
    assert(f?.reason === "public-hygiene-refused" && f.detail?.includes("context"), "answer reason and surface");
    leaks(JSON.stringify(r.doc), "answer document");
    assert(dispatches === 0, "answer starts zero children");
  });
}

{
  const stored = newSession(`fix the plan driver ${term(1)}`);
  await writeSession(path.join(repo, ".git", "pi-plan-sessions"), stored);
  await rm(marker, { force: true });
  dispatches = 0;
  await withEnv({ ...env, PI_ENSEMBLE_PLAN_SESSION_DIR: undefined }, async () => {
    resetDenylistCacheForTests();
    const outcome = await runPlanTurn(
      { kind: "retry", id: stored.id },
      { repoRoot: repo, host: { sendUserMessage: () => undefined } as never },
    );
    assert(outcome.exitCode === 40, `stored descriptor exits 40 (got ${outcome.exitCode})`);
    const f = (outcome.doc as { failure?: { reason?: string; detail?: string } })?.failure;
    assert(f?.reason === "public-hygiene-refused" && f.detail?.includes("descriptor"), "stored descriptor reason and surface");
    leaks(JSON.stringify(outcome.doc), "stored descriptor document");
    assert(dispatches === 0, "stored descriptor starts zero children");
    assert(!existsSync(marker), "stored descriptor causes no git command");
  });
}

{
  const stored = newSession("fix the plan driver with enough detail");
  await writeSession(sessions, { ...stored, context: { nested: term(1) }, answers: [{ turn: 1, at: new Date().toISOString(), asked: [], text: "answer" }] } as never);
  await rm(marker, { force: true });
  dispatches = 0;
  await withEnv({ ...env, PI_ENSEMBLE_PLAN_SESSION_DIR: sessions }, async () => {
    resetDenylistCacheForTests();
    const outcome = await runPlanTurn(
      { kind: "retry", id: stored.id },
      { repoRoot: repo, host: { sendUserMessage: () => undefined } as never },
    );
    const f = (outcome.doc as { failure?: { reason?: string; detail?: string } })?.failure;
    assert(outcome.exitCode === 40 && f?.reason === "public-hygiene-refused", "non-string stored context is refused");
    assert(f?.detail?.includes("context"), "non-string stored context names context");
    assert(dispatches === 0 && !existsSync(marker), "non-string stored context does git or dispatches");
    leaks(JSON.stringify(outcome.doc), "non-string stored context document");
  });
}

{
  await rm(marker, { force: true });
  dispatches = 0;
  await withEnv({ ...env, PI_ENSEMBLE_FORGE: undefined }, async () => {
    resetDenylistCacheForTests();
    const outcome = await runPlanVerb(
      ["fix the plan driver with enough detail", "--file", "--issue", "1", "--json"],
      { repoRoot: repo, host: { sendUserMessage: () => undefined } as never },
    );
    const f = (outcome.doc as { failure?: { reason?: string; detail?: string } })?.failure;
    assert(outcome.exitCode === 40 && f?.reason === "public-hygiene-refused", "source issue body is refused");
    assert(f?.detail?.includes("context"), "source issue body is checked as context");
    assert(dispatches === 0 && !existsSync(marker), "source issue refusal does git or dispatches");
    leaks(JSON.stringify(outcome.doc), "source issue document");
  });
}

{
  await writeFile(
    path.join(repo, ".pi", "forge"),
    "type=gitlab\nhost=gitlab.example.com\nbackend=tehas\n",
  );
  const fake = mkTehasFake([
    {
      key: "blueprint view 1",
      flags: ["--project", "group/project"],
      stdout: tehasOkText({
        number: 1,
        title: "source",
        body: `source ${term(1)}`,
        state: "OPEN",
        url: "https://gitlab.example.com/group/project/issues/1",
        author: "tester",
      }),
    },
    {
      key: "ticket view 1",
      flags: ["--project", "group/project"],
      stdout: tehasOkText({ marks: [] }),
    },
  ]);
  try {
    await rm(marker, { force: true });
    dispatches = 0;
    await withEnv(
      {
        ...env,
        ...fake.env,
        PATH: `${fake.dir}:${bin}:${process.env.PATH ?? ""}`,
        PI_ENSEMBLE_FORGE: undefined,
      },
      async () => {
        resetDenylistCacheForTests();
        const outcome = await runPlanVerb(
          ["fix the plan driver with enough detail", "--file", "--issue", "1", "--json"],
          { repoRoot: repo, host: { sendUserMessage: () => undefined } as never },
        );
        const f = (outcome.doc as { failure?: { reason?: string; detail?: string } })?.failure;
        assert(
          outcome.exitCode === 40 && f?.reason === "public-hygiene-refused",
          "tehas source body is read from the remote project and refused",
        );
        assert(f?.detail?.includes("context"), "tehas source body is checked as context");
        assert(dispatches === 0 && !existsSync(marker), "tehas source refusal does git or dispatches");
        const calls = fake.calls();
        assert(
          calls.length === 2 &&
            calls.every((call) => {
              const at = call.argv.indexOf("--project");
              return at >= 0 && call.argv[at + 1] === "group/project";
            }),
          "every tehas preflight call carries the checkout remote project",
        );
        leaks(JSON.stringify(outcome.doc), "tehas source document");
      },
    );
  } finally {
    fake.cleanup();
    await writeFile(path.join(repo, ".pi", "forge"), "type=gitlab\nhost=gitlab.example.com\n");
  }
}

{
  // With no remote there is no slug or URL to hand the forge CLI. It must not
  // fall back to its own git discovery while looking for one.
  await rm(path.join(repo, ".git", "config"), { force: true });
  await rm(marker, { force: true });
  dispatches = 0;
  await withEnv({ ...env, PI_ENSEMBLE_FORGE: "gitlab" }, async () => {
    resetDenylistCacheForTests();
    const outcome = await runPlanVerb(
      ["fix the plan driver with enough detail", "--file", "--issue", "1", "--json"],
      { repoRoot: repo, host: { sendUserMessage: () => undefined } as never },
    );
    assert(outcome.exitCode === 40, "remote-less source issue preflight is refused");
    assert(dispatches === 0 && !existsSync(marker), "remote-less preflight does not invoke git discovery");
  });
}

setPlanDispatch(null);
setPlanForge(null);
await rm(root, { recursive: true, force: true });
console.log(`\nexit ${state.exit}`);
process.exit(state.exit);
