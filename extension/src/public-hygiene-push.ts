/**
 * public-hygiene-push — the outgoing commits a `git push` would publish
 * (#1788).
 *
 * The command-side half of the hygiene guard lives in `public-hygiene-scan.ts`;
 * this is the git-side half, split out so each stays under the §12 size cap and
 * so the git plumbing has one owner. It answers one question — what text does
 * this push put in front of the world — and answers it with a list of texts and
 * a list of things it could not read, never with a verdict. The caller
 * (`public-hygiene-guard.ts`) decides; refusing on an unreadable range is the
 * caller's rule, expressed here as a `problems` entry.
 *
 * ## What is scanned, and against what
 *
 * The outgoing commits' MESSAGES and their ADDED diff lines, against the
 * PRIVATE denylist ONLY. The generic set (private IPv4s, home paths) is
 * deliberately not applied to anything this module reads out of git: a test
 * fixture legitimately carries an example address and a commit message
 * legitimately describes one, and a guard that refused either would be switched
 * off within a week. The issue's acceptance criteria pin that split in both
 * directions, so the `generic: false` flag on every text here is load-bearing,
 * not cosmetic.
 *
 * ## The trigger, and why other hosts are exempt
 *
 * Any remote whose host resolves to `github.com` through `parseRemoteUrl`
 * (forge-detect.ts) asked as a GitHub remote — the HOST TABLE decides, not
 * repository visibility, which nothing in this codebase can read. A private
 * GitHub repo behind that host is scanned too, which is the conservative
 * direction; a company host name or a self-hosted forge is not, per issue
 * decision 3. Asking as GitHub is what keeps a github.com remote whose path is
 * deeper than `owner/repo` out of the scan: github.com serves no repository at
 * such a path, so the push cannot publish one.
 *
 * ## The budget
 *
 * Every git call carries `PUSH_SCAN_TIMEOUT_MS` and `PUSH_SCAN_MAX_BUFFER`
 * (PM decision: 10 s, 5 MiB). Exceeding either is a `problems` entry, which the
 * guard turns into a refusal: a push nobody could read is not a push that was
 * read and found clean.
 *
 * ## The directory is the repository, and it is verified before it is trusted
 *
 * `deps.cwd` is where the push runs — which for `git -C <worktree> push` is the
 * WORKTREE, not the directory the tool call was made from. Every read here
 * (`git remote`, each source resolution, both `git log`s) runs there, because a
 * scan that resolved the refs in the session clone would report a real range
 * that has nothing to do with what is being published, and read it as clean.
 * `scanDirectoryProblem` (`public-hygiene-push-probe.ts`) asks git one bounded
 * question — is this scan's directory inside a repository, and which one — and
 * returns a directory problem when it is not, so a wrong `-C` target is reported as
 * the directory problem it is rather than as the misleading "this clone's remotes
 * could not be read (timed out)" sentence a scan with no repository at all used to
 * produce. The sentence locates the failure by the basename of the scan's directory
 * — which for `git -C <dir>` IS that operand — and that basename goes through the
 * denylist the scan was handed, so a private project name sitting in a directory
 * name is reported as "a directory named in the command" (see `describeDir`). A
 * `--git-dir`/`--work-tree` push is refused for the FLAG before that probe runs (it
 * names a repository this guard does not resolve), never scanned against the session
 * directory — checking the probe first made such a push from a non-repository read
 * as a directory problem, sending the agent to fix a directory it never named.
 *
 * ## The range comes from the REFSPEC, not from HEAD
 *
 * `git push` publishes what its refspecs name, and the agent writes those — not
 * what this clone happens to have checked out. Inferring the range from
 * `rev-parse --abbrev-ref HEAD` was the bug: with HEAD on a clean branch and the
 * command naming a dirty one, the scan read the wrong commits and reported the
 * push clean while the dirty branch went out unscanned. So `pushRefspecs` reads
 * the arguments after the remote (skipping options), `resolveSrcs` turns each
 * source into a commit with `rev-parse --verify --quiet <src>^{commit}`, and the
 * scan reads those commits' history minus everything already on a remote-
 * tracking ref. A source that does not resolve REFUSES: "I could not work out
 * what you are pushing" is not "what you are pushing is clean". A delete
 * publishes no commits — an empty refspec source (`:refs/heads/x`) or a
 * `-d`/`--delete` push — and is skipped rather than resolved. The one delete
 * shape that is NOT skipped is `--delete` alongside a selector (`--all`,
 * `--branches`, `--mirror`, `--tags`): git refuses that combination outright,
 * and the scan reads it anyway — a flag must not come before the truth about
 * the commits. `DELETE_FLAGS` carries the git semantics and the reasoning.
 */

