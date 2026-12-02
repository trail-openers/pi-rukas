/**
 * work-driver-verify-env-fault — #2679: the consolidated verify's named
 * environment fault.
 *
 * The defect this closes. The consolidated probe runs the project's verify
 * command and, when every collected module dies on the same import error
 * (`ModuleNotFoundError` for the project's own package, 130+ collection
 * errors, zero failed test rows), the gate reported the same sentence a code
 * failure gets: "no specific failing line could be extracted". Nothing about
 * the change was judged — the command resolved an interpreter outside the
 * environment the lockfile pins — yet the handoff indicted the change, and
 * each handoff cost an ops rebuild plus a developer pass.
 *
 * Two rules, both load-bearing:
 *
 *   - **"no test row fails" has an executable definition.** A row is a line
 *     the shared failure table recognises (`work-driver-verify-failures.ts`)
 *     OR a line carrying a runner's failure vocabulary (`jest`'s `● name › case`,
 *     `Tests: 4 failed, 900 passed`, mocha's `1) api:` and `5 failing`, cargo's
 *     `test result: FAILED`, ctest's `The following tests FAILED:`, cucumber's
 *     `Failed scenarios:`), EXCEPT the `pytest-error` shape: `ERROR path::name`
 *     is pytest's COLLECTION report for a module it never imported — it names
 *     the test pytest intended to run, not a row that ran and lost. That
 *     exception is what lets an all-collection-error stream be a fault at all;
 *     every other naming shape (`FAILED path::name`, `✗`, `not ok`, a script
 *     tally) is a row that ran, and one of those makes the run a normal red.
 *     A line that is itself an import-error line never vetoes — `Failed to
 *     import module x` says the suite imported nothing, not that a check lost.
 *   - **Both predicates read the bytes the operator saw.** A runner whose
 *     output is piped keeps its ANSI sequences, and a `^`-anchored classifier
 *     and a substring test disagree about a line whose first character is an
 *     escape: colour alone turned a real failing row into an environment fault.
 *     So the row question is asked of the line TWO ways and ANY reading that
 *     says "row" is a row: the bytes the shared de-colouring scanner produces
 *     (`stripAnsiAndControl`, the one-pass scanner the deck's terminal-safe
 *     rendering uses, which strips CSI to any final byte — cursor moves and
 *     erases (`ESC[1A`, `ESC[2K`, `ESC[?25l`) sit in a piped runner's output
 *     too, and an SGR-only strip left the escape in front of the row); and the
 *     raw segment after the line's last `\r` with its control characters
 *     DELETED. The second reading covers the ways the first one can LOSE a row
 *     rather than invent one: the scanner drops a lone `ESC` together with the
 *     character after it (so `ESC FAILED …` loses the `F`), every escape skip is
 *     capped so an over-long OSC or CSI leaves its own body at the head of the
 *     stripped line, and the scanner drops `\r` — so a runner that overwrites its
 *     progress line and prints the row after the last one leaves the whole
 *     stripped line as progress text. Deleting control bytes (rather than
 *     trimming a head or asking the scanner again) is what makes the second
 *     reading non-destructive: the `ESC` disappears as a byte and takes no
 *     neighbour with it, so `progress 50%\r ESC ● svc › c1` still shows the
 *     marker a `^`-anchored predicate needs. A control byte is never a letter of
 *     a row, so this reading can find a row and cannot print one the bytes do
 *     not carry.
 *   - **"every" is judged on bytes the gate executed** — the run's own raw
 *     stream (`ConsolidatedVerifyResult.rawFailure`, whose bytes are what
 *     `writeConsolidatedVerifyLog` persisted). Never the 800-char attributed
 *     window the classifier reads (a 130-error stream is truncated long before
 *     the "every" is answerable), and never a child's narration. The bound is
 *     `ENV_FAULT_SCAN_MAX`: past it the answer is "not a fault", because a
 *     judgement made on a cut of untrusted output is not worth a name.
 *
 * The fault arm is reachable ONLY from a consolidated run that produced a
 * stream: the `skipped` and `reused` arms report `passed` with no
 * `rawFailure`, and there is nothing there to judge.
 *
 * The gate runs this arm only while `PI_ENSEMBLE_VERIFY_ENV_FAULT` is not the
 * literal `"0"` (`work-driver-verify-env-fault-switch.ts`, the single reader).
 * No consumer of that switch lives in this module, so the off arm reaches
 * nothing here at all.
 */

