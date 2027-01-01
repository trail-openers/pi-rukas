/**
 * public-hygiene-visibility — is the repository this publish writes to PUBLIC?
 * (#1788 round 1, PM design decision)
 *
 * The guard exists to protect PUBLIC repositories. A private one — a personal
 * backlog, a downstream factory's private project — has no public to protect,
 * and refusing its commit messages, PR bodies and pushes because a term sits on
 * the operator's list is not privacy: it is the friction that gets the whole
 * guard switched off for the repositories that do publish. So every surface is
 * asked one question first — which repository does this write to, and is that
 * repository private?
 *
 * ## Only a positive `private: true` skips a check
 *
 * `gh api repos/OWNER/REPO --jq .private` answers, in argv form under a wall
 * clock, once per OWNER/REPO for the life of the process. `true` means skip the
 * surface; `false` means check it. Every other answer — no remote, an
 * unparseable URL, a non-GitHub host (`gh` knows nothing about a GitLab
 * project's visibility, and pretending otherwise would report a private GitLab
 * repo as public), no `gh` on PATH, a network failure, an unknown repository, an
 * unparseable body, or a lookup that never finished inside its bound — means
 * CHECK. That is the guard's standing rule that "could not tell" is never
 * "clean", and it is also the cheap direction to be wrong in: a failed lookup
 * costs a checked private repo, while the other direction costs a leak. The
 * boolean exemption still has no third answer; the refusal renderer additionally
 * receives the `could-not-check` state so it never calls an unknown target public.
 *
 * ## The cache
 *
 * Keyed on `host` plus `OWNER/REPO` in one process-wide table (see
 * `CACHE_GLOBAL` for why that table hangs off a plain global rather than a
 * `Symbol.for` key). A repository's visibility does not
 * change while a session runs, and a TTL is a knob nobody would set correctly.
 * The table holds the in-flight PROMISE as well as the answer, so twenty
 * concurrent publishes in one repository ask `gh` once rather than twenty times.
 *
 * **Only an obtained answer is cached** (#1788 round 2). A lookup that threw or
 * never answered inside its bound is an absence of information, not information,
 * and pinning it for the life of the process meant one transient network blip at
 * the start of a long session silenced the visibility gate for every later
 * publish to that repository — the exact fail-open the module's own headline
 * rule forbids. A failed lookup is traced (slug plus error name only) and left
 * out of the table, so the next publish asks again.
 *
 * The host is part of the key because a slug says nothing on its own: two
 * forges can host `acme/widget` and disagree about its visibility, and a cached
 * answer carried from one to the other would be a wrong answer delivered with
 * full confidence.
 *
 * ## The resolver is injected
 *
 * `VisibilityFn` is the seam: production asks `gh`, every test hands in a
 * function. Nothing in this module reaches the network on its own — the default
 * lookup is passed an executor by its caller — so the offline suite cannot dial
 * a forge by accident.
 *
 * A non-GitHub `host` is the explicit "unknown, so check" outcome: answered
 * without a lookup, traced once per slug, and never cached — the outcome follows
 * from the host alone, so re-deriving it costs nothing and a cached trace would
 * be the only reason to keep the entry.
 */

import { execp } from "./exec.ts";
import {
  type DenylistRead,
  genericCategoryOf,
  matchDenylist,
  readPublicDenylist,
} from "./public-denylist.ts";
import { trace, traceWarn } from "./trace.ts";
import type { ExecFn } from "./worktree.ts";

/** The one host whose repository visibility `gh` can answer for. */
export const GITHUB_HOST = "github.com";

/** Bound on the visibility question. Generous over a normal `gh api` round trip. */
export const VISIBILITY_TIMEOUT_MS = 10_000;

