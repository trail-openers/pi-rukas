/**
 * public-hygiene-identity — content the destination ALREADY holds is not an added
 * line (#2763 AC2, PM decision 4 of the parent issue).
 *
 * The push scan reads the outgoing range's patch per commit and treats every `+`
 * line as text this publish puts in front of the world. git prints those lines by
 * diffing each commit against the nearest EXCLUDED commit — not against the
 * destination — so a path the push does not change at all still arrives with a
 * full set of added lines. A commit that touches a file and a later commit that
 * reverts it, or a bulk formatter commit that re-emits a file whose content is
 * unchanged, both print `+` lines for content the remote already holds, and a
 * denylist term in such a file refused the push although the push added nothing.
 *
 * ## The reference, and the one thing this module excuses
 *
 * The reference is the TARGET REMOTE'S TIP TREE, read per path: the commit the
 * destination branch points at in this clone's remote-tracking namespace. A path
 * whose content in the pushed commit is BYTE IDENTICAL to its content at that tip
 * adds nothing at that path, so the range read is told not to report its added
 * lines. Every other path is scanned exactly as before.
 *
 * `--not --remotes` in the range read is a DIFFERENT question and is untouched: it
 * subtracts COMMITS that any remote already carries, range-wide over every
 * remote-tracking ref. This module answers a separate question about CONTENT at the
 * destination, so the two coexist and neither narrows the other. The identity read
 * never substitutes for the exclusion — a scan that excused a path because SOME
 * remote held it would excuse a publish to the public forge on the word of a
 * private one.
 *
 * ## Doubt never excuses
 *
 * A commit's paths are excused only on POSITIVE answers, in two steps:
 *
 * 1. one bounded `git diff --no-renames --name-only <tip> <commit> --` names the
 *    paths whose content differs between the destination's tree and this commit's.
 *    An ANSWER of no differing path is the strongest evidence there is: this
 *    commit's whole tree equals the destination's, so everything its patch re-emits
 *    is content the destination already holds.
 * 2. for a commit that DOES differ, one bounded `git diff --no-renames --numstat
 *    <tip> <commit> --` gives the per-path counts, and only a path whose ADDED
 *    count is `0` — content present at the tip and unchanged by this commit — is
 *    excused. A path ABSENT from the tip (a new file, or one side of a rename,
 *    which `--no-renames` keeps a delete plus an add) is in the differing set with
 *    a non-zero added count, and is scanned.
 *
 * Every other outcome is a scanned commit: a path that differs from the tip, a
 * binary row, and every failure. A missing tip (a new branch, an empty remote, a
 * clone with no matching remote-tracking ref), a read that threw, overflowed its
 * buffer, was killed by its time bound, wrote to standard error, or exited 0
 * printing nothing git was asked to print, and a range whose destination this scan
 * cannot name are all DOUBT, and doubt scans. A doubt is recorded as a category for
 * the trace, never printed as a refusal, because the patch read still reads the
 * range: a comparison that could not be made is a line that was scanned, not a line
 * that was exempted.
 *
 * ## The one git answer that is not a failure to answer
 *
 * git's documented "not a git repository" exit is a fact about the directory rather
 * than a read that broke, and it decides which way it points by WHERE it was heard:
 * heard while resolving the tip, when no tip has been found, it means this scan has
 * no reference to compare anything against — nothing is excused, which is the
 * fail-closed direction. Heard while reading the trees of a commit whose tip was
 * already resolved, it contradicts the read that came before it, and a scan that
 * cannot classify what it is reading is not a scan that read it: the scan raises a
 * problem, which the guard turns into a refusal.
 *
 * ## Where the reads run
 *
 * In `public-hygiene-push.ts`, the only reader here that knows the command's own
 * words and the clone's remote names — the two facts `pushRemoteName` needs to say
 * which remote a push writes to. `public-hygiene-range.ts` reads patch text and
 * knows nothing about destinations: it is handed the per-commit answer and applies
 * it, so there is one reader of each question. Every read here is argv-form under
 * the scan's own `timeoutMs`/`maxBuffer` and carries the `--` path separator, so a
 * refspec cannot smuggle a flag past the commit operands.
 *
 * ## What a refusal may say
 *
 * Nothing new. This module prints no path, no ref, no term and no rejection text.
 * The scan's added-line refusal keeps naming the path and the short sha for the
 * lines that ARE added, and the excision only decides which texts reach that
 * judgement — which is also what decides which denylist line a refusal cites, since
 * the guard reports the FIRST dirty text it was handed.
 */

