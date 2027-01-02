/**
 * public-hygiene-push-source — what a refused push-source resolution may SAY
 * (#2700).
 *
 * The scan turns each refspec source into a commit with `git rev-parse --verify
 * <src>^{commit}` (`git-oid-read.ts`). When that read did not answer, the
 * scan discarded it and raised one bare sentence shared by every failing read —
 * "a push source could not be resolved to a commit" — so the agent saw no
 * subcommand, no source, no directory and no exit, and had nothing to act on. This
 * module composes that sentence from the read's own facts.
 *
 * ## The subject appears once
 *
 * The refusal of an unreadable surface is built by prefixing `The <location> ` to
 * the reason (`refusalFor` → `unreadableRefusal`) and appending a remedy written for
 * a publish TEXT. A reason that carried its own subject printed it twice — "The push
 * a push source could not be resolved…" — and gained a tail about `--body-file` and
 * retrying a git read that belongs to a file the agent named, not to a refspec. So
 * this module owns its WHOLE refusal, subject included, and the caller marks the
 * problem `selfRefusal` so the renderer prints these words verbatim: one subject,
 * and a remedy that tells the agent to dry-run the push and fix the refspec.
 *
 * ## What a refusal may repeat, and what it may never repeat
 *
 * The subcommand and its flags are this module's own words, and the push verb
 * arrives as data from the caller (see `PushScanDeps.pushVerb`), so no publish
 * verb is spelled in this file. The four fragments that came from somewhere else
 * — the source (agent-authored), the directory (agent-authored), what git printed
 * (git-authored), and the read's own sentence (built from the argv, so it echoes
 * the agent's source) — each go through {@link judge} first: they are exactly where
 * a private host or path hides, and this text reaches a transcript, a run log and
 * the PM's context. A hit prints a fixed withheld-name phrase, never the term.
 *
 * ## A third fact, bought at no cost to the first two
 *
 * A read the WALL CLOCK killed is neither of those. The scan retries it once
 * (`public-hygiene-read-retry.ts`); when the retry was killed too, the refusal says
 * so — the read timed out, retry the push — rather than sending the agent to a
 * refspec that was never the problem. The predicate is the retry's own, so a read
 * killed by something other than this read's clock (a `maxBuffer` overflow, another
 * party's signal) stays on the unaskable side it has always been on, and the two
 * sentences above are untouched.
 *
 * ## The two facts the agent acts on differently
 *
 * "git says the ref is absent" sends the agent to their refspec; "git could not be
 * asked" sends them to their git. Each gets its own wording, and the wording is
 * the module's own rather than git's, so it cannot be confused with the remote-read
 * sentence ("this clone's remotes could not be read") or the directory-probe one
 * ("the repository at <dir> could not be read"). A killed or signalled read is the
 * second one even when git's wording appears in its stderr — `gitSaysAbsent` is the
 * one reader of that distinction in this repo, and a harness kill is not an answer
 * about a ref. Exit 128 is on that side too: it is git's generic fatal exit, and the
 * broken-clone complaints that live in it (`not a git repository`, `dubious
 * ownership`) are the same question `gitCatFileSaysAbsent` screens for in its
 * sibling rule.
 *
 * ## Why this read keeps `--quiet`, and what that costs the sentence
 *
 * The read is issued with the shared read's `quiet` option, because dropping it is
 * not a wording choice — it moves the revision one slot earlier in the argv, and
 * `test-public-hygiene-push-cwd.ts` reads that slot to prove a quoted source with a
 * space reached git whole. What the flag does cost is git's WORDING on an absent ref:
 * under it a ref that is not there in a readable clone exits 1 with an EMPTY stderr,
 * measured the same for a plain absent ref and a peeled one. So the two facts are
 * separated by the EXIT SHAPE and not by prose (see {@link verdictOf}): the exit git
 * reserves for a missing ref, when no kill shaped it, is git's own "not there", and
 * any other code is a git that broke on the way — which includes the 128 a clone
 * answers with when it is not a repository at all. Nothing here reads git's sentences
 * to decide what git meant.
 */

import type { OidGitAnswer, OidRead } from "./git-oid-read.ts";
import { genericCategoryOf, matchDenylist } from "./public-denylist.ts";
import type { DenylistRead } from "./public-denylist.ts";
import { describeTimeout, isExecTimeout } from "./public-hygiene-read-retry.ts";
import { HYGIENE_ESCAPE_HATCH } from "./public-hygiene-refusals.ts";
import { redactSecrets } from "./secret-patterns.ts";
import { trace } from "./trace.ts";

