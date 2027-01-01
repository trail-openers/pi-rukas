/**
 * lean/verify-baseline-excuse — a tier red at HEAD whose every failure line the base run
 * ALSO printed is not this run's failure.
 *
 * The unit of comparison is the WHOLE failure line, which keeps this runner-agnostic: a parser that reads a
 * test name out of each line folds two checks onto one token, and a folded name excuses a failure only this
 * run authored. Two checks are two lines, so whole lines cannot fold.
 *
 * The compared set is wider than the classifier — every non-empty line either run printed — so a head-only
 * line nobody recognised still has to appear at the base. The rule is DEFAULT-REFUSE in both directions of
 * ignorance: a line past {@link FAILURE_LINE_SCAN_MAX} refuses either side, and a head-only line refuses with
 * no allow-list of shapes that may be head-only. The accepted cost — a PR adding passing tests to a suite
 * already red at base, renumbered TAP output — is a hand-back, never a green. Two things honest runs never
 * print alike are blanked ({@link stableKey}): the runner's clock where the runner prints it, and the
 * interpreter's object addresses. Both sides must be non-empty, every head line must equal a base line
 * verbatim, the trees must be two trees, and a base red shaped like a missing dependency tree is the
 * probe's provisioning, not the commit's.
 */
import { realpathSync } from "node:fs";
import {
  FAILURE_LINE_SCAN_MAX,
  failureLines,
  isSuccessLine,
} from "../work-driver-verify-failures.ts";
import { splitLines } from "../work-driver-verify-support.ts";
import { PREEXISTING_NAME_MAX_CHARS } from "./state-outcome-maps.ts";
import type { BaseProbe } from "./verify-baseline.ts";

/**
 * Does this stream hold a line past the classifier's scan window? Such a line is judged on its first 8 KiB, so
 * two differing only past the window fold onto one key — refuse on EITHER side.
 */
function hasOverWindowLine(stream: string): boolean {
  return splitLines(stream).some((line) => line.trim().length > FAILURE_LINE_SCAN_MAX);
}

/**
 * The lines the classifier READS as failures: stream order, trimmed, deduplicated, non-empty — the names
 * the `## Pre-existing` disclosure records, not the comparison set (`allLinesOf`).
 */