import path from "node:path";
import { parseRemoteUrl } from "./forge-detect.ts";
import { execGit } from "./git-range.ts";
import type { DenylistRead } from "./public-denylist.ts";
import { scanCommits } from "./public-hygiene-commits.ts";
import type { PushSegment } from "./public-hygiene-push-dir.ts";
import {
  ONE_PUSH_REASON,
  UNPARSABLE_PUSH_REASON,
  describeDir,
  ownPushSegment,
  pushCommandWords,
  pushSegmentCount,
} from "./public-hygiene-push-dir.ts";
import { scanDirectoryProblem } from "./public-hygiene-push-probe.ts";
import { bounded, directPushTarget, pushRemoteNames } from "./public-hygiene-push-reads.ts";
import { resolveSrcs } from "./public-hygiene-refspecs.ts";
import { PUSH_SCAN_MAX_BUFFER, PUSH_SCAN_TIMEOUT_MS } from "./public-hygiene-scan.ts";
import type { PublishText, PushScanResult, ScanProblem } from "./public-hygiene-types.ts";
import type { ExecFn } from "./worktree.ts";

/** The host whose pushes publish to the public forge (issue decision 3). */
const PUBLIC_GITHUB_HOST = "github.com";

/** What the push scan needs from git, bounded. */
export interface PushScanDeps {
  exec: ExecFn;
  /** The directory the push runs in (the tool call's cwd). */
  cwd: string;
  /**
   * The directory the TOOL CALL was made in, when the caller knows it. The scan
   * is handed `cwd` after `pushGitCwd` moved it into the push's own tree, and
   * that move is not reversible from the answer alone: a chain of two pushes in
   * two trees needs the tool cwd to tell which `-C` belongs to which segment, so
   * the refusal can name the target that actually failed instead of the chain's
   * last one. Absent means "the caller did not say", and the scan then works
   * from `cwd` alone.
   */
  toolCwd?: string;
  /**
   * The operator's denylist, for the ONE refusal that has to name a directory.
   * A `-C` operand is agent-authored text, so the basename of that directory goes
   * through these entries before a refusal repeats it (see `describeDir`). Absent
   * means "no entries to check", which is the `absent` arm of the read, not a
   * pass: the sentence still names no path.
   */
  denylist?: DenylistRead;
  timeoutMs?: number;
  maxBuffer?: number;
  /**
   * The cap on the TOTAL patch text the range may carry. The shipped value is
   * `PUSH_SCAN_RANGE_MAX_BYTES`; the seam exists so a row can hand the scan a cap it can
   * actually reach with a fixture, the way `maxBuffer` does for a single read.
   */
  rangeMaxBytes?: number;
  /** Override for `git remote get-url` (tests pin the github.com decision offline). */
  remoteUrl?: (remote: string) => Promise<string>;
  /**
   * The push command being scanned, verbatim. Its refspecs ARE the range: the
   * scan must read what the agent asked to publish, not what this clone has
   * checked out (see the module header).
   */
  command?: string;
  /**
   * The push verb as it appears in `command`, assembled from fragments by the
   * caller — this module never spells a publish verb as a literal, because the
   * harness that runs the offline suite guards a child's publish verbs by
   * reading the command string.
   */
  pushVerb?: string;
}

/**
 * Scan the commits a `git push` would publish: their messages and their ADDED
 * diff lines, against the private denylist only (issue decision: the generic
 * set is deliberately narrower for diff lines).
 *
 * The range is the set of commits the command's own refspecs name, minus
 * everything already on a remote-tracking ref (`--not --remotes`), so an
 * already-published commit is not re-scanned and a first push is still fully
 * scanned. Every git call is bounded by `PUSH_SCAN_TIMEOUT_MS` and
 * `PUSH_SCAN_MAX_BUFFER`; exceeding either is a problem, never a pass.
 */
