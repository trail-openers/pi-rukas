/**
 * lib/forge-read-back-model — the fakes' half of the #2936 write confirmation.
 *
 * Every forge body write now carries a confirmation: after the write the layer
 * reads the stored text back and compares it with what it sent
 * (`forge-writes.ts`, `forge-comments.ts`). A fake executor that answers every
 * command with one canned stdout answers that read too, and the honest answer to
 * "what did you store?" is then a string nobody posted — so the write fails for a
 * reason the test never set out to test.
 *
 * This module is the model that answers the read honestly. It is deliberately
 * separate from `forge-fixtures.ts` (whose 500-line cap it would otherwise breach)
 * and deliberately NOT a source of texts: what it answers with are the bytes the
 * write command itself carried, read off the transport by `lib/forge-body-echo.ts`,
 * or the thread the same fake saw posted. A fake that never posts has no thread to
 * read back, and answering a stray read with a body would be inventing a comment
 * nobody posted.
 */

import { GL_NOTES, GH_COMMENTS } from "../forge-fixtures.ts";

/** One trailing newline is the CLI's, not the author's. */
function stored(text: string): string {
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}

/**
 * The reads a body write's confirmation issues — the issue view, the comment list,
 * the GitLab notes endpoint — and never a write. One rule, shared by every fake that
 * models those reads, because the two questions it answers have to agree everywhere:
 * is this command a READ whose reply must come from what the write actually carried,
 * and is its `body=` / `-d` token a body somebody PUBLISHED (a write) or a fixture's
 * own text sitting in a read's command line (not one).
 *
 * A write is never a read: the label, CI and pipeline `glab api` calls must not be
 * mistaken for a confirmation and quietly answered with a body.
 */
export function readBackIsRead(cmd: string, argv?: string[]): boolean {
  return readBackKind(cmd, argv) !== undefined;
}

/** Which confirmation read a command is, or `undefined` when it is not one. */
function readBackKind(cmd: string, argv?: string[]): string | undefined {
  const key = argv ? [cmd, ...argv].join(" ") : cmd;
  const tokens = ` ${key} `;
  const write =
    / create /.test(tokens) ||
    / edit /.test(tokens) ||
    / comment /.test(tokens) ||
    / merge /.test(tokens) ||
    / --method /.test(tokens) ||
    / -X /.test(tokens);
  if (write) return undefined;
  const trimmed = key.trim();
  const issueView =
    / view /.test(tokens) ||
    // The GitLab issue-view read carries no `view …--json` shape to recognise:
    // `glab api "/projects/:id/issues/42" --output json`.
    /\/issues\/\d+$/.test(trimmed) ||
    /\/merge_requests\/\d+$/.test(trimmed);
  if (/\/notes/.test(key)) return "notes";
  if (/--json\s+comments\b/.test(key)) return "comments";
  return issueView ? "view" : undefined;
}

/** The row a confirmation read answers, for the texts the fake holds. */
function row(kind: string, texts: string[]): string {
  if (kind === "notes") {
    return JSON.stringify(
      texts.map((body, i) => ({ id: i + 1, body: stored(body), author: { username: "bot" } })),
    );
  }
  if (kind === "comments") {
    return JSON.stringify({
      comments: texts.map((body, i) => ({ id: i + 1, body: stored(body) })),
    });
  }
  const text = stored(texts[texts.length - 1] ?? "");
  return JSON.stringify({ body: text, description: text });
}

/**
 * The answer to one confirmation read.
 *
 * `thread` is what this fake saw posted (newest last) and `echo` models what the CLI
 * was handed; the caller's own fixtures are `o`, whose keys WIN — a test that names
 * the read command itself is driving a stored text that disagrees with what it sent,
 * and that row must not be answered by the model. When nothing is known, the reply is
 * `undefined`, which the transport reports as UNCONFIRMED rather than as a stored
 * difference: absence stays distinguishable from disagreement.
 */
export function readBackAnswer(
  key: string,
  o: Record<string, { stdout?: string; stderr?: string; error?: boolean }>,
  echo?: (cmd: string, argv?: string[]) => string | undefined,
  argv?: string[],
  thread: string[] = [],
): string | undefined {
  const kind = readBackKind(key, argv);
  if (kind === undefined) return undefined;
  // The test's own key outranks the model: that is how a row drives a disagreement.
  if (Object.keys(o).some((k) => key.includes(k))) return undefined;
  if (thread.length > 0) return row(kind, thread);
  const echoed = echo?.(key, argv);
  if (echoed !== undefined) return row(kind, [echoed]);
  // A thread read answers with the thread the fixture carries, and an issue-view
  // read with the fixture's own issue body — but only for a fake that never posted
  // at all. Once this fake HAS seen a write, an unanswered read stays unanswered:
  // answering it from some other row's fixture text would compare the write against
  // words the test invented for an unrelated call, which is a disagreement the fake
  // made up rather than one the transport caused.
  if (Object.keys(o).length > 0) return undefined;
  const dumped = JSON.stringify(Object.values(o).map((v) => v.stdout ?? ""));
  if (!/[a-z]/.test(dumped)) return undefined;
  if (kind === "notes") return JSON.stringify(GL_NOTES);
  if (kind === "comments") return JSON.stringify(GH_COMMENTS);
  const described = /"description"\s*:\s*"([^"]*)"/.exec(dumped)?.[1];
  const ghBody = /"body"\s*:\s*"([^"]*)"/.exec(dumped)?.[1];
  const body = described ?? ghBody ?? "";
  return JSON.stringify({ body, description: body });
}
