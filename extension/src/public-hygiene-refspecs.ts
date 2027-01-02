/**
 * public-hygiene-refspecs — the refspec half of the push scan (#1788): what a
 * `git push` command says it publishes, and the commits it therefore names.
 *
 * Split from `public-hygiene-push.ts` along the seam AGENTS.md §12 asks for:
 * that module answers "what text does this push put in front of the world" and
 * owns the git reads; this one answers "what did the command NAME" and owns the
 * command's grammar. The two rules change for different reasons — a git push
 * option someone adds, versus a denylist tier — and a file that holds both grows
 * whenever either does.
 *
 * ## The reader is the range
 *
 * `git push` publishes what its refspecs name, and the agent writes those — not
 * what this clone has checked out. `pushRefspecs` reads the arguments after the
 * remote (skipping options), `resolveSrcs` turns each source into a commit, and
 * `refspecSource` strips the force flag and the destination half. A source that
 * does not resolve REFUSES: "I could not work out what you are pushing" is not
 * "what you are pushing is clean".
 *
 * ## Deletions
 *
 * Git's own semantics, cited because the scan has to agree with them rather than
 * guess: under `-d`/`--delete` EVERY listed ref is deleted — the option is the
 * same as prefixing each refspec with a colon — so its operands are names to
 * remove, never revisions to resolve. And git REFUSES to combine `--delete` with
 * `--all`/`--branches`/`--mirror`/`--tags` ("cannot use --all with --delete"),
 * so the two can never mean one push.
 *
 * The scan takes the conservative reading of both facts: `--delete <refs...>`
 * publishes nothing and is skipped, but `--delete` appearing TOGETHER with a
 * selector does not short-circuit — the selector is still read. A command git
 * would refuse publishes nothing either way, so the extra read costs a git call
 * and can only ever refuse something that was never going to publish;
 * short-circuiting on `--delete` first would hide a dirty branch behind a flag
 * combination that merely has not been typed yet — the same failure shape as
 * inferring the range from HEAD instead of from the command.
 */

import {
  expandRawRedirects,
  markPushWordsNormalized,
  protectRawQuotedRedirects,
  pushWordsAreNormalized,
  withoutRedirects,
} from "./bash-redirects.ts";
import { publishCommandLines } from "./public-hygiene-command.ts";
import { type ListingReader, listCommits } from "./public-hygiene-listing.ts";
import { pushSourceDiagnostic, pushSourceRefusal } from "./public-hygiene-push-source.ts";
import type { PushScanDeps } from "./public-hygiene-push.ts";
import { readCommitOidOnceMore } from "./public-hygiene-read-retry.ts";
import { looksLikeRemoteUrl, pushOptionGluedValue } from "./public-hygiene-remote.ts";
import { PUSH_SCAN_MAX_BUFFER, PUSH_SCAN_TIMEOUT_MS } from "./public-hygiene-scan.ts";
import { isGitProgramWord, walkGitGlobals } from "./public-hygiene-target.ts";

/** How a push names "every local branch" / "every tag". */
const ALL_BRANCHES_FLAGS = new Set(["--all", "--branches", "--mirror"]);
const ALL_TAGS_FLAGS = new Set(["--tags"]);

/**
 * Push options that take a value as a SEPARATE word — the one case where the
 * word after a flag is not a refspec, and the reason a flag cannot simply be
 * "anything beginning with `-`". `-o`/`--push-option` carry an arbitrary
 * string, `--repo` names the remote and `--receive-pack`/`--exec` name a
 * program or path, so each swallows its operand and the scan must swallow it
 * too or the value is resolved as a revision — and an unresolvable value is a
 * refusal, which would refuse a routine `push -o ci.skip`.
 *
 * `--force-with-lease` and `--signed` are deliberately NOT here: git reads
 * their value only in the `=`-attached form, so a following bare word is a
 * refspec and must stay one.
 */
const VALUE_OPTIONS = new Set(["-o", "--push-option", "--repo", "--receive-pack", "--exec"]);

