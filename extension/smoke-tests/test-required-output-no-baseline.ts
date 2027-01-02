import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
const { finalizeRequiredOutputs } = await import("../src/required-outputs.ts").catch((err) => {
  assert.fail(`required-output finalizer is unavailable: ${String(err)}`);
});

const repo = mkdtempSync(path.join(tmpdir(), "required-output-proof-"));
const git = (args: string[]) =>
  execFileSync("git", args, { cwd: repo, stdio: ["ignore", "pipe", "pipe"] });

try {
  git(["init", "-q"]);
  git(["config", "user.email", "proof@example.com"]);
  git(["config", "user.name", "proof"]);
  mkdirSync(path.join(repo, "src"));
  const file = path.join(repo, "src/file.ts");
  writeFileSync(file, "base\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "base"]);
  writeFileSync(file, "pre-existing dirty edit\n");

  const result = await finalizeRequiredOutputs(
    [{ name: "Changed files", verify: "changed-files", paths: ["src/file.ts"] }],
    {
      role: "developer",
      ok: true,
      text: "Task complete",
      toolUses: [],
      ms: 1,
      exitCode: 0,
    },
    { cwd: repo },
  );
  assert.equal(
    result.ok,
    false,
    "pre-existing dirty files must not verify a child's changed-files item without a captured baseline",
  );
} finally {
  rmSync(repo, { recursive: true, force: true });
}
