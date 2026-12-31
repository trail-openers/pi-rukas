#!/usr/bin/env bun
/** Repository slugs select a known clone even when the helper cwd is scratch. */

import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import os from "node:os";
import path from "node:path";
import {
  FORGE_READ_SECRET_ENV,
  FORGE_READ_SOCKET_ENV,
  registerChildForgeReadTool,
} from "../src/child-forge-read-activation.ts";
import { forgeReadMac, newForgeReadNonce, newForgeReadSecret } from "../src/forge-read-auth.ts";
import { bindForgeReadSocket } from "../src/forge-read-broker.ts";
import { resolveForgeReadTarget } from "../src/forge-read-target.ts";
import { parseForgeReadRequest, validateForgeRead } from "../src/forge-read-tool.ts";
import { runPlanPipeline, setPlanDispatch } from "../src/plan-driver.ts";
import { setPlanVipuneSearch } from "../src/plan-inventory.ts";
import { setPlanGitStateFn } from "../src/plan-investigation-cache.ts";
import { runWithSessionRepoRoot } from "../src/session-repo-root.ts";
import { planChildPermissions, spawnRepoRoot } from "../src/spawn-permission.ts";
import { GH_ISSUE, GH_REPO } from "./forge-fixtures.ts";
import { withEnv } from "./lib/env-scope.ts";
import { assert, check, forgeExitCode } from "./lib/forge-harness.ts";

const root = mkdtempSync(path.join(os.tmpdir(), "forge-read-slug-"));
const repos = new Map<string, string>();
const previousTargetDirs = process.env.PI_ENSEMBLE_PLAN_TARGET_DIRS;

function makeRepo(name: string, slug: string): string {
  const dir = path.join(root, name);
  execFileSync("git", ["init", "-q", dir]);
  execFileSync("git", ["-C", dir, "remote", "add", "origin", `https://${slug}.git`]);
  repos.set(dir, `https://${slug}.git`);
  return dir;
}

const session = makeRepo("session", "github.com/acme/session");
const target = makeRepo("target", "github.com/acme/widget");
const selfHosted = makeRepo("self-hosted", "git.example.com/acme/widget");
const subgroup = makeRepo("subgroup", "gitlab.com/acme/group/widget");
process.env.PI_ENSEMBLE_PLAN_TARGET_DIRS = [target, selfHosted, subgroup].join(",");
const scratch = mkdtempSync(path.join(root, "scratch-"));
const calls: Array<{ cmd: string; cwd?: string }> = [];

const execFn = async (cmd: string, opts?: { cwd?: string }): Promise<{ stdout: string }> => {
  calls.push({ cmd, cwd: opts?.cwd });
  if (cmd === "git config --get remote.origin.url") {
    return { stdout: repos.get(opts?.cwd ?? "") ?? "" };
  }
  if (cmd.startsWith("gh issue view")) {
    return { stdout: JSON.stringify({ ...GH_ISSUE, body: "slugged issue" }) };
  }
  if (cmd.startsWith("gh repo view")) return { stdout: JSON.stringify(GH_REPO) };
  return { stdout: "" };
};

async function ask(
  repository?: string,
  verb = "issue_view",
  ignoreRepository = false,
): Promise<Record<string, unknown>> {
  const secret = newForgeReadSecret();
  const bound = await bindForgeReadSocket(scratch, {
    secret,
    execFn: execFn as never,
    sessionRepoRoot: session,
    ...(ignoreRepository ? { resolveTarget: async (cwd: string) => cwd } : {}),
  });
  try {
    const nonce = newForgeReadNonce();
    const unsigned: Record<string, unknown> = {
      type: "forge-read-request",
      verb,
      ...(verb === "issue_view" ? { number: 42 } : {}),
      ...(repository === undefined ? {} : { repository }),
      nonce,
    };
    const line = `${JSON.stringify({
      ...unsigned,
      auth: forgeReadMac(secret, nonce, JSON.stringify(unsigned)),
    })}\n`;
    return await dial(bound.socketPath, line);
  } finally {
    bound.stop();
  }
}