import { isListingOverflow } from "./public-hygiene-listing.ts";
import { pushRefspecs, refspecSource, splitPushWords } from "./public-hygiene-refspecs.ts";
import { pushRemoteName } from "./public-hygiene-remote.ts";
import { PUSH_SCAN_MAX_BUFFER, PUSH_SCAN_TIMEOUT_MS } from "./public-hygiene-scan.ts";
import type { ScanProblem } from "./public-hygiene-types.ts";

/** The subcommand that names what differs between two trees. */
export const IDENTITY_DIFF_SUBCOMMAND = "diff";

/** The subcommand that resolves the destination's tip. */
export const IDENTITY_TIP_SUBCOMMAND = "rev-parse";

/** The flag that keeps a rename a delete plus an add rather than a rename. */
export const NO_RENAMES_FLAG = "--no-renames";

/** The flag that names the differing paths, one per line. */
export const NAME_ONLY_FLAG = "--name-only";

/** The flag that gives the per-path added/deleted counts. */
export const NUMSTAT_FLAG = "--numstat";

/** The flag that ends the revision list, so everything after it is a path. */
export const PATH_SEPARATOR = "--";

/** The quiet form of the tip read: no answer, no stderr, just the exit. */
export const QUIET_FLAG = "--quiet";

/** The verify form of the tip read: one revision, or the read did not resolve. */
export const VERIFY_FLAG = "--verify";

/** What the tip read asks git to resolve: a commit, not a tree or a tag object. */
export const COMMIT_PEEL = "^{commit}";

/** The head a remote-tracking namespace carries for its own default branch. */
export const REMOTE_HEAD = "HEAD";

/** A commit as the range listing named it: a full object id. */
export type CommitOid = string;

/** Why nothing was excused — a CATEGORY, so a trace can name it without a ref. */
export type IdentityDoubt =
  | "no-tip"
  | "unreadable"
  | "no-destination"
  | "not-a-repository";

/**
 * One commit's answer: the paths whose added lines the destination already holds.
 *
 * `excusable` is read by `public-hygiene-chunk.ts`. `doubt` is the category of the
 * failure that excused nothing, carried out as DATA rather than swallowed: a reader
 * that cannot distinguish "answered: nothing is unchanged" from "could not answer"
 * is one log line away from calling a doubt a clean comparison.
 */
export interface IdentityAnswer {
  excusable: ReadonlySet<string>;
  doubt?: IdentityDoubt;
}

/** The answer for a commit whose tree equals the destination's tree entirely. */
export const WHOLE_TREE_MATCH = "*";

/** What this module needs from the scan: the command, the clone, the transport. */
export interface IdentityFacts {
  /** The push command, verbatim — the only place the destination is written down. */
  command: string;
  /** The push verb, assembled by the caller (this module never spells it). */
  pushVerb: string;
  /** The clone's remote names, as the scan read them ONCE for the whole scan. */
  remoteNames: readonly string[];
  /** The commits the scan is about to read, as the range listing named them. */
  commits: readonly CommitOid[];
  /** The executor seam, argv form, under the scan's own bounds. */
  exec: (
    cmd: string,
    opts: { argv: string[]; cwd: string; timeout?: number; maxBuffer?: number },
  ) => Promise<{ stdout: string }>;
  /** The directory the push runs in — the one every other read of the scan uses. */
  cwd: string;
  timeoutMs?: number;
  maxBuffer?: number;
}

