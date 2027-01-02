/**
 * search-guard — the child-only bash hook for recursive and secret-name searches.
 *
 * The reader in bash-search.ts finds the commands and their directories. This
 * module owns the child's roots, the refused home/root/state trees, the fixed
 * refusal and log vocabulary, and the tool_call binding. It has no opt-out:
 * like the deletion rule it is registered above the subagent-mode no-op so every
 * child in every mode carries it. This is a guardrail, not a sandbox.
 */

import os from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type SearchCall, isSecretLikeWord, readSearchCommands } from "./bash-search.ts";
import { globMatches } from "./search-glob.ts";
import { traversalEscapes } from "./search-tree.ts";
import { trace, traceWarn } from "./trace.ts";
import {
  NOT_JUDGED_LOG_TOKEN,
  SEARCH_LOG_TOKEN,
  SEARCH_ROOT_REASON,
  SEARCH_SECRET_REASON,
  SEARCH_UNREADABLE_REASON,
  SEARCH_UNRESOLVED_REASON,
} from "./write-fence-deletion-tokens.ts";
import { CHILD_TMP_ENV, deletionRootsFrom } from "./write-fence-deletion.ts";
import { appendWriteFenceRefusal } from "./write-fence-log.ts";
import { homeDir, isInside, resolveLikeOs } from "./write-fence-path.ts";

export { SEARCH_COMMANDS } from "./bash-search.ts";

export {
  NOT_JUDGED_LOG_TOKEN,
  SEARCH_LOG_TOKEN,
  SEARCH_ROOT_REASON,
  SEARCH_SECRET_REASON,
  SEARCH_UNREADABLE_REASON,
  SEARCH_UNRESOLVED_REASON,
} from "./write-fence-deletion-tokens.ts";

/** The roots a child may search, as named by its environment and cwd. */
export interface SearchRoots {
  /** The child's initial working directory. */
  cwd: string;
  /** Allowed root labels, for the refusal text. */
  labels: string[];
  /** Allowed roots as resolved paths. */
  allowed: string[];
  /** Allowed roots as lexical paths, when they differ from their realpaths. */
  lexical?: string[];
  /** Additional state/archive trees refused for their whole subtree. */
  refused?: string[];
}

/** A fixed refusal, with no target or secret name in either field. */
export interface SearchHit {
  token: string;
  reason: string;
}

interface ResolvedRoot {
  lexical: string;
  real: string;
}

function joinRaw(base: string, raw: string): string {
  return base.endsWith(path.sep) ? base + raw : `${base}${path.sep}${raw}`;
}

function absolute(raw: string, cwd: string): string {
  return path.isAbsolute(raw) ? raw : joinRaw(cwd, raw);
}

function realPath(raw: string): string | undefined {
  try {
    return resolveLikeOs(raw);
  } catch {
    return undefined;
  }
}

/** Add one usable absolute root, retaining both spellings for symlink-safe checks. */
function rootFrom(raw: string | undefined, cwd: string): ResolvedRoot | undefined {
  if (raw === undefined || raw === "") return undefined;
  const lexical = absolute(raw, cwd);
  const real = realPath(lexical);
  return real === undefined ? undefined : { lexical, real };
}

