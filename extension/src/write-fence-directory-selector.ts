/** Directory selectors on env and sudo wrapper commands. */

import type { Word } from "./write-fence-bash-lex.ts";

export interface DirectorySelector {
  word?: Word;
  consumed: number;
}

/** Read `-C`/`-D` and `--chdir`, including their attached short forms. */
export function directorySelector(
  name: string,
  args: readonly Word[],
  at: number,
): DirectorySelector | undefined {
  const a = args[at]?.text ?? "";
  if (
    (name === "env" && (a === "-C" || a === "--chdir")) ||
    (name === "sudo" && (a === "-D" || a === "--chdir"))
  )
    return { word: args[at + 1], consumed: 2 };
  if (
    (name === "env" && a.startsWith("-C") && a.length > 2) ||
    (name === "sudo" && a.startsWith("-D") && a.length > 2)
  )
    return {
      word: { text: a.slice(2), dyn: args[at]?.dyn ?? false, glob: args[at]?.glob },
      consumed: 1,
    };
  if ((name === "env" || name === "sudo") && a.startsWith("--chdir="))
    return {
      word: { text: a.slice("--chdir=".length), dyn: args[at]?.dyn ?? false },
      consumed: 1,
    };
  return undefined;
}