import { constants, accessSync, readFileSync, readdirSync } from "node:fs";
import { stripAnsiAndControl } from "./dispatch-deck-line.ts";
import {
  type FaultTracebackState,
  judgeFaultStreamLine,
} from "./work-driver-verify-env-fault-vocabulary.ts";

/**
 * The label the cap router keys on — the one marker this fault carries,
 * exported so tests read it back instead of hand-typing a copy that can drift.
 */
export const VERIFY_ENV_FAULT_LABEL = "[verify-env-fault]";

/**
 * True when a failure string is this fault's.
 *
 * The label alone is not enough: this predicate decides whether a develop gate
 * parks `verify-env:develop` (no corrective round) or `verify-failed:develop`
 * (one round, blamed on the diff). A string that carries the label and none of
 * the fault's own sentence — a truncated entry, or a project output line that
 * happens to quote the marker — must not be read as a judgement the driver made.
 * The two clauses are the label the reporter emits and the predicate the
 * judgement was made with, so a fault either says both or is not one.
 */
export function isVerifyEnvFaultFailure(failure: string): boolean {
  return failure.includes(VERIFY_ENV_FAULT_LABEL) && failure.includes(VERIFY_ENV_FAULT_SENTENCE);
}

/**
 * The clause every fault sentence carries, and the only one this predicate
 * matches on a failure string. A constant rather than a phrase from the reason
 * template: the reason is composed with the interpreter and the first import
 * line, and a substring of it is a thing the reporter could reword out from
 * under the router.
 */
export const VERIFY_ENV_FAULT_SENTENCE = "judged nothing";

/**
 * The exact arm `verifyCapFor` takes for this fault, exported as a literal the
 * mutant anchors on (the `TOOLCHAIN_UNSOUND_CAP_ARM` precedent) — a hand-typed
 * copy in a test can drift from the source and mutate nothing.
 */
export const VERIFY_ENV_FAULT_CAP_ARM =
  "  if (failures.some(isVerifyEnvFaultFailure)) return `verify-env:${step}`;\n";

/**
 * How many bytes of a raw stream the judgement is allowed to read.
 *
 * The ceiling is the executor's own `maxBuffer` (8 MiB), so a stream the gate
 * could have printed whole is a stream the judgement reads whole: a bound
 * below the capture bound would answer "not a fault" to a genuine 130-error
 * collection run purely because the suite was verbose, which is a judgement
 * about the size of the output rather than about the change.
 */
export const ENV_FAULT_SCAN_MAX = 5 * 1024 * 1024;

/**
 * How many import-error lines the stream must carry before the arm fires. One
 * module that could not import is a normal red — a dependency genuinely missing
 * for that module — and two is not yet "every collected module". A suite that
 * imported nothing at all prints one line per module, so the bar is the point
 * where "some modules" and "the suite" stop being the same sentence.
 */
export const ENV_FAULT_MIN_IMPORT_ERRORS = 3;

/**
 * At most this many distinct evidence lines of each kind are kept: the bar
 * itself counts LINES, not kept entries (see `importErrorLinesSeen`), so the
 * cap is a bound on memory and on what a judgement carries, never the predicate.
 */
const ENV_FAULT_EVIDENCE_MAX = 3;

/** The per-line bound for kept evidence, mirroring the other evidence readers. */
const ENV_FAULT_LINE_MAX = 300;

function boundLine(line: string): string {
  return line.length > ENV_FAULT_LINE_MAX ? `${line.slice(0, ENV_FAULT_LINE_MAX)} …` : line;
}

/**
 * The control characters a runner's decoration is made of — C0 except the tab a
 * runner may align its columns with, and C1 — as one character class built from
 * code points so the bytes stay explicit.
 */
const CONTROL_CHARS = new RegExp(
  `[${[
    String.fromCharCode(0),
    String.fromCharCode(8),
    String.fromCharCode(11),
    String.fromCharCode(12),
    String.fromCharCode(14),
    String.fromCharCode(31),
    String.fromCharCode(127),
    String.fromCharCode(159),
  ].join("-")}]`,
  "g",
);

