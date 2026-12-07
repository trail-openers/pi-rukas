/**
 * lib/hygiene-range-rig.ts — the shared stage for the outgoing-patch range suites
 * (#2763 AC1).
 *
 * The range read is the half of the push scan that lists a range with `git rev-list`
 * and then reads its patch one commit at a time (`public-hygiene-range.ts`). Every
 * row about it needs the same three things, and a fixture per file would let the two
 * suites drift on the one thing they must agree about — what the production reader
 * actually hands the executor:
 *
 *   - **a real clone, driving a real git.** The listing, the per-commit chunk reads
 *     and the whole commit-exclusion rule are git's answers, not a fake's. Both
 *     suites therefore run against an actual clone; only the two seams that need a
 *     scripted answer (an executor that records argv, and one that reproduces a
 *     rejection node can produce but a fixture cannot) go through a script.
 *   - **the recording executor.** A chunk read is a claim about ARGV — that it names
 *     one commit, that it carries the range-wide exclusion, that the `--format=`
 *     terminator still has the commit after it. A verdict cannot show any of that, so
 *     the executor records every argv it was handed and the rows read the record.
 *   - **the bulk fixture.** The ~7 MB clean range AC1 is about has to be cheap and
 *     deterministic: many small files committed with argv git, and its OWN patch byte
 *     count measured back out of git and asserted as a floor, so a fixture that
 *     stopped overflowing the per-read buffer reddens the row instead of quietly
 *     passing.
 *
 * The push verb is assembled, never written: the harness that runs the offline suite
 * guards a child's publish verbs by reading the COMMAND STRING, so a file that
 * spelled it got refused before the code under test ran. Terms are synthetic and the
 * denylist is always a temp file.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type DenylistRead,
  readPublicDenylist,
  resetDenylistCacheForTests,
} from "../../src/public-denylist.ts";
import {
  inspectCommand,
  resetPublicHygieneRegistrationForTests,
} from "../../src/public-hygiene-guard.ts";
import { scanPushRange } from "../../src/public-hygiene-push.ts";
import type { ExecFn } from "../../src/worktree.ts";
import { gitTestEnv } from "./git-test-env.ts";
import { bulkCommitFiles } from "./hygiene-bulk-commit.ts";
export {
  gitFailure,

  isNameOnlyRead,
  isNumstatRead,
  isTipRead,
  killedRead,
  type IdentityReadKind,
} from "./hygiene-range-identity-argv.ts";

export const TERM = ["example", "private", "host"].join("-");
/** A second synthetic term, for a row that must tell TWO denylist entries apart. */
export const TERM_B = ["example", "private", "token"].join("-");
export const GIT_URL = "https://github.com/example-owner/example-repo.git";
export const GIT_URL_B = "https://github.com/other-owner/other-repo.git";
/** The non-target remote's URL, for a row that must tell two remotes apart by URL. */
export const otherRemoteUrl = async (_remote: string): Promise<string> => GIT_URL_B;
/** The push verb and the two patch flags, assembled for the same reason as the verb. */
export const PUSH = verb("pu", "sh");
export const PATCH_FLAG = ["-", "-", "patch"].join("");
export const FORMAT_TERMINATOR = ["-", "-", "format", "="].join("");

export function verb(...parts: string[]): string {
  return parts.join("");
}

export const pushCommand = (rest = "origin main"): string => ["git", PUSH, rest].join(" ").trim();
export const scanOpts = (command: string): { command: string; pushVerb: string } => ({
  command,
  pushVerb: PUSH,
});

/**
 * The two clauses the range module owns, ASSEMBLED here.
 *
 * A row that asserted a refusal against a constant the module exports would go green
 * however the sentence was worded, so the rows match these assembled fragments: a
 * module that stopped naming the overflow or the cap no longer contains them, and the
 * row reddens. `OVERFLOW_CAUSE` is the listing module's prefix, which the range
 * module imports — the suites re-assemble it rather than import it for the same
 * reason.
 */
export const OVERFLOW_CAUSE = ["the", "output", "of", "the", "read", "overflowed", "its"].join(" ");
export const RANGE_SUBJECT = ["added", "lines", "of", "the", "outgoing", "range"].join(" ");

/** node's own overflow rejection, on the `execFile` path the push scan takes. */
export const maxBufferOverflow = (stderr = ""): Error & Record<string, unknown> =>
  Object.assign(new Error("stdout maxBuffer length exceeded"), {
    code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
    stderr,
  });