export function failureLinesOf(stream: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of failureLines(stream)) {
    const key = line.trim();
    if (key.length === 0 || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

/** A shell diagnostic that names the command or script it could not start. */
function namedCommandFailure(line: string): boolean {
  return /^(?:sh|bash|zsh):.*(?:No such file|not found)/i.test(line);
}

/**
 * The harness's OWN residue, discounted from the comparison.
 *
 * The executor prefixes its own `Command failed: <cmd>` echo to what the gate printed, so requiring
 * that writing at the base states nothing about the project's failures. It is the ONLY line discounted,
 * and by WHO WROTE it: admitted only when it quotes the command both runs were given.
 */
function harnessResidue(line: string, cmd: string, headRoot: string, probeRoot: string): boolean {
  if (!/^Command failed:\s/.test(line)) return false;
  const echoed = line.slice("Command failed:".length).trim();
  // One command is one command, whichever tree it ran from.
  const spellings = [cmd, stripRoot(cmd, headRoot), stripRoot(cmd, probeRoot)];
  return spellings.some(
    (c) => c === stripRoot(echoed, headRoot) || c === stripRoot(echoed, probeRoot),
  );
}

/** pytest's tally words, the only words its summary line is made of. */
const PYTEST_TALLY = String.raw`\d+ (?:failed|passed|skipped|errors?|xfailed|xpassed|deselected|warnings?|rerun)`;
const PYTEST_CLOCK = String.raw` in \d+(?:\.\d+)?s(?: \(\d+:\d{2}:\d{2}\))?`;

/** A line as the comparison keys it: the runner's clock and the interpreter's object addresses blanked. */
function stableKey(line: string): string {
  return withoutAddresses(clockless(line));
}

/**
 * A line with the interpreter's object addresses blanked inside CPython's own repr shapes only
 * (`<x.Ctx object at 0x7b27a58b7390>`, `<function f at 0x…>`, `<built-in method m of x.Y object at 0x…>`): pytest prints them for every fixture or
 * object a failing assertion shows, and they differ on every run. The class name stays; a bare hex value,
 * or any other `<… at 0x…>` text the test printed, is compared as printed.
 */
function withoutAddresses(line: string): string {
  return line.replace(
    /(<(?:[\w.]+ object|function [\w.<>]+|built-in method [\w.]+ of [\w.]+ object) at )0x[0-9a-f]{6,16}>/g,
    "$1<addr>>",
  );
}

/**
 * A line with the runner's clock blanked, only on the summary lines a runner prints itself: pytest's tally
 * (`1 failed, 536 passed in 3.64s`, bare or inside its `=` padding), mocha's tally rows (`12 passing (34ms)`)
 * and jest's `Time:` line. A per-test line or a failure message carries the test's own data, durations
 * included, and is compared as printed.
 */
function clockless(line: string): string {
  const pytest = new RegExp(`^(=+ |)(${PYTEST_TALLY}(?:, ${PYTEST_TALLY})*)${PYTEST_CLOCK}( =+|)$`);
  return line
    .replace(pytest, "$1$2 in <time>$3")
    .replace(/^(\s*\d+ (?:passing|failing|pending)) \(\d+(?:\.\d+)?m?s\)$/, "$1 (<time>)")
    .replace(/^(Time:\s+)\d+(?:\.\d+)? ?m?s\s*$/, "$1<time>");
}

/**
 * Every line a stream printed that holds text, in stream order, trimmed and deduplicated: the comparison
 * set. Deliberately NOT `failureLines` — dropping an unread head-only line grades a defect the base never
 * printed as one it did.
 */
function allLinesOf(stream: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of splitLines(stream)) {
    const line = raw.trim();
    if (line.length === 0 || seen.has(line)) continue;
    seen.add(line);
    out.push(line);
  }
  return out;
}

/**
 * One run's tree prefix, out of a line.
 *
 * The prefix is measured at the first character that could begin a path — `/`, `.` or a drive letter —
 * not column 0 where the runner's marker sits, and both spellings (with/without a trailing separator) are
 * tried. The search stops there: a root appearing later is content the tier printed, and a global removal
 * would erase a difference and excuse it.
 */
function stripRoot(line: string, root: string): string {
  const trimmed = line.trim();
  const pathAt = trimmed.search(/[/.]|[A-Za-z]:/);
  if (pathAt < 0) return trimmed;
  const at = trimmed.slice(pathAt);
  for (const spelling of [root.trim(), root.trim().replace(/\/$/, "")]) {
    if (spelling.length > 0 && at.startsWith(spelling))
      return `${trimmed.slice(0, pathAt)}${at.slice(spelling.length)}`.trim();
  }
  return trimmed;
}

/**
 * A tree resolved to the spelling its own run would have printed it under: a tree reached through a
 * symlink prints its names under the symlinked spelling while the caller holds the resolved one. Only
 * the longest existing prefix resolves — the probe's tree is deleted before this comparison runs.
 */
function treeRoot(dir: string): string {
  const parts = dir
    .trim()
    .replace(/\\/g, "/")
    .split("/")
    .filter((p) => p.length > 0 && p !== ".");
  for (let i = parts.length; i >= 1; i--) {
    // Longest existing prefix; no hit is the answer for a path no part of which exists.
    const candidate = `/${parts.slice(0, i).join("/")}`;
    try {
      const head = realpathSync(candidate);
      const rest = parts.slice(i);
      const base = head.endsWith("/") ? head.slice(0, -1) : head;
      return rest.length === 0 ? base : `${base}/${rest.join("/")}`;
    } catch {
      // Shorten and try again.
    }
  }
  return `/${parts.join("/")}`;
}

/**
 * Is this base run's red the shape of a tree that was never provisioned?
 *
 * `worktree-provision`'s predicate reads its dependency phrases anywhere in the stream and a tier's own
 * `sh` trace can print them — so only an individually dependency-shaped FAILURE LINE counts.
 */
function baseRedIsMissingDeps(stream: string): boolean {
  return failureLines(stream).some((line) => MISSING_DEP_LINE.test(line));
}

/** A line the interpreter printed because the tree had no dependencies. */
const MISSING_DEP_LINE =
  /^\s*(?:sh|bash|zsh|npm|pnpm|yarn|bun|node|python\d*|pip\d*|go|cargo|make):\s|Cannot find module|ModuleNotFoundError|error: Cannot find package|command not found|Could not resolve\b/i;

/**
 * May this tier's red be excused over the base run's red?
 *
 * The caller settled the colour questions and the frozen acceptance verdict; this decides whether the head
 * run printed anything the base did not. Every refusal means the caller keeps the hand-back.
 */
export function baselineExcuse(opts: {
  tierName: string;
  cmd: string;
  baseSha: string;
  /** The base run's colour, already classified by `classifyBaseRun`. */
  probe: BaseProbe;
  /** The head run's combined output stream (the final run of the tier). */
  headStream: string | undefined;
  /** The base run's combined output stream. */
  baseStream: string | undefined;
  /** The run's worktree — where the head run's relative paths live. */
  headRoot: string;
  /** The probe's throwaway tree — where the base run's relative paths lived. */
  probeRoot: string;
  /**
   * Also require every base line in the head's output. A merge rests on this answer, and a head that stops
   * early prints a subset of the base's lines while hiding the checks it never ran.
   */
  bothWays?: boolean;
  /** The direct gate also discloses comparable unclassified lines beside a classified failure. */
  includeUnclassified?: boolean;
}): { kind: "excused"; failed: string[] } | { kind: "refused"; why: string } {
  if (opts.probe.status !== "red") {
    const said = "reason" in opts.probe ? `: ${opts.probe.reason}` : "";
    return { kind: "refused", why: `the base run was not red (${opts.probe.status}${said})` };
  }
  const baseStream = opts.baseStream ?? "";
  const headStream = opts.headStream ?? "";
  // EVERY line each run printed, not only those the classifier recognises.
  const head = allLinesOf(headStream);
  const base = allLinesOf(baseStream);
  // A line past the classifier's window is judged on a clipped view.
  if (hasOverWindowLine(headStream) || hasOverWindowLine(baseStream))
    return { kind: "refused", why: "a line is longer than the comparison window" };
  // A probe tree that IS the run's own tree compares against nothing — every line is its own echo.
  const headRoot = treeRoot(opts.headRoot);
  const probeRoot = treeRoot(opts.probeRoot);
  if (headRoot === probeRoot)
    return { kind: "refused", why: "the base probe ran in the run's own tree" };
  // A bare checkout whose dependencies were never linked fails every command: that red is the probe's
  // provisioning, not the commit's. Judged per FAILURE LINE, not anywhere in the stream.
  if (baseRedIsMissingDeps(baseStream))
    return { kind: "refused", why: "the base run's red is a missing dependency, not the commit's" };
  // The RAW stream's lines, both sides: the residue discount runs after this, so a head left with nothing
  // but residue is refused here as an empty key set.
  if (head.length === 0 || base.length === 0)
    return { kind: "refused", why: "the head or the base printed nothing" };
  // One key per side: each line with ITS OWN tree's prefix out, keeping every digit — a moved pass count or
  // a renumbered TAP check hands the run back rather than granting a green.
  const residue = (line: string): boolean => harnessResidue(line, opts.cmd, headRoot, probeRoot);
  const headKey = head
    .map((line) => stripRoot(line, headRoot))
    .filter((line) => line.length > 0 && !residue(line))
    .map(stableKey);
  const baseKey = new Set(
    base
      .map((line) => stripRoot(line, probeRoot))
      .filter((line) => !residue(line))
      .map(stableKey),
  );
  const headOnly = headKey.find((line) => !baseKey.has(line));
  if (headOnly !== undefined)
    return { kind: "refused", why: `the head printed a line the base did not: ${headOnly}` };
  if (opts.bothWays === true) {
    const headSet = new Set(headKey);
    const baseOnly = [...baseKey].find((line) => line.length > 0 && !headSet.has(line));
    if (baseOnly !== undefined)
      return { kind: "refused", why: `the base printed a line the head did not: ${baseOnly}` };
  }
  // An unread-only stream has no failure name to disclose and therefore refuses. With a classified
  // anchor, the direct gate discloses comparable non-success lines as well; CI keeps the classifier-only
  // list. A passing line is output evidence for the comparison, never a pre-existing failure disclosure.
  const classified = failureLinesOf(headStream)
    .map((line) => stripRoot(line, headRoot))
    .filter((line) => line.length > 0);
  const classifiedKeys = new Set(classified);
  const disclosed = head
    .map((line) => stripRoot(line, headRoot))
    .filter(
      (line) =>
        line.length > 0 &&
        (!residue(line) || classifiedKeys.has(line)) &&
        (classifiedKeys.has(line) || (!isSuccessLine(line) && !/^\s*PASSED\b/i.test(line))),
    );
  const commandFailure = disclosed.some(namedCommandFailure);
  const matched =
    classified.length === 0 && !commandFailure
      ? []
      : opts.includeUnclassified === true
        ? [...new Set(disclosed)]
        : classified;
  if (matched.length === 0)
    return { kind: "refused", why: "the head printed no failure line the classifier reads" };
  if (
    matched.some((line) =>
      /\p{Cc}/u.test(
        opts.includeUnclassified === true ? line : line.slice(0, PREEXISTING_NAME_MAX_CHARS),
      ),
    )
  )
    return { kind: "refused", why: "a failure line carries a control character" };
  return { kind: "excused", failed: matched };
}
