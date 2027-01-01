/** Real-git harness for the direct step's two developer children. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execp } from "../../src/exec.ts";
import { runDirectAttempt } from "../../src/lean-direct-step.ts";
import type { DirectStepDeps } from "../../src/lean-direct-step.ts";
import { headSha } from "../../src/lean/build-git.ts";
import { MAX_BUILD_ATTEMPTS } from "../../src/lean/machine.ts";
import { parsePiSpec, renderPiSpec } from "../../src/lean/spec.ts";
import type { PiSpec } from "../../src/lean/spec.ts";
import { ensureSpecifyWorktreeWithProvision, specifyBranch } from "../../src/lean/specify-tree.ts";
import type { DispatchResult, DispatchSpec } from "../../src/types.ts";
import { spawnGit } from "./lean-direct-git.ts";

export const CHILD_ISSUE = 2777;
const NOW = 1700000000000;

/** What one of the case's fake children does to the tree it is given. */
export interface Child {
  /** Files the child writes. */
  writes: Record<string, string>;
  /** The child dies after it wrote. */
  throws?: boolean;
  /** The child commits its own work, against its brief. */
  commits?: boolean;
  /** The child plants an fsmonitor program and an index hook in the repository; each writes this file. */
  plants?: string;
  /** Git commands the child runs after it wrote. */
  git?: string[][];
  /** Restore one path from HEAD after writing a mutant. */
  restoreFromHead?: string;
}

/** The first child, then the finisher. */
export interface Script {
  first: Child;
  finisher?: Child;
}

/** A finished visit, read back from the step's verdict and the fake child's record. */
export interface Visit {
  kind: string;
  head?: string;
  reason?: string;
  died?: string;
  dispatches: number;
  cwds: string[];
  prompts: string[];
  dispatchSignals: Array<AbortSignal | undefined>;
  cleanAtDispatch: boolean;
  /** Git calls made after the first child answered; a killed visit must make none. */
  execAfterKill: number;
  /** What the finisher found in the tree when it was dispatched: the first child's work. */
  finisherSaw?: { status: string; diffHead: string; diffBase: string; head: string };
  /** The path and bytes after the finisher's scoped restore, before the driver folds. */
  finisherRestored?: { path: string; bytes: string };
  /** A program the first child planted ran in the parent's git calls between the two children. */
  plantRan?: boolean;
}

const answer = (ok: boolean): DispatchResult =>
  ({ role: "developer", ok, text: "done", toolUses: [], stopReason: "end_turn" }) as DispatchResult;

export function write(dir: string, rel: string, text: string): void {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), text, "utf8");
}

