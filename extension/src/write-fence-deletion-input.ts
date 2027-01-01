/** Unknown xargs inputs and the command names the deletion reader owns. */

import type { Word } from "./write-fence-bash-lex.ts";
import {
  commandName,
  isRemover,
  removalOperands,
  stripPrefix,
  withoutPlaceholder,
  xargsPlaceholders,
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
  return at >= 0 && words.slice(at + 1).some((word) => /^(?:-I|--replace)/i.test(word.text));
}

export function hasXargsSubstitution(words: Word[]): boolean {
  const stripped = stripPrefix(words).words;
  const ops = removalOperands(stripped.slice(1));
  const placeholders = new Set(xargsPlaceholders(words, true));
  return (
    withoutPlaceholder(ops, words).length < ops.length ||
    ops.some((word) => placeholders.has(word.text))
  );
}

/** Whether xargs will substitute or append an input name to this command. */
export function xargsConsumesInput(words: Word[]): boolean {
  if (!hasXargsCommand(words)) return false;
  const stripped = stripPrefix(words).words;
  const command = stripped[0];
  if (command === undefined) return false;
  const name = commandName(command.text);
  if (
    !isRemover(name) &&
    name !== "git" &&
    name !== "find" &&
    !isEmbeddedCommand(name) &&
    !isInterpreter(name)
  )
    return false;
  // A git clean with no pathspec deletes its selected work tree even when the
  // replacement string does not occur in argv; keep its input tainted as well.
  if (name === "git") return true;
  const placeholders = xargsPlaceholders(words, true);
  if (placeholders.length === 0) return true;
  const args = stripped.slice(1);
  return args.some(
    (word) =>
      placeholders.includes(word.text) ||
      ((isEmbeddedCommand(name) || isInterpreter(name)) &&
        placeholders.some((placeholder) => word.text.includes(placeholder))),
  );
}

/** Literal lines a producer can hand to xargs, or undefined when its output is unknown. */
export function literalProducerInput(
  producer: { name: string; args: Word[] } | undefined,
): Word[] | undefined {
  if (producer === undefined || producer.args.some((word) => word.dyn || word.glob))
    return undefined;
  let values: string[] = [];
  let escapedNewlines = false;
  if (producer.name === "echo") {
    const text = producer.args.map((word) => word.text).join(" ");
    if (/\s/.test(text) || text.includes("\\")) return undefined;
    values = text === "" ? [] : [text];
  } else if (producer.name === "printf") {
    const args = producer.args[0]?.text === "--" ? producer.args.slice(1) : producer.args;
    if (args[0]?.text.startsWith("-")) return undefined;
    const format = args[0]?.text;
    if (format === undefined) return undefined;
    const rest = args.slice(1).map((word) => word.text);
    if (format.includes("%")) {
      // Only the common %s form has a literal, unambiguous path output.
      if (!/^%s(?:\\n)?$/.test(format)) return undefined;
      values = rest;
    } else {
      if (format.replaceAll("\\n", "").includes("\\")) return undefined;
      escapedNewlines = true;
      values = [format];
    }
  } else {
    return undefined;
  }
  const out: Word[] = [];
  for (const value of values) {
    for (const line of escapedNewlines ? value.split(/\\n|\n/) : value.split("\n")) {
      if (line === "") continue;
      if (/\s/.test(line)) return undefined;
      out.push({ text: line, dyn: false, glob: false });
    }
  }
  return out;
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
