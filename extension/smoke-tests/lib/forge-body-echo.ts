/**
 * The read the forge layer asks after a body write (#2936), answered by a fake
 * that models the CLI's own read.
 *
 * Every forge body write now carries a confirmation: after the write the layer
 * reads the stored text back and compares it with the string it sent
 * (`forge-writes.ts`, `forge-comments.ts`). A fake executor that answers every
 * command with one canned stdout therefore answers that read too, and the honest
 * answer to "what did you store?" is a string nobody posted — so the write fails
 * for a reason the test never set out to test, and existing forge rows go red
 * without meaning anything.
 *
 * `bodyEcho` is the other half of such a fake. It reads the body out of the write
 * command as the CLI itself would:
 *
 *   - `--field "body=@<file>"` / `--field "description=@<file>"` — the file's
 *     contents, because only `glab api`'s `-F`/`--field` expands `@` (`-f` sends
 *     the value literally, which is the #2345 channel);
 *   - `--body-file <file>` / `--description-file <file>` — the file's contents;
 *   - `-d <text>` — the text itself, as one argv element.
 *
 * Reading the transport rather than returning a fixture string is the point: a
 * command that carries a PATH where text belonged yields a path token, and the
 * write then fails exactly as the field run's did. Agreement is evidence about the
 * transport; a hard-coded "yes" would be evidence about nothing.
 *
 * `rowFor` turns those bytes into the row the three confirmation reads answer
 * with — the issue view, the comment list (`--json comments`), and the GitLab
 * notes endpoint.
 */

import { readFileSync } from "node:fs";

/** Undo one `shq`-quoted token; a token the builder left bare is already the string. */
function unshq(token: string): string {
  return token.startsWith("'") ? token.slice(1, -1).replaceAll("'\\''", "'") : token;
}

/** The contents of the file `<flag> <path>` names, or undefined when the flag is absent. */
function fileAfter(words: string[], flag: string): string | undefined {
  const i = words.indexOf(flag);
  if (i === -1 || words[i + 1] === undefined) return undefined;
  return readFileSync(unshq(words[i + 1] as string), "utf8");
}

/** The `name=` value of a `glab api` field form, honouring `-F` (reads `@`) vs `-f`. */
function fieldOf(words: string[], name: string): string | undefined {
  const i = words.findIndex((w) => w.startsWith(`${name}=`));
  if (i === -1) return undefined;
  const value = (words[i] as string).slice(name.length + 1);
  const reads = words[i - 1] === "-F" || words[i - 1] === "--field";
  return reads && value.startsWith("@") ? readFileSync(value.slice(1), "utf8") : value;
}

/** The body one command carried, read off the transport it actually used. */
export function bodyEcho(cmd: string, argv?: string[]): string | undefined {
  const words = argv ?? cmd.split(/\s+/);
  for (const name of ["body", "description"]) {
    const field = fieldOf(words, name);
    if (field !== undefined) return field;
  }
  for (const flag of ["--body-file", "--description-file"]) {
    const file = fileAfter(words, flag);
    if (file !== undefined) return file;
  }
  const d = words.indexOf("-d");
  if (d !== -1 && words[d + 1] !== undefined) return unshq(words[d + 1] as string);
  return undefined;
}

/** Text as the forge stores it: one trailing newline is the CLI's, not the author's. */
function stored(text: string): string {
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}

/**
 * The row answering a confirmation read, for one body — the thread's newest row
 * for a comment read, the description for an issue view. `undefined` when the
 * caller supplied no body: an empty reply keeps reading UNCONFIRMED rather than
 * matching or disagreeing.
 */
export function rowFor(readCmd: string, body: string | undefined): string | undefined {
  if (body === undefined) return undefined;
  const text = stored(body);
  if (/\/notes/.test(readCmd)) {
    return JSON.stringify([{ id: 1, body: text, author: { username: "bot" } }]);
  }
  if (/--json\s+comments\b|(^|\s)comments(\s|$)/.test(readCmd)) {
    return JSON.stringify({ comments: [{ id: 1, body: text }] });
  }
  return JSON.stringify({ body: text, description: text });
}
