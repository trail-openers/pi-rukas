/**
 * lean/adopt — the entry decision `work-lean --adopt <branch-or-commit>` runs BEFORE a record is
 * written, and the head it resolved.
 *
 * A `/work` cycle that died, was capped, or was stopped mid-flight can leave its commits on no
 * branch: on a stop-salvage reference the handoff named, or on a local branch no later run
 * adopted. The adoption seeds a run's branch, base and head from that work and enters the walk at
 * `review` — the `direct` step is never run, because its handler puts the worktree at the base
 * before its child is bought and a reset would throw the salvaged bytes away (#2929).
 *
 * The check is fail-closed by construction. Its reads answer yes, no, or a read that could not
 * answer, and only a yes passes: a head the clone cannot resolve, a head that does not descend
 * from the run's base, a range that touches a gate file, and a tree git would not call clean are
 * each refused in their own words — a refusal that could not read says so, because an unreadable
 * read is a failure disclosed as one, never the clean answer an empty one would be. The verdict
 * travels to `ready` as the `adopted` kind carrying `adoptedHead`, which the state loader accepts
 * as the one seeded direct outcome (`state-outcome.ts`, AC2).
 */
import { lstatSync } from "node:fs";
import { execp } from "../exec.ts";
import { isDoctrineProsePath, isProtectedPath } from "../work-driver-doctrine.ts";
import { NO_HOOKS } from "./specify-reset.ts";
import type { LeanRun } from "./state.ts";
import { isTerminal } from "./state.ts";

/** The worktree the run owns — the one the adoption must find clean, and never reset. */
export const adoptWorktreePath = (repoRoot: string, issue: number): string =>
  `${repoRoot}/.worktrees/lean-${String(issue)}`;

/** The three facts the entry check reads, each behind a seam a case scripts. */
export interface AdoptCheckDeps {
  /** Does `rev` name a commit the clone can resolve? A blob's oid, a tag of an object, or a
   *  dangling ref are each a no — the check resolves to a commit or refuses. */
  exists: (rev: string) => Promise<boolean>;
  /** `rev` as the 40-hex oid the clone holds, or `""` when git would not say. */
  resolveRev: (rev: string) => Promise<string>;
  /**
   * Three-valued: `true` only when git's own ancestry probe says the head descends from the base.
   * A probe that could not answer THROWS — a read that never answered is never "no", and never
   * "yes".
   */
  descends: (baseSha: string, head: string) => Promise<boolean>;
  /** The repo-relative paths `base..head` touches; a read that could not answer THROWS. */
  touched: (baseSha: string, head: string) => Promise<string[]>;
  /** The run's worktree dirt (`git status --porcelain -uall`); a read that could not answer THROWS. */
  dirty: () => Promise<string>;
}

/**
 * The entry refusal the verb answers at 40 (`work-lean.ts`'s refusal arm, beside
 * `LeanRestartRefusal`): an argument the ENTRY judged, not a crash and not a held run. The class —
 * not its message wording — is what the verb tests, the way `lockHeld` tests `LeanLockError`.
 */
export class LeanAdoptRefusal extends Error {
  override readonly name = "LeanAdoptRefusal";
  constructor(
    readonly kind: AdoptRefusalKind,
    message: string,
  ) {
    super(message);
  }
}

/** Why an adoption was refused. Each kind is one AC4 case, and one row of the refusal document. */
export type AdoptRefusalKind =
  /** The input resolves to no commit at all. */
  | "unknown-head"
  /** The run's base names no commit, so descent has no floor to check against. */
  | "unknown-base"
  /** The head exists but the base's history does not lead to it, or the probe died. */
  | "not-descendant"
  /** The range touches a path the cycle is judged by, or the range could not be read. */
  | "gate-files"
  /** The run's worktree holds bytes no commit does, or its status could not be read. */
  | "dirty"
  /** The issue's record is a run still in flight, and not of this head. */
  | "unfinished";

export type AdoptCheckResult =
  | {
      ok: true;
      /** The input resolved to this commit; the record is seeded with the oid, never the rev. */
      head: string;
    }
  | { ok: false; kind: AdoptRefusalKind; message: string };

/** One entry check's inputs, as the verb resolved them. */
export interface AdoptRequest {
  repoRoot: string;
  issue: number;
  /** The run's base sha (a full oid from the seed's proof), or `""` when the seed found none. */
  baseSha: string;
  /** The branch, commit or ref the caller named — the salvage reference a handoff printed, as-is. */
  rev: string;
}

/**
 * Judge one adoption input against the clone. Pure of git: every read is a `deps` seam, and each
 * seam's own words come back in the refusal.
 *
 * The order is load-bearing: resolution before ancestry (nothing to probe against an unresolvable
 * name), ancestry before the range's paths (an unrelated history's two-dot diff would name paths
 * the run never touched), and the tree's dirt last — nothing is written at any point, so a refusal
 * leaves the clone exactly as it was found.
 */