/** The scan's identity step: the per-commit answers, and a problem if a read broke. */
export type IdentityRead =
  | { answers: Map<CommitOid, IdentityAnswer>; problem?: undefined }
  | { answers?: undefined; problem: ScanProblem };

/** The location a problem of this read carries — the surface the scan already names. */
const LOCATION = "added lines";

/**
 * The identity answers for a whole range, read ONCE before any patch is read.
 *
 * Answers are per commit rather than shared across the range because each chunk is
 * compared against the destination on its own: one commit's tree is a fact about
 * that commit, and a shared answer would excuse a later commit's genuinely added
 * path on the strength of an earlier commit's identical one.
 *
 * A doubt is NOT a problem: the patch read still reads every line, so a comparison
 * that could not be made is a scanned line. A problem here means a read contradicted
 * an answer this scan already had (see the module header's "not a git repository"
 * arm), which is a range the guard cannot classify.
 */
export async function readRangeIdentity(facts: IdentityFacts): Promise<IdentityRead> {
  if (facts.commits.length === 0) return { answers: new Map() };
  const destination = destinationOf(facts);
  if (destination === undefined) {
    return { answers: doubtAll(facts.commits, "no-destination") };
  }
  const tip = await readDestinationTip(facts, destination.remote, destination.branch);
  if (tip.kind === "not-a-repository") {
    return { answers: doubtAll(facts.commits, "not-a-repository") };
  }
  if (tip.kind !== "ok") return { answers: doubtAll(facts.commits, tip.doubt) };
  const answers = new Map<CommitOid, IdentityAnswer>();
  for (const commit of facts.commits) {
    const answer = await readCommitIdentity(facts, tip.tip, commit);
    if (answer.problem !== undefined) return { problem: answer.problem };
    answers.set(commit, answer.answer);
  }
  return { answers };
}

/** The words of the command after its verb, or [] when it names no verb. */
export function pushWordsFor(facts: IdentityFacts): string[] {
  if (facts.pushVerb === "") return [];
  return splitPushWords(facts.command, facts.pushVerb);
}

/**
 * Which remote and branch this command publishes, or nothing when it cannot be said.
 *
 * The remote is the command's own slot (see {@link pushDestinationRemote}). The
 * branch is the single operand the command names after it: `git push origin main`
 * publishes `main`, `git push origin local:published` publishes `published`, and a
 * command that names no ref at all (a bare push, a selector) asks the remote's own
 * head, which is where git looks for the default branch. A command naming TWO
 * refspecs has no single destination for the range and asks the head too — guessing
 * which tip a commit should be compared against is how a path gets excused against
 * a tree nobody pushed to.
 */
export function destinationOf(
  facts: IdentityFacts,
): { remote: string; branch: string } | undefined {
  const words = pushWordsFor(facts);
  if (words.length === 0 || words.indexOf(facts.pushVerb) < 0) return undefined;
  const remote = pushDestinationRemote(facts, words);
  if (remote === undefined) return undefined;
  const destinations = destinationBranches(facts, words);
  if (destinations === undefined) return undefined;
  // ONE destination, or none. Two refspecs have no single tip for the range and
  // guessing which one a commit belongs to is how a path gets excused against a tree
  // nobody pushed to; the remote's own head is then asked for, and a head the clone
  // does not carry is a doubt that excuses nothing.
  if (destinations.length !== 1) return { remote, branch: "" };
  return { remote, branch: destinations[0] ?? "" };
}