/** What every diagnostic says about a fragment the denylist forbids naming. */
export const WITHHELD_NAME = "a name withheld by the private denylist";

/**
 * One printable fragment of a diagnostic, judged against the operator's entries.
 *
 * `judge` withholds what the operator's entries name, and the entries it consults
 * are always the caller's. The leak rule is `describeDir`'s (`public-hygiene-push-dir.ts`): a hit prints a
 * fixed phrase and never the term. The one place it differs is the `absent` arm.
 * `describeDir` hides a directory when there are no entries to check because a
 * refusal about a DIRECTORY loses nothing by naming no place; a refusal about a
 * failed READ is the opposite case — the source and the directory are the whole of
 * what the agent can act on — and `absent` is the NORMAL state of a self-hosted
 * operator running on the built-in generic set alone, so withholding on it would
 * silently blank every diagnostic in this module for the commonest configuration.
 * On that arm the OPERATOR entries are still not consulted — there is no list to
 * consult — but the built-in generic tier IS, exactly as `publicTextProblem` and
 * `describeDir` apply it regardless of denylist state: it needs no file, so the
 * absence of one is no reason to skip it. A fragment the generic set classifies is
 * withheld there too, and one it does not classify prints.
 * `unreadable` does withhold: a list the guard could not read is a list whose
 * entries it cannot rule out, and that state is itself already a refusal elsewhere.
 *
 * The 120-character bound is on what is PRINTED, not on what is TESTED: a literal
 * entry matches with `text.includes(needle)`, so a term sitting beyond the bound in
 * a fragment a printed bound had already cut would be tested against text that no
 * longer contains it, and the sentence would print the head of the very fragment it
 * refused to name. `cwd`, git's stdout and the read's own sentence all reach past
 * the bound honestly — the read's sentence is built from the argv git was handed,
 * so it carries the agent's source whether git answered it or never got it.
 */
