/**
 * lib/lean-unprepared-rig — `work-lean` run in process, from the verb to its end, in a repository with no
 * verify settings (#2676).
 *
 * The verb, the engine and every handler are production ones. Origin is a real bare repository, the forge
 * is the pair of fake clients in `lean-land-fake-forge.ts`, and the model is a stub `pi` that edits one
 * source file as the direct seat and answers a clean proof review as any other. Every project command a
 * runner could be started by is a stub that leaves a mark, so "no project test command ran" is read off
 * the disk. No CLI process is started.
 */
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { mock } from "bun:test";
import { runWorkLeanVerb } from "../../src/headless/work-lean.ts";
import * as realCiDeps from "../../src/lean/ci-deps.ts";
import { renderPiSpec } from "../../src/lean/spec.ts";
import { type LeanRun, leanStateFile, loadRun } from "../../src/lean/state.ts";
import { put } from "./lean-build-fixture.ts";
import { e2eAgentEndLine } from "./lean-direct-e2e-seats.ts";
import { writeFakeForge } from "./lean-land-fake-forge.ts";
import { git, gitEnv, makeRepo } from "./lean-review-fixtures.ts";

// The wait for a PR's checks moves this clock and sleeps no real time.
const { ciDeps } = { ...realCiDeps };
let slept = 0;
mock.module("../../src/lean/ci-deps.ts", () => ({
  ...realCiDeps,
  ciDeps: () => ({
    ...ciDeps(),
    now: () => Date.now() + slept,
    sleep: async (ms: number) => void (slept += ms),
  }),
}));

export const ISSUE = 7;
export const BRANCH = `lean/issue-${String(ISSUE)}`;
/** The programs a project's own test command could start. */
const RUNNERS = ["pytest", "npm", "pnpm", "yarn", "go", "cargo", "make"];
const DIRS: string[] = [];

const SPEC = renderPiSpec({
  problem: "the work",
  size: "S",
  criteria: [{ id: "AC1", text: "it works", verify: "test" }],
} as Parameters<typeof renderPiSpec>[0]);

export interface Drive {
  code: number;
  doc: Record<string, unknown>;
  issue: Record<string, unknown>;
  run: LeanRun;
  walk: string;
  /** What the process wrote to stderr, and what it told its host. */
  stderr: string;
  said: string;
}

export interface UnpreparedRig {
  repoRoot: string;
  baseSha: string;
  forge: ReturnType<typeof writeFakeForge>;
  verb: (argv: string[], env?: Record<string, string | undefined>) => Promise<Drive>;
  /** Project programs that were started. */
  ranProject: () => string[];
  /** The kickoff prompts of every child, in order. */
  prompts: () => string[];
  /** Every child's directory and its `PYTHONPATH`, in order. */
  imports: () => string[];
  /** Every merge judge's arguments. */
  judges: () => string[];
  status: () => string;
}