/**
 * The branches the command publishes to, read through the scan's OWN refspec reader.
 *
 * `pushRefspecs` / `refspecSource` are the readers that decide which commits the scan
 * reads, so asking THEM which destination the command names is what keeps the two
 * answers about one command from drifting: a private destination reader would disagree
 * about a glued `--repo=`, an option's operand or a selector's position and would then
 * excuse text against a tip the push never targeted. `undefined` says the command
 * names a deletion (`:refs/heads/x`) — a push that publishes no commit and therefore
 * needs no comparison at all.
 */
function destinationBranches(
  facts: IdentityFacts,
  words: readonly string[],
): string[] | undefined {
  const parsed = pushRefspecs(words, facts.pushVerb, new Set(facts.remoteNames));
  const destinations: string[] = [];
  for (const refspec of parsed.refspecs) {
    const [, dst = ""] = refspec.split(":");
    if (refspecSource(refspec) === "") return undefined;
    destinations.push(dst === "" ? refspecSource(refspec) : dst.replace(/^\+/, ""));
  }
  return destinations;
}

/**
 * The remote a push writes to, as the command wrote it.
 *
 * {@link pushRemoteName} is the ONE slot reader the scan and the target resolver
 * share, and it is handed the clone's real remote names: a second walker would
 * disagree about an option's operand or a glued `--repo=`, and that is how a push
 * was once excused by the wrong remote. A URL — including one in `--repo` — names no
 * remote-tracking namespace, so there is nothing to compare a path against and the
 * answer is "no destination", which excuses nothing. So does a name this clone does
 * not have: `refs/remotes/<it>/` cannot exist.
 */
export function pushDestinationRemote(
  facts: IdentityFacts,
  words: readonly string[] = pushWordsFor(facts),
): string | undefined {
  if (facts.pushVerb === "") return undefined;
  const slot = pushRemoteName(words, facts.pushVerb, new Set(facts.remoteNames));
  if (slot === "") return undefined;
  if (!facts.remoteNames.includes(slot)) return undefined;
  return slot;
}

/**
 * The destination's tip: the commit the destination branch points at here.
 *
 * The read is `rev-parse --verify --quiet <ref>^{commit}`, the shape the scan's own
 * source resolution uses (see `git-oid-read.ts` for why NO terminator flag is passed
 * to `rev-parse`, and why the caller refuses a ref that begins with `-` instead), and
 * the peel asks for a commit rather than a tag object. An answer must be one line of
 * hex: an EMPTY stdout under `--quiet` is git saying the ref is not there (a new
 * branch, an empty remote, a clone that never fetched this branch), and anything else
 * git printed — the literal of a flag, a name, a warning — is not an object id. Both
 * are doubt, which is what makes a git that ECHOES its own options fail closed here
 * rather than resolving a tip nobody named.
 */
async function readDestinationTip(
  facts: IdentityFacts,
  remote: string,
  branch: string,
): Promise<
  | { kind: "ok"; tip: string }
  | { kind: "doubt"; doubt: IdentityDoubt }
  | { kind: "not-a-repository" }
> {
  const ref =
    branch === ""
      ? `refs/remotes/${remote}/${REMOTE_HEAD}`
      : `refs/remotes/${remote}/${branch}`;
  // A destination that begins with `-` is refused BEFORE git is asked: a terminator
  // flag is not an option `rev-parse` may be handed (see the module above), and
  // asking git to resolve `-x` would hand a git that echoes its options a stdout to
  // be confident about. Refusing is the answer, and it excuses nothing.
  if (branch.startsWith("-") || remote.startsWith("-")) {
    return { kind: "doubt", doubt: "no-destination" };
  }
  const argv = [IDENTITY_TIP_SUBCOMMAND, VERIFY_FLAG, QUIET_FLAG, `${ref}${COMMIT_PEEL}`];
  const read = await ask(facts, argv, isObjectId);
  if (read.kind === "ok") return { kind: "ok", tip: read.stdout.trim() };
  if (read.kind === "not-a-repository") return read;
  return { kind: "doubt", doubt: read.doubt };
}

