/**
 * shell-executed-bodies — the quoted text a shell-runner will EXECUTE (#1113).
 *
 * `git-push-command.ts` asks one question of a command; this answers the half of it
 * that no visible scan can see. `bash -c 'git push'` / `sh -c "git push"` hand the
 * payload to a shell that WILL run it, and `stripQuotedSegments` — which every
 * visible scan runs first, because a command that merely MENTIONS `git push` in
 * prose must stay allowed — removes exactly that payload. A matcher that reads only
 * the stripped view sees "nothing here" and lets the push through, while
 * `echo "git push"` has to stay allowed. The resolution is the shell's own
 * distinction: a quoted run is a script BODY when it is the argument of a
 * shell-runner (`bash`/`sh`/`zsh`/`dash`/`ksh`/`fish`, with `-c`/`-lc`/… or `-`),
 * and prose otherwise. Bodies of the first kind are decoded and asked; everything
 * else stays stripped.
 */

/** A word that is a shell-runner program (basename only, path prefixes allowed). */
const SHELL_RUNNER = /(?:^|\/)(?:ba|z|k|da)?sh$/i;

/** A flag that makes the next quoted run a script BODY rather than a string. */
const COMMAND_FLAG = /^-{1,2}[a-z]*c(?:=.*)?$/i;

/** One shell-operator-separated segment of a command. */
function segments(command: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | undefined;
  for (const ch of command) {
    if (quote !== undefined) {
      cur += ch;
      if (ch === quote) quote = undefined;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
    } else if (ch === ";" || ch === "|" || ch === "&" || ch === "\n") {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

/**
 * Drop the quotes DELIMITING each balanced quoted run, keeping everything
 * inside — `'git push'` → `git push`. A regex replace (`/(["'])/g`) is wrong
 * here: it deletes the delimiters as it goes, so the two spaces of `git push`
 * collapse into the tokeniser's own split and the verb loses its argument.
 * `unquoteKeepQuotes` in `review-accept-guard.ts` walks the same line for the
 * same reason.
 */
function unquote(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i] as string;
    if (c === "'" || c === '"') {
      const end = text.indexOf(c, i + 1);
      // An unpaired quote: keep the character and step over it — a scan that
      // cannot advance is a hung guard, and a guard that hangs is worse than
      // one that misses.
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

/**
 * The quoted bodies a shell will EXECUTE, as bare text. Each segment that runs
 * a shell with a `-c`-style flag contributes its quoted arguments: bash takes
 * the first as the program and the rest as `$0`/`$1`…, and a push can hide in
 * any of them, so every quoted run in such a segment is asked.
 *
 * Exported for the table test: it is the seam that separates "the guard
 * unwraps shells" from "the guard got lucky on a substring", and the test
 * asserts the shell body is caught by THIS path, not the visible one.
 */
export function executedBodies(command: string): string[] {
  const bodies: string[] = [];
  // The quoted runs of the WHOLE command, in order, with their delimiters
  // removed — a quoted argument is ONE shell word, so `"git push"` is a body
  // that must read as two words, not as the fragments `"git` and `push"` a
  // whitespace tokeniser of the raw line would produce.
  const runs = quotedRuns(command);
  // `segments()` splits on `;`/`|`/`&`/newline OUTSIDE quotes only, so an
  // unbalanced quote swallows the rest of the line into one segment — which is
  // the fail-closed direction for the BODY scan: `bash -c 'git push` (unterminated)
  // still yields `git push` as a body, and the matcher refuses it. It is
  // deliberately NOT the direction `stripQuotedSegments` takes for the visible
  // scan, where an unterminated quote returns the raw command so the injection
  // regex sees everything. Two views, each tuned to its own question.
  for (const seg of segments(command)) {
    const words = seg.trim().split(/\s+/).filter(Boolean);
    if (!words.some((w) => SHELL_RUNNER.test(unquote(w)))) continue;
    // bash's command flag must follow the shell word (`sh -c …`), not merely
    // appear in the segment — `grep -c 'x' bash` runs grep, not a shell.
    const shellAt = words.findIndex((w) => SHELL_RUNNER.test(unquote(w)));
    const after = words.slice(shellAt + 1);
    if (!after.some((w) => COMMAND_FLAG.test(unquote(w)))) continue;
    for (const body of runs) {
      if (body.trim() !== "") bodies.push(body);
    }
  }
  return bodies;
}

/**
 * Every balanced quoted run of the command, delimiters removed, in order.
 * Quoting is what makes a shell word carry spaces, so this is the only view
 * from which `bash -c "git push"` reads as the program `git push`.
 */
function quotedRuns(command: string): string[] {
  const runs: string[] = [];
  let i = 0;
  while (i < command.length) {
    const open = command[i] as string;
    if (open !== "'" && open !== '"') {
      i += 1;
      continue;
    }
    const close = command.indexOf(open, i + 1);
    // An unpaired quote: everything to end-of-line is what the shell will
    // report as an error, but reading it as a body is the fail-closed choice.
    if (close < 0) {
      runs.push(command.slice(i + 1));
      break;
    }
    runs.push(command.slice(i + 1, close));
    i = close + 1;
  }
  return runs;
}
