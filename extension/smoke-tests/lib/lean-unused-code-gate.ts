#!/usr/bin/env bun
/**
 * The lean unused-code gate's scope and invocation, and the only place they are written.
 *
 * Three of biome's correctness rules — `noUnusedVariables`, `noUnusedImports`,
 * `noUnusedFunctionParameters` — are switched to `error` for the lean set alone in
 * `extension/biome.json` (`overrides[]` with an inner `linter.rules` block, which is
 * the shape the pinned biome 1.9.4 accepts). A rule enabled in config and never run
 * is a decoration: this module is how the rules get run, and how a re-introduced dead
 * import reds a cycle instead of waiting for a reviewer to notice.
 *
 * **The file set is the size gate's predicate, not a hand list.** `extension/src/lean/`
 * at any depth and every `extension/src/lean-*` sibling come from `countLeanTree` in
 * `lib/lean-size-gate.ts` — the same predicate the cap is counted with, so the two
 * gates cannot drift into measuring different trees. The headless `work-lean`
 * files are outside that predicate's naming rules and are named here, by exact path.
 *
 * **Biome's own enumeration is not trusted.** `biome.json` sets `vcs.useIgnoreFile`,
 * so a lean file the ignore stack excludes is never linted, and an unmatched glob
 * checks nothing at all. The gate therefore passes its own explicit path list and
 * refuses an empty one: an absent verdict must never read as a clean tree. The
 * ignore stack is defeated on the gate's own invocation only — `VCS_OVERRIDES` turns
 * `vcs.useIgnoreFile` off for this run — because biome resolves the ignore file
 * against the shared git top level: run from a checkout under an ignored
 * `.worktrees/` (the driver-cycle layout), the main checkout's ignore rules match
 * every path in the list and biome processes none. The repo's `biome.json` keeps
 * `useIgnoreFile: true` for every other biome run; only the gate's CLI override
 * changes, and the zero-processed verdict below is never suppressed for any tree.
 *
 * **It is a module, not a script** — the same rule the size gate's module states for
 * itself. No top-level side effects, no `process.env`, no `process.exit`, so the test
 * can import it, drive it against a throwaway tree, and see red.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { DIR_SET, SIBLING_SET, countLeanTree, countsAsSource } from "./lean-size-gate.ts";
export { DIR_SET, SIBLING_SET } from "./lean-size-gate.ts";

/** The rules the gate exists to enforce; also what a finding's category must end with. */
export const UNUSED_RULES = [
  "noUnusedVariables",
  "noUnusedImports",
  "noUnusedFunctionParameters",
] as const;

/** The headless verb files the size gate's predicate cannot name; listed by exact path. */
export const HEADLESS_SET = "extension/src/headless/work-lean*.ts";
const HEADLESS_FILES = ["work-lean.ts", "work-lean-result.ts", "work-lean-restart.ts"];

/**
 * The pinned biome, as the package script resolves it: `bun run check` runs `biome`,
 * which is the local devDependency's own bin. Never a launcher (`bunx`, `npx`): a
 * launcher answers from a chain that can produce something other than the pinned
 * dependency, and a different biome is a different verdict.
 */
export const BIOME_BIN = path.join("node_modules", "@biomejs", "biome", "bin", "biome");

/** The three counted sets, named the way every message this gate prints names them. */
export const GATE_SETS = [DIR_SET, SIBLING_SET, HEADLESS_SET] as const;

/** A file the gate is supposed to measure, with its set and its path from the extension root. */
export type GateFile = { set: string; rel: string; full: string };

/**
 * What one run of biome measured. `diagnostics` is the parsed findings; `files` is
 * what biome's own summary says it checked. `unavailable` is the fail-closed reason —
 * a run that produced no parsable verdict — and `null` whenever the verdict is real,
 * so a caller can never confuse "nothing to report" with "nothing was measured".
 */
export type GateRun = {
  files: number;
  findings: Finding[];
  unavailable: string | null;
  raw: string;
};

/** One finding, keyed by file + position + rule: what the gate counts, never raw lines. */
export type Finding = { file: string; line: number; column: number; rule: string };

/**
 * The gate's file set for `extRoot` (an extension root, so sources live under
 * `extRoot/src`). A tree the size gate cannot count is an error here too — the same
 * `LeanCountError`, never an empty list.
 */
