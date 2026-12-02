/**
 * public-hygiene-commits — the COMMIT half of the push scan: the outgoing commit
 * messages, and the added lines read with the destination's identity applied
 * (#2763, split out of `public-hygiene-push.ts` along the §12 size seam).
 *
 * `public-hygiene-push.ts` answers "which repository does this push publish from,
 * and is that the public forge"; this module answers "what text do those commits
 * carry", once the refspec reader has named the commits. The seam is the two
 * questions, not the two git reads: both halves read the same `srcs` and the same
 * range-wide exclusion, and a scan that grew either in place went past the size cap.
 *
 * ## The two reads, and the one question in between
 *
 * - **The messages** — `git log --format=%H%x09%B%x1e <srcs> --not --remotes`, one
 *   text per commit, the private denylist only.
 * - **The identity of the added lines** — asked of the TARGET REMOTE'S TIP, once for
 *   the range, BEFORE any patch is read (#2763 AC2). git prints a chunk's `+` lines by
 *   diffing the commit against the nearest EXCLUDED commit, not against where the push
 *   goes, so a path the push does not change at all still arrives covered in added
 *   lines: a bulk formatter commit plus its revert re-emits every file it touched, and a
 *   denylist term sitting in content the destination already held refused a push that
 *   added nothing. `public-hygiene-identity.ts` reads the destination's tip per path;
 *   this module asks it, because the command's own words and the clone's remote names —
 *   the two facts that settle WHICH remote a push writes to — are in hand here and
 *   nowhere in the range reader, whose one job is patch text. A doubt there is never a
 *   problem: the patch read still reads every line, and a comparison that could not be
 *   made is a line that was scanned.
 * - **The added lines** — the per-commit chunked read of `public-hygiene-range.ts`,
 *   handed those answers. The attribution cursor lives in that loop, so a refusal names
 *   the right sha and path across chunk boundaries.
 *
 * ## What a refusal may say
 *
 * A commit message cites its short sha; an added line cites its path and short sha;
 * neither ever carries the matched term (see `public-hygiene-hit.ts` and
 * `public-hygiene-refusals.ts`). The identity read adds no sentence of its own.
 */

import { codeOf } from "./public-hygiene-files.ts";
import { readRangeIdentity } from "./public-hygiene-identity.ts";
import type { PushScanDeps } from "./public-hygiene-push.ts";
import {
  RANGE_LIST_SUBCOMMAND,
  RANGE_PATCH_SUBCOMMAND,
  readRangePatch,
} from "./public-hygiene-range.ts";
import type { ResolvedSrcs } from "./public-hygiene-refspecs.ts";
import { PUSH_SCAN_MAX_BUFFER, PUSH_SCAN_TIMEOUT_MS } from "./public-hygiene-scan.ts";
import type { PublishText, PushScanResult, ScanProblem } from "./public-hygiene-types.ts";

/**
 * The commit half of the scan: read the outgoing messages and the added lines of the
 * commits the refspec reader named. Identical for a push through a named remote and a
 * push to a URL, because the commits are the clone's either way.
 *
 * `srcs` arrives already resolved and already checked: a source this scan could not
 * resolve is refused by the caller before this function is reached, and an empty
 * commit list is answered there — no commit leaves the clone, so there is nothing to
 * publish and nothing to refuse. `remoteNames` is the list `scanPushRange` read ONCE
 * for the whole scan, which is what the identity read needs to tell one remote from
 * another: a second `git remote` that could answer where the first could not is a
 * second chance to compare content against the wrong tip.
 */
