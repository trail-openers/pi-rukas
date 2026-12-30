/**
 * adversarial-tool — the `adversarial_loop` tool registration (async gate).
 *
 * Split out of adversarial.ts (500-line cap). The loop itself lives in
 * adversarial.ts; this file only wraps it as an async PM-facing tool.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import { runAdversarialLoop } from "./adversarial.ts";
import { startJob } from "./async-jobs.ts";
import { prepareDevelopTree } from "./develop-branch.ts";
import { assertNotDriverWorktree } from "./dispatch.ts";
import { resolveRepoRoot } from "./repo-root.ts";
import { computeRangeDiff } from "./review-diff.ts";

/**
 * #1360 — the ONE mint of the tool-path provenance marker.
 *
 * Kept module-private to this file (the only place the tool boundary lives) so
 * the claim "a row came from the `adversarial_loop` tool" can be made here and
 * nowhere else. It is a string rather than `true` because a literal boolean
 * widens through the untyped raw-args spread — a caller that passed
 * `toolPath: false` alongside its other args would clear the marker and take
 * its row off the bindings. Nothing in the runtime produces this string, so no
 * raw args can forge it, and a test can pin both halves of that (#1360 lens 5).
 */
const TOOL_PATH_PROVENANCE = "adversarial-loop-tool" as const;

/**
 * Async adversarial gate: the orchestrator does sequential rounds internally
 * (adversarial → developer fix → re-adversarial, up to 3 rounds). From the PM's
 * POV the whole saga is one async dispatch: a job handle returns immediately,
 * and one consolidated report ("APPROVED after round N" or "REJECTED after 3
 * rounds") arrives as an [ensemble:async] user message when the loop ends.
 */
