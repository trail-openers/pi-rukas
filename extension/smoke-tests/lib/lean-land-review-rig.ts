/**
 * lib/lean-land-review-rig — one real lean run from `publish` to its end, over a fake forge.
 *
 * The run is the real `runLean` with the PRODUCTION handlers (`handlersFor`): `publish`, `ci`,
 * `land` and `handback` are the ones a user's run gets, the config is read from the base commit, and
 * origin is a real bare repository. Only the steps that buy a model are replaced: `ready` to
 * `challenge` answer their kinds, `verify` answers a green about the worktree's own HEAD, and
 * `review` is the production `reviewOutcome` with scripted children. The forge is the pair of CLIs in
 * `lean-land-fake-forge.ts`, so "was it merged" is read off the forge.
 */
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { handlersFor } from "../../src/lean/command.ts";
import { type HandlerCtx, type LeanHandlers, runLean } from "../../src/lean/engine.ts";
import { reviewOutcome } from "../../src/lean/review.ts";
import type { ReviewDeps } from "../../src/lean/review-args.ts";
import { renderPiSpec } from "../../src/lean/spec.ts";
import { type LeanRun, type Outcome, loadRun } from "../../src/lean/state.ts";
import { put } from "./lean-build-fixture.ts";
import { type FakeForgeState, writeFakeForge } from "./lean-land-fake-forge.ts";
import { BRANCH, git, gitEnv, makeRepo, setup } from "./lean-review-fixtures.ts";
import { greenWithRoster } from "./lean-roster-fixture.ts";

export const ISSUE = 7;
const FROZEN_REL = "tests/AC1.test.ts";
const DIRS: string[] = [];

export interface LandRig {
  repoRoot: string;
  origin: string;
  baseSha: string;
  wt: string;
  forge: { read: () => FakeForgeState; patch: (over: Partial<FakeForgeState>) => void };
  /** The replaced steps; a case overwrites one before it drives. */
  handlers: LeanHandlers;
  drive: (seed?: { directFirst?: boolean; callerMerge?: "allowed" | "never" }) => Promise<{ run: LeanRun; state: string; code: number }>;
  stored: () => LeanRun;
}

/**
 * A repo whose base commit grants (or withholds) `autoMerge`, its work on origin, and the rig. `workJson`
 * replaces that file's text, `null` commits none; `base` adds files to the base commit and `change` to the
 * run's own branch.
 */
export async function landRig(opts: {
  forge: "github" | "gitlab";
  review: (ctx: HandlerCtx, rig: LandRig) => Promise<Outcome>;
  autoMerge?: boolean;
  workJson?: string | null;
  base?: Record<string, string>;
  change?: Record<string, string>;
  /** A symbolic link the base commit holds: its path, and where it points. */
  link?: [string, string];
}): Promise<LandRig> {
  const { repoRoot, origin } = makeRepo();
  const granted = { version: 1, autoMerge: opts.autoMerge !== false, verify: { full: "true" } };
  if (opts.workJson !== null) put(repoRoot, ".pi/work.json", opts.workJson ?? JSON.stringify(granted));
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
  const frozen = createHash("sha256").update("// frozen\n").digest("hex");
  const rig = { repoRoot, origin, baseSha, wt, forge } as LandRig;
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
  rig.handlers = {
    ready: async () => ({ kind: "ok" }),
    specify: async () => ({
      kind: "ok",
      frozen: { [FROZEN_REL]: frozen },
      tests: { AC1: [FROZEN_REL] },
    }),
    build: async () => ({ kind: "ok" }),
    challenge: async () => ({ kind: "none" }),
    verify: async () => ({
      ...greenWithRoster(baseSha),
      reason: "frozen tests and project tiers passed",
      verifiedHead: git(wt, "rev-parse", "HEAD"),
    }),
    review: (ctx) => opts.review(ctx, rig),
  };
  rig.drive = (seed = {}) =>
    withEnv(async () => {
      const handlers = { ...handlersFor(repoRoot, ISSUE, { headless: true }, { baseSha } as never), ...rig.handlers };
      return runLean({
        repoRoot,
        issue: ISSUE,
        handlers,
        seed: { version: "test", baseSha, branch: BRANCH, ...seed },
      });
    });
  rig.stored = () => loadRun(repoRoot, ISSUE) as LeanRun;
  return rig;
}

/** The production review step over scripted children. */
export const reviewWith =
  (deps: () => ReviewDeps) =>
  (ctx: HandlerCtx): Promise<Outcome> =>
    reviewOutcome(ctx, deps());

/** The run's log as `state:kind`, for a failed assertion's message. */
export const walk = (run: LeanRun): string =>
  run.steps.map((s) => `${s.state}:${s.outcome?.kind ?? "pending"}`).join(" ");

export function cleanupRigs(): void {
  for (const dir of DIRS) rmSync(dir, { recursive: true, force: true });
}
