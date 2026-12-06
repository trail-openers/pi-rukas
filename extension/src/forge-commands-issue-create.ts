/**
 * forge-commands-issue-create — the issue-create command builders, split out of
 * `forge-commands.ts` along the body-transport seam the GitLab argv path opened
 * (AGENTS.md §12: split, never compress). The sibling module `forge-commands-pr.ts`
 * already carries the PR/MR builders for the same reason.
 *
 * This is the one issue builder whose BODY TRANSPORT differs per forge, and the
 * reason the difference is not obvious: `gh issue create` takes a body FILE
 * (`--body-file`), while `glab issue create` has no file form every version knows
 * and takes its description as a literal `-d`, so its body must reach the CLI as
 * ONE argv element of argv — never as text inside a shell string. Pattern-matching
 * one against the other is what produced #2345: the GitLab arm passed the temp
 * file's PATH behind `-d @`, glab has no `@file` convention on that flag, and every
 * GitLab issue the drivers filed carried `@/tmp/forge-create-…/body.md` as its
 * description. So the two shapes are written side by side here and judged against
 * the real CLI by `smoke-tests/test-glab-flags.ts`.
 */

import type { ForgeArgvCmd } from "./forge-commands-pr.ts";
import { labelFlags, shq } from "./forge-commands.ts";
import type { ForgeType } from "./forge-detect.ts";
import { glabIssueCreateArgvEnabled } from "./gl-issue-create-switch.ts";

/**
 * The most UTF-8 BYTES the GitLab issue-create argv transport will put in the `-d`
 * element.
 *
 * WHY: Linux caps a SINGLE argv string at `MAX_ARG_STRLEN` = 131072 BYTES, so a
 * body at or over that ceiling makes `execFile` fail with E2BIG and the create
 * dies before `glab` starts. Counted in BYTES because the ceiling is: a CJK body
 * costs three bytes per character, so a cap on the CHARACTER count would wave a
 * 179,997-byte body straight through to E2BIG. The kept text always carries the
 * note for its own dropped count, which keeps the element on the side of the
 * ceiling a body of its own size affords — and 60,000 sits under GitHub's own
 * 65,536-character issue-body limit, the largest body any driver legitimately needs.
 */
export const GLAB_ISSUE_CREATE_BODY_MAX_BYTES = 60_000;

/** The truncation note, naming how many characters the clip dropped. */
function glabIssueCreateTruncationNote(dropped: number): string {
  return `[pi-rukas: body truncated, ${dropped} characters dropped]`;
}

/**
 * Clip `body` for the GitLab issue-create argv transport, naming what was dropped.
 *
 * The budget is UTF-8 BYTES, matching `MAX_ARG_STRLEN`; `Buffer.byteLength` is what
 * measures it. The kept text is the longest prefix that fits the budget together
 * with the note describing its own dropped count, cut on a whole code point
 * (`Array.from` iterates code points, so slicing its output can never leave half a
 * surrogate pair in the published description).
 *
 * The note is appended on its own line so a reader of the issue sees that the
 * description is short, not that the author wrote little. The returned text is
 * always a prefix of what it was given plus that note, which is what keeps it
 * inside the public-text check the caller ran on the whole body: a checked string
 * covers every one of its prefixes.
 */
function clipGlabIssueCreateBody(body: string): string {
  if (Buffer.byteLength(body, "utf8") <= GLAB_ISSUE_CREATE_BODY_MAX_BYTES) return body;
  // One code point per element, so the search below can never cut a surrogate pair
  // and the byte measure of a prefix is what the ceiling actually counts.
  const keptChars = Array.from(body).slice(0, GLAB_ISSUE_CREATE_BODY_MAX_BYTES);
  const fit = (count: number): string => keptChars.slice(0, count).join("");
  const fits = (count: number): boolean =>
    Buffer.byteLength(`${fit(count)}\n${glabIssueCreateTruncationNote(count)}`, "utf8") <=
    GLAB_ISSUE_CREATE_BODY_MAX_BYTES;
  // Monotone in the kept count, and one code point is the finest cut that can
  // matter, so the binary search is exact: `low` ends at the longest kept prefix
  // whose element (note included) still fits.
  let low = 0;
  let high = keptChars.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(mid)) low = mid;
    else high = mid - 1;
  }
  return `${fit(low)}\n${glabIssueCreateTruncationNote(keptChars.length - low)}`;
}

