/** Scoped git restore parsing for the destructive-command guard.
 *
 * The older regular expressions in `bash-command-parser.ts` deliberately look
 * for dangerous shapes without understanding argv. This module reads the simple
 * commands those expressions already see, so a single named file can be allowed
 * without accidentally allowing a directory, a path list, or a bare reset.
 */

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { Segment } from "./bash-api-argv.ts";
import { commandSegments } from "./bash-api-segments.ts";
import { simpleCommands } from "./bash-destructive-write.ts";
import { hasGitEnvironmentOverride } from "./bash-git-restore-env.ts";
import {
  GIT_SAFE_GLOBAL_OPTIONS,
  GIT_UNSAFE_PATHSPEC_OPTIONS,
  checkoutForce,
  cleanOptions,
} from "./bash-git-restore-options.ts";
import {
  entryType,
  literalPath,
  resolvesCommit,
  safeSource,
  safeStash,
  scopedRestore,
  singleFile,
} from "./bash-git-restore-paths.ts";
import { INTERPRETERS } from "./child-forge-read-programs.ts";

interface GitCall {
  sub: string;
  args: string[];
  label: string;
  cwd: string;
  unresolved: boolean;
  /** A cd may have failed or been scoped to a subshell; path scope is then unknown. */
  cwdUnresolved: boolean;
  /** A non-dot -C makes relative pathspec scope different from the source probe. */
  directoryRedirect?: boolean;
}

export interface GitRestoreScan {
  /** Every restore in the command is index-only or names exactly one safe file. */
  scopedRestoresOnly: boolean;
  /** A restore that is not index-only or does not name exactly one safe file. */
  unsafeRestore?: string;
  /** A checkout that can restore more than the one named file. */
  unsafeCheckout?: string;
  /** A forced clean that can delete untracked work. */
  unsafeClean?: string;
  /** A bare reset or stash that can shelve or unstage unrelated work. */
  bareResetOrStash?: string;
  /** An indirect shell command that hides a restore-related git invocation. */
  unsafeIndirect?: string;
}

function dynamicPath(word: string): boolean {
  return ["$", "`", "*", "?", "[", "]", "{", "}"].some((ch) => word.includes(ch));
}

/** A whole dynamic code operand, rather than an expansion inside readable prose. */
function dynamicCode(word: string): boolean {
  return dynamicPath(word) && !/\s/.test(word);
}

const RESTORE_WORD = /\b(?:checkout|restore|reset|stash|clean)\b/;

/**
 * `env -C` changes the pathspec base without appearing as `git -C`; xargs can
 * supply a second restore on stdin. Neither can be vouched for by the
 * single-file argv scan, so refuse the whole compound command.
 */
function wrappedRestore(command: string): boolean {
  const commands = simpleCommands(command);
  if (!commands.some((words) => words.some((word) => RESTORE_WORD.test(word)))) return false;
  return commands.some((words) => {
    const program = words[0];
    if (program === "xargs") return words.includes("git");
    if (program !== "env") return false;
    return words.some(
      (word) =>
        word === "-C" ||
        word === "--chdir" ||
        word.startsWith("--chdir=") ||
        (word.startsWith("-C") && word.length > 2),
    );
  });
}

const GIT_OPERAND_OPTIONS = new Set([
  "-C",
  "--work-tree",
  "--git-dir",
  "--namespace",
  "-c",
  "--config-env",
  "--super-prefix",
  "--attr-source",
]);
const RESTORE_SUBCOMMANDS = new Set(["checkout", "restore", "reset", "stash", "clean", "switch"]);

