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
 * The method model, per CLI (they differ, and the difference is why the two arms
 * are not one function): `gh api` defaults to POST as soon as a body flag
 * (`-f`/`-F`/`--field`/`--input`) is present and is a GET otherwise, so a POST on the
 * collection is either an explicit method or any body flag. `glab api` never
 * defaults: it sends GET unless `-X`/`--method` says otherwise.
 * The documented limit, stated rather than hidden: a bypass that needs shell
 * indirection is NOT caught here. A verb or a path held in a shell variable
 * (`V=POST; gh api repos/o/r/issues -X $V`), or produced by command substitution
 * (`gh api "$EP"`), reaches the CLI as bytes this predicate never sees, because no
 * text in the command states the method or the collection. The guards refuse most of
 * those shapes for other reasons, but the limit is real and the PR states it: this is
 * a classifier over command TEXT, and text that does not carry its own verb is
 * outside it.
 */

import { INERT, INERT_EMPTY, INERT_OTHER, SEPARATOR, shellTokens } from "./bash-argv-tokens.ts";

/** The forge CLI a segment starts with. */
export type ForgeCli = "gh" | "glab";

/** The `oo` wrapper plus the forge CLIs, so callers that walk argv share one shape. */
const FORGE_TOKENS = new Set(["oo", "gh", "glab"]);

/**
 * Flags whose operand is always a value in its own token, never the endpoint.
 * Anything not listed here is treated as a switch, so `--paginate issues` still
 * reads `issues` as the path.
 */
const VALUE_FLAGS = new Set([
  "--method",
  "-x",
  "-f",
  "-F",
  "--field",
  "--input",
  "--jq",
  "--cache",
  "--hostname",
  "--output",
  "--repo",
  "-r",
  "--host",
]);

/** The method a `-X`/`--method` token states, and how many tokens it spans. */
interface Method {
  method?: string;
  span: number;
}

/**
 * Read a method token in all three spellings. The old classifier read only the
 * split form (`-X POST`), so `-XPOST` and `--method=POST` stated nothing to it
 * and the call went out as the POST it was.
 */
function methodOf(flag: string, token: string, next: string | undefined): Method {
  const eq = token.indexOf("=");
  if (eq !== -1) return { method: token.slice(eq + 1).toLowerCase(), span: 1 };
  // `-XPOST`: only the short form joins its value, so a token longer than the
  // flag itself carries that value; a bare flag takes the next token.
  if (token.length > flag.length) {
    return { method: token.slice(flag.length).toLowerCase(), span: 1 };
  }
  if (next === undefined) return { span: 1 };
  return { method: next.toLowerCase(), span: 2 };
}

/**
 * The method flag a token spells, in any case. `-x`/`-X` and `--method` are the
 * same flag to both CLIs (`gh api -x POST` posts, `glab api --method POST`
 * posts), and an option name is never case-folded by an agent that typed it
 * from a doc — so the match is case-insensitive and the value is lower-cased
 * before it is compared.
 */
function methodFlagOf(t: string): string | undefined {
  const head = (t.split("=")[0] ?? "").toLowerCase();
  if (head === "--method") return "--method";
  if (/^-x[a-z]*$/.test(head)) return "-x";
  return undefined;
}

/** gh and glab both take fields with `-f`/`-F`/`--field`; gh also `--input`. */
function isBodyFlag(t: string): boolean {
  const head = (t.split("=")[0] ?? "").toLowerCase();
  return head === "-f" || head === "-F" || head === "--field" || head === "--input";
}

/**
 * A bare token that states an HTTP verb, or undefined.
 *
 * Only these six words, and only as a whole token: `…/issues/labels` is a path that
 * contains no verb, and a path is what almost every bare token is.
 */
function bareVerb(t: string): string | undefined {
  const lower = t.toLowerCase();
  return HTTP_VERBS.has(lower) ? lower : undefined;
}

const HTTP_VERBS = new Set(["get", "post", "put", "patch", "delete", "head", "options"]);

/**
 * What a deleted non-path argument becomes: ONE token that is neither a path, a
 * flag, nor a verb, so it holds the argument's SLOT without putting any of the
 * deleted text in front of the classifier.
 *
 * It must be a single token with no path character in it. A two-word filler put
 * `<deleted` in the endpoint slot — the first bare token the walk takes as the path
 * — and `glab api "" /projects/1/issues -X POST -f title=x` answered "not an issue
 * endpoint", because the endpoint that decides the verdict never gets looked at once
 * some token earlier has claimed the slot.
 */

/** What an `api` call's argv says about itself. */
export interface ApiCall {
  endpoint?: string;
  method?: string;
  hasBody: boolean;
}

/**
 * The forge CLI and subcommand of one command segment, or undefined when the
 * segment is not a forge CLI call.
 */
