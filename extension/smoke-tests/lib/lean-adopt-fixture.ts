/**
 * lib/lean-adopt-fixture — the shared rig every `--adopt` verb row drives: a real scratch repo
 * whose worktree holds real commits on the run's branch, the recording fake forge, and the verb
 * driven in process through `runWorkLeanVerb` with production imports everywhere else.
 *
 * The shape is `lib/lean-unprepared-rig.ts`'s, kept separate on purpose: that rig arms a stub
 * model and a caller-verify contract, and an adoption run is the run that needs neither — its
 * head already exists, and the rows here are about what the engine does (and must never do) with
 * it. The fake `pi` answers every seat with a clean RPC line and writes NOTHING: a run that
 * believed it was building would show its work as an empty fold, and the rows read the adopted
 * commits off the disk, not off a reply.
 */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runWorkLeanVerb } from "../../src/headless/work-lean.ts";
import { leanStateFile, loadRun } from "../../src/lean/state.ts";
import type { LeanRun } from "../../src/lean/state.ts";
import { _resetPiVersionProbe } from "../../src/pi-version-probe.ts";
import { gitTestEnv } from "./git-test-env.ts";
import { e2eAgentEndLine } from "./lean-direct-e2e-seats.ts";
import { writeFakeForge } from "./lean-land-fake-forge.ts";

export interface AdoptDrive {
  code: number;
  doc: Record<string, unknown>;
  issue: Record<string, unknown>;
  run: LeanRun | undefined;
  walk: string;
  stderr: string;
  said: string;
}

export interface AdoptRig {
  repoRoot: string;
  baseSha: string;
  /** The adopted commits, in order, oldest first. */
  commits: string[];
  adoptedHead: string;
  /** `.worktrees/lean-<issue>` — the tree the run owns. */
  wt: string;
  forge: ReturnType<typeof writeFakeForge>;
  /** The stub `pi` every seat answers from; its directory is first on the run's PATH. */
  piStub: string;
  verb: (argv: string[], env?: Record<string, string | undefined>) => Promise<AdoptDrive>;
  /** `git rev-parse HEAD` in the run's worktree, `""` when no tree is there. */
  wtHead: () => string;
  wtStatus: () => string;
  /** `git log --format=%H <rev>` — the commits a rev holds. */
  revList: (rev: string) => string[];
  /** Every `git` the run ran, argv form (the recording wrapper counts and keeps argv, never shells). */
  gitCalls: () => string[][];
  prompts: () => string[];
  dispose: () => void;
}

/** The SPEC body the fake forge answers the issue with: one `test` criterion. */
export const ADOPT_SPEC_BODY = `\`\`\`pi-spec v1\n${JSON.stringify(
  {
    problem: "The retry helper gives up on the first transient failure.",
    size: "S",
    criteria: [{ id: "AC1", text: "retries a transient failure twice", verify: "test" }],
  },
  null,
  2,
)}\n\`\`\``;

function runGit(dir: string, args: string[]): string {
  const r = spawnSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...gitTestEnv(),
      GIT_AUTHOR_NAME: "adopt",
      GIT_AUTHOR_EMAIL: "adopt@invalid",
      GIT_COMMITTER_NAME: "adopt",
      GIT_COMMITTER_EMAIL: "adopt@invalid",
    },
  });
  if (r.status !== 0)
    throw new Error(`git ${args.join(" ")} failed in ${dir}: ${(r.stderr ?? "").trim()}`);
  return (r.stdout ?? "").trim();
}

/**
 * One adoption fixture.
 *
 * `commits` are written to the worktree's branch on top of the base, oldest first; `dirty` names
 * a file left uncommitted in the tree (AC4's dirty refusal stages one). The origin is a real bare
 * repo so `ls-remote` and the push answer with real bytes, and the fake forge records the PR
 * calls the same way `test-lean-land.ts`'s does.
 */
