#!/usr/bin/env bun
/** Real-worktree coverage for .pi/forge discovery. */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { detectForge } from "../src/forge-detect.ts";
import { execp } from "../src/exec.ts";
import { HEADLESS_FILES } from "../src/headless/files.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { isolateLedger } from "./lib/review-ledger-test-helpers.ts";

let exit = 0;
function assert(condition: boolean, message: string) {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}
function eq(actual: unknown, expected: unknown, message: string) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  assert(a === e, `${message} — got ${a}, expected ${e}`);
}

isolateLedger();
const env = gitTestEnv();
function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
}
function putConfig(root: string, content: string): void {
  mkdirSync(path.join(root, ".pi"), { recursive: true });
  writeFileSync(path.join(root, ".pi", "forge"), content);
}
async function detect(cwd: string) {
  return detectForge(cwd, {
    allowProbe: false,
    env: { PI_ENSEMBLE_FORGE: undefined },
    probeEnv: { CI: "1" },
  });
}

const root = mkdtempSync(path.join(tmpdir(), "pi-forge-worktree-"));
try {
  const origin = path.join(root, "origin.git");
  const main = path.join(root, "main");
  const linked = path.join(root, "linked");
  const bare = path.join(root, "bare.git");
  git(root, "init", "-q", "--bare", origin);
  git(root, "clone", "-q", origin, main);
  git(main, "config", "user.email", "t@t");
  git(main, "config", "user.name", "T");
  writeFileSync(path.join(main, "base.txt"), "base\n");
  git(main, "add", "base.txt");
  git(main, "commit", "-q", "-m", "base");
  git(main, "branch", "-M", "main");
  git(main, "push", "-q", "-u", "origin", "main");
  git(main, "remote", "set-head", "origin", "main");
  git(main, "remote", "set-url", "origin", "git@gitlab.selfhosted.example:owner/repo.git");

  git(main, "checkout", "-q", "-b", "feature/review");
  writeFileSync(path.join(main, "feature.txt"), "feature\n");
  git(main, "add", "feature.txt");
  git(main, "commit", "-q", "-m", "feature");
  git(main, "checkout", "-q", "main");
  git(main, "worktree", "add", "-q", "-b", "unrelated", linked, "main");
  git(main, "checkout", "-q", "-b", "other", "main");

  putConfig(main, "type=gitlab\nhost=gitlab.selfhosted.example\n");
  const shared = await detect(linked);
  eq(shared.forge, "gitlab", "linked worktree reads the main checkout config");
  eq(shared.source, "config", "shared config is the detection source");
  eq(shared.host, "gitlab.selfhosted.example", "shared config supplies the host");

  putConfig(linked, "type=github\nhost=gitlab.selfhosted.example\n");
  const local = await detect(linked);
  eq(local.forge, "github", "worktree-local config wins over the shared config");
  eq(local.source, "config", "local config remains the source");

  rmSync(path.join(linked, ".pi", "forge"));
  symlinkSync(path.join(root, "missing-forge"), path.join(linked, ".pi", "forge"));
  const dangling = await detect(linked);
  eq(dangling.forge, "unknown", "a dangling worktree-local config does not fall through to shared config");
  rmSync(path.join(linked, ".pi", "forge"));
  mkdirSync(path.join(linked, ".pi", "forge"));
  const unreadableLocal = await detect(linked);
  eq(
    unreadableLocal.forge,
    "unknown",
    "an unreadable worktree-local config does not fall through to the shared config",
  );
  rmSync(path.join(linked, ".pi", "forge"), { recursive: true });

  putConfig(main, "type=gitlab\nhost=other.selfhosted.example\n");
  const mismatch = await detect(linked);
  eq(mismatch.forge, "unknown", "a shared config with a mismatched host is ignored");

  rmSync(path.join(main, ".pi", "forge"));
  const absent = await detect(linked);
  eq(absent.forge, "unknown", "an absent shared config remains unknown");

  const admin = path.resolve(linked, git(linked, "rev-parse", "--git-dir"));
  putConfig(admin, "type=gitlab\nhost=gitlab.selfhosted.example\n");
  putConfig(path.join(main, ".git"), "type=gitlab\nhost=gitlab.selfhosted.example\n");
  const administrative = await detect(linked);
  eq(administrative.forge, "unknown", "common and worktree admin dirs are never config roots");

  const execFn: typeof execp = (cmd, opts) =>
    cmd.includes("--git-common-dir")
      ? Promise.reject(new Error("common dir unavailable"))
      : execp(cmd, opts);
  const failedCommon = await detectForge(linked, {
    execFn,
    allowProbe: false,
    env: { PI_ENSEMBLE_FORGE: undefined },
    probeEnv: { CI: "1" },
  });
  eq(failedCommon.forge, "unknown", "a failed common-dir read falls through to remote detection");

  git(root, "init", "-q", "--bare", bare);
  git(bare, "remote", "add", "origin", "git@gitlab.selfhosted.example:owner/repo.git");
  putConfig(root, "type=gitlab\nhost=gitlab.selfhosted.example\n");
  const bareResult = await detect(bare);
  eq(bareResult.forge, "unknown", "a bare repository never reads a parent shared config");

  const bareLinked = path.join(root, "bare-linked");
  git(bare, "fetch", "-q", main, "main:main");
  git(bare, "worktree", "add", "-q", "--detach", bareLinked, "main");
  const bareLinkedResult = await detect(bareLinked);
  eq(
    bareLinkedResult.forge,
    "unknown",
    "a linked worktree of a bare repository never reads a parent shared config",
  );

  putConfig(main, "type=gitlab\nhost=gitlab.selfhosted.example\n");
  const { postLensResidualDisclosure } = await import("../src/lens-review-residuals.ts");
  const { withEnv } = await import("./lib/env-scope.ts");
  const note = await withEnv({ PI_ENSEMBLE_FORGE: undefined, CI: "1" }, () =>
    postLensResidualDisclosure({
      summary: { verdict: "ISSUES_FOUND", findings: [] } as never,
      branch: "feature/review",
      pr: 7,
      cwd: linked,
      execFn: async () => {
        throw new Error("sentinel forge command");
      },
    }),
  );
  assert(note.includes("sentinel forge command"), "residual disclosure reaches the configured forge");
  assert(!note.includes("cannot determine the forge"), "residual disclosure finds the shared config");
} finally {
  rmSync(root, { recursive: true, force: true });
}

const repoRoot = path.resolve(import.meta.dirname, "..", "..");
for (const file of ["docs/headless.md", "docs/troubleshooting.md", "docs/configuration.md"]) {
  const text = readFileSync(path.join(repoRoot, file), "utf8");
  assert(text.includes(".pi/forge") && text.includes("linked worktree"), `${file} documents linked-worktree forge lookup`);
}
const forgeFile = HEADLESS_FILES.find((file) => file.path === ".pi/forge");
assert(forgeFile?.whenAbsent.includes("linked worktree") === true, "headless files documents the shared-worktree fallback");

console.log(`\nexit ${exit}`);
process.exit(exit);
