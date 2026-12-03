/**
 * lean-derive-inert — text the deriving child wrote or quoted, as it may be posted under the operator's
 * account.
 *
 * {@link inert} is the one function every such text passes through before it is recorded, so the issue
 * comment, `failure.message` and the host's handoff body cannot differ. Each character that GitHub or GitLab
 * acts on is replaced by a visible look-alike, one for one. Not by a backslash: an input that brings its own
 * backslash undoes the escape, a code span prints it, and a mention ignores it. Not by a zero-width
 * character: those are what this removes.
 *
 * `neutralisePostField` (`comment-evidence.ts`) is not used. It leaves mentions, references, bare links, HTML
 * tags, entities and invisible characters alone, its `\[` is undone by a `\` in front, it brackets ordinary
 * words that are marker tokens (`pr`, `gap`), and it clips to 160 after growing the text, which would cut a
 * question.
 */
import { neutraliseFenceRuns } from "./pi-spec-map.ts";
import { redactSecrets } from "./secret-patterns.ts";
import { flattenIssueText } from "./text-flatten.ts";

/** Characters a reader cannot see, beyond the ones {@link flattenIssueText} removes. */
const IGNORABLE = /\p{Default_Ignorable_Code_Point}/gu;

/** One line with nothing invisible in it. */
export function plain(s: string): string {
  return flattenIssueText(s.replace(IGNORABLE, ""));
}

const fullwidth = (s: string): string =>
  s.replace(/[!-~]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0));

/** Untrusted text as one inert line. Secrets go first: no pattern knows one after its characters change. */
export function inert(s: string): string {
  return (
    neutraliseFenceRuns(redactSecrets(plain(s)).text)
      // First, or an escape hides a form below that the forge puts back together when it renders.
      .replace(/\\(?=[!-/:-@[-`{-~])/g, fullwidth)
      .replace(/</g, "‹")
      .replace(/>/g, "›")
      // Mentions and e-mail addresses, issue references, links and images, math.
      .replace(/[@#[\]$]/g, fullwidth)
      // Entities, which the forge decodes before it looks for mentions, and GitLab's `&epic`.
      .replace(/&(?=[#＃\w])/g, fullwidth)
      .replace(/[!%~^](?=[\w"])/g, fullwidth)
      .replace(/:(?=\/\/)/g, fullwidth)
      .replace(/(?<=www)\./gi, fullwidth)
      .replace(/(?<=GH)-(?=\d)/gi, "‑")
      // A commit: a run of hex with a digit in it.
      .replace(/(?<![a-z0-9])(?=[a-f]*\d)[0-9a-f]{7,40}(?![a-z0-9])/gi, (sha) =>
        sha.replace(/\d/g, fullwidth),
      )
      // A quick action is a line that starts with a slash and a word.
      .replace(/^\/(?=[a-z])/i, fullwidth)
  );
}

/** The issue body without its HTML comments. One that never closes hides the rest only when it starts a
 * line, as in CommonMark. */
function withoutComments(body: string): string {
  let out = "";
  let from = 0;
  for (;;) {
    const open = body.indexOf("<!--", from);
    if (open < 0) return out + body.slice(from);
    const close = body.indexOf("-->", open + 4);
    if (close < 0) {
      const unclosed = /^ {0,3}<!--/m.exec(body.slice(from));
      return out + body.slice(from, unclosed === null ? undefined : from + unclosed.index);
    }
    out += body.slice(from, open);
    from = close + 3;
  }
}

/** What a reader of the rendered issue sees of its Markdown, near enough to decide what may be quoted: no
 * comments, no link definitions, no tags with attributes, and a link's text without its target and title. */
export function visibleText(body: string): string {
  return withoutComments(body)
    .replace(/^ {0,3}\[[^\]\n]+\]:.*$/gm, "")
    .replace(/<\/?[a-z][^<>\s]*\s[^<>]*>/gi, "")
    .replace(/!\[[^[\]]*\]\([^()]*\)/g, "")
    .replace(/\[([^[\]]*)\]\([^()]*\)/g, "$1");
}
