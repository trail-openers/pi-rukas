import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readPublicDenylist, resetDenylistCacheForTests } from "../src/public-denylist.ts";
import { pushGitCwd } from "../src/public-hygiene-cwd.ts";
import { inspectCommand } from "../src/public-hygiene-guard.ts";
import { resetVisibilityCacheForTests } from "../src/public-hygiene-visibility.ts";
import type { ExecFn } from "../src/worktree.ts";

const TERM = ["example", "private", "host"].join("-");
const PUSH = ["pu", "sh"].join("");
const GIT = ["gi", "t"].join("");
const GH = ["gh", "pr"].join(" ");
const root = mkdtempSync(path.join(tmpdir(), "review-3371-target-cwd-"));
const tool = path.join(root, "tool");
const push = path.join(root, "push");
for (const dir of [tool, push]) mkdirSync(dir);
const denylist = path.join(root, "denylist");
writeFileSync(denylist, `# synthetic\n${TERM}\n`, "utf8");
writeFileSync(path.join(tool, "package.json"), TERM, "utf8");
writeFileSync(path.join(push, "package.json"), "clean\n", "utf8");
const command = `${GH} create --body-file package.json && ${GIT} -C ${push} ${PUSH} origin main && ${GIT} -C ${tool} status`;
const exec: ExecFn = async (_command, opts) => {
  const argv = opts?.argv ?? [];
  if (argv[0] === "rev-parse" && argv.includes("--show-toplevel")) {
    return { stdout: `${opts?.cwd ?? root}\n` };
  }
  if (argv[0] === "rev-parse" && argv.includes("--verify")) {
    return { stdout: "0123456789abcdef0123456789abcdef01234567\n" };
  }
  if (argv[0] === "remote" && argv.length === 1) return { stdout: "origin\n" };
  if (argv[0] === "remote" && argv[1] === "get-url") {
    return {
      stdout:
        opts?.cwd === push
          ? "https://github.com/private-owner/private-repo.git\n"
          : "https://github.com/public-owner/public-repo.git\n",
    };
  }
  return { stdout: "" };
};

try {
  resetDenylistCacheForTests();
  resetVisibilityCacheForTests();
  const decision = await inspectCommand(
    command,
    pushGitCwd(tool, command),
    exec,
    () => readPublicDenylist({ PI_ENSEMBLE_PUBLIC_DENYLIST: denylist } as NodeJS.ProcessEnv),
    {
      toolCwd: tool,
      pushVerb: PUSH,
      visibility: async (target) => target.owner === "private-owner",
    },
  );
  assert.equal(
    decision?.verdict.kind,
    "denylist",
    "a publish in the tool directory must still be checked when a later push names a private repository",
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