export function gateFiles(extRoot: string): GateFile[] {
  const sets = countLeanTree(extRoot);
  const out: GateFile[] = [];
  for (const set of sets) {
    // countLeanTree returns exactly these two rows, in this order, and nothing else;
    // an unexpected row means the predicate changed and this scope has to be re-read.
    if (set.name !== DIR_SET && set.name !== SIBLING_SET) {
      throw new Error(`lean unused-code gate: unexpected counted set ${set.name}`);
    }
    const dir = path.join(extRoot, set.name === DIR_SET ? path.join("src", "lean") : "src");
    walkFiles(dir, (full, name) => {
      // The sibling pass of the predicate is shallow over src/ and recurses what it
      // matched; re-deriving membership here would be a second spelling of the rule,
      // so the counted rows are taken as the answer and only re-walked for paths.
      if (set.name === SIBLING_SET && !isUnderSibling(extRoot, full)) return;
      out.push({ set: set.name, rel: path.relative(extRoot, full), full });
    });
  }
  for (const name of HEADLESS_FILES) {
    const full = path.join(extRoot, "src", "headless", name);
    if (!existsSync(full)) {
      throw new Error(`lean unused-code gate: ${full} is not readable: the named file is absent`);
    }
    out.push({ set: HEADLESS_SET, rel: path.relative(extRoot, full), full });
  }
  return dedupe(out);
}

/** Does `full` live under one of `extRoot`/src's `lean-*` entries? */
function isUnderSibling(extRoot: string, full: string): boolean {
  const rel = path.relative(path.join(extRoot, "src"), full);
  const top = rel.split(path.sep)[0] ?? "";
  return top !== "" && /^lean-/i.test(top);
}

function walkFiles(dir: string, add: (full: string, name: string) => void): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, add);
    else if (entry.isFile() && countsAsSource(entry.name)) add(full, entry.name);
  }
}

/** One file measured once, even if two sets could claim it. */
function dedupe(files: GateFile[]): GateFile[] {
  const seen = new Set<string>();
  return files.filter((f) => !seen.has(f.full) && seen.add(f.full) !== undefined);
}

/**
 * The pinned biome, absolute. `BIOME_BIN` is the package-relative path `bun run check`
 * resolves through the local `node_modules/.bin`; `biomeRoot()` is that same file found
 * from *this module's* own package directory — two levels up, the package root (three up would
 * go past it). Resolved at call time, not at import, so an absent binary is the RUN's
 * fail-closed condition, never the module's.
 */
export function biomeRoot(): string {
  return path.resolve(import.meta.dirname, "..", "..", BIOME_BIN);
}

/**
 * The CLI overrides that make biome process vcs-ignored paths on the gate's own
 * invocation — validated on the pinned biome 1.9.4 (`biome lint --help`, and
 * measured: without them the driver-layout fixture below yields
 * `changed+unchanged == 0` and exit 1; with them, every listed file is counted).
 * `--vcs-enabled=true` keeps the VCS integration nominally on so a future biome
 * cannot read `--vcs-use-ignore-file=false` as an unspecified default behind a
 * disabled client; the ignore file is the one setting this gate must flip, and
 * nothing here edits `biome.json` — every other biome run still honours it.
 */
export const VCS_OVERRIDES = ["--vcs-enabled=true", "--vcs-use-ignore-file=false"] as const;

/** The argv for one biome run over `paths`, from `cwd`. Explicit files, never globs. */
export function biomeArgv(paths: string[]): string[] {
  return [
    BIOME_BIN,
    "lint",
    ...VCS_OVERRIDES,
    "--max-diagnostics=none",
    "--reporter=json",
    ...paths,
  ];
}

/**
 * The interpreter a child biome run is launched with. `process.execPath` is the
 * current interpreter — under bun, that is the bun binary, and bun running
 * `@biomejs/biome`'s JS entry is NOT the same program as the platform native binary
 * (it is the same class of substitution that made `bun x tsc` answer with a global
 * TypeScript). The gate's verdict must come from the pinned binary however the test
 * itself was launched, so node is asked for and an unavailable node is a fail-closed
 * condition rather than a bun fallback.
 */
/**
 * The interpreter for a child biome run. Under bun, `process.execPath` is the bun
 * binary and bun is not on PATH as `node` — it is a symlink to `/opt/bun/bin/bun`
 * under a `bun` name — so a PATH lookup can miss the interpreter entirely and the run
 * dies in `spawnSync` rather than in biome. The absolute directory of `node` is taken
 * from the shell's own lookup, which is exactly what `bun run check` uses to resolve
 * `biome`, and an unresolvable node is a fail-closed condition, never a bun fallback.
 */
function runner(): string | null {
  if (!/(^|[\\/])bun(\.exe)?$/i.test(process.execPath)) return process.execPath;
  const found = spawnSync("bash", ["-lc", "command -v node"], { encoding: "utf8" });
  const line = (found.stdout ?? "").trim().split("\n")[0] ?? "";
  return found.status === 0 && existsSync(line) ? line : null;
}

