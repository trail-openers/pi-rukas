/**
 * script-publish-verbs — the git verbs written INSIDE a script operand (#2359).
 *
 * `public-hygiene-publish-shapes.ts` decides whether a command LOOKS like a
 * publish when the argv readers could not reduce it to a command. The case that
 * exists for is an interpreter: `python3 -c "…"` / `node -e "…"` hand their operand
 * to a program that will RUN it, and the scan's argv readers never see inside it,
 * so a publish written there records no surface at all. This module reads that
 * operand and asks it the commit question; {@link commitVerbInCode} is its only
 * export and the shapes it recognises are exactly the ones the backstop fires on.
 */

import { commitVerbAt } from "./public-hygiene-publish-shapes.ts";
import { isGitProgramWord } from "./public-hygiene-target.ts";
import { isPrefixWord, stripQuotes } from "./script-verb-words.ts";

/**
 * The `git` verbs inside a script (`python3 -c "…"`, `node -e "…"`) — the only
 * place an interpreter's operand can be read as a command, since it is source code
 * and not argv.
 *
 * The scan's argv readers never see inside such an operand, so a publish written
 * there is precisely the case the backstop exists for. Words are split on the
 * characters a script uses to end a token (`(`/`,`/`;`/`=`/`:` and whitespace)
 * outside quotes, which is what turns `subprocess.run(["git","commit","-am",…])`
 * into the words `git` `commit` `-am` — and keeps a quoted literal's own content
 * inside its quotes, where `commit` stays a word of someone's message.
 */
export function commitVerbInCode(payload: string): number | undefined {
  for (const word of scriptWords(payload)) {
    if (commitVerbInRun(word) !== undefined) return 0;
  }
  return undefined;
}

/**
 * The words of a script operand, split as a command line would be.
 *
 * A local reading, not `simpleCommands`/`publishArgv`: `public-hygiene-plumbing.ts`
 * reaches the publish shapes through the commit-flag reader, so importing the shared
 * segmenter would close an import cycle just to split a payload on whitespace. The
 * payload's own quoting is handled by {@link scriptRuns}, which is the part that
 * actually needs care.
 */
function scriptWords(payload: string): string[] {
  const words: string[] = [];
  let cur = "";
  let quote: string | undefined;
  const flush = (): void => {
    if (cur !== "") words.push(cur);
    cur = "";
  };
  for (const ch of payload) {
    if (quote !== undefined) {
      cur += ch;
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
    } else if (/\s/.test(ch) || ch === ";" || ch === "|" || ch === "&") {
      flush();
    } else {
      cur += ch;
    }
  }
  flush();
  // The wrapper and prefix words (`sudo`, `oo`, `KEY=value`) are dropped by the
  // scan's own boundary before any reader sees them, so a payload whose publish sits
  // behind one is read as the command the interpreter runs, not as its wrapper.
  // `scriptRuns` keeps each run whole, so this only trims leading words.
  while (words.length > 0 && isPrefixWord(stripQuotes(words[0] as string))) words.shift();
  return words;
}

/**
 * The words of one script operand, in order, with the delimiters between
 * unquoted runs removed and each quoted run kept whole.
 *
 * What remains after {@link scriptWords} is the interpreter's quoting, which the
 * scan must not guess at. A run whose quotes never close keeps its content
 * (fail-closed: reading it is the direction that can only over-ask).
 */
function scriptRuns(word: string): string[] {
  const runs: string[] = [];
  let cur = "";
  let quote: string | undefined;
  const flush = (): void => {
    if (cur !== "") runs.push(cur);
    cur = "";
  };
  for (let i = 0; i < word.length; i++) {
    const ch = word[i] as string;
    if (quote !== undefined) {
      cur += ch;
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (/\s/.test(ch) || CODE_DELIMITERS.includes(ch)) flush();
    else cur += ch;
  }
  flush();
  return runs;
}

/** The characters that END a token in a script, outside its string literals. */
const CODE_DELIMITERS = "()[]{},;:";

/** The commit question, asked of one script operand's own words. */
function commitVerbInRun(word: string): number | undefined {
  const runs = scriptRuns(word);
  if (runs.length === 0) return undefined;
  const unquoted = runs.map(unquoteRuns);
  // Each run is a token of the script, and its quotes are the INTERPRETER's
  // string delimiters: they are dropped, and the space-separated runs are read as
  // a command line. `subprocess.run(["git","commit","-am",SECRET])` therefore
  // reaches the walk as `run git commit -am SECRET`, which is the command the
  // script builds.
  if (commitVerbAt(unquoted.join(" ")) !== undefined) return 0;
  // …and again from each `git` of its own, because a script does not start a
  // command at word zero the way a shell line does: `subprocess.run(["git",…])`
  // has `subprocess.run` in front of it, and a prefix the verb walk cannot
  // attribute must not silence the publish sitting right behind it. Every other
  // rule still applies at that `git` — the verb must be `commit` and the message
  // flag must be the verb's own word — so `msg = "commit the wip"` and
  // `git log --grep commit` stay silent.
  for (let k = 0; k < unquoted.length; k++) {
    if (!isGitProgramWord(unquoted[k] as string)) continue;
    if (commitVerbAt(unquoted.slice(k).join(" ")) !== undefined) return 0;
  }
  return undefined;
}

/**
 * Drop the quotes DELIMITING each balanced run of a token, keeping its content —
 * `"commit"` → `commit`, and `"SECRET msg"` → `SECRET msg`. An unpaired quote is
 * kept and stepped over: a walk that cannot advance is a hung guard, and a hung
 * guard is worse than one that misses (the same rule `unquote` in
 * `shell-executed-bodies.ts` follows for a shell body).
 */
function unquoteRuns(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i] as string;
    if (c === "'" || c === '"') {
      const end = text.indexOf(c, i + 1);
      if (end < 0) {
        out += c;
        i += 1;
        continue;
      }
      out += text.slice(i + 1, end);
      i = end + 1;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}
