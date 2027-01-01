/**
 * refusal-loop-log — refusal evidence and the cap monitor.
 *
 * The child appends one JSON line per guard refusal to its own temporary
 * directory and mirrors it to a parent-readable fallback. The parent consumes
 * the explicit stdout signal for kill decisions and retains these files as
 * evidence; an arbitrary file line is not a refusal. Ordinary isError tool
 * results therefore stay uncounted.
 */

import type { ChildProcess } from "node:child_process";
import type { Stats } from "node:fs";
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SteerSource } from "./dispatch-steer.ts";
import {
  REFUSAL_LOOP_KILL_AT,
  REFUSAL_LOOP_STEER_AT,
  type RefusalLoopEvidence,
  clipRefusalCommand,
  refusalLoopEnabled,
  refusalLoopSteerText,
} from "./refusal-loop-detector.ts";
import { redactSecrets } from "./secret-patterns.ts";
import { killProcessTree } from "./spawn-kill.ts";
import { traceWarn } from "./trace.ts";
import { recordDriverWorktreeCleanup } from "./worktree-deletion-audit.ts";

// Child temp env deliberately redirects TMPDIR to the per-spawn directory. The
// fallback must use one parent/child-shared root, not that redirected value.
const NO_FOLLOW = fsConstants.O_NOFOLLOW ?? 0;

// Appends made in this process are an explicit local signal as well as file
// evidence. A separate child process has a separate registry, so its raw file
// writes never become parent trust decisions; cross-process signals use
// refusal-loop-signal.ts.
const localEntries = new Map<string, RefusalLoopLogEntry[]>();

/** The parent/child-shared fallback root, independent of redirected TMPDIR values. */
export function refusalLoopTmpRoot(explicit?: string): string {
  const root = explicit ?? process.env.PI_ENSEMBLE_REFUSAL_LOOP_TMP;
  return root === undefined || root === "" ? os.tmpdir() : root;
}

export interface RefusalLoopLogEntry {
  tool: string;
  fingerprint: string;
  count: number;
  command?: string;
}

/** The one file shared by a child and its parent for this spawn. */
export function refusalLoopLogPath(
  childTmp: string | undefined,
  pid: number | undefined,
): string | undefined {
  if (
    !childTmp ||
    !path.isAbsolute(childTmp) ||
    pid === undefined ||
    !Number.isInteger(pid) ||
    pid <= 0
  )
    return undefined;
  return path.join(childTmp, `refusal-loop-${String(pid)}.jsonl`);
}

/** A parent-readable fallback when the child's private temp directory is unusable. */
export function refusalLoopFallbackLogPath(
  pid: number | undefined,
  childTmp: string | undefined = process.env.PI_ENSEMBLE_CHILD_TMP,
  fallbackRoot?: string,
): string | undefined {
  if (pid === undefined || !Number.isInteger(pid) || pid <= 0) return undefined;
  if (!childTmp || !path.isAbsolute(childTmp)) return undefined;
  // The per-spawn directory is random; do not use a predictable PID-only name
  // in the shared temp root. Both sides derive the path from the same env value.
  const token = path.basename(childTmp);
  if (!/^[A-Za-z0-9_-]+$/.test(token)) return undefined;
  return path.join(
    refusalLoopTmpRoot(fallbackRoot),
    `pi-rukas-refusal-loop-${token}-${String(pid)}.jsonl`,
  );
}

/** Both files retain evidence; the fallback preserves them after primary log loss. */
export function refusalLoopLogPaths(
  childTmp: string | undefined,
  pid: number | undefined,
  fallbackRoot?: string,
): string[] {
  const resolvedChildTmp = childTmp ?? process.env.PI_ENSEMBLE_CHILD_TMP;
  const primary = refusalLoopLogPath(resolvedChildTmp, pid);
  const fallback = refusalLoopFallbackLogPath(pid, resolvedChildTmp, fallbackRoot);
  return primary && fallback && primary !== fallback
    ? [primary, fallback]
    : [primary ?? fallback].filter((entry): entry is string => entry !== undefined);
}

