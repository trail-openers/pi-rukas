/**
 * forge-tehas — the `tehas-forge` native-face backend of the Forge adapter.
 *
 * Selected by `createForge` when detection answers `backend === "tehas"`:
 * the same remote, the same normalized types, one different transport. Every
 * operation runs `tehas-forge <noun> <verb> ... --json --forge 1` as ARGV
 * through the exec seam (never a shell string, never `promisify(exec)` —
 * only `execp` keeps `argv`), and exactly one JSON envelope comes back per
 * call. One `run` builds every command, one parser reads every reply, and
 * all envelope→Normalized mapping lives in `forge-mapping-tehas.ts`; this
 * file owns only the operation surface and its refusal shapes.
 *
 * The two contracts that make the backend trustworthy are kept here, not
 * guessed from the host: a reply that cannot be read is an `unread` refusal
 * naming the stderr line (never an empty or ok value), and a merge always
 * carries the head pin — `--head-commit` on every call, with a
 * `conflict(head-moved)` answer flattened into the head-pin refusal sentence
 * the merge drivers classify.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execp } from "./exec.ts";
import { pathTokenBodyRefusal, refusePathTokenBody } from "./forge-body-transport.ts";
import { terminalCiFor } from "./forge-ci-terminal.ts";
import type { PublicTextCheck } from "./forge-comments.ts";
import type { ForgeDetection } from "./forge-detect.ts";
import {
  TehasForgeError,
  mapTehasChecks,
  mapTehasComment,
  mapTehasPr,
  mapTehasRepo,
  mapTehasReviews,
  mapTehasRun,
  parseTehasEnvelope,
  tehasMarkNames,
  tehasRows,
  tehasText,
} from "./forge-mapping-tehas.ts";
import type { TehasEnvelope } from "./forge-mapping-tehas.ts";
import { forgePublishTarget } from "./forge-publish-target.ts";
import * as cmds from "./forge-tehas-commands.ts";
import { TEHAS_CMD } from "./forge-tehas-commands.ts";
import { tehasEnvelopeFailure, tehasFailure } from "./forge-tehas-failure.ts";
import { tehasIssueMethods } from "./forge-tehas-issues.ts";
import type {
  Forge,
  MergeReadinessResult,
  NormalizedCICheck,
  NormalizedCIRun,
  NormalizedLabel,
  NormalizedPullRequest,
  NormalizedRepo,
} from "./forge-types.ts";
import type { CreateForgeOpts } from "./forge.ts";
import { isFullCommitSha } from "./review-head-sha.ts";
import { forgePublishCheck } from "./work-driver-commit-hygiene.ts";

/** Poll cadence and cap for `ciWatch` — the same contract as `forge-ci.ts`. */
const DEFAULT_POLL_MS = 30_000;
const DEFAULT_WATCH_TIMEOUT_MS = 30 * 60 * 1000;
const DEFAULT_EXEC_TIMEOUT_MS = 60_000;

/**
 * Build the tehas backend from the same detection the gh/glab adapter takes.
 * `det.forge` still names the host behind the transport (`github`/`gitlab`);
 * only the CLI changes. `host`/`owner`/`repo` are computed exactly as
 * `createForge` computes them, so publish-target-aware seams see one slug.
 */