/** The deletion switches: see this module's header for git's semantics. */
const DELETE_FLAGS = new Set(["-d", "--delete"]);

/**
 * The refspecs of a `git push`, as the command wrote them.
 *
 * The push verb and the remote name are the two anchors a refspec sits after;
 * both arrive as data from the caller rather than as literals here (see
 * `PushScanDeps.pushVerb`). After the remote, a flag is dropped and anything
 * else is a refspec — a rule that needs no table of git's push options except
 * for one case: an option whose value is a SEPARATE word (`-o ci.skip`,
 * `--repo origin2`) is a flag plus its operand, and treating that operand as a
 * refspec makes the scan resolve `ci.skip` as a revision and refuse a push that
 * publishes nothing dirty. `VALUE_OPTIONS` is that short table, kept short on
 * purpose: `--force-with-lease` and `--signed` take their value only with `=`,
 * so their follower stays a refspec and belongs to the general rule.
 *
 * `--all`/`--branches`/`--mirror` mean every local branch and `--tags` every
 * tag; they become category selectors rather than a refspec the scan would then
 * try to resolve as a revision.
 */
export function pushRefspecs(
  rawWords: readonly string[],
  pushVerb: string,
  remoteNames: ReadonlySet<string>,
): { refspecs: string[]; branches: boolean; tags: boolean; deletes: boolean } {
  const words = pushWordsAreNormalized(rawWords)
    ? [...rawWords]
    : withoutRedirects(expandRawRedirects(protectRawQuotedRedirects(rawWords)), true);
  const refspecs: string[] = [];
  let branches = false;
  let tags = false;
  let deletes = false;
  const at = pushVerb === "" ? -1 : words.indexOf(pushVerb);
  if (at < 0) return { refspecs, branches, tags, deletes };
  // Two passes, because a selector can sit BEFORE the remote (`--all origin`,
  // the form git itself documents) and a refspec cannot: asking the selector
  // question of the whole tail and the refspec question only of the part after
  // the remote is what keeps `--all` a selector there while an argument that
  // merely looks like a remote name (`git@github.com:o/r.git`) is not the
  // anchor. Options never depend on position, refspecs always do.
  for (const w of words.slice(at + 1)) {
    if (ALL_BRANCHES_FLAGS.has(w)) branches = true;
    else if (ALL_TAGS_FLAGS.has(w)) tags = true;
    else if (DELETE_FLAGS.has(w)) deletes = true;
  }
  let seenRemote = false;
  for (let i = at + 1; i < words.length; i++) {
    const w = words[i] ?? "";
    // A GLUED option (`--repo=<url>`, `-o=<v>`) is an option word: it never
    // anchors the remote and never becomes a refspec. Without this the first
    // word of `git push --repo=<url> feature/x` was neither anchor nor refspec,
    // `seenRemote` never turned, and the refspec list came back empty — which the
    // caller reads as "the command names no range" and resolves as HEAD, scanning
    // commits this push does not publish (#1820).
    const glued = pushOptionGluedValue(w);
    if (glued !== undefined) {
      // A glued `--repo=<value>` whose value git resolves as a remote ANCHORS
      // the push: the value is the destination, exactly as in the two-word form
      // below (#1820 — this branch used to anchor only when the reader happened
      // to recognise the value, and the two readers disagreed about which word
      // was the remote).
      if (w.startsWith("--repo") && (remoteNames.has(glued) || looksLikeRemoteUrl(glued))) {
        seenRemote = true;
      }
      continue;
    }
    if (!seenRemote) {
      // The remote anchor never consumes a word, and an option's operand is
      // never it: `git push --repo origin2 origin main` names `origin2` as a
      // VALUE, and adopting it as the anchor would leave `origin` — a real
      // remote name — to be scanned as the refspec. A URL anchors it too: the
      // push-to-URL form publishes just as much as a named remote does, and the
      // words after it are its refspecs.
      //
      // `--repo` is the one flag that is ANCHOR and operand at once (#1820): git
      // resolves its value as the remote, so when that value is a URL or a name
      // this clone has, it anchors the push and consumes its own word. Read the
      // same way as the glued form above and as `pushRemoteName` reads it, so the
      // anchor and the destination cannot disagree about which word is the remote
      // — and so the refspec after it is not mistaken for a second remote to
      // resolve (`--repo <url> main` publishes `main`, not `main` plus nothing).
      if (w === "--repo") {
        const value = words[i + 1] ?? "";
        if (remoteNames.has(value) || looksLikeRemoteUrl(value)) {
          seenRemote = true;
          i += 1;
        }
        continue;
      }
      if (!w.startsWith("-") && (remoteNames.has(w) || looksLikeRemoteUrl(w))) seenRemote = true;
      continue;
    }
    if (w.startsWith("-")) {
      // `-o ci.skip`: the option's operand is its value, not a refspec.
      if (VALUE_OPTIONS.has(w)) i++;
      continue;
    }
    refspecs.push(w);
  }
  return { refspecs, branches, tags, deletes };
}

