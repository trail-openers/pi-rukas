/**
 * public-hygiene-cwd — where a command runs, and where it may read a file from
 * (#1788 round 4).
 *
 * Two questions the guard cannot answer from the tool call alone, split out of
 * `public-hygiene-guard.ts`/`public-hygiene-scan.ts` so each stays under the
 * §12 size cap: WHICH clone does this push's git read, and WHICH directories may
 * a named body file live in. Both are answered off the command text, because the
 * tool call carries neither a cwd of its own nor a notion of a chain.
 *
 * ## The directory, per segment
 *
 * `toolCwd` gives the best available directory, and for a chained command it is
 * the wrong one: `cd .worktrees/issue-9 && git push` runs in the worktree while
 * this process sits at the repo root. Scanning the wrong clone is worse than
 * scanning none — the range it prints is a real range unrelated to what is being
 * published, and it reads as clean.
 *
 * A `git -C <dir>` belongs to the segment that wrote it and to NO other, so each
 * simple command starts its read back at the tool cwd. Carrying the assignment
 * across the chain instead resolves `git -C one push … && git -C two push …` to
 * `one/two` — a path in neither tree — and the scan then reads a range nobody is
 * publishing, or fails on a directory that does not exist and reports an
 * unreadable push for a command that was perfectly readable. With the reset the
 * first push resolves to `one` and the second to `two`, which is what git itself
 * does with them. `cd` is the deliberate exception for the push scan: it is the
 * shell moving the rest of the chain, so a `cd` carries forward until a later
 * `cd` replaces it. The publish scan additionally follows `pushd` for body-file
 * reads without moving the push scan's directory.
 *
 * ## `-C` is git's SECOND global too, and `--git-dir`/`--work-tree` are refused
 *
 * The reader is the walker in `public-hygiene-target.ts` — the one that knows
 * which of git's globals consume a follower — because `-C <dir>` is not the only
 * way a command names its repository and it is not even always the first: a
 * wrapper (`env`, `nohup`, `command`), a `KEY=value` assignment or one earlier
 * global (`git -c k=v -C <wt> push`) used to leave the scan reading the session
 * clone while git itself ran in `<wt>`. The scan then resolved HEAD and the
 * remote list somewhere else, and a worktree push was refused for a source that
 * existed only in the worktree, or — worse — scanned a range nobody was
 * publishing.
 *
 * `--git-dir` and `--work-tree` are NOT resolved (H7). `--git-dir` alone names
 * the admin DIRECTORY, not a checkout, so pointing every read there turns a real
 * push into an unreadable range; `--work-tree` alone is half a pair with no
 * object database; and the pair taken together can disagree with the cwd the scan
 * was handed. A push that names its repository that way is therefore refused with
 * `gitDirRefusal()` — a refusal that names the flag, never its operand — rather
 * than being resolved in the session directory, which is the one answer that
 * would be a confident lie. `segmentCwds` answers with the refusal sentence only
 * for a segment whose git verb is `push`; a stash or status segment keeps the
 * ordinary cwd so it cannot poison a later push's scan. The scan reaches that
 * value only for a real push, and `scanDirectoryProblem` refuses on the flag
 * before it asks git anything.
 *
 * ## The directories a body file may live in
 *
 * The OS temp dir (where the forge adapter legitimately writes a body, and where
 * an operator's scratch lives), the command's own cwd tree, and the git top-level
 * of that directory. The last one is the /work driver's shape: it and its agents
 * write PR and handoff bodies under `<repo>/tmp/issue-<N>/`, which is inside the
 * repository and outside the OS temp dir, so a rule that admitted only the temp
 * dir refused the driver's own handoff comment. The git top-level is resolved
 * with `git rev-parse --show-toplevel` and falls back to the cwd when git cannot
 * answer — a resolution failure must not widen what is readable, and must not
 * refuse a legitimate file either, because the CONTENT check is what decides.
 * A path outside every root is refused on its PATH alone and never opened.
 */

import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isEnvPayloadLine } from "./bash-redirects.ts";
import { publishCommandLines } from "./public-hygiene-command.ts";
import { gitVerbAt, isGitProgramWord, walkGitGlobals } from "./public-hygiene-target.ts";
import { PUSH_VERB } from "./public-hygiene-verbs.ts";

/** The git program, assembled from fragments like the guard assembles its verbs. */
const GIT_PROGRAM = ["gi", "t"].join("");

/**
 * Why a push that names its repository with `--git-dir`/`--work-tree` is refused
 * rather than scanned. Lives HERE (and not beside the other refusal strings in
 * `public-hygiene-refusals.ts`) because its two readers are `segmentCwds` below
 * and the push scan: the file that refuses the command is the file that has to
 * resolve it, and a constant in a third module is a constant one of the two will
 * stop using. The sentence names the FLAG, never a path — the flag's operand is
 * agent-authored text and can itself be the private thing this guard keeps out of
 * a transcript.
 */
export function gitDirRefusal(flag: string): string {
  return `was refused because it names its repository with ${flag}, which this guard does not resolve: that flag names the git admin directory or a bare work tree rather than a checkout this scan can read, and resolving the scan in the session directory instead would read commits this push does not publish. Run the push from the repository itself, or with \`git -C <dir>\``;
}

/**
 * The directory the push's git reads must run in.
 *
 * The answer is the LAST segment whose git takes the push verb, because later
 * commands do not change where that push ran. A caller that needs one particular
 * push out of a two-push chain asks about that push's own segment. When no segment
 * is a push, the answer stays the last segment's directory. A push segment whose
 * git names itself with a refused global answers with the refusal sentence, which
 * is what the hook prints for that command (see the module header for why the scan
 * never treats it as a directory). A non-push segment with the same globals keeps
 * its ordinary directory.
 */
