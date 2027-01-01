/** Pipeline producers and their literal output for the Claude auth predicate. */

import type { ClaudeAuthVerdict } from "./bash-claude-auth.ts";
import type { Word } from "./write-fence-bash-lex.ts";
import { commandName, stripPrefix } from "./write-fence-bash-split.ts";

export interface PipelineProducer {
  words: Word[];
  heredocs: string[];
  hereStrings: Word[];
}

export interface PipelineDeps {
  isDynamic(word: Word): boolean;
  unresolved(): ClaudeAuthVerdict;
  claudeAuthVerdictOf(command: string, depth: number): ClaudeAuthVerdict | undefined;
}

function pipelineWords(producer: PipelineProducer): { head: string; args: Word[] } {
  const words = stripPrefix([...producer.words]).words;
  return {
    head: commandName(words[0]?.text ?? ""),
    args: words.slice(1).filter((word) => word.text !== "--" && !word.text.startsWith("-")),
  };
}

/** Literal producer text for xargs replacement, or why it cannot be known. */
export function pipelineLiteralOutput(
  producer: PipelineProducer,
  deps: PipelineDeps,
): { text: string } | { verdict: ClaudeAuthVerdict } {
  const { head, args } = pipelineWords(producer);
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
  producer: PipelineProducer,
  depth: number,
  deps: PipelineDeps,
): ClaudeAuthVerdict | undefined {
  const { head, args } = pipelineWords(producer);
  if (head === "echo") {
    if (args.some(deps.isDynamic)) return deps.unresolved();
    return deps.claudeAuthVerdictOf(args.map((word) => word.text).join(" "), depth + 1);
  }
  if (head === "printf") {
    if (args.some(deps.isDynamic)) return deps.unresolved();
    for (const arg of args) {
      const verdict = deps.claudeAuthVerdictOf(arg.text, depth + 1);
      if (verdict !== undefined) return verdict;
    }
    return deps.claudeAuthVerdictOf(args.map((word) => word.text).join(" "), depth + 1);
  }
  if (head === "cat") {
    if (args.length > 0) return deps.unresolved();
    const bodies = [...producer.heredocs, ...producer.hereStrings.map((word) => word.text)];
    if (bodies.length === 0) return deps.unresolved();
    for (const body of bodies) {
      const verdict = deps.claudeAuthVerdictOf(body, depth + 1);
      if (verdict !== undefined) return verdict;
    }
    return undefined;
  }
  return deps.unresolved();
}