export function forgeSubcommand(
  tokens: string[],
): { cli: ForgeCli; sub: string; argv: string[] } | undefined {
  let i = 0;
  while (i < tokens.length && FORGE_TOKENS.has(tokens[i] ?? "")) i++;
  if (i === 0) return undefined;
  const cliTok = (tokens[i - 1] ?? "").toLowerCase();
  if (cliTok !== "gh" && cliTok !== "glab") return undefined;
  const cli: ForgeCli = cliTok;
  // Global flags before the subcommand (`gh --repo o/r api …`); a value-taking
  // flag consumes its operand so that never reads as the subcommand.
  while (i < tokens.length && (tokens[i] ?? "").startsWith("-")) {
    const t = tokens[i] ?? "";
    i += takesOperand(t) ? 2 : 1;
  }
  const sub = tokens[i] ?? "";
  if (sub === "") return undefined;
  return { cli, sub, argv: tokens.slice(i + 1) };
}

/** Does this flag take its value in the NEXT token (`--method POST`, not `--method=POST`)? */
function takesOperand(t: string): boolean {
  if (t.includes("=")) return false;
  const head = (t.split("=")[0] ?? "").toLowerCase();
  return VALUE_FLAGS.has(head);
}

/**
 * Partition an `api` call's argv into the endpoint it names, the method it states
 * and whether it carries a body.
 *
 * Flags may precede or follow the path and some take their value in a separate
 * token, so a positional read of `argv[0]` is precisely what let
 * `glab api -X POST 1/issues` through: there the path is the third token.
 *
 * A token that spells an HTTP verb is never the endpoint. `glab api` takes its
 * method POSITIONALLY — `glab api /projects/1/issues POST -f title=x` is how the
 * CLI's own help shows a verb call — and a walk that took the first bare token as
 * the path read that call as `…/issues POST`: a path no rule matched, so the
 * creation went out. The verb reads as the method instead, wherever it sits.
 */
export function parseApiCall(argv: string[]): ApiCall {
  let method: string | undefined;
  let hasBody = false;
  let endpoint: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i] ?? "";
    if (t === "" || INERT.has(t)) continue;
    if (!t.startsWith("-")) {
      // A token that spells an HTTP verb is the method wherever it sits (glab takes
      // it positionally); anything else is the endpoint the walk is looking for.
      const verb = bareVerb(t);
      if (verb !== undefined) {
        method = verb;
        continue;
      }
      endpoint ??= pathToken(t);
      continue;
    }
    const flag = methodFlagOf(t);
    if (flag !== undefined) {
      const nxt = argv[i + 1];
      // A quoted method reaches here as one INERT token, and a flag whose operand
      // was inert states NO method — an agent that writes `-X "POST"` has not told
      // `glab api` to post, and glab sends what it always sends: a GET. Claiming the
      // inert token as the value would read a quoted verb as a method word, which is
      // the direction the quoted-token rule must not move in.
      const m = methodOf(flag, t, nxt !== undefined && INERT.has(nxt) ? undefined : nxt);
      if (m.method !== undefined) method = m.method;
      i += m.span - 1;
      continue;
    }
    if (isBodyFlag(t)) {
      // A field flag is a write on BOTH forges, whatever its value.
      //
      // `gh api` switches its own default to POST the moment one appears, and an
      // empty value does not un-make it a body flag: `gh api repos/o/r/issues
      // -f title=` posts an issue with a blank title. Excusing an empty value
      // would be a one-token bypass of the whole door.
      //
      // The `@file` form is a value like any other: `glab api -F title=@t.md` is
      // how GitLab documents putting a FILE's bytes in a field, and gh accepts
      // `@`-prefixed values the same way. Treating `@` as "no method" was the
      // second way past the REST door — an agent that learned `@file` was a read
      // only had to name its payload with an `@`.
      hasBody = true;
    }
    i += takesOperand(t) ? 1 : 0;
  }
  return { endpoint, method, hasBody };
}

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
 * Does this `…/api …` argv POST to the issues collection (or an issue-creating
 * child endpoint)? `cli` decides the method model: gh POSTs on any body flag,
 * glab only when a method says so.
 */
