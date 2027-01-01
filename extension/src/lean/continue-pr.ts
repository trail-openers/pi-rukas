/**
 * lean/continue-pr — `work-lean --continue-pr`: adopt the issue's OPEN pull request, bring the
 * base into it, re-run the verify gates and push. The refresh route a lean-only factory needs once
 * the classic driver is gone (issue #2982): a PR that has sat while the mainline moved can be brought
 * back up to date and re-verified without building anything.
 *
 * It is the ENTRY path, so the whole routine is deterministic git/gh: read the PR branch, merge the
 * base, run the gates, set a ready PR back to draft, push. No review follows a refresh, so the PR stays
 * a draft until a person or a later run marks it ready. No model is dispatched and the run's step log is
 * never written — a refresh is not a new attempt, and the record the last cycle left is not this
 * operation's to rewrite.
 * The three failure kinds are the entry's own words (`no-open-pr-for-issue`, `branch-gone`,
 * `base-conflict`); a gate that judges the merged head red is the ordinary `verify` kind, which is
 * already published. Anything the routine could not OBSERVE (a forge that would not answer, an
 * unreadable origin, a PR that does not read back as a draft, a push that did not land) THROWS — the verb
 * turns a throw into its crash document rather than guessing at a cause it never read, because silence is
 * never a pass.
 *
 * Every git call is argv form and every ref from the forge is put through `netRefProblem` before git
 * sees it: the PR's head and base names are untrusted bytes, and git parses `+x`, `a:b` and `-f` as a
 * refspec, a force, or an option.
 */
import { execp } from "../exec.ts";
import type { Forge } from "../forge-types.ts";
import { directVerifyDeps, directVerifyOutcome } from "../lean-direct-verify.ts";
import { netGitEnv, netRefProblem } from "../work-driver-net-git.ts";
import { forgeFor } from "./io.ts";
import { ownPr } from "./own-pr.ts";
import { reusedDraftState } from "./publish-draft.ts";
import { NO_HOOKS } from "./specify-reset.ts";
import { ensureSpecifyWorktreeWithProvision, specifyBranch } from "./specify-tree.ts";
import type { VerifyExec } from "./verify-types.ts";

/** The entry path's own failure words, additive to `headless/failure.ts`'s published list. */
export type ContinuePrEntryKind = "no-open-pr-for-issue" | "branch-gone" | "base-conflict";

/** A failure the routine observed and can name: the three entry kinds, or a gate that judged the head red. */
export interface ContinuePrFail {
  ok: false;
  /** One of the entry kinds, or `verify` when the merged head's own gate called it red. */
  kind: ContinuePrEntryKind | "verify";
  message: string;
}

/** The refresh landed: the PR was brought up to date, verified and pushed. */
export interface ContinuePrOk {
  ok: true;
  prUrl: string;
  branch: string;
  /** The full commit pushed to origin's branch after the base merge. */
  head: string;
  /** The merged head's own gate verdict (`green` | `unknown`; `red` never reaches a push). */
  verifyVerdict: "green" | "unknown";
  /** The gate's reason, carried for the host's disclosure. */
  verifyReason?: string;
  /** The PR's draft state as the forge reported it just before the push, when it said. */
  draft?: boolean;
}

export type ContinuePrResult = ContinuePrOk | ContinuePrFail;

/** The gate, behind a seam: production wires `directVerifyOutcome`; a case returns a scripted verdict. */
export type ContinuePrVerify = (o: {
  repoRoot: string;
  issue: number;
  branch: string;
  baseSha: string;
  now: () => number;
}) => Promise<{ verdict: "green" | "red" | "unknown"; reason: string }>;

/** Everything the routine reaches outside itself. Each field is a seam a case can script. */
export interface ContinuePrDeps {
  exec: VerifyExec;
  /** The forge adapter, or `undefined` when the clone has none. A throwing resolution is infrastructure. */
  forge: (
    repoRoot: string,
  ) => PromiseLike<Pick<Forge, "prList" | "prView" | "prDraft"> | undefined>;
  now: () => number;
  verify: ContinuePrVerify;
  /**
   * Put the run's worktree at the PR head on its branch. Production is
   * `ensureSpecifyWorktreeWithProvision`; a case scripts it so the three entry
   * decisions are observable without a real origin or a `git worktree`.
   */
  provision?: (
    exec: VerifyExec,
    o: {
      repoRoot: string;
      issue: number;
      fromRef: string;
      branch: string;
      allowAheadOfBase?: boolean;
    },
  ) => PromiseLike<{ wt: string; linked: string[]; problem?: string }>;
}

/** Run git in `cwd`, rejecting a read that cannot answer as infrastructure (a throw the verb crashes on). */
async function git(
  deps: ContinuePrDeps,
  cwd: string,
  argv: string[],
  why: string,
  timeout = 60_000,
): Promise<string> {
  const ran = await deps
    .exec("git", {
      argv: [...NO_HOOKS, ...argv],
      cwd,
      timeout,
      maxBuffer: 8 * 1024 * 1024,
    })
    .catch((err: unknown) => {
      throw new Error(`${why}: ${(err as Error)?.message ?? String(err)}`);
    });
  return (ran?.stdout ?? "").trim();
}

