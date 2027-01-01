/** Directory selectors on env, sudo, unshare and nsenter wrapper commands. */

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
  const short = name === "env" ? "-C" : name === "sudo" ? "-D" : "-w";
  const long = name === "env" || name === "sudo" ? "--chdir" : "--wd";
  if (
    (name === "env" || name === "sudo" || name === "unshare" || name === "nsenter") &&
    (a === short || a === long)
  )
    return { word: args[at + 1], consumed: 2 };
  if (
    (name === "env" || name === "sudo" || name === "unshare" || name === "nsenter") &&
    a.startsWith(short) &&
    a.length > 2
  )
    return {
      word: { text: a.slice(2), dyn: args[at]?.dyn ?? false, glob: args[at]?.glob },
      consumed: 1,
    };
  if (
    (name === "env" || name === "sudo" || name === "unshare" || name === "nsenter") &&
    a.startsWith(`${long}=`)
  )
    return {
      word: { text: a.slice(long.length + 1), dyn: args[at]?.dyn ?? false },
      consumed: 1,
    };
  return undefined;
}