/** The commit list the scan asks git for, plus why it could not be built. */
export interface ResolvedSrcs {
  commits: string[];
  problem?: string;
  /**
   * `problem` is a complete refusal rather than a clause, so the renderer prints it
   * verbatim: the source-resolution sentence names the failing read and carries a
   * push-specific remedy, neither of which the generic unreadable refusal supplies.
   */
  selfRefusal?: boolean;
  detail?: string;
}

/**
 * Every source the command names, resolved to a commit — fail-closed.
 *
 * Each source is stripped of a leading `+` (the force flag) and of its `:dst`
 * half; an empty source is a branch deletion, which publishes no commits and is
 * skipped. Resolution is `rev-parse --verify --quiet <src>^{commit}` in argv
 * form (the revision suffix is appended by the shared read rather than taken from
 * the text it is asked about, so a source cannot grow a `--` into the git argv);
 * anything that does not print a commit object id is refused, so a typo, a ref that
 * is not there and a git that could not be asked all stop the push rather than
 * reporting a range nobody resolved.
 */
export async function resolveSrcs(
  deps: PushScanDeps,
  git: (args: string[]) => Promise<string>,
  names: string[],
): Promise<ResolvedSrcs> {
  const timeout = deps.timeoutMs ?? PUSH_SCAN_TIMEOUT_MS;
  const maxBuffer = deps.maxBuffer ?? PUSH_SCAN_MAX_BUFFER;
  const pushVerb = deps.pushVerb ?? "";
  const words = splitPushWords(deps.command ?? "", pushVerb);
  const parsed = pushRefspecs(words, pushVerb, new Set(names));
  // THE RANGE IS UNLOCATABLE, NOT EMPTY. No verb word in the words this reader read
  // means nothing anchored the refspec list, so the branches below would take the
  // no-refspec shape and resolve HEAD — the clone's checked-out branch, in a tree
  // another reader picked, read out as "clean" for a command that publishes
  // something else. The scan refuses instead; the caller (`scanPushRange`) raises the
  // same sentence earlier for a command with no locatable push segment at all, and
  // this is the arm that still catches a command whose segment exists but whose verb
  // some git global made unknowable (#2168).
  if (pushVerb === "" || words.indexOf(pushVerb) < 0) {
    return { commits: [], problem: "the push command could not be parsed" };
  }
  const selector = parsed.branches || parsed.tags;
  if (parsed.deletes && !selector) {
    // `-d`/`--delete` removes refs on the remote: under git's rules EVERY
    // listed ref is deleted (the option is the same as a leading colon on each
    // refspec), so nothing leaves this clone and its operands are names to
    // delete rather than revisions to read. Resolving them would refuse the
    // deletion of a branch that is already gone — a routine `git push origin
    // --delete stale` read as "could not resolve the push source" — so the scan
    // asks no question and reports nothing.
    return { commits: [] };
  }
  if (parsed.refspecs.length === 0 && !parsed.branches && !parsed.tags) {
    // No refspec and no selector: the shapes that take their range from HEAD. A
    // `--delete` with an operand is NOT one of them — `origin --delete gone`
    // carries `gone`, and treating it as "nothing named" would resolve HEAD and
    // scan commits this push does not publish, which is a range nobody is
    // sending read as if it were. Bare push and `push <remote>` are the cases
    // that publish HEAD because the command names no range at all.
    return resolveOne(
      deps,
      timeout,
      maxBuffer,
      "HEAD",
      "the commits to be pushed could not be resolved",
    );
  }
  // With `--delete` AND a selector this is a command git itself refuses (it will
  // not delete every branch), so the push cannot happen — but the scan still
  // reads what the selector names. Defence in depth, not a second opinion on the
  // verdict: a delete publishes no commit either way, so scanning can only ever
  // refuse what was never going out, while short-circuiting on `--delete` would
  // put a flag before the truth about the commits.
  //
  // The operands are dropped here because under `--delete` git reads EVERY
  // listed ref as a deletion, and `--not --remotes` in the caller subtracts the
  // already published half of what the selector lists.
  if (parsed.deletes && selector) {
    const deleted: string[] = [];
    for (const sel of [parsed.branches ? "--branches" : "", parsed.tags ? "--tags" : ""]) {
      if (sel === "") continue;
      // The per-selector read under `--delete` is the same category listing the
      // selector arm below makes, and it fails the same way: one `rev-list` of
      // every commit a category names, at the scan's own buffer. Read in pages and
      // refused by name when a page still overflows (#2763 AC4).
      const listed = await listCommits(pageGit(git), readerFor(sel), isCommitLine);
      if (!listed.listed) {
        return {
          commits: [],
          problem: listed.failure.reason,
          selfRefusal: listed.failure.selfRefusal,
        };
      }
      deleted.push(...listed.rows);
    }
    // Empty here is NOT "the category publishes nothing": under `--delete` the
    // scan already decided to read the category, and a listing that answered no
    // commit at all is a listing it never read. Fail closed, as this arm always did
    // — the difference is the sentence now names the cause.
    if (deleted.length === 0) {
      return { commits: [], problem: "the push sources could not be listed" };
    }
    return { commits: deleted };
  }
  const sources = parsed.refspecs.map(refspecSource);
  const selectors: string[] = [];
  if (parsed.branches) selectors.push("--branches");
  if (parsed.tags) selectors.push("--tags");
  const commits: string[] = [];
  for (const src of sources) {
    // A delete (`:refs/heads/x` or `x:`) publishes nothing; ask no question.
    if (src === "") continue;
    const resolved = await resolveOne(
      deps,
      timeout,
      maxBuffer,
      src,
      "a push source could not be resolved to a commit",
    );
    if (resolved.problem !== undefined)
      return {
        commits: [],
        problem: resolved.problem,
        selfRefusal: resolved.selfRefusal,
        detail: resolved.detail,
      };
    commits.push(...resolved.commits);
  }
  for (const sel of selectors) {
    // `--all`/`--tags` name refs by category, so the category is listed rather than
    // each ref resolved: `rev-list` accepts the selector directly. The listing is
    // read in bounded pages so a clone with thousands of refs does not breach the
    // one-read buffer, and an overflowing page is a refusal naming the overflow
    // rather than the bare "could not be listed" a bound breach used to share with a
    // hang (#2763 AC4).
    const listed = await listCommits(pageGit(git), readerFor(sel), isCommitLine);
    if (!listed.listed) {
      return {
        commits: [],
        problem: listed.failure.reason,
        selfRefusal: listed.failure.selfRefusal,
      };
    }
    // A category selector is the one listing git may honestly answer with nothing:
    // a clone with no local branches (or no tags) has no commits of that category,
    // and `--not --remotes` in the caller then subtracts the whole range away. That
    // is "listed and clean", and it is scanned — it is NOT the empty answer of a
    // read that failed, which `listCommits` already reported as a failure above.
    commits.push(...listed.rows);
  }
  return { commits };
}