/** The state and archive trees named by the spawn environment, plus their defaults. */
function stateTrees(env: NodeJS.ProcessEnv, cwd: string): string[] {
  const out = new Set<string>();
  const add = (raw: string | undefined): void => {
    if (raw !== undefined && raw !== "") out.add(absolute(raw, cwd));
  };
  const homes = [...new Set([homeDir(env), os.homedir()])];
  for (const home of homes) {
    add(path.join(home, ".pi", "agent", "ensemble-runs"));
    add(path.join(home, ".pi", "agent", "review-state"));
    add(path.join(home, ".vipune"));
    add(path.join(home, ".cache", "codebase-memory-mcp"));
  }
  for (const agent of [env.PI_AGENT_DIR, env.PI_CODING_AGENT_DIR]) {
    if (agent !== undefined && agent !== "") {
      const root = absolute(agent, cwd);
      add(path.join(root, "ensemble-runs"));
      add(path.join(root, "review-state"));
    }
  }
  add(env.PI_ENSEMBLE_RUNS_DIR);
  add(env.PI_ENSEMBLE_DIR);
  add(env.PI_ENSEMBLE_STATE_DIR);
  add(env.PI_ENSEMBLE_ARCHIVE_DIR);
  add(env.PI_ENSEMBLE_ARCHIVES_DIR);
  if (env.XDG_CACHE_HOME) add(path.join(absolute(env.XDG_CACHE_HOME, cwd), "codebase-memory-mcp"));
  const database = env.VIPUNE_DATABASE_PATH ?? env.VIPUNE_DB_PATH;
  if (database !== undefined && database !== "") {
    const file = absolute(database, cwd);
    add(file);
    add(path.dirname(file));
  } else for (const home of homes) add(path.join(home, ".vipune"));
  return [...out];
}

/** Build the job roots from the raw child environment, never from fence config. */
export function searchRootsFrom(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): SearchRoots {
  const roots: ResolvedRoot[] = [];
  const labels: string[] = [];
  const add = (raw: string | undefined): void => {
    const root = rootFrom(raw, cwd);
    if (root === undefined) return;
    if (roots.some((seen) => seen.lexical === root.lexical && seen.real === root.real)) return;
    roots.push(root);
    labels.push(raw ?? "");
  };
  if (env.PI_ENSEMBLE_ROLE === "ops") {
    // Reuse the deletion rule's ops cwd carve-out: home, / and shared temp
    // directories are not working roots for this rule either.
    for (const label of deletionRootsFrom(env, cwd).labels) add(label);
  } else {
    add(env.PI_ENSEMBLE_WRITE_ROOT);
    add(env.PI_ENSEMBLE_WRITE_SCRATCH);
    add(env[CHILD_TMP_ENV]);
  }
  return {
    cwd,
    labels,
    allowed: roots.map((root) => root.real),
    lexical: roots.map((root) => root.lexical),
    refused: stateTrees(env, cwd),
  };
}

