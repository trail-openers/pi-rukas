/**
 * forge — unified GitHub (gh) / GitLab (glab) adapter (S2 of epic #608).
 *
 * Normalizes field names, states, and CLI shapes behind one TypeScript API.
 * S1's `detectForge` decides the forge; this module does the work against it.
 *
 * Sub-modules: `forge-types.ts` (types), `forge-commands.ts` (cmd builders),
 * `forge-mapping.ts` (JSON mappers), `forge-merge.ts` (merge readiness).
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { glabCreateEnv } from "./child-forge-env.ts";
import { execp } from "./exec.ts";
import { forgeChecks } from "./forge-checks.ts";
import { ciRunLog as ciRunLogImpl } from "./forge-ci-log.ts";
import { GH_TERMINAL_CI, GL_TERMINAL_CI, terminalCiFor } from "./forge-ci-terminal.ts";
import { ciRun as ciRunImpl, ciWatch as ciWatchImpl } from "./forge-ci.ts";
import * as cmds from "./forge-commands.ts";
import type { ForgeArgvCmd } from "./forge-commands.ts";
import { listIssueComments, listPrComments, postPrComment } from "./forge-comments.ts";
import type { PublicTextCheck } from "./forge-comments.ts";
import type { ForgeDetection, ForgeType } from "./forge-detect.ts";
import { readIssueText } from "./forge-issue-text.ts";
import { type LabelListResult, labelOps } from "./forge-label-ops.ts";
import { mapIssueListReply, mapIssueSearchReply, mapPrListReply } from "./forge-list.ts";
import {
  ForgeFieldError,
  asArray,
  asRecord,
  makeMinimalPr,
  mapGhComment,
  mapGhIssue,
  mapGhIssueWithNumber,
  mapGhPr,
  mapGhPrWithNumber,
  mapGhRepo,
  mapGlIssue,
  mapGlMr,
  mapGlRepo,
  parsePlainTextIssue,
  parsePlainTextPr,
  parsePrNumberFromResponse,
} from "./forge-mapping.ts";
import { checkGithubReadiness, checkGitlabReadiness, composeGlReadiness } from "./forge-merge.ts";
import { listOwnIssueComments } from "./forge-own-comments.ts";
import { createPullRequest } from "./forge-pr-create.ts";
import { forgePublishTarget } from "./forge-publish-target.ts";
import { readStoredNewestComment } from "./forge-read-back.ts";
import type { ReadBackRun } from "./forge-read-back.ts";
import { type NormalizedReview, mapReviews } from "./forge-reviews.ts";
import { createTehasForge } from "./forge-tehas.ts";
import { forgeWrites } from "./forge-writes.ts";
import type { VisibilityFn } from "./public-hygiene-visibility.ts";
import { isFullCommitSha } from "./review-head-sha.ts";
import { trace } from "./trace.ts";
import { forgePublishCheck } from "./work-driver-commit-hygiene.ts";
import { cleanupDriverWorktreeSync } from "./worktree-deletion-audit.ts";
export type { CiWatchOpts, CiWatchResult, Forge, ForgeExecFn } from "./forge-types.ts";
export type { NormalizedReview } from "./forge-reviews.ts";
import type {
  CiWatchOpts,
  CiWatchResult,
  FileIssueOpts,
  Forge,
  ForgeExecFn,
  MergeReadiness,
  MergeReadinessResult,
  NormalizedCICheck,
  NormalizedCIRun,
  NormalizedComment,
  NormalizedIssue,
  NormalizedLabel,
  NormalizedPullRequest,
  NormalizedRepo,
} from "./forge-types.ts";

// ── The Forge object ─────────────────────────────────────────────────────

export interface CreateForgeOpts {
  /** The exec seam (default `execp`). */
  execFn?: ForgeExecFn;
  /** The repo root (default `process.cwd()`). */
  cwd?: string;
  /**
   * Per-call executor options merged into every adapter exec (S4 driver
   * sites use this to carry their per-attempt deadline, e.g. the explore
   * issue-body fetch's 45s timeout). `cwd` is always the forge's repo root.
   */
  execOpts?: { timeout?: number; maxBuffer?: number };
  /**
   * The public-only gate's resolver seam (#1788 round 2): the function that
   * asks whether a repository is private. Tests hand in a stub so the offline
   * suite never dials a forge; production leaves it out and the visibility
   * module asks `gh` through the adapter's own executor. Same shape as every
   * other visibility seam in this guard.
   */
  visibility?: VisibilityFn;
}

