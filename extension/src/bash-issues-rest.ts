/**
 * bash-issues-rest — the one classifier that decides whether a bash command POSTS
 * to the forge issues collection (or to an endpoint that creates an issue), for
 * BOTH forges and BOTH spellings of the REST verb.
 *
 * Why a classifier instead of the two inline regexes it replaces: the regexes
 * matched the REST door only in the shape an agent happened to emit last —
 * `gh api repos/o/r/issues` and `glab api /projects/{id}/issues`, each requiring a
 * whitespace-delimited `-X POST` / `--method POST` / `-f` / `--field`. Every other
 * spelling answered "not an issue create" and ran: a bare project id
 * (`glab api 123/issues`), a version prefix (`/api/v4/projects/1/issues`), a
 * url-encoded namespace (`glab api projects%2Fgroup%2Fsub%2Fproj/issues`), a
 * missing leading slash on gh (`gh api o/r/issues`), a joined flag (`-XPOST`,
 * `--method=POST`), a flag before the path (`glab api -X POST 1/issues`),
 * `-F key=value`, `--input body.json`, and the child endpoints that create an
 * issue out of an existing one (GitLab `POST …/issues/{n}/related_issues`). In a
 * self-hosted GitLab field run an ops child filed 87 junk issues through exactly
 * such a call, because the gate that routes issue creation through the plan driver
 * covered `glab issue create` alone.
 *
 * Why ONE classifier for every layer: the same predicate is consulted by the child
 * bash guard (`subagent-guard-guards.ts`, reached by the trust-mode companion
 * `child-guards.ts` and by `registerSubagentGuard`) and by the parent guard
 * (`permission-guard.ts` → `issue-creation-guard.ts`), all of them ahead of the
 * trust/sandbox bypasses. A second copy would drift, and the drift is what let the
 * field run through the door. The forge exec seam (`exec.ts` `execp`, reached
 * through `createForge`) is the plan driver's own filing path — an argv `execFile`,
 * never a shell string and never a `tool_call` — so it is proven unaffected rather
 * than guarded; the seam's own arm is judged by `createsIssueViaRest`, which cannot
 * match the driver's `issue create` verb at all.
 *
 * The argv grammar — which word is the program behind its wrappers, which is the
 * subcommand, how the method flags read, which flag takes an operand — is
 * `bash-api-argv.ts`. This file owns the POLICY half: which endpoint shape files an
 * issue, what each CLI's own default method is, and the fail-closed refusals.
 *
 * The method model, per CLI (they differ, and the difference is why the two arms
 * are not one function): `gh api` is a GET unless a body flag
 * (`-f`/`-F`/`--field`/`--raw-field`/`--input`) is present, at which point gh itself
 * switches to POST, so a POST on the collection is either an explicit method or any
 * body flag. `glab api` never defaults: it sends GET unless `-X`/`--method` says
 * otherwise.
 *
 * The documented limits, stated rather than hidden:
 *   - a verb or a path held in a shell variable (`V=POST; gh api repos/o/r/issues
 *     -X $V`), or produced by command substitution (`gh api "$EP"`), reaches the
 *     CLI as bytes no text in the command states. Where such an expansion sits in
 *     the method, verb or endpoint position of a forge `api` call the classifier
 *     REFUSES the command (fail closed) rather than guessing; where it sits in a
 *     value nobody reads, the command text genuinely does not carry the verb and no
 *     classifier over text can catch it;
 *   - the residual that costs the most: an expansion that carries the COLLECTION NAME
 *     itself (`glab api $ENDPOINT -X POST -f title=x`, or the same shape through the
 *     program word as `glab${SHELL} api …`). No readable word lands where the tail test
 *     reads and no word that IS read names a collection, so the call is not held; closing
 *     it would hold the doctrine's own backlog reads with it. Its full list, and its
 *     fail-closed counterpart (a quoted run in the verb position, which IS held), belong
 *     to the `PI_ENSEMBLE_ALLOW_DIRECT_ISSUE_REST` row of `docs/configuration.md`;
 *   - `gh api graphql` is out of scope entirely: a GraphQL `createIssue` mutation
 *     files an issue through a POST to `/graphql` that carries no issues-collection
 *     path at all, so no rule here names it. The verb door and the plan driver are
 *     what route GraphQL filing.
 */