/** The sha origin's branch points at, `undefined` when it is definitively absent, a throw when unreadable. */
async function originBranchSha(
  deps: ContinuePrDeps,
  repoRoot: string,
  branch: string,
): Promise<string | undefined> {
  const ref = `refs/heads/${branch}`;
  const out = await git(
    deps,
    repoRoot,
    ["ls-remote", "--heads", "origin", ref],
    `could not read origin's ${branch}`,
    90_000,
  );
  if (out === "") return undefined;
  const [sha = "", got = ""] = out.split(/\s+/);
  // A reply that does not name the ref asked for, or names no object, is not "absent" — it is unreadable.
  if (got !== ref || !/^[0-9a-f]{40}$/.test(sha))
    throw new Error(`could not read origin's ${branch} (got ${out.slice(0, 120)})`);
  return sha;
}

/** Fetch one origin ref into the clone so the merge operand exists as a local object. */
async function fetchRef(deps: ContinuePrDeps, repoRoot: string, ref: string): Promise<void> {
  // A fetch is a network git: the same non-interactive env the push carries, so a credential prompt
  // cannot wedge the refresh on a TTY that is not there.
  await deps
    .exec("git", {
      argv: [...NO_HOOKS, "fetch", "--no-tags", "origin", ref],
      cwd: repoRoot,
      timeout: 120_000,
      maxBuffer: 16 * 1024 * 1024,
    })
    .catch((err: unknown) => {
      throw new Error(`could not fetch origin ${ref}: ${(err as Error)?.message ?? String(err)}`);
    });
}

/** Push the merged head to origin's branch under a lease bound to the sha this run read from origin. */
async function pushMergedHead(
  deps: ContinuePrDeps,
  wt: string,
  head: string,
  branch: string,
  observed: string,
  repoRoot: string,
): Promise<void> {
  const ref = `refs/heads/${branch}`;
  await deps
    .exec("git", {
      argv: [
        ...NO_HOOKS,
        "push",
        "--porcelain",
        `--force-with-lease=${ref}:${observed}`,
        "origin",
        `${head}:${ref}`,
      ],
      cwd: wt,
      timeout: 120_000,
      maxBuffer: 4 * 1024 * 1024,
      killGroup: true,
    })
    .catch((err: unknown) => {
      const e = err as { stderr?: unknown; message?: string };
      throw new Error(
        `could not push ${branch}: ${String(e?.stderr ?? e?.message ?? err).slice(0, 500)}`,
      );
    });
  // Origin decides, read back — never porcelain. A lease bound to a stale `observed` that a rival
  // moved means the push was refused; the re-read says so and the verb crashes rather than claims a push.
  const after = await originBranchSha(deps, repoRoot, branch);
  if (after !== head)
    throw new Error(
      `origin's ${branch} is ${after === undefined ? "absent" : after} after the push, expected ${head}`,
    );
}

/**
 * Adopt issue #`issue`'s open PR, merge the base, verify and push.
 *
 * `deps` is the whole outside world: production is `continuePrDeps()`, a case scripts every field, so
 * the three entry decisions and the happy path are observable without a forge or a real origin.
 */