/** One commit's answer, or the problem that says this scan cannot classify it. */
async function readCommitIdentity(
  facts: IdentityFacts,
  tip: string,
  commit: CommitOid,
): Promise<
  | { answer: IdentityAnswer; problem?: undefined }
  | { problem: ScanProblem; answer?: undefined }
> {
  // STEP 1 — what differs between the destination's tree and this commit's.
  const differing = await ask(facts, treeDiffArgv(tip, commit), () => true);
  if (differing.kind === "not-a-repository") return { problem: identityProblem(commit) };
  if (differing.kind !== "ok") return { answer: doubt(differing.doubt) };
  const paths = splitRows(differing.stdout);
  if (paths.length === 0) {
    // THE WHOLE TREE EQUALS THE DESTINATION'S — the strongest positive answer the
    // identity question has, and it needs no per-path read. A commit whose tree is
    // the tip's tree adds nothing anywhere, so every `+` line its patch re-emits is
    // content the destination already holds.
    return { answer: { excusable: new Set<string>([WHOLE_TREE_MATCH]) } };
  }
  // STEP 2 — the per-path counts. A chunk's patch is NOT the destination's diff: it
  // re-emits every path between the nearest excluded commit and this one, including
  // paths the destination already holds. `--numstat` of the same two trees is the
  // answer to "what does this commit change at this path", and `0` added is the only
  // reading that excuses.
  const counts = await ask(facts, numstatArgv(tip, commit), printedNumstatRows);
  if (counts.kind === "not-a-repository") return { problem: identityProblem(commit) };
  if (counts.kind !== "ok") return { answer: doubt(counts.doubt) };
  const added = pathsWithAddedLines(counts.stdout);
  if (added === undefined) return { answer: doubt("unreadable") };
  const excusable = new Set<string>();
  for (const path of paths) if (!added.has(path)) excusable.add(path);
  return { answer: { excusable } };
}

/** The argv of step 1: the paths whose content differs, one per line. */
export function treeDiffArgv(tip: string, commit: CommitOid): string[] {
  return [
    IDENTITY_DIFF_SUBCOMMAND,
    NO_RENAMES_FLAG,
    NAME_ONLY_FLAG,
    tip,
    commit,
    PATH_SEPARATOR,
  ];
}

/** The argv of step 2: the per-path added/deleted counts of the same two trees. */
export function numstatArgv(tip: string, commit: CommitOid): string[] {
  return [
    IDENTITY_DIFF_SUBCOMMAND,
    NO_RENAMES_FLAG,
    NUMSTAT_FLAG,
    tip,
    commit,
    PATH_SEPARATOR,
  ];
}

/** The problem of a scan whose reads contradict each other — a category, no text. */
function identityProblem(commit: CommitOid): ScanProblem {
  return {
    location: LOCATION,
    // No path, no ref, no git text, no term: the category of what broke and which
    // commit it broke on are all a refusal of this read may carry.
    reason: `the identity of the added lines could not be classified for commit ${commit.slice(0, 9)} of the range`,
  };
}

/** Every commit scanned, under one doubt. */
function doubtAll(
  commits: readonly CommitOid[],
  doubt: IdentityDoubt,
): Map<CommitOid, IdentityAnswer> {
  const answers = new Map<CommitOid, IdentityAnswer>();
  for (const commit of commits) answers.set(commit, { excusable: new Set<string>(), doubt });
  return answers;
}

/** Nothing excused, and the category that says why. */
function doubt(doubt: IdentityDoubt): IdentityAnswer {
  return { excusable: new Set<string>(), doubt };
}

/** One read's outcome, narrowed to the three shapes its caller branches on. */
type Outcome =
  | { kind: "ok"; stdout: string }
  | { kind: "doubt"; doubt: IdentityDoubt }
  | { kind: "not-a-repository" };