export function pushGitCwd(toolCwdValue: string, command: string): string {
  const dirs = segmentCwds(toolCwdValue, command);
  const lines = publishCommandLines(command, true);
  let lastPush: string | undefined;
  for (let i = 0; i < lines.length; i++) {
    const argv = lines[i] ?? [];
    if (isGitProgramWord(argv[0]) && gitVerbAt(argv)?.verb === PUSH_VERB) {
      lastPush = dirs[i];
    }
  }
  return lastPush ?? dirs[dirs.length - 1] ?? toolCwdValue;
}
/**
 * One directory per simple command of `command`, in order: where that segment's
 * git runs. A chain whose segments disagree is exactly what a single answer
 * cannot represent, so the per-segment list is the primitive; `pushGitCwd`
 * selects its last push, or its last segment when the command has no push.
 */
export function segmentCwds(toolCwdValue: string, command: string, forPublish = false): string[] {
  const dirs: string[] = [];
  // The directory a `cd` established, carried forward as a shell carries it;
  // undefined until the first `cd` of the chain. The publish scan also opts in
  // to `pushd`; push callers leave `forPublish` false to keep their directory.
  let fromCd: string | undefined;
  const directoryStack: string[] = [];
  for (const argv of publishCommandLines(command, true)) {
    const builtin = path.basename(argv[0] ?? "");
    // Each segment begins where the shell begins it: at the tool cwd, unless
    // the shell moved it. A `git -C` from an earlier segment does not come along.
    let dir = fromCd ?? toolCwdValue;
    // Wrapper- and assignment-stripped, the way every publish reader sees the
    // command: `env FOO=1 git -C <wt> push` and `FOO=bar git -C <wt> push` move
    // the git exactly as the bare form does, and a reader that only saw the bare
    // one resolved the scan in the session clone while git ran in the worktree.
    if (isGitProgramWord(argv[0])) {
      // `git -C <dir>` wherever it sits — git's global, and it consumes its
      // operand — plus the `--git-dir`/`--work-tree` pair this guard refuses
      // rather than resolves.
      const walk = walkGitGlobals(argv);
      const verb = gitVerbAt(argv)?.verb;
      const isPush = verb === PUSH_VERB;
      const isCommit = forPublish && verb === "commit";
      // A refused global on a non-push segment must not move the directory used
      // for an earlier push's scan. In particular, a later stash with `-C` and
      // `--git-dir` is not a reason to read a different repository. A commit is
      // the exception: its `-C` still locates the message file even when
      // `--git-dir`/`--work-tree` is present.
      if (walk.dir !== undefined && walk.dir !== "" && (!walk.refused || isPush || isCommit)) {
        dir = path.resolve(dir, walk.dir);
      }
      if (walk.refused && isPush) {
        dir = gitDirRefusal(walk.refusedFlag ?? "--git-dir");
      }
    } else if (forPublish && builtin === "popd" && argv.length === 1 && !isEnvPayloadLine(argv)) {
      // `popd` restores the directory saved by the matching `pushd`.
      const previous = directoryStack.pop();
      if (previous !== undefined) {
        dir = previous;
        fromCd = dir;
      }
    } else if (
      !isEnvPayloadLine(argv) &&
      argv.length >= 2 &&
      (builtin === "cd" || (forPublish && builtin === "pushd"))
    ) {
      // `cd <dir> && …` — a shell prefix that moves the rest of the chain.
      // The publish scan also follows `pushd <dir> && …` for its body reads.
      const endOptions = builtin === "pushd" && argv[1] === "--";
      const target = endOptions ? argv[2] : argv[1];
      if (target !== undefined && target !== "" && (endOptions || !target.startsWith("-"))) {
        if (builtin === "pushd") directoryStack.push(dir);
        dir = path.resolve(dir, target);
        fromCd = dir;
      }
    }
    dirs.push(dir);
  }
  return dirs;
}

/**
 * The directories a named body file may live in: the OS temp dir, the command's
 * own cwd tree, and the git top-level of that directory (the repository, which
 * is where `<repo>/tmp/issue-<N>/` handoff and PR bodies are written).
 */
export function admissibleRoots(cwd: string): string[] {
  const roots: string[] = [];
  for (const dir of [cwd, tmpdir(), gitTopLevel(cwd)]) {
    if (dir === "") continue;
    try {
      roots.push(realpathSync(dir));
    } catch {
      // A root that cannot be resolved is still a root: the check is about the
      // PATH, and refusing to name a directory is not a reason to read files
      // from anywhere.
      roots.push(path.resolve(dir));
    }
  }
  return roots;
}

/**
 * The repository containing `cwd`, or "" when git cannot say. Resolved through
 * argv (never a shell) so a path with spaces or metacharacters stays one
 * argument; any failure is "" and the caller simply has one fewer root.
 */
export function gitTopLevel(cwd: string): string {
  try {
    const out = execFileSync(GIT_PROGRAM, ["rev-parse", "--show-toplevel"], {
      cwd,
      encoding: "utf8",
      timeout: 5_000,
      maxBuffer: 64 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const top = out.trim();
    return top === "" ? "" : top;
  } catch {
    return "";
  }
}

/** Is `target` `root` itself or below it? Compares realpaths, so `..` cannot escape. */
export function within(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}
