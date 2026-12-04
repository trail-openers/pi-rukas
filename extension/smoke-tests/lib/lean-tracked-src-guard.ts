/**
 * lib/lean-tracked-src-guard — the `mv` that refuses to move a tracked source file, and the stage a
 * canary sets up around a probe that wants to.
 *
 * The case is #2808: the guard-companion preflight needs the real `statSync` of the real
 * `src/child-guards.ts` to fail for the real reason, and the probe that proves it used `mv` to put the
 * tracked file out of reach. Two symptoms followed, neither a flake an operator can trust away — a test
 * running beside the probe in the loop's job pool read ENOENT, and a probe killed between the two moves
 * left the working copy broken.
 *
 * The remedy is to make the `mv` itself refuse. This file writes a `mv` shim onto PATH ahead of the
 * real one: a probe that calls `mv` on anything under `extension/src` gets the exit 1 and the stderr
 * `mv` gives a file that is not there, and the file stays exactly where the commit put it. So the real
 * `statSync` still fails for the real reason — the companion genuinely was not moved — and nothing in
 * the working tree is renamed, written or deleted. No `node:fs` mock is involved, which matters under
 * bun, where that namespace is read-only and a mock would report a pass for the wrong reason.
 *
 * The shim also records, at the instant of the refusal, what the watched tree looked like: existence,
 * the first entries with their blob digests, and `git status` in git's own words. That is the mid-run
 * witness — the tree inspected inside the window a real move would have emptied, by the process that
 * was asked to break it, and not after some later `finally` tidied up.
 *
 * Everything arrives through two env names so the probe's argv stays the argv the module under test
 * builds. The names are owned by `lean-tracked-src-guard-paths.ts`.
 */

import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  GUARD_LOG_ENV,
  GUARD_REFUSAL_TAG,
  GUARD_REPO_ENV,
  GUARD_RULES_ENV,
  type GuardRecord,
  guardLogPath,
  guardRulesPath,
  REPO_ROOT,
} from "./lean-tracked-src-guard-paths.ts";

/** One guarded run: a private root, the PATH entry holding the shim, and the env naming both. */
export type GuardStage = {
  dir: string;
  /** The env the parent must set on `process.env` so the probe's child inherits the stage. */
  env: Record<string, string>;
  /** What the shim recorded, oldest first. Empty when the probe never called `mv`. */
  records: () => GuardRecord[];
  /** The whole log, for a row that wants the raw lines. */
  rawLog: () => string;
  dispose: () => void;
};

/**
 * A stage for one guarded run.
 *
 * `watchedDir` is the subtree nothing may leave, relative to `repo`. A caller that names a scratch
 * directory instead exercises the passthrough arm — an ordinary move outside it must still work, or the
 * shim proves nothing about the rule being specific rather than a ban on the word `mv`.
 */
export function createTrackedSourceGuard(opts: {
  watchedDir: string;
  repo?: string;
  label?: string;
}): GuardStage {
  const repo = opts.repo ?? REPO_ROOT;
  const dir = mkdtempSync(join(tmpdir(), `${opts.label ?? "tracked-src-guard"}-`));
  const log = guardLogPath(dir);
  const rules = guardRulesPath(dir);
  writeFileSync(log, "");
  writeFileSync(rules, `${opts.watchedDir}\n`);

  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const shim = join(bin, "mv");
  writeFileSync(shim, MV_SHIM, { mode: 0o755 });
  chmodSync(shim, 0o755);

  return {
    dir,
    env: {
      [GUARD_LOG_ENV]: log,
      [GUARD_RULES_ENV]: rules,
      [GUARD_REPO_ENV]: repo,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
    },
    records: () =>
      readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as GuardRecord),
    rawLog: () => readFileSync(log, "utf8"),
    dispose: () => {
      // The stage is scratch; its own rm is allowed, and a leftover is nobody's defect.
      spawnSync("rm", ["-rf", dir], { stdio: "ignore" });
    },
  };
}

/**
 * The `mv` shim. Refuses anything leaving the watched subtree with `mv`'s own exit 1 and a stderr line
 * naming the refusal; records a witness of the subtree at that instant; otherwise runs the real `mv`
 * with the caller's stdio, so a probe's legitimate temp cleanup is untouched.
 *
 * Written as a string rather than a module because it must be executable at a path the probe does not
 * know — the same shape as `lib/rpc-eof-stub.ts`, for the same reason: the thing under test is the real
 * call, and a stand-in call proves nothing.
 */
const MV_SHIM = `#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { relative, resolve } from "node:path";

const argv = process.argv.slice(2);
const log = process.env.${GUARD_LOG_ENV} ?? "";
const rulesFile = process.env.${GUARD_RULES_ENV} ?? "";
const repo = process.env.${GUARD_REPO_ENV} ?? process.cwd();
const write = (entry) => {
  if (log === "") return;
  try { appendFileSync(log, JSON.stringify(entry) + "\\n"); } catch {}
};
const blob = (p) => {
  try {
    const bytes = readFileSync(p);
    return createHash("sha1").update("blob " + String(bytes.byteLength) + "\\0").update(bytes).digest("hex");
  } catch (err) {
    return "unreadable(" + ((err && err.code) ?? String(err)) + ")";
  }
};
let watched = "";
try { watched = readFileSync(rulesFile, "utf8").trim(); } catch {}
const dir = watched === "" ? "" : resolve(repo, watched);
const operands = argv.filter((a) => !a.startsWith("-"));
const inside = (a) => {
  const abs = resolve(process.cwd(), a);
  return dir !== "" && (abs === dir || abs.startsWith(dir + "/"));
};
if (dir !== "" && operands.some(inside)) {
  let entries = [];
  try {
    entries = readdirSync(dir).sort().slice(0, 8).map((n) => n + ":" + blob(resolve(dir, n)));
  } catch (err) {
    entries = ["unreadable(" + ((err && err.code) ?? String(err)) + ")"];
  }
  const git = spawnSync("git", ["status", "--porcelain", "--", dir], { cwd: repo, encoding: "utf8" });
  write({
    mv: { argv, refused: true, status: 1, stderr: "${GUARD_REFUSAL_TAG} refused " + operands.join(" ") },
    midRunJson: JSON.stringify({
      watched: relative(repo, dir),
      present: existsSync(dir),
      entries: entries.join(","),
      porcelain: String(git.stdout ?? "").replace(/\\s+/g, " "),
      porcelainStatus: git.status,
    }),
  });
  process.stderr.write("${GUARD_REFUSAL_TAG} refused " + operands.join(" ") + "\\n");
  process.exit(1);
}
write({ mv: { argv, refused: false, status: null, stderr: "" } });
const r = spawnSync("mv", argv, { stdio: "inherit" });
process.exit(r.status === null ? 1 : r.status);
`;