export async function continuePrAdopt(
  repoRoot: string,
  issue: number,
  deps: ContinuePrDeps,
): Promise<ContinuePrResult> {
  const branch = specifyBranch("", issue);
  const fail = (kind: ContinuePrFail["kind"], message: string): ContinuePrResult => ({
    ok: false,
    kind,
    message,
  });

  // 1. The PR. A forge that would not answer is infrastructure (a throw), but "no adapter" and "no
  //    open PR on the branch" are the entry's own `no-open-pr-for-issue`, exactly as the classic
  //    continue-pr lookup lumps an unreadable forge in with a missing PR.
  const f = await Promise.resolve(deps.forge(repoRoot)).catch((err: unknown) => {
    throw new Error(`the forge could not be read: ${(err as Error)?.message ?? String(err)}`);
  });
  if (f === undefined)
    return fail(
      "no-open-pr-for-issue",
      `no forge adapter: cannot find issue #${issue}'s open pull request`,
    );
  const prs = await Promise.resolve(f.prList({ state: "open", sourceBranch: branch })).catch(
    (err: unknown) => {
      throw new Error(
        `could not list issue #${issue}'s open pull requests: ${(err as Error)?.message ?? String(err)}`,
      );
    },
  );
  const pr = ownPr(
    prs.filter((p) => p.state === "OPEN"),
    branch,
  );
  if (pr === undefined)
    return fail("no-open-pr-for-issue", `issue #${issue} has no open pull request on ${branch}`);
  const base = pr.baseRefName ?? "";
  // The head and base names are forge bytes: refuse an unsafe one before git parses it, and refuse a
  // base that names nothing — without it there is no merge operand, and that is not "no PR".
  const unsafe = netRefProblem(`refs/heads/${branch}`, base === "" ? "" : `refs/heads/${base}`);
  if (unsafe !== undefined || base === "")
    throw new Error(
      `PR #${String(pr.number)} carries an unusable head/base (${branch} ← ${base || "(none)"})${unsafe === undefined ? "" : `: ${unsafe}`}`,
    );

  // 2. The branch must still be on origin. A definitive absence is `branch-gone`; an unreadable
  //    origin is infrastructure (a throw), never a guess that the branch is gone.
  const remote = await originBranchSha(deps, repoRoot, branch);
  if (remote === undefined)
    return fail("branch-gone", `the pull request's branch ${branch} is no longer on origin`);

  // 3. Bring the base into it. Fetch both operands, put the worktree at the PR head on the run's
  //    branch, and merge origin's base. A merge that does not come back clean is the entry's
  //    `base-conflict`: the abort leaves nothing half-merged behind.
  await fetchRef(deps, repoRoot, branch);
  await fetchRef(deps, repoRoot, base);
  const baseSha = await git(
    deps,
    repoRoot,
    ["rev-parse", `refs/remotes/origin/${base}`],
    `could not read origin's ${base}`,
  );
  if (!/^[0-9a-f]{40}$/.test(baseSha))
    throw new Error(`origin's ${base} is not a commit (${baseSha.slice(0, 40)})`);
  const { wt } = await (deps.provision ?? ensureSpecifyWorktreeWithProvision)(deps.exec, {
    repoRoot,
    issue,
    fromRef: remote,
    branch,
    allowAheadOfBase: true,
  });
  const merged = await deps
    .exec("git", {
      argv: [...NO_HOOKS, "merge", "--no-edit", baseSha],
      cwd: wt,
      timeout: 120_000,
      maxBuffer: 8 * 1024 * 1024,
    })
    .then(() => true)
    .catch(() => false);
  if (!merged) {
    await deps
      .exec("git", {
        argv: [...NO_HOOKS, "merge", "--abort"],
        cwd: wt,
        timeout: 30_000,
      })
      .catch(() => undefined);
    return fail("base-conflict", `merging ${base} into ${branch} did not come back clean`);
  }
  const head = await git(deps, wt, ["rev-parse", "HEAD"], "could not read the merged head");
  if (!/^[0-9a-f]{40}$/.test(head))
    throw new Error(`the merged head is not a commit (${head.slice(0, 40)})`);

  // 4. The gates, the draft state, then the push. A red verdict keeps the refresh from publishing a head
  //    the project's own gate called broken; a `green`/`unknown` head is pushed under a lease bound to the sha read
  //    from origin above, so a rival's move between the read and the push is refused rather than clobbered.
  const v = await deps.verify({
    repoRoot,
    issue,
    branch,
    baseSha,
    now: deps.now,
  });
  if (v.verdict === "red")
    return {
      ok: false,
      kind: "verify",
      message: `the merged head did not pass its own verify gate: ${v.reason}`.slice(0, 500),
    };
  // A new head on a ready PR is one the repository can merge by itself without a review, so the PR is a
  // draft first, whatever the gate said. The list row was read before the gates ran, and a PR can be marked
  // ready in the meantime, so its `isDraft` is dropped and the forge is asked now. When origin already
  // holds this head the push publishes nothing, and the state is only read.
  const { isDraft } = await reusedDraftState(f, { ...pr, isDraft: undefined }, head !== remote);
  await pushMergedHead(deps, wt, head, branch, remote, repoRoot);

  return {
    ok: true,
    prUrl: pr.url,
    branch,
    head,
    verifyVerdict: v.verdict,
    ...(v.reason === "" ? {} : { verifyReason: v.reason.slice(0, 500) }),
    ...(isDraft === undefined ? {} : { draft: isDraft }),
  };
}

/** The gate, wired to the same project roster and tiers the `direct` step's telemetry gate runs. */
export function continuePrVerify(): ContinuePrVerify {
  return ({ repoRoot, issue, branch, baseSha, now }) =>
    directVerifyOutcome(
      {
        repoRoot,
        issue,
        run: { branch, baseSha, deadlineMs: undefined },
        now,
        reserveMs: 0,
      },
      directVerifyDeps(),
    ).then((d) => ({ verdict: d.verdict, reason: d.reason }));
}

/** Production dependencies: the network-git executor, the real forge lookup, the real gate. */
export function continuePrDeps(): ContinuePrDeps {
  return {
    // The push/fetch/ls-remote are network git: give every git call the driver's non-interactive env,
    // read for the directory the command runs in so a repo's `core.sshCommand` is honoured.
    exec: (cmd, o) =>
      execp(cmd, {
        ...(o ?? {}),
        ...(cmd === "git" && o?.env === undefined ? { env: netGitEnv(process.env, o?.cwd) } : {}),
      }),
    forge: forgeFor,
    now: () => Date.now(),
    verify: continuePrVerify(),
  };
}