/**
 * One bounded argv read of git, classified fail closed.
 *
 * `accept` is what makes an outcome an ANSWER rather than a string, and it is the
 * reason a doubt can never be satisfied by a stdout that carried nothing: a row of a
 * shape git does not print, and a numstat listing with no rows, are rejected here.
 * A killed child, a non-zero exit, and text on standard error are reads that did not
 * answer, whatever they left on the out stream.
 */
async function ask(
  facts: IdentityFacts,
  argv: string[],
  accept: (stdout: string) => boolean,
): Promise<Outcome> {
  try {
    const out = await facts.exec("git", {
      argv,
      cwd: facts.cwd,
      timeout: facts.timeoutMs ?? PUSH_SCAN_TIMEOUT_MS,
      maxBuffer: facts.maxBuffer ?? PUSH_SCAN_MAX_BUFFER,
    });
    const o = out as { killed?: unknown; signal?: unknown; stderr?: unknown };
    if (o.killed === true || (o.signal !== undefined && o.signal !== null)) {
      return { kind: "doubt", doubt: "unreadable" };
    }
    if (typeof o.stderr === "string" && o.stderr.trim() !== "") {
      return { kind: "doubt", doubt: "unreadable" };
    }
    if (!accept(out.stdout)) return { kind: "doubt", doubt: "unreadable" };
    return { kind: "ok", stdout: out.stdout };
  } catch (err) {
    // A read that printed too much for its buffer is not a read that printed
    // nothing: it excuses nothing, and it is never re-issued at the same bound.
    if (isListingOverflow(err)) return { kind: "doubt", doubt: "unreadable" };
    // git's documented words for a directory that is no repository. Read from the
    // rejection's shape only — its text is never repeated anywhere — because the
    // caller decides which way it points.
    if (gitSaysNotARepository(err)) return { kind: "not-a-repository" };
    return { kind: "doubt", doubt: "unreadable" };
  }
}

/** Did the rejection carry git's own "this is not a repository" wording? */
function gitSaysNotARepository(err: unknown): boolean {
  const stderr = (err as { stderr?: unknown } | null)?.stderr;
  if (typeof stderr !== "string") return false;
  return /not a git (?:repository|repo)/i.test(stderr);
}

/** Did the tip read print an object id and nothing else? */
function isObjectId(stdout: string): boolean {
  return /^[0-9a-f]{40,64}$/.test(stdout.trim());
}

/** Did the numstat read print at least one row of the shape git prints? */
function printedNumstatRows(stdout: string): boolean {
  return numstatRows(stdout).length > 0;
}

/** A numstat count: a line count, or `-` for a path git treats as binary. */
const NUMSTAT_COUNT = /^(?:\d+|-)$/;

/** The `--numstat` rows, as `[added, deleted, path]` triples. */
function numstatRows(stdout: string): [string, string, string][] {
  const rows: [string, string, string][] = [];
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    const parts = trimmed.split("\t");
    if (parts.length < 3) continue;
    const added = parts[0] ?? "";
    const deleted = parts[1] ?? "";
    const path = parts.slice(2).join("\t");
    if (path === "") continue;
    if (!NUMSTAT_COUNT.test(added) || !NUMSTAT_COUNT.test(deleted)) continue;
    rows.push([added, deleted, path]);
  }
  return rows;
}

/**
 * The paths whose numstat row carries ADDED lines.
 *
 * `0` added means the destination's content at this path is what this commit holds:
 * the patch's `+` lines for it are re-emitted text. A binary row (`-`) is a path
 * whose content changed and counts as added — content git will not count is content
 * this scan has not been told is unchanged.
 */
function pathsWithAddedLines(stdout: string): Set<string> | undefined {
  const rows = numstatRows(stdout);
  if (rows.length === 0) return undefined;
  const added = new Set<string>();
  for (const [count, , path] of rows) {
    if (count === "0") continue;
    added.add(path);
  }
  return added;
}

/** Whole lines, trimmed, no blanks. */
function splitRows(out: string): string[] {
  return out
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
}
