/**
 * lib/lean-direct-first-golden — the OFF-arm golden of #2676, in one place.
 *
 * `test-lean-direct-first-off-arm.ts` compares the run at
 * `PI_ENSEMBLE_LEAN_DIRECT_FIRST=0` (and a run whose state file holds no stamp) against
 * `fixtures/lean-state/direct-first-off-2676.json`, captured ONCE from the base commit this
 * feature branched from by `fixtures/lean-state/capture-direct-first-off.ts`, which calls THIS
 * same `driveOffArm`. Both sides must build the run the same way, so the recipe lives here — and
 * the capture runs from a worktree of the base commit with this file and the capture script copied
 * in, so every `src/` import it makes resolves inside the pre-change tree.
 *
 * The run it captures is an ordinary frozen-path run driven through the REAL engine: `ready` ok,
 * `specify` freezes one test, `build` ships the implementation, `verify` goes green naming that
 * head, `review` ends clean, `publish` is the REAL step and opens the PR with the real body
 * renderer, and the run lands.
 *
 * What the byte-identity covers, and why each surface is here:
 *
 *   - **the step log** — every record, key by key. A `direct` row, or any new key on an existing
 *     record, is a leak and fails the comparison.
 *   - **the state file's top-level keys and its counter keys** — the new run member is stamped only
 *     when on, so the off arm's file must hold the keys it held before, in the same order.
 *   - **the `## Run` section of the PR body** — the publish step's own renderer.
 *   - **the headless result entry** — `leanIssueResult`, the projection a host switches on.
 *   - **the machine tables** — the pair enumeration and each state's kinds, masked on BOTH sides
 *     (the change under review adds a state and its edges by design) and pinned against the LIVE
 *     registry by the suite, never against the capture.
 *
 * Every clock-derived field, every sha (full or 12-char) and the version stamp is masked, the way
 * `lib/lean-pre-verify-share-golden.ts` masks them. A KEY is never masked.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execp } from "../../src/exec.ts";
import type { NormalizedPullRequest } from "../../src/forge-types.ts";
import { leanIssueResult } from "../../src/headless/work-lean-result.ts";
import { handlersFor, leanSeed } from "../../src/lean/command.ts";
import type { LeanHandlers, RunLeanResult } from "../../src/lean/engine.ts";
import { runLean } from "../../src/lean/engine.ts";
import { OUTCOME_KINDS } from "../../src/lean/machine.ts";
import { publishOutcome } from "../../src/lean/publish.ts";
import type { PublishDeps } from "../../src/lean/publish-deps.ts";
import { renderPiSpec } from "../../src/lean/spec.ts";
import { specifyWorktreePath } from "../../src/lean/specify-tree.ts";
import { leanStateFile } from "../../src/lean/state.ts";
import type { Outcome, Step } from "../../src/lean/state.ts";
import { gitTestEnv } from "./git-test-env.ts";
import { SPEC, fakeGhDir, originRepo, withStubForge } from "./lean-seed-fixtures.ts";

/** The issue the golden run carries — its number is in every step key. */
export const GOLDEN_ISSUE = 2676;
/** The fixed clock both sides run under, so no wall clock reaches the record. */
export const FIXED_NOW = 1700000000000;
/** The committed path of the golden, relative to `smoke-tests/`. */
export const DIRECT_FIRST_FIXTURE = "fixtures/lean-state/direct-first-off-2676.json";
/** The frozen test the run records, and the file the fixture commits at HEAD. */
export const FROZEN_REL = "tests/AC1-retry.test.sh";
const FROZEN_SHA = "0".repeat(64);
const PR_URL = "https://forge.invalid/o/r/pull/7";

/** Every full sha, and the version stamp, in every printed surface: a fixture repo built afresh
 * has new shas each run, and the `- pi-rukas x.y.z` line restates the release each PR bumps it.
 * A key is never masked — only these two value shapes. */
const mask = (s: string): string =>
  s
    .replace(/\b[0-9a-f]{40}\b/g, "<sha>")
    .replace(/\b[0-9a-f]{12}\b/g, "<sha12>")
    .replace(/- pi-rukas [^\n]*/, "- pi-rukas <version>");

/** The identity every git child of the harness runs with, the production commit included. */
function gitEnv(): Record<string, string> {
  return {
    ...gitTestEnv(),
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@t",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@t",
  };
}

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: gitEnv() });
  if (r.status !== 0)
    throw new Error(`git ${args.join(" ")} failed in ${dir}: ${(r.stderr ?? "").trim()}`);
  return (r.stdout ?? "").trim();
}

