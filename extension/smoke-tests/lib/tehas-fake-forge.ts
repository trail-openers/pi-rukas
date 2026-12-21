/**
 * lib/tehas-fake-forge — the replay fake for the tehas forge backend.
 *
 * The tehas native face is one executable: `tehas-forge <noun> <verb> …
 * --json --forge 1`, answered by exactly one JSON envelope on stdout with the
 * exit code as its summary. Two tiers of the conformance suite need it two
 * ways:
 *
 * - `mkTehasExec` is the in-process transport fake — the mapping tier drives
 *   the adapter over recorded rows without a child, and rows can carry the
 *   exit-code/stdout/stderr shape `execp` rejects with, so the failure
 *   mapping is exercised on the same bytes the real transport delivers.
 * - `mkTehasFake` installs a real `tehas-forge` on PATH — a `#!/bin/sh` shim
 *   exec'ing bun on `tehas-fake-forge-cli.ts` (the lean-fake-forge pattern),
 *   so the argv-fidelity tier leaves the production transport (`execp`'s
 *   argv form, never a shell) untouched and asserts the recorded argv tokens
 *   the CLI actually received.
 *
 * `tehasOkText` / `tehasFailText` mint the envelope bytes so a row states its
 * answer without hand-writing the contract fields. Nothing here asserts.
 */
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ForgeExecFn } from "../../src/forge-types.ts";

/** One recorded call: the `<noun> <verb>` key, optional distinguishing flags, the reply. */
export interface TehasReplayRow {
  /** The call's leading argv words: `"<noun> <verb>"`, plus a positional when one identifies the call. */
  key: string;
  /** Every one must appear in argv for this row to match; the most specific row wins. */
  flags?: string[];
  /** The exact bytes the CLI prints on stdout — usually a `tehasOkText`/`tehasFailText` envelope. */
  stdout: string;
  /** The exact bytes the CLI prints on stderr — a failing row's one line. */
  stderr?: string;
  /** The summary exit code the row names (default 0). */
  exit?: number;
}

export interface TehasFake {
  dir: string;
  /** Env for `withEnv` (or a `spawn` env): PATH first on the shim dir, live spawns off. */
  env: Record<string, string | undefined>;
  /** Every call the CLI received, in order: the argv array, plus the body-file bytes it carried. */
  calls(): { argv: string[]; bodyFile?: string }[];
  setRows(rows: TehasReplayRow[]): void;
  cleanup: () => void;
}

/**
 * Install the `tehas-forge` shim and its replay file. The shim execs bun on
 * the cli script — the sanctioned fake-CLI form (lib/lean-fake-forge.ts):
 * PATH resolves the binary, `execp`'s argv form reaches it unmodified, and
 * no test ever needs a shell.
 */
export function mkTehasFake(rows: TehasReplayRow[]): TehasFake {
  const dir = mkdtempSync(path.join(tmpdir(), "tehas-fake-forge-"));
  const replay = path.join(dir, "replay.json");
  const calls = path.join(dir, "calls.jsonl");
  const cli = path.join(import.meta.dirname, "tehas-fake-forge-cli.ts");
  writeFileSync(replay, JSON.stringify(rows));
  writeFileSync(calls, "");
  const at = path.join(dir, "tehas-forge");
  writeFileSync(
    at,
    `#!/bin/sh
TEHAS_REPLAY='${replay}' TEHAS_CALLS='${calls}' exec '${process.execPath}' '${cli}' "$@"
`,
  );
  chmodSync(at, 0o755);
  return {
    dir,
    env: {
      PATH: `${dir}:${process.env.PATH ?? ""}`,
      // Never the operator's own override: the backend under test is named by
      // the detection the test hands the adapter, not by the ambient env.
      PI_ENSEMBLE_FORGE: undefined,
      PI_ENSEMBLE_FORBID_LIVE_SPAWN: "1",
    },
    calls: () =>
      readFileSync(calls, "utf8")
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => JSON.parse(line) as { argv: string[]; bodyFile?: string }),
    setRows: (next) => writeFileSync(replay, JSON.stringify(next)),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** One ok envelope, contract fields pinned: this backend speaks major 1. */
export function tehasOkText(
  data: unknown,
  extra?: { more?: boolean; method?: string; forge?: string },
): string {
  return JSON.stringify({
    forge: extra?.forge ?? "1.0",
    port: "code-host",
    method: extra?.method ?? "replay",
    project: "acme/widget",
    ok: true,
    data,
    ...(extra?.more === undefined ? {} : { more: extra.more }),
  });
}

/** One failure envelope — the CLI prints exactly one on stdout on failure too. */
export function tehasFailText(
  kind: string,
  detail?: string,
  message?: string,
  forge?: string,
): string {
  return JSON.stringify({
    forge: forge ?? "1.0",
    port: "code-host",
    method: "replay",
    project: "acme/widget",
    ok: false,
    data: null,
    error: {
      kind,
      ...(detail === undefined ? {} : { detail }),
      ...(message === undefined ? {} : { message }),
    },
  });
}

/** One `mkTehasExec` row: stdout on success; `code` makes it the rejection `execp` would raise. */
export interface TehasExecRow {
  stdout?: string;
  stderr?: string;
  /** The summary exit code; a non-zero code rejects, carrying stdout/stderr/code like execFile. */
  code?: number;
}

/**
 * The in-process transport fake. Keyed on `cmd` + argv joined (an argv exec's
 * `cmd` is the bare executable, so keying on that alone would collide across
 * every call — the same keying rule `mkExec` follows). `calls` records the
 * whole key per call and `argvs` the argv array, so a test pins the exact
 * tokens; a row with a non-zero `code` rejects with the properties node's
 * execFile puts on its Error, which is what `tehasFailure` reads. An
 * unmatched command throws: an absent row stays distinguishable from every
 * parsed answer (silence is never a pass).
 */
export function mkTehasExec(rows: Record<string, TehasExecRow>): {
  fn: ForgeExecFn;
  calls: string[];
  argvs: string[][];
} {
  const calls: string[] = [];
  const argvs: string[][] = [];
  const fn: ForgeExecFn = async (cmd, opts) => {
    const argv = opts?.argv ?? [];
    const key = [cmd, ...argv].join(" ");
    calls.push(key);
    argvs.push(argv);
    for (const [k, v] of Object.entries(rows)) {
      if (!key.includes(k)) continue;
      if (v.code !== undefined && v.code !== 0) {
        throw Object.assign(new Error(`Command failed: ${cmd} (${v.code})`), {
          code: v.code,
          stdout: v.stdout ?? "",
          stderr: v.stderr ?? "",
        });
      }
      return { stdout: v.stdout ?? "", stderr: v.stderr };
    }
    throw new Error(`tehas-fake-forge: no recorded row for ${key}`);
  };
  return { fn, calls, argvs };
}