function dial(socketPath: string, line: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const conn = createConnection(socketPath, () => conn.write(line));
    let buffer = "";
    conn.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const nl = buffer.indexOf("\n");
      if (nl < 0) return;
      conn.destroy();
      try {
        resolve(JSON.parse(buffer.slice(0, nl)) as Record<string, unknown>);
      } catch (err) {
        reject(err);
      }
    });
    conn.on("error", reject);
    const timer = setTimeout(() => {
      conn.destroy();
      reject(new Error("the broker did not answer"));
    }, 8_000);
    timer.unref();
  });
}

process.on("exit", () => {
  if (previousTargetDirs === undefined) delete process.env.PI_ENSEMBLE_PLAN_TARGET_DIRS;
  else process.env.PI_ENSEMBLE_PLAN_TARGET_DIRS = previousTargetDirs;
  rmSync(root, { recursive: true, force: true });
});

await check("the repository field survives the wire whitelist", () => {
  const req = parseForgeReadRequest(
    JSON.stringify({ type: "forge-read-request", verb: "repo_settings", repository: "acme/widget" }),
  );
  assert(req?.repository === "acme/widget", `repository was dropped (${JSON.stringify(req)})`);
  assert(validateForgeRead(req) === undefined, "a known repository identity is well-formed");
  assert(
    parseForgeReadRequest(
      JSON.stringify({ type: "forge-read-request", verb: "repo_settings", repository: 42 }),
    ) === undefined,
    "a non-string target cannot disappear into a cwd read",
  );
});

await check("an omitted slug leaves the bind cwd untouched", async () => {
  const secret = newForgeReadSecret();
  const bound = await bindForgeReadSocket(scratch, { secret, runRead: async (cwd) => cwd });
  try {
    const nonce = newForgeReadNonce();
    const unsigned = { type: "forge-read-request", verb: "repo_settings", nonce };
    const line = `${JSON.stringify({ ...unsigned, auth: forgeReadMac(secret, nonce, JSON.stringify(unsigned)) })}\n`;
    const res = await dial(bound.socketPath, line);
    assert(res.ok === true && res.output === scratch, `the cwd changed (${JSON.stringify(res)})`);
  } finally {
    bound.stop();
  }
});

await check("a scratch-cwd read uses the named clone", async () => {
  calls.length = 0;
  const res = await ask("acme/widget");
  assert(res.ok === true, `the read failed (${JSON.stringify(res)})`);
  assert(String(res.output).includes("slugged issue"), "the named clone's issue was returned");
  assert(
    calls.some((c) => c.cmd.startsWith("gh issue view") && c.cwd === target),
    `the forge command ran in the target clone (${JSON.stringify(calls)})`,
  );
});

await check("a .git suffix selects the same known clone", async () => {
  calls.length = 0;
  const res = await ask("acme/widget.git");
  assert(res.ok === true, `the .git slug failed (${JSON.stringify(res)})`);
  assert(
    calls.some((c) => c.cmd.startsWith("gh issue view") && c.cwd === target),
    `the .git slug used the wrong clone (${JSON.stringify(calls)})`,
  );
});

await check("a GitLab subgroup slug keeps the whole namespace", async () => {
  const resolved = await resolveForgeReadTarget(scratch, "gitlab.com/acme/group/widget", {
    sessionRepoRoot: session,
  });
  assert(resolved === subgroup, `the subgroup resolved to ${resolved}`);
});

await check("the scratch-cwd row is red when the slug is ignored", async () => {
  const res = await ask("acme/widget", "issue_view", true);
  assert(res.ok === false, `the slug-ignoring mutant unexpectedly read (${JSON.stringify(res)})`);
});