/** The contract the golden's issue carries: one `verify: "test"` criterion. */
const SPEC_BODY = renderPiSpec({
  problem: SPEC.problem,
  size: "S",
  criteria: [{ id: "AC1", text: "retries a transient failure twice", verify: "test" }],
});

/** A forge stub that records the body it was handed; the push itself goes to a real origin. */
function recordingForge(): {
  forge: PublishDeps["forge"];
  created: { title: string; head: string; body: string }[];
} {
  const created: { title: string; head: string; body: string }[] = [];
  const row = (draft: boolean): NormalizedPullRequest => ({
    number: 7,
    title: "t",
    body: "",
    state: "OPEN",
    url: PR_URL,
    headRefName: `lean/issue-${String(GOLDEN_ISSUE)}`,
    baseRefName: "main",
    author: undefined,
    mergeable: null,
    mergeStateStatus: null,
    isDraft: draft,
    labels: [],
    createdAt: undefined,
    updatedAt: undefined,
  });
  return {
    created,
    forge: async () => ({
      issueView: async () => ({
        number: GOLDEN_ISSUE,
        title: "the retry helper gives up too early",
        body: SPEC_BODY,
        state: "OPEN" as const,
        url: "https://forge.invalid/o/r/issues/7",
        labels: [],
      }),
      prList: async () => [],
      prView: async () => row(false),
      prDraft: async () => {},
      prCreate: async (title: string, head: string, body: string) => {
        created.push({ title, head, body });
        return row(false);
      },
    }),
  };
}

/** The record the off-arm comparison reads. */
export interface DirectFirstGolden {
  /** Each step's masked record — where a `direct` row or a new key would show. */
  steps: { state: string; key: string; outcome?: unknown }[];
  /** The state file's top-level keys and its counter keys, in the order the FILE holds them. */
  stateFile: { keys: string[]; counters: string[] };
  /** The `## Run` section of the PR body the publish step wrote. */
  runSection: string;
  /** The headless result entry, sha-masked. */
  result: unknown;
  /** The machine's registry tables, read from the live tables and masked on both sides (see the
   * header): the pair count and every state's kinds. The suite asserts them against the registry. */
  machine: { pairs: number; kinds: Record<string, string[]> };
  state: string;
  code: number;
}

/** One scripted step of the log the run reaches `publish` with. */
function step(state: Step["state"], outcome: Outcome): Step {
  return {
    key: `${String(GOLDEN_ISSUE)}:${state}:0`,
    state,
    startedAt: FIXED_NOW,
    endedAt: FIXED_NOW + 1000,
    outcome,
  };
}

/**
 * Drive the golden's run once, with `PI_ENSEMBLE_LEAN_DIRECT_FIRST` left UNSET — the arm the
 * capture recorded, and the arm the suite compares its off arms against.
 *
 * The steps whose verdict the golden states are scripted so no model is paid and the record is the
 * case's; `publish` is the REAL step, because the `## Run` section is its output. Origin already
 * holds the head, so the step takes its no-write path and still writes the body to the recording
 * forge. The project roster is off on both arms, as the release had none: its run-start check
 * refuses a fixture runner that writes no JUnit report.
 *
 * `seedExtras` rides `runLean`'s seed: the capture passes nothing (that tree had no knob to set);
 * the suite's on arm passes the stamp this issue adds, so the two arms differ in exactly one input.
 */
