/**
 * #3022 — the fixture the unused-code gate's worktree rows need: a throwaway repo
 * whose worktrees live under an ignored `.worktrees/`, laid out the way every
 * `/work` cycle and hand-fix lays its own tree (a real `git worktree add --detach`
 * whose `extension/` carries the lean files the gate counts, plus a `node_modules`
 * symlink to the pinned install).
 *
 * Why this is the shape that reproduces the bug: `extension/biome.json` sets
 * `vcs.useIgnoreFile` and biome resolves the ignore stack against the SHARED git
 * top level. In a driver-cycle worktree at `<repoRoot>/.worktrees/<name>`, the top
 * level's ignore rules match every path in the gate's explicit list, biome
 * processes none of them, and the run reads "biome exited 1 with no findings to
 * explain it" — the false red #3022 is.
 *
 * Where the fixture lives is load-bearing, and was established by measuring, not
 * assumed. The false red appears only when the paths biome is handed are vcs-ignored
 * at the shared top level: a throwaway repo in the runner's temp root is NOT such a
 * tree — its paths resolve above any ignore rule, biome processes them fine, and a
 * worktree fixture there passes VACUOUSLY (verified both ways on the pinned biome
 * 1.9.4). The fixture therefore lives under the host checkout's `tmp/`, which the
 * project's own `.gitignore` ignores (`/tmp/`, anchored at the top level), and the
 * fixture's own committed `.gitignore` carries `.worktrees/` — so a file in its
 * worktree is ignored by the same two-stage rule a driver worktree is. It asserts
 * that with `checkIgnoreState` run AT the top level against the worktree-relative
 * path, the view biome uses: from inside a linked worktree `git check-ignore`
 * resolves the path against the worktree's own root and answers "not ignored" for
 * the very path biome drops, so asking from the worktree would let the fixture rot
 * into a non-ignored tree without any row noticing.
 *
 * Every git call runs under `gitTestEnv()` (#1145): the operator's global config,
 * system config, `~/.config/git/ignore` and XDG config are not part of what is
 * under test. The only thing written into a real checkout is the fixture directory
 * under its ignored `tmp/`, which `cleanup` removes — and which the `git-test-env`
 * end-of-process sweep (exit, SIGINT, SIGTERM) removes too, because the fixture
 * lands under the host checkout's `tmp/` where the OS-temp backstops of verify-loop's
 * TMPDIR never reach it: a run killed mid-test used to leave `pi-ens-leanunusedwt-*`
 * in the checkout until someone removed it by hand.
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gitTestEnv, trackedTempDirAt } from "./git-test-env.ts";
import { makeTemp } from "./lean-size-cap-fixtures.ts";

/** Run one git command in `dir`, throwing with its stderr so a fixture failure names the cause. */
export function fixtureGit(dir: string, args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: gitTestEnv() });
  if (r.status !== 0) {
    throw new Error(
      `lean-unused-code-worktree-fixture: git ${args.join(" ")} failed in ${dir}: ${(r.stderr ?? r.stdout ?? "").trim()}`,
    );
  }
  return (r.stdout ?? "").trim();
}

/**
 * `git check-ignore -q` for `rel`, in the three states `worktree-provision.ts`
 * distinguishes. A git error is never folded into "not ignored": the fixture rows
 * judge what git actually answered. Call it with `dir` = the top level whose
 * ignore rules biome resolves against — see the module header.
 */
export function checkIgnoreState(
  dir: string,
  rel: string,
): "ignored" | "not-ignored" | "git-error" {
  const r = spawnSync("git", ["check-ignore", "-q", "--", rel], {
    cwd: dir,
    encoding: "utf8",
    env: gitTestEnv(),
  });
  if (r.status === 0) return "ignored";
  if (r.status === 1) return "not-ignored";
  return "git-error";
}

/**
 * The lean files the gate's predicate counts: one file in the directory set, one
 * sibling, and the headless files the gate names by hand.
 */
const CLEAN_FILES: Record<string, string> = {
  "extension/src/lean/quiet.ts": "export const quiet = 1;\n",
  "extension/src/lean-brother.ts": "export const brother = 2;\n",
  "extension/src/headless/work-lean.ts": "export const verb = 3;\n",
  "extension/src/headless/work-lean-result.ts": "export const projection = 4;\n",
  "extension/src/headless/work-lean-restart.ts": "export const restart = 5;\n",
};

