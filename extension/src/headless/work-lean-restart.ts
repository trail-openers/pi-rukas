/**
 * headless/work-lean-restart — the headless verb's restart preparation.
 *
 * The engine's own restart option still means "supersede a terminal record" for
 * the tool and direct engine callers. The headless verb needs the stronger
 * recovery operation: take the issue's lock, refuse a live holder, discard the
 * old record (if any), and optionally answer the forge's attention label. The
 * lock is released after the record removal, before the replacement run starts;
 * the engine then takes its own lock for the run.
 */
import { lstatSync } from "node:fs";
import path from "node:path";
import type { Forge } from "../forge.ts";
import { startsFresh } from "../lean-refused-tree.ts";
import { fetchIssueBody, forgeFor } from "../lean/io.ts";
import { LeanLockError, acquireLock, lockHolder } from "../lean/lock.ts";
import { restartRefusalFor } from "../lean/restart.ts";
import { specifyWorktreePath } from "../lean/specify-tree.ts";
import { LeanStateError, isTerminal, leanLockFile, loadRun, removeRun } from "../lean/state.ts";
import { oneLine } from "../lean/text-fence.ts";
import { trace } from "../trace.ts";
import { handoffChannel } from "../work-driver-handoff-channel.ts";
import { HANDOFF_LABEL } from "../work-driver-handoff-post.ts";

export interface RestartLabelResult {
  labelCleared?: boolean;
  labelClearedReason?: string;
}

export interface PreparedRestart {
  label: RestartLabelResult;
}

/** Clear the issue's attention label on the forge channel, never on the host channel. */
export async function clearRestartAttention(
  repoRoot: string,
  issue: number,
  supplied?: Forge,
): Promise<RestartLabelResult> {
  if (handoffChannel() === "host") return {};
  let forge: Forge | undefined;
  try {
    forge = supplied ?? (await forgeFor(repoRoot));
  } catch (err) {
    return labelReadFailed(err);
  }
  if (forge === undefined) return {};
  let view: Awaited<ReturnType<Forge["issueView"]>>;
  try {
    view = await forge.issueView(issue);
  } catch (err) {
    return labelReadFailed(err);
  }
  if (!(view.labels ?? []).some((label) => label.name === HANDOFF_LABEL)) return {};
  try {
    await forge.labelRemove("issue", issue, HANDOFF_LABEL);
    return { labelCleared: true };
  } catch (err) {
    return failedLabel(err);
  }
}

function labelReadFailed(err: unknown): RestartLabelResult {
  trace(
    `work-lean: --restart could not read ${HANDOFF_LABEL}: ${oneLine(err instanceof Error ? err.message : String(err), 500)}`,
  );
  return {};
}

function failedLabel(err: unknown): RestartLabelResult {
  const reason = oneLine(err instanceof Error ? err.message : String(err), 500) || "unknown error";
  trace(`work-lean: --restart could not clear ${HANDOFF_LABEL}: ${reason}`);
  return { labelCleared: false, labelClearedReason: reason };
}

/** True unless the path is definitely absent; an unreadable path stays fail-closed. */
function pathPresent(file: string): boolean {
  try {
    lstatSync(file);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

/** Take the restart lock and discard the old record, or refuse before touching it. */
export async function prepareLeanRestart(
  repoRoot: string,
  issue: number,
  forge?: Forge,
): Promise<PreparedRestart> {
  const holder = lockHolder(repoRoot, issue);
  if (holder === "unreadable")
    throw new LeanLockError(`lock unreadable: ${leanLockFile(repoRoot, issue)}`);
  if (holder !== undefined)
    throw new LeanLockError(`run already in progress (${holder}) for issue ${issue}`);
  const release = acquireLock(repoRoot, issue);
  try {
    // An explicit restart may discard a record the current schema no longer reads
    // (a retired route or damaged JSON). A valid unfinished record still refuses.
    const found = (() => {
      try {
        return loadRun(repoRoot, issue);
      } catch (err) {
        if (err instanceof LeanStateError && err.kind === "invalid") return undefined;
        throw err;
      }
    })();
    if (found !== undefined) {
      if (!isTerminal(found.state)) throw restartRefusalFor(issue, found.state);
      // Preserve the record until the same refused-tree check the engine would
      // run has had its chance to protect uncommitted or unpushed work. A
      // non-git scratch root with no leftover path has nothing for that check
      // to protect; any metadata or path uncertainty still enters it fail-closed.
      if (
        pathPresent(path.join(repoRoot, ".git")) ||
        pathPresent(specifyWorktreePath(repoRoot, issue))
      )
        await startsFresh(repoRoot, found, () => fetchIssueBody(repoRoot, issue));
    }
    const label = await clearRestartAttention(repoRoot, issue, forge);
    removeRun(repoRoot, issue);
    // The lock unlink is deliberately last: no state or lock is removed before
    // the holder check, and the engine can take a fresh lock for the rerun.
    release();
    return { label };
  } catch (err) {
    release();
    throw err;
  }
}
