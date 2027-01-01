/** Unknown xargs inputs and the command names the deletion reader owns. */

import type { Word } from "./write-fence-bash-lex.ts";
import {
  commandName,
  isRemover,
  removalOperands,
  stripPrefix,
  withoutPlaceholder,
} from "./write-fence-bash-split.ts";
import { isEmbeddedCommand } from "./write-fence-bash-writers.ts";
import { findRemovals } from "./write-fence-deletion-find.ts";
import { gitDeletionWords } from "./write-fence-deletion-git.ts";
import { isInterpreter } from "./write-fence-deletion-interpreter.ts";

export interface UnknownInputCommand {
  name: string;
  args: Word[];
  dir: string;
  pipedIntoRemover: boolean;
  xargs: Word[];
}

/** Is this command one whose words this rule reads at all? */
export function isOwnedDeletionCommand(name: string): boolean {
  return (
    isRemover(name) ||
    name === "find" ||
    name === "git" ||
    isInterpreter(name) ||
    isEmbeddedCommand(name)
  );
}

function xargsAt(words: Word[]): number {
  const firstOwned = words.findIndex((word) => isOwnedDeletionCommand(commandName(word.text)));
  const at = words.findIndex((word) => commandName(word.text) === "xargs");
  return at >= 0 && (firstOwned < 0 || at < firstOwned) ? at : -1;
}

export function hasXargsCommand(words: Word[]): boolean {
  return xargsAt(words) >= 0;
}

export function isGitDeletionCommand(words: Word[]): boolean {
  const stripped = stripPrefix(words).words;
  const first = stripped[0];
  if (first === undefined || commandName(first.text) !== "git") return false;
  return gitDeletionWords(stripped.slice(1), process.cwd(), {}).length > 0;
}

export function hasXargsReplacement(words: Word[]): boolean {
  const at = xargsAt(words);
  return at >= 0 && words.slice(at + 1).some((word) => /^-I/i.test(word.text));
}

export function hasXargsSubstitution(words: Word[]): boolean {
  const stripped = stripPrefix(words).words;
  const ops = removalOperands(stripped.slice(1));
  return withoutPlaceholder(ops, words).length < ops.length;
}

export function hasXargsArgFile(words: Word[]): boolean {
  const at = xargsAt(words);
  if (at < 0) return false;
  return words
    .slice(at + 1)
    .some(
      (word) =>
        word.text === "-a" ||
        word.text === "--arg-file" ||
        word.text.startsWith("--arg-file=") ||
        (word.text.startsWith("-a") && word.text.length > 2),
    );
}

export function unknownDeletionInput(cmd: UnknownInputCommand): boolean {
  if (isRemover(cmd.name)) return true;
  if (cmd.name === "git") return isGitDeletionCommand(cmd.xargs);
  if (cmd.name === "find")
    return findRemovals(cmd.args, cmd.pipedIntoRemover, { dir: cmd.dir, gitEnv: {} }).length > 0;
  return false;
}