/** `OWNER/REPO` as it arrived from a flag, an endpoint, a remote URL or a forge. */
export interface RepoTarget {
  owner: string;
  repo: string;
  /**
   * The host the target came from, when the caller knows it (a forge adapter
   * knows its own; a remote URL parses one). Part of the cache key, and the
   * thing that makes a non-GitHub host an explicit "unknown, so check".
   */
  host?: string;
  /** Where the slug was named, when the resolver knows it. */
  resolvedFrom?:
    | "repository-flag"
    | "api-endpoint"
    | "clone-origin"
    | "remote"
    | "push-url"
    | "forge";
  /** Where the host came from when it was not named with the slug. */
  hostSource?:
    | "remote-url"
    | "clone-origin"
    | "endpoint"
    | "push-url"
    | "forge"
    | "repository-flag"
    | "environment";
}

/** What the visibility question established, rather than a boolean's lossy summary. */
export type VisibilityState = "private" | "confirmed-public" | "could-not-check";

/** The target and visibility answer shared by every refusal renderer. */
export interface RefusalContext {
  visibility: VisibilityState;
  target?: RepoTarget;
  /** Forge family used to qualify the surface (for example, pull request body). */
  surface?: string;
  /** The matcher used to keep a private term out of target metadata too. */
  deny?: DenylistRead;
}

/** The options accepted by the visibility resolver. */
export interface VisibilityOpts {
  host?: string;
  lookup?: VisibilityFn;
  exec?: ExecFn;
  cwd?: string;
  timeoutMs?: number;
}

/** `owner/repo`, for the cache key and the one trace line this module writes. */
export function targetSlug(t: RepoTarget): string {
  return `${t.owner}/${t.repo}`;
}

/** A trace label that cannot repeat a denylisted component, slug, host, or full label. */
export function safeTargetLabel(target: RepoTarget, deny = readPublicDenylist()): string {
  const privateValue = (value: string): boolean => {
    if (deny.state === "ok" && matchDenylist(deny.entries, value) !== undefined) return true;
    return genericCategoryOf(value) !== undefined;
  };
  const slug = targetSlug(target);
  const label = `${slug} on ${target.host || "unknown host"}`;
  if (
    privateValue(slug) ||
    privateValue(target.owner) ||
    privateValue(target.repo) ||
    (target.host !== undefined && privateValue(target.host)) ||
    privateValue(label)
  )
    return "withheld target";
  return label;
}

/**
 * Does this target name a repository the host could answer about?
 *
 * A `RepoTarget` is a licence: only a positive private answer skips a publish
 * check, so whoever hands one to `isPrivateTarget` decides whether the scan runs.
 * That makes the target's SHAPE part of the trust decision, not just its host.
 * github.com serves one repository per owner, so a slug carrying a separator is
 * not a slug the host publishes — `gh api repos/group/sub/project` reports on a
 * path, and a `true` from it is an answer about nothing. The two halves are
 * checked, not just the owner: `ghVisibility` builds that one endpoint from
 * `owner` and `repo`, so `"acme" + "corp/widget"` is the same unpublished path as
 * `"acme/corp" + "widget"`, and an empty half makes the slug carry its own
 * separator — either half, including an empty one, puts a separator in that
 * endpoint. Answering such a slug would turn an unverified claim into the one
 * outcome that stops a check, which is the
 * direction this module's standing rule refuses: "could not tell" is never
 * "clean", and here it is never "private" either.
 *
 * Every producer of a `RepoTarget` refuses this shape already; the rule is asked
 * HERE as well because this is the seam that turns an answer into a licence, and
 * a licence should not depend on the rule holding at every caller. The `host` it
 * is asked of is the effective host — the one the transport branch below would
 * ask `gh` about — not `target.host` alone, or a caller supplying `opts.host`
 * could route a malformed slug into the lookup past the rule. Only GitHub gets
 * the one-owner rule: a GitLab namespace legitimately nests, and a deep
 * non-GitHub slug stays checkable — answered without a lookup, as any non-GitHub
 * host already is.
 */
function namesHostedRepo(t: RepoTarget, host: string | undefined): boolean {
  if ((host ?? GITHUB_HOST) !== GITHUB_HOST) return true;
  return t.owner !== "" && t.repo !== "" && !t.owner.includes("/") && !t.repo.includes("/");
}

/**
 * Asks whether a repository is private. `true` ONLY on a positive private
 * answer; a resolver that throws or hangs is treated as unknown (check).
 */
export type VisibilityFn = (target: RepoTarget) => Promise<boolean>;