/**
 * The segment after the raw entry's last `\r`, with every control character
 * deleted: `\r` is the runner's overwrite, so those bytes are what a terminal
 * showed last, and what sits among them is decoration.
 *
 * Taken from the RAW entry, not from the de-coloured line: the shared scanner
 * drops `\r`, so a stripped line has no carriage return left to split on and a
 * segment asked of it is just the whole line again — a reading that can never
 * differ from the one it was meant to add.
 *
 * The reading DELETES control bytes rather than trimming a head or asking the
 * scanner again, because both of those lose the row this reading exists for: the
 * scanner consumes a lone `ESC` together with the character after it (so a
 * `\r ESC ● svc › c1` arrives with its bullet eaten), and a head trim stops at
 * the first byte the scanner would have eaten. Deletion takes the `ESC` alone,
 * which is what an anchored predicate needs to see its marker.
 */
function lastCrSegment(entry: string): string {
  const at = entry.lastIndexOf("\r");
  const segment = at < 0 ? entry : entry.slice(at + 1);
  return segment.replace(CONTROL_CHARS, "").trim();
}

/** What the scan of one raw stream concluded. */
export interface EnvFaultReading {
  /** Every collected module failed on the same import error and no row ran. */
  allModulesImportError: boolean;
  /** The first import-error line of the stream, bounded. */
  firstImportError?: string;
  /** The distinct import-error lines, in first-seen order. */
  importErrorLines: string[];
  /** Test rows the stream named (every naming shape but pytest collection). */
  failedRowLines: string[];
  /** True when the stream was cut at `ENV_FAULT_SCAN_MAX` before its end. */
  truncated: boolean;
}

/**
 * Read one raw verify stream and answer the fault question. The stream is
 * untrusted project output; every kept line is bounded and the whole scan is
 * bounded. No redaction happens HERE: these same bytes are written to the
 * run's log verbatim, and the fault's public reason is composed by its
 * renderer through `redactThenBound`, so exactly one reader redacts.
 *
 * Cost: one pass, and no kept structure grows with the stream. Every line is
 * judged on the de-coloured whole, and on the raw segment after its last `\r`
 * with its control characters deleted ONLY when those bytes say something
 * different (see the module header for the ways the first reading alone loses a
 * row the run printed). A plain line — no escapes, no carriage return, no
 * control bytes — has one text and is judged once, so the second reading costs
 * a decorated line and never the ordinary bulk of a stream. A reading can only
 * ever FIND a row, never invent one the bytes do not carry, so the direction of
 * the error is a wasted corrective round, never a swallowed failure.
 */
