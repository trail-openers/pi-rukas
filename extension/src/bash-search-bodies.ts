/** Nested shell-body and wrapper helpers for bash-search.ts. */

import type { Word } from "./write-fence-bash-lex.ts";
import { commandName } from "./write-fence-bash-split.ts";

/** Quote one already-lexed word when joining it into a nested command body. */
function quoteWord(word: string): string {
  return `'${word.replace(/'/g, "'\\''")}'`;
}

/** Words before and including the command that owns a nested body. */
export function commandPrefix(rawWords: Word[], stripped: Word[]): Word[] {
  const command = stripped[0];
  if (command === undefined) return rawWords;
  const index = rawWords.indexOf(command);
  return index < 0 ? rawWords : rawWords.slice(0, index + 1);
}

/** Wrapper words before an env -S payload; the payload is read by the nested reader. */
export function envSplitPrefix(words: Word[]): Word[] {
  const index = words.findIndex((word) => /^(?:-S|--split-string=?)/.test(word.text));
  return index < 0 ? words : words.slice(0, index + 1);
}

/** The command string in env -S, null when its body cannot be judged. */
export function envSplit(words: Word[]): string | null | undefined {
  const envIndex = words.findIndex((word) => commandName(word.text) === "env");
  if (envIndex < 0) return undefined;
  for (let i = envIndex + 1; i < words.length; i++) {
    const word = words[i];
    if (word === undefined) continue;
    const match = /^(?:-S|--split-string=?)(.*)$/.exec(word.text);
    if (match !== null) {
      const inline = match[1] ?? "";
      const payload = inline === "" ? words[i + 1] : { ...word, text: inline };
      if (payload === undefined || payload.dyn) return null;
      const tail = inline === "" ? words.slice(i + 2) : words.slice(i + 1);
      if (tail.some((tailWord) => tailWord.dyn)) return null;
      return [payload.text, ...tail.map((tailWord) => quoteWord(tailWord.text))].join(" ");
    }
    if (
      word.text === "--" ||
      (!word.text.startsWith("-") && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word.text))
    ) {
      return undefined;
    }
    if (["-u", "--unset", "-C", "--chdir"].includes(word.text)) i++;
  }
  return undefined;
}

/** The literal body of a shell/eval/script command, null when it is dynamic. */
export function shellBody(name: string, args: Word[]): string | null | undefined {
  if (name === "eval") {
    return args.some((word) => word.dyn) ? null : args.map((word) => word.text).join(" ");
  }
  const index = args.findIndex((word) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(word.text));
  const body = index < 0 ? undefined : args[index + 1];
  if (body?.dyn) return null;
  return body?.text;
}