/**
 * Where the table actually lives: a PLAIN named global, not `Symbol.for`.
 *
 * The table used to hang off a `Symbol.for` key on the theory that two copies of
 * this module in one process share it. They do not. Bun's module registry hands
 * out a distinct module instance per distinct import SPECIFIER, so a test that
 * reaches this file by one path and the guard that reaches it by another each
 * got their own `Symbol.for` slot — and the twenty concurrent publishes that are
 * supposed to share one repository answer re-asked `gh`, because the cache each
 * believed it was writing to was the one its own copy owned. A string key on
 * `globalThis` is the only place two instances of this file genuinely meet, and
 * it carries the package name for the same reason the symbol did. The symbol is
 * kept as the cache's identity in traces and tests; the string is its address.
 */
const CACHE_GLOBAL = "__piRukasPublicHygieneVisibilityCache";

/** The cache key: a slug on one host is not the same repository on another. */
function cacheKey(host: string | undefined, slug: string): string {
  return `${host ?? GITHUB_HOST} ${slug}`;
}

/** Slug → already traced, so a repeated call does not repeat the line. */
const TRACED_KEY = Symbol.for("pi-rukas.publicHygiene.visibilityTraced");

function tracedTable(): Set<string> {
  const g = globalThis as Record<symbol, Set<string> | undefined>;
  g[TRACED_KEY] ??= new Set();
  return g[TRACED_KEY] as Set<string>;
}

/** Trace `line` the first time this process sees it, and only then. */
function traceOnce(line: string): void {
  const seen = tracedTable();
  if (seen.has(line)) return;
  seen.add(line);
  trace(line);
}

/**
 * The sentinel a failed or timed-out lookup resolves to.
 *
 * It is deliberately NOT `false`. `false` is a real answer — "this repository is
 * public, check it" — and a failure must not be able to impersonate one. The
 * first shape of this code used `false` for both, and the rule that drops a
 * failed lookup from the cache then dropped every legitimate public answer with
 * it: the cache held nothing and every publish re-asked the forge, which is the
 * opposite of what a cache is for. The sentinel is a value no honest lookup
 * returns, so the two cases stay distinguishable at the one place it matters.
 *
 * A caller still sees `false` either way — that is the guard's standing rule
 * that "could not tell" is never "clean", applied to the lookup's own failure.
 */
const LOOKUP_FAILED = "failed" as const;

/** An in-flight lookup's result: an answer, or the sentinel. */
type LookupOutcome = boolean | typeof LOOKUP_FAILED;

interface CachedAnswer {
  /** The obtained answer, or undefined while the lookup is still in flight. */
  answer: boolean | undefined;
  /** The in-flight promise, shared so concurrent publishes ask `gh` once. */
  pending: Promise<LookupOutcome>;
}

function cacheTable(): Map<string, CachedAnswer> {
  const g = globalThis as unknown as Record<string, Map<string, CachedAnswer> | undefined>;
  g[CACHE_GLOBAL] ??= new Map();
  return g[CACHE_GLOBAL] as Map<string, CachedAnswer>;
}

/** Test seam: forget every visibility answer this process holds. */
export function resetVisibilityCacheForTests(): void {
  cacheTable().clear();
}

/**
 * How many lookups THIS CACHE holds an obtained answer for. Read from the
 * table's size rather than a counter, so a test that resets the cache also
 * resets the count — and the assertion stays about the cache, which is the
 * thing under test. An entry appears only once its answer is obtained, so a
 * failed or timed-out lookup leaves the count exactly where it was.
 */
export function visibilityLookupCount(): number {
  return cacheTable().size;
}

/**
 * Is `target` a private repository? `false` (check it) on any doubt at all.
 *
 * `host`, when supplied, is the host of the remote the target came from: a
 * non-GitHub host is answered without a lookup, because `gh` has no idea what a
 * GitLab or self-hosted project's visibility is and a wrong `false` there would
 * be an unverified claim rather than a conservative one.
 *
 * A slug the host does not serve is refused the same way and for the same
 * reason — see {@link namesHostedRepo}, which is asked of the same effective
 * host the lookup below is issued against. It is asked BEFORE the cache, so a
 * `true` cached under a real slug can never be re-served to a malformed one.
 */
