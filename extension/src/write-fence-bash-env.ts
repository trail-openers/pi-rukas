/** GNU env's working-directory option, including its long-option abbreviations. */

import type { Word } from "./write-fence-bash-lex.ts";

/** Whether a word is --chdir or an unambiguous abbreviation such as --chd. */
export function isEnvChdirLongOption(text: string): boolean {
  const name = text.split("=", 1)[0] ?? "";
  return name.startsWith("--") && name.length >= 3 && "--chdir".startsWith(name);
}

/** Consume one env -C/--chdir spelling and return the number of words consumed. */
export function envChdirOption(args: Word[], index: number, chdir: Word[]): number {
  const word = args[index];
  if (word === undefined) return 0;
  const text = word.text;
  if (text === "-C" || isEnvChdirLongOption(text)) {
    if (text.includes("=")) {
      chdir.push({
        text: text.slice(text.indexOf("=") + 1),
        dyn: word.dyn,
        glob: word.glob,
      });
      return 1;
    }
    const dir = args[index + 1];
    if (dir !== undefined) chdir.push(dir);
    return 2;
  }
  if (text.startsWith("-C") && text.length > 2) {
    chdir.push({ text: text.slice(2), dyn: word.dyn, glob: word.glob });
    return 1;
  }
  return 0;
}
