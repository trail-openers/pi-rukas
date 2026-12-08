/**
 * install-channel fixture rig (#2919) — the harness the install-channel smoke
 * tests share.
 *
 * `install-channel.sh` is sourced by `install.sh` and performs no side effects
 * on source, so each row extracts the function it exercises by regex and runs
 * it in a fresh `bash -c` — the technique test-install-registration.ts uses for
 * `pick_ext_registration()`. install.sh is never sourced, so no install side
 * effect can run from a row here.
 *
 * The exports a row file uses:
 *
 *   - `extractFn` / `readHelper` / `readInstall` — the source under test;
 *   - `bash` / `newestReleaseTag` / `refuse` / `channel` — run a function, the
 *     tag selector, the dirty-tree guard, or the whole channel step;
 *   - `seedRepo` / `cloneOf` / `put` / `runGit` / `readFileSync` — build a
 *     mirror remote, a clone of it, and the files a row asserts on;
 *   - `stubGit` / `withPath` — a `git` that records the environment its
 *     children see and can be made to fail, and a PATH that puts it first;
 *   - `makeAssert` — the row file's own pass/fail counter and exit code.
 *
 * Two things the rows must get right, both supplied once:
 *
 *   - the git view is isolated from the host (#1145) and every commit carries
 *     its identity on the command line, so a fixture cannot depend on what the
 *     machine's `~/.gitconfig` says;
 *   - the fetch never touches the network. `seedRepo` builds a real mirror
 *     repository under a temp dir and hands it over as the clone's `origin`, and
 *     `channel()` can point the helper's `PI_RUKAS_INSTALL_REMOTE` seam at any
 *     local path, including an unreachable one.
 *
 * The rig lives in `lib/` so the release-selection, channel-behaviour and
 * install.sh-wiring rows can each sit in their own file under the 500-line
 * cap, rather than one file that cannot be split without duplicating all of
 * this.
 */

import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gitTestEnv, trackedTempDir } from "./git-test-env.ts";

const REPO_ROOT = path.join(import.meta.dirname, "..", "..", "..");
const HELPER = path.join(REPO_ROOT, "install-channel.sh");
const INSTALL_SH = path.join(REPO_ROOT, "install.sh");

/** The commit identity, on the command line — never in a config file (#1145). */
const GIT_IDENTITY = [
  "-c",
  "user.email=t@t",
  "-c",
  "user.name=t",
  "-c",
  "protocol.file.allow=always",
] as const;

const GIT_ENV = {
  ...gitTestEnv(),
  GIT_AUTHOR_NAME: "pi-rukas test",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "pi-rukas test",
  GIT_COMMITTER_EMAIL: "t@t",
};

/** Read one file the rows assert on (a preserved build artefact, a dirty file). */
export { readFileSync } from "node:fs";

/** Run one git command in `dir`; throws with the stderr on failure. */
export function runGit(dir: string, args: string[]): string {
  const run = spawnSync("git", [...GIT_IDENTITY, ...args], {
    cwd: dir,
    encoding: "utf8",
    env: GIT_ENV,
  });
  if (run.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed in ${dir}: ${(run.stderr ?? "").trim()}`);
  }
  return (run.stdout ?? "").trim();
}

/** Write `rel` inside `dir`, creating parent dirs. */
export function put(dir: string, rel: string, text: string): void {
  const target = path.join(dir, rel);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, text);
}

/** Read the helper's source — the only file any row extracts from. */
export function readHelper(): string {
  return readFileSync(HELPER, "utf8");
}

/** Read install.sh, for the rows that pin the installer's own wiring. */
export function readInstall(): string {
  return readFileSync(INSTALL_SH, "utf8");
}

/**
 * Extract one named function from `source`, verbatim.
 *
 * Anchored on the definition and terminated at the first column-0 `}`, which is
 * how every install helper in this repo writes its functions. A missing
 * function throws rather than returning "" — a silently empty snippet makes
 * every row red with a message that blames the code, and "the function was
 * renamed" is the actual finding.
 */
export function extractFn(name: string, source = readHelper()): string {
  const match = source.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}\\n`, "m"));
  if (!match) {
    throw new Error(`install-channel.sh: ${name}() not found — renamed or removed`);
  }
  return match[0];
}

