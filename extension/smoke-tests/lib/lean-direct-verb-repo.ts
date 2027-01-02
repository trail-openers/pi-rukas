/**
 * lib/lean-direct-verb-repo — the scratch repository the PRODUCTION verb is driven against.
 *
 * The verb row (#2676) starts a real `pi-rukas-headless work-lean <issue>` process in a scratch clone,
 * so every byte the run reads has to exist before the process starts: the base commit, its config, the
 * source file the seat implements, and an `origin` the run can actually push to.
 *
 * `origin` is a BARE repo over the `file://` protocol, not a directory path. The distinction is what
 * lets `publish` finish: git refuses to push to a path-based remote when that remote has no working tree
 * to receive it ("remote is not allowed to push into the current working tree" family), while a `file://`
 * URL is the transport git treats as a normal remote. A run that could not push could not reach
 * `review`, and `review` is what this row exists to observe.
 *
 * `verbRepo` writes the bytes into a directory the CALLER made and then runs the git setup as a
 * foreground `git` subprocess with a fully built `env` — the only way an identity reaches a git child on
 * this host (bun drops `process.env` mutations on synchronous spawns; see `lib/git-test-env.ts`). The
 * identity is therefore a REQUIRED argument rather than an ambient read: the fold's own `git commit`
 * signs with whatever the run's environment supplies, and a commit that cannot name an author fails the
 * run for a reason the row did not intend.
 *
 * Nothing here asserts, and nothing here spawns the verb — a fixture that reported a verdict would be
 * judging someone else's run.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderPiSpec } from "../../src/lean/spec.ts";
import { gitTestEnv } from "./git-test-env.ts";

/** The issue number the verb row drives. */
export const VERB_ISSUE = 2777;

/** The contract the stub forge answers with: one `test` criterion. */
export const VERB_SPEC_BODY = renderPiSpec({
  problem: "The retry helper gives up on the first transient failure.",
  size: "S",
  criteria: [{ id: "AC1", text: "retries a transient failure twice", verify: "test" }],
});

/** A string the criterion text must appear inside of in the seat's prompt. */
export const VERB_CRITERION = "retries a transient failure twice";

/** The file the seat implements: present at the base, unimplemented. */
export const VERB_SRC_REL = "src/retry.ts";
export const VERB_SRC_UNIMPLEMENTED =
  "export const retry = () => {\n  throw new Error('not-implemented');\n};\n";
export const VERB_SRC_BYTES = "export const retry = () => 1;\n";

/** The test location the scratch project's config names for the direct gate and attempts mode. */
export const VERB_TEST_DIR = "tests";
export const VERB_TEST_GLOB = "*.test.sh";

/** The project's per-file runner, quoted in the seat's brief and run by the direct gate. */
export const VERB_RUNNER = "sh {file}";

/** The git identity every commit of the scratch repo, and the fold's commit, carries. */
export interface GitIdentity {
  GIT_AUTHOR_NAME: string;
  GIT_AUTHOR_EMAIL: string;
  GIT_COMMITTER_NAME: string;
  GIT_COMMITTER_EMAIL: string;
}

/** The identity the verb row threads to its child; named here so the row quotes one source. */
export const VERB_IDENTITY: GitIdentity = {
  GIT_AUTHOR_NAME: "lean-direct-verb",
  GIT_AUTHOR_EMAIL: "lean-direct-verb@invalid",
  GIT_COMMITTER_NAME: "lean-direct-verb",
  GIT_COMMITTER_EMAIL: "lean-direct-verb@invalid",
};

/** The env every fixture git runs under: the isolated host view plus the required identity. */
export function verbGitEnv(identity: GitIdentity): Record<string, string> {
  return { ...gitTestEnv(), ...identity };
}

/** One foreground `git`, with its env built rather than inherited. Throws on a non-zero exit. */
function git(dir: string, env: Record<string, string>, args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env });
  if (r.status !== 0)
    throw new Error(
      `git ${args.join(" ")} failed in ${dir}: ${
        (r.stderr ?? "").trim() === ""
          ? `status ${String(r.status)}, signal ${String(r.signal)}, error ${String(r.error?.message ?? "none")}`
          : (r.stderr ?? "").trim()
      }`,
    );
  return (r.stdout ?? "").trim();
}

/**
 * Build the scratch repo in `dir`: one commit on `main` carrying the config and the source file, plus a
 * bare `origin` reached over `file://`, with `origin/HEAD` set.
 *
 * The config is committed AT the base because `ready` loads `.pi/work.json` at that sha; the source file
 * is committed unimplemented because the fold diffs the tree against the same commit, so the seat's
 * rewrite of a tracked path is the shape the fold is built to keep.
 */
export function verbRepo(dir: string, identity: GitIdentity): { baseSha: string } {
  const env = verbGitEnv(identity);
  mkdirSync(dir, { recursive: true });
  git(dir, env, ["init", "-q", "-b", "main"]);
  mkdirSync(join(dir, ".pi"), { recursive: true });
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(
    join(dir, ".pi", "work.json"),
    JSON.stringify({
      version: 1,
      verify: {
        fast: "true",
        full: "true",
        test: VERB_RUNNER,
        // The roster is unconditional (#2657 retired its switch), so a shell runner that writes no JUnit
        // report has to name the command that does -- exactly what the run-start rule asks for.
        roster: "sh roster.sh {report}",
        testDir: VERB_TEST_DIR,
        testGlob: VERB_TEST_GLOB,
      },
    }),
    "utf8",
  );
  writeFileSync(join(dir, "README.md"), "# verb fixture\n", "utf8");
  writeFileSync(join(dir, VERB_SRC_REL), VERB_SRC_UNIMPLEMENTED, "utf8");
  git(dir, env, ["add", "-A"]);
  git(dir, env, ["commit", "-q", "-m", "base"]);
  const baseSha = git(dir, env, ["rev-parse", "HEAD"]);
  const originDir = join(dir, ".origin.git");
  git(dir, env, ["init", "-q", "--bare", originDir]);
  git(dir, env, ["remote", "add", "origin", `file://${originDir}`]);
  git(dir, env, ["push", "-q", "origin", "main"]);
  git(dir, env, ["remote", "set-head", "origin", "main"]);
  return { baseSha };
}

/** Remove a directory tree the row built itself. */
export function removeTree(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}