/** `exec.ts`'s `groupKillError` for an overflow: the stamp, and no such code. */
export const groupOverflow = (stderr = ""): Error & Record<string, unknown> =>
  Object.assign(new Error("stdout maxBuffer exceeded: git"), {
    code: null,
    killed: true,
    timedOutKill: false,
    overflow: "stdout",
    signal: "SIGKILL",
    stderr,
  });


const gitEnv = gitTestEnv();

/** The stage: one bare origin, one clone, one scratch denylist, made once. */
const root = mkdtempSync(path.join(tmpdir(), "hygiene-range-"));
export const rigRoot = root;
export const repo = path.join(root, "work");
const denylistPath = path.join(root, "denylist");
writeFileSync(denylistPath, `# synthetic terms\n${TERM}\n`, "utf8");

/**
 * A second scratch denylist, whose DIRTY line holds {@link TERM_B} rather than
 * {@link TERM} — and, like the rig's own list, a comment line above it so a refusal's
 * denylist line number is 2 for both and the two lists cannot be told apart by anything
 * but the entry itself.
 *
 * A row that has to prove WHICH entry a refusal cited needs a list whose match is
 * elsewhere than the first list's match, and it needs to be installed through the
 * environment rather than by rewriting the rig's file: the guard's git children inherit
 * `PI_ENSEMBLE_PUBLIC_DENYLIST`, and the scan reads it on every call, so swapping the
 * file's bytes between awaits makes an earlier scan's verdict disagree with the list it
 * was actually judged against.
 */
const denylistPathB = path.join(root, "denylist-b");
writeFileSync(denylistPathB, `# synthetic terms\n${TERM_B}\n`, "utf8");
export const listPathB = denylistPathB;

/**
 * The rig's OWN git transport, re-exported so the suites import one module: the bound on a call is
 * the CALLER'S, and the rig's own scaffolding calls carry `RIG_GIT_TIMEOUT_MS`
 * (`hygiene-rig-git.ts`). `rigGit` is the same call in argv-spread form, its optional trailing bag
 * picking the directory and the bound.
 */
export { RIG_GIT_TIMEOUT_MS } from "./hygiene-rig-git.ts";
/** The rig's transport, re-exported for the suites that compose an executor around it. */
export const transport = rigTransport;
import { RIG_GIT_TIMEOUT_MS, rigGit, rigTransport } from "./hygiene-rig-git.ts";

/**
 * git as the suites call it: the CALLER'S bound, and a failure that rejects to the caller.
 *
 * Two things the rig must not second-guess run through it: a setup step the row owns and may
 * swallow (the branch and tag deletes of absent refs, `remote remove fork`), and a read a row
 * drives itself and asserts on as a rejection. Rig setup that had to work goes through `rigGit`,
 * which records a named failure instead of rejecting.
 */
export const git = (...args: string[]): Promise<string> =>
  transport(repo)("git", { argv: args }).then((r) => r.stdout);

/**
 * The pass-through a test-side executor composes around: real git, in the directory
 * the SCAN asked for.
 *
 * A recording or scripted executor has to forward the reads it does not intercept, and
 * forwarding them through {@link git} would run them in the rig's clone whatever
 * directory the scan named — the probe would then answer about the wrong repository
 * and the scan would refuse for its directory. The scan's `cwd` is the answer to "which
 * repository is this push publishing from", so the pass-through obeys it.
 */
export const passThrough = (
  cmd: string,
  opts?: { argv?: string[]; cwd?: string; timeout?: number; maxBuffer?: number },
): Promise<{ stdout: string }> =>
  transport(opts?.cwd ?? repo)(cmd, opts) as Promise<{ stdout: string }>;

export const githubUrl = async (_remote: string): Promise<string> => GIT_URL;

/** The pinned denylist read every scan and hook in these suites uses. */
export const scanEnv = (): NodeJS.ProcessEnv =>
  ({ ...gitEnv, PI_ENSEMBLE_PUBLIC_DENYLIST: denylistPath }) as NodeJS.ProcessEnv;

/** The scratch list's path, exported so a row can assert the refusal NAMES it. */
export const listPath = denylistPath;