export type WorktreeFixture = {
  /** The throwaway repo at the layout's top (inside the host checkout's tmp/). */
  repoRoot: string;
  /** `<repoRoot>/.worktrees/<name>` — the linked worktree, an ignored tree. */
  worktree: string;
  /** The worktree's extension root — what `gateFiles`/`runBiome` are handed. */
  extRoot: string;
  /** The lean files, gate-relative (the mixed-list row's ignored half). */
  files: string[];
  /** One lean file's path relative to `repoRoot`, for `checkIgnoreState` at the top level. */
  sentinel: string;
  /** Remove the whole fixture, worktree admin included. */
  cleanup: () => void;
};

/**
 * A throwaway repo under `hostRepoRoot`/tmp whose committed `.gitignore` carries
 * `.worktrees/` — the driver's layout, reproduced in a tree this row owns. The lean
 * files are planted INTO the worktree after `git worktree add`, exactly as the
 * driver's own edits are untracked-in-the-worktree when the gate runs: the
 * measurement must catch biome's ignore behaviour on files the gate is explicitly
 * handed, not git's object-store state.
 *
 * The worktree is a REAL `git worktree add --detach` — that is the layout whose
 * files biome drops. Throws when git refuses: a fixture that silently made no tree
 * would have the row assert against a directory that never existed.
 */
export function makeIgnoredWorktreeFixture(
  hostRepoRoot: string,
  extensionRoot: string,
  name = "issue-3022",
): WorktreeFixture {
  const tmpParent = path.join(hostRepoRoot, "tmp");
  mkdirSync(tmpParent, { recursive: true });
  // `makeTemp` mints the name (the `pi-ens-` prefix the neighbouring fixtures use);
  // `trackedTempDirAt` registers that exact directory for the process-end sweep,
  // which is what a SIGTERM through a mid-fixture run cannot skip. `cleanup` remains
  // the normal-path removal — every rm here is force:true, so an order between them
  // cannot fail.
  const base = trackedTempDirAt(makeTemp("leanunusedwt", tmpParent));
  const repoRoot = path.join(base, "repo");
  mkdirSync(repoRoot, { recursive: true });
  fixtureGit(repoRoot, ["init", "-q", "--initial-branch=main"]);
  fixtureGit(repoRoot, ["config", "user.email", "t@t"]);
  fixtureGit(repoRoot, ["config", "user.name", "t"]);
  writeFileSync(path.join(repoRoot, ".gitignore"), ".worktrees/\n");
  // A tracked placeholder so the base commit exists even where nothing else is
  // committed; the lean files arrive in the worktree afterwards, untracked.
  writeFileSync(path.join(repoRoot, "README.md"), "# fixture\n");
  fixtureGit(repoRoot, ["add", "-A"]);
  fixtureGit(repoRoot, ["commit", "-qm", "base"]);
  // The driver's per-clone ignore row as well, planted the way
  // `ensureWorktreesExcluded` writes it.
  const exclude = path.join(repoRoot, ".git", "info", "exclude");
  const existing = (() => {
    try {
      return readFileSync(exclude, "utf8");
    } catch {
      return "";
    }
  })();
  const sep = existing !== "" && !existing.endsWith("\n") ? "\n" : "";
  writeFileSync(exclude, `${existing}${sep}.worktrees/\n`);
  const worktree = path.join(repoRoot, ".worktrees", name);
  fixtureGit(repoRoot, ["worktree", "add", "--detach", `.worktrees/${name}`, "HEAD"]);
  // Plant the measured tree INTO the worktree, after creation — the driver's own
  // state when the unused-code gate runs.
  for (const [rel, body] of Object.entries(CLEAN_FILES)) {
    const target = path.join(worktree, rel);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, body);
  }
  cpSync(path.join(extensionRoot, "biome.json"), path.join(worktree, "extension", "biome.json"));
  symlinkSync(
    path.join(extensionRoot, "node_modules"),
    path.join(worktree, "extension", "node_modules"),
  );
  return {
    repoRoot,
    worktree,
    extRoot: path.join(worktree, "extension"),
    files: Object.keys(CLEAN_FILES).map((rel) => rel.replace("extension/", "")),
    sentinel: `.worktrees/${name}/extension/src/lean/quiet.ts`,
    cleanup: () => {
      spawnSync("git", ["worktree", "prune"], { cwd: repoRoot, env: gitTestEnv() });
      rmSync(base, { recursive: true, force: true });
    },
  };
}