function usableFile(stat: Stats): boolean {
  if (!stat.isFile() || stat.nlink !== 1) return false;
  if (typeof process.getuid === "function" && stat.uid !== process.getuid()) return false;
  return process.platform === "win32" || (stat.mode & 0o022) === 0;
}

/** Open a regular, owner-only log without following a pre-placed symlink. */
function openUsableLog(logPath: string, flags: number): number | undefined {
  try {
    const existing = lstatSync(logPath);
    if (existing.isSymbolicLink() || !usableFile(existing)) return undefined;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") return undefined;
  }
  let fd: number | undefined;
  try {
    fd = openSync(logPath, flags | NO_FOLLOW, 0o600);
    if (!usableFile(fstatSync(fd))) {
      closeSync(fd);
      return undefined;
    }
    return fd;
  } catch {
    if (fd !== undefined) closeSync(fd);
    return undefined;
  }
}

/** Append one refusal without ever turning a logging fault into another block. */
export function appendRefusalLoopEntry(logPath: string, entry: RefusalLoopLogEntry): boolean {
  try {
    const safeEntry = {
      ...entry,
      fingerprint: redactSecrets(entry.fingerprint).text,
      ...(entry.command === undefined ? {} : { command: redactSecrets(entry.command).text }),
    };
    mkdirSync(path.dirname(logPath), { recursive: true });
    const fd = openUsableLog(
      logPath,
      fsConstants.O_WRONLY | fsConstants.O_APPEND | fsConstants.O_CREAT,
    );
    if (fd === undefined) return false;
    try {
      writeSync(fd, `${JSON.stringify(safeEntry)}\n`);
      localEntries.set(logPath, [...(localEntries.get(logPath) ?? []), safeEntry]);
      return true;
    } finally {
      closeSync(fd);
    }
  } catch (err) {
    traceWarn(`refusal-loop: could not record refusal: ${String(err)}`);
    return false;
  }
}

/** Read complete JSON lines; a partially-written final line is ignored. */
export function readRefusalLoopEntries(logPath: string): RefusalLoopLogEntry[] {
  let text: string;
  let fd: number | undefined;
  try {
    fd = openUsableLog(logPath, fsConstants.O_RDONLY);
    if (fd === undefined) return [];
    text = readFileSync(fd, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      traceWarn(`refusal-loop: could not read refusal log: ${String(err)}`);
    }
    return [];
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  const entries: RefusalLoopLogEntry[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const value = JSON.parse(line) as Partial<RefusalLoopLogEntry>;
      if (
        typeof value.tool === "string" &&
        typeof value.fingerprint === "string" &&
        typeof value.count === "number" &&
        Number.isSafeInteger(value.count) &&
        value.count > 0 &&
        (value.command === undefined || typeof value.command === "string")
      ) {
        const fingerprint = redactSecrets(value.fingerprint).text;
        entries.push({
          tool: value.tool,
          fingerprint,
          count: value.count,
          command: redactSecrets(value.command || value.fingerprint).text,
        });
      }
    } catch {
      // A writer may still be appending the last line on the next poll.
    }
  }
  return entries;
}

function readLocalRefusalLoopEntries(logPath: string): RefusalLoopLogEntry[] {
  return (localEntries.get(logPath) ?? []).map((entry) => ({ ...entry }));
}

export interface RefusalLoopMonitor {
  poll(): void;
  /** Drain while the child is live; an exited child is never marked cap-killed. */
  pollFinal(): void;
  /** Accept an explicit guard signal, never an arbitrary log-file line. */
  observe(entry: RefusalLoopLogEntry): void;
  killed(): boolean;
  evidence(): RefusalLoopEvidence | undefined;
  cleanup(): void;
}

