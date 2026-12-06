/**
 * lib/lean-build-fixture — the shared temp-repo helpers the lean smoke tests use.
 *
 * The frozen-build harness (`buildFixture`, `runBuild`) went with the retired `build` route.
 * What remains is what the direct route's tests and the git contract share: the temp
 * directories, the outside-the-repo directory, the runner template and re-exports of the
 * git helpers in `lean-build-git.ts`.
 */

import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export {
  childCommit, git, gitEnvFor, hardlinkFromOutside, put, putCommitted, putOutside, symlink,
} from "./lean-build-git.ts";

/** Temp dirs this module made; the caller removes them at the end of the run. */
export const ROOTS: string[] = [];

/**
 * A directory OUTSIDE every fixture repo, for the link cases: a link target
 * inside the worktree would make "no outside bytes were committed" prove nothing.
 */
export function outsideDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "lean-build-outside-"));
  ROOTS.push(dir);
  return dir;
}

/** The sha256 of a string's bytes, the way the freeze records them. */
export function sha(text: string | Buffer): string {
  return createHash("sha256").update(text).digest("hex");
}

/** The runner template a `.pi/work.json` would configure. */
export const RUNNER = "sh {file}";