export async function scanPushRange(deps: PushScanDeps): Promise<PushScanResult> {
  const timeout = deps.timeoutMs ?? PUSH_SCAN_TIMEOUT_MS;
  const maxBuffer = deps.maxBuffer ?? PUSH_SCAN_MAX_BUFFER;
  // THE SEGMENT THIS SCAN IS THE SCAN OF, resolved ONCE and carried to every reader
  // that needs it. `pushGitCwd` answers the LAST push segment, but this scan chooses
  // the FIRST: `a && b` never reaches `b` once `a` is refused, so a scan of the second
  // push's tree would judge commits that were never going out while the tree that WAS
  // pushed stayed unread — a fail-OPEN. The segment answers the FIRST push segment's
  // own directory, asked once: a second reading of the same words is how a push gets
  // refused for the flag one reader saw while the other reader's directory got scanned
  // (#2168 H1).
  const segment = ownPushSegment(deps);
  const words = pushCommandWords(deps);
  // THE TWO REFUSALS DECIDED BEFORE THE SCAN IS BUILT, from this one stripped
  // answer — the same `publishCommandLines` reading `ownPushSegment` located the
  // segment with. A scan that cannot name the segment it is the scan of answers for
  // a range nobody located (HEAD, in a directory another reader chose), and a scan
  // of one segment cannot answer for a command that pushes twice; both are refused
  // here rather than answered below (#2168). Asked before `scanDirectoryProblem`
  // because both say something stronger than "this directory is not a repository":
  // the command itself is the thing that cannot be located. The reason is the bare
  // constant: the guard's unreadable sentence supplies the subject (`The push …`), so
  // prefixing it here would print "the push the push …".
  const pushes = pushSegmentCount(deps.command ?? "", deps.pushVerb ?? "");
  const unparsable =
    pushes === 0 ? UNPARSABLE_PUSH_REASON : pushes > 1 ? ONE_PUSH_REASON : undefined;
  if (unparsable !== undefined) {
    return { scanned: false, texts: [], problems: [{ location: "push", reason: unparsable }] };
  }
  const read = { ...deps, cwd: scanDirectory(segment, deps) };
  // THE ONE DIRECTORY EVERY GIT CALL OF THIS SCAN RUNS IN. `ownPushSegment` resolves a
  // `git -C <dir>` operand against `deps.toolCwd ?? deps.cwd`, absolutely, and that
  // answer is carried here rather than re-derived: the probe, the `git` closure, and the
  // source resolution in `resolveSrcs` are readers of one operand, and a second reader of
  // the command's `-C` is how the scan ends up asking git in the clone the push does not
  // publish from (#2168, and the relative-operand shape of #2316). `scanDirectory` is
  // where they agree, so the invariant is established once and the assertion that every
  // recorded git call carried the absolute resolved directory is a property of this line,
  // not of luck.
  const git = (args: string[]) => execGit(read.exec, read.cwd, args, { timeout, maxBuffer });
  // Is there a repository at all to read here, and is the command's own way of
  // naming one admissible? Refuse on the directory BEFORE asking git anything
  // else, so the sentence the agent reads names the directory rather than the
  // first read that happened to fail. The refused flag is checked first of all and
  // without a probe, so a `--git-dir` push from a non-repository is refused for the
  // FLAG rather than for the directory it happened not to be (#2168 H1).
  const dirProblem = await scanDirectoryProblem(
    read,
    read.exec,
    timeout,
    maxBuffer,
    segment,
    words,
  );
  if (dirProblem !== undefined) {
    return { scanned: false, texts: [], problems: [{ location: "push", reason: dirProblem }] };
  }
  // "This clone has no remote" and "git could not be asked" are DIFFERENT facts and
  // must not share a sentence — they send the agent to different things to fix. A
  // `.catch(() => undefined)` collapsed both, so a git that never returned reported
  // itself as a clone with no remote. `pushRemoteNames` owns that discrimination now: it
  // returns the names git named, or the reason it could not ask, and never reports a
  // failed read as an empty clone. The whole scan carries a wall clock of its own and
  // this read is where it is armed — `exec` is a caller-supplied seam, and an executor
  // that ignores the `timeout` it is handed would otherwise hang the `tool_call` hook
  // forever, which is a guard an operator switches off.
  //
  // The clone's remote names, read ONCE for the whole scan: both readers that decide a
  // destination need them (the direct one below, and the refspec anchor in
  // `scanCommits`), and a second `git remote` that could answer where the first could
  // not is a second chance to guess (#1820). The direct reader is asked FIRST and a
  // failure to list the remotes is not fatal to it — a push that carries a URL
  // needs nothing from the clone — while a failure IS fatal to everything that has to
  // fall back on the clone, which `pushRemoteNames` reports as a problem.
  const remotes = await pushRemoteNames(read, git);
  const names = new Set(remotes.names);
  // The push-to-URL form: `git push https://host/o/r.git main` carries the
  // destination in the command, and no remote this clone has can name it. Read
  // first, so it does not depend on the clone's remotes at all — a clone with NO
  // remote still publishes through this shape, and the remotes are the next
  // section's way of finding a target, not the only one.
  const direct = directPushTarget(read, names);
  if (direct !== undefined) {
    if (direct.kind === "problem") {
      return {
        scanned: false,
        texts: [],
        problems: [{ location: "push", reason: direct.problem }],
      };
    }
    if (direct.host !== PUBLIC_GITHUB_HOST) {
      // The command names a repository on a host this guard does not scan (issue
      // decision: a company host or a self-hosted forge is not the public forge).
      // Asked of the URL, not of `origin`: a private-forge clone that pushes to
      // github.com must not be excused by the wrong remote, and a github.com
      // clone that pushes elsewhere must not be scanned for a destination that
      // publishes nothing there.
      return { scanned: false, texts: [], problems: [] };
    }
    return scanRange(read, git, remotes);
  }
  // No destination in the command: the clone's own remotes answer, so an
  // unreadable list is not a scan (#1820 — it used to fall through as "this clone
  // has no remote", which is a different fact and a clean-looking one).
  if (remotes.problem !== undefined) {
    return {
      scanned: false,
      texts: [],
      // The one remote-listing problem that owns its whole refusal is the output
      // overflow: its sentence carries its own subject and its own remedy, so the
      // generic renderer must not prefix `The push ` to it or append body-file advice
      // to a sentence about a git read (#2763).
      problems: [
        {
          location: "push",
          reason: remotes.problem,
          selfRefusal: remotes.selfRefusal,
        },
      ],
    };
  }
  const listed = remotes.names;
  if (names.size === 0) {
    return {
      scanned: false,
      texts: [],
      problems: [{ location: "push", reason: "this clone has no remote to resolve" }],
    };
  }
  let target: { remote: string; host: string } | undefined;
  // Read once, before the loop, into a binding the branches below test. Optional
  // seams arrive as a bag (`opts`), so this is a plain local read and there is
  // exactly one place that decides whether a transport was pinned.
  const transport = deps.remoteUrl;
  for (const name of listed) {
    let url: string;
    // A pinned transport and an unreadable `git remote get-url` are different
    // facts and must not be reportable as the same sentence, so their failures
    // are separate branches rather than one shared catch.
    if (transport === undefined) {
      try {
        url = await git(["remote", "get-url", name]);
      } catch {
        return {
          scanned: false,
          texts: [],
          problems: [{ location: "push", reason: `the ${name} remote URL could not be read` }],
        };
      }
    } else {
      try {
        url = await transport(name);
      } catch {
        return {
          scanned: false,
          texts: [],
          problems: [{ location: "push", reason: `the ${name} remote URL could not be read` }],
        };
      }
    }
    const parsed = parseRemoteUrl(url.trim(), "github");
    // The forge argument is not an assumption about the remote — it is the
    // question this scan asks: "does this remote name a repository ON the public
    // host?" A path deeper than `owner/repo` is no such repository even when the
    // host matches, so the parse refuses rather than yielding a truncated slug.
    if (parsed?.host === PUBLIC_GITHUB_HOST) {
      target = { remote: name, host: parsed.host };
      break;
    }
  }
  // No github.com remote: nothing here publishes to the public forge, so the
  // push is not this guard's business (issue decision: other hosts are not
  // scanned).
  if (!target) return { scanned: false, texts: [], problems: [] };
  return scanRange(read, git, remotes);
}