export function readEnvFaultStream(raw: string): EnvFaultReading {
  const truncated = raw.length > ENV_FAULT_SCAN_MAX;
  const text = truncated ? raw.slice(0, ENV_FAULT_SCAN_MAX) : raw;
  const importErrorLines: string[] = [];
  const failedRowLines: string[] = [];
  const seenImportErrors = new Set<string>();
  const seenRows = new Set<string>();
  // The bar counts import-error LINES, not distinct messages. The reported
  // shape is ONE message repeated across every collected module, so a count of
  // distinct messages would answer "no whole suite failed to import" to the
  // very stream this fault exists for. Repetition is the evidence: a stream
  // that says the same import failed three times says three modules imported
  // nothing. The kept-evidence cap stays a cap, not the predicate.
  let importErrorLinesSeen = 0;
  // The row predicate is only ever asked for "is there at least one row", and
  // a row is terminal for the verdict, so once the evidence cap is reached the
  // scan stops LOOKING for rows — it cannot stop scanning, because the bar
  // still has to count the import-error lines further down the stream.
  let rowsSought = true;
  let traceback: FaultTracebackState = "none";
  for (const entry of text.split("\n")) {
    if (entry.length === 0) continue;
    // De-coloured FIRST, then trimmed: the base reading is the one whose bytes
    // the kept evidence quotes, so the published line is what the operator saw
    // rather than its decoration.
    const line = stripAnsiAndControl(entry).trim();
    if (line.length === 0) continue;
    // The carriage-return reading is asked only while no row has been found AND
    // only when its bytes differ from the de-coloured ones, and the traceback
    // arm is carried across the stream by the vocabulary module, which owns the
    // ORDER the traceback is read in. The text comparison is what keeps an
    // undecorated line — the whole bulk of a verbose stream — down to ONE pass
    // through the classifier and the vocabulary: for such a line both readings
    // are the same string, and asking twice buys the same verdict twice.
    let judged = judgeFaultStreamLine(line, traceback);
    if (!judged.verdict.row) {
      const segment = lastCrSegment(entry);
      if (segment.length > 0 && segment !== line) {
        judged = judgeFaultStreamLine(segment, judged.traceback);
      }
    }
    const verdict = judged.verdict;
    traceback = judged.traceback;
    if (verdict.row) {
      if (rowsSought && !seenRows.has(line)) {
        seenRows.add(line);
        if (failedRowLines.length < ENV_FAULT_EVIDENCE_MAX) failedRowLines.push(boundLine(line));
        if (failedRowLines.length >= ENV_FAULT_EVIDENCE_MAX) rowsSought = false;
      }
      continue;
    }
    if (!verdict.importError) continue;
    importErrorLinesSeen++;
    if (seenImportErrors.has(line)) continue;
    seenImportErrors.add(line);
    if (importErrorLines.length < ENV_FAULT_EVIDENCE_MAX) importErrorLines.push(boundLine(line));
  }
  return {
    allModulesImportError:
      importErrorLinesSeen >= ENV_FAULT_MIN_IMPORT_ERRORS &&
      failedRowLines.length === 0 &&
      !truncated,
    ...(importErrorLines.length > 0 ? { firstImportError: importErrorLines[0] } : {}),
    importErrorLines,
    failedRowLines,
    truncated,
  };
}

/** The env the driver resolved for one consolidated run, and what it resolved. */
export interface ResolvedVerifyEnv {
  /** The env to exec the project command with. */
  env: NodeJS.ProcessEnv;
  /**
   * What the driver resolved the command's executables from. LABELLED as the
   * driver's resolution: the command runs under `/bin/sh -c`, so the driver
   * cannot observe which interpreter the shell exec'd — the honest claim is
   * what the driver handed the run, never an "observed interpreter".
   */
  interpreter: string;
  /**
   * A path the resolved environment points at that does not exist on this host
   * — the deleted-worktree shape (a `.venv` symlinked in by provisioning whose
   * interpreter's shebang names a tree that is gone). Present only when the
   * probe actually read such a shebang, so the fault can say it instead of
   * silently using the link.
   */
  staleInterpreter?: string;
}

/** A tree's own environment directory (the `SHAREABLE_DEPS` name at the root). */
const VENV_DIR = ".venv";

/**
 * The environment the consolidated probe runs the project's command with:
 * `base` (the driver's scrubbed child env) plus, when the named source
 * worktree carries a worktree-local environment, that environment's `bin`
 * prepended to `PATH` and `VIRTUAL_ENV` pinned to it — so the command's
 * executables resolve from the worktree's own tree, not from the ambient
 * `PATH` that resolves a system interpreter whose shebang names a different
 * minor version (or a deleted worktree's interpreter).
 *
 * The rule is keyed on the same `SHAREABLE_DEPS` contract provisioning uses
 * (`.venv` at the tree root) and is SKIPPED — never failed — when the tree
 * names no such environment: a `node_modules` / `vendor` / no-environment
 * tree keeps today's resolution byte for byte, and a probe fault drops the pin
 * rather than naming an environment nobody saw. Nothing installs, syncs or
 * repairs here: provisioning owns that, and the fault this feeds is a report,
 * not a remediation.
 */
export function resolveVerifyEnv(
  base: NodeJS.ProcessEnv,
  sourceWorktree: string | undefined,
  probe: (abs: string) => boolean = defaultNonEmptyDir,
): ResolvedVerifyEnv {
  const passthrough: ResolvedVerifyEnv = { env: base, interpreter: "PATH" };
  if (sourceWorktree === undefined) return passthrough;
  const venv = `${sourceWorktree.replace(/\/+$/, "")}/${VENV_DIR}`;
  // A probe fault — from the default filesystem probe OR from an injected one —
  // is "no environment", never a rejection and never a pin: this sits on the
  // verify path, where a directory the gate cannot open must not fail the step
  // it is judging — the same fail-open rule every provisioning probe follows.
  if (!probeSafe(probe, venv)) return passthrough;
  const bin = `${venv}/bin`;
  if (!probeSafe(probe, bin)) return passthrough;
  const pathValue = [bin, base.PATH].filter((p) => p !== undefined && p !== "").join(":");
  const stale = staleShebangTarget(bin);
  return {
    env: { ...base, PATH: pathValue, VIRTUAL_ENV: venv },
    interpreter: bin,
    ...(stale !== undefined ? { staleInterpreter: stale } : {}),
  };
}