/** A `rev-list` row is a commit object id and nothing else. */
function isCommitLine(row: string): boolean {
  return /^[0-9a-f]{40,64}$/.test(row);
}

/** The pageable reader for one category selector (`--branches`, `--tags`). */
function readerFor(selector: string): ListingReader {
  return { prefix: ["rev-list", selector], ordered: true };
}

/**
 * The scan's git call, widened to the page read's signature.
 *
 * The scan's own `git` closure carries one buffer for every read it makes; a page
 * needs the listing module's own page bound, which is the number the overflow
 * refusal quotes. The scan's buffer stays what it is for the range reads.
 */
function pageGit(
  git: (args: string[]) => Promise<string>,
): (args: string[], maxBuffer: number) => Promise<string> {
  // The scan's closure carries one bound for every read it makes; the page bound is
  // the listing module's own and is what its refusal quotes, so it is dropped here
  // rather than threaded through four call sites for a number no page can reach.
  return (args) => git(args);
}

/** The left half of a refspec, force flag stripped; "" for a deletion. */
export function refspecSource(refspec: string): string {
  const left = refspec.split(":")[0] ?? "";
  return left.startsWith("+") ? left.slice(1) : left;
}

/**
 * The subcommand of the source-resolution read. Its FLAGS are not restated here:
 * they come off the read that ran (`OidGitAnswer.flags`), so a sentence can only
 * ever name a command the scan actually issued. Restating them here is what let
 * the refusal print `--verify` on a call that also carried `--quiet`.
 */