export async function scanCommits(
  deps: PushScanDeps,
  git: (args: string[]) => Promise<string>,
  srcs: ResolvedSrcs,
  remoteNames: readonly string[],
): Promise<PushScanResult> {
  const range = ["--not", "--remotes"];
  // `--remotes` (every remote-tracking ref) rather than `--remotes=origin`: a
  // commit already on ANY remote is already published, so re-scanning it would
  // refuse a push that publishes nothing new. The identity read below is a SEPARATE
  // reference — the target remote's tip — and narrows this exclusion not at all.
  const texts: PublishText[] = [];
  const problems: ScanProblem[] = [];
  const messages = await readCommitMessages(deps, git, srcs, range);
  if (messages.problem !== undefined) {
    return { scanned: true, texts, problems: [messages.problem] };
  }
  texts.push(...messages.texts);
  const identity = await readRangeIdentity({
    command: deps.command ?? "",
    pushVerb: deps.pushVerb ?? "",
    remoteNames,
    commits: srcs.commits,
    exec: deps.exec,
    cwd: deps.cwd,
    timeoutMs: deps.timeoutMs ?? PUSH_SCAN_TIMEOUT_MS,
    maxBuffer: deps.maxBuffer ?? PUSH_SCAN_MAX_BUFFER,
  });
  if (identity.problem !== undefined) {
    // A read that contradicted an answer this scan already had: the tip resolved, and
    // then a tree read of the same repository said there is no repository. A range this
    // scan cannot classify is not a range it read, so it is a problem rather than a doubt.
    return { scanned: true, texts, problems: [identity.problem] };
  }
  // THE ADDED LINES, READ IN PER-COMMIT CHUNKS. One `git log --patch` of the whole
  // range overflowed its 5 MiB read buffer on a clean range of a few megabytes and was
  // refused as unreadable, because a touched path costs ~830 bytes of diff header on top
  // of its content — see `public-hygiene-range.ts` for the arithmetic, the chunking rule,
  // the range-wide exclusion and the cap.
  const read = await readRangePatch(
    {
      srcs: srcs.commits,
      exclusion: range,
      listSubcommand: RANGE_LIST_SUBCOMMAND,
      patchSubcommand: RANGE_PATCH_SUBCOMMAND,
      exec: deps.exec,
      cwd: deps.cwd,
      maxBuffer: deps.maxBuffer ?? PUSH_SCAN_MAX_BUFFER,
      ...(deps.rangeMaxBytes === undefined ? {} : { rangeMaxBytes: deps.rangeMaxBytes }),
      timeoutMs: deps.timeoutMs ?? PUSH_SCAN_TIMEOUT_MS,
      denylist: deps.denylist,
      pushVerb: deps.pushVerb ?? "",
      identity: identity.answers,
    },
    (chunk) => {
      texts.push(...chunk);
    },
  );
  // A size or read failure of the patch is the scan's own problem: the range is
  // scanned as far as it got, and the problem says the rest was never read. A refusal
  // that owns its whole sentence (`selfRefusal`) keeps it; the bare clause stays a
  // clause for the generic renderer.
  if (!read.ok) problems.push(read.problem);
  return { scanned: true, texts, problems };
}

/** The outgoing commit messages, or the problem of the read that did not answer. */
async function readCommitMessages(
  deps: PushScanDeps,
  git: (args: string[]) => Promise<string>,
  srcs: ResolvedSrcs,
  range: readonly string[],
): Promise<
  { texts: PublishText[]; problem?: undefined } | { problem: ScanProblem; texts?: undefined }
> {
  let log: string;
  try {
    log = await git(["log", "--format=%H%x09%B%x1e", ...srcs.commits, ...range]);
  } catch (err) {
    return {
      problem: {
        location: "push",
        reason: `the outgoing commits could not be read (${codeOf(err)})`,
      },
    };
  }
  const texts: PublishText[] = [];
  for (const record of log.split("\u001e")) {
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const sha = shortSha(record.slice(0, tab));
    const message = record.slice(tab + 1);
    // The SAME tier rule as the diff: this module applies the generic set to
    // nothing it reads out of git, so both halves of a push scan on the private
    // denylist alone. A commit message is as likely as a fixture to quote an
    // address or a path it is describing rather than leaking ("fix the resolver
    // for the 10.0.0.0/8 case"), and the tier split exists precisely so a guard
    // that refuses such text gets switched off. The inline surfaces a command
    // carries — a `-m`, a `--body` — stay on both tiers, because there the agent
    // typed the text it is about to publish.
    texts.push({ location: `commit message (${sha})`, text: message, generic: false });
  }
  return { texts };
}

/** A short SHA for the refusal's location. */
function shortSha(sha: string): string {
  return sha.slice(0, 9);
}