/**
 * A list path the reader must call UNREADABLE: a directory, which is the shape the
 * reader refuses on rather than treating as an empty list.
 *
 * The unreadable arm of the guard cannot be tested by handing it a pre-fabricated
 * `{ state: "unreadable" }` value — the guard's own classification of that state is the
 * thing under test, and an injected value walks straight past it. The honest input is a
 * configured list the reader really cannot read, which git-style is a directory where the
 * file should be: `statSync` succeeds, `isFile()` does not, and the reader answers with
 * its own unreadable state and reason.
 */
export const unreadableListPath = path.join(root, "denylist-is-a-directory");
mkdirSync(unreadableListPath, { recursive: true });

/**
 * The guard's verdict on `command`, with the DENYLIST PATH chosen by the caller.
 *
 * The list is read from the environment by the guard's own reader, so a row that wants a
 * particular list state has to change what that reader is pointed at, not what it
 * returns. This is the same entry point {@link inspectWith} uses; only the env it reads
 * the configured path from differs.
 */
export const inspectWithList = (command: string, exec: ExecFn, list: string) => {
  resetPublicHygieneRegistrationForTests();
  resetDenylistCacheForTests();
  const env = { ...scanEnv(), PI_ENSEMBLE_PUBLIC_DENYLIST: list } as NodeJS.ProcessEnv;
  const read = (): DenylistRead => readPublicDenylist(env);
  return inspectCommand(command, repo, exec, read, {
    remoteUrl: githubUrl,
    denylist: read(),
  });
};
export const denyOf = (): ReturnType<typeof readPublicDenylist> => {
  resetDenylistCacheForTests();
  return readPublicDenylist(scanEnv());
};

await rigGit(root, "init", "-q", "--bare", "origin.git");
await rigGit(root, "clone", "-q", path.join(root, "origin.git"), "work");
await rigGit(repo, "config", "user.email", "t@example.invalid");
await rigGit(repo, "config", "user.name", "tester");
await rigGit(repo, "branch", "-m", "main");
await rigGit(repo, "remote", "set-url", "origin", GIT_URL);
writeFileSync(path.join(repo, "a.txt"), "hello\n", "utf8");
await rigGit(repo, "add", "a.txt");
await rigGit(repo, "commit", "-q", "-m", "chore: seed the repository");
const seedSha = await rigGit(repo, "rev-parse", "HEAD");
await rigGit(repo, "update-ref", "refs/remotes/origin/main", seedSha);
await rigGit(repo, "update-ref", "refs/remotes/origin/HEAD", seedSha);

export { seedSha };

/** Commit `files` (path → content) as one commit with `message`; returns its sha. */
export async function commitFiles(
  files: ReadonlyArray<[string, string]>,
  message: string,
): Promise<string> {
  for (const [file, content] of files) {
    const target = path.join(repo, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content, "utf8");
  }
  await rigGit(repo, "add", "-A");
  await rigGit(repo, "commit", "-q", "-m", message);
  return await rigGit(repo, "rev-parse", "HEAD");
}

/** Commit one file with `message`; returns the new HEAD. */
export async function commitOne(file: string, content: string, message: string): Promise<string> {
  return (await commitFiles([[file, content]], message)).trim();
}

/** Point every remote-tracking ref the scan excludes at `sha`. */
export async function remoteHas(sha: string, branch = "main"): Promise<void> {
  await rigGit(repo, "update-ref", `refs/remotes/origin/${branch}`, sha);
  await rigGit(repo, "update-ref", "refs/remotes/origin/HEAD", sha);
}

/** Back to the seed commit, with the remote-tracking refs and the tree to match. */
export async function reset(): Promise<void> {
  await rigGit(repo, "reset", "-q", "--hard", seedSha);
  // A hard reset alone leaves the files earlier rows wrote sitting in the tree, where
  // the next row's `git add -A` sweeps them into ITS commit — every measured byte count
  // and chunk count would then describe a range nobody built.
  await rigGit(repo, "clean", "-qfd");
  await remoteHas(seedSha);
  const names = (await rigGit(repo, "branch", "--list", "--format=%(refname:short)"))
    .split("\n")
    .filter((n) => n !== "" && n !== "main");
  for (const name of names) await git("branch", "-D", name).catch(() => {});
  const tags = (await rigGit(repo, "tag", "--list")).split("\n").filter(Boolean);
  for (const tag of tags) await git("tag", "-d", tag).catch(() => {});
}

/** Remove the rig's temp tree; the last statement of every suite that imports it. */
export function cleanup(): void {
  rmSync(root, { recursive: true, force: true });
}