/** `files` are committed at the base; `edits` is the direct seat's change to `a.ts`, `false` for none. */
export async function unpreparedRig(opts: {
  forge?: "github" | "gitlab";
  files?: Record<string, string>;
  body?: string;
  edits?: boolean;
  /** Files the direct seat writes beside its edit. */
  also?: Record<string, string>;
  /** The proof reviewer's one HIGH finding: the check file it writes, its text and its command. */
  finding?: { check: string; text: string; command: string; claim?: string; severity?: string };
  /** A `pytest` that answers, in place of the stub that only leaves a mark. */
  pytest?: string;
  /** The contract the derive child answers a run started with `--spec-intake derive`. */
  derived?: string;
  /** What every merge judge answers of it. */
  judge?: string;
}): Promise<UnpreparedRig> {
  const { repoRoot, origin } = makeRepo();
  for (const [file, text] of Object.entries(opts.files ?? {})) put(repoRoot, file, text);
  git(repoRoot, "add", "-A", "-f");
  git(repoRoot, "commit", "-q", "--allow-empty", "-m", "chore: the project");
  git(repoRoot, "push", "-q", "origin", "main");
  const baseSha = git(repoRoot, "rev-parse", "HEAD");
  const bin = mkdtempSync(path.join(tmpdir(), "lean-unprepared-"));
  DIRS.push(bin);
  const forge = writeFakeForge(bin, { origin, branch: BRANCH, issueBody: opts.body ?? SPEC });
  for (const name of RUNNERS) {
    writeFileSync(path.join(bin, name), `#!/bin/sh\necho ${name} "$@" >> ${bin}/ran-project\n`);
    chmodSync(path.join(bin, name), 0o755);
  }
  if (opts.pytest !== undefined) writeFileSync(path.join(bin, "pytest"), opts.pytest);
  // The resolver keeps the first `pi` it found, so every rig's stub is the same script and reads RIG_DIR.
  if (opts.edits === false) writeFileSync(path.join(bin, "no-edits"), "");
  const { check = "", text = "", command = "", claim = "it broke", severity = "HIGH" } = opts.finding ?? {};
  put(bin, "also/.keep", "");
  rmSync(path.join(bin, "also/.keep"));
  for (const [file, more] of Object.entries(opts.also ?? {})) put(path.join(bin, "also"), file, more);
  writeFileSync(path.join(bin, "check"), text);
  const said =
    opts.finding === undefined ? "" : `FINDING: ${severity} | ${check} | ${command} | ${claim}\n`;
  writeFileSync(path.join(bin, "reply"), `${e2eAgentEndLine(`${said}REVIEW: DONE`)}\n`);
  writeFileSync(path.join(bin, "judge"), `${e2eAgentEndLine(opts.judge ?? "DECISION: MERGE")}\n`);
  writeFileSync(path.join(bin, "derived"), `${e2eAgentEndLine(opts.derived ?? "")}\n`);
  const pi = path.join(bin, "pi-stub");
  writeFileSync(
    pi,
    [
      "#!/bin/sh",
      'if [ "$1" = "--version" ]; then echo 0.0.0; exit 0; fi',
      "IFS= read -r KICKOFF",
      'printf "%s\\n" "$KICKOFF" >> "$RIG_DIR/prompts"',
      'printf "%s\\n" "$PWD ${PYTHONPATH-unset}" >> "$RIG_DIR/imports"',
      'if printf "%s" "$KICKOFF" | grep -qF -e "You implement this issue on your own" -e "You take over and finish it"; then',
      '[ -e "$RIG_DIR/no-edits" ] || printf "export const a = 2;\\n" > "$PWD/a.ts"; cp -R "$RIG_DIR/also/." "$PWD"',
      `printf '%s\\n' '${e2eAgentEndLine("done")}'`,
      'elif printf "%s" "$KICKOFF" | grep -qF "a reviewer raised one objection"; then',
      'printf "%s\\n" "$*" >> "$RIG_DIR/judges"',
      'cat "$RIG_DIR/judge"',
      'elif [ "$PI_ENSEMBLE_ROLE" = "explore" ]; then',
      'cat "$RIG_DIR/derived"',
      "else",
      // The file a finding's check names: a reviewer's own, untracked.
      '[ ! -s "$RIG_DIR/check" ] || cat "$RIG_DIR/check" > "$PWD/$RIG_CHECK"',
      'cat "$RIG_DIR/reply"',
      "fi",
      "while IFS= read -r LINE; do :; done",
      "",
    ].join("\n"),
  );
  chmodSync(pi, 0o755);
  const lines = (file: string): string[] =>
    existsSync(path.join(bin, file))
      ? readFileSync(path.join(bin, file), "utf8")
          .split("\n")
          .filter((l) => l !== "")
      : [];
  const base: Record<string, string | undefined> = {
    ...gitEnv(),
    PATH: `${bin}:${process.env.PATH ?? ""}`,
    // The caller-verify and `--merge` options belong to whoever STARTS the process, and the verb refuses
    // them for a process that carries a run's marks (`lean-caller-merge.ts`: `PI_ENSEMBLE_LEAN_RUN`, a
    // child role, or subagent mode). This rig drives the verb AS the host that starts the run, so those
    // marks come from this fixture and never from the session that happens to run the suite — otherwise
    // every caller-flag argv is refused with exit 40 on an agent host and green on a plain one.
    PI_ENSEMBLE_LEAN_RUN: undefined,
    PI_ENSEMBLE_ROLE: undefined,
    PI_ENSEMBLE_SUBAGENT_MODE: undefined,
    PI_ENSEMBLE_FORGE: opts.forge ?? "github",
    PI_ENSEMBLE_PI_BIN: pi,
    RIG_DIR: bin,
    RIG_CHECK: check,
    PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1",
    PI_ENSEMBLE_QUIET_STATUS: "1",
    PI_ENSEMBLE_HANDOFF_CHANNEL: undefined,
    PI_ENSEMBLE_LEAN_DIRECT_FIRST: undefined,
    PI_ENSEMBLE_LEAN_SPEC_INTAKE: undefined,
  };
  return {
    repoRoot,
    baseSha,
    forge,
    ranProject: () => lines("ran-project"),
    prompts: () => lines("prompts"),
    imports: () => lines("imports"),
    judges: () => lines("judges"),
    status: () => git(repoRoot, "status", "--porcelain", "--untracked-files=all"),
    verb: async (argv, over = {}) => {
      const env = { ...base, ...over };
      const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
      const set = (to: Record<string, string | undefined>): void => {
        for (const [k, v] of Object.entries(to))
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
      };
      const said: string[] = [];
      let stderr = "";
      const write = process.stderr.write.bind(process.stderr);
      process.stderr.write = ((chunk: string) => {
        stderr += String(chunk);
        return true;
      }) as typeof process.stderr.write;
      set(env);
      try {
        const ctx = {
          repoRoot,
          host: { sendUserMessage: (t: string) => void said.push(t) },
        } as never;
        const out = await runWorkLeanVerb(argv, ctx);
        const run = (
          existsSync(leanStateFile(repoRoot, ISSUE)) ? loadRun(repoRoot, ISSUE) : undefined
        ) as LeanRun;
        return {
          code: out.exitCode,
          doc: out.doc,
          issue: ((out.doc.issues as unknown[] | undefined)?.[0] ?? {}) as Record<string, unknown>,
          run,
          walk: (run?.steps ?? [])
            .map((s) => `${s.state}:${s.outcome?.kind ?? "pending"}`)
            .join(" "),
          stderr,
          said: said.join("\n"),
        };
      } finally {
        process.stderr.write = write;
        set(before);
      }
    },
  };
}

export function cleanupUnprepared(): void {
  for (const dir of DIRS) rmSync(dir, { recursive: true, force: true });
}