/** Drive one visit: provision the run's own tree at the base, then run the step over the fake child. */
export async function visit(
  repoRoot: string,
  baseSha: string,
  script: Script,
  opts: { buildAttempts?: number; signal?: AbortSignal; killOnFirst?: () => void } = {},
): Promise<Visit> {
  const branch = specifyBranch("", CHILD_ISSUE);
  const own = await ensureSpecifyWorktreeWithProvision(execp, {
    repoRoot,
    issue: CHILD_ISSUE,
    fromRef: baseSha,
    branch,
    allowAheadOfBase: true,
  });
  const headBefore = await headSha(execp, own.wt);
  const record: Visit = {
    kind: "",
    dispatches: 0,
    cwds: [],
    prompts: [],
    dispatchSignals: [],
    cleanAtDispatch: true,
    execAfterKill: 0,
  };
  const parsed = parsePiSpec(
    renderPiSpec({
      problem: "Add a retry helper for transient failures.",
      size: "S",
      criteria: [{ id: "AC1", text: "retries once", verify: "test" }],
    } as PiSpec),
  );
  if (!parsed.ok) throw new Error(`spec did not parse: ${parsed.reason}`);
  const deps: DirectStepDeps = {
    exec: (cmd, o) => {
      if (record.dispatches > 0) record.execAfterKill++;
      return execp(cmd, o ?? {});
    },
    ensureTree: (o) => ensureSpecifyWorktreeWithProvision(execp, o),
    configure: async () => ({ verify: {} }),
    arm: () => ({ opts: {}, fired: () => undefined }),
    dispatch: async (spec: DispatchSpec, dispatchOpts) => {
      const finisher = record.dispatches === 1;
      record.dispatches++;
      record.dispatchSignals.push(dispatchOpts.signal);
      record.cwds.push(spec.cwd ?? "");
      record.prompts.push(spec.prompt);
      const cwd = spec.cwd ?? "";
      if (!finisher) {
        // The step puts the run's tree at the base before the first child starts: nothing is left in it.
        record.cleanAtDispatch =
          spawnGit(cwd, "status", "--porcelain") === "" &&
          spawnGit(cwd, "rev-parse", "HEAD") === headBefore;
      } else {
        if (script.first.plants !== undefined) {
          // Read before this harness's own git calls, which carry no guard, and disarmed for them.
          record.plantRan = existsSync(script.first.plants);
          spawnGit(cwd, "config", "--unset", "core.fsmonitor");
          spawnGit(cwd, "config", "--unset", "core.hooksPath");
        }
        record.finisherSaw = {
          status: spawnGit(cwd, "status", "--porcelain"),
          diffHead: spawnGit(cwd, "diff", "--name-only", "HEAD"),
          diffBase: spawnGit(cwd, "diff", "--name-only", headBefore),
          head: spawnGit(cwd, "rev-parse", "HEAD"),
        };
      }
      const child = finisher ? (script.finisher ?? { writes: {} }) : script.first;
      for (const [rel, text] of Object.entries(child.writes)) write(cwd, rel, text);
      if (child.commits === true) {
        spawnGit(cwd, "add", "-A");
        spawnGit(cwd, "commit", "-q", "-m", "its own commit");
      }
      if (child.plants !== undefined) {
        const program = path.join(path.dirname(child.plants), "post-index-change");
        writeFileSync(program, `#!/bin/sh\ntouch '${child.plants}'\n`, { mode: 0o755 });
        spawnGit(cwd, "config", "core.hooksPath", path.dirname(child.plants));
        spawnGit(cwd, "config", "core.fsmonitor", program);
      }
      for (const argv of child.git ?? []) spawnGit(cwd, ...argv);
      if (child.restoreFromHead !== undefined) {
        const rel = child.restoreFromHead;
        write(cwd, rel, `${spawnGit(cwd, "show", `HEAD:${rel}`)}\n`);
        if (finisher)
          record.finisherRestored = {
            path: rel,
            bytes: readFileSync(path.join(cwd, rel), "utf8"),
          };
      }
      if (child.throws === true) throw new Error("the child died");
      const result = Promise.resolve(answer(true));
      if (!finisher) {
        // Let the answer promise resolve first, then abort in a later microtask. The parent's
        // continuation is queued behind this abort, so the kill lands between the two children.
        Promise.resolve(result).then(() => queueMicrotask(() => opts.killOnFirst?.()));
      }
      return result;
    },
    buildAttempts: opts.buildAttempts ?? 1,
    maxBuildAttempts: MAX_BUILD_ATTEMPTS,
  };
  const verdict = await runDirectAttempt(
    {
      repoRoot,
      issue: CHILD_ISSUE,
      exec: deps.exec,
      now: () => NOW,
      ...(opts.signal === undefined ? {} : { signal: opts.signal }),
      run: { branch, baseSha, deadlineMs: undefined, notConfigured: true },
    },
    deps,
    own.wt,
    headBefore,
    parsed.spec,
  );
  return {
    ...record,
    kind: verdict.kind,
    ...(verdict.head === undefined ? {} : { head: verdict.head }),
    ...(verdict.reason === undefined ? {} : { reason: verdict.reason }),
    ...(verdict.died === undefined ? {} : { died: verdict.died.message }),
  };
}

export const shipped = (repo: string, head: string | undefined): string[] =>
  head === undefined ? [] : spawnGit(repo, "ls-tree", "-r", "--name-only", head).split("\n");