await check("an unclassifiable known host refuses without a forge command", async () => {
  calls.length = 0;
  const res = await ask("git.example.com/acme/widget");
  assert(res.ok === false, `an unknown forge must not run (${JSON.stringify(res)})`);
  assert(
    String(res.reason).includes('createForge: forge is "unknown"'),
    `the refusal names the unknown forge (${String(res.reason)})`,
  );
  assert(
    !calls.some((c) => c.cmd.startsWith("gh ") || c.cmd.startsWith("glab ")),
    `an unknown forge ran a CLI (${JSON.stringify(calls)})`,
  );
});

await check("a repository slug does not enable a write verb", async () => {
  calls.length = 0;
  const res = await ask("acme/widget", "pr_merge");
  assert(res.ok === false, `a write verb ran with a slug (${JSON.stringify(res)})`);
  assert(String(res.reason).includes("write"), `the write refusal was named (${String(res.reason)})`);
  assert(
    !calls.some((c) => c.cmd.startsWith("gh ") || c.cmd.startsWith("glab ")),
    `a write verb reached the CLI (${JSON.stringify(calls)})`,
  );
});

await check("argument-free repo_settings uses the named clone", async () => {
  calls.length = 0;
  const res = await ask("acme/widget", "repo_settings");
  assert(res.ok === true, `repo_settings failed (${JSON.stringify(res)})`);
  assert(String(res.output).includes("acme/widget"), "repo_settings returned the named clone");
  assert(
    calls.some((c) => c.cmd.startsWith("gh repo view") && c.cwd === target),
    `repo_settings ran in the target clone (${JSON.stringify(calls)})`,
  );
});

async function childAsk(
  repository: string,
): Promise<{ text: string; ok?: boolean }> {
  const secret = newForgeReadSecret();
  const bound = await bindForgeReadSocket(scratch, {
    secret,
    execFn: execFn as never,
    sessionRepoRoot: session,
  });
  try {
    let tool:
      | {
          execute: (id: string, raw: unknown) => Promise<{
            content: Array<{ type: string; text: string }>;
            details?: { ok?: boolean };
          }>;
        }
      | undefined;
    const fakePi = { registerTool: (def: typeof tool) => (tool = def) };
    return await withEnv(
      {
        PI_ENSEMBLE_ROLE: "developer",
        [FORGE_READ_SOCKET_ENV]: bound.socketPath,
        [FORGE_READ_SECRET_ENV]: secret,
      },
      async () => {
        registerChildForgeReadTool(fakePi as never);
        assert(tool !== undefined, "the child tool was not registered");
        const result = await tool.execute("slug-row", {
          verb: "issue_view",
          number: 42,
          repository,
        });
        return { text: result.content[0]?.text ?? "", ok: result.details?.ok };
      },
    );
  } finally {
    bound.stop();
  }
}

await check("the child tool forwards the slug from a scratch cwd", async () => {
  const result = await childAsk("acme/widget");
  assert(result.ok === true, `the child read failed (${JSON.stringify(result)})`);
  assert(result.text.includes("slugged issue"), "the child received the issue");
});

await check("the child sees the unknown-slug refusal and its known clones", async () => {
  calls.length = 0;
  const result = await childAsk("ghostcorp/ghostrepo");
  assert(result.ok === false, `the child read unexpectedly succeeded (${JSON.stringify(result)})`);
  assert(result.text.includes("ghostcorp/ghostrepo"), "the child text names the slug");
  assert(result.text.includes("github.com/acme/session"), "the child text lists the session clone");
  assert(!calls.some((c) => c.cmd.startsWith("gh ") || c.cmd.startsWith("glab ")), "no forge command ran");
});

await check("the child sees the unclassifiable-forge refusal", async () => {
  calls.length = 0;
  const result = await childAsk("git.example.com/acme/widget");
  assert(result.ok === false, `the child read unexpectedly succeeded (${JSON.stringify(result)})`);
  assert(result.text.includes('createForge: forge is "unknown"'), "the child text names the unknown forge");
  assert(!calls.some((c) => c.cmd.startsWith("gh ") || c.cmd.startsWith("glab ")), "no forge command ran");
});