const SOURCE_SUBCOMMAND = "rev-parse";

/**
 * The refusal is composed from the read's own facts (subcommand, source, directory,
 * git's exit) by `public-hygiene-push-source.ts`, which is also where the leak rule
 * lives: the source is agent-authored text and a bad source name can itself be the
 * private term. Both arms go through it and both mark themselves `selfRefusal`,
 * including HEAD: the standing sentence (`problem`) still opens the refusal, so the
 * clause the no-refspec shape has always raised is still there, and `HEAD` is named
 * as the source because it is the revision the read really was asked for. Marking
 * only the typed-source arm left HEAD to the generic renderer, which prefixes
 * `The <location> ` and appended a `--body-file` tail to a sentence about a ref —
 * "The push the commits to be pushed could not be resolved."
 *
 * `--quiet` IS passed, and it is load-bearing twice over. `git-range.ts`'s
 * `refResolves` names it as the only evidence a caller has that a read was made at
 * all, and dropping it is not a wording choice: it moves the revision from `argv[3]`
 * to `argv[2]`, and the H8 pin in `test-public-hygiene-push-cwd.ts` reads `argv[3]`
 * to prove a quoted source with a space reached git whole. The peel suffix, the
 * accept predicate and every other part of the argv are as they were, and the
 * leading-dash injection guard is `git-oid-read.ts`'s.
 *
 * What `--quiet` costs is git's wording on an absent ref in a readable clone (it
 * exits 1 with an empty stderr rather than 128 with `fatal: Needed a single
 * revision`), and the sentence does not need that wording: it reports the EXIT, which
 * separates the two facts it is built to separate without reading prose. 128 itself
 * is classed as "git could not be asked", not as an absent ref — it is git's generic
 * fatal exit and the broken-clone complaints live in it.
 */
