/**
 * lib/hygiene-listing-rig.ts — the shared stage for the two remote-ref listing
 * suites (#2763 AC4).
 *
 * A listing failure is only meaningful evidence when the scan underneath it is real:
 * the push scan runs against an actual clone, resolves actual refs, and only the
 * listings under test are scripted. Both suites need that same stage — one real
 * clone plus a real many-ref clone — and a throwaway repo per suite would double the
 * setup and let the two drift apart on the one thing they must agree about: what
 * "listed and clean" and "listed nothing" mean at the executor seam.
 *
 * What lives here, and why it is not in either suite:
 *
 *   - the overflow rejection shapes. `exec.ts` produces TWO of them — node's
 *     `ERR_CHILD_PROCESS_STDIO_MAXBUFFER` code on the plain `execFile` path and the
 *     `overflow: "stdout"` stamp with NO such code on the `killGroup` path — and both
 *     suites assert on both. A fixture per file would let one suite cover one shape
 *     and quietly stop covering the other.
 *   - the scripted executor, which answers `git remote` and the `rev-list` listings
 *     from the script and sends everything else to real git, so a case that never
 *     reached its scripted listing is still a scan reading real refs.
 *   - the two clones. The scan clone carries the branches the selector cases name;
 *     the wide clone carries enough tags that a whole-listing read really does breach
 *     a small bound — the precondition the real-executor rows depend on.
 *
 * Row identity is a fixture concern too: `listCommits` treats a row as an OPAQUE
 * token (it hands it to the caller's accept predicate and never reads it), so the
 * only thing separating "the listing had 261 rows" from "the listing had 16 rows
 * repeated" is a generator that gives every index its own value. Both suites read
 * the same rows, so both must share that generator.
 *
 * The push verb is assembled, never written — the harness that runs the offline suite
 * guards a child's publish verbs by reading the command string. Terms are synthetic
 * and the denylist is always a temp file.
 */

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execp } from "../../src/exec.ts";
import { readPublicDenylist, resetDenylistCacheForTests } from "../../src/public-denylist.ts";
import {
  inspectCommand,
  resetPublicHygieneRegistrationForTests,
} from "../../src/public-hygiene-guard.ts";
import { scanPushRange } from "../../src/public-hygiene-push.ts";
import { PUSH_SCAN_MAX_BUFFER, PUSH_SCAN_TIMEOUT_MS } from "../../src/public-hygiene-scan.ts";
import type { ExecFn } from "../../src/worktree.ts";
import { buildTaggedHistory } from "./hygiene-many-refs.ts";
import { cappedGitEnv, gitIdentity as gitIdentityOf } from "./hygiene-rig-config.ts";
import { rigGit } from "./hygiene-rig-git.ts";

export const TERM = ["example", "private", "host"].join("-");
export const GIT_URL = "https://github.com/example-owner/example-repo.git";
export const PUSH = ["pu", "sh"].join("");
export const GIT = "git";
export const REV_LIST = "rev-list";
export const BRANCHES = `${REV_LIST} --branches`;

export const pushCommand = (rest = "origin main"): string => ["git", PUSH, rest].join(" ").trim();

export const scanOpts = (command: string): { command: string; pushVerb: string } => ({
  command,
  pushVerb: PUSH,
});

/**
 * The clause the listing module owns, ASSEMBLED here.
 *
 * A row that asserted a refusal against a constant the module exports would go green
 * however the sentence was worded, so the suites match this assembled fragment. The
 * rows in the overflow suite prove it is the module's own prefix by showing a
 * reworded sentence fails to contain it.
 */
export const OVERFLOW_CAUSE = `${["the", "output", "of", "the", "read", "overflowed", "its"].join(" ")} `;
export const WITHHELD = "a name withheld by the private denylist";

/** node's own overflow rejection, on the `execFile` path the push scan takes. */
export const maxBufferOverflow = (stderr = ""): Error & Record<string, unknown> =>
  Object.assign(new Error("stdout maxBuffer exceeded"), {
    code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
    killed: true,
    signal: "SIGKILL",
    // The ceiling this read was handed — the number the refusal must quote.
    maxBuffer: 4096,
    stderr,
  });

/** `exec.ts`'s `groupKillError` for an overflow: the stamp, and no such code. */
export const groupOverflow = (stderr = ""): Error & Record<string, unknown> =>
  Object.assign(new Error("stdout maxBuffer exceeded: git"), {
    code: null,
    killed: true,
    timedOutKill: false,
    // The ceiling the read was GIVEN, as a STRING: a module that read the bound off
    // the error object rather than the ceiling its caller handed it would print
    // `undefined-byte` on this shape and go red, where a number would agree with the
    // default it was supposed to replace.
    overflow: "stdout",
    maxBuffer: "4096",
    signal: "SIGKILL",
    stderr,
  });