await check("a slug may name the session repository itself", async () => {
  calls.length = 0;
  const res = await ask("github.com/acme/session");
  assert(res.ok === true, `the session slug was refused (${JSON.stringify(res)})`);
  assert(calls.some((c) => c.cmd.startsWith("gh issue view") && c.cwd === session), "the session clone was used");
});

await check("an unknown slug names the known clones and runs no forge command", async () => {
  calls.length = 0;
  const res = await ask("ghostcorp/ghostrepo");
  const reason = String(res.reason ?? "");
  assert(res.ok === false, "an unknown slug must not read");
  assert(reason.includes("ghostcorp/ghostrepo"), `the refusal names the slug (${reason})`);
  assert(reason.includes("github.com/acme/session"), `the refusal lists the session clone (${reason})`);
  assert(reason.includes("github.com/acme/widget"), `the refusal lists the other clone (${reason})`);
  assert(calls.length === 0, `no forge command ran (${JSON.stringify(calls)})`);
});

await check("paths and malformed identities are refused before execution", async () => {
  for (const repository of ["/home/user/elsewhere", "~/x", "-bad", "https://github.com/acme/widget"]) {
    assert(
      validateForgeRead({ type: "forge-read-request", verb: "repo_settings", repository }) !== undefined,
      `${repository} is refused`,
    );
  }
  calls.length = 0;
  const res = await ask("/home/user/elsewhere");
  assert(res.ok === false, "a path was not refused");
  assert(String(res.reason).includes("repository"), "the refusal names the repository field");
  assert(calls.length === 0, "a path caused a forge command");
});

await check("the spawn plan inherits the parent session root for a scratch-cwd slug", async () => {
  assert(runWithSessionRepoRoot(session, () => spawnRepoRoot({})) === session, "the dispatch tree carries the session root");
  const fakeBin = mkdtempSync(path.join(root, "fake-gh-"));
  const ghLog = path.join(fakeBin, "cwd.log");
  const ghPayload = JSON.stringify({ ...GH_ISSUE, body: "slugged issue" }).replaceAll("'", "'\"'\"'");
  writeFileSync(
    path.join(fakeBin, "gh"),
    `#!/bin/sh\nprintf '%s\\n' "$PWD" >> '${ghLog}'\nprintf '%s\\n' '${ghPayload}'\n`,
    { mode: 0o755 },
  );
  chmodSync(path.join(fakeBin, "gh"), 0o755);
  const plan = runWithSessionRepoRoot(session, () =>
    planChildPermissions({
      runId: "forge-read-slug-session",
      role: "developer",
      cwd: scratch,
    }),
  );
  await plan.ready;
  try {
    let tool:
      | {
          execute: (id: string, raw: unknown) => Promise<{
            content: Array<{ type: string; text: string }>;
            details?: { ok?: boolean };
          }>;
        }
      | undefined;
    const fakePi = { registerTool: (def: typeof tool) => (tool = def) };
    await withEnv(
      {
        PI_ENSEMBLE_ROLE: "developer",
        [FORGE_READ_SOCKET_ENV]: plan.forge.socketPath ?? "",
        [FORGE_READ_SECRET_ENV]: plan.forge.secret ?? "",
        PATH: `${fakeBin}:/usr/bin:/bin`,
      },
      async () => {
        registerChildForgeReadTool(fakePi as never);
        assert(tool !== undefined, "the child tool was not registered");
        const result = await tool.execute("spawn-slug-row", {
          verb: "issue_view",
          number: 42,
          repository: "github.com/acme/session",
        });
        assert(result.details?.ok === true, `the spawned read failed (${JSON.stringify(result)})`);
        assert(result.content[0]?.text.includes("slugged issue") === true, "the spawned child received the issue");
        const ghCwds = readFileSync(ghLog, "utf8").trim().split("\n");
        assert(ghCwds.includes(session), `the spawned read ran in the session clone (${JSON.stringify(ghCwds)})`);
      },
    );
  } finally {
    plan.stopForgeBroker();
  }
});