/**
 * The directory a refusal names, which segment of a chain the scan reads, the
 * clone's remote names, the destination the command itself carries, and the
 * repository probe that gates the whole scan: those live in
 * `public-hygiene-push-dir.ts` (`describeDir`, `ownPushSegment`, `pushCommandWords`),
 * `public-hygiene-push-probe.ts` (`scanDirectoryProblem`) and
 * `public-hygiene-push-reads.ts` (`pushRemoteNames`, `directPushTarget`, and the
 * `bounded` wall clock they all use). `describeDir` is asked of the denylist the
 * scan was handed, so a private name carried by a `-C` operand never reaches the
 * transcript.
 */

/**
 * The commit half of the scan — the outgoing messages, the destination's identity, and
 * the per-commit added-line read — lives in `public-hygiene-commits.ts`. That is the
 * seam the §12 size cap asks for: `scanPushRange` above owns WHICH repository a push
 * publishes from and whether that is the public forge, and it hands the commit reader
 * the answers it must not re-derive — the resolved refspec sources, and the clone's
 * remote names read exactly once (#1820).
 *
 * A remote-list FAILURE is not fatal to the commit reader (#1820): `scanPushRange`
 * already refused when the remotes were unreadable for a NAMED-remote push, so the only
 * way to reach it with a broken `git remote` is the push-to-URL / `--repo <url>` path,
 * where the command itself carries the destination. An empty anchor list makes the
 * refspec reader find no remote word, which is the documented fail-closed shape (it
 * resolves HEAD and refuses on anything it cannot read), and it makes the identity read
 * name no destination — which excuses nothing. Turning the transport failure into a
 * refusal there instead would refuse every push-to-URL the moment git hiccuped on a call
 * the destination did not need — and a guard that refuses routine work gets switched off.
 */