export function registerAdversarialTool(pi: ExtensionAPI) {
  pi.registerTool({
    name: "adversarial_loop",
    label: "Adversarial Loop",
    description:
      "Async adversarial gate: review → developer fix → re-review, up to 3 rounds. Returns a job handle immediately; the final verdict (APPROVED or REJECTED + findings) arrives as an [ensemble:async] message. End your turn after dispatching. `reportOnly: true` runs exactly one review: no developer dispatch, no file changes, verdict recorded as usual. A reportOnly review records one verdict; only CRITICAL_ISSUES_FOUND (or an unreadable reply) fails it. Otherwise a round that needs a fix REQUIRES `workCwd` (the worktree fixes are applied in) — without it the loop stops after the verdict with an error naming workCwd, dispatching no developer. Fix developers run with cwd = workCwd, which must be a separate worktree of the calling repository, not its own checkout. Changes to the calling repository during a fix round are reported as a VIOLATION and fail the result (`ok: false`) — including unrelated edits you make in that repo while the round runs, since attribution is not verified, so do not edit the calling repo during a fix round. A caller repo that cannot be snapshotted never approves: the fix round is refused, or the result is not ok. Not detected: writes outside the calling repository and its shared git dir (`hooks/`, `config` are checked; refs, objects, gitignored paths, `.git/info/exclude` and nested-repo contents are not). The shared `config` is compared as keys, so churn another cycle writes to it — `branch.<name>.remote`/`merge`, or a `remote.<name>.fetch` refspec — is not a violation, while any other config key that changes is one (the message names it), and an unreadable or unparsable config always is.",
    parameters: Type.Object({
      diff: Type.Optional(
        Type.String({
          description:
            "Current diff to review (git diff output). Optional when base+head are given — then the diff is computed from the ref range; when both are given, this string wins. A pasted diff is recorded as a caller-supplied review: it never counts as a passing adversarial review for the merge guard. Prefer base+head.",
        }),
      ),
      context: Type.String({
        description: "Brief description of what changed and why; passed to adversarial.",
      }),
      base: Type.Optional(
        Type.String({
          description:
            "With head: ref for the diff computed as `git diff <base>...<head>` (three-dot, merge-base) in workCwd — preferred over pasting a large diff.",
        }),
      ),
      head: Type.Optional(
        Type.String({
          description:
            "Ref for the diff the tool computes itself (see base). Recomputed before every review round, so rounds 2+ see fixes.",
        }),
      ),
      workCwd: Type.Optional(
        Type.String({
          description:
            "Worktree/repo path where `git diff <base>...<head>` runs (defaults to process cwd). Fixes are applied here, so a fix round REQUIRES an explicit workCwd (not needed with reportOnly); without it the loop stops after the verdict with an error.",
        }),
      ),
      reportOnly: Type.Optional(
        Type.Boolean({
          description:
            "When true: exactly one reviewer dispatch, zero fix-developer dispatches, zero file changes. Records the verdict and ledger entry as usual.",
        }),
      ),
    }),
    async execute(_id, raw, _signal, _onUpdate, ctx) {
      const params = raw as {
        diff?: string;
        context: string;
        base?: string;
        head?: string;
        workCwd?: string;
        reportOnly?: boolean;
      };
      const repoRoot = await resolveRepoRoot(ctx?.cwd ?? params.workCwd ?? process.cwd());
      // Defence in depth behind the post-spread mint below: the schema has no
      // `toolPath` property, but Pi passes the parsed argument object through
      // as-is, so a caller CAN put one in its raw args. Stripping it from the
      // spread means only THIS statement can ever set the field.
      const {
        toolPath: _forged,
        // Defence in depth beside the `toolPath` strip: the loop now declares
        // budget arms (#1978), and the tool must never become a way to arm a
        // reviewer with a caller-supplied bound, abort or progress hook. Lean's
        // review step is the only writer, so a raw arg carrying them is
        // dropped here rather than forwarded.
        childBoundMs: _budgetBound,
        // #2644 — the hung-request window is a budget arm of the same family and gets the same
        // treatment: lean's review step is the only writer, so a raw arg carrying it is dropped.
        stallWindowMinutes: _budgetStall,
        signal: _budgetSignal,
        onProgress: _budgetProgress,
        // The criteria section is the loop's, not the caller's: only lean's review
        // seam renders one, and it also strips the block from the prose it passes
        // as `issueBody` — so a section supplied elsewhere would not pair with the
        // body it sits beside. A raw arg carrying the key is dropped the same way
        // the budget arms are.
        reviewCriteria: _criteria,
        // The re-ask seam is the loop's, not the caller's: its one production
        // value is absent (which means `spawnVerdictReaskChild`), and the only
        // writer is the offline suite. A raw arg carrying the key would install
        // an arbitrary function at the seam a round's verdict is read from —
        // stripped the same way the budget arms are, for the same reason.
        verdictReask: _reask,
        // #2755 — the deadline's line for the re-ask is a budget arm too: lean's step writes it.
        deadlineKillMs: _deadlineKill,
        ...callerParams
      } = params as typeof params & {
        toolPath?: unknown;
        childBoundMs?: unknown;
        stallWindowMinutes?: unknown;
        signal?: unknown;
        onProgress?: unknown;
        reviewCriteria?: unknown;
        verdictReask?: unknown;
        deadlineKillMs?: unknown;
      };
      // #1154 — the verdict policy is set after the raw spread, so a caller
      // cannot spoof it: reportOnly picks "terminal"; anything else gets none.
      const policy =
        params.reportOnly === true
          ? { reportOnly: true as const, reportVerdict: "terminal" as const }
          : { reportOnly: false as const, reportVerdict: undefined };
      // A loop that may fix puts its fix developer in workCwd, so that tree gets
      // the developer-dispatch treatment before the loop resolves its ledger branch.
      let treeNote: string | undefined;
      if (!policy.reportOnly) {
        assertNotDriverWorktree({ role: "developer", prompt: "", cwd: params.workCwd });
        treeNote = await prepareDevelopTree("developer", params.workCwd);
      }
      const { jobId } = startJob(pi, {
        label: "adversarial_loop",
        role: "adversarial-loop",
        // Each round spawns its own deck entry (adversarial review → developer
        // fix → re-review). A single umbrella row would just flicker between
        // sub-states; per-round entries show the actual child running now.
        skipDeck: true,
        work: (signal, hooks) =>
          runAdversarialLoop(
            {
              ...callerParams,
              pi,
              fixFence: { callerCwd: process.cwd() },
              ...policy,
              repoRoot,
              issues: [],
              cycleId: null,
              // #3074 — the tool path's reviewer and fix children lead their own
              // process groups (as the lens-review tool already does), so spawn's
              // teardown reaps the tree a reviewer's probe started — including a
              // probe that ignores SIGTERM — before the scratch dir is deleted.
              processGroup: true,
              // #1161 - set AFTER the raw spread so a caller cannot spoof it.
              callerSuppliedDiff: Boolean(params.diff),
              // #1360 - set AFTER the raw spread (and after the raw `toolPath`
              // was stripped above) so a caller cannot set or clear it: this is
              // the provenance marker that puts the row through the
              // range/head/tree bindings AND switches on the per-round capture.
              // The /work driver calls runAdversarialLoop directly, never sets
              // it, runs no capture, and keeps its existing identity. Provenance
              // is never inferred from the presence of a `diff` string.
              toolPath: TOOL_PATH_PROVENANCE,
            },
            signal,
            hooks.jobId,
            computeRangeDiff,
          ),
      });
      return {
        content: [
          {
            type: "text",
            text: `Dispatched async adversarial_loop job ${jobId}. Verdict will arrive as a [ensemble:async] user message. End your turn.${treeNote ? `\n${treeNote}` : ""}`,
          },
        ],
        details: { jobId, role: "adversarial-loop", async: true },
      };
    },
  });
}