export async function assessTargetVisibility(
  target: RepoTarget,
  opts: VisibilityOpts = {},
): Promise<{ private: boolean; state: VisibilityState }> {
  // A blank host names no forge and is handled as unknown below, never as
  // github.com.
  const host = (opts.host ?? target.host) || undefined;
  const slug = targetSlug(target);
  // An absent host is not github.com. In particular, a failed remote read must
  // not turn into a GitHub lookup whose positive answer can waive the text check.
  if (host === undefined) {
    traceOnce("public-hygiene: target has no resolved forge host — checking");
    return { private: false, state: "could-not-check" };
  }
  // A repository flag without a host may name a different forge from this
  // clone's origin. The origin is disclosed to the refusal renderer, but its
  // answer is not a licence to skip checking the flag's actual target.
  if (target.hostSource === "clone-origin") {
    traceOnce("public-hygiene: target has only an origin-inferred host — checking");
    return { private: false, state: "could-not-check" };
  }
  // Asked before the cache and before the transport: a slug the host does not
  // serve must not reach `gh`, must not reach an injected resolver, and must not
  // be served a cached `true` — the answer is refused on its shape alone.
  if (!namesHostedRepo(target, host)) {
    traceOnce(
      `public-hygiene: ${safeTargetLabel(target)} is not a repository this host serves — checking`,
    );
    return { private: false, state: "could-not-check" };
  }
  // A non-GitHub host is not evidence that the repository is public: `gh` cannot
  // answer its visibility, so the text is checked without a lookup.
  if (host !== GITHUB_HOST) {
    // An explicit "unknown, so check": `gh` has no idea what a GitLab or
    // self-hosted project's visibility is, and a wrong `false` there would be
    // an unverified claim rather than a conservative one. Said once per slug —
    // the answer is derived from the host every time and never stored, so the
    // trace is the only thing a repeated call would duplicate.
    traceOnce(`public-hygiene: ${safeTargetLabel(target)} is not github.com — checking`);
    return { private: false, state: "could-not-check" };
  }
  const key = cacheKey(host, slug);
  const table = cacheTable();
  const hit = table.get(key);
  if (hit !== undefined) {
    // An in-flight entry is shared rather than re-issued, which is the whole
    // point of caching the promise: twenty publishes in one repository ask
    // `gh` once.
    if (hit.answer === undefined) {
      // Still in flight — the caller joins this lookup rather than starting
      // another one, and gets the plain-boolean reading of the outcome.
      return hit.pending.then(visibilityOutcome);
    }
    return {
      private: hit.answer,
      state: hit.answer ? "private" : "confirmed-public",
    };
  }
  const lookup =
    opts.lookup ??
    ((t: RepoTarget) => ghVisibilityAnswer(t, opts.exec ?? execp, opts.cwd ?? ".", opts.timeoutMs));
  // A bounded question: an executor that ignores the timeout it is handed must
  // not hang a tool_call hook, because a guard that hangs a session is a guard
  // an operator disables. A lookup that never answers comes back as
  // `LOOKUP_FAILED`, which the caller below turns into "check it".
  const pending: Promise<LookupOutcome> = bounded(
    // The caller's bound wins when it gave one: an executor that hangs must not
    // be allowed to hold a publish open for the 10 s default when the caller
    // asked for 50 ms. With no bound from the caller this is the module default.
    opts.timeoutMs ?? VISIBILITY_TIMEOUT_MS,
    Promise.resolve()
      .then(() => lookup(target))
      .then((answer) => {
        if (typeof answer !== "boolean") throw new Error("invalid visibility response");
        return answer;
      })
      .catch((err: unknown) => {
        // The reason is a category, never repository text beyond the slug.
        traceWarn(
          `public-hygiene: visibility lookup failed for ${safeTargetLabel(target)} (${errName(err)}) — visibility unknown, checking`,
        );
        return LOOKUP_FAILED;
      }),
  );
  // The in-flight entry goes in NOW, so twenty concurrent publishes to one
  // repository share this promise and ask `gh` once — the behaviour the cache
  // existed for. An entry is an object rather than a bare promise because an
  // entry whose `answer` is still `undefined` is a LOOKUP IN FLIGHT (its
  // `pending` is what a concurrent call joins) while an entry with an answer is
  // a RESULT, and only a result may survive: a failed or timed-out lookup
  // removes its own entry, so the next publish asks again (see the header).
  const entry: CachedAnswer = { answer: undefined, pending };
  table.set(key, entry);
  void pending.then((outcome) => {
    // The entry this call installed is the one a failure invalidates — the
    // entry under `key` may by now be some later call's in-flight lookup, and
    // deleting THAT would re-open a cache hit the process is still relying on.
    if (outcome === LOOKUP_FAILED) {
      if (table.get(key) === entry) table.delete(key);
      return;
    }
    // Answered: the same entry object, now carrying the result, so an in-flight
    // entry becomes a RESULT and nothing else about the table changes. A real
    // `false` — public, check it — is an answer, and it stays.
    entry.answer = outcome;
  });
  // The boolean seam maps a failed lookup to `false` (check it), while the
  // state seam retains `could-not-check` for the refusal renderer.
  return pending.then(visibilityOutcome);
}

