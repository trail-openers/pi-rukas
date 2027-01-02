/**
 * lib/lean-fake-forge — a forge on disk, a repository whose `origin` names it, and the two ways a case
 * drives lean over them: the whole `work-lean` verb in this process, and `runLean` with the production
 * handlers and some steps scripted. Nothing here asserts.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { IssueResult } from "../../src/headless/result.ts";
import { leanIssueResult } from "../../src/headless/work-lean-result.ts";
import { runWorkLeanVerb } from "../../src/headless/work-lean.ts";
import { phase1Handlers } from "../../src/lean/command.ts";
import { type LeanHandlers, runLean } from "../../src/lean/engine.ts";
import { withEnv } from "./env-scope.ts";
import { saveForge, withForge } from "./fake-forge-lock.cjs";
import { gitTestEnv } from "./git-test-env.ts";
import { tempGitRepo, worktreeCommit } from "./lean-spec-intake-fixtures.ts";

export type ForgeName = "github" | "gitlab";

/** What the fake CLI keeps; a case edits it between runs the way a person edits the ticket. */
export interface ForgeState {
  body: string;
  closed?: boolean;
  /** What this login posted, and what somebody else did. */
  comments: string[];
  foreign: string[];
  /** Somebody else's, written after this login's own. */
  later?: string[];
  /** The repository is public, so the public-hygiene check judges what is posted. */
  public?: boolean;
  labels: Record<string, string[]>;
  calls: string[];
  failComment?: boolean;
  failComments?: boolean;
  /** GraphQL answers, and without the issue. */
  noIssue?: boolean;
  failLabel?: boolean;
  failView?: boolean;
  /** Every client creates `marker` once it has read the state, then waits `ms` before writing it back. */
  hold?: { ms: number; marker: string };
}

export const ISSUE = 7;

export interface FakeForge {
  name: ForgeName;
  env: Record<string, string | undefined>;
  read: () => ForgeState;
  set: (over: Partial<ForgeState>) => void;
  cleanup: () => void;
}

export function fakeForge(name: ForgeName, body: string, denylist = ""): FakeForge {
  const dir = mkdtempSync(path.join(tmpdir(), "lean-fake-forge-"));
  const file = path.join(dir, "forge.json");
  const cli = path.join(import.meta.dirname, "lean-fake-forge-cli.ts");
  writeFileSync(path.join(dir, "denylist"), `${denylist}\n`);
  for (const bin of ["gh", "glab"]) {
    const at = path.join(dir, bin);
    writeFileSync(
      at,
      // The CLI itself holds the state file, one call at a time.
      `#!/bin/sh
FAKE_FORGE='${file}' FAKE_FORGE_AS=${bin} exec '${process.execPath}' '${cli}' "$@"
`,
    );
    chmodSync(at, 0o755);
  }
  const read = (): ForgeState => JSON.parse(readFileSync(file, "utf8")) as ForgeState;
  const write = (state: ForgeState): void => saveForge(file, state);
  // Under the clients' own lock: a run may leave a read running past its end.
  const set = (over: Partial<ForgeState>): void =>
    withForge(file, () => write({ ...read(), ...over }));
  write({ body, comments: [], foreign: [], labels: {}, calls: [] });
  return {
    name,
    env: {
      PATH: `${dir}:${process.env.PATH ?? ""}`,
      PI_ENSEMBLE_FORGE: undefined,
      // Never the operator's own list.
      PI_ENSEMBLE_PUBLIC_DENYLIST: path.join(dir, "denylist"),
      PI_ENSEMBLE_HANDOFF_CHANNEL: "forge",
      PI_ENSEMBLE_LEAN_SPEC_INTAKE: "require",
      // The direct attempt dispatches a child; no case here may start one.
      PI_ENSEMBLE_LEAN_DIRECT_FIRST: "0",
      PI_ENSEMBLE_FORBID_LIVE_SPAWN: "1",
    },
    read,
    set,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** A clone with no lean state: what a fresh container starts from. `test` is its `verify.test`. */
export function container(forge: FakeForge, test: string | undefined = "pytest {file}") {
  const { dir, cleanup } = tempGitRepo("bad-ticket");
  const url = `https://${forge.name}.com/acme/widgets.git`;
  spawnSync("git", ["-C", dir, "remote", "add", "origin", url], { env: gitTestEnv() });
  const base = worktreeCommit(dir, {
    ".pi/work.json": JSON.stringify({
      version: 1,
      ...(test ? { verify: { test, full: "true" } } : {}),
    }),
  });
  return { dir, base, cleanup };
}

/** The whole headless verb, in process. */
export async function verb(
  forge: FakeForge,
  dir: string,
  env: Record<string, string | undefined> = {},
): Promise<{ exitCode: number; issue: IssueResult; doc: Record<string, unknown> }> {
  let out: Awaited<ReturnType<typeof runWorkLeanVerb>> | undefined;
  await withEnv({ ...forge.env, ...env }, async () => {
    out = await runWorkLeanVerb([String(ISSUE)], {
      repoRoot: dir,
      host: { sendUserMessage: () => {} },
    } as unknown as Parameters<typeof runWorkLeanVerb>[1]);
  });
  const doc = out?.doc as Record<string, unknown>;
  return {
    exitCode: out?.exitCode ?? -1,
    issue: (doc.issues as IssueResult[] | undefined)?.[0] as IssueResult,
    doc,
  };
}

/** `runLean` with the production handlers, `scripted` replacing the steps a case is not about. */
export async function scripted(
  forge: FakeForge,
  at: { dir: string; base: string },
  steps: LeanHandlers,
  env: Record<string, string | undefined> = {},
) {
  return withEnv({ ...forge.env, ...env }, async () => {
    const result = await runLean({
      repoRoot: at.dir,
      issue: ISSUE,
      handlers: { ...phase1Handlers(at.dir, ISSUE), ...steps },
      seed: { version: "t", baseSha: at.base },
    });
    return { ...result, issue: leanIssueResult(result.run, result.code, at.dir) };
  });
}
