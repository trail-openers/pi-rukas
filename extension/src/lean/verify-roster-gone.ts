/**
 * lean/verify-roster-gone — tests that passed at the base and did not run at a green head.
 *
 * A head that fails nothing never runs the base, so a test the change deleted, or made skip, is not seen. The
 * base is asked only for the files where that can show: the pre-existing test files the change touched, and
 * those with a skip at the head. `undefined` is "could not tell", which includes every case that would need
 * the whole suite a second time. A test generated from source data can still vanish unseen.
 */
import path from "node:path";
import { testLocationOf } from "./config-test-location.ts";
import { listProjectTestFilesAtBase, trackedPathsAt } from "./verify-roster-base.ts";
import { type SuiteRun, renderRosterCommand } from "./verify-roster-command.ts";
import { editedTestFiles } from "./verify-roster-edited.ts";
import { PYTEST_CONFIG, baseFilesFor } from "./verify-roster-ids.ts";
import { runProjectSuiteAtBase } from "./verify-roster.ts";
import type { VerifyExec, VerifyRosterConfig } from "./verify-types.ts";

/** Files that decide which tests a runner collects, beside the test files themselves. */
const COLLECTS = /^(?:conftest\.py|package\.json|(?:vitest|vite|jest|bunfig)\b.*|\.mocharc.*)$/;
const decidesTests = (file: string): boolean =>
  COLLECTS.test(path.basename(file)) || PYTEST_CONFIG.test(path.basename(file));

export async function goneTests(o: {
  exec: VerifyExec;
  repoRoot: string;
  wt: string;
  baseSha: string;
  issue: number;
  timeoutMs: number;
  config: VerifyRosterConfig;
  head: Extract<SuiteRun, { ran: true }>;
}): Promise<string[] | undefined> {
  const { exec, repoRoot, wt, baseSha, config, head } = o;
  const loc = testLocationOf(config);
  if (loc === undefined) return undefined;
  const tests = await listProjectTestFilesAtBase(exec, repoRoot, baseSha, loc);
  const atBase = await trackedPathsAt(exec, repoRoot, baseSha, ["."]);
  const atHead = await trackedPathsAt(exec, wt, "HEAD", ["."]);
  if ("reason" in tests || atBase === undefined || atHead === undefined) return undefined;
  const all = [...new Set([...atBase, ...atHead])];
  const changed = await editedTestFiles(exec, wt, baseSha, all);
  if (changed === undefined || changed.some(decidesTests)) return undefined;
  const edited = tests.files.filter((f) => changed.includes(f));
  const skipped = head.skipped ?? [];
  if (edited.length + skipped.length === 0) return [];
  const ask = await baseFilesFor({ ...o, failed: skipped, passed: [] });
  const command = renderRosterCommand(config, wt);
  if ("reason" in ask || ask.files === undefined || "reason" in command) return undefined;
  const files = [...new Set([...ask.files, ...edited])];
  if (files.length === 0) return [];
  const base = await runProjectSuiteAtBase({ ...o, command, headTree: wt, files });
  if (!base.ran) return undefined;
  const ran = new Set([...head.passed, ...head.failed]);
  return base.passed.filter((name) => !ran.has(name));
}
