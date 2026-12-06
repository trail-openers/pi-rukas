/**
 * lib/lean-specify-fixture — the temp-git-repo helpers the lean smoke tests share.
 *
 * The `specify` harness (`runSpecify`, `submit`) went with the retired route. What remains
 * is the real git repo, its base commit and the per-file runner scripts: the claims under
 * test are git claims, so these shell out to real git rather than stubbing it.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type WorkConfig, defaultConfig } from "../../src/lean/config.ts";
import { gitTestEnv } from "./git-test-env.ts";
import { put } from "./lean-build-fixture.ts";
export { put };

/** Temp dirs this module made; the caller removes them at the end of the run. */
export const ROOTS: string[] = [];

/**
 * The identity every git child of this test runs with.
 *
 * Set in the ENVIRONMENT rather than with `-c` on the fixture's own calls,
 * because the commit under test is made by the PRODUCTION step (`git commit`
 * through the injected exec), which takes no flags from here — and a CI
 * container with no global identity would fail exactly that commit while the
 * fixture's own commits went through. `gitTestEnv()` supplies the isolated
 * HOME, so the host's gitconfig is not what fills these in.
 */
function gitEnv(): Record<string, string> {
  return {
    ...gitTestEnv(),
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@t",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@t",
    // The fixture's submodules have LOCAL-PATH remotes, and git refuses the `file`
    // transport for submodules unless the configuration allows it. The allowance is
    // the FIXTURE'S choice — the thing under test is a checkout whose submodule
    // remote is another directory on this machine — so it rides in the environment of
    // every git child, product code's included, via git's own config-count mechanism.
    // The product never grants it: `specify-preflight.ts` asks git to populate
    // submodules under the operator's transport policy, and a product-side `always`
    // would let a `file` URL at any depth of `--recursive` clone a host repository
    // into the worktree.
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "protocol.file.allow",
    GIT_CONFIG_VALUE_0: "always",
  };
}

/** git in `dir`, with an identity in the child's environment. */
export function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: gitEnv() });
  if (r.status !== 0)
    throw new Error(`git ${args.join(" ")} failed in ${dir}: ${(r.stderr ?? "").trim()}`);
  return (r.stdout ?? "").trim();
}

/** A repo whose single commit contains `files`; returns its root and base sha. */
export function makeRepo(files: Record<string, string>): {
  repoRoot: string;
  baseSha: string;
} {
  const repoRoot = mkdtempSync(path.join(tmpdir(), "lean-specify-"));
  ROOTS.push(repoRoot);
  git(repoRoot, "init", "-q", "-b", "main");
  for (const [rel, content] of Object.entries(files)) put(repoRoot, rel, content);
  git(repoRoot, "add", "-A");
  git(repoRoot, "commit", "-q", "-m", "base");
  return { repoRoot, baseSha: git(repoRoot, "rev-parse", "HEAD") };
}

/** A second temp dir for files that must live OUTSIDE the worktree. */
export function outsideDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "lean-outside-"));
  ROOTS.push(dir);
  return dir;
}

export function configWith(verify: WorkConfig["verify"]): WorkConfig {
  return { ...defaultConfig(), verify };
}

/** The per-file runner template every case that runs a test uses. */
export const RUNNER = "sh {file}";

/**
 * A test file that fails for the behaviour the criterion states, and whose
 * output names the FILE — which is what the step's `red` classification asks
 * for ("non-zero AND the output named this file"). A real runner prints the
 * file it is reporting on; a bare `echo` of a message that happens to contain
 * the basename would satisfy the check for the wrong reason, so this asserts
 * on the mechanism instead: the runner's own line for the file.
 */
export function redScript(): string {
  return [
    "#!/bin/sh",
    'echo "not ok - $(basename "$0")" 1>&2',
    'echo "assertion failed: retry gave up on the first transient failure" 1>&2',
    "exit 1",
    "",
  ].join("\n");
}

/** A test the runner reports as PASSING — the file a coverage gap is made of. */
export function greenScript(): string {
  return ["#!/bin/sh", 'echo "ok - $(basename "$0")"', "exit 0", ""].join("\n");
}

/** The sha256 of a string's bytes, the way the freeze records them. */
export function sha(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

