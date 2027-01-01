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
 * does with them. `cd` is the deliberate exception: it is the shell moving the
 * rest of the chain, so a `cd` carries forward until a later `cd` replaces it.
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
import { simpleCommands } from "./bash-destructive-write.ts";
import { publishArgv, publishCommandLinesBySegment } from "./public-hygiene-command.ts";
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
 * The tool call's own working directory, falling back to this process's.
 *
 * A `--body-file` is relative to the directory the command runs in, which for
 * a /work developer is its detached worktree and not the repo root
 * (`lensWorktree()`). Pi's tool_call context does not carry a
 * cwd, so the best available answer is this process's directory — the child's
 * own cwd, which is the worktree for a child — and the admissible-root rule
 * below is what makes a wrong guess refuse rather than publish.
 */
export function toolCwd(_ctx: unknown): string {
  const maybeCtx = _ctx as { cwd?: unknown } | undefined;
  const fromCtx = typeof maybeCtx?.cwd === "string" ? maybeCtx.cwd : undefined;
  return fromCtx && fromCtx !== "" ? fromCtx : process.cwd();
}

/**
 * The directory the push's git reads must run in.
 *
 * The answer is the LAST segment whose git takes the push verb. If no segment
 * is read as a push, the answer stays the last segment's directory. A segment
 * whose git takes the push verb and names itself with a refused global answers
 * with the refusal sentence, which is what the hook prints for that command
 * (see the module header for why the scan never treats it as a directory). A
 * non-push segment with the same globals keeps its ordinary directory.
 */
export function pushGitCwd(toolCwdValue: string, command: string): string {
  const entries = segmentCwdEntries(toolCwdValue, command);
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry?.isPush) return entry.dir;
  }
  return entries[entries.length - 1]?.dir ?? toolCwdValue;
}

/**
 * One directory per simple command of `command`, in order: where that segment's
 * git runs. A chain whose segments disagree is exactly what a single answer
 * cannot represent, so the per-segment list is the primitive. `pushGitCwd`
 * selects the last push entry, or the last entry when no push is present.
 */
export function segmentCwds(toolCwdValue: string, command: string): string[] {
  return segmentCwdEntries(toolCwdValue, command).map((entry) => entry.dir);
}

/** One stripped command line and the shell directory it starts in. */
export interface CommandCwdLine {
  argv: string[];
  cwd: string;
}

/**
 * The command lines in execution order, with `cd` carried forward. Unlike
 * `segmentCwds`, this keeps the shell directory before a git `-C`, so callers
 * can apply that global to the command that actually carries it.
 */
export function commandCwdLines(toolCwdValue: string, command: string): CommandCwdLine[] {
  const lines: CommandCwdLine[] = [];
  let fromCd: string | undefined;
  for (const group of publishCommandLinesBySegment(command)) {
    for (const argv of group) {
      const cwd = fromCd ?? toolCwdValue;
      lines.push({ argv, cwd });
      if (argv.length >= 2 && path.basename(argv[0] ?? "") === "cd") {
        const target = argv[1] ?? "";
        if (target !== "" && !target.startsWith("-")) fromCd = path.resolve(cwd, target);
      }
    }
  }
  return lines;
}

interface SegmentCwdEntry {
  dir: string;
  isPush: boolean;
}

/** The per-segment walk shared by the directory list and the push answer. */
function segmentCwdEntries(toolCwdValue: string, command: string): SegmentCwdEntry[] {
  const entries: SegmentCwdEntry[] = [];
  // The directory a `cd` established, carried forward as a shell carries it;
  // undefined until the first `cd` of the chain.
  let fromCd: string | undefined;
  for (const argv0 of simpleCommands(command)) {
    // Each segment begins where the shell begins it: at the tool cwd, unless a
    // `cd` moved it. A `git -C` from an earlier segment does not come along.
    let dir = fromCd ?? toolCwdValue;
    // Wrapper- and assignment-stripped, the way every publish reader sees the
    // command: `env FOO=1 git -C <wt> push` and `FOO=bar git -C <wt> push` move
    // the git exactly as the bare form does, and a reader that only saw the bare
    // one resolved the scan in the session clone while git ran in the worktree.
    const argv = publishArgv(argv0);
    const isGit = isGitProgramWord(argv[0]);
    const isPush = isGit && gitVerbAt(argv)?.verb === PUSH_VERB;
    if (isGit) {
      // `git -C <dir>` wherever it sits — git's global, and it consumes its
      // operand — plus the `--git-dir`/`--work-tree` pair this guard refuses
      // rather than resolves.
      const walk = walkGitGlobals(argv);
      // A refused global on a non-push segment must not move the directory used
      // for an earlier push's scan. In particular, a later stash with `-C` and
      // `--git-dir` is not a reason to read a different repository.
      if (walk.dir !== undefined && walk.dir !== "" && (!walk.refused || isPush)) {
        dir = path.resolve(dir, walk.dir);
      }
      if (walk.refused && isPush) {
        dir = gitDirRefusal(walk.refusedFlag ?? "--git-dir");
      }
    } else if (argv.length >= 2 && path.basename(argv[0] ?? "") === "cd") {
      // `cd <dir> && …` — a shell prefix that moves the rest of the chain.
      const target = argv[1] ?? "";
      if (target !== "" && !target.startsWith("-")) {
        dir = path.resolve(dir, target);
        fromCd = dir;
      }
    }
    entries.push({ dir, isPush });
  }
  return entries;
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