/** The boolean seam remains for callers that only need the private exemption. */
export function isPrivateTarget(target: RepoTarget, opts: VisibilityOpts = {}): Promise<boolean> {
  return assessTargetVisibility(target, opts).then((answer) => answer.private);
}

/** Convert the cache's internal outcome without losing a failed lookup. */
function visibilityOutcome(outcome: LookupOutcome): {
  private: boolean;
  state: VisibilityState;
} {
  if (outcome === LOOKUP_FAILED) return { private: false, state: "could-not-check" };
  return outcome
    ? { private: true, state: "private" }
    : { private: false, state: "confirmed-public" };
}

/** A rejection's name/code, the only thing a trace may print about it. */
function errName(err: unknown): string {
  const code = (err as { code?: unknown })?.code;
  if (typeof code === "string") return code;
  return err instanceof Error && err.name ? err.name : "error";
}

/** Resolve `work`, or `LOOKUP_FAILED` once `ms` has passed. */
async function bounded(ms: number, work: Promise<LookupOutcome>): Promise<LookupOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<LookupOutcome>((resolve) => {
    timer = setTimeout(() => resolve(LOOKUP_FAILED), ms);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Ask `gh` whether OWNER/REPO is private. argv form, so the slug is one
 * argument and cannot carry a flag; any failure at all resolves `false`.
 */
async function visibilityReply(
  target: RepoTarget,
  exec: ExecFn,
  cwd: string,
  timeoutMs: number,
): Promise<string> {
  const { stdout } = await exec("gh", {
    argv: ["api", `repos/${target.owner}/${target.repo}`, "--jq", ".private"],
    cwd,
    timeout: timeoutMs,
    maxBuffer: 64 * 1024,
  });
  return stdout;
}

/**
 * The strict visibility answer used by the guard. A malformed reply is a
 * failed lookup, not evidence that the repository is public.
 */
export async function ghVisibilityAnswer(
  target: RepoTarget,
  exec: ExecFn,
  cwd: string,
  timeoutMs = VISIBILITY_TIMEOUT_MS,
): Promise<boolean> {
  const answer = (await visibilityReply(target, exec, cwd, timeoutMs)).trim().toLowerCase();
  if (answer === "true") return true;
  if (answer === "false") return false;
  throw new Error("invalid visibility response");
}

/** The original boolean raw lookup, retained for its direct callers. */
export async function ghVisibility(
  target: RepoTarget,
  exec: ExecFn,
  cwd: string,
  timeoutMs = VISIBILITY_TIMEOUT_MS,
): Promise<boolean> {
  // Anything other than a positive private answer means CHECK. The strict
  // wrapper above is what preserves the distinction between `false` and a
  // malformed response for refusal wording.
  return (await visibilityReply(target, exec, cwd, timeoutMs)).trim().toLowerCase() === "true";
}