export async function adoptRig(opts: {
  issue?: number;
  commits?: string[];
  dirty?: string;
  gateFile?: boolean;
  body?: string;
  /** Committed at the BASE: the project's `.pi/work.json` (the plain rig commits the bare
   *  `{version: 1}`, which every start without `--adopt` refuses as a setup fault). */
  workJson?: string;
  /** Extra `path → contents` committed at the BASE beside the config — the rows whose gate must
   *  execute something keep their suite's bytes in the base, where the gate's legs run them. */
  baseFiles?: Record<string, string>;
  /** The forge's `issue view` answers this instead of the spec body — a broken read, so a row can
   *  drive the shape of an issue the run cannot read (the fake forge's own unknown-command refusal
   *  is the shape a forge failure reaches the run as). */
  issueFails?: boolean;
  /** The adopted commit is a MERGE a host made for a conflicted pull request: first parent the pull
   *  request's old head, second parent the base's newer tip. Origin's branch already holds the
   *  merge and its pull request is already open, ready for review. */
  mergedOpenPr?: boolean;
}): Promise<AdoptRig> {
  const issue = opts.issue ?? 7;
  const root = mkdtempSync(path.join(tmpdir(), "lean-adopt-rig-"));
  const repoRoot = path.join(root, "repo");
  const origin = path.join(root, ".origin.git");
  mkdirSync(repoRoot, { recursive: true });
  runGit(repoRoot, ["init", "-q", "-b", "main"]);
  mkdirSync(path.join(repoRoot, ".pi"), { recursive: true });
  writeFileSync(
    path.join(repoRoot, ".pi", "work.json"),
    opts.workJson ?? JSON.stringify({ version: 1 }),
  );
  for (const [rel, text] of Object.entries(opts.baseFiles ?? {})) {
    const target = path.join(repoRoot, rel);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  writeFileSync(path.join(repoRoot, "a.ts"), "export const a = 1;\n");
  runGit(repoRoot, ["add", "-A"]);
  runGit(repoRoot, ["commit", "-q", "-m", "base"]);
  let baseSha = runGit(repoRoot, ["rev-parse", "HEAD"]);
  runGit(repoRoot, ["init", "-q", "--bare", origin]);
  runGit(repoRoot, ["remote", "add", "origin", origin]);
  runGit(repoRoot, ["push", "-q", "origin", "main"]);
  runGit(repoRoot, ["remote", "set-head", "origin", "main"]);

  const branch = `lean/issue-${String(issue)}`;
  runGit(repoRoot, ["switch", "-qc", branch]);
  const commits: string[] = [];
  for (const [i, name] of (opts.commits ?? ["src/retry.ts"]).entries()) {
    const rel = opts.gateFile === true && i === 0 ? ".github/workflows/ci.yml" : name;
    const target = path.join(repoRoot, rel);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, `export const adopted${String(i)} = ${String(i)};\n`);
    runGit(repoRoot, ["add", "-A"]);
    runGit(repoRoot, ["commit", "-q", "-m", `adopted work ${String(i)}`]);
    commits.push(runGit(repoRoot, ["rev-parse", "HEAD"]));
  }
  if (opts.mergedOpenPr === true) {
    runGit(repoRoot, ["switch", "-q", "main"]);
    writeFileSync(path.join(repoRoot, "b.ts"), "export const b = 1;\n");
    runGit(repoRoot, ["add", "-A"]);
    runGit(repoRoot, ["commit", "-q", "-m", "the base moves on"]);
    baseSha = runGit(repoRoot, ["rev-parse", "HEAD"]);
    runGit(repoRoot, ["push", "-q", "origin", "main"]);
    runGit(repoRoot, ["switch", "-q", branch]);
    runGit(repoRoot, ["merge", "-q", "--no-ff", "-m", "merge the base", "main"]);
    commits.push(runGit(repoRoot, ["rev-parse", "HEAD"]));
    runGit(repoRoot, ["push", "-q", "origin", branch]);
  }
  const adoptedHead = commits.at(-1) ?? baseSha;
  runGit(repoRoot, ["switch", "-q", "main"]);

  // The run's worktree, parked on the branch at the adopted head — what the stop teardown leaves
  // when it keeps the tree.
  const wt = path.join(repoRoot, ".worktrees", `lean-${String(issue)}`);
  runGit(repoRoot, ["worktree", "add", "-q", "--detach", wt, adoptedHead]);
  runGit(wt, ["branch", "-f", branch, adoptedHead]);
  runGit(wt, ["symbolic-ref", "HEAD", `refs/heads/${branch}`]);
  if (opts.dirty !== undefined) {
    writeFileSync(path.join(wt, opts.dirty), "uncommitted\n");
  }

  const bin = mkdtempSync(path.join(root, "bin-"));
  const forge = writeFakeForge(bin, {
    origin,
    branch,
    issueBody: opts.body ?? ADOPT_SPEC_BODY,
    prBody: `Closes #${String(issue)}`,
  });
  if (opts.issueFails === true) forge.patch({ issueBody: "__issueFails" });
  if (opts.mergedOpenPr === true) forge.patch({ opened: true });
  // A stub `pi` that answers every seat with the proof review's clean reply and writes nothing: the
  // reviewer is the one seat an adoption run buys, and any prompt reaching this stub is visible in
  // `prompts()`.
  const pi = path.join(bin, "pi-stub");
  writeFileSync(
    pi,
    [
      "#!/bin/sh",
      'if [ "$1" = "--version" ]; then echo 0.0.0; exit 0; fi',
      "IFS= read -r KICKOFF",
      'printf "%s\\n" "$KICKOFF" >> "$ADOPT_BIN/prompts"',
      `printf '%s\\n' '${e2eAgentEndLine("REVIEW: DONE")}'`,
      "while IFS= read -r LINE; do :; done",
      "",
    ].join("\n"),
  );
  chmodSync(pi, 0o755);

  const gitLog: string[][] = [];
  const base: Record<string, string | undefined> = {
    ...gitTestEnv(),
    PATH: `${bin}:${process.env.PATH ?? ""}`,
    PI_ENSEMBLE_LEAN_RUN: undefined,
    PI_ENSEMBLE_ROLE: undefined,
    PI_ENSEMBLE_SUBAGENT_MODE: undefined,
    PI_ENSEMBLE_FORGE: "github",
    PI_ENSEMBLE_PI_BIN: pi,
    ADOPT_BIN: bin,
    PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1",
    PI_ENSEMBLE_QUIET_STATUS: "1",
    PI_ENSEMBLE_HANDOFF_CHANNEL: "host",
    PI_ENSEMBLE_LEAN_DIRECT_FIRST: undefined,
    PI_ENSEMBLE_LEAN_SPEC_INTAKE: undefined,
  };
  const lines = (file: string): string[] =>
    existsSync(path.join(bin, file))
      ? readFileSync(path.join(bin, file), "utf8")
          .split("\n")
          .filter((l) => l !== "")
      : [];
  return {
    repoRoot,
    baseSha,
    commits,
    adoptedHead,
    wt,
    piStub: pi,
    forge,
    wtHead: () => {
      try {
        return runGit(wt, ["rev-parse", "HEAD"]);
      } catch {
        return "";
      }
    },
    wtStatus: () => {
      try {
        return runGit(wt, ["status", "--porcelain", "--untracked-files=all"]);
      } catch {
        return "<unreadable>";
      }
    },
    revList: (rev: string) => {
      try {
        return runGit(repoRoot, ["rev-list", rev])
          .split("\n")
          .filter((l) => l !== "");
      } catch {
        return [];
      }
    },
    gitCalls: () => gitLog,
    prompts: () => lines("prompts"),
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
      // The binary resolution every child spawn makes is cached per process, so an earlier rig's
      // stub, deleted with it, would be the one this rig's child ran.
      _resetPiVersionProbe();
      set(env);
      try {
        const ctx = {
          repoRoot,
          host: { sendUserMessage: (t: string) => void said.push(t) },
        } as never;
        const out = await runWorkLeanVerb(argv, ctx);
        // The record of the issue THIS call ran, read from the argv the verb was given — not the
        // rig's first call's issue: a row that drives a second issue in the same rig reads that
        // issue's own log back, and a row that reads one issue's record would replay another's.
        const called = Number.parseInt(argv[0] ?? "", 10);
        const recordIssue = Number.isInteger(called) && called > 0 ? called : issue;
        const run = (
          existsSync(leanStateFile(repoRoot, recordIssue))
            ? loadRun(repoRoot, recordIssue)
            : undefined
        ) as LeanRun | undefined;
        return {
          code: out.exitCode,
          doc: out.doc,
          issue: ((out.doc.issues as unknown[] | undefined)?.[0] ?? {}) as Record<string, unknown>,
          run,
          walk: (run?.steps ?? []).map((s) => `${s.state}:${s.outcome?.kind ?? "?"}`).join(" "),
          stderr,
          said: said.join("\n"),
        };
      } finally {
        process.stderr.write = write;
        set(before);
      }
    },
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}