/** The wall-clock shape the read-retry owns: a signal, no code, no overflow stamp. */
export const wallClockKill = (): Error & Record<string, unknown> =>
  Object.assign(new Error("Command failed: git"), {
    code: null,
    killed: true,
    signal: "SIGTERM",
    stderr: "",
  });

/**
 * A distinct row for index `n` — hex, because the listings under test are
 * `rev-list` output and the suites' accept predicate is the scan's own.
 *
 * The digits come from the low bits of `n` shifted by position, so consecutive
 * indices are distinct rows: a generator that depended on `n` only modulo 16 would
 * repeat every 16 indices and make each suite's de-duplication row a tautology about
 * its own fixture.
 */
export const sha = (n: number): string => {
  const digits = (n >>> 0).toString(16).padStart(40, "0");
  return Array.from({ length: 40 }, (_, k) => digits[k] ?? "0").join("");
};
export const isHex = (s: string): boolean => /^[0-9a-f]{40,64}$/.test(s);
export const rowsOf = (n: number, from = 0): string =>
  Array.from({ length: n }, (_, i) => sha(from + i + 1)).join("\n");

/**
 * Identity on every git child the listing rig spawns directly, as every fixture in the suite carries
 * it: the isolated HOME has no config to fall back on, so a commit without it fails.
 */
const gitIdentity = gitIdentityOf;

/**
 * argv git through the scan's own executor, at the scan's own bounds.
 *
 * Capped per call at the directory it was aimed at, so git cannot discover above the directory the
 * call was pointed at. The ceiling alone is NOT the fence — the proof in `hygiene-rig-config.ts` is
 * what refuses a target that is somebody else's repository — and this transport is also the scan's
 * executor, whose bound the suites measure, so it keeps both the scan's 10 s bound and the scan's
 * rejecting semantics. The rig's OWN setup — its config, its remote, its seed commit — therefore goes
 * through `rigGit` (see `hygiene-rig-git.ts`), which carries the rig's own budget, records a failed
 * call as a named failure, and refuses a write it cannot prove belongs to the rig. What runs through
 * this transport reads, and a read that escaped would merely have reported the wrong repository.
 */
export function transport(cwd: string, maxBuffer = PUSH_SCAN_MAX_BUFFER): ExecFn {
  return (cmd, opts) =>
    execp(cmd, {
      argv: opts?.argv,
      cwd: opts?.cwd ?? cwd,
      timeout: opts?.timeout ?? PUSH_SCAN_TIMEOUT_MS,
      maxBuffer: opts?.maxBuffer ?? maxBuffer,
      env: cappedGitEnv(opts?.cwd ?? cwd),
    }) as Promise<{ stdout: string }>;
}

/** The scan's executor: script for the listings under test, real git for the rest. */
export interface Script {
  /** Answer for `git remote`: rows, or the rejection the read gets. */
  remotes?: { stdout?: string; error?: unknown };
  /** argv key (`rev-list --branches`) → the answers, in order, repeating the last. */
  listings?: Record<string, Array<{ stdout?: string; error?: unknown }>>;
}

export function scripted(script: Script): { exec: ExecFn; argv: string[][] } {
  const argv: string[][] = [];
  const used = new Map<string, number>();
  const exec: ExecFn = (cmd, opts) => {
    const a = opts?.argv ?? [];
    argv.push([...a]);
    if (a[0] === "remote" && a.length === 1 && script.remotes !== undefined) {
      const answer = script.remotes;
      if ("error" in answer && answer.error !== undefined) return Promise.reject(answer.error);
      return Promise.resolve({ stdout: answer.stdout ?? "" });
    }
    if (a[0] === "remote") return Promise.resolve({ stdout: `${GIT_URL}\n` });
    const key = a
      .filter((w) => !w.startsWith("--skip=") && !w.startsWith("--max-count="))
      .join(" ");
    const bucket = script.listings?.[key];
    if (bucket !== undefined) {
      const at = used.get(key) ?? 0;
      used.set(key, at + 1);
      const answer = bucket[Math.min(at, bucket.length - 1)] ?? {};
      if ("error" in answer && answer.error !== undefined) return Promise.reject(answer.error);
      return Promise.resolve({ stdout: answer.stdout ?? "" });
    }
    return transport(opts?.cwd ?? repo)(cmd, opts) as Promise<{ stdout: string }>;
  };
  return { exec, argv };
}

/**
 * The stage, built once per process.
 *
 * `repo` is a real clone of a real bare origin — the scan runs against it and its
 * `git log` reads are real. `many` is a clone carrying hundreds of tags, each on its
 * own commit, so a whole-listing read genuinely breaches a small bound. Both are
 * removed by `teardown()`; a suite that crashed mid-case leaves them to the gate's
 * per-run tmp dir.
 */