export async function adoptPrecheck(
  o: AdoptRequest,
  deps: AdoptCheckDeps,
): Promise<AdoptCheckResult> {
  const rev = o.rev.trim();
  if (rev === "")
    return { ok: false, kind: "unknown-head", message: "no adoption input was given" };
  // #2943 — a stop-salvage ref is the input this flag exists for, and it is a ref a teardown
  // wrote with the head baked into its NAME (`refs/pi-rukas/stop-salvage/<issue>/<attempt>/<sha>`).
  // Nothing checks the ref's bytes, so a sha the host copied — correct today, another run's
  // commit tomorrow — must not be adopted on trust: when the name ends in a full oid, the name is
  // the claim and the resolution is the evidence, and they have to agree before the record is
  // seeded. A bare branch or oid carries no such claim and passes through untouched.
  const namedByRef = /(?:^|\/)([0-9a-f]{40})$/.exec(rev)?.[1];
  // A rev is a rev, and the record must carry a commit: refuse anything the clone cannot resolve
  // to a commit object before asking anything else of it.
  if (!(await deps.exists(rev)))
    return {
      ok: false,
      kind: "unknown-head",
      message: `${JSON.stringify(rev.slice(0, 120))} resolves to no commit in this clone`,
    };
  const head = await deps.resolveRev(rev).catch(() => "");
  if (!/^[0-9a-f]{40}$/.test(head))
    return {
      ok: false,
      kind: "unknown-head",
      message: `${JSON.stringify(rev.slice(0, 120))} could not be resolved to a commit oid`,
    };
  if (namedByRef !== undefined && namedByRef !== head)
    return {
      ok: false,
      kind: "unknown-head",
      message: `${JSON.stringify(rev.slice(0, 120))} names ${namedByRef.slice(0, 12)} in its own name but resolves to ${head.slice(0, 12)} — an adoption takes the commit the reference itself vouches for`,
    };
  if (o.baseSha === "" || !(await deps.exists(o.baseSha)))
    return {
      ok: false,
      kind: "unknown-base",
      message: `the run's base ${JSON.stringify(o.baseSha.slice(0, 80))} resolves to no commit, so an adopted head has nothing to descend from`,
    };
  let descended: boolean;
  try {
    descended = await deps.descends(o.baseSha, head);
  } catch (err) {
    return {
      ok: false,
      kind: "not-descendant",
      message: `could not tell whether ${head.slice(0, 12)} descends from ${o.baseSha.slice(0, 12)}: ${(err as Error)?.message ?? String(err)}`,
    };
  }
  if (!descended)
    return {
      ok: false,
      kind: "not-descendant",
      message: `${head.slice(0, 12)} does not descend from the run's base ${o.baseSha.slice(0, 12)} — an adoption only takes work the base's history leads to`,
    };
  // The gate-file rule is the certificate's (`lean-direct-certificate.ts`'s predicate), applied at
  // the entry: a run must not adopt its way past what a review of its own diff would have refused.
  // An unreadable range is a refusal — the same rule the certificate reads an unreadable `touched`
  // as.
  let paths: string[];
  try {
    paths = await deps.touched(o.baseSha, head);
  } catch (err) {
    return {
      ok: false,
      kind: "gate-files",
      message: `could not read what ${head.slice(0, 12)} touches against the base: ${(err as Error)?.message ?? String(err)}`,
    };
  }
  const gate = paths.filter(adoptGateFile);
  if (gate.length > 0)
    return {
      ok: false,
      kind: "gate-files",
      message: `the adopted head touches gate files: ${gate.slice(0, 8).join(", ")}${gate.length > 8 ? ` (+${String(gate.length - 8)} more)` : ""}`,
    };
  let dirty: string;
  try {
    dirty = await deps.dirty();
  } catch (err) {
    return {
      ok: false,
      kind: "dirty",
      message: `could not tell whether the run's worktree is clean: ${(err as Error)?.message ?? String(err)}`,
    };
  }
  if (dirty !== "")
    return {
      ok: false,
      kind: "dirty",
      message: `the run's worktree is not clean — an adoption takes commits, not the bytes beside them: ${dirty.slice(0, 400)}`,
    };
  return { ok: true, head };
}

/**
 * The adoption arm of the `isStale` question (`command.ts`), asked under the lock with the head the
 * entry check resolved (#3084). A record of THIS head answers for it: replayed when finished,
 * resumed when not. Any other record says nothing about the head, so a finished one is dropped and
 * the adoption starts fresh, and one still in flight refuses: dropping it would discard work its
 * step log still owes, and resuming it would answer about another head.
 */