function gitCall(segment: Segment, cwd: string): GitCall | undefined {
  if (segment.program !== "git") return undefined;
  let rest = [...segment.args];
  let directory = cwd;
  let unresolved = segment.unresolved >= 0;
  let treeRedirect = false;
  let configOverride = false;
  let directoryRedirect = false;
  // Skip git's own global options. A path after -C is not the subcommand, and
  // it also changes where a relative restore path is judged.
  while (rest.length > 0) {
    const word = rest[0] ?? "";
    if (GIT_OPERAND_OPTIONS.has(word)) {
      if (word === "--work-tree" || word === "--git-dir" || word === "--namespace")
        treeRedirect = true;
      if (word === "-c" || word === "--config-env") configOverride = true;
      if (word === "--super-prefix" || word === "--attr-source") unresolved = true;
      const next = rest[1];
      if (next === undefined) unresolved = true;
      else {
        if (word === "-C" || word === "--work-tree") directory = resolve(directory, next);
        if (word === "-C" && next !== ".") directoryRedirect = true;
        unresolved ||= dynamicPath(next);
      }
      rest = rest.slice(2);
      continue;
    }
    if (
      word.startsWith("--config-env=") ||
      word.startsWith("--super-prefix=") ||
      word.startsWith("--attr-source=")
    ) {
      if (word.startsWith("--config-env=")) configOverride = true;
      if (word.startsWith("--super-prefix=") || word.startsWith("--attr-source="))
        unresolved = true;
      unresolved ||= dynamicPath(word.slice(word.indexOf("=") + 1));
      rest = rest.slice(1);
      continue;
    }
    if (word.startsWith("-C") && word.length > 2) {
      const next = word.slice(2);
      directory = resolve(directory, next);
      if (next !== ".") directoryRedirect = true;
      unresolved ||= dynamicPath(next);
      rest = rest.slice(1);
      continue;
    }
    if (word.startsWith("--work-tree=")) {
      treeRedirect = true;
      const next = word.slice("--work-tree=".length);
      directory = resolve(directory, next);
      unresolved ||= dynamicPath(next);
      rest = rest.slice(1);
      continue;
    }
    if (word.startsWith("--git-dir=")) {
      treeRedirect = true;
      unresolved ||= dynamicPath(word.slice("--git-dir=".length));
      rest = rest.slice(1);
      continue;
    }
    if (GIT_SAFE_GLOBAL_OPTIONS.has(word)) {
      rest = rest.slice(1);
      continue;
    }
    if (GIT_UNSAFE_PATHSPEC_OPTIONS.has(word)) unresolved = true;
    if (word.startsWith("-")) {
      // An unknown global option may consume the next word. Do not mistake that
      // operand for the subcommand and vouch for a restore hidden behind it.
      unresolved = true;
      rest = rest.slice(1);
      continue;
    }
    break;
  }
  const sub = rest[0];
  if (sub === undefined) return undefined;
  if (dynamicPath(sub)) unresolved = true;
  // Git config can redirect the worktree or index just as --work-tree can.
  if (configOverride && RESTORE_SUBCOMMANDS.has(sub)) unresolved = true;
  // A dynamic option can change the operation after parsing: --soft $MODE
  // may become --hard, and clean $FLAGS may become clean -fd. Do not vouch
  // for a restore-related call while any of its arguments is unreadable.
  if (RESTORE_SUBCOMMANDS.has(sub) && rest.slice(1).some(dynamicPath)) unresolved = true;
  // The source repository and the destination work tree can differ when these
  // options are present. Do not validate a restore against one tree and then
  // apply it to another; read-only commands do not need this refusal.
  if (treeRedirect && RESTORE_SUBCOMMANDS.has(sub)) unresolved = true;
  return {
    sub: dynamicPath(sub) ? "indirect" : sub,
    args: rest.slice(1),
    label: ["git", ...segment.args].join(" "),
    cwd: directory,
    unresolved,
    cwdUnresolved: false,
    directoryRedirect,
  };
}

