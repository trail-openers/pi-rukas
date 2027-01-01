/** Pipeline and xargs stdin readers for the Claude auth predicate. */

import type { ClaudeAuthVerdict } from "./bash-claude-auth-args.ts";
import { stripAuthPrefix } from "./bash-claude-auth-wrappers.ts";
import type { Word } from "./write-fence-bash-lex.ts";
import {
  attachedPlaceholder,
  commandName,
  isReplaceOption,
  xargsPlaceholders,
} from "./write-fence-bash-split.ts";

export interface InputCommand {
  words: Word[];
  heredocs: string[];
  hereStrings: Word[];
}

export interface InputDeps {
  isDynamic(word: Word): boolean;
  unresolved(): ClaudeAuthVerdict;
  judge(command: string, depth: number): ClaudeAuthVerdict | undefined;
}

function producerWords(producer: InputCommand): { head: string; args: Word[] } {
  const words = stripAuthPrefix(producer.words).words;
  return {
    head: commandName(words[0]?.text ?? ""),
    args: words.slice(1).filter((word) => word.text !== "--" && !word.text.startsWith("-")),
  };
}

/** Literal output a pipeline producer can supply to a shell or xargs. */
export function pipelineLiteralOutput(
  producer: InputCommand,
  deps: InputDeps,
): { text: string } | { verdict: ClaudeAuthVerdict } {
  const { head, args } = producerWords(producer);
  if (head === "echo") {
    return args.some(deps.isDynamic)
      ? { verdict: deps.unresolved() }
      : { text: args.map((word) => word.text).join(" ") };
  }
  if (head === "printf") {
    if (args.some(deps.isDynamic)) return { verdict: deps.unresolved() };
    const format = args[0]?.text ?? "";
    if (format.includes("%")) return { verdict: deps.unresolved() };
    return {
      text: format.replace(/\\n/g, "\n").replace(/\\t/g, "\t").replace(/\\r/g, "\r"),
    };
  }
  if (head === "cat") {
    if (args.length > 0) return { verdict: deps.unresolved() };
    const bodies = [...producer.heredocs, ...producer.hereStrings.map((word) => word.text)];
    return bodies.length === 0 ? { verdict: deps.unresolved() } : { text: bodies.join("\n") };
  }
  return { verdict: deps.unresolved() };
}

/** Judge the literal output a pipeline producer can give a shell consumer. */
export function pipelineVerdict(
  producer: InputCommand,
  depth: number,
  deps: InputDeps,
): ClaudeAuthVerdict | undefined {
  const output = pipelineLiteralOutput(producer, deps);
  if ("verdict" in output) return output.verdict;
  return deps.judge(output.text, depth + 1);
}

/**
 * Judge a shell `-c` body after xargs replaces its input placeholder. Without
 * a replacement option xargs appends input as an argument instead, so the
 * body remains literal and this reader returns no verdict.
 */
export function xargsShellInputVerdict(
  command: InputCommand,
  producer: InputCommand | undefined,
  stripped: readonly Word[],
  option: number,
  depth: number,
  deps: InputDeps,
): ClaudeAuthVerdict | undefined {
  if (commandName(command.words[0]?.text ?? "") !== "xargs") return undefined;
  const args = command.words.slice(1);
  if (!args.some((word) => isReplaceOption(word) || attachedPlaceholder(word) !== undefined)) {
    return undefined;
  }
  const placeholders = xargsPlaceholders(args);
  if (placeholders.length === 0) return undefined;
  const bodyIndex = stripped[option + 1]?.text === "--" ? option + 2 : option + 1;
  const body = stripped[bodyIndex];
  if (body === undefined || !placeholders.some((placeholder) => body.text.includes(placeholder))) {
    return undefined;
  }
  if (producer === undefined) return deps.unresolved();
  const output = pipelineLiteralOutput(producer, deps);
  if ("verdict" in output) return output.verdict;
  let text = body.text;
  for (const placeholder of placeholders) text = text.split(placeholder).join(output.text);
  return deps.judge(text, depth + 1);
}