export function adoptSupersedes(run: LeanRun, head: string | undefined): boolean {
  if (head === undefined || run.adopt === head) return false;
  if (run.stopCode !== undefined) {
    throw new LeanAdoptRefusal(
      "unfinished",
      `--adopt ${head.slice(0, 12)} needs a finished run, but issue ${String(run.issue)} has an interrupted run still at ${run.state} — resume it without --adopt, or wait for it to end`,
    );
  }
  if (isTerminal(run.state)) return true;
  const of = run.adopt === undefined ? "" : ` of ${run.adopt.slice(0, 12)}`;
  throw new LeanAdoptRefusal(
    "unfinished",
    `--adopt ${head.slice(0, 12)} needs a finished run, but issue ${String(run.issue)} has a run${of} still at ${run.state} — resume it without --adopt, or wait for it to end`,
  );
}

/**
 * The gate-file predicate, the certificate's own families: the protected set, doctrine prose, and
 * `.gitmodules` at any depth. One definition, read by both the entry and the certificate's reader.
 */
export const adoptGateFile = (rel: string): boolean =>
  isProtectedPath(rel) || isDoctrineProsePath(rel) || /(^|\/)\.gitmodules$/i.test(rel);

/** The check's `deps` in production form: the clone's own git, argv form, hooks off. */
export function adoptCheckDeps(repoRoot: string, issue: number): AdoptCheckDeps {
  const git = async (argv: string[], cwd = repoRoot): Promise<string> => {
    const ran = await execp("git", {
      argv: [...NO_HOOKS, ...argv],
      cwd,
      timeout: 30_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    return (ran?.stdout ?? "").trim();
  };
  const wt = adoptWorktreePath(repoRoot, issue);
  return {
    exists: async (rev) => {
      // `--end-of-options` and the peel: a rev-shaped input is data, and only a COMMIT answers yes.
      const r = await execp("git", {
        argv: [...NO_HOOKS, "cat-file", "-e", "--end-of-options", `${rev}^{commit}`],
        cwd: repoRoot,
        timeout: 30_000,
      }).catch(() => undefined);
      return r !== undefined;
    },
    resolveRev: async (rev) => {
      // The full oid the peel answers with, not the name the caller passed — the caller compares
      // a 40-hex claim against this value. `--verify` alone would print the name for a symbolic
      // ref; `--end-of-options` is out of every rev-parse argv (test-git-rev-parse-no-end-of-
      // options-canary.ts refuses that shape) and the peel carries the disambiguation it needs.
      const sha = await git(["rev-parse", "--verify", `${rev}^{commit}`]);
      return /^[0-9a-f]{40}$/.test(sha) ? sha : "";
    },
    descends: async (baseSha, head) => {
      // The three-valued probe the publish lease uses: exit 0 yes, exit 1 no, anything else died.
      const r = await execp("git", {
        argv: [...NO_HOOKS, "merge-base", "--is-ancestor", baseSha, head],
        cwd: repoRoot,
        timeout: 30_000,
      }).then(
        () => ({ code: 0 as number | undefined }),
        (err: unknown) => ({
          code: (err as { code?: unknown })?.code as number | undefined,
        }),
      );
      if (r.code === 0) return true;
      if (r.code === 1) return false;
      throw new Error(`git merge-base --is-ancestor exited ${String(r.code ?? "unknown")}`);
    },
    // The merge-base construction, not the two-dot range the certificate's reader keeps for the
    // brief: the adoption's diff is exactly what the adopted head added over its own history.
    // An unreadable range THROWS — the caller reads a dead read as the gate-file refusal, so a
    // range git could not print never becomes "it touched nothing".
    touched: async (baseSha, head) => {
      const ran = await execp("git", {
        argv: [
          ...NO_HOOKS,
          "diff",
          "--name-only",
          "-z",
          "--end-of-options",
          `${baseSha}...${head}`,
        ],
        cwd: repoRoot,
        timeout: 30_000,
        maxBuffer: 8 * 1024 * 1024,
      });
      if (ran === undefined) throw new Error("git diff --name-only did not answer");
      return (ran?.stdout ?? "").split("\0").filter((p) => p !== "");
    },
    dirty: async () => {
      // A tree that does not exist holds no dirt to adopt; a status of a tree git will not read
      // throws, and the refusal says so. The directory is asked first: git in a missing one fails
      // with the same ENOENT as a git that cannot start.
      if (lstatSync(wt, { throwIfNoEntry: false }) === undefined) return "";
      const r = await execp("git", {
        argv: [...NO_HOOKS, "status", "--porcelain", "--untracked-files=all"],
        cwd: wt,
        timeout: 30_000,
        maxBuffer: 8 * 1024 * 1024,
      });
      return (r?.stdout ?? "").trim();
    },
  };
}