function callsFromCommand(command: string, cwd = process.cwd()): GitCall[] {
  const calls: GitCall[] = [];
  let directory = cwd;
  let directoryUnresolved = false;
  for (const segment of commandSegments(command, (word) => word)) {
    if (segment.program === "cd") {
      const separator = segment.args.indexOf("--");
      const target =
        separator >= 0
          ? segment.args[separator + 1]
          : segment.args.find((word) => word === "-" || !word.startsWith("-"));
      // A cd is not known to have succeeded, and a subshell cd does not
      // establish the directory of the next outer command. Fail closed for
      // path-sensitive git operations instead of judging the wrong tree.
      directoryUnresolved = true;
      directory =
        target === undefined
          ? (process.env.HOME ?? directory)
          : target === "-"
            ? (process.env.OLDPWD ?? directory)
            : resolve(directory, target);
      continue;
    }
    if (
      dynamicPath(segment.program) &&
      segment.args.some(
        (word) =>
          ["checkout", "restore", "reset", "stash", "clean"].includes(word) ||
          word === "--" ||
          dynamicCode(word),
      )
    ) {
      calls.push({
        sub: "indirect",
        args: segment.args,
        label: `${segment.program} ${segment.args.join(" ")}`,
        cwd: directory,
        unresolved: true,
        cwdUnresolved: directoryUnresolved,
      });
      continue;
    }
    // These programs can execute another command line. Do not let a quoted or
    // nested git restore disappear behind the outer program name.
    const legacyIndirect = ["eval", "find", "xargs", "watch", "parallel"].includes(segment.program);
    const interpreterText = segment.args.join(" ");
    const interpreterName = segment.program.toLowerCase();
    const shellInterpreter = ["sh", "bash", "zsh", "dash"].includes(interpreterName);
    const interpreterRestore =
      !shellInterpreter &&
      INTERPRETERS.has(interpreterName) &&
      /\bgit\b[\s\S]*\b(?:checkout|restore|reset|stash|clean)\b/.test(interpreterText);
    const dynamicInterpreter =
      INTERPRETERS.has(segment.program.toLowerCase()) && segment.args.some(dynamicCode);
    if (
      (legacyIndirect &&
        (segment.args.some(dynamicCode) ||
          /\bgit\b.*\b(?:checkout|restore|reset|stash|clean)\b/.test(interpreterText))) ||
      dynamicInterpreter ||
      interpreterRestore
    ) {
      calls.push({
        sub: "indirect",
        args: segment.args,
        label: `${segment.program} ${segment.args.join(" ")}`,
        cwd: directory,
        unresolved: true,
        cwdUnresolved: directoryUnresolved,
      });
      continue;
    }
    const call = gitCall(segment, directory);
    if (call !== undefined) {
      call.cwdUnresolved = directoryUnresolved;
      calls.push(call);
    }
  }
  return calls;
}