/** Parent-side reaction to explicit local or stdout refusal signals. */
export function createRefusalLoopMonitor(deps: {
  child: ChildProcess;
  logPath?: string;
  logPaths?: readonly string[];
  childExited: () => boolean;
  onSteer?: (message: string, source: SteerSource) => void;
  writeSteer?: (message: string) => void;
  /** Remove the shared fallback after the child has settled. */
  cleanupLogPath?: string;
}): RefusalLoopMonitor {
  let steered = false;
  let killed = false;
  let evidence: RefusalLoopEvidence | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let cleanedUp = false;
  const logPaths = deps.logPaths ?? (deps.logPath ? [deps.logPath] : []);
  const observed = new Map<string, RefusalLoopLogEntry>();
  const exited = (): boolean =>
    deps.childExited() || deps.child.exitCode != null || deps.child.signalCode != null;

  const startTimer = (): void => {
    if (cleanedUp || timer || logPaths.length === 0 || !refusalLoopEnabled() || exited()) return;
    timer = setInterval(poll, 100);
    timer.unref();
  };

  const accept = (entry: RefusalLoopLogEntry): void => {
    if (
      typeof entry !== "object" ||
      entry === null ||
      typeof entry.tool !== "string" ||
      typeof entry.fingerprint !== "string" ||
      !Number.isSafeInteger(entry.count) ||
      entry.count <= 0 ||
      (entry.command !== undefined && typeof entry.command !== "string") ||
      !refusalLoopEnabled() ||
      killed ||
      evidence !== undefined ||
      exited()
    )
      return;
    // Mirrored channels and recreated logs can repeat an entry. Keep the
    // highest count per fingerprint so deletion never resets parent state.
    const key = JSON.stringify([entry.tool, entry.fingerprint]);
    const previous = observed.get(key);
    if (previous !== undefined && previous.count >= entry.count) return;
    observed.set(key, entry);
    if (entry.count >= REFUSAL_LOOP_STEER_AT && entry.count < REFUSAL_LOOP_KILL_AT && !steered) {
      steered = true;
      const text = refusalLoopSteerText(
        entry.tool,
        entry.count,
        entry.command || entry.fingerprint,
      );
      try {
        if (deps.onSteer) deps.onSteer(text, "driver-refusal-loop");
        else deps.writeSteer?.(text);
      } catch {
        // The stop below does not depend on a steer reaching a dead pipe.
      }
    }
    if (entry.count < REFUSAL_LOOP_KILL_AT) return;
    killed = true;
    evidence = {
      tool: entry.tool,
      count: entry.count,
      fingerprint: entry.fingerprint,
      command: clipRefusalCommand(entry.command || entry.fingerprint),
      kind: "refusal",
    };
    try {
      killProcessTree(deps.child);
    } catch (err) {
      traceWarn(`refusal-loop killProcessTree failed: ${String(err)}`);
    }
  };

  const poll = (): void => {
    if (
      logPaths.length === 0 ||
      !refusalLoopEnabled() ||
      killed ||
      evidence !== undefined ||
      exited()
    )
      return;
    startTimer();
    for (const logPath of logPaths) {
      for (const entry of readLocalRefusalLoopEntries(logPath)) accept(entry);
    }
  };

  if (logPaths.length > 0 && refusalLoopEnabled() && !exited()) startTimer();
  return {
    poll: () => poll(),
    pollFinal: () => poll(),
    observe: (entry) => accept(entry),
    killed: () => killed,
    evidence: () => (evidence ? { ...evidence } : undefined),
    cleanup: () => {
      cleanedUp = true;
      if (timer) clearInterval(timer);
      timer = undefined;
      if (deps.cleanupLogPath !== undefined) {
        try {
          recordDriverWorktreeCleanup({
            command: "refusal-loop-log.ts",
            target: deps.cleanupLogPath,
          });
          rmSync(deps.cleanupLogPath, { force: true });
        } catch {
          // Cleanup is best-effort and must not change the dispatch outcome.
        }
      }
    },
  };
}