import {
  type ApiCall,
  type ForgeApi,
  type ForgeCli,
  type Segment,
  argvSegments,
  bareVerb,
  commandSegments,
  forgeSubcommand,
  isBodyFlag,
  isReadOnlyVerb,
  parseApiCall,
  programName,
  quotedRawSegments,
  takesOperand,
  tokenisedSegments,
} from "./bash-api-argv.ts";
import { INERT_OTHER, type QuotedRun } from "./bash-argv-tokens.ts";

export type { ForgeCli } from "./bash-api-argv.ts";

/**
 * The issue-creating tail of an endpoint, or undefined. Four shapes create an
 * issue: the collection itself (`…/issues`), gh's sub-resource POST on the bare
 * collection (`…/issues/labels`, `…/issues/assignees` — GitHub files a NEW issue
 * through those), GitLab's `move` (it files the issue again in another project),
 * and a child endpoint that creates an issue out of an existing one (GitLab's
 * `POST …/issues/{n}/related_issues`, which links and files).
 *
 * What is NOT a creation, and the rows that keep it that way: a numbered issue on
 * its own (`…/issues/{n}`, a read/edit target) and that issue's own annotations —
 * `notes`/`comments`/`labels`/`subscribe`/`assignees`/`links`/`awards` — which
 * describe an issue that already exists. The collection and one-issue sub-resources
 * share a spelling (`…/issues/labels` on the collection vs `…/issues/1/labels` on
 * one issue) and only the first files an issue, so the number in the path is what
 * settles it and the two child tables are keyed by forge as well: `related_issues`
 * and `move` are GitLab endpoints and gh's collection sub-resources are GitHub's.
 *
 * A GitLab `move` is refused on BOTH spellings — the numbered form
 * (`/projects/1/issues/7/move`) and the numberless one (`/projects/1/issues/move`,
 * which is how `glab api` documents the call when the id comes from the URL tail).
 * A bare `move` under no `issues` segment at all is some other resource and stays
 * open, so `…/merge_requests/4/move` is not caught by this rule.
 */
export function issuesCollectionTail(path: string, cli: ForgeCli = "glab"): string | undefined {
  const bare = path.replace(/\/+$/, "");
  const m = /(?:^|\/)issues(?:\/(\d+))?(?:\/([A-Za-z_]+))?$/i.exec(bare);
  if (!m) return undefined;
  const child = m[2] ?? "";
  if (m[1] === undefined) {
    // The bare collection, GitLab's move, or (gh only) one of its issue-filing
    // sub-resources.
    if (child === "") return "collection";
    return ghCollectionSub(cli, child) ?? glabCreatesChild(cli, child);
  }
  // A numbered issue: only GitLab's move and related-issue create file anything.
  return glabCreatesChild(cli, child);
}

/** The GitLab child of an issue whose POST files an issue, or undefined. */
function glabCreatesChild(cli: ForgeCli, child: string): string | undefined {
  return cli === "glab" && CREATES_ISSUE_CHILD.test(child) ? child.toLowerCase() : undefined;
}

/** gh's collection sub-resource whose POST files a new issue, or undefined. */
function ghCollectionSub(cli: ForgeCli, child: string): string | undefined {
  return cli === "gh" && GH_COLLECTION_SUB.test(child) ? child.toLowerCase() : undefined;
}

/** gh's collection sub-resources whose POST files a new issue. */
const GH_COLLECTION_SUB = /^(labels|assignees)$/i;

/**
 * GitLab child endpoints whose POST creates an issue rather than annotating one:
 * `related_issues` files a linked issue, and `move` files the issue in another
 * project (`…/issues/{n}/move` and the numberless form both). Every other child of
 * an issue — notes, comments, labels, links, related-issue LISTs on a numbered
 * issue's own link collection, assignees, subscribe, awards — describes an issue
 * that already exists and stays open.
 */
const CREATES_ISSUE_CHILD = /^(related_issues|move)$/i;

/**
 * Normalise an endpoint's path for matching: drop the query/fragment, a leading
 * slash (gh's `/repos/o/r/issues` and glab's `/projects/1/issues` both carry one,
 * and neither is more than decoration), and GitLab's `/api/v4` version prefix.
 */