/** Run a bash snippet against `cwd`, with the helper's channel constants set. */
export function bash(
  body: string,
  cwd: string,
  extraEnv: Record<string, string> = {},
): { stdout: string; stderr: string; status: number | null } {
  const preamble =
    'INSTALL_CHANNEL_RELEASE="release"\nINSTALL_CHANNEL_EDGE="edge"\nINSTALL_EDGE_FALLBACK_BRANCH="main"\n';
  const run = spawnSync("bash", ["-c", `${preamble}\n${body}`], {
    cwd,
    encoding: "utf8",
    env: { ...GIT_ENV, ...extraEnv },
  });
  return { stdout: run.stdout ?? "", stderr: run.stderr ?? "", status: run.status };
}

/** The helper's release-tag selector: `tag<TAB>commit`, or nothing + non-zero. */
export function newestReleaseTag(
  dir: string,
  source = readHelper(),
): { out: string; status: number | null } {
  const r = bash(`${extractFn("newest_release_tag", source)}\nnewest_release_tag`, dir);
  return { out: r.stdout.trim(), status: r.status };
}

/** The helper's dirty-tree guard. */
export function refuse(dir: string): {
  stdout: string;
  stderr: string;
  status: number | null;
} {
  return bash(`${extractFn("refuse_dirty_checkout")}\nrefuse_dirty_checkout`, dir);
}

/**
 * The whole channel step for one channel, against one checkout.
 *
 * Every function the step calls is extracted alongside it: the step is one
 * entry point, but it is only runnable with its collaborators present, which is
 * what "sourced by install.sh" means at runtime.
 */
export function channel(
  dir: string,
  name: string,
  remoteOverride?: string,
  extraEnv: Record<string, string> = {},
): { stdout: string; stderr: string; status: number | null } {
  const seam =
    remoteOverride === undefined ? "" : `export PI_RUKAS_INSTALL_REMOTE='${remoteOverride}'\n`;
  const body = [
    extractFn("newest_release_tag"),
    extractFn("channel_remote_url"),
    extractFn("channel_remote_head_branch"),
    extractFn("refuse_dirty_checkout"),
    extractFn("install_checkout_channel"),
    `${seam}install_checkout_channel '${name}'`,
  ].join("\n");
  return bash(body, dir, extraEnv);
}

/**
 * A `git` that records the environment its children see, for the rows that pin
 * how the step's own `git fetch` is run.
 *
 * Only the `fetch` verb is intercepted — every other call is forwarded to the
 * real git, so a row keeps driving real clones and real checkouts. `failFetch`
 * makes the intercepted fetch exit non-zero, which is how a row pins that a
 * fetch failure is a refusal rather than an empty tag list.
 *
 * Returns the bin dir (put it first on PATH with `withPath`) and the log file
 * the stub appends one `KEY=value` line per fetch to. The log path travels in
 * `STUB_LOG`, so the row owns it and reads it back with `readFileSync`.
 */
export function stubGit(opts: {
  failFetch?: boolean;
  /** What to record; defaults to the two non-interactive knobs. */
  record?: string[];
}): { bin: string; log: string; env: Record<string, string> } {
  const root = trackedTempDir("install-channel-stubgit-");
  const bin = path.join(root, "bin");
  mkdirSync(bin, { recursive: true });
  const log = path.join(root, "fetch.log");
  const record = opts.record ?? ["GIT_TERMINAL_PROMPT", "GIT_SSH_COMMAND", "timeout"];
  const lines = [
    "#!/usr/bin/env bash",
    'if [ "${1:-}" = fetch ]; then',
    '  { for a in "$@"; do [ "$a" = timeout ] && HAS_TIMEOUT=1; done',
    '    if [ "${HAS_TIMEOUT:-0}" = 1 ]; then echo "timeout=present"; else echo "timeout=absent"; fi',
    '    for k in ' + record.filter((k) => k !== "timeout").join(" ") + '; do',
    '      echo "$k=${!k-<unset>}"',
    "    done; } >> \"${STUB_LOG:?}\"",
    opts.failFetch ? "  exit 99" : "  exit 0",
    "fi",
    'exec /usr/bin/git "$@"',
  ];
  writeFileSync(path.join(bin, "git"), lines.join("\n") + "\n");
  chmodSync(path.join(bin, "git"), 0o755);
  return { bin, log, env: { STUB_LOG: log } };
}