await check("a cross-repo plan keeps the original session clone for a scratch-cwd read", async () => {
  const fakeBin = mkdtempSync(path.join(root, "fake-plan-gh-"));
  const ghLog = path.join(fakeBin, "cwd.log");
  const payload = JSON.stringify({ ...GH_ISSUE, body: "slugged issue" }).replaceAll("'", "'\"'\"'");
  writeFileSync(
    path.join(fakeBin, "gh"),
    `#!/bin/sh\nprintf '%s\\n' "$PWD" >> '${ghLog}'\nprintf '%s\\n' '${payload}'\n`,
    { mode: 0o755 },
  );
  chmodSync(path.join(fakeBin, "gh"), 0o755);
  let readOk = false;
  let readText = "";
  setPlanGitStateFn(async () => undefined);
  setPlanVipuneSearch(async () => ({ kind: "hits", hits: [] }));
  const readFromScratch = async () => {
    const permissions = planChildPermissions({
      runId: "forge-read-slug-cross-repo-plan",
      role: "developer",
      cwd: scratch,
    });
    await permissions.ready;
    try {
      let tool:
        | {
            execute: (id: string, raw: unknown) => Promise<{
              content: Array<{ type: string; text: string }>;
              details?: { ok?: boolean };
            }>;
          }
        | undefined;
      const fakePi = { registerTool: (def: typeof tool) => (tool = def) };
      await withEnv(
        {
          PI_ENSEMBLE_ROLE: "developer",
          [FORGE_READ_SOCKET_ENV]: permissions.forge.socketPath ?? "",
          [FORGE_READ_SECRET_ENV]: permissions.forge.secret ?? "",
          PATH: `${fakeBin}:/usr/bin:/bin`,
        },
        async () => {
          registerChildForgeReadTool(fakePi as never);
          assert(tool !== undefined, "the plan child tool was not registered");
          const result = await tool.execute("cross-repo-slug-row", {
            verb: "issue_view",
            number: 42,
            repository: "github.com/acme/session",
          });
          readOk = result.details?.ok === true;
          readText = result.content[0]?.text ?? "";
        },
      );
    } finally {
      permissions.stopForgeBroker();
    }
  };
  let probePending = true;
  setPlanDispatch((async (_pi: unknown, spec: { prompt: string }) => {
    const base = { ok: true, toolUses: [], ms: 1, exitCode: 0 };
    if (spec.prompt.includes("DUPLICATE RISK CHECK")) {
      return { ...base, role: "explore", text: "DUPLICATE_RISK: none — no overlapping open work" };
    }
    if (probePending) {
      probePending = false;
      await readFromScratch();
    }
    return {
      ...base,
      role: "explore",
      text: "summary prose",
      toolUses: [
        {
          name: "report_plan_item",
          arguments: { kind: "acceptance-criterion", text: "the session clone remains readable", angle: "x" },
        },
      ],
    };
  }) as never);
  try {
    await withEnv(
      {
        PI_ENSEMBLE_PLAN_CACHE: "0",
        PI_ENSEMBLE_FORGE: "none",
        PI_ENSEMBLE_FORGE_READ_OFF_GUARD: "0",
        PI_ENSEMBLE_DISABLE_SUBAGENT_GUARD: "1",
      },
      () =>
        runPlanPipeline(
          {} as never,
          {
            descriptor: "fix the forge_read repository slug resolver in extension/src/forge-read-target.ts so scratch-cwd helpers can read the session clone",
            type: "chore",
            dryRun: true,
          },
          session,
          { target: { repoRoot: target, crossRepo: true } },
        ),
    );
  } finally {
    setPlanDispatch(null);
    setPlanGitStateFn(null);
    setPlanVipuneSearch(null);
  }
  assert(readOk, `the cross-repo plan could not read the original session slug (${readText})`);
  assert(readText.includes("slugged issue"), "the scratch-cwd helper received the session issue");
  const cwds = readFileSync(ghLog, "utf8").trim().split("\n");
  assert(cwds.includes(session), `the read ran in the original session clone (${JSON.stringify(cwds)})`);
});

await forgeExitCode("forge_read repository slugs select known clones without fallback");