/** Scan every simple command once for all restore-related refusal decisions. */
export function scanGitRestore(command: string, cwd = process.cwd()): GitRestoreScan {
  const calls = callsFromCommand(command, cwd);
  const restores = calls.filter((call) => call.sub === "restore");
  const invalidRestore = restores.find(
    (call) =>
      call.unresolved ||
      call.cwdUnresolved ||
      call.directoryRedirect === true ||
      !scopedRestore(call.args, call.cwd),
  );
  let unsafeRestore =
    invalidRestore?.label ?? (restores.length > 1 ? (restores[1]?.label ?? undefined) : undefined);
  let checkoutPathCount = 0;
  let unsafeCheckout: string | undefined;
  let unsafeClean: string | undefined;
  let bareResetOrStash: string | undefined;
  // commandSegments deliberately unwraps substitutions as separate commands. If a
  // restore-related git call is present anywhere, an unread substitution in the
  // same command is not safe to vouch for; this also covers nested `sh -c`.
  const restoreRelated = calls.some((call) => RESTORE_SUBCOMMANDS.has(call.sub));
  let unsafeIndirect =
    wrappedRestore(command) ||
    (hasGitEnvironmentOverride(command) && restoreRelated) ||
    (/\$\(|`/.test(command) && restoreRelated)
      ? command
      : undefined;
  for (const call of calls) {
    if (call.sub === "indirect" || (call.unresolved && !RESTORE_SUBCOMMANDS.has(call.sub))) {
      unsafeIndirect ??= call.label;
      continue;
    }
    if (call.sub === "checkout") {
      const args = call.args;
      const separator = args.indexOf("--");
      const force = checkoutForce(args);
      if (separator < 0) {
        const branchCreation = args.some(
          (word) => word === "-b" || word === "-B" || word === "--orphan",
        );
        const operands = args.filter((word) => !word.startsWith("-"));
        const branchSwitch =
          !branchCreation && operands.length === 1 && resolvesCommit(operands[0] ?? "", call.cwd);
        const pathspec = args.some((word) => word.startsWith("--pathspec"));
        // Without `--`, git still accepts path arguments. A branch switch has
        // one non-option operand; a tree-ish plus a path, a path list, or an
        // operand naming an index blob/tree is a restore, not a branch switch.
        // A missing -C target cannot discard work; an existing one still fails
        // closed when neither the branch nor the path probe is conclusive.
        if (
          call.unresolved ||
          call.cwdUnresolved ||
          (call.directoryRedirect === true &&
            !branchCreation &&
            !branchSwitch &&
            existsSync(call.cwd)) ||
          force ||
          pathspec ||
          args.includes(".") ||
          (!branchCreation &&
            (operands.length > 1 ||
              operands.some((word) => {
                if (!literalPath(word)) return true;
                const type = entryType(word, call.cwd);
                return (type === "blob" || type === "tree") && !resolvesCommit(word, call.cwd);
              })))
        )
          unsafeCheckout ??= call.label;
        continue;
      }
      checkoutPathCount++;
      const before = args.slice(0, separator);
      const paths = args.slice(separator + 1);
      const sources = before.filter((word) => !word.startsWith("-"));
      const hasSource = sources.length === 1 && safeSource(sources[0] ?? "");
      const safeOptions = before
        .filter((word) => word.startsWith("-"))
        .every((word) => word === "-q" || word === "--quiet");
      const branchCreation = before.some(
        (word) => word === "-b" || word === "-B" || word === "--orphan",
      );
      if (
        call.unresolved ||
        call.cwdUnresolved ||
        call.directoryRedirect === true ||
        force ||
        branchCreation ||
        !safeOptions ||
        checkoutPathCount > 1 ||
        !hasSource ||
        paths.length !== 1 ||
        !singleFile(paths[0] ?? "", call.cwd, sources[0])
      )
        unsafeCheckout ??= call.label;
    } else if (call.sub === "reset") {
      // A soft reset leaves the index and working tree alone. Every other
      // reset form can move the index or the tree and is not a mutant restore.
      const optionEnd = call.args.indexOf("--");
      const options = optionEnd < 0 ? call.args : call.args.slice(0, optionEnd);
      const modes = options.filter((word) =>
        ["--soft", "--hard", "--merge", "--keep", "--mixed"].includes(word),
      );
      if (call.unresolved || call.cwdUnresolved || modes.length !== 1 || modes[0] !== "--soft")
        bareResetOrStash ??= call.label;
    } else if (call.sub === "stash") {
      if (call.unresolved || call.cwdUnresolved || !safeStash(call.args))
        bareResetOrStash ??= call.label;
    } else if (call.sub === "clean") {
      const { force, dryRun, help } = cleanOptions(call.args);
      // Without -f, clean still deletes when clean.requireForce=false. Only a
      // dry run (or help) is safe without proving that configuration.
      if (call.unresolved || call.cwdUnresolved || force || (!dryRun && !help))
        unsafeClean ??= call.label;
    } else if (call.sub === "switch") {
      // Unlike a branch checkout, these switch forms explicitly discard local
      // modifications instead of letting git refuse to clobber them.
      if (
        call.unresolved ||
        call.cwdUnresolved ||
        call.args.includes("--discard-changes") ||
        checkoutForce(call.args)
      )
        unsafeCheckout ??= call.label;
    }
  }
  // A compound command is still one restore operation budget: one checkout
  // plus one restore must not silently become a two-file restore.
  const restoreOperations = calls.filter(
    (call) => call.sub === "restore" || (call.sub === "checkout" && call.args.includes("--")),
  );
  if (restoreOperations.length > 1) unsafeRestore ??= restoreOperations[1]?.label;

  return {
    scopedRestoresOnly:
      restores.length === 1 &&
      restores.every(
        (call) =>
          !call.unresolved &&
          !call.cwdUnresolved &&
          call.directoryRedirect !== true &&
          scopedRestore(call.args, call.cwd),
      ),
    ...(unsafeRestore === undefined ? {} : { unsafeRestore }),
    ...(unsafeCheckout === undefined ? {} : { unsafeCheckout }),
    ...(unsafeClean === undefined ? {} : { unsafeClean }),
    ...(bareResetOrStash === undefined ? {} : { bareResetOrStash }),
    ...(unsafeIndirect === undefined ? {} : { unsafeIndirect }),
  };
}