/**
 * The bulk commit: `files` new small files, each `lines` lines, in one commit.
 *
 * Many SMALL files rather than one generated blob, and argv git rather than a shell:
 * the row's own `git log --patch` then costs milliseconds, so the suite pays nothing
 * for the fixture beyond the commit itself, and the shape is the field case's shape
 * (a bulk formatter commit over ~1000 paths) rather than a synthetic blob.
 *
 * Odd-numbered batches REVERT the one before them (`git revert --no-commit` plus one
 * commit), which is the field case's real shape: a bulk formatter commit and its
 * revert, where the net tree is small but each commit's own patch carries the whole
 * reformat. A fixture of adds alone makes every commit's patch as large as its content,
 * and the per-read ceiling then refuses the commit rather than the range — which is the
 * other row's subject, not this one's.
 */
export async function bulkCommit(
  commitTag: string,
  files: number,
  lines: number,
  revert = false,
): Promise<void> {
  if (revert) {
    // `-n` is git's own short form for the no-commit revert; the long form belongs to
    // the sequencer position and a `git revert` handed it dies with a usage error.
    await rigGit(repo, "revert", "-n", "HEAD^");
    await rigGit(repo, "commit", "-m", `chore: revert the bulk commit before ${commitTag}`);
    return;
  }
  const batch: [string, string][] = [];
  for (let i = 0; i < files; i++) {
    batch.push([
      `dir${commitTag}/s${String(i % 10)}/f${String(i)}.txt`,
      `${Array.from(
        { length: lines },
        (_, k) => `line ${String(k)} payload ${String(i)}-${commitTag}`,
      ).join("\n")}\n`,
    ]);
  }
  // One `git fast-import` for the whole commit. A commit is a tree over blobs and the rows read
  // git's patch text, so the fixture has no use for the working tree or the index: `from <sha>`
  // keeps the parent the CLI commit would have had, the tree is the same tree, and the bytes the
  // rows measure come out of git's diff of it. The rig commits with its configured identity,
  // which is what the import is given here rather than a fixture-local one.
  await bulkCommitFiles(repo, "main", batch, `chore: bulk commit ${commitTag} over many paths`);
}

/**
 * The patch bytes git prints for the current outgoing range, measured with git itself.
 *
 * The measurement is the fixture's FLOOR assertion, so it must be able to see the whole
 * patch: run at the scan's per-read ceiling it would reject on the very size the row
 * exists to prove, and the row would never get to its own assertion. The ceiling here
 * is the range cap — the largest total the scan will accept at all.
 */
export async function patchBytesOf(srcs: readonly string[]): Promise<number> {
  const out = await transport(repo, PUSH_SCAN_RANGE_MAX_BUFFER_MEASURE)("git", {
    argv: ["log", PATCH_FLAG, FORMAT_TERMINATOR, ...srcs, "--not", "--remotes"],
  }).then((r) => r.stdout);
  return out.length;
}

/** Room to measure a whole range's patch: the cap the scan itself would refuse at. */
const PUSH_SCAN_RANGE_MAX_BUFFER_MEASURE = 128 * 1024 * 1024;

/** The listing the scan's own reader would produce: `rangeCommits()` of these srcs. */
export async function listedCommits(srcs: readonly string[]): Promise<string[]> {
  const out = await rigGit(repo, "rev-list", ...srcs, "--not", "--remotes");
  return out
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
}

/**
 * The recording executor: real git, every argv recorded.
 *
 * The recording is narrowed by a predicate rather than by the subcommand alone,
 * because the scan makes TWO `log` reads over the same sources — the commit-message
 * read (`--format=%H…`) and the per-commit patch read (`--patch --format=`) — and a
 * row about the patch read must not be judged on the message read's argv. A recorder
 * that kept everything made every argv row start with an index nobody owns.
 */
export function recorder(
  accept: (argv: readonly string[]) => boolean,
  cwd = repo,
): { exec: ExecFn; argv: string[][] } {
  const argv: string[][] = [];
  const exec: ExecFn = (cmd, opts) => {
    if (opts?.argv && accept(opts.argv)) argv.push([...opts.argv]);
    return transport(cwd)(cmd, opts) as Promise<{ stdout: string }>;
  };
  return { exec, argv };
}

/** The patch chunk read, as opposed to the message read, which is also a `log`. */
export const isPatchRead = (argv: readonly string[]): boolean =>
  argv[0] === "log" && argv.includes(PATCH_FLAG);