/**
 * Run biome over `files` and parse its answer. Every way a run can fail to produce a
 * verdict is reported through `unavailable`, never as an empty finding list: a missing
 * binary, a non-zero exit whose output is not a diagnostics report (a bad config, a
 * CLI misuse), unparsable JSON, a summary without its counts. Exit 0 with no findings
 * is the ONLY shape that means clean.
 *
 * `argvFor` is a test seam, not an operator knob: it replaces `biomeArgv` for one
 * call so a row can replay a historical invocation (the #3022 pre-fix argv, with
 * the vcs overrides stripped) through this same parsing and these same fail-closed
 * arms. The production callers pass nothing and get the shipped argv.
 */
export function runBiome(
  cwd: string,
  files: string[],
  argvFor: (paths: string[]) => string[] = biomeArgv,
): GateRun {
  const empty: GateRun = { files: 0, findings: [], unavailable: null, raw: "" };
  if (files.length === 0) {
    return { ...empty, unavailable: "the gate's file list is empty — nothing was measured" };
  }
  if (!existsSync(path.join(cwd, BIOME_BIN))) {
    return {
      ...empty,
      unavailable: `the pinned biome is missing at ${BIOME_BIN} — an uninstalled devDependency is not a clean tree`,
    };
  }
  const argv = argvFor(files.map((f) => path.resolve(cwd, f)));
  if (files.some((f) => !existsSync(path.resolve(cwd, f)))) {
    return {
      ...empty,
      unavailable:
        "a named file does not exist — biome checks a missing path silently, so a stale list is no verdict",
    };
  }
  const runner_ = runner();
  if (runner_ === null) {
    return {
      ...empty,
      unavailable: "no node interpreter resolves on this host to run the pinned biome",
    };
  }
  // Biome resolves a relative argument against its own working directory, so the
  // absolute file is what is passed and the cwd is only where the process runs — the
  // package directory that carries the pinned binary. biome takes its configuration
  // from each file's own ancestors, so a fixture tree is judged by the `biome.json`
  // copied next to it; `--config-path` would disable that resolution entirely.
  const biome = biomeRoot();
  const res = spawnSync(runner_, [biome, ...argv.slice(1)], {
    cwd: path.dirname(biome),
    encoding: "utf8",
    maxBuffer: 64 << 20,
  });
  if (res.error) {
    return { ...empty, unavailable: `biome could not be run: ${res.error.message}` };
  }
  const raw = res.stdout ?? "";
  const parsed = parseReport(raw);
  if (parsed === null) {
    return {
      ...empty,
      raw: firstLines(raw, res.stderr),
      unavailable: `biome exited ${String(res.status)} without a parsable diagnostics report`,
    };
  }
  // A run that processed NO file is never a verdict — checked before the finding
  // logic and for every tree, including the checkout the module lives in. The count
  // is structural (`summary.changed + summary.unchanged`, which `parseReport` already
  // computes), never a match on biome's "No files were processed" wording; that
  // wording is shown to the reader through `raw` when it appears.
  if (parsed.files === 0) {
    return {
      ...empty,
      raw: firstLines(raw, res.stderr),
      unavailable: `biome exited ${String(res.status)} but no files were processed — a vcs-ignored or stale path list measures nothing and is never a clean tree`,
    };
  }
  // Exit 0 IS the clean verdict and needs no count check; any other status must be
  // explained by real findings, or the run produced no verdict at all.
  if (res.status !== 0 && parsed.summaryErrors === 0 && parsed.diagnostics.length === 0) {
    return {
      ...empty,
      raw: firstLines(raw, res.stderr),
      unavailable: `biome exited ${String(res.status)} with no findings to explain it`,
    };
  }
  return { files: parsed.files, findings: parsed.diagnostics, unavailable: null, raw: "" };
}