export function createTehasForge(det: ForgeDetection, opts: CreateForgeOpts = {}): Forge {
  if (det.forge === "unknown") {
    throw new Error(
      `createTehasForge: forge is "unknown" (source=${det.source}) — refusing to guess`,
    );
  }
  const execFn = opts.execFn ?? execp;
  const cwd = opts.cwd ?? process.cwd();
  const extraOpts = opts.execOpts ?? {};
  const publishTarget = forgePublishTarget(det.url, det.forge);
  const owner = publishTarget?.owner ?? "";
  const repo = publishTarget?.repo ?? "";

  /**
   * The driver's public-only gate on every publish this backend makes (bodies,
   * titles, the merge subject). The in-process exec the `tool_call` hook never
   * sees is checked here, with the same resolver shape the gh/glab adapter
   * passes — the command shape exists only for the resolver's noun rules.
   */
  const checkPublicText = (label: string, text: string): Promise<PublicTextCheck> =>
    forgePublishCheck(
      label,
      text,
      label.includes("merge") ? "gh pr merge" : label.includes("comment") ? "gh pr comment" : "gh",
      {
        cwd,
        exec: (cmd, execOpts) => execFn(cmd, { ...execOpts, cwd }),
        visibility: opts.visibility,
        timeoutMs: extraOpts.timeout,
        target: publishTarget,
      },
    );

  /**
   * The one executor: argv always set, `--json --forge 1` pinned by the
   * builders, the adapter's own buffer and timeout policy under it. A rejected
   * exec becomes the refusal `tehasFailure` builds from the reply's envelope
   * (or `unread` + the stderr line when there is none); a resolved reply whose
   * envelope says `ok:false` fails the same way — the envelope is the answer.
   */
  const runEnvelope = async (
    argv: string[],
    ctx: string,
    extra?: { maxBuffer?: number },
  ): Promise<{ env: TehasEnvelope; text: string }> => {
    let stdout: string;
    try {
      const result = await execFn(TEHAS_CMD, {
        cwd,
        maxBuffer: 512 * 1024,
        timeout: DEFAULT_EXEC_TIMEOUT_MS,
        ...extra,
        ...extraOpts,
        argv,
      });
      stdout = result.stdout;
    } catch (err) {
      throw tehasFailure(err, ctx);
    }
    const env = parseTehasEnvelope(stdout, ctx);
    if (!env.ok) throw tehasEnvelopeFailure(env, ctx, 0);
    return { env, text: stdout };
  };
  /** The record of a mapped read — the envelope's `data`. */
  const runData = async (
    argv: string[],
    ctx: string,
    extra?: { maxBuffer?: number },
  ): Promise<unknown> => (await runEnvelope(argv, ctx, extra)).env.data;
  /** The raw-bytes answer: the WHOLE envelope text as printed, not just data. */
  const runRaw = async (
    argv: string[],
    ctx: string,
    extra?: { maxBuffer?: number },
  ): Promise<string> => (await runEnvelope(argv, ctx, extra)).text;

  /** Temp-file seam for the `--body-file` calls, mirroring `forge.ts`. */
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
      rmSync(dir, { recursive: true, force: true });
    }
  };

  /** The post-comment answer: the stored URL when named, else the envelope text. */
  const commentAnswer = (env: TehasEnvelope, text: string): string => {
    if (typeof env.data === "object" && env.data !== null) {
      const url = (env.data as Record<string, unknown>).url;
      if (typeof url === "string" && url !== "") return url;
    }
    return text;
  };

  return {
    forge: det.forge,
    host: det.host,
    owner,
    repo,
    cwd,

    // ── Issues ────────────────────────────────────────────────────────────
    // The issue family (the blueprint+ticket two-record model) lives in
    // `forge-tehas-issues.ts` behind the same seams this object closes over.
    ...tehasIssueMethods({
      runData,
      runRaw,
      runEnvelope,
      checkPublicText,
      withBodyFile,
      commentAnswer,
    }),

    // ── Changes (pull/merge requests) ─────────────────────────────────────

    prView: async (number) =>
      mapTehasPr(
        await runData(cmds.changeViewCmd(number), `change view ${String(number)}`),
        `change view ${String(number)}`,
      ),

    prList: async (listOpts) => mapTehasIssuePrList(listOpts, runData),

    prListRaw: (listOpts) =>
      runRaw(
        cmds.changeListCmd({ state: listOpts?.state, head: listOpts?.sourceBranch }),
        "change list",
      ),

    prCreate: async (title, headBranch, body, createOpts) => {
      const checkedTitle = (await checkPublicText("pull request title", title)).text;
      const checkedBody = (await checkPublicText("pull request body", body)).text;
      const ctx = "change create";
      const data = await withBodyFile("change-create", checkedBody, (file) =>
        runData(
          cmds.changeCreateCmd({
            head: headBranch,
            base: createOpts?.baseBranch,
            title: checkedTitle,
            bodyFile: file,
            draft: createOpts?.draft,
          }),
          ctx,
        ),
      );
      return mapTehasPr(data, ctx);
    },

    prEdit: async (number, body) => {
      const checked = (await checkPublicText("pull request body", body)).text;
      if (refusePathTokenBody(checked))
        throw new Error(pathTokenBodyRefusal("pull request edit", checked));
      const ctx = `change edit ${String(number)}`;
      await withBodyFile("change-edit", checked, (file) =>
        runEnvelope(cmds.changeEditCmd(number, file), ctx),
      );
    },

    prReady: async (number) => {
      await runEnvelope(cmds.changeReadyCmd(number), `change ready ${String(number)}`);
    },

    // The draft direction is the ready command's own inverse flag — a refused
    // re-arm throws (the run throws on any non-ok envelope), never a no-op.
    prDraft: async (number) => {
      await runEnvelope(cmds.changeReadyCmd(number, true), `change ready ${String(number)}`);
    },

    // SAFETY-CRITICAL: the subject passes the public gate before anything runs,
    // the head pin is required (same 40-char guard as forge.ts), and a
    // `conflict(head-moved)` answer is flattened into the head-pin refusal
    // sentence naming the pinned OID, so the merge drivers classify a moved
    // head as a pin refusal — never as an already-merged tolerance.
    prMerge: async (
      number,
      headOid,
      method: "squash" | "merge" | "rebase" = "squash",
      subject?: string,
    ) => {
      const mergeSubject =
        subject === undefined
          ? undefined
          : (await checkPublicText("merge commit subject", subject)).text;
      if (!isFullCommitSha(headOid)) {
        throw new Error(
          `tehas pr merge of change ${String(number)} refuses: the head OID to pin is missing or not a full 40-char SHA`,
        );
      }
      try {
        return await runRaw(
          cmds.changeMergeCmd(number, headOid, method, mergeSubject),
          `change merge ${String(number)}`,
        );
      } catch (err) {
        if (
          err instanceof TehasForgeError &&
          err.kind === "conflict" &&
          err.detail === "head-moved"
        ) {
          throw new TehasForgeError(
            "conflict",
            `merge head pin refused: head commit mismatch — the host reported conflict(head-moved) against --match-head-commit ${headOid}`,
            "head-moved",
            err.exitCode,
          );
        }
        throw err;
      }
    },

    prDiff: async (number) =>
      tehasText(
        await runData(cmds.changeDiffCmd(number), `change diff ${String(number)}`),
        "diff",
        `change diff ${String(number)}`,
      ),

    prChecks: async (number) =>
      mapTehasChecks(
        await runData(cmds.changeChecksCmd(number), `change checks ${String(number)}`),
        `change checks ${String(number)}`,
      ),

    prComments: async (number) =>
      (
        await runData(
          cmds.changeConversationCmd(number),
          `change conversation ${String(number)}`,
        ).then((data) => tehasRows(data, ["comments"], `change conversation ${String(number)}`))
      ).map((row) => mapTehasComment(row, `change conversation ${String(number)}`)),

    prReviews: async (number) =>
      mapTehasReviews(
        await runData(cmds.changeReviewsCmd(number), `change reviews ${String(number)}`),
        `change reviews ${String(number)}`,
      ),

    prComment: async (number, body) => {
      const checked = (await checkPublicText("pull request comment", body)).text;
      const ctx = `change comment ${String(number)}`;
      return withBodyFile("change-comment", checked, (file) =>
        runEnvelope(cmds.changeCommentCmd(number, file), ctx).then(({ env, text }) =>
          commentAnswer(env, text),
        ),
      );
    },

    // ── CI ────────────────────────────────────────────────────────────────

    // Polls `run view ID` on the gh/glab adapter's own 30 s / 30 min contract.
    // A `spent` answer (exit 75) is the host saying "come back later": the run
    // keeps waiting, it does not fail. Any other failure propagates — a watch
    // that swallowed a refusal would report a dead run as merely unfinished.
    ciWatch: async (runId, watchOpts) => {
      const pollMs = watchOpts?.pollMs ?? DEFAULT_POLL_MS;
      const timeoutMs = watchOpts?.timeoutMs ?? DEFAULT_WATCH_TIMEOUT_MS;
      const now = watchOpts?.now ?? Date.now;
      const sleep =
        watchOpts?.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
      const start = now();
      const terminal = terminalCiFor(det.forge);
      let run: NormalizedCIRun | undefined;
      for (;;) {
        try {
          run = mapTehasRun(
            await runData(cmds.runViewCmd(runId), `run view ${String(runId)}`),
            `run view ${String(runId)}`,
          );
        } catch (err) {
          if (!(err instanceof TehasForgeError) || (err.kind !== "spent" && err.exitCode !== 75)) {
            throw err;
          }
        }
        if (run !== undefined && terminal.has(run.status)) {
          return { ok: true, run, terminal: true, timedOut: false };
        }
        if (now() - start >= timeoutMs) {
          return { ok: true, run, terminal: false, timedOut: true };
        }
        await sleep(pollMs);
      }
    },

    ciRun: async (id) =>
      mapTehasRun(
        await runData(cmds.runViewCmd(id), `run view ${String(id)}`),
        `run view ${String(id)}`,
      ),

    // "" is the real "no job failed" answer. `run log` is not backed by the
    // first release: the envelope's refused(unsupported) / exit 78 becomes the
    // named "not backed by this forge" refusal in the mapper, so a future
    // release needs no change here.
    ciRunLog: async (id) =>
      tehasText(
        await runData(cmds.runLogCmd(id), `run log ${String(id)}`),
        "log",
        `run log ${String(id)}`,
      ),

    // ── Merge readiness (SAFETY-CRITICAL, fail-closed) ────────────────────

    // `change view` + `change checks` composed. Any unreadable half, or a
    // merge_state this backend cannot map, answers { ok: false, reason } —
    // never a guess; { ok: true } means every input was read AND mapped.
    mergeReadiness: async (number, readyOpts): Promise<MergeReadinessResult> => {
      const checksCtx = `change checks ${String(number)}`;
      let mergeState: string | null;
      try {
        const view = await runEnvelope(
          cmds.changeViewCmd(number),
          `change view ${String(number)}`,
          readyOpts?.maxBuffer === undefined ? undefined : { maxBuffer: readyOpts.maxBuffer },
        );
        const record = view.env.data;
        const state =
          typeof record === "object" && record !== null
            ? (record as Record<string, unknown>).merge_state
            : undefined;
        mergeState = typeof state === "string" && state !== "" ? state.toUpperCase() : null;
      } catch (err) {
        return { ok: false, reason: messageOf(err), checks: [] };
      }
      let checks: NormalizedCICheck[];
      try {
        checks = mapTehasChecks(await runData(cmds.changeChecksCmd(number), checksCtx), checksCtx);
      } catch (err) {
        return { ok: false, reason: messageOf(err), checks: [] };
      }
      if (mergeState === "CLEAN" || mergeState === "DIRTY") {
        return {
          ok: true,
          readiness: mergeState,
          detail: `merge_state ${mergeState}; ${String(checks.length)} check rows`,
          checks,
        };
      }
      return {
        ok: false,
        reason: `tehas merge_state is ${mergeState === null ? "absent" : mergeState} — readiness fails closed on a value this backend cannot map`,
        checks,
      };
    },

    // ── Labels (marks) ────────────────────────────────────────────────────

    // `ticket marks`; an unreadable JSON answer THROWS (an unreadable label
    // list is never "these labels don't exist"), and `more` is the host's own
    // truncation signal.
    labelList: async (): Promise<{ names: string[]; truncated: boolean }> => {
      const { env } = await runEnvelope(cmds.ticketMarksCmd(), "ticket marks");
      return { names: tehasMarkNames(env.data, "ticket marks"), truncated: env.more === true };
    },

    // A no-op answer (no record, or one without a name) is `undefined`, like
    // the gh/glab arm's "the create changed nothing" — not a half-filled label.
    labelCreate: async (name, color): Promise<NormalizedLabel | undefined> => {
      const data = await runData(cmds.ticketEnsureMarkCmd(name, color), "ticket ensure-mark");
      if (typeof data !== "object" || data === null) return undefined;
      const row = data as Record<string, unknown>;
      const markName = typeof row.name === "string" && row.name !== "" ? row.name : undefined;
      if (markName === undefined) return undefined;
      return {
        name: markName,
        id: undefined,
        color: typeof row.color === "string" ? row.color : undefined,
        description: typeof row.description === "string" ? row.description : undefined,
      };
    },

    labelAdd: async (target, number, name) => {
      const argv =
        target === "issue" ? cmds.ticketMarkCmd(number, name) : cmds.changeMarkCmd(number, name);
      await runEnvelope(argv, target === "issue" ? "ticket mark" : "change mark");
    },

    labelRemove: async (target, number, name) => {
      const argv =
        target === "issue"
          ? cmds.ticketUnmarkCmd(number, name)
          : cmds.changeUnmarkCmd(number, name);
      await runEnvelope(argv, target === "issue" ? "ticket unmark" : "change unmark");
    },

    // ── Repo settings ─────────────────────────────────────────────────────

    repoSettings: async (): Promise<NormalizedRepo> => {
      const facts = await runData(cmds.codeFactsCmd(), "code facts");
      const ways = await runData(cmds.codeMergeWaysCmd(), "code merge-ways");
      return mapTehasRepo(facts, ways, "repo settings");
    },
  };
}

/** The message any error carries — the refusal a fail-closed result reports. */
function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Map `change list` rows to pull requests (shared by prList; raw has its own). */
async function mapTehasIssuePrList(
  listOpts: { state?: string; sourceBranch?: string } | undefined,
  runData: (argv: string[], ctx: string) => Promise<unknown>,
): Promise<NormalizedPullRequest[]> {
  const ctx = "change list";
  const data = await runData(
    cmds.changeListCmd({ state: listOpts?.state, head: listOpts?.sourceBranch }),
    ctx,
  );
  return tehasRows(data, ["changes"], ctx).map((row) => mapTehasPr(row, ctx));
}