/**
 * `gh issue create` does NOT support `--json` (verified: `gh issue create
 * --help` — the flag list has no `--json`). On success gh prints the created
 * issue's URL as a single plain-text line to stdout. The mapper in `forge.ts`
 * (`issueCreate`) parses that line into a NormalizedIssue via
 * `parsePrNumberFromResponse` (which handles both `/issues/N` and
 * `/-/merge_requests/N` URL shapes, and also tolerates a JSON payload for
 * forward-compat with a `gh` release that adds `--json` to create).
 *
 * #1377: `labels` is optional and renders NOTHING when empty, so an existing
 * caller's argv is byte-for-byte the command it always ran.
 *
 * GitLab is the forge on the argv path, and its second one (the other is
 * `prCreateCmd`). The reason is the same: the body cannot travel as shell text.
 * `glab issue create` takes `-d/--description` LITERALLY — its help reads "Issue
 * description. Set to "-" to open an editor" and has no `@file` convention; the
 * `@`-expanding field flags are on `glab api` alone (`-F/--field`, whose help
 * reads "If the value starts with `@`, the rest of the value is interpreted as a
 * filename"). So the body is ONE argv element of `-d` and `execFile` never
 * re-parses it. `-d` rather than `--description-file` because every version in
 * range lists `-d` while `--description-file` arrived in 1.115.0 and is refused on
 * older builds (floor 1.89.0). The flags are `-t/--title`, `-d/--description` and
 * `-l/--label`, the three `glab issue create --help` lists; there is no
 * `--output json` — on success the subcommand prints the issue's URL as plain
 * text, which is the shape the mapper reads. Flags judged against the
 * subcommand's own `--help` by `smoke-tests/test-glab-flags.ts`.
 *
 * `-y` is deliberately NOT emitted. `glab issue create --help` on 1.130.0 (where
 * `lib/glab-flags-pinned.ts` was captured) does list `-y/--yes`, and it is the flag
 * that answers a confirmation prompt — the hazard the argv transport exists to
 * avoid, and the reason `mr create` pins it. But nothing here, and nothing in the
 * shipped pinned set, is 1.89.0, the floor: a flag observed on one version and
 * asserted absent on the floor is an invented flag on the floor, and
 * `test-glab-flags.ts`'s live arm checks every pinned member against the installed
 * binary — so an unverified member would red the floor run rather than protect it.
 * Emitting it is one line here plus the `"-y", "--yes"` pair in that set, once a
 * 1.89.0 `--help` is read and a prompt is actually observed.
 *
 * The `"0"` arm of `PI_ENSEMBLE_GLAB_ISSUE_CREATE` returns the pre-fix shell
 * string verbatim — a known-broken baseline: glab files the literal
 * `@/tmp/forge-create-…/body.md` as the description on every version. Kept only so
 * a cycle can be compared against it.
 *
 * The clip applies to the argv arm alone and is measured in UTF-8 bytes because
 * `MAX_ARG_STRLEN` is. The GitHub arm and the off arm carry the body in a FILE,
 * which has no per-argument ceiling, so they receive it untouched.
 */
export function issueCreateCmd(
  forge: ForgeType,
  title: string,
  /** The body STRING on the argv path; the path of a temp FILE elsewhere. */
  body: string,
  labels: string[] = [],
): ForgeArgvCmd {
  const labels_ = labelFlags(forge, labels);
  if (forge === "github")
    return { cmd: `gh issue create --title ${shq(title)} --body-file ${shq(body)}${labels_}` };
  if (!glabIssueCreateArgvEnabled())
    return { cmd: `glab issue create -t ${shq(title)} -d ${shq(`@${body}`)}${labels_}` };
  // The clip is here rather than in the caller so the ceiling cannot be bypassed
  // by a call site that builds this command directly.
  const argv = ["issue", "create", "-t", title, "-d", clipGlabIssueCreateBody(body)];
  // One `-l` for the whole comma-joined list, which is how `glab issue create`
  // spells its labels (see `labelFlags`) — and an empty list emits nothing.
  if (labels.length > 0) argv.push("-l", labels.join(","));
  return { cmd: "glab", argv };
}
