/** Directory selection for deletion commands, including env's split-string bodies. */

import path from "node:path";
import { type Word, lex } from "./write-fence-bash-lex.ts";
import { commandName, isWrapper, stripPrefix } from "./write-fence-bash-split.ts";
import { DYNAMIC_TARGET_REASON, UNREADABLE_REASON } from "./write-fence-deletion-tokens.ts";
import { expandHome, safeResolve } from "./write-fence-path.ts";

const CHROOT_REASON = "it runs through chroot, whose filesystem root cannot be judged";

/** Expand `env -S`, including when env sits behind another wrapper. */
export function expandEnvSplit(words: Word[]): Word[] {
  // `env -S` is one shell word until env splits it. It can be behind another
  // wrapper (`nice env -S …`), so find env in a wrapper chain rather than only
  // accepting it as the first word.
  const first = words[0];
  if (first === undefined) return words;
  const firstName = commandName(first.text);
  if (firstName !== "env" && !isWrapper(firstName)) return words;
  const envAt = words.findIndex((word) => commandName(word.text) === "env");
  if (envAt < 0) return words;
  const expanded: Word[] = words.slice(0, envAt + 1);
  let split = false;
  for (let k = envAt + 1; k < words.length; k++) {
    const word = words[k] as Word;
    const attached = word.text.startsWith("--split-string=")
      ? word.text.slice("--split-string=".length)
      : word.text.startsWith("-S") && word.text.length > 2
        ? word.text.slice(2)
        : undefined;
    if (split || attached !== undefined) {
      const parsed = lex(attached ?? word.text);
      if (!parsed || parsed.toks.some((tok) => tok.kind !== "word")) {
        return [{ text: "rm", dyn: false, refusal: UNREADABLE_REASON }];
      }
      expanded.push(
        ...parsed.toks.flatMap((tok) =>
          tok.kind === "word"
            ? [{ ...tok.word, dyn: tok.word.dyn || word.dyn, envSplit: true }]
            : [],
        ),
      );
      split = false;
      continue;
    }
    expanded.push(word);
    if (word.text === "-S" || word.text === "--split-string") split = true;
  }
  return expanded;
}

/** Apply directory selectors on a simple command before reading its operands. */
export function commandDirectory(raw: Word[], base: string): { dir: string; error?: string } {
  const expanded = expandEnvSplit(raw);
  const stripped = stripPrefix(expanded);
  const first = stripped.words[0];
  const firstIndex = first === undefined ? expanded.length : expanded.indexOf(first);
  if (expanded.slice(0, firstIndex).some((word) => commandName(word.text) === "chroot"))
    return { dir: base, error: CHROOT_REASON };
  let dir = base;
  for (const chdir of stripped.chdir) {
    if (chdir.dyn || chdir.glob) return { dir, error: DYNAMIC_TARGET_REASON };
    const expanded = expandHome(chdir.text);
    const absolute = path.isAbsolute(expanded) ? expanded : `${dir}${path.sep}${expanded}`;
    const resolved = safeResolve(absolute);
    if (resolved === undefined) return { dir, error: UNREADABLE_REASON };
    dir = resolved;
  }
  return { dir };
}
