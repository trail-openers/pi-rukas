/**
 * `/work-status` command — the operator's inspector of a lean run.
 *
 * Reads ONLY the lean run records (`.pi/lean-state/<issue>.json`): the classic
 * driver's state directory, its queue index and its per-status renderers were
 * deleted with the driver, and the lean record is the one state a run that
 * exists writes. `--json` answers with the record's bytes as loaded.
 */
import { readdir } from "node:fs/promises";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { refreshRunRecord } from "./lean/progress-record.ts";
import { leanStateFile, loadRun } from "./lean/state-store.ts";
import { type LeanRun, type Step, isTerminal } from "./lean/state.ts";
import { formatIdentity } from "./process-liveness.ts";
import { formatElapsed } from "./progress.ts";
import { resolveRepoRoot } from "./repo-root.ts";
import { trace } from "./trace.ts";
import { isIssueNumberArg, resolveJobId } from "./work-status-jobid.ts";

/** The run's own words for why it ended, preferring the result's reason. */
function resultReason(run: LeanRun): string | undefined {
  if (typeof run.result?.reason === "string" && run.result.reason.trim() !== "") {
    return run.result.reason.trim();
  }
  for (let i = run.steps.length - 1; i >= 0; i--) {
    const reason = run.steps[i]?.outcome?.reason ?? run.steps[i]?.outcome?.message;
    if (typeof reason === "string" && reason.trim() !== "") return reason.trim();
  }
  return undefined;
}

/** One step row: its key, timing, and the outcome kind or a never-finished marker. */
function stepLine(
  key: string,
  startedAt: number,
  endedAt: number | undefined,
  kind: string,
  now: number,
): string {
  const secs = Math.round(((endedAt ?? now) - startedAt) / 1000);
  const end = endedAt === undefined ? "running" : `${secs}s`;
  return `  ${key.padEnd(24)} ${kind.padEnd(14)} ${end}`;
}

/** The durable child fields, rendered as metadata rather than transcript content. */
function progressLines(step: Step, now: number): string[] {
  if (step.endedAt !== undefined) return [];
  const child = step.progress?.child;
  const liveChild = step.progress?.liveChild;
  const since = step.progress?.noChildSince;
  if (child === undefined && liveChild === undefined && since === undefined) return [];
  const lines: string[] = [];
  if (child !== undefined) {
    const live =
      child.alive === true ? "live" : child.alive === false ? "not live" : "liveness unknown";
    lines.push(
      `    child: ${child.role} · attempt ${String(child.attempt)} · age ${formatElapsed(Math.max(0, now - child.startedAt))} · last progress ${formatElapsed(Math.max(0, now - child.lastActivityAt))} ago · ${live}`,
    );
  }
  if (liveChild !== undefined && liveChild.attempt !== child?.attempt)
    lines.push(
      `    live child: ${liveChild.role} · attempt ${String(liveChild.attempt)} · age ${formatElapsed(Math.max(0, now - liveChild.startedAt))} · last progress ${formatElapsed(Math.max(0, now - liveChild.lastActivityAt))} ago`,
    );
  if (since !== undefined)
    lines.push(`    no live child for ${formatElapsed(Math.max(0, now - since))}`);
  return lines;
}

function ownerLine(run: LeanRun): string | undefined {
  const owner = run.owner;
  if (owner === undefined) return undefined;
  const liveness =
    owner.alive === true ? "alive" : owner.alive === false ? "not alive" : "liveness unknown";
  return `  owner: ${formatIdentity(owner)} (${liveness})`;
}

/**
 * Build the status report from a loaded lean run. Pure over the record — the
 * handler owns the reads, so this is testable without a filesystem.
 */
