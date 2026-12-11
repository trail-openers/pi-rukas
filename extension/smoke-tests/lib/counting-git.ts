import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { trackedTempDir } from "./git-test-env.ts";

/**
 * A PATH entry whose `git` COUNTS the network reads it forwards, passing every call to the real binary.
 *
 * A row that asks "did this run talk to the remote?" cannot answer it by reading a source file: a stub that
 * merely printed a number would prove the stub was called, not that git was. This is the real binary behind a
 * counter, so the count is the number of network git calls the code actually issued, and a code path that
 * stopped routing through the wrapper would still be counted here because the wrapper still runs git.
 */
export function countingGitDir(): {
  binDir: string;
  /** Network git calls forwarded so far, in order (each one a `fetch` or `ls-remote` argv line). */
  calls: () => string[];
  dispose: () => void;
} {
  const dir = trackedTempDir("lean-seed-count-");
  const found = spawnSync("which", ["git"], { encoding: "utf8" });
  const real = (found.stdout ?? "").trim() || "/usr/bin/git";
  const log = path.join(dir, "calls");
  writeFileSync(log, "", "utf8");
  writeFileSync(
    path.join(dir, "git"),
    [
      "#!/bin/sh",
      'case "$*" in',
      `  *fetch*|*ls-remote*) printf "%s\\n" "$*" >> '${log}';;`,
      "esac",
      `exec '${real}' "$@"`,
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  return {
    binDir: dir,
    calls: () =>
      readFileSync(log, "utf8")
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l !== ""),
    dispose: () => rmSync(dir, { recursive: true, force: true }),
  };
}
