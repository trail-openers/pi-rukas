/** Working directories for the simple commands in one deletion command line. */

import path from "node:path";
import { type Word, lex } from "./write-fence-bash-lex.ts";
import { commandName, operands, simpleCommands, stripPrefix } from "./write-fence-bash-split.ts";
import { safeResolve } from "./write-fence-path.ts";

interface Scope {
  here: string;
  base: string;
  piped: boolean;
}

function resolveDir(base: string, word: Word): string {
  const absolute = path.isAbsolute(word.text)
    ? path.resolve(word.text)
    : path.resolve(base, word.text);
  return safeResolve(absolute) ?? absolute;
}

/** Let the shared wrapper strip see an attached env `-C DIR` as its two-word form. */
function attachedEnvChdir(words: readonly Word[]): Word[] {
  const out = [...words];
  for (let i = 0; i + 1 < out.length; i++) {
    if (commandName(out[i]?.text ?? "") !== "env") continue;
    const option = out[i + 1];
    if (option === undefined || !option.text.startsWith("-C") || option.text.length <= 2) continue;
    out.splice(i + 1, 1, { ...option, text: "-C" }, { ...option, text: option.text.slice(2) });
  }
  return out;
}

/**
 * The directory of each non-empty simple command, in segment order.
 *
 * `env -C` changes only the command it execs; `cd` and `pushd` change the
 * directory of later commands. Keeping those two cases separate is essential:
 * a foreign `env -C other git worktree remove .` is judged in `other`, while
 * the next command after it returns to the caller's directory.
 */
export function commandDirectories(command: string, cwd: string): string[] {
  const lexed = lex(command);
  if (!lexed) return [cwd];
  const out: string[] = [];
  const scopes: Scope[] = [];
  let here = cwd;
  let base = here;
  let piped = false;
  for (const step of simpleCommands(lexed.toks)) {
    if (step.kind === "sep") {
      if (step.text === "(") {
        scopes.push({ here, base, piped });
        base = here;
        piped = false;
      } else if (step.text === ")") {
        const saved = scopes.pop();
        if (saved !== undefined) ({ here, base, piped } = saved);
      } else if (step.text === "|" || step.text === "|&") {
        here = base;
        piped = true;
      } else {
        if (piped || step.text === "&") here = base;
        base = here;
        piped = false;
      }
      continue;
    }
    const { words, chdir } = stripPrefix(attachedEnvChdir(step.simple.words));
    const first = words[0];
    let commandDir = here;
    for (const directory of chdir) commandDir = resolveDir(commandDir, directory);
    // Empty segments around subshell parentheses still occupy a slot in the
    // deletion reader's segment index, even though they add no command.
    out.push(commandDir);
    if (first === undefined) continue;
    const name = commandName(first.text);
    if (name !== "cd" && name !== "pushd") continue;
    const destination = operands(words.slice(1))[0];
    if (destination !== undefined) here = resolveDir(here, destination);
  }
  return out;
}
