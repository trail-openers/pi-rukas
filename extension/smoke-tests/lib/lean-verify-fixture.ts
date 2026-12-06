/**
 * lib/lean-verify-fixture — the harness the `lean/verify` smoke tests share.
 *
 * `verify`'s claims are git claims plus process-exit claims, so both are real
 * here: a temp git repo whose HEAD holds the frozen acceptance test, real `git`
 * probes, and real `sh` processes for the tiers and the frozen test runs. Only
 * the project's CONFIG is injected — a case that wants a tier to exit 1 must not
 * have to rewrite a commit the frozen records were hashed at to ask for one.
 *
 * This module builds its own repo rather than reusing `lean-build-fixture`'s
 * `buildFixture`, for one reason: that helper checks the run's branch out in
 * `repoRoot` too (`-B`), and a worktree whose HEAD the case moves must hold the
 * branch alone. The shape is otherwise the same — base commit, acceptance-test
 * commit, registered worktree — and the frozen sha256 in the step log is the one
 * the committed blob really hashes to, so the tamper cases have to break a real
 * byte to be red.
 *
 * A case mutates the tree BEFORE the step looks at it — editing a frozen file on
 * disk, committing a rewrite of the frozen blob at HEAD, dropping a stray file —
 * and the step then judges the result. That order is the whole point: `verify`
 * is asked "is this the tree that was frozen?", and the only way to show it
 * reads bytes rather than vibes is to change the bytes.
 */

import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execp } from "../../src/exec.ts";
import type { WorkConfig } from "../../src/lean/config.ts";
import type { HandlerCtx } from "../../src/lean/engine.ts";
import { type Outcome, type Step, createRun } from "../../src/lean/state.ts";

import type { VerifyDeps } from "../../src/lean/verify-deps.ts";
import {
  DETACH_TIER,
  HANG_TIER,
  PASS_TIER,
  failTier,
  flakeTier,
  killOnSecondTier,
  pytestFailTier,
  writeTier,
} from "./lean-verify-tiers.ts";
export {
  DETACH_TIER,
  HANG_TIER,
  PASS_TIER,
  failTier,
  flakeTier,
  killOnSecondTier,
  pytestFailTier,
  writeTier,
} from "./lean-verify-tiers.ts";
import { canonicalProbeDir, makeVerifyExec } from "./lean-verify-exec.ts";
import { FROZEN_FILE } from "./lean-verify-frozen.ts";
// The handback step-log builders live in `lean-verify-handback-log.ts`: a case that only needs a
// log should not provision a repo to get one. Re-exported so every case still imports the harness
// from this module.
export {
  type HandbackPost,
  decided,
  handbackCtx,
  publishStep,
  redLog,
} from "./lean-verify-handback-log.ts";
// The repo builders (a real repo at its frozen head, its registered worktree, the project-test
// stub the roster enumerates) live in `lean-verify-repo.ts`; this module runs the step against
// what they build.
import {
  buildFixtureForWiring,
  commitHere,
  fixture,
  fixtureSync,
} from "./lean-verify-repo.ts";
export { buildFixtureForWiring };
import { type Fixture, provisionHookedTree } from "./lean-verify-hook-tree.ts";
import {
  rosterCommandFor,
  rosterSideNames,
  rosterTemplate,
  rosterTestFiles,
} from "./lean-verify-roster.ts";
import type { VerifyOpts, VerifyRun } from "./lean-verify-types.ts";

/** The shapes a verify case is configured with and answers with, re-exported here so a
 * case imports the whole harness from one module. */
export type { VerifyOpts, VerifyRun };

/** Temp dirs the harness made; the caller removes them at the end of the run. */
export { ROOTS };

/**
 * The frozen-test and runner-helper bytes, re-exported so a case imports the whole
 * harness from one module. They live in `lean-verify-bytes.ts` with the reason each
 * body has to take the shape it does.
 */
export {
  GREEN_TEST,
  NAMING_RUNNER_FILE,
  NAMING_RUNNER_SCRIPT,
  NAMING_RUNNER_TEMPLATE,
  RED_ACCEPTANCE_TEST,
  RED_BASE_TEST,
  SILENT_RUNNER_FILE,
  SILENT_RUNNER_SCRIPT,
  SILENT_RUNNER_TEMPLATE,
  SRC,
  TEST,
  commitFrozenFiles,
} from "./lean-verify-bytes.ts";
import { ROSTER_REPORT_FILE } from "../../src/lean/verify-roster-command.ts";
import {
  NAMING_RUNNER_FILE,
  NAMING_RUNNER_SCRIPT,
  NAMING_RUNNER_TEMPLATE,
  RED_ACCEPTANCE_TEST,
  RED_BASE_TEST,
  SILENT_RUNNER_FILE,
  SILENT_RUNNER_SCRIPT,
  SILENT_RUNNER_TEMPLATE,
  SRC,
  TEST,
  commitFrozenFiles,
} from "./lean-verify-bytes.ts";
import { ROOTS, fixtureGitEnv, git, sha } from "./lean-verify-git.ts";

export { git, sha };

