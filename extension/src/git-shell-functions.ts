/** Shell function definitions run at their call site, not at their definition. */

import type { Lexed, Tok, Word } from "./write-fence-bash-lex.ts";

export type FunctionLibrary = Map<string, Lexed>;

export interface ExtractedFunctions {
  lexed: Lexed;
  functions: FunctionLibrary;
  /** Definitions take effect at their token position, not when the file is lexed. */
  definitions: Array<{ token: number; name: string; body: Lexed }>;
  unreadable: boolean;
}

interface Definition {
  name: string;
  end: number;
  bodyStart: number;
  bodyEnd: number;
}

const COMMAND_KEYWORDS = new Set([
  "if",
  "then",
  "else",
  "elif",
  "do",
  "while",
  "until",
  "for",
  "select",
  "case",
  "{",
  "!",
  "time",
  "coproc",
]);

function commandBoundary(tokens: Tok[], index: number): boolean {
  if (index === 0) return true;
  const previous = tokens[index - 1];
  if (previous?.kind === "word" && COMMAND_KEYWORDS.has(previous.word.text)) return true;
  return (
    previous?.kind === "op" && [";", "&&", "||", "|", "&", "(", ")", "\n"].includes(previous.text)
  );
}

function definitionAt(tokens: Tok[], start: number): Definition | "unreadable" | undefined {
  if (!commandBoundary(tokens, start)) return undefined;
  const keyword = tokens[start];
  const functionForm = keyword?.kind === "word" && keyword.word.text === "function";
  const nameIndex = start + (functionForm ? 1 : 0);
  const name = tokens[nameIndex];
  if (name?.kind !== "word" || name.word.dyn || name.word.glob || name.word.text === "") {
    return functionForm ? "unreadable" : undefined;
  }
  const open = tokens[nameIndex + 1];
  const close = tokens[nameIndex + 2];
  const openText = open?.kind === "op" ? open.text : undefined;
  if (!functionForm && openText !== "(") return undefined;
  let braceIndex: number;
  if (functionForm && open?.kind === "word" && open.word.text === "{") {
    braceIndex = nameIndex + 1;
  } else if (
    open?.kind === "op" &&
    open.text === "(" &&
    close?.kind === "op" &&
    close.text === ")"
  ) {
    braceIndex = nameIndex + 3;
  } else {
    return "unreadable";
  }
  const brace = tokens[braceIndex];
  if (brace?.kind !== "word" || brace.word.text !== "{") return "unreadable";
  let depth = 1;
  for (let index = braceIndex + 1; index < tokens.length; index++) {
    const token = tokens[index];
    if (token?.kind !== "word") continue;
    if (token.word.text === "{") depth++;
    if (token.word.text !== "}") continue;
    depth--;
    if (depth === 0)
      return {
        name: name.word.text,
        end: index,
        bodyStart: braceIndex + 1,
        bodyEnd: index,
      };
  }
  return "unreadable";
}

function remapLexed(source: Lexed, tokens: Tok[], oldIndices: number[]): Lexed {
  const oldToNew = new Map(oldIndices.map((old, index) => [old, index]));
  const remap = (
    values: string[] | undefined,
    indices: number[] | undefined,
  ): { values: string[]; tokens: number[] } => {
    const mappedValues: string[] = [];
    const mappedIndices: number[] = [];
    values?.forEach((value, index) => {
      const old = indices?.[index];
      const mapped = old === undefined ? undefined : oldToNew.get(old);
      if (mapped !== undefined) {
        mappedValues.push(value);
        mappedIndices.push(mapped);
      }
    });
    return { values: mappedValues, tokens: mappedIndices };
  };
  const subs = remap(source.subs, source.subTokens);
  const bodies = remap(source.bodies, source.bodyTokens);
  return {
    toks: tokens,
    subs: subs.values,
    subTokens: subs.tokens,
    bodies: bodies.values,
    bodyTokens: bodies.tokens,
  };
}

function indices(start: number, end: number): number[] {
  return Array.from({ length: end - start }, (_, index) => start + index);
}

/** Replace definitions with a no-op and retain their bodies for call-site scanning. */
export function extractShellFunctions(
  source: Lexed,
  inherited: FunctionLibrary = new Map(),
): ExtractedFunctions {
  // Definitions made while scanning a function body must remain visible to
  // later calls in the same shell. Nested child shells receive a copy from the
  // scanner instead of sharing this map.
  const functions = inherited;
  const definitions: ExtractedFunctions["definitions"] = [];
  const tokens: Tok[] = [];
  const oldIndices: number[] = [];
  for (let index = 0; index < source.toks.length; ) {
    const definition = definitionAt(source.toks, index);
    if (definition === "unreadable")
      return { lexed: source, functions, definitions: [], unreadable: true };
    if (definition === undefined) {
      const token = source.toks[index];
      if (token !== undefined) tokens.push(token);
      oldIndices.push(index);
      index++;
      continue;
    }
    const noop: Word = { text: ":", dyn: false };
    const token = tokens.length;
    tokens.push({ kind: "word", word: noop });
    oldIndices.push(index);
    definitions.push({
      token,
      name: definition.name,
      body: remapLexed(
        source,
        source.toks.slice(definition.bodyStart, definition.bodyEnd),
        indices(definition.bodyStart, definition.bodyEnd),
      ),
    });
    index = definition.end + 1;
  }
  return {
    lexed: remapLexed(source, tokens, oldIndices),
    functions,
    definitions,
    unreadable: false,
  };
}