/** Resolve one search root word from the directory of its simple command. */
function resolveRoot(
  word: { text: string; dyn: boolean; glob?: boolean; brace?: boolean },
  dir: string | undefined,
  env: NodeJS.ProcessEnv,
): ResolvedRoot | undefined {
  if (word.dyn) return undefined;
  let text = word.text;
  const brace = word.brace ? /\{[^{}]*(,|\.\.)[^{}]*\}/.exec(text) : undefined;
  const glob = word.glob ? /[*?\[]/.exec(text) : undefined;
  const marker = glob?.index ?? brace?.index;
  if (marker !== undefined) {
    const before = text.slice(0, marker);
    text = before.endsWith(path.sep) ? before : path.dirname(before);
    if (text === "") text = ".";
  }
  if (!path.isAbsolute(text) && dir === undefined) return undefined;
  const lexical = path.isAbsolute(text) ? text : joinRaw(dir ?? path.sep, text);
  const real = realPath(lexical);
  return real === undefined ? undefined : { lexical, real };
}

/** Expand comma brace alternatives; ranges and other expressions fail closed. */
function expandBraces(text: string): string[] | undefined {
  const match = /\{[^{}]*\}/.exec(text);
  if (match === null) return text.includes("{") || text.includes("}") ? undefined : [text];
  const body = match[0].slice(1, -1);
  if (!body.includes(",") || body.includes("..")) return undefined;
  const alternatives = body.split(",");
  if (alternatives.length > 16) return undefined;
  const out: string[] = [];
  for (const alternative of alternatives) {
    const replaced =
      text.slice(0, match.index) + alternative + text.slice(match.index + match[0].length);
    const expanded = expandBraces(replaced);
    if (expanded === undefined) return undefined;
    out.push(...expanded);
    if (out.length > 32) return undefined;
  }
  return out;
}

/** Resolve every root a word can name; undefined means it cannot be judged. */
function resolveRoots(
  word: { text: string; dyn: boolean; glob?: boolean; brace?: boolean },
  dir: string | undefined,
  env: NodeJS.ProcessEnv,
  roots: SearchRoots,
): ResolvedRoot[] | undefined {
  if (word.dyn) return undefined;
  const texts = word.brace ? expandBraces(word.text) : [word.text];
  if (texts === undefined) return undefined;
  const resolved: ResolvedRoot[] = [];
  for (const text of texts) {
    if (word.glob && text.split(path.sep).includes("..")) return undefined;
    const root = resolveRoot({ ...word, text }, dir, env);
    if (root === undefined) return undefined;
    resolved.push(root);
    if (!word.glob) continue;
    // A refused static prefix is already a verdict; do not enumerate a huge
    // home or state tree just to discover that fact again.
    if (refusedLocation(root, roots, env)) continue;
    if (!insideAllowed(root, roots) && refusedRoot(root, roots, env)) continue;
    const matches = globMatches(text, dir ?? path.sep);
    if (matches === undefined) return undefined;
    for (const match of matches) {
      const lexical = path.resolve(match);
      const real = realPath(match);
      if (real === undefined) return undefined;
      resolved.push({ lexical, real });
    }
  }
  return resolved;
}

/** Whether a resolved root is inside at least one allowed job root. */
function insideAllowed(root: ResolvedRoot, roots: SearchRoots): boolean {
  // The realpath is authoritative: a lexical path below a job root must not
  // launder a symlink that resolves into the home or a state tree.
  return roots.allowed.some((allowed) => isInside(root.real, allowed));
}

/** Whether a root is exactly home/root or lies in a refused state tree. */
function refusedLocation(root: ResolvedRoot, roots: SearchRoots, env: NodeJS.ProcessEnv): boolean {
  const candidates = [root.real, root.lexical];
  const exact = [path.sep, homeDir(env), os.homedir()].flatMap((value) => {
    const lexical = path.resolve(value);
    const real = realPath(lexical);
    return real === undefined ? [lexical] : [lexical, real];
  });
  if (candidates.some((candidate) => exact.includes(candidate))) return true;
  const refused = [...(roots.refused ?? []), ...stateTrees(env, roots.cwd)];
  return candidates.some((candidate) =>
    refused.some((raw) => {
      const target = realPath(raw);
      return target === undefined || isInside(candidate, target);
    }),
  );
}

/** Whether a root is a refused location or an ancestor of a job root. */
function refusedRoot(root: ResolvedRoot, roots: SearchRoots, env: NodeJS.ProcessEnv): boolean {
  if (refusedLocation(root, roots, env)) return true;
  const candidates = [root.real, root.lexical];
  const allowed = [...roots.allowed, ...(roots.lexical ?? [])];
  return candidates.some((candidate) =>
    allowed.some((allowedRoot) => isInside(allowedRoot, candidate)),
  );
}

/** Judge one reader call, returning the first fixed refusal or undefined. */
function judgeCall(
  call: SearchCall,
  roots: SearchRoots,
  env: NodeJS.ProcessEnv,
): SearchHit | undefined {
  const secret = call.words.some(isSecretLikeWord);
  const words = call.roots.length > 0 ? call.roots : [{ text: ".", dyn: false }];
  let outside = false;
  for (const word of words) {
    const resolved = resolveRoots(word, call.dir, env, roots);
    if (resolved === undefined) {
      if (call.recursive) {
        return { token: SEARCH_LOG_TOKEN, reason: SEARCH_UNRESOLVED_REASON };
      }
      // A non-recursive grep may name a glob or an expansion. It is not a
      // directory walk; only the secret-name rule needs a conservative answer.
      if (secret) return { token: SEARCH_LOG_TOKEN, reason: SEARCH_SECRET_REASON };
      continue;
    }
    for (const root of resolved) {
      const locationRefused = refusedLocation(root, roots, env);
      const allowed = insideAllowed(root, roots);
      const lexicallyInside = [...(roots.lexical ?? []), ...roots.allowed].some((allowedRoot) =>
        isInside(root.lexical, allowedRoot),
      );
      if (call.recursive && locationRefused) {
        return { token: SEARCH_LOG_TOKEN, reason: SEARCH_ROOT_REASON };
      }
      if (call.recursive && call.followsSymlinks && lexicallyInside && !allowed) {
        return { token: SEARCH_LOG_TOKEN, reason: SEARCH_ROOT_REASON };
      }
      if (
        call.recursive &&
        call.followsSymlinks &&
        allowed &&
        traversalEscapes(root.lexical, roots.allowed, (target) =>
          refusedLocation({ lexical: target, real: realPath(target) ?? target }, roots, env),
        )
      ) {
        return { token: SEARCH_LOG_TOKEN, reason: SEARCH_ROOT_REASON };
      }
      if (allowed && !locationRefused) continue;
      outside = true;
      if (call.recursive && refusedRoot(root, roots, env)) {
        return { token: SEARCH_LOG_TOKEN, reason: SEARCH_ROOT_REASON };
      }
    }
  }
  if (outside && secret) return { token: SEARCH_LOG_TOKEN, reason: SEARCH_SECRET_REASON };
  return undefined;
}

/** The first search this child may not run, or undefined when every search is allowed. */
export function firstSearchOutside(
  command: string,
  roots: SearchRoots,
  env: NodeJS.ProcessEnv = process.env,
): SearchHit | undefined {
  const read = readSearchCommands(command, roots.cwd, env);
  if (!read.parsed) return { token: NOT_JUDGED_LOG_TOKEN, reason: SEARCH_UNREADABLE_REASON };
  for (const call of read.calls) {
    const hit = judgeCall(call, roots, env);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

/** The refusal shown to the child: rule, allowed roots and the compliant alternative. */
export function searchRefusalText(roots: SearchRoots, why: string): string {
  const allowed = roots.labels.length > 0 ? roots.labels.join(", ") : "none";
  return `Refused: ${why}. Allowed roots: ${allowed}. Search only inside those roots; use the codebase-memory MCP tools for its index. To test whether a variable is set, run [ -n "\${VAR:-}" ] in your own shell and report only yes or no — never search for its name.`;
}

/** Register the always-on, child-only search guard. No environment switch is read. */
export function registerSearchGuard(
  pi: ExtensionAPI,
  deps: { roots?: SearchRoots; env?: NodeJS.ProcessEnv; cwd?: string } = {},
): void {
  const env = deps.env ?? process.env;
  const roots = deps.roots ?? searchRootsFrom(env, deps.cwd ?? process.cwd());
  const log = {
    scratch: env.PI_ENSEMBLE_WRITE_SCRATCH,
    repo: env.PI_ENSEMBLE_WRITE_REPO,
  };
  pi.on("tool_call", async (event) => {
    try {
      if (event.toolName !== "bash") return;
      const command = (event.input as { command?: unknown } | undefined | null)?.command;
      if (typeof command !== "string") return;
      const hit = firstSearchOutside(command, roots, env);
      if (hit === undefined) return;
      const reason = searchRefusalText(roots, hit.reason);
      recordRefusal(log, hit.token, reason, env.PI_ENSEMBLE_ROLE);
      return { block: true, reason };
    } catch {
      const reason = searchRefusalText(roots, SEARCH_UNREADABLE_REASON);
      trace(`search-guard: refused a search (${NOT_JUDGED_LOG_TOKEN})`);
      recordRefusal(log, NOT_JUDGED_LOG_TOKEN, reason, env.PI_ENSEMBLE_ROLE);
      return { block: true, reason };
    }
  });
}

/** Record only the fixed token and the already-redacted refusal text. */
function recordRefusal(
  log: { scratch?: string; repo?: string },
  token: string,
  reason: string,
  role: string | undefined,
): void {
  if (log.scratch !== undefined && log.scratch !== "") {
    appendWriteFenceRefusal(
      log.scratch,
      { tool: "bash", path: token, reason, at: Date.now() },
      log.repo,
    );
    trace(`search-guard: refused a search (${token})`);
    return;
  }
  traceWarn(
    `search-guard: refused a search (${token}) for the ${role ?? "unroled"} child — not counted, it has no scratch dir`,
  );
}
