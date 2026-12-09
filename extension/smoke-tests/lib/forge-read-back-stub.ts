/**
 * lib/forge-read-back-stub — the read the forge layer asks after a body write
 * (#2936), answered by a fake that models the CLI's read.
 *
 * `forgeWrites` / `postPrComment` confirm every body write by reading the stored
 * text back and comparing it with what was sent: the issue view for an edit or a
 * create, the comment/notes list for a post. A fake executor that answers every
 * command with one canned stdout answers those reads too, and the honest answer
 * to "what did you store?" is then a string nobody posted — so the write fails
 * for a reason the test never set out to test.
 *
 * `withReadBack` is what the recorders do instead: the write keeps the caller's
 * stdout, and the read commands answer a row carrying the text the fake saw sent,
 * read off the body file / the `--field` operand / the `-d` argv element of the
 * command actually issued. So a fake that hands the CLI a path where it meant to
 * hand text answers `@/tmp/…/body.md` and the write fails — the defect #2936 is
 * about — while a fake that hands over the text agrees with the transport and its
 * rows keep their meaning.
 *
 * `pathTokenBody` is the token shape the transport refuses, exported so a row
 * that must answer "what did you store?" with the pointer names it once.
 */

import { readFileSync } from "node:fs";

/** The whole body is one `@`-prefixed token naming a path. Same rule as the transport's. */
export function pathTokenBody(text: string): boolean {
  const token = /^@([^\s]+)$/.exec(text.trim())?.[1];
  return token?.includes("/") ?? false;
}

/** Text as the forge stores it: one trailing newline is the CLI's, not the author's. */
function stored(text: string): string {
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}

/** The operand a body flag carries, undoing the builders' own `shq`. */
function operand(argv: string[], flag: string): string | undefined {
  const i = argv.indexOf(flag);
  const raw = i === -1 ? undefined : argv[i + 1];
  if (raw === undefined) return undefined;
  if (!raw.startsWith("'")) return raw;
  return raw.slice(1, -1).replaceAll("'\\''", "'");
}

/** The `body=` / `description=` value of a `glab api` field form, `-F` only. */
function fieldValue(argv: string[], name: string): string | undefined {
  const i = argv.findIndex((a) => a.startsWith(`${name}=`));
  if (i === -1) return undefined;
  const value = (argv[i] as string).slice(name.length + 1);
  // As `glab api` documents it: only `-F` / `--field` reads the file behind `@`.
  const reads = argv[i - 1] === "-F" || argv[i - 1] === "--field";
  return reads && value.startsWith("@") ? readFileSync(value.slice(1), "utf8") : value;
}

/** The body one write command carries, read off the transport it actually used. */
function bodyOf(words: string[]): string | undefined {
  if (words.some((w) => w.startsWith("body=") || w.startsWith("description="))) {
    const field = words.some((w) => w.startsWith("body=")) ? "body" : "description";
    return fieldValue(words, field);
  }
  if (words.includes("--body-file")) return operand(words, "--body-file");
  if (words.includes("--description-file")) return operand(words, "--description-file");
  if (words.includes("-d")) return operand(words, "-d");
  return undefined;
}

/** The text a command handed the CLI, or undefined when it is not a body write. */
function bodySent(cmd: string, argv?: string[]): string | undefined {
  const words = argv ?? cmd.split(/\s+/);
  const write =
    words.includes("create") ||
    words.includes("edit") ||
    words.includes("comment") ||
    words.includes("--method") ||
    words.includes("-X");
  return write ? bodyOf(words) : undefined;
}

/** A command this stub answers instead of the caller's reply: an issue/PR view or a notes list. */
function isReadBack(cmd: string, argv: string[] | undefined): boolean {
  const words = argv ?? cmd.split(/\s+/);
  // The body-carrying commands of the forge layer, all of them: whoever issued
  // one is the writer whose stored text is under discussion, so its own command
  // is never answered as a read. A `glab api … /notes` GET and a
  // `gh issue view … --json comments` are the reads.
  const write =
    words.includes("create") ||
    words.includes("edit") ||
    words.includes("comment") ||
    words.includes("merge") ||
    words.includes("--method") ||
    words.includes("-X");
  if (write) return false;
  return words.includes("view") || words.some((w) => /\/notes/.test(w));
}

/** The read-back row: the thread it saw posted, or the last body as the description. */
function readBackRow(cmd: string, argv: string[] | undefined, thread: string[]): string {
  const words = argv ?? cmd.split(/\s+/);
  if (words.some((w) => /\/notes/.test(w))) {
    return JSON.stringify(
      thread.map((t, i) => ({ id: i + 1, body: stored(t), author: { username: "bot" } })),
    );
  }
  if (words.includes("comments")) {
    return JSON.stringify({ comments: thread.map((t, i) => ({ id: i + 1, body: stored(t) })) });
  }
  const body = thread[thread.length - 1] ?? "";
  return JSON.stringify({ body: stored(body), description: stored(body) });
}

/**
 * Wrap a fake executor so the #2936 read-back gets a real answer.
 *
 * `reply(cmd, argv)` is what the caller wants its own commands to answer (a
 * create's URL line, a view's JSON row); the read-back commands are answered here
 * instead and never reach `reply`. `extra` pins the answer for a command shape
 * when a test wants a stored text that is NOT what was sent — a path token, or a
 * body the forge rewrote — which is how the failed-write rows drive the agreement.
 */
export function withReadBack(
  reply: (cmd: string, argv?: string[]) => { stdout: string; stderr?: string },
  extra?: (cmd: string, argv?: string[]) => { stdout: string } | undefined,
): (cmd: string, opts?: { argv?: string[] }) => Promise<{ stdout: string; stderr?: string }> {
  const sent: string[] = [];
  return async (cmd, opts) => {
    const argv = opts?.argv as string[] | undefined;
    if (isReadBack(cmd, argv)) {
      const pinned = extra?.(cmd, argv);
      if (pinned !== undefined) return pinned;
      return { stdout: readBackRow(cmd, argv, sent) };
    }
    const text = bodySent(cmd, argv);
    if (text !== undefined) sent.push(text);
    return reply(cmd, argv);
  };
}

/** The stored-text answer for a row that must disagree with what was sent. */
export function storedRow(body: string): { stdout: string } {
  return {
    stdout: JSON.stringify({
      body: stored(body),
      description: stored(body),
      comments: [{ id: 1, body: stored(body) }],
    }),
  };
}