/** The env that puts a stub dir first on PATH. */
export function withPath(bin: string): Record<string, string> {
  return { PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}` };
}

/**
 * A mirror repository standing in for `origin`.
 *
 * `--mirror` rather than `--bare`: a plain `git clone --bare` of a
 * `git init`-ed fixture copies the objects but leaves no `refs/heads/main`, so a
 * clone of it has no branch and `refs/remotes/origin/HEAD` resolves to nothing —
 * the edge channel could never be exercised. A mirror carries the branch and its
 * HEAD symref, which is what makes the fixture a remote the installer can
 * resolve the way a real one is.
 */
function bareFrom(dir: string, name: string): string {
  const bare = path.join(path.dirname(dir), `${name}.git`);
  runGit(path.dirname(dir), ["clone", "-q", "--mirror", dir, bare]);
  return bare;
}

/**
 * A repository with `commits` commits on `main` and the given tags.
 *
 * `at` puts a tag on an earlier commit — the shape that separates version order
 * from git's own tag order, since the highest version is then not the newest
 * commit.
 *
 * `branches` writes extra local branches at a given commit — the shape where a
 * branch's NAME collides with a tag's name, which is what makes a bare
 * `git checkout <name>` ambiguous. A branch on the remote reaches a clone as
 * `refs/heads/<name>` only through a fetch that asks for it, so the rows that
 * need the collision pass `remoteBranches` and clone with the refspec that
 * carries it.
 */
export function seedRepo(
  label: string,
  commits: number,
  tags: { name: string; at?: number }[],
  opts: { branches?: { name: string; at?: number }[] } = {},
): { dir: string; remote: string } {
  const root = trackedTempDir(`install-channel-${label}-`);
  const dir = path.join(root, "repo");
  mkdirSync(dir, { recursive: true });
  runGit(dir, ["init", "-q", "-b", "main", "."]);
  for (let i = 1; i <= commits; i++) {
    put(dir, "f.txt", `commit ${i}\n`);
    runGit(dir, ["add", "-A"]);
    runGit(dir, ["commit", "-q", "-m", `commit ${i}`]);
    for (const tag of tags.filter((t) => (t.at ?? commits) === i)) {
      runGit(dir, ["tag", tag.name]);
    }
    for (const b of (opts.branches ?? []).filter((x) => (x.at ?? commits) === i)) {
      runGit(dir, ["branch", b.name]);
    }
  }
  // Branches are written INSIDE the commit loop (see above), so the mirror that
  // stands in for `origin` carries them, and a clone can be given a local branch
  // whose name collides with a tag — the shape that makes a bare checkout name
  // ambiguous.
  return { dir, remote: bareFrom(dir, `${label}-remote`) };
}

/**
 * A fresh clone of `remote` — the shape a real host's checkout has.
 *
 * With `depth: 1` it is the shape a shallow clone has, and `stripTags` models
 * the tag objects such a clone never received: the remote has releases and the
 * clone cannot see them until the installer fetches.
 *
 * `remoteBranches` fetches named branches into `refs/heads/*` after the clone,
 * which is the only way a clone ends up with a LOCAL branch whose name collides
 * with a tag: git's default clone would have made it a remote-tracking ref.
 */
export function cloneOf(
  remote: string,
  opts: { depth?: number; stripTags?: boolean; remoteBranches?: string[] } = {},
): string {
  const dir = trackedTempDir("install-channel-clone-");
  const args = ["clone", "-q"];
  if (opts.depth) args.push("--depth", String(opts.depth));
  args.push(remote, dir);
  runGit(path.dirname(remote), args);
  if (opts.stripTags) {
    for (const tag of runGit(dir, ["tag", "--list"]).split("\n").filter(Boolean)) {
      runGit(dir, ["tag", "-d", tag]);
    }
  }
  for (const branch of opts.remoteBranches ?? []) {
    // A MIRROR resolves a tag name before the branch of the same name (its refs
    // live directly under refs/heads, so the shortcut resolves to the tag), so
    // the oid is read from the fully-qualified ref and the clone's own ref is
    // pinned with update-ref — the only way a clone ends up holding a LOCAL
    // branch whose name collides with a tag.
    const [oid] = runGit(remote, ["for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`]).split(/\s+/);
    if (oid === undefined || !/^[0-9a-f]{40}$/.test(oid)) {
      throw new Error(`cloneOf: ${remote} carries no refs/heads/${branch}`);
    }
    runGit(dir, ["update-ref", `refs/heads/${branch}`, oid]);
  }
  return dir;
}

/** An assertion counter, so each row file owns its own exit code. */
export function makeAssert(): {
  assert: (cond: boolean, msg: string) => void;
  failed: () => number;
} {
  let failed = 0;
  const assert = (cond: boolean, msg: string): void => {
    if (cond) console.log(`\u2713 ${msg}`);
    else {
      console.error(`\u2717 ${msg}`);
      failed++;
    }
  };
  return { assert, failed: () => failed };
}
