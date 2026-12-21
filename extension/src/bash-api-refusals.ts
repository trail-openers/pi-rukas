/**
 * The fail-closed arms of the REST door — the question the door asks when a word it needed
 * could not be read — and the two coarse word scans that answer it.
 *
 * `bash-issues-rest.ts` is the classifier: the segment walk, the two views of a command
 * line, and the verdict built from the grammar's reading. This file holds the half that runs
 * when the reading FAILED: given an `api` call whose verb, endpoint or field word arrived as
 * bytes no read of it can vouch for, decide whether the call is one this session may let
 * through. Both answers need a coarser question than the endpoint policy's — "does any word
 * this door read name an issues collection" — because the word that would have settled it is
 * the unreadable one, and asking it of that word is circular.
 *
 * The seam is the question, not the forge: the policy (`bash-api-policy.ts`) changes when a
 * forge adds an issue-filing endpoint, the grammar (`bash-api-argv.ts`) when a CLI gains a
 * flag, and these refusals when the door decides what "unreadable" costs. They were the
 * reason the classifier outgrew the file-size cap.
 */

import { type ForgeApi, type Segment, bareVerb, takesOperand } from "./bash-api-argv.ts";
import {
  decodeEndpoint,
  issuesCollectionTail,
  normalisePath,
  pathToken,
} from "./bash-api-policy.ts";

/**
 * The fallback judgement for a call with no readable path: does any word the classifier
 * DID read name an issues collection?
 *
 * `glab api /projects/1/$(printf issues) -X POST` is the case this exists for — the
 * readable prefix of the path says "issue", and the unreadable suffix is what the shell
 * fills in. Field flags are skipped: their names are an issue's FIELDS, and a variable in
 * a field position says nothing about the endpoint. Method flags and their operands are
 * skipped for the same reason — `POST` is not a path.
 *
 * `skipVerb` skips one more word: when the word the walk would have taken as the VERB is
 * itself the unreadable one (`glab api "$EP" POST -f title=x`), a bare verb is not a path
 * and the collection cannot be named by it. Without the skip, a call whose endpoint nobody
 * read would be refused on the strength of its own verb word.
 */
export function apiNamesCollection(api: ForgeApi, skipVerb: boolean): boolean {
  let expectingOperand = false;
  let seenEndpoint = false;
  let verb = skipVerb;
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
    // The first bare non-verb word is the endpoint; the one after it is the positional
    // verb (`glab api <path> POST`), and a verb never names a collection.
    if (verb && seenEndpoint) {
      verb = false;
      continue;
    }
    seenEndpoint = true;
    // Both shapes of an unreadable endpoint, and both are this walk's business. A
    // WHOLLY-quoted endpoint arrives with its quotes as bytes only on the argv arm
    // (`execFile` sends them), and `pathToken` is the same reading the verdict applies —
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
 * Does any word of a non-`api` segment spell an issues collection path? The coarse
 * companion to `issuesCollectionTail`, used only for the fail-closed case where the
 * word that would have been the verb or the path was unreadable.
 */
export function namesIssuesPath(segment: Segment): boolean {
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
export function unresolvedProgram(segment: Segment): boolean {
  const p = segment.program;
  if (p === "" || /^[A-Za-z0-9._+/-]+$/.test(p)) return false;
  const rest = [p, ...segment.args].map((t) => t.toLowerCase());
  const cli = rest.findIndex((t) => /^(?:\/\S*\/)?(?:gh|glab)$/.test(t) || /^(?:gh|glab)$/.test(t));
  return cli !== -1 && rest.slice(cli + 1).includes("api");
}

/**
 * The word to name the call by: the endpoint, which is the first bare non-verb word the
 * grammar's walk takes as the path.
 *
 * A blanked run is never that word — its bytes were erased, so printing it would name the
 * refusal on a placeholder — and the word after the endpoint is a positional verb, not a
 * path. Both are skipped so the reason string always carries a real endpoint.
 */
export function firstEndpointWord(argv: readonly string[]): string | undefined {
  for (const t of argv) {
    if (t.startsWith("-") || t.length === 0 || bareVerb(t) !== undefined) continue;
    if (hasPlaceholder(t)) continue;
    return t;
  }
  return undefined;
}

/** The two inert placeholders, tested one character at a time so no allocation per word. */
function hasPlaceholder(word: string): boolean {
  for (const c of word) {
    if (c === "\u2205" || c === "\u2206") return true;
  }
  return false;
}