export function renderLeanStatus(input: LeanRun, repoRoot: string, now = Date.now()): string {
  const run = refreshRunRecord(input);
  const lines: string[] = [];
  const badge = isTerminal(run.state) ? run.state.toUpperCase() : run.state;
  lines.push(`/work #${run.issue} — ${badge}`);
  if (run.branch) lines.push(`  branch: ${run.branch}`);
  const reason = resultReason(run);
  if (reason) lines.push(`  reason: ${reason.slice(0, 300)}`);
  if (run.result?.code !== undefined) lines.push(`  exit code: ${run.result.code}`);
  lines.push(`  base: ${run.baseSha.slice(0, 12)}${run.baseRef ? ` (${run.baseRef})` : ""}`);
  const owner = ownerLine(run);
  if (owner !== undefined) lines.push(owner);

  if (run.steps.length > 0) {
    lines.push("", "steps:");
    for (const s of run.steps) {
      lines.push(stepLine(s.key, s.startedAt, s.endedAt, s.outcome?.kind ?? "(no outcome)", now));
      lines.push(...progressLines(s, now));
    }
  }
  lines.push("", `state file: ${leanStateFile(repoRoot, run.issue)}`);
  return lines.join("\n");
}

/** The lean records on disk, as issue numbers, ascending. */
async function discoverLeanIssues(repoRoot: string): Promise<number[]> {
  let entries: string[];
  try {
    entries = await readdir(leanStateDirOf(repoRoot));
  } catch {
    return [];
  }
  const issues: number[] = [];
  for (const entry of entries) {
    const match = entry.match(/^(\d+)\.json$/);
    if (!match) continue;
    const issue = Number.parseInt(match[1] ?? "", 10);
    if (Number.isFinite(issue)) issues.push(issue);
  }
  return issues.sort((a, b) => a - b);
}

function leanStateDirOf(repoRoot: string): string {
  return leanStateFile(repoRoot, 0).replace(/\/0\.json$/, "");
}

/** Register the `/work-status` command. Pi calls this from `index.ts:registerCommands`. */
export function registerWorkStatusCommand(pi: ExtensionAPI): void {
  pi.registerCommand("work-status", {
    description: "[<issue>|<jobId>] [--json] — Inspect the lean /work run for an issue.",
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const wantJson = args.includes("--json");
      const issueArg = args.split(/\s+/).filter((t) => t !== "--json")[0];
      const repoRoot = await resolveRepoRoot(ctx.cwd);

      let issue: number | undefined;
      if (issueArg) {
        if (isIssueNumberArg(issueArg)) {
          issue = Number.parseInt(issueArg, 10);
        } else {
          const resolved = resolveJobId(repoRoot, issueArg);
          if (resolved === undefined) {
            ctx.ui.notify("pi-rukas /work-status: jobId not found. Pass issue #.", "info");
            return;
          }
          issue = resolved;
        }
      } else {
        const all = await discoverLeanIssues(repoRoot);
        if (all.length === 0) {
          ctx.ui.notify("pi-rukas: no lean run state found. Pass <N> or <jobId>.", "info");
          return;
        }
        if (all.length > 1) {
          ctx.ui.notify(
            `pi-rukas /work-status: ${all.length} lean runs on disk (${all.map((n) => `#${n}`).join(", ")}). Pass one.`,
            "info",
          );
          return;
        }
        issue = all[0];
      }
      if (issue === undefined) {
        ctx.ui.notify("pi-rukas /work-status: pass an issue number.", "info");
        return;
      }

      let run: LeanRun | undefined;
      try {
        run = loadRun(repoRoot, issue);
      } catch (err) {
        ctx.ui.notify(
          `pi-rukas /work-status: read error for #${issue}: ${(err as Error).message}`,
          "error",
        );
        trace(`work-status: loadRun failed: ${(err as Error).message}`);
        return;
      }
      if (!run) {
        ctx.ui.notify(
          `pi-rukas /work-status: no lean run state for #${issue} at ${leanStateFile(repoRoot, issue)}.`,
          "info",
        );
        return;
      }
      ctx.ui.notify(
        wantJson ? JSON.stringify(run, null, 2) : renderLeanStatus(run, repoRoot),
        "info",
      );
    },
  });
}
