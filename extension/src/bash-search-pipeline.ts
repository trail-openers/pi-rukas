/** Pipeline input tracking for xargs searches. */

import path from "node:path";
import type { SearchRead } from "./bash-search.ts";
import type { Word } from "./write-fence-bash-lex.ts";
import { operands } from "./write-fence-bash-split.ts";

export interface PipelineInput {
  roots: Word[];
  unknown: boolean;
}

export interface PipelineStep {
  name: string;
  args: Word[];
  dir: string | undefined;
  read?: SearchRead;
}

function absoluteRoots(words: Word[], dir: string | undefined): Word[] {
  return words.map((word) => {
    if (word.dyn || word.glob || word.brace || dir === undefined) return { ...word, dyn: true };
    if (path.isAbsolute(word.text)) return { ...word };
    const absolute = dir.endsWith(path.sep) ? dir + word.text : `${dir}${path.sep}${word.text}`;
    return { ...word, text: absolute };
  });
}

export function emptyPipeline(): PipelineInput {
  return { roots: [], unknown: false };
}

/** Replace or preserve the paths a pipeline can append through xargs. */
export function updatePipeline(input: PipelineInput, step: PipelineStep): void {
  if (step.name === "find") {
    const find = step.read?.calls.find((call) => call.name === "find");
    const roots = find?.roots.length ? find.roots : [{ text: ".", dyn: false }];
    input.roots = absoluteRoots(roots, step.dir);
    input.unknown = false;
    return;
  }
  if (step.name === "cat" && step.args.length === 0) return;
  if (step.name === "echo") {
    input.roots = absoluteRoots(operands(step.args), step.dir);
    input.unknown = false;
    return;
  }
  input.roots = [];
  input.unknown = true;
}