export function postsToIssuesCollection(cli: ForgeCli, argv: string[]): boolean {
  const call = parseApiCall(argv);
  if (call.endpoint === undefined) return false;
  const path = normalisePath(decodeEndpoint(call.endpoint));
  if (issuesCollectionTail(path, cli) === undefined) return false;
  // A field flag states the CLI's own default method — gh posts, glab puts — and
  // is held either way (the shipped rule, and the safe direction for a creation
  // gate). An explicit `-X`/`--method` decides on its own value, and a call that
  // states nothing falls back to the CLI's documented default: `gh api
  // repos/o/r/issues` is a POST because that is what gh does, `glab api
  // /projects/1/issues` is the GET GitLab answers with and stays open.
  if (call.method !== undefined) return call.method === "post";
  // A body flag states the CLI's own default on BOTH forges: gh flips to POST, and
  // glab PUTs — a write, and the direction a creation gate keeps whatever the verb
  // happened to be.
  if (call.hasBody) return true;
  return cli === "gh";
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
 * endpoint. A token qualifies only when quotes wrap the WHOLE token and every
 * character inside is path material (letters, digits, `. _ - ~ %` and `/`): a run
 * holding whitespace, `;`, `$`, a quote or a redirect is somebody else's argument
 * (a commit message, a `--jq` program), so it is deleted as before and can never
 * be read as the endpoint. Unquoted commands are unaffected, so this cannot widen
 * what any other guard sees.
 */
const WHOLE_QUOTED_PATH = /^["']([A-Za-z0-9._~%/-]+)["']$/;

/** The REST path inside a wholly-quoted endpoint token, with its quotes removed. */
function unquotePath(token: string): string | undefined {
  const m = WHOLE_QUOTED_PATH.exec(token);
  return m?.[1];
}

/**
 * What `shellTokens` makes of one quoted run's CONTENT: the path, when the whole run
 * is path material, else one inert token. The raw command is READ and never judged —
 * the only quoted bytes that ever reach the classifier are runs that are wholly a
 * path — so quoting can neither invent a method nor a body flag.
 */
function inertRun(inner: string): string {
  return unquotePath(`'${inner}'`) ?? (inner.length === 0 ? INERT_EMPTY : INERT_OTHER);
}

/**
 * The path form of an argv token: the path inside a wholly-quoted token, else the
 * token itself.
 *
 * Both arms need it. A shell string reaches the classifier with its quoted path
 * already unquoted (by `shellTokens`) because the general stripper deleted it; an
 * argv call carries the quotes as LITERAL bytes — `execFile` hands
 * `'/projects/1/issues'` to the CLI with them intact — so the same rule must apply
 * there too, or the argv arm loses the argument the shell arm was handed.
 */
function pathToken(token: string): string {
  return unquotePath(token) ?? token;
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
 * The shipped classifier was two regexes, one per forge, each anchored on one
 * endpoint spelling and each requiring the method or a field flag to sit behind
 * its own whitespace-delimited token:
 *
 *   - gh:   `api\s+(repos/[^\s]+)`  — a bare `o/r/issues`, a leading slash, or a
 *     version prefix matched nothing, so the call was never even considered;
 *   - glab: `api\s+(/projects/[^\s]+)/issues` — a bare project id, an encoded
 *     namespace, or a flag before the path likewise matched nothing.
 *
 * Restoring those two regexes in place of `parseApiCall` + `issuesCollectionTail`
 * is the mutant the golden table is red on, and the shapes it lets through are the
 * seven the issue names: bare project id, version prefix, encoded namespace,
 * missing leading slash, raw `-F` field, `--input` file, flag-before-path, and the
 * move/related-issue endpoint. Every one of those rows is held by this function and
 * missed by the regexes, which is what makes the table a test rather than a
 * transcription of the implementation.
 *
 * Quoting is the eighth shape, and `bash-argv-tokens.ts` owns the reasoning for it:
 * `glab api '/projects/1/issues' -X POST` is what `glab api --help` documents and
 * what an agent pastes, and the general stripper takes the one argument that decides
 * the verdict.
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
    // is a duplicate of `argv[0]` whenever `argv` spells the whole call. Prepending
    // the cmd there read the executable twice, the subcommand landed on the
    // duplicate, and `glab api /projects/1/issues -X POST` answered "not an api" —
    // the exec-seam shape this arm exists to judge. So the argv list IS the whole
    // call when its first token is the executable, and the cmd is the executable for
    // an argv list that carries only the arguments.
    const tokens = argv.length > 0 && argv[0] === command ? argv : [command, ...argv];
    const api = forgeSubcommand(tokens);
    return api !== undefined && api.sub === "api" && postsToIssuesCollection(api.cli, api.argv)
      ? `${api.cli} api`
      : undefined;
  }
  const toks = shellTokens(command, inertRun);
  let segment: string[] = [];
  const segments: string[][] = [];
  for (const t of toks) {
    if (t === SEPARATOR) {
      segments.push(segment);
      segment = [];
      continue;
    }
    segment.push(t);
  }
  segments.push(segment);
  for (const tokens of segments) {
    if (tokens.length === 0) continue;
    const api = forgeSubcommand(tokens);
    if (!api || api.sub !== "api") continue;
    if (postsToIssuesCollection(api.cli, api.argv)) {
      const path = api.argv.find((t) => !t.startsWith("-") && !INERT.has(t)) ?? "";
      return `${api.cli} api ${pathToken(path)}`.trim();
    }
  }
  return undefined;
}

/**
 * The forge exec seam, stated rather than exported. `createForge` issues its issue
 * create through `execp` (`exec.ts`), whose argv arm is `execFile(cmd, argv)` — one
 * token per argument, NO shell re-parse — while the shell arm is `execShell(cmd)`.
 * The plan driver files through the argv arm and never passes a `tool_call`, so the
 * gate holds nothing of its filing: the builder is `issueCreateCmd`
 * (`forge-commands-issue-create.ts`), whose verb is `issue create`, which this file
 * never matches. The argv arm is still judged by `createsIssueViaRest`, so an agent
 * that reaches the CLI with argv gets the same verdict as one who types a shell
 * string — an argv call is either an `api` the adapter itself built or a
 * `gh`/`glab` the agent wrote, and only the latter can name the collection.
 */