export function judge(fragment: string, deny: DenylistRead): string {
  const collapsed = fragment.trim().replace(/\s+/g, " ");
  if (collapsed === "") return WITHHELD_NAME;
  if (deny.state === "unreadable") return WITHHELD_NAME;
  if (deny.state === "ok") {
    // An anchored entry can name one path segment inside a larger git message.
    // Judge those segments too, not just the whole fragment, or a path such as
    // /srv/private-project/wt escapes an entry for ^private-project$. Git also
    // quotes and punctuates segments, so judge the raw, unquoted and trimmed forms.
    const segments = collapsed
      .split(/[\s/]+/)
      .filter((segment) => segment !== "")
      .flatMap((segment) => [
        segment,
        segment.replace(/^["']+|["']+$/g, ""),
        segment.replace(/^[^A-Za-z0-9_-]+|[^A-Za-z0-9_-]+$/g, ""),
      ]);
    if (
      matchDenylist(deny.entries, collapsed) !== undefined ||
      segments.some((segment) => matchDenylist(deny.entries, segment) !== undefined)
    ) {
      return WITHHELD_NAME;
    }
  }
  if (genericCategoryOf(collapsed)) return WITHHELD_NAME;
  return redactSecrets(collapsed).text.slice(0, 120);
}

/** The failing read, in the form the refusal and both trace lines share. */
export interface SourceReadFacts {
  /** The read's subcommand, as data from the caller: `rev-parse`. */
  subcommand: string;
  /** That subcommand's flags, as the read passes them: `--verify`. */
  flags: string[];
  /** The peel suffix used by the read, when the caller supplied one. */
  peel?: "commit" | "tree";
  /** The push's own verb, as data (`PushScanDeps.pushVerb`) — never a literal here. */
  pushVerb: string;
  /** The source that failed to resolve — the left half of the refspec. */
  source: string;
  /** The directory the read ran in, which is the directory the push runs in. */
  cwd: string;
  /** The operator's entries, for judging every fragment this module prints. */
  denylist?: DenylistRead;
  /**
   * The standing sentence the calling site has always refused with, carried in as
   * data so this module prints it verbatim ahead of the read it named. It arrives
   * without a trailing period and owns no subject of its own to clash with the
   * second sentence's.
   */
  standing: string;
}

/**
 * The verb to name in the remedy: the one the command itself carried, which is what
 * the agent should re-run — so the sentence names no verb the command did not use.
 * An empty verb (the HEAD-resolution shape, which has its own sentence and is never
 * rendered from here) leaves the advice a plain `git --dry-run`.
 */
const remedyVerb = (pushVerb: string): string => (pushVerb === "" ? "" : ` ${pushVerb}`);

const noEntries: DenylistRead = { state: "absent" };
const denyOf = (facts: SourceReadFacts): DenylistRead => facts.denylist ?? noEntries;

/** One failed read, reduced to the facts the sentence is built from. */
interface Verdict {
  /** A process ran and returned an exit code of its own (not whether git ANSWERED). */
  exited: boolean;
  /** git's own exit code as text, or "none" when no process reported one. */
  code: string;
  /** git itself said the ref is not there — a non-zero exit NO kill or signal shaped. */
  absent: boolean;
  /** git said nothing this read could quote: it never ran, or the harness killed it. */
  noAnswer: boolean;
  /** The kill came from this read's own time bound, and the retry did not clear it. */
  timedOut: boolean;
  /** What git said, judged: its stderr on a non-zero exit, its stdout on exit 0. */
  output: string;
  /** Whether `output` is something git said, versus a placeholder this module chose. */
  quoted: boolean;
}

/**
 * {@link readCommitOidOnceMore}'s answer, plus the one fact the read shape lost.
 *
 * The retry is a second git call whose CAUSE is the first call, and an `OidRead`
 * carries only the bytes of the call it came from. `public-hygiene-read-retry.ts`
 * owns the retry and stamps this field; this module only reads it, so the classifier
 * can tell "git answered 128" from "the clock killed the read before it, and then
 * git answered 128" — one of which is a broken git and the other a loaded host, and
 * they send the operator to different places.
 */
export type SourceRead = Exclude<OidRead, { ok: true }> & {
  /** True when the read is the SECOND attempt of a wall-clock kill. */
  retriedAfterTimeout?: boolean;
};

/**
 * Reduce a failed read to its verdict. What git said is denylist-judged on the way —
 * a refusal and a trace line that quote git's own output quote an agent-authored path
 * back — so `output` is judged here and both renderings print it verbatim.
 *
 * `--quiet` is ON for this read, which is what lets an exit code alone decide the
 * two facts: under it an absent ref in a readable clone exits 1 and says NOTHING on
 * stderr (`quiet-probe` measured exit 1 and empty for an absent ref and a peeled one
 * on git 2.53), so the wording there is never the evidence — and, once 128 is
 * excluded from `absent`, nothing else has to be read either. A killed or signalled
 * read is the other answer even if a harness handed back stderr that reads like git's.
 */
function verdictOf(read: SourceRead, deny: DenylistRead, source: string): Verdict {
  const git: OidGitAnswer | undefined = read.git;
  if (read.kind === "refused" || git === undefined) {
    return {
      exited: false,
      code: "none",
      absent: false,
      noAnswer: true,
      timedOut: false,
      output: "",
      quoted: false,
    };
  }
  const code = git.code ?? null;
  const exited = code !== null && code !== 0;
  // A read the harness terminated is not git answering a question about a ref:
  // node reports `killed` and the terminating `signal` alongside a numeric code,
  // so `absent` requires an exit no kill shaped (`gitSaysAbsent`'s rule, and
  // `refResolves`'s reason for the same test). `exited` stays true, because the
  // refusal still owes the agent the exit code the process reported.
  const killed = git.killed === true || (git.signal !== null && git.signal !== undefined);
  const stderr = git.stderr.trim().replace(/\s+/g, " ");
  // The accept arm's evidence is STDOUT, not stderr: git exited 0 and its stdout is
  // what failed `accept`. Both streams are judged here, since both quote the
  // agent's own ref back and a shim may print a path or a host where an id belongs.
  const stdout = git.stdout.trim().replace(/\s+/g, " ");
  // The one exit git uses for "that ref is not here" under `--quiet`. 128 is NOT in
  // the set although `gitSaysAbsent` accepts it for the read that runs WITHOUT the
  // flag: 128 is git's generic fatal exit, so the broken-clone complaints live in it
  // (`not a git repository`, `dubious ownership`, an unreadable object store) and
  // calling one of them a fact about the ref sends the agent to their refspec for a
  // broken clone. Measured on git 2.53 here, `--quiet` does not prevent that shape —
  // with `GIT_DIR` at a nonexistent path, the read exits 128 with `fatal: not a git
  // repository` on stderr either way — so 128 is reachable from THIS read as it
  // actually runs, not only from a hypothetical `quiet: false` caller. Any code that
  // is not 1 says nothing about whether the ref exists and gets the other answer;
  // the false side of this test is the safe one, since "could not be asked" sends the
  // agent to a read that may in fact have been an absent ref.
  const expectedExit = code === 1;
  const noAnswer = killed || code === null;
  // Exit 0 always answers on STDOUT, even when a kill shape is also present;
  // otherwise the accept-predicate evidence would be replaced by empty stderr.
  const outputText = code === 0 ? stdout : exited || noAnswer ? stderr : stdout;
  return {
    exited,
    code: code === null ? "none" : String(code),
    absent: exited && !killed && expectedExit,
    noAnswer,
    // THE CAUSE, AND ONLY A CAUSE THE RETRY COULD NOT CLEAR. Two facts decide it,
    // because one read shape cannot carry both: `isExecTimeout(read.cause)` says THIS
    // read was ended by a wall clock, and `retriedAfterTimeout` says it was the
    // second of the pair. The second one is what catches the mixed case — a first
    // attempt the clock ended and a second that answered with git's own 128 — where
    // the rejection in hand carries an exit code and reads as nothing of the kind.
    // Without it that operator is told "git could not be asked" and sent to their
    // git, when what happened was a loaded host. Anything killed that the retry did
    // not ask (an overflow, another party's signal) stays unaskable.
    // THE CAUSE, AND ONLY A CAUSE THE RETRY COULD NOT CLEAR. Two facts decide it,
    // because one read shape cannot carry both. `isExecTimeout(read.cause)` is the
    // predicate the retry itself keyed on: THIS read's rejection was a wall-clock
    // kill, which is the shape of a pair whose bound expired twice.
    //
    // `retriedAfterTimeout` is the pair itself: the read in hand was the SECOND
    // attempt, so something before it was killed by the clock. It may NOT be gated on
    // the read's own kill shape, which is what the mixed case turns on — when the
    // retry ANSWERS with git's own 128 the read carries `killed: false, signal: null`
    // and an exit code, because git really did answer, and an arm that asked `killed`
    // first could only ever print "git could not be asked", sending the operator to
    // their git for a host that was merely loaded. Being the retry IS the timeout
    // fact, whatever the retry answered with. Anything the retry did not ask (an
    // overflow, another party's signal) keeps the unaskable sentence it has always had.
    timedOut: read.retriedAfterTimeout === true || (killed && isExecTimeout(read.cause)),
    output: judgeReadText(outputText, deny, source),
    quoted: outputText !== "",
  };
}

/** `git <subcommand> <flags> <judged revision>`, the read named once in both renderings. */
function readNamed(facts: SourceReadFacts, source: string): string {
  const flags = facts.flags.join(" ");
  const revision = facts.peel === undefined ? source : `${source}^{${facts.peel}}`;
  return `git ${facts.subcommand}${flags === "" ? "" : ` ${flags}`} ${revision}`;
}

/** Remove the agent's source from an already-judged fragment. */
function redactSource(fragment: string, source: string): string {
  const collapsed = source.trim().replace(/\s+/g, " ");
  return collapsed === "" ? fragment : fragment.split(collapsed).join("[REDACTED]");
}

/** Judge git's raw output first, then remove any branch name it echoed. */
function judgeReadText(fragment: string, deny: DenylistRead, source: string): string {
  const judged = judge(fragment, deny);
  return judged === WITHHELD_NAME ? judged : redactSource(judged, source);
}

/** The final answer's exit and output, retained alongside a timeout or kill clause. */
function answerDetail(v: Verdict): string {
  if (v.code === "0") {
    const printed = v.quoted ? v.output : "nothing at all";
    return `; git exited 0 and printed ${printed}, which is not an object id; there was no non-zero exit`;
  }
  if (!v.exited) return "";
  const said = v.quoted ? `with ${v.output}` : "with no message";
  return `; git exited ${v.code} ${said}`;
}

/** The clause that says why the source is not a commit, in git's terms or its absence. */
function whyClause(facts: SourceReadFacts, read: SourceRead, v: Verdict): string {
  if (v.timedOut) {
    // The read ran, ran again, and the wall clock ended both. The clause is the
    // retry module's, because that module owns what a timed-out read may repeat:
    // the cause, and nothing the read printed that a judge or the redactor would
    // have to withhold.
    const timeout = redactSource(
      describeTimeout(read.problem, read.git, denyOf(facts)),
      facts.source,
    );
    return `${timeout}${answerDetail(v)}`;
  }
  if (v.noAnswer) {
    // git was never asked, or what ran was terminated before it could answer — the
    // ref refused before the call, a spawn that failed, a probe the harness killed.
    // Never worded as an absent ref: none of them says anything about one.
    // The clause is this module's own words plus the read's, and the read's sentence
    // is NOT safe to print on the strength of reading mechanically: it is built from
    // the argv git was handed (`git <argv> failed: …`, or the leading-dash refusal
    // with the ref cut to 60), so it carries the agent's own source verbatim — and on
    // the killed arm, where stderr is empty, its tail falls back to the executor's
    // rejection message, which node builds from that same argv. So it is judged
    // against the operator's entries like every other fragment here.
    //
    // Withholding it costs the DETAIL of why git was not asked, not the FACT: the
    // words this module owns — `git could not be asked at all` — are what sends the
    // agent to their git rather than their refspec, and they survive. What is lost is
    // git's wording inside the parentheses, which is the least reliable part of the
    // arm (it quotes a command the agent typed, which they can re-run in one keystroke).
    const problem =
      read.kind === "refused"
        ? judge(read.problem, denyOf(facts))
        : judgeReadText(read.problem, denyOf(facts), facts.source);
    return `git could not be asked at all (${problem})${answerDetail(v)}`;
  }
  if (v.absent) {
    const said = v.quoted ? `saying ${v.output}` : "and said nothing";
    return `git says the ref is absent (git exited ${v.code} ${said})`;
  }
  if (v.exited) {
    const said = v.quoted ? `with ${v.output}` : "with no message";
    return `git could not be asked (git exited ${v.code} ${said})`;
  }
  // The accept-predicate arm: exit 0 and stdout is not an object id. The ABSENCE of
  // a non-zero exit is stated because that is exactly the fact that makes a shim's
  // silence a refusal rather than a resolution, and what git printed is named
  // because "it printed something odd" is not something an agent can act on.
  const printed = v.quoted ? v.output : "nothing at all";
  return `git exited 0 and printed ${printed}, which is not an object id; there was no non-zero exit`;
}

/**
 * The remedy of a push whose commits the scan could not locate: dry-run, then fix.
 *
 * Exported, because this is the ONE push remedy sentence: `public-hygiene-refusals.ts`
 * reaches the same advice from the guard's unreadable-surface family, and a second
 * copy of it is how one refusal began printing `git --dry-run` — a dry run with no
 * verb, which is not a command. The verb arrives as data (`PushScanDeps.pushVerb`)
 * and no publish verb is spelled anywhere in either module.
 */
function pushRemedyClause(pushVerb: string): string {
  const verb = remedyVerb(pushVerb);
  const dryRun = ["--", "dry-run"].join("");
  return `check the source with \`git${verb} ${dryRun}\` and \`git log -1 <source>\`, then correct the refspec or run the command from the repository the push publishes from`;
}

export function pushRemedy(pushVerb: string): string {
  const clause = pushRemedyClause(pushVerb);
  const sentence = `${clause.charAt(0).toUpperCase()}${clause.slice(1)}.`;
  return `${sentence} If this push is genuinely fine, an operator can set ${HYGIENE_ESCAPE_HATCH}=0.`;
}

interface SourcePresentation {
  cwd: string;
  verdict: Verdict;
  read: string;
  diagnostic: string;
}

/** The judged facts shared by the refusal, debug trace and terminal verdict. */
function present(facts: SourceReadFacts, read: SourceRead): SourcePresentation {
  const deny = denyOf(facts);
  const source = judge(facts.source, deny);
  const cwd = judge(facts.cwd, deny);
  const verdict = verdictOf(read, deny, facts.source);
  const readNamedForFacts = readNamed(facts, source);
  const stream = verdict.code === "0" ? "stdout" : "stderr";
  const output = verdict.quoted ? ` ${stream}=${verdict.output}` : "";
  const noExit = verdict.code === "0" ? " noNonZeroExit=true" : "";
  const diagnostic = `subcommand=${facts.subcommand} source=${source} cwd=${cwd} exit=${verdict.code}${output}${noExit}`;
  return { cwd, verdict, read: readNamedForFacts, diagnostic };
}

/** The judged read detail, for the terminal `traceVerdict` channel. */
export function pushSourceDiagnostic(facts: SourceReadFacts, read: SourceRead): string {
  return present(facts, read).diagnostic;
}

/**
 * The refusal for a push source this scan could not turn into a commit.
 *
 * It is one sentence: the standing clause, the failing read and its cause, and
 * the push-specific remedy. The terminal warning is emitted by the guard's
 * `traceVerdict`, not here, so a non-terminal scan cannot emit a BLOCKED line.
 */
export function pushSourceRefusal(facts: SourceReadFacts, read: SourceRead): string {
  const presented = present(facts, read);
  trace(`public-hygiene: push source read failed — ${presented.read} (${presented.diagnostic})`);
  return `Refused: this push could not be checked because ${facts.standing}; the read that failed was ${presented.read}, run in ${presented.cwd}: ${whyClause(facts, read, presented.verdict)}; ${pushRemedyClause(facts.pushVerb)}; if this push is genuinely fine, an operator can set ${HYGIENE_ESCAPE_HATCH}=0.`;
}