/** What a parsable biome `--reporter=json` answer holds. */
function parseReport(stdout: string): {
  files: number;
  diagnostics: Finding[];
  summaryErrors: number;
} | null {
  let doc: unknown;
  try {
    doc = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (typeof doc !== "object" || doc === null) return null;
  const summary = (doc as { summary?: unknown }).summary;
  const diags = (doc as { diagnostics?: unknown }).diagnostics;
  if (typeof summary !== "object" || summary === null) return null;
  if (!Array.isArray(diags)) return null;
  const s = summary as { errors?: unknown; changed?: unknown; unchanged?: unknown };
  if (
    typeof s.errors !== "number" ||
    typeof s.changed !== "number" ||
    typeof s.unchanged !== "number"
  )
    return null;
  const findings: Finding[] = [];
  for (const d of diags) {
    const f = toFinding(d);
    if (f !== null) findings.push(f);
  }
  return { files: s.changed + s.unchanged, diagnostics: findings, summaryErrors: s.errors };
}

/** One JSON diagnostic, or null when its shape is not the documented one. */
function toFinding(d: unknown): Finding | null {
  if (typeof d !== "object" || d === null) return null;
  const category = (d as { category?: unknown }).category;
  const location = (d as { location?: unknown }).location;
  if (typeof category !== "string" || typeof location !== "object" || location === null) {
    return null;
  }
  const file = (location as { path?: { file?: unknown } }).path?.file;
  const span = (location as { span?: unknown }).span;
  if (typeof file !== "string" || !Array.isArray(span) || typeof span[0] !== "number") {
    return null;
  }
  // The span is a byte offset into the source; the position is what a reader checks,
  // so it is recomputed from the source biome carried with the diagnostic.
  const code = (location as { sourceCode?: unknown }).sourceCode;
  const { line, column } = position(typeof code === "string" ? code : "", span[0]);
  return { file, line, column, rule: category };
}

/** Line and column (both 1-based) of a byte offset in UTF-16 units. */
function position(sourceCode: string, offset: number): { line: number; column: number } {
  const clamped = Math.max(0, Math.min(offset, sourceCode.length));
  const before = sourceCode.slice(0, clamped);
  const lines = before.split("\n");
  return { line: lines.length, column: (lines[lines.length - 1] ?? "").length + 1 };
}

/** The first lines of stdout, and stderr, for a failing run's message. */
function firstLines(stdout: string, stderr: string | null): string {
  const out = stdout.trim().split("\n").slice(0, 3).join(" | ");
  const err = (stderr ?? "").trim().split("\n").slice(0, 3).join(" | ");
  return [out, err]
    .filter((s) => s !== "")
    .join(" // ")
    .slice(0, 400);
}

/** The findings that belong to the rules this gate owns (a parse can carry others). */
export function ownedFindings(run: GateRun): Finding[] {
  return run.findings.filter((f) =>
    UNUSED_RULES.some((rule) => f.rule === `lint/correctness/${rule}`),
  );
}

/** One set's share of a run's measured files and owned findings. */
export function setCounts(
  files: GateFile[],
  run: GateRun,
  set: string,
): { files: number; findings: number } {
  const owned = new Set(files.filter((f) => f.set === set).map((f) => path.resolve(f.full)));
  const findings = ownedFindings(run).filter((d) => owned.has(path.resolve(d.file)));
  return { files: owned.size, findings: findings.length };
}

/**
 * The scope line the gate prints on every run — the size gate's `leanSummaryLine`
 * for the same purpose: a silently narrowed scope (a dropped headless file, a
 * changed predicate) is visible in the log instead of reading as a clean tree.
 */
export function unusedCodeSummaryLine(files: GateFile[], run: GateRun): string {
  const perSet = GATE_SETS.map((set) => {
    const c = setCounts(files, run, set);
    return `${c.files} files / ${c.findings} findings in ${set}`;
  });
  const total = ownedFindings(run).length;
  return `${perSet.join(" + ")} — ${total} unused-code findings across ${files.length} files, measured by ${BIOME_BIN}`;
}

/**
 * The finding a run must read as, or the failure to report. `null` means the tree is
 * clean and the run was real; every non-null string is a gate failure with its own
 * words, including "a set measured zero files" — a set that matches nothing is a
 * broken gate, not a green one.
 */
export function checkGateRun(files: GateFile[], run: GateRun): string | null {
  if (run.unavailable !== null) return `lean unused-code gate could not run: ${run.unavailable}`;
  if (run.files === 0) {
    return "lean unused-code gate: biome checked 0 files — an empty measurement is a gate failure, not a clean tree";
  }
  const empty = GATE_SETS.filter((set) => setCounts(files, run, set).files === 0);
  if (empty.length > 0) {
    return `lean unused-code gate: ${empty.join(" and ")} matched no file — a set that stopped matching is a broken scope, not a clean tree`;
  }
  const findings = ownedFindings(run);
  if (findings.length === 0) return null;
  const listed = findings
    .slice(0, 10)
    .map((f) => `${path.basename(f.file)}:${String(f.line)}:${String(f.column)} ${f.rule}`)
    .join(", ");
  return `lean unused-code gate: ${String(findings.length)} unused-code finding(s) — ${listed}${findings.length > 10 ? ", …" : ""} (delete them; the fix is deletion, never an underscore or a suppression)`;
}
