/**
 * lean/verify-roster-ids — which test FILES the base checkout's runner is asked for.
 *
 * The roster's base leg answers for the head's failing tests alone: did the base pass them (then this
 * run broke them), and did the base name them at all. So a pytest it derived itself is run over the files
 * those tests live in instead of the whole suite, once, and each outcome is read by name out of that run's
 * report. A name is never turned back into a node id: the report writes `tests/a.py::T::test_x[a/b]` as
 * `tests.a.T` + `test_x[a/b]`, which pytest does not accept and which does not say where the file ends.
 * The file is found among the tracked ones instead, by writing each of them the way the report does.
 *
 * Where a file run could name or configure its tests otherwise than the head's whole-tree run did, the
 * whole suite answers. So it does for a name that fits no tracked file: pytest reports a package it cannot
 * collect by its directory.
 */
import path from "node:path";
import { namesPytest } from "../lean-caller-verify.ts";
import { ROSTER_NAMES_CAP } from "./state-outcome-maps.ts";
import { trackedPathsAt } from "./verify-roster-base.ts";
import type { VerifyExec, VerifyRosterConfig } from "./verify-types.ts";

/** The files pytest takes its rootdir and options from, when one sits above the files it is given. */
const PYTEST_CONFIG = /^(?:\.?pytest\.(?:ini|toml)|pyproject\.toml|tox\.ini|setup\.cfg|setup\.py)$/;

/**
 * Can the base leg be asked by file? Only the DERIVED command's shape is known (the tree is its last
 * word), only pytest's report names are, and a template that moves the rootdir moves those names.
 */
const asksByFile = ({ roster, test }: VerifyRosterConfig): boolean =>
  roster === undefined &&
  test !== undefined &&
  namesPytest(test) &&
  !/\s(?:--rootdir|--config-file|-c)/.test(test);

/**
 * The files of the base commit to run for `failed`, or no `files` for the whole suite. A
 * file only the head has is left out: its tests are absent at the base. `passed` are the head's passing
 * tests when the command needs a witness that it works at the base: the first the base has a file for.
 * `skipped` are the tests the head skipped: the files that are known are run as well.
 */
export async function baseFilesFor(opts: {
  exec: VerifyExec;
  repoRoot: string;
  wt: string;
  baseSha: string;
  config: VerifyRosterConfig;
  failed: readonly string[];
  passed: readonly string[];
  skipped: readonly string[];
}): Promise<{ files?: string[] }> {
  const { exec, failed } = opts;
  // A failure set the record cannot name in full is the whole suite's to answer.
  if (!asksByFile(opts.config) || failed.length >= ROSTER_NAMES_CAP) return {};
  const atHead = await trackedPathsAt(exec, opts.wt, "HEAD", ["."]);
  const atBase = await trackedPathsAt(exec, opts.repoRoot, opts.baseSha, ["."]);
  if (atHead === undefined || atBase === undefined) return {};
  const reported = atHead.map((f) => [f, f.replace(/\.py$/, "").replaceAll("/", ".")] as const);
  // Every file the name fits: one too many costs a file's run, one too few loses the test.
  const filesOf = (name: string): string[] => {
    const at = `${name.split("::", 1)[0] ?? ""}.`;
    return reported.filter(([, as]) => at.startsWith(`${as}.`)).map(([f]) => f);
  };
  if (failed.some((name) => filesOf(name).length === 0)) return {};
  const base = new Set(atBase);
  const known = (name: string): string[] => filesOf(name).filter((f) => base.has(f));
  const witness = opts.passed.find((name) => known(name).length > 0);
  const files = new Set(
    [...failed, ...opts.skipped, ...(witness === undefined ? [] : [witness])].flatMap(known),
  );
  const nested = atBase.some((f) => {
    const dir = path.dirname(f);
    return (
      dir !== "." &&
      PYTEST_CONFIG.test(path.basename(f)) &&
      [...files].some((file) => file.startsWith(`${dir}/`))
    );
  });
  return nested ? {} : { files: [...files] };
}