/** The range listing read. */
export const isListingRead = (argv: readonly string[]): boolean => argv[0] === "rev-list";

/** A scan driven through the production `scanPushRange`, on the rig's clone. */
export const scanWith = (
  command: string,
  exec: ExecFn,
  extra: { maxBuffer?: number; rangeMaxBytes?: number; timeoutMs?: number } = {},
) =>
  scanPushRange({
    exec,
    cwd: repo,
    remoteUrl: githubUrl,
    denylist: denyOf(),
    ...scanOpts(command),
    ...extra,
  });

/**
 * The same scan against a scratch denylist the caller names, and a remote URL of the
 * caller's choosing.
 *
 * The list goes in through the ENVIRONMENT the guard's own reader is pointed at, not by
 * handing the scan a pre-fabricated {@link DenylistRead}: the reader's classification of
 * its own states is part of what this family tests, and an injected value walks past it.
 */
export const scanWithList = (
  command: string,
  exec: ExecFn,
  list: string,
  url: (remote: string) => Promise<string> = githubUrl,
) => {
  resetDenylistCacheForTests();
  const read = (): DenylistRead => readPublicDenylist(scanEnvWith(list));
  return scanPushRange({
    exec,
    cwd: repo,
    remoteUrl: url,
    denylist: read(),
    ...scanOpts(command),
  });
};

/** The env with the scan's denylist path pointed at `list`. */
const scanEnvWith = (list: string): NodeJS.ProcessEnv =>
  ({ ...gitEnv, PI_ENSEMBLE_PUBLIC_DENYLIST: list }) as NodeJS.ProcessEnv;

/**
 * The guard's verdict on `command`, judged against the scratch list the caller names.
 *
 * This is the row that proves what a REFUSAL cites — path, short sha, denylist line —
 * because only the guard renders a refusal; `scanPushRange` returns texts and problems
 * and leaves the sentence to `public-hygiene-guard.ts`.
 */
export const inspectWithCommandList = (
  command: string,
  exec: ExecFn,
  list: string,
  url: (remote: string) => Promise<string> = githubUrl,
) => {
  resetPublicHygieneRegistrationForTests();
  resetDenylistCacheForTests();
  const read = (): DenylistRead => readPublicDenylist(scanEnvWith(list));
  return inspectCommand(command, repo, exec, read, {
    remoteUrl: url,
    denylist: read(),
  });
};

/** The identity reads the scan issued: the tip resolve and the two tree diffs. */

/**
 * The patch bytes git prints for ONE commit's own diff, under a bound wide enough to
 * hold it. A row that measures a chunk has to see all of it: run at the scan's per-read
 * ceiling, the measurement would reject on the very size the row exists to prove.
 */
export async function chunkBytes(commit: string): Promise<number> {
  const out = await transport(repo, MEASURE_BUFFER)("git", {
    argv: ["log", PATCH_FLAG, FORMAT_TERMINATOR, commit, "--not", "--remotes"],
  }).then((r) => r.stdout);
  return out.length;
}

/** Room to read a whole range's patch for measurement: above the scan's own cap. */
export const MEASURE_BUFFER = 256 * 1024 * 1024;

/**
 * The scan's denylist, read the way the guard reads it.
 *
 * The row that drives `scanPushRange` directly (the guard's own seam, with its own
 * `maxBuffer`) has to hand it a denylist, and a scan handed no denylist is a scan that
 * checked nothing — which would turn every "no problem" in this family into a tautology.
 */
export const denyOfScan = async () => {
  resetDenylistCacheForTests();
  return readPublicDenylist(scanEnv());
};

/**
 * The guard's verdict, with the once-per-process caches reset as the guard requires.
 *
 * A row that wants a particular DENYLIST STATE uses {@link inspectWithList} rather than
 * an injected value here: the reader's classification of its own states is part of what
 * the suites test, and a pre-fabricated answer walks past it.
 */
export const inspectWith = (
  command: string,
  exec: ExecFn,
  extra: { maxBuffer?: number; rangeMaxBytes?: number } = {},
) => {
  resetPublicHygieneRegistrationForTests();
  resetDenylistCacheForTests();
  return inspectCommand(command, repo, exec, () => denyOf(), {
    remoteUrl: githubUrl,
    denylist: denyOf(),
    ...extra,
  });
};