async function scanRange(
  deps: PushScanDeps,
  git: (args: string[]) => Promise<string>,
  remoteNames: { names: string[]; problem?: string },
): Promise<PushScanResult> {
  // The commits this push would publish, named by the command itself.
  const srcs = await resolveSrcs(deps, git, remoteNames.names);
  if (srcs.problem !== undefined) {
    return {
      scanned: false,
      texts: [],
      // `selfRefusal` passes through: a source-resolution problem carries its own
      // refusal (the failing read named, with a push-specific remedy), while the
      // sentences this scan's other reads raise stay clauses for the generic one.
      problems: [
        {
          location: "push",
          reason: srcs.problem,
          selfRefusal: srcs.selfRefusal,
          detail: srcs.detail,
        },
      ],
    };
  }
  if (srcs.commits.length === 0) {
    // Every refspec was a delete: no commit leaves this clone, so there is
    // nothing to publish and nothing to refuse.
    return { scanned: true, texts: [], problems: [] };
  }
  return scanCommits(deps, git, srcs, remoteNames.names);
}

/**
 * The directory this scan's git reads run in.
 *
 * `ownPushSegment` answers a resolved directory, the scan's own cwd, or the
 * refused-flag marker, and the marker is not a path — so the marker falls back to
 * `deps.cwd`. The result is then normalised through `path.resolve`, which is a
 * no-op on the absolute path `ownPushSegment` always returns for a `-C` operand and
 * for a path-shaped `deps.cwd`: the scan hands `execGit` one absolute directory and
 * four readers cannot disagree about which. The relative-operand rows in
 * `test-public-hygiene-push-cwd.ts` pin that agreement on recorded argv.
 */
function scanDirectory(segment: PushSegment, deps: PushScanDeps): string {
  const dir = segment === "self" || segment === "refused" ? deps.cwd : segment;
  return path.resolve(dir);
}