/**
 * Build a Forge from S1's detection result. `det.forge` must be `github`
 * or `gitlab` — `unknown` rejects up front, because every operation below
 * is forge-specific and there is no third path to guess. `det.backend ===
 * "tehas"` returns the `tehas-forge` native CLI adapter (`forge-tehas.ts`)
 * instead of a `gh`/`glab` one; the same detection answers both.
 */
export function createForge(det: ForgeDetection, opts: CreateForgeOpts = {}): Forge {
  if (det.forge === "unknown") {
    throw new Error(`createForge: forge is "unknown" (source=${det.source}) — refusing to guess`);
  }
  if (det.backend === "tehas") {
    // One contract, one detection: the tehas adapter speaks to the same
    // remote through the tehas-forge CLI and never through `gh`/`glab`.
    return createTehasForge(det, opts);
  }
  const execFn = opts.execFn ?? execp;
  const cwd = opts.cwd ?? process.cwd();
  const extraOpts = opts.execOpts ?? {};
  const forge = det.forge;
  // One parser for every remote read in the driver: the adapter's slug comes from
  // the same `parseRemoteUrl` the detector used, not from a second regex over the
  // raw URL, and the publish target is decided with it — see
  // `forge-publish-target.ts` for why the host is the remote's and why a deep
  // github.com path names no target.
  const publishTarget = forgePublishTarget(det.url, forge);
  const owner = publishTarget?.owner ?? "";
  const repo = publishTarget?.repo ?? "";

  /**
   * #1261 — default per-call exec timeout. `gh` calls against a healthy API
   * complete in well under 60 s; a half-open connection or a stalled proxy
   * otherwise hangs the driver's entry and handoff paths forever (no event
   * persisted, no terminal status, no handoff artifact). A caller that
   * supplies its own `execOpts.timeout` (e.g. the explore body fetch's 45 s)
   * overrides this via the spread below.
   */
  const DEFAULT_EXEC_TIMEOUT_MS = 60_000;

  /**
   * #1788 — the driver's own publishes are checked here, not by the tool_call
   * hook: every issue and PR write below goes through `run`, an in-process exec
   * the `tool_call` hook never sees. The rule, the public-only gate and the
   * path rewrite (`~` / `<repo>`, so the posted bytes are the judged bytes) all
   * live in `work-driver-commit-hygiene.ts`'s `forgePublishCheck`, which this
   * adapter calls with its own slug, cwd and exec bound.
   */
  const checkPublicText = (label: string, text: string): Promise<PublicTextCheck> =>
    forgePublishCheck(label, text, forgeCommand(label), {
      cwd,
      exec: (cmd, execOpts) => execFn(cmd, { ...execOpts, cwd }),
      visibility: opts.visibility,
      timeoutMs: extraOpts.timeout,
      // The adapter's own slug is the target: no command string has to be
      // parsed to work out which repository a `gh pr create` writes to when the
      // adapter was built from that repository's remote. Undefined when the
      // remote named no repository the guard may treat as a checked target, which
      // routes the caller to the command-based resolver rather than to a lookup
      // on a slug the host does not serve.
      target: publishTarget,
    });

  /**
   * A command shape for the target resolver, built from the label. The text is
   * never read from it — it exists only so the resolver's `gh`-noun rules and
   * the `visibility` seam have the same shape they get everywhere else. When the
   * adapter already knows its slug, `target` above short-circuits this entirely.
   */
  const forgeCommand = (label: string): string =>
    label.includes("merge") ? "gh pr merge" : label.includes("comment") ? "gh pr comment" : "gh";

  /**
   * The explicit no-op the READ seams pass. `CommentSeamDeps.checkPublicText`
   * is REQUIRED so a post seam cannot arrive without one; a read seam has
   * nothing to publish, so it says so at the call site rather than letting the
   * type decide what absent meant.
   */
  const NO_PUBLIC_TEXT_CHECK = (): Promise<PublicTextCheck> =>
    Promise.resolve({ text: "", rewritten: false });

  /**
   * The adapter's `run` served to the string-only read seams (the read-back, and
   * the full-text read), which never build an argv command.
   */
  const readRunForText: ReadBackRun = (cmd, map, extra) => run(cmd, map, extra);

  const run = async <T>(
    cmd: string | ForgeArgvCmd,
    map: (stdout: string) => T,
    extra?: { env?: NodeJS.ProcessEnv; maxBuffer?: number },
  ): Promise<T> => {
    const { stdout } = await execFn(typeof cmd === "string" ? cmd : cmd.cmd, {
      cwd,
      maxBuffer: 512 * 1024,
      timeout: DEFAULT_EXEC_TIMEOUT_MS,
      ...extra,
      ...extraOpts,
      ...(typeof cmd === "string" ? {} : { argv: cmd.argv }),
    });
    return map(stdout);
  };

  /**
   * The raw MR reply of the most recent readiness read, per MR number.
   *
   * `mapGlMr` keeps no pipeline and the readiness result names no commit, so a
   * caller that must state WHICH commit its verdict is about has exactly one
   * place to read it: the reply the composition already consumed. Caching it is
   * the alternative to a second `glab api` of a moving MR, whose reply could
   * describe a different commit than the one the verdict was composed from —
   * precisely the two-moments defect the adapter exists to prevent. Best-effort
   * by construction: only the GitLab readiness read fills it, and a caller
   * reading a number that was never read gets `undefined` rather than a stale
   * row from another MR.
   */
  const lastMrRows = new Map<number, Record<string, unknown>>();

  /**
   * Write the body to a temp file, run the operation that takes the file
   * path, then clean up. The temp file is the seam for the two conventions that
   * read a body FROM a file: `gh … --body-file`, and `glab api`'s `-F/--field`
   * `field=@path` expansion (whose help reads "If the value starts with `@`, the
   * rest of the value is interpreted as a filename to read the value from").
   *
   * It is NOT a seam for a literal CLI value. `glab issue create -d` and
   * `glab mr create -d` take their text literally and have no `@file` form, so
   * handing them this path published the path itself as the body (#2345, #2342);
   * those two builders take the body STRING and issue it as one argv element.
   * Every call site below is a file-taking flag.
   */
  const withBodyFile = async <T>(
    prefix: string,
    body: string,
    withFile: (file: string) => Promise<T>,
  ): Promise<T> => {
    const safe = prefix.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32) || "x";
    const dir = mkdtempSync(join(tmpdir(), `forge-${safe}-`));
    const file = join(dir, "body.md");
    try {
      writeFileSync(file, body, "utf8");
      return await withFile(file);
    } finally {
      cleanupDriverWorktreeSync({ command: "forge.ts", target: dir }, () =>
        rmSync(dir, { recursive: true, force: true }),
      );
    }
  };

  /**
   * The body-publishing family (issue create / edit / comment, PR create) lives in
   * `forge-writes.ts`, which receives the four seams below and returns the methods
   * this object spreads in. It is a separate module because the two guarantees it
   * carries — a path-token body refused before any command is built, and the stored
   * text read back and compared after the write — are the forge layer's own rule
   * about every body, not one writer's business, and `forge.ts` is at the §12 cap.
   */
  const writes = forgeWrites({
    forge,
    run,
    withBodyFile,
    checkPublicText,
    // The env the GitLab creates are exec'd with is the run's own, copied and
    // added to — no strip, no redirected config root (see `glabCreateEnv`). It is
    // what a create on a private project needs, and `CI=1` plus
    // `GIT_TERMINAL_PROMPT=0` are what answer "nobody is here".
    createEnv: () => ({ env: glabCreateEnv() }),
  });

  return {
    forge,
    host: det.host,
    owner,
    repo,
    cwd,
    ...writes,

    // ── Issues ────────────────────────────────────────────────────────────

    issueView: (number) =>
      run(cmds.issueViewCmd(forge, number), (stdout) => {
        if (forge === "github") {
          const trimmed = stdout.trim();
          if (trimmed && !trimmed.startsWith("{") && !trimmed.startsWith("["))
            return parsePlainTextIssue(stdout, number);
          return mapGhIssueWithNumber(asRecord(stdout), number);
        }
        return mapGlIssue(asRecord(stdout));
      }),

    issueComments: (number) =>
      listIssueComments(
        {
          forge,
          run,
          withBodyFile,
          checkPublicText: NO_PUBLIC_TEXT_CHECK,
          // A read seam posts nothing, so it has no stored text to confirm; the
          // post seam below passes the real read.
          readStoredComment: () => Promise.resolve(undefined),
        },
        number,
      ),
    ownIssueComments: (n) => listOwnIssueComments({ forge, run, host: det.host, owner, repo }, n),

    // #2940 — the one read of an issue's full text: its description plus the
    // full-spec overflow comment(s) its own author posted. Both halves go through
    // this adapter's `run`, so the thread read carries the same cwd, timeout and
    // buffer policy as every other read here; the module owns the per-forge shape
    // and the author rule that decides which rows count.
    issueText: (number) => readIssueText(forge, readRunForText, number),

    issueSearch: (query, opts) =>
      run(cmds.issueSearchCmd(forge, query, opts), (stdout) => mapIssueSearchReply(forge, stdout)),

    // The raw-bytes twins of the three list reads. A second exec of the same
    // command would be two moments of a moving forge presented as one answer,
    // so the executor asks for the bytes and maps them itself when it needs
    // rows; these return exactly what `run` handed the mapper.
    issueSearchRaw: (query, opts) => run(cmds.issueSearchCmd(forge, query, opts), (s) => s),

    // #2160 — the list read the search never covered.
    issueList: (opts) =>
      run(cmds.issueListCmd(forge, opts), (stdout) => mapIssueListReply(forge, stdout)),

    issueListRaw: (opts) => run(cmds.issueListCmd(forge, opts), (stdout) => stdout),

    // ── Pull requests / MRs ───────────────────────────────────────────────

    prView: (number) =>
      run(cmds.prViewCmd(forge, number), (stdout) => {
        if (forge === "github") {
          const trimmed = stdout.trim();
          if (trimmed && !trimmed.startsWith("{") && !trimmed.startsWith("[")) {
            // Plain-text state: use as the state, rest defaults.
            const p = parsePlainTextPr(stdout, number);
            p.state = trimmed.toUpperCase() as NormalizedPullRequest["state"];
            return p;
          }
          return mapGhPrWithNumber(asRecord(stdout), number);
        }
        return mapGlMr(asRecord(stdout));
      }),

    // The bare-number tolerance lives in forge-list.ts, not here: it looks like
    // dead defensive code and is not, so it is written where it is visible.
    prList: (opts) => run(cmds.prListCmd(forge, opts), (stdout) => mapPrListReply(forge, stdout)),

    prListRaw: (opts) => run(cmds.prListCmd(forge, opts), (stdout) => stdout),

    prMerge: async (
      number,
      headOid,
      method: "squash" | "merge" | "rebase" = "squash",
      subject?: string,
    ) => {
      // #1788 — the squash subject a driver composes from the issue title is
      // published as the commit message on main, so it is a public text surface
      // like a title or a body, and it is checked before the merge runs. A
      // merge is the one forge write that cannot be undone from here.
      const mergeSubject =
        subject === undefined
          ? undefined
          : (await checkPublicText("merge commit subject", subject)).text;
      // #1533 — the pin is part of this seam's contract, so a call that cannot
      // name the head it approves fails HERE rather than emitting an unpinned
      // command. The adapter is the one place the command is built.
      if (!isFullCommitSha(headOid)) {
        throw new Error(
          `pr merge of PR ${number} refuses: the head OID to pin is missing or not a full 40-char SHA`,
        );
      }
      return run(cmds.prMergeCmd(forge, number, headOid, method, mergeSubject), (stdout) => stdout);
    },

    prReady: (number) => run(cmds.prReadyCmd(forge, number), () => undefined),

    // #1398 — the draft direction. Unlike `prReady` this must NOT be a
    // fire-and-forget: a command that exits 0 without changing anything would
    // leave the PR mergeable and the cycle believing otherwise, so
    // `rearmDraftForReview` reads the forge back after it.
    prDraft: (number) => run(cmds.prDraftCmd(forge, number), () => undefined),

    prDiff: (number) => run(cmds.prDiffCmd(forge, number), (stdout) => stdout),

    prComments: (number) =>
      listPrComments(
        {
          forge,
          run,
          withBodyFile,
          checkPublicText: NO_PUBLIC_TEXT_CHECK,
          // A read seam posts nothing, so it has no stored text to confirm; the
          // post seam below passes the real read.
          readStoredComment: () => Promise.resolve(undefined),
        },
        number,
      ),

    // #2160 — reviews/approvals. A read, so the public-text check is the
    // explicit no-op the other read seams pass.
    prReviews: (number) =>
      run(cmds.prReviewsCmd(forge, number), (stdout) => mapReviews(forge, stdout)),

    // #775 — post a comment on a PR (the in-process handoff fallback seam). The
    // confirmation reads the thread back through the same list the adapter's own
    // `prComments` issues, so a stored-text disagreement names this writer.
    prComment: (number, body) =>
      postPrComment(
        {
          forge,
          run,
          withBodyFile,
          checkPublicText,
          readStoredComment: () => readStoredNewestComment(forge, run, "pr", number),
        },
        number,
        body,
      ),

    // ── CI checks ─────────────────────────────────────────────────────────
    // The family lives in forge-checks.ts (500-line seam) and receives this
    // same `run` seam, so its argv goes through the same exec defaults.
    ...forgeChecks({ forge, run }),

    // ── CI ────────────────────────────────────────────────────────────────

    ciWatch: (runId, watchOpts) => ciWatchImpl(execFn, forge, cwd, owner, repo, runId, watchOpts),

    ciRun: (id) => ciRunImpl(execFn, forge, cwd, owner, repo, id),

    // #2160 — the failed-job log. Same exec seam as every other read here, so
    // the parent's `forge_read` serves it with the parent's own credential.
    ciRunLog: (id) =>
      ciRunLogImpl(execFn, forge, cwd, owner, repo, id, {
        timeout: extraOpts.timeout ?? DEFAULT_EXEC_TIMEOUT_MS,
        maxBuffer: 512 * 1024,
      }),

    // ── Merge readiness (SAFETY-CRITICAL) ─────────────────────────────────

    mergeReadiness: (number, opts) => {
      if (forge === "github") return checkGithubReadiness(execFn, cwd, number, opts);
      return checkGitlabReadiness(execFn, cwd, number, opts, (raw) => {
        lastMrRows.set(number, raw);
      });
    },

    // The readiness read's own MR reply, for the one caller that must name the
    // commit the verdict was composed at (see `lastMrRows`).
    lastMrRow: (number) => lastMrRows.get(number),

    // ── Labels ────────────────────────────────────────────────────────────
    // The family lives in forge-label-ops.ts (500-line seam) and receives this
    // same `run` seam, so its argv goes through the same exec defaults.
    ...labelOps({ forge, run }),

    // ── Repo settings ─────────────────────────────────────────────────────

    repoSettings: () =>
      run(cmds.repoSettingsCmd(forge), (stdout) => {
        if (forge === "github") return mapGhRepo(asRecord(stdout));
        return mapGlRepo(asRecord(stdout));
      }),
  };
}

// Re-export the sub-module pieces so callers can reach them from forge.ts
// without a second import path (S4 imports from "./forge.ts" only).
export {
  ForgeFieldError,
  mapGhIssue,
  mapGhIssueWithNumber,
  mapGhPr,
  mapGhPrWithNumber,
  mapGhRepo,
  mapGlIssue,
  mapGlMr,
  mapGlRepo,
} from "./forge-mapping.ts";
export { mapGhRun, mapGlPipeline, mapGlPipelineJobs } from "./forge-mapping-ci.ts";
export { checkGitlabReadiness, checkGithubReadiness, composeGlReadiness } from "./forge-merge.ts";
export type {
  MergeReadiness,
  MergeReadinessResult,
  NormalizedCICheck,
  NormalizedCIRun,
  NormalizedComment,
  NormalizedIssue,
  NormalizedLabel,
  NormalizedPullRequest,
  NormalizedRepo,
} from "./forge-types.ts";
export * as forgeCommands from "./forge-commands.ts";
export type { ForgeType, ForgeDetection } from "./forge-detect.ts";
export { GL_TERMINAL_CI, GH_TERMINAL_CI, terminalCiFor } from "./forge-ci-terminal.ts";
