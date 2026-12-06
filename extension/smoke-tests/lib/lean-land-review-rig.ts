/**
 * lib/lean-land-review-rig — a repository and a fake forge the `land` step is run over.
 *
 * `land` is the production `landOutcome` with the production deps over the fake forge CLIs in
 * `lean-land-fake-forge.ts`, so "was it merged" is read off the forge. The log is the one a direct-only
 * run leaves: a whole run cannot reach `land` (its review hands back), so no case drives one.
 */
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { HandlerCtx } from "../../src/lean/engine.ts";
import { type LandDeps, landDeps } from "../../src/lean/land-deps.ts";
import { landOutcome } from "../../src/lean/land.ts";
import { renderPiSpec } from "../../src/lean/spec.ts";
import { type Outcome, type Step, createRun } from "../../src/lean/state.ts";
import { put } from "./lean-build-fixture.ts";
import { type FakeForgeState, writeFakeForge } from "./lean-land-fake-forge.ts";
import { BRANCH, git, gitEnv, makeRepo, setup } from "./lean-review-fixtures.ts";

export const ISSUE = 7;
const DIRS: string[] = [];

export interface LandRig {
  repoRoot: string;
  origin: string;
  baseSha: string;
  wt: string;
  forge: { read: () => FakeForgeState; patch: (over: Partial<FakeForgeState>) => void };
  /**
   * The production `land` step over a hand-built log. The default log is the one a head a complete review
   * judged on its green verify leaves: the only shape `landReviewRefusal` lets merge. `direct` builds the
   * log a direct-only run leaves instead, which `landReviewRefusal` holds for review whatever else is true.
   */
  land: (o?: {
    deps?: Partial<LandDeps>;
    callerMerge?: "allowed" | "never";
    direct?: boolean;
  }) => Promise<Outcome>;
}

/**
 * A repo whose base commit grants (or withholds) `autoMerge`, its work on origin, and the rig. `workJson`
 * replaces that file's text, `null` commits none; `base` adds files to the base commit and `change` to the
 * run's own branch.
 */
export async function landRig(opts: {
  forge: "github" | "gitlab";
  autoMerge?: boolean;
  workJson?: string | null;
  base?: Record<string, string>;
  change?: Record<string, string>;
  /** A symbolic link the base commit holds: its path, and where it points. */
  link?: [string, string];
}): Promise<LandRig> {
  const { repoRoot, origin } = makeRepo();
  const granted = { version: 1, autoMerge: opts.autoMerge !== false, verify: { full: "true" } };
  if (opts.workJson !== null)
    put(repoRoot, ".pi/work.json", opts.workJson ?? JSON.stringify(granted));
  for (const [file, text] of Object.entries(opts.base ?? {})) put(repoRoot, file, text);
  if (opts.link !== undefined) symlinkSync(opts.link[1], path.join(repoRoot, opts.link[0]));
  put(repoRoot, ".gitignore", ".worktrees/\n.pi/lean-state/\n");
  git(repoRoot, "add", "-A");
  git(repoRoot, "commit", "-q", "-m", "chore: the lean config");
  git(repoRoot, "push", "-q", "origin", "main");
  const baseSha = git(repoRoot, "rev-parse", "HEAD");
  await setup({ repoRoot, baseSha, branch: BRANCH, feature: "export const f = 2;\n" });
  const wt = path.join(repoRoot, ".worktrees", `lean-${String(ISSUE)}`);
  if (opts.change !== undefined) {
    for (const [file, text] of Object.entries(opts.change)) put(wt, file, text);
    git(wt, "add", "-A", "-f");
    git(wt, "commit", "-q", "-m", "feat: more of the work");
    git(wt, "push", "-q", "origin", `refs/heads/${BRANCH}`);
  }
  const bin = mkdtempSync(path.join(tmpdir(), "lean-fake-forge-"));
  DIRS.push(bin);
  const forge = writeFakeForge(bin, {
    origin,
    branch: BRANCH,
    issueBody: renderPiSpec({
      problem: "the work",
      size: "S",
      criteria: [{ id: "AC1", text: "it works", verify: "test" }],
    } as Parameters<typeof renderPiSpec>[0]),
  });
  const env: Record<string, string> = {
    ...gitEnv(),
    PATH: `${bin}:${process.env.PATH ?? ""}`,
    PI_ENSEMBLE_FORGE: opts.forge,
  };
  const head = git(wt, "rev-parse", "HEAD");
  const withEnv = async <T>(fn: () => Promise<T>): Promise<T> => {
    const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
    Object.assign(process.env, env);
    try {
      return await fn();
    } finally {
      for (const [k, v] of Object.entries(before))
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
  };
  const rig = { repoRoot, origin, baseSha, wt, forge } as LandRig;
  rig.land = ({ deps = {}, callerMerge, direct = false } = {}) => {
    // The PR the publish step opened, ready for review: the state a run leaves it in.
    forge.patch({ opened: true, draft: false });
    const pr = `https://github.com/o/r/pull/${String(ISSUE)}`;
    const steps: Step[] = [
      decided("ready", { kind: "ok" }),
      ...(direct ? [decided("direct", { kind: "delivered", directHead: head })] : []),
      decided("verify", { kind: "green", verifiedHead: head }),
      decided("publish", { kind: "ok", prUrl: pr, publishedHead: head }),
      decided("review", {
        kind: "done",
        review: {
          rounds: [{ CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 }],
          waves: [],
          judged: { head, blocking: 0 },
        },
      }),
      decided("ci", { kind: "green" }),
    ];
    const run = {
      ...createRun({
        issue: ISSUE,
        version: "test",
        models: {},
        baseSha: rig.baseSha,
        branch: BRANCH,
      }),
      steps,
      ...(callerMerge === undefined ? {} : { callerMerge }),
    };
    const ctx: HandlerCtx = {
      repoRoot,
      issue: ISSUE,
      run,
      steps,
      stepKey: `${String(ISSUE)}:land:0`,
      now: () => 1,
    };
    return withEnv(() => landOutcome(ctx, { ...landDeps(true), ...deps }));
  };
  return rig;
}

/** One decided step of a hand-built log. */
export const decided = (state: Step["state"], outcome: Outcome, n = 0): Step => ({
  key: `${String(ISSUE)}:${state}:${String(n)}`,
  state,
  startedAt: 1,
  endedAt: 2,
  outcome,
});

/** The log as `state:kind`, for a failed assertion's message. */
export const walk = (steps: readonly Step[]): string =>
  steps.map((s) => `${s.state}:${s.outcome?.kind ?? "pending"}`).join(" ");

export function cleanupRigs(): void {
  for (const dir of DIRS) rmSync(dir, { recursive: true, force: true });
}