function normalisePath(path: string): string {
  const clean = path.split("?")[0]?.split("#")[0] ?? "";
  return clean.replace(/^\/+/, "").replace(/^api\/v\d+\//i, "");
}

/**
 * The same judgement for one `api` segment, carrying the grammar's own report that a
 * decisive word (the subcommand, the endpoint, the verb) was unreadable.
 */
function segmentPosts(api: ForgeApi): boolean {
  const call = parseApiCall(api.argv, api.quoted);
  // An unreadable word where the PATH belongs reads as "no endpoint", and "no endpoint"
  // is how the tail test says "not an issue call". The CLI receives the variable's
  // value at that exact position, so the call is refused whenever its OWN words name an
  // issues collection — asked of the words that were read, because the one that was not
  // read is the very word being asked about. A word the walk passed over as data (a
  // quoted `--jq` filter, a field's value) marks nothing, so the doctrine's backlog read
  // with a filter still runs.
  if (call.endpoint === undefined && (api.unresolved || call.unresolved)) {
    return apiNamesCollection(api);
  }
  // The same fail-closed question for the OTHER unreadable shape: the walk found an
  // endpoint word it could not read, so it kept the bytes that made it unreadable and
  // the tail test then matches nothing.
  return verdict(api.cli, call, api.unresolved);
}

/**
 * The fallback judgement for a call with no readable path: does any word the classifier
 * DID read name an issues collection?
 *
 * `glab api /projects/1/$(printf issues) -X POST` is the case this exists for — the
 * readable prefix of the path says "issue", and the unreadable suffix is what the shell
 * fills in. Field flags are skipped: their names are an issue's FIELDS, and a variable in
 * a field position says nothing about the endpoint. Method flags and their operands are
 * skipped for the same reason — `POST` is not a path.
 */
function apiNamesCollection(api: ForgeApi): boolean {
  let expectingOperand = false;
  for (const t of api.argv) {
    if (t === "") continue;
    if (expectingOperand) {
      expectingOperand = false;
      continue;
    }
    if (t.startsWith("-")) {
      expectingOperand = takesOperand(t);
      continue;
    }
    if (bareVerb(t) !== undefined) continue;
    // Both shapes of an unreadable endpoint, and both are this walk's business. A
    // WHOLLY-quoted endpoint arrives with its quotes as bytes only on the argv arm
    // (`execFile` sends them), and `pathToken` is the same reading `verdict` applies —
    // without it the quoted path is the one word neither the tail test nor this walk
    // can name, and the call walks out unjudged. An endpoint whose bytes are an
    // EXPANSION carries its quotes inside those bytes: `decodeURIComponent` leaves an
    // undecodable run alone (the fail-closed side of a creation gate), so its own text
    // still shows which collection the CLI is about to be pointed at.
    const word = pathToken(t) ?? decodeEndpoint(t);
    if (issuesCollectionTail(normalisePath(word), api.cli) !== undefined) {
      return true;
    }
  }
  return false;
}

/**
 * The policy half: given what the grammar read, is this an issue-creating call?
 *
 * The rule is deliberately asymmetric about the stated verb. A field flag states a
 * WRITE on both forges — gh flips its own default to POST, glab puts a body on the
 * wire whatever the verb — so a body flag on the COLLECTION is held unless the
 * command states a verb that cannot create anything (GET/HEAD/OPTIONS). An explicit
 * `-X PUT`/`-X PATCH` does NOT cancel that hold: PUT/PATCH on the collection path
 * itself is not a valid update, so a body flag beside it is indistinguishable from
 * an agent that meant POST. A call that states neither a method nor a body falls
 * back to the CLI's documented default: `gh api repos/o/r/issues` is the GET gh
 * answers with, and `glab api /projects/1/issues` is the GET GitLab answers with —
 * both stay open, which is what keeps the PM doctrine's backlog-read examples
 * running.
 */
function verdict(cli: ForgeCli, call: ApiCall, unreadableDecisive: boolean): boolean {
  if (call.endpoint === undefined) return false;
  const path = normalisePath(decodeEndpoint(call.endpoint));
  const tail = issuesCollectionTail(path, cli);
  if (tail === undefined) return false;
  // A readable verb is a READ, and an unreadable word elsewhere in the call (a quoted
  // `--jq` program, a field value) does not turn it into a write. The exception is a
  // body flag beside a verb that can write: PUT/PATCH on the collection are not valid
  // updates, so a field there stays held whatever `-X` claims.
  const readableRead = call.method !== undefined && isReadOnlyVerb(call.method) && !call.hasBody;
  if (readableRead) return false;
  // From here the command is an issue-creating call, and an unreadable word in the
  // verb, endpoint or field position means the bytes that settle the verdict are not
  // in the text at all: REFUSE, rather than guess the method or read a `$VARIABLE` as
  // "not a verb".
  if (call.unresolved || unreadableDecisive) return true;
  if (call.method !== undefined) {
    if (call.method === "post") return true;
    // A read verb is a read only when no body flag contradicts it on the
    // collection; PUT/PATCH on the collection are not valid updates, so a body
    // flag there stays held.
    if (call.hasBody && !isReadOnlyVerb(call.method)) return true;
    return false;
  }
  // A body flag states the CLI's own default on BOTH forges: gh flips to POST, and
  // glab PUTs — a write, and the direction a creation gate keeps.
  if (call.hasBody) return true;
  // Neither a method nor a body: the CLI's documented default, which is a GET on
  // both (`gh api` only switches itself to POST once a body flag is present).
  return false;
}

/**
 * Percent-decodes an endpoint so an encoded namespace (`projects%2Fgroup%2Fproj`)
 * matches the same rule as the plain one. A stray `%` that is not a valid escape
 * is left alone — an endpoint that cannot be decoded is judged on its raw bytes,
 * which is the fail-closed direction for a creation gate.
 */
function decodeEndpoint(endpoint: string): string {
  try {
    return decodeURIComponent(endpoint);
  } catch {
    return endpoint;
  }
}

/**
 * A quoted run, and only whole runs that are nothing but an endpoint.
 *
 * `stripQuotedSegments` DELETES a single-quoted argument, so `glab api
 * '/projects/1/issues' -X POST` stripped to `glab api  -X POST` and the path the
 * gate must judge was gone before the classifier saw it — a quoted path is
 * exactly what `glab api --help` shows and what an agent emits when it pastes an
 * endpoint. A fragment qualifies only when quotes wrap the WHOLE fragment and every
 * character inside is path material (letters, digits, `. _ - ~ %` and `/`): a run
 * holding whitespace, `;`, `$`, a quote or a redirect is somebody else's argument
 * (a commit message, a `--jq` program), so it contributes an inert token and can
 * never be read as the endpoint. Unquoted commands are unaffected, so this cannot
 * widen what any other guard sees.
 */
const WHOLE_QUOTED_PATH = /^([A-Za-z0-9._~%/-]+)$/;

/** The REST path inside a wholly-path fragment, when the fragment is nothing but one. */
function quotedPathFragment(inner: string): string | undefined {
  return WHOLE_QUOTED_PATH.test(inner) ? inner : undefined;
}

/**
 * What the tokenizer makes of one run's CONTENT: the path, when the whole run is
 * path material, else one inert token. The raw command is READ and never judged —
 * the only quoted bytes that ever reach the classifier are runs that are wholly a
 * path — so quoting can neither invent a method nor a body flag.
 */
const inertRun: QuotedRun = (inner) => pathFragment(inner) ?? INERT_OTHER;

/**
 * The literal bytes a quoted run contributes.
 *
 * Two spellings qualify. A run that is nothing but path material is the endpoint an
 * agent pasted (`'/projects/1/issues'`), which is what the general stripper deletes
 * and what this door must keep. A run of pure word characters — letters, digits, `_`,
 * `.` and `-` — is a literal word that quoting only protected from the shell
 * (`-X PO''ST`, `$'POST'`, `"POST"`): bash hands the CLI its bytes and the method
 * word must be read as spelled. Anything else (whitespace, `;`, `$`, a redirect) is
 * somebody else's argument — a commit message, a `--jq` program — and contributes an
 * inert token instead, so quoting can neither invent a method nor a body flag.
 */
function pathFragment(inner: string): string | undefined {
  return quotedPathFragment(inner) ?? (WORD_LIKE.test(inner) ? inner : undefined);
}

/** A quoted run whose whole content is a literal word (a verb, a flag name, a path). */
const WORD_LIKE = /^[A-Za-z0-9._-]+$/;

/**
 * The path form of an argv token: the path inside a wholly-quoted token, else the
 * token itself.
 *
 * Both arms need it. A shell string reaches the classifier already unquoted (by the
 * tokenizer) because the general stripper deleted it; an argv call carries the quotes
 * as LITERAL bytes — `execFile` hands `'/projects/1/issues'` to the CLI with them
 * intact — so the same rule must apply there too, or the argv arm loses the argument
 * the shell arm was handed.
 */
function pathToken(token: string): string {
  return unquoteLiteral(token) ?? token;
}

/**
 * The path inside a wholly-quoted literal token (`'/projects/1/issues'`, or its
 * ANSI-C spelling `$'repos/o/r/issues'` — bash hands the CLI the bytes either way),
 * or undefined.
 */
function unquoteLiteral(token: string): string | undefined {
  const m = /^(\$?)(['"])([^"']*)\2$/.exec(token);
  return m?.[3] !== undefined ? quotedPathFragment(m[3]) : undefined;
}

/**
 * The policy for one `api` segment: the CLI, subcommand and `api` arguments, or
 * undefined when the segment names no forge CLI or a subcommand that is not `api`.
 *
 * The subcommand comparison is case-folded: `Glab API …` is the same call as
 * `glab api …`, and an option or verb copied out of a doc is often capitalised.
 */
function forgeApiOf(segment: Segment | undefined, quoted: boolean): ForgeApi | undefined {
  if (segment === undefined) return undefined;
  const api = forgeSubcommand(segment, quoted);
  return api !== undefined && api.sub.toLowerCase() === "api" ? api : undefined;
}

/**
 * The command-level judgement: does this shell command POST an issue through the
 * REST path? The command is split on the UNQUOTED separators only, so a `|` inside
 * somebody's `--jq` program or commit message stays part of its argument instead of
 * cutting the segment in half and taking the CLI name from a fragment. A chained
 * command is caught exactly like `discardsUncommittedWork` catches a chained `git`
 * verb.
 *
 * ## The two regexes this replaces, and the mutant that proves the replacement
 *
 * Restoring the two shipped regexes — gh `api\s+(repos/[^\s]+)` and glab
 * `api\s+(/projects/[^\s]+)/issues`, each anchored on one endpoint spelling and each
 * needing its method or field flag behind a whitespace-delimited token — in place of
 * `parseApiCall` + `issuesCollectionTail` is the mutant the golden table is red on. The
 * shapes it lets through are the eight the issue names: bare project id, version prefix,
 * encoded namespace, missing leading slash, raw `-F` field, `--input` file,
 * flag-before-path, the move/related-issue endpoint, and a wholly-quoted path (what
 * `glab api --help` documents and the general stripper deletes — see
 * `bash-argv-tokens.ts`). Every one is held by this function and missed by the regexes,
 * which is what makes the table a test rather than a transcription of the implementation.
 */
export function createsIssueViaRest(command: string, argv?: string[]): string | undefined {
  // The argv arm is the forge exec seam's own call shape (`execp(cmd, { argv })`
  // → `execFile`): no shell re-parse, so it is judged as tokens and never has a
  // chain, a quote or a segment to scan. It is also how an agent reaches the CLI
  // with argv, so it is judged rather than excused. The plan driver's own filing
  // needs no exemption here: its verb is `issue create`, which this function never
  // matches, and it never passes a `tool_call` at all.
  if (argv !== undefined) {
    // The shape the executor takes (`ForgeArgvCmd`): `cmd` names the executable and
    // `argv` carries its arguments INCLUDING the argv[0] the child sees, so `command`
    // duplicates `argv[0]` whenever `argv` spells the whole call — prepending it read the
    // executable twice and the subcommand landed on the duplicate. The comparison is by
    // BASENAME, because `cmd` is what `execFile` resolves (`/usr/local/bin/glab`) while
    // `argv[0]` is what the child sees (`glab`).
    const tokens =
      argv.length > 0 && programName(argv[0] ?? "") === programName(command)
        ? argv
        : [command, ...argv];
    // The list is judged as a list, never rejoined into a command line: joining puts
    // the executor's OWN words back through a shell reader that has to guess where one
    // argument ends, so `sh -c "glab api …"` re-splits, the carrier reads `glab` as the
    // code it runs, and the write goes out. The boundaries are already facts in the list,
    // so `argvSegments` reads them there and every segment is judged.
    for (const segment of argvSegments(tokens, argvUnquoted)) {
      const api = forgeApiOf(segment, true);
      if (api === undefined) continue;
      if (segmentPosts(api)) return `${api.cli} api`;
      // Fail closed on a decisive word the grammar could not read: `execFile` gets those
      // bytes verbatim, so a call whose readable words name a collection is not a read
      // this session can vouch for.
      if ((api.unresolved || parseApiCall(api.argv, true).unresolved) && apiNamesCollection(api)) {
        return `${api.cli} api`;
      }
    }
    return undefined;
  }
  // Every view of every segment is judged: the two views read the same command for
  // different reasons (see `segmentViews`), and a command is refused if EITHER view
  // says it posts — while a view that lost the endpoint never vouches for a read the
  // other view has.
  for (const segment of segmentViews(command)) {
    const api = forgeApiOf(segment, false);
    if (api === undefined) {
      // A segment whose program position cannot be resolved, but which spells a
      // forge CLI followed later by `api`, states nothing about its own program: it
      // is refused rather than excused.
      if (unresolvedProgram(segment)) return `${segment.program} api`;
      // The grammar read no `api` call, but a decisive word of this segment was
      // unreadable and the segment names the collection: the door does not conclude
      // "not a creation" from a word it could not read.
      if (segment.unresolved >= 0 && namesIssuesPath(segment)) return `${segment.program} api`;
      continue;
    }
    if (segmentPosts(api)) {
      const path = api.argv.find(
        (t) => !t.startsWith("-") && t.length > 0 && bareVerb(t) === undefined,
      );
      return `${api.cli} api ${pathToken(path ?? "")}`.trim();
    }
  }
  return undefined;
}

/**
 * The token view of the argv arm: a token is its own content. Quote bytes are the
 * argv arm's own business — `execFile` sends them, so a decisive token still wrapped
 * in quotes states nothing this session can read, and `unreadable`/`pathToken` refuse
 * or read it accordingly.
 */
const argvUnquoted: QuotedRun = (inner) => inner;

/**
 * The segments of one command line, judged on the union of the two readings.
 *
 * `tokenisedSegments` is the view whose words are what bash hands the CLI (fragments
 * merged, quoted content resolved) and carries the tokenizer's unreadable-word report;
 * `quotedRawSegments` is the raw word list, which keeps a quoted operand as ONE word
 * holding its own text — the shape an interpreter payload such as `bash -c 'glab api
 * …'` survives in — and marks every word that came out of a quoted run it cannot read,
 * so a mark in a decisive position is a refusal. A command is judged on every segment
 * either view found, and a refusal in either is enough: the direction a creation gate
 * takes.
 */
function segmentViews(command: string): Segment[] {
  return [...tokenisedSegments(command, inertRun), ...quotedRawSegments(command, inertRun)];
}

/**
 * Does any word of a non-`api` segment spell an issues collection path? The coarse
 * companion to `issuesCollectionTail`, used only for the fail-closed case where the
 * word that would have been the verb or the path was unreadable.
 */
function namesIssuesPath(segment: Segment): boolean {
  return segment.args.some((t) => /issues/i.test(t) && !t.startsWith("-"));
}

/**
 * A segment whose program is neither a forge CLI nor a resolvable word, yet which
 * carries a forge CLI word followed later by `api`.
 *
 * `glab${SHELL} api …` names no program the classifier can read, and `sudo glab api
 * …` whose wrapper table missed a shape reads the same way. Where the words still
 * spell a forge call — a `gh`/`glab` token with an `api` token after it — the command
 * is refused: the door does not get to conclude "not a forge call" from a program it
 * could not resolve.
 */
function unresolvedProgram(segment: Segment): boolean {
  const p = segment.program;
  if (p === "" || /^[A-Za-z0-9._+/-]+$/.test(p)) return false;
  const rest = [p, ...segment.args].map((t) => t.toLowerCase());
  const cli = rest.findIndex((t) => /^(?:\/\S*\/)?(?:gh|glab)$/.test(t) || /^(?:gh|glab)$/.test(t));
  return cli !== -1 && rest.slice(cli + 1).includes("api");
}