export async function driveOffArm(
  issue: number,
  seedExtras: Record<string, unknown> = {},
): Promise<DirectFirstGolden> {
  const repo = originRepo({ workJson: { version: 1, verify: { fast: "true" } } });
  try {
    const seed = await leanSeed(repo.repoRoot);
    if (seed.baseSha === "") throw new Error(`seed failed: ${seed.why ?? "no reason"}`);
    const branch = `lean/issue-${String(issue)}`;
    const wt = specifyWorktreePath(repo.repoRoot, issue);
    mkdirSync(path.join(repo.repoRoot, ".worktrees"), { recursive: true });
    git(repo.repoRoot, "worktree", "add", "-q", "-b", branch, wt, "main");
    mkdirSync(path.join(wt, "tests"), { recursive: true });
    writeFileSync(path.join(wt, FROZEN_REL), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    writeFileSync(path.join(wt, "src.ts"), "export const retry = () => retryTwice();\n");
    git(wt, "add", "-A");
    git(wt, "commit", "-q", "-m", "test: the frozen contract, and the build");
    const head = git(wt, "rev-parse", "HEAD");
    if (!/^[0-9a-f]{40}$/.test(head)) throw new Error(`fixture head is not a sha: ${head}`);
    // Origin already holds the head the step would push: a branch it cannot read back is
    // infrastructure, and a no-write push is the path that still opens the PR with a body.
    git(wt, "push", "-q", "origin", `HEAD:refs/heads/${branch}`);

    const log: Step[] = [
      step("ready", { kind: "ok" }),
      step("specify", {
        kind: "ok",
        frozen: { [FROZEN_REL]: FROZEN_SHA },
        tests: { AC1: [FROZEN_REL] },
      }),
      step("build", { kind: "ok" }),
      step("challenge", { kind: "none" }),
      step("verify", { kind: "green", verifiedHead: head }),
      // Not part of this golden: review buys thirteen children and `ci` polls a pipeline. The
      // machine still routes them, so the run ends the way a real one does.
      step("review", { kind: "done", reason: "review is not part of this golden" }),
      step("ci", { kind: "green" }),
      step("land", { kind: "merged" }),
    ];
    const of = (state: Step["state"]): Outcome => {
      const entry = log.find((s) => s.state === state);
      if (entry?.outcome === undefined) throw new Error(`no scripted outcome for ${state}`);
      return entry.outcome;
    };
    const forge = recordingForge();
    const handlers: LeanHandlers = {
      ...handlersFor(repo.repoRoot, issue, {}, seed),
      ready: async () => of("ready"),
      specify: async () => of("specify"),
      build: async () => of("build"),
      challenge: async () => of("challenge"),
      verify: async () => of("verify"),
      publish: (ctx) =>
        publishOutcome(ctx, {
          exec: async (cmd, o) =>
            execp(cmd, { ...(o ?? {}), env: { ...gitEnv(), ...(o?.env ?? {}) } }),
          fetchBody: async () => SPEC_BODY,
          forge: forge.forge,
          issueSpec: async () => undefined,
          specBlock: async () => {
            throw new Error("the golden has no spec block");
          },
        }),
      review: async () => of("review"),
      ci: async () => of("ci"),
      land: async () => of("land"),
    };
    const result: RunLeanResult = await withStubForge(fakeGhDir(SPEC_BODY), () =>
      runLean({
        repoRoot: repo.repoRoot,
        issue,
        handlers,
        seed: {
          version: seed.version,
          baseSha: seed.baseSha,
          ...(seedExtras as Partial<Record<string, unknown>>),
        },
        now: () => FIXED_NOW,
      }),
    );
    const body = forge.created[0]?.body;
    if (body === undefined)
      throw new Error(`the run opened no PR (${result.run.state} / ${String(result.code)})`);
    const runSection = body.slice(body.indexOf("## Run"));
    const file = JSON.parse(readFileSync(leanStateFile(repo.repoRoot, issue), "utf8")) as Record<
      string,
      unknown
    >;
    return {
      steps: result.run.steps.map((s) => ({
        state: s.state,
        key: s.key,
        outcome: s.outcome === undefined ? undefined : JSON.parse(mask(JSON.stringify(s.outcome))),
      })),
      stateFile: {
        keys: Object.keys(file),
        counters: Object.keys((file.counters ?? {}) as Record<string, unknown>),
      },
      runSection: mask(runSection),
      result: JSON.parse(mask(JSON.stringify(leanIssueResult(result.run, result.code)))),
      machine: {
        pairs: forwardPairs(),
        kinds: Object.fromEntries(
          Object.entries(OUTCOME_KINDS).map(([k, v]) => [k, [...(v as readonly string[])]]),
        ),
      },
      state: result.run.state,
      code: result.code,
    };
  } finally {
    rmSync(path.join(repo.repoRoot, ".pi", "lean-state"), { recursive: true, force: true });
    rmSync(path.join(repo.repoRoot, ".worktrees"), { recursive: true, force: true });
    repo.dispose();
  }
}

/** The registry's forward-routed pair count — the same sum `test-lean-machine.ts` asserts. */
function forwardPairs(): number {
  return Object.values(OUTCOME_KINDS).reduce(
    (n, kinds) => n + (kinds as readonly string[]).length,
    0,
  );
}