const root = mkdtempSync(path.join(tmpdir(), "hygiene-listing-"));
export const rigRoot = root;
export const repo = path.join(root, "work");
export const manyRepo = path.join(root, "many");
const denylistPath = path.join(root, "denylist");
writeFileSync(denylistPath, `# synthetic\n${TERM}\n`, "utf8");

export const scanEnv = (): NodeJS.ProcessEnv =>
  ({ ...gitIdentity(), PI_ENSEMBLE_PUBLIC_DENYLIST: denylistPath }) as NodeJS.ProcessEnv;

const git = (...args: string[]): Promise<string> =>
  transport(repo)(GIT, { argv: args }).then((r) => r.stdout);
export const githubUrl = async (_remote: string): Promise<string> => GIT_URL;

await rigGit(root, "init", "-q", "--bare", "origin.git");
await rigGit(root, "clone", "-q", path.join(root, "origin.git"), "work");
await rigGit(repo, "config", "user.email", "t@example.invalid");
await rigGit(repo, "config", "user.name", "tester");
await rigGit(repo, "branch", "-m", "main");
await rigGit(repo, "remote", "set-url", "origin", GIT_URL);
writeFileSync(path.join(repo, "a.txt"), "hello\n", "utf8");
await rigGit(repo, "add", "a.txt");
await rigGit(repo, "commit", "-q", "-m", "chore: seed the repository");
const baseSha = await rigGit(repo, "rev-parse", "HEAD");
await rigGit(repo, "update-ref", "refs/remotes/origin/main", baseSha);

/** A local branch whose extra commit carries TERM in its MESSAGE (added lines are private-tier only). */
export async function branch(name: string, message: string): Promise<void> {
  await git("checkout", "-q", "-b", name, baseSha);
  writeFileSync(path.join(repo, `b-${name}.txt`), "a public line\n", "utf8");
  await git("add", `b-${name}.txt`);
  await git("commit", "-q", "-m", message);
  await git("checkout", "-q", "main");
}

export async function clearBranches(): Promise<void> {
  const names = (await git("branch", "--format=%(refname:short)")).split("\n").filter(Boolean);
  for (const b of names) {
    if (b !== "main") await git("branch", "-D", b).catch(() => {});
  }
  await git("update-ref", "refs/remotes/origin/main", baseSha);
}

export async function removeBranch(name: string): Promise<void> {
  await git("branch", "-D", name).catch(() => {});
}

/** The scan, on the scripted executor over the real clone. */
export const scanWith = async (command: string, script: Script = {}) => {
  const { exec, argv } = scripted(script);
  const r = await scanPushRange({ exec, cwd: repo, remoteUrl: githubUrl, ...scanOpts(command) });
  return { ...r, argv };
};

/** The hook's verdict, with the once-per-process caches reset as the guard requires. */
export const inspectWith = (command: string, script: Script = {}) => {
  resetPublicHygieneRegistrationForTests();
  resetDenylistCacheForTests();
  const { exec } = scripted(script);
  const env = scanEnv();
  return inspectCommand(command, repo, exec, () => readPublicDenylist(env), {
    remoteUrl: githubUrl,
    denylist: readPublicDenylist(env),
  });
};

export { execp };

/** The many-ref clone, built on demand: hundreds of tags, each its own commit.
 * Returns the tag-row count the whole listing really has, which every row that
 * depends on it asserts on rather than assumes. */
export async function buildManyRefClone(): Promise<{ rows: number }> {
  mkdirSync(manyRepo, { recursive: true });
  await rigGit(manyRepo, "init", "-q", "--initial-branch=main", manyRepo);
  await buildTaggedHistory(
    manyRepo,
    "main",
    Array.from({ length: MANY_TAGS }, (_, i) => ({
      subject: `chore: tag subject ${String(i)} for a many-row listing`,
      file: `tag-subject-${String(i)}.txt`,
      content: `tagged ${String(i)}\n`,
    })),
    (i) => `tag-${String(i)}-carrying-a-long-ref-name-for-the-listing`,
    Array.from({ length: MANY_PATHS }, (_, p) => ({
      subject: "",
      file: `p${String(p)}/m.txt`,
      content: `module ${String(p)}\n`,
    })),
  );
  const whole = await rigGit(manyRepo, "rev-list", "--tags");
  return { rows: whole.split("\n").filter(Boolean).length };
}

/** The many-ref clone's shape: enough tags that the whole listing breaches a page's bound. */
const MANY_TAGS = 400;
const MANY_PATHS = 40;

/** A git runner for the many-ref clone held to one tight output bound. */
export const narrowGit = (maxBuffer: number): ExecFn => transport(manyRepo, maxBuffer);

export { rmSync } from "node:fs";
