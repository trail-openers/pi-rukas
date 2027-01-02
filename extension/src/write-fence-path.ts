/**
 * write-fence-path — the path rule for the /work write fence (#1655).
 *
 * A developer child works in its own detached worktree, but nothing stopped a
 * write aimed at the repo root (or a sibling worktree). It landed silently and
 * surfaced only at consolidation, as a dirty repo root, after the whole develop
 * spend. This module decides, for one target path, whether the write stays
 * inside the child's write root.
 *
 * The target is resolved THE WAY THE OS DOES: each symlink is followed as it is
 * met, and `..` is applied to the real parent. Lexical normalisation
 * (`path.resolve`) is deliberately not used: `<worktree>/node_modules/../bin/x`
 * stays inside the worktree lexically, but the OS writes `<repo>/bin/x`.
 *
 * Allowed, by resolved realpath: the write root, the cycle scratch dir, the
 * child's named scratch dir, the OS temp dirs, and — through the worktree's
 * own provisioned dependency links only — the tree that link points at. A provisioned link is one the worktree
 * provisioning made: its target must be the main checkout's own tree at the same
 * relative location. Everything else is refused. A root that is set but unusable
 * fails closed: only scratch and temp stay writable.
 */

import { lstatSync, readlinkSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { CHILD_SCRATCH_ENV } from "./child-scratch-env.ts";
import { trace } from "./trace.ts";
import { NESTED_DEP, SHAREABLE_DEPS } from "./worktree-dep-contract.ts";

/** Symlink hops allowed before a resolution is treated as a loop. */
const MAX_SYMLINK_DEPTH = 32;

/** A directory the fence compares against, held both as the child named it and as its realpath. */
interface Dir {
  lexical: string;
  real: string;
}

/** The fence's view of the environment the companion was loaded into. */
export interface FenceConfig {
  /** Usable write root. Undefined when the root the driver set is unusable: then only scratch and temp are writable. */
  root?: Dir;
  /** The main checkout's realpath. A provisioned dependency link must point at its own tree there. */
  repo?: string;
  /** The root exactly as the driver set it, named in every refusal. */
  rootLabel: string;
  /** Realpaths of the trees a write may always land in: scratch and the OS temp dirs. */
  allowed: string[];
  /** When the fence loaded: a dependency link newer than this was made by the child, not provisioned. */
  loadedAt: number;
}

/** Options for judgeWrite. */
export interface JudgeOpts {
  /**
   * The command may create links whose names cannot be known in advance
   * (archive extraction, `cp -a`). A path that does not exist yet is then refused.
   */
  linkedCommand?: boolean;
  /**
   * Absolute lexical names of the symbolic links this command creates (`ln -s`).
   * A path under one of them is refused: the link may change what it resolves to.
   */
  throughLinks?: string[];
}

export type WriteJudgement = { ok: true } | { ok: false; message: string };

/** `~` and `~/` as the home directory. Every other path, including `~user`, is returned unchanged. */
export function expandHome(p: string, home: string = homeDir()): string {
  return p === "~" || p.startsWith("~/") ? home + p.slice(1) : p;
}

/**
 * The home directory every `~` and `$HOME` expansion resolves to. Read from the live
 * environment first, as the shell does: Bun's os.homedir() snapshots HOME at startup.
 *
 * `env` is optional and defaults to the live environment. A caller that judges a path for a
 * CHILD (the #2200 deletion rule's `ops` carve-out) passes the child's own env, so the home it
 * refuses is the one that child's `~` expands to — and so it agrees with the `TMPDIR` read from
 * that same env, rather than comparing one env's home against another's temp root.
 */
export function homeDir(env: NodeJS.ProcessEnv = process.env): string {
  const home = env.HOME;
  return home !== undefined && path.isAbsolute(home) ? home : os.homedir();
}

/**
 * The entry at `p`, or undefined when there is none. Any other failure (EACCES on
 * a parent, ENOTDIR under a file) throws: the path cannot be judged, so it is refused.
 */
function lstatOf(p: string) {
  try {
    return lstatSync(p);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

/**
 * Resolve an absolute path the way the OS does. A symlink is followed where it
 * sits, so a `..` after it climbs from its target. A segment that does not exist
 * is taken lexically: the nearest existing ancestor is already resolved by then.
 * Throws on a symlink loop, which the caller turns into a refusal.
 */
export function resolveLikeOs(abs: string, depth = 0, probe?: { missing: boolean }): string {
  if (depth > MAX_SYMLINK_DEPTH) throw new Error(`too many symbolic links resolving ${abs}`);
  let cur: string = path.sep;
  for (const seg of abs.split(path.sep)) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      cur = path.dirname(cur);
      continue;
    }
    const next = path.join(cur, seg);
    const st = lstatOf(next);
    if (st?.isSymbolicLink()) {
      // Joined raw, not path.resolve'd: a link's own `..` must still be resolved by the OS rule.
      const target = readlinkSync(next);
      cur = resolveLikeOs(
        path.isAbsolute(target) ? target : `${cur}${path.sep}${target}`,
        depth + 1,
        probe,
      );
    } else {
      // A segment that does not exist yet is taken lexically; `probe` records that it was.
      if (!st && probe) probe.missing = true;
      cur = next;
    }
  }
  return cur;
}

/**
 * resolveLikeOs, or undefined when the path cannot be resolved. Exported for
 * #1879: the read-only dependency rule judges the RESOLVED path, so a
 * provisioned link into the main checkout's tree resolves to the tree it really
 * writes — which is exactly the shape the incident had.
 */
export function safeResolve(p: string): string | undefined {
  try {
    return resolveLikeOs(path.resolve(p));
  } catch {
    return undefined;
  }
}

/** `child` is `parent` or lies beneath it. */
export function isInside(child: string, parent: string): boolean {
  const prefix = parent.endsWith(path.sep) ? parent : parent + path.sep;
  return child === parent || child.startsWith(prefix);
}

/** A segment that names an entry, not `.`, `..` or nothing. */
function isPlainName(seg: string): boolean {
  return seg !== "" && seg !== "." && seg !== "..";
}

/** An absolute path that names an existing directory, as lexical and real. Undefined otherwise. */
function usableDir(raw: string | undefined): Dir | undefined {
  if (raw === undefined || !path.isAbsolute(raw)) return undefined;
  try {
    if (!statSync(raw).isDirectory()) return undefined;
  } catch {
    return undefined;
  }
  const lexical = path.resolve(raw);
  const real = safeResolve(lexical);
  return real === undefined ? undefined : { lexical, real };
}

/**
 * The fence's config from the child's environment, or undefined when the fence
 * is off: no PI_ENSEMBLE_WRITE_ROOT (the child is not a fenced dispatch), or
 * PI_ENSEMBLE_WRITE_FENCE=0 (the operator's escape hatch).
 */
export function loadFenceConfig(env: NodeJS.ProcessEnv): FenceConfig | undefined {
  const rawRoot = env.PI_ENSEMBLE_WRITE_ROOT;
  if (rawRoot === undefined || env.PI_ENSEMBLE_WRITE_FENCE === "0") return undefined;
  const root = usableDir(rawRoot);
  const repoRaw = env.PI_ENSEMBLE_WRITE_REPO;
  const repo = usableDir(repoRaw)?.real;
  if (repoRaw !== undefined && repo === undefined) {
    trace(
      `write-fence: PI_ENSEMBLE_WRITE_REPO (${repoRaw}) is not a usable directory; no dependency link is provisioned`,
    );
  }
  // The main checkout and its .git: a temp dir that holds or sits inside either is not a temp dir.
  const guards = [root?.real, repo, repo && safeResolve(path.join(repo, ".git"))].filter(
    (g): g is string => g !== undefined,
  );
  const scratch = env.PI_ENSEMBLE_WRITE_SCRATCH;
  const allowed = new Set<string>();
  const scratchReal = scratch && path.isAbsolute(scratch) ? safeResolve(scratch) : undefined;
  if (scratchReal !== undefined) allowed.add(scratchReal);
  const childScratch = env[CHILD_SCRATCH_ENV];
  const childScratchReal =
    childScratch && path.isAbsolute(childScratch) ? usableDir(childScratch)?.real : undefined;
  if (
    childScratchReal !== undefined &&
    !guards.some((g) => isInside(childScratchReal, g) || isInside(g, childScratchReal))
  ) {
    allowed.add(childScratchReal);
  }
  for (const dir of [os.tmpdir(), "/tmp", "/private/tmp"]) {
    const real = safeResolve(dir);
    if (real === undefined) continue;
    if (guards.some((g) => isInside(g, real) || isInside(real, g))) {
      trace(
        `write-fence: temp dir ${dir} holds or sits inside the repo; not writable through the fence`,
      );
      continue;
    }
    allowed.add(real);
  }
  return {
    root,
    repo,
    rootLabel: rawRoot,
    allowed: [...allowed],
    loadedAt: Date.now(),
  };
}

/**
 * The path of `abs` relative to the worktree, when it lies inside it. The child's
 * cwd may name the worktree through a symlink, so both spellings are tried.
 */
function relativeToRoot(abs: string, root: Dir): string | undefined {
  for (const base of [root.lexical, root.real]) {
    if (abs.startsWith(base + path.sep)) return abs.slice(base.length + 1);
  }
  return undefined;
}

/**
 * A write to `abs` is inside the worktree's own provisioned dependency tree when
 * its path runs through a dependency link the worktree owns, and the resolved
 * target lies inside what that link points at. A provisioned link is one of the
 * shareable deps at the root, or `node_modules` one package directory down, and
 * it must point at the main checkout's OWN tree at the same relative location
 * (`<worktree>/extension/node_modules` → `<repo>/extension/node_modules`). A link
 * to any other `node_modules` is not provisioned, whatever its name.
 */
function dependencyLinkAllows(abs: string, cfg: FenceConfig, resolved: string): boolean {
  const { root, repo } = cfg;
  if (!root || repo === undefined) return false;
  const rel = relativeToRoot(abs, root);
  if (rel === undefined) return false;
  const [first, second] = rel.split(path.sep);
  if (first === undefined || !isPlainName(first)) return false;
  const links: string[] = [];
  if ((SHAREABLE_DEPS as readonly string[]).includes(first)) links.push(first);
  if (second === NESTED_DEP) links.push(path.join(first, second));
  return links.some((linkRel) => {
    const link = path.join(root.real, linkRel);
    const st = lstatOf(link);
    // A link the child made after it started is not provisioned, whatever it points at.
    if (!st?.isSymbolicLink() || st.ctimeMs >= cfg.loadedAt) return false;
    const real = safeResolve(link);
    const expected = safeResolve(path.join(repo, linkRel));
    if (real === undefined || real !== expected) return false;
    return isInside(resolved, real);
  });
}

/**
 * Judge one write. `target` is what the tool was given (relative paths resolve
 * against `cwd`, the child's own working directory). The refusal message names
 * the path and the write root, and says nothing about the scratch or temp
 * allowances, so the child can correct itself without learning the rule's gaps.
 */
export function judgeWrite(
  target: string,
  cwd: string,
  cfg: FenceConfig,
  opts: JudgeOpts = {},
): WriteJudgement {
  const abs = path.isAbsolute(target) ? target : `${cwd}${path.sep}${target}`;
  const probe = { missing: false };
  let resolved: string;
  try {
    resolved = resolveLikeOs(abs, 0, probe);
  } catch (err) {
    return refuse(target, `it could not be resolved (${(err as Error).message})`);
  }
  if (opts.linkedCommand && probe.missing) {
    return refuse(
      target,
      "it is under a path this command creates, so it cannot be checked before the command runs. Write it in a separate command",
    );
  }
  const lexical = path.resolve(abs);
  if ((opts.throughLinks ?? []).some((name) => lexical !== name && isInside(lexical, name))) {
    return refuse(
      target,
      "it is under a link this command creates, so it cannot be checked before the command runs. Write it in a separate command",
    );
  }
  if (cfg.allowed.some((dir) => isInside(resolved, dir))) return { ok: true };
  if (!cfg.root) {
    return refuse(
      target,
      `the write root is unusable (${JSON.stringify(cfg.rootLabel)}), so only the scratch and temp directories are writable until the driver sets a valid worktree`,
    );
  }
  if (isInside(resolved, cfg.root.real)) return { ok: true };
  if (dependencyLinkAllows(abs, cfg, resolved)) return { ok: true };
  return refuse(
    target,
    `it is outside your write root (${cfg.rootLabel}). Write only inside that worktree`,
  );
}

/** A refusal's message. `why` is a clause without its final full stop. */
export function refusalText(target: string, why: string): string {
  return `Refused: ${target} — ${why}.`;
}

/** A refused judgement. */
export function refuse(target: string, why: string): WriteJudgement {
  return { ok: false, message: refusalText(target, why) };
}