/** Run a probe so no answer — including a thrown one — can escape as a failure. */
function probeSafe(probe: (abs: string) => boolean, abs: string): boolean {
  try {
    return probe(abs);
  } catch {
    return false;
  }
}

/** A directory that exists and holds entries; any fault reads as "no environment". */
function defaultNonEmptyDir(abs: string): boolean {
  try {
    return readdirSync(abs).length > 0;
  } catch {
    return false;
  }
}

/**
 * The fault's own reason lines: the environment the driver resolved the run's
 * executables from, and the first import-error line the executed stream
 * printed — the two things an operator needs to fix the environment, and both
 * of them honest about their source. The interpreter is labelled as the
 * driver's resolution because that is all it can be: the command runs under
 * `/bin/sh -c`, so no reader observes the interpreter the shell exec'd, and a
 * reason that claimed an observed path would name a byte the run never printed.
 *
 * A `.venv` link whose interpreter points at a tree that no longer exists is
 * a real shape (a symlink into a deleted worktree), and it is reported in this
 * sentence rather than used silently: the probe reads the executable's own
 * shebang, and a shebang that names a path which does not exist is the
 * environment fault an operator can act on without rebuilding anything.
 */
export function envFaultReasonLines(
  reading: EnvFaultReading,
  interpreter: string,
  stale?: string,
): string[] {
  const lines = [
    `the driver resolved the command's executables from ${interpreter} (the driver's resolution, not an observed interpreter path)`,
  ];
  if (stale !== undefined) {
    lines.push(`its shebang names ${stale}, which does not exist on this host`);
  }
  if (reading.firstImportError !== undefined) {
    lines.push(`first import error reported by the run: ${reading.firstImportError}`);
  }
  return lines;
}

/** Reads one executable's first line; a fault reads as "no shebang to judge". */
function readShebangLine(abs: string): string {
  try {
    const fd = readFileSync(abs);
    // Only the first line is ever a shebang, and a built artifact is not text:
    // clipping before decoding keeps a large binary off the fault path.
    const head = fd.subarray(0, 256).toString("utf8");
    const line = head.split("\n", 1)[0] ?? "";
    return line.startsWith("#!") ? line.slice(2).trim() : "";
  } catch {
    return "";
  }
}

/**
 * The path a resolved environment's executable points at when it no longer
 * exists, or `undefined` when nothing is stale. Two names are checked — the
 * interpreter and the project's test runner in the same `bin` — because either
 * can be the link that outlived its target, and the fault is only honest if it
 * names the one that did. An unreadable file is not reported: this sits on the
 * verify path, where "could not tell" is never "found broken".
 */
export function staleShebangTarget(
  binDir: string,
  names: readonly string[] = ["python3", "python", "pytest"],
  readShebang: (abs: string) => string = readShebangLine,
  exists: (abs: string) => boolean = defaultExists,
): string | undefined {
  for (const name of names) {
    const shebang = readShebang(`${binDir}/${name}`);
    // A script whose shebang is the interpreter itself — the reported shape is a
    // `python3` whose `#!` names a deleted worktree's interpreter. A relative or
    // `env`-style shebang (`#!/usr/bin/env python3`) resolves off PATH, so an
    // interpreter the host can find is not the deleted-worktree shape this reports.
    if (!shebang.startsWith("/")) continue;
    const target = shebang.split(/\s+/)[0] ?? "";
    if (target.length > 0 && !exists(target)) return target;
  }
  return undefined;
}

/** Existence of a path; a fault reading it is "not there", never a thrown failure. */
function defaultExists(abs: string): boolean {
  try {
    accessSync(abs, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}
