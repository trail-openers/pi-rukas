/** Shell function definitions are commands whose bodies run at the call site, not at definition. */

import type { Lexed, Tok } from "./write-fence-bash-lex.ts";

export type FunctionLibrary = Map<string, Lexed>;

export interface ExtractedFunctions {
  lexed: Lexed;
  functions: FunctionLibrary;
  unreadable: boolean;
}

interface Definition {
  name: string;
  end: number;
  bodyStart: number;
  bodyEnd: number;
}

function commandBoundary(tokens: Tok[], index: number): boolean {
  if (index === 0) return true;
  const previous = tokens[index - 1];
  return (
    previous?.kind === "op" && [";", "&&", "||", "|", "&", "(", ")", "\n"].includes(previous.text)
  );
}

/** Recognise `name() { … }` and `function name { … }` at a command boundary. */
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
    return functionForm ? "unreadable" : undefined;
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
    if (depth === 0) {
      return { name: name.word.text, end: index, bodyStart: braceIndex + 1, bodyEnd: index };
    }
  }
  return "unreadable";
}

function remapLexed(source: Lexed, tokens: Tok[], oldIndices: number[]): Lexed {
  const oldToNew = new Map(oldIndices.map((old, index) => [old, index]));
  const subs: string[] = [];
  const subTokens: number[] = [];
  source.subs.forEach((body, index) => {
    const old = source.subTokens?.[index];
    const mapped = old === undefined ? undefined : oldToNew.get(old);
    if (mapped !== undefined) {
      subs.push(body);
      subTokens.push(mapped);
    }
  });
  const bodies: string[] = [];
  const bodyTokens: number[] = [];
  source.bodies.forEach((body, index) => {
    const old = source.bodyTokens?.[index];
    const mapped = old === undefined ? undefined : oldToNew.get(old);
    if (mapped !== undefined) {
      bodies.push(body);
      bodyTokens.push(mapped);
    }
  });
  return { toks: tokens, subs, subTokens, bodies, bodyTokens };
}

function indices(start: number, end: number): number[] {
  return Array.from({ length: end - start }, (_, index) => start + index);
}

/** Replace definitions with a no-op and retain their bodies for call-site scanning. */
export function extractShellFunctions(
  source: Lexed,
  inherited: FunctionLibrary = new Map(),
): ExtractedFunctions {
  const functions = new Map(inherited);
  const tokens: Tok[] = [];
  const oldIndices: number[] = [];
  for (let index = 0; index < source.toks.length; ) {
    const definition = definitionAt(source.toks, index);
    if (definition === "unreadable") return { lexed: source, functions, unreadable: true };
    if (definition === undefined) {
      const token = source.toks[index];
      if (token !== undefined) tokens.push(token);
      oldIndices.push(index);
      index++;
      continue;
    }
    tokens.push({ kind: "word", word: { text: ":", dyn: false } });
    oldIndices.push(index);
    functions.set(
      definition.name,
      remapLexed(
        source,
        source.toks.slice(definition.bodyStart, definition.bodyEnd),
        indices(definition.bodyStart, definition.bodyEnd),
      ),
    );
    index = definition.end + 1;
  }
  return { lexed: remapLexed(source, tokens, oldIndices), functions, unreadable: false };
}