async function resolveOne(
  deps: PushScanDeps,
  timeout: number,
  maxBuffer: number,
  src: string,
  problem: string,
): Promise<ResolvedSrcs> {
  // The read of #2762: on a loaded host this call is occasionally killed by its own
  // bound, and the sentence below printed that as a missing ref. One retry of a
  // wall-clock kill, and only of one, is what the operator used to do by hand.
  const read = await readCommitOidOnceMore(deps.exec, deps.cwd, src, {
    peel: "commit",
    quiet: true,
    accept: (sha) => /^[0-9a-f]{40,64}$/.test(sha),
    timeoutMs: timeout,
    maxBuffer,
  });
  if (read.ok) return { commits: [read.oid] };
  const facts = {
    subcommand: SOURCE_SUBCOMMAND,
    flags: read.git?.flags ?? ["--verify"],
    peel: "commit" as const,
    pushVerb: deps.pushVerb ?? "",
    source: src,
    cwd: deps.cwd,
    denylist: deps.denylist,
    standing: problem,
  };
  return {
    commits: [],
    selfRefusal: true,
    problem: pushSourceRefusal(facts, read),
    detail: pushSourceDiagnostic(facts, read),
  };
}

/**
 * Every word of the push command, with shell quotes and redirects removed and
 * WITHOUT the separators between simple commands.
 *
 * A branch name may legitimately contain a space, and the shell protects it with
 * quotes — `git push origin 'feat/two words'` names ONE refspec. Splitting the
 * raw string on whitespace made that command name two, and the scan then resolved
 * `feat/two` as a revision and refused a push whose actual source it had never
 * read (H8). So the words come from the same segmenter every other reader of this
 * guard uses, which strips quotes the way bash does.
 *
 * They are then concatenated, which is what the FIRST version of this reader did
 * and what the second must not: the question this reader asks is "what words follow
 * the push verb", and a word that follows the verb only because another segment
 * began is not one of them. `git push origin b && git log --oneline -1` concatenated
 * to `… origin b git log --oneline -1`, `pushRefspecs` took `git` and `log` as
 * refspecs, the scan tried to resolve them as revisions, and a routine push
 * followed by a read was REFUSED (and a chain whose tail happened to name a real
 * ref would have scanned the wrong commits). So the concatenation is stopped at the
 * segment that carries git's push verb — the same one `ownPushSegment` answers for
 * and {@link pushSegmentCount} counts.
 *
 * The lines come from {@link publishCommandLines}, the wrapper-stripped reading
 * every other reader of this scan shares, not from the raw segmenter. Reading the
 * raw one was the fail-OPEN: for `xargs git push` the wrapper word sat in front of
 * the git words, so the word at git's verb position was `xargs`, the refspec reader
 * found no push, `resolveSrcs` got no refspecs and resolved HEAD — a range the
 * command never named — while `xargs git push origin <branch>`, whose refspec
 * survived the wrapper word, was correctly refused. One family, two answers
 * (#2168).
 */
export function splitPushWords(command: string, pushVerb = ""): string[] {
  const lines = publishCommandLines(command, true);
  const at = pushVerb === "" ? -1 : lines.findIndex((argv) => pushVerbAt(argv, pushVerb) >= 0);
  const words: string[] = [];
  // Without a verb to anchor on there is no segment to stop at, and the whole
  // command is the only answer this reader can give — the shape `directPushTarget`
  // asks of it when it wants the destination of a command whose verb position some
  // git global made unknowable.
  for (const argv of at < 0 ? lines : [lines[at] as string[]]) {
    for (const w of argv) {
      if (w !== "") words.push(w);
    }
  }
  markPushWordsNormalized(words);
  return words;
}

/**
 * Where this segment's git takes the push verb, or -1 when it is not a git push
 * segment. The verb must sit past the end of git's pre-verb globals (the one
 * walker in `public-hygiene-target.ts`), so a branch or remote NAMED `push` is not
 * the verb.
 */
function pushVerbAt(argv: readonly string[], pushVerb: string): number {
  if (pushVerb === "") return -1;
  const prog = argv[0] ?? "";
  if (prog.includes(" ") || !isGitProgramWord(prog)) return -1;
  const walk = walkGitGlobals(argv);
  if (walk.refused) return -1;
  return argv[walk.end] === pushVerb ? walk.end : -1;
}
