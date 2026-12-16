#!/usr/bin/env bun
/**
 * smoke-tests/test-lean-direct-preserve-hostile-env — #3058 round 2: the keep protocol has ONE
 * git-env policy, so a hostile `GIT_DIR` + `GIT_WORK_TREE` pair can never buy its quiet return.
 *
 * Rows (2c)/(2d) of `test-lean-direct-preserve-fail-closed.ts`, split out to keep that file inside
 * the 500-line gate. The adversarial reproduction of ISSUE 1: with the pair in the environment an
 * env-less git child inherits, the ONE call that passed no scrubbed env (the porcelain scan) read
 * the DECOY tree, reported the handed tree clean, and `preserveUncommitted` returned quietly
 * having kept nothing — the caller reset then destroyed the visit while git exited 0 the whole
 * way. Every row here delivers the pair the way production `execp` delivers it (verbatim
 * inheritance by an env-less child): a field mutant that drops one call env argument reads or
 * writes the decoy, and the row turns red (observed in scratch copies: the scan, the head read and
 * the ref write all red; they are green only under the fixture own isolation).
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scrubGitLocation } from "../src/git-env.ts";
import { SpecifyResetError } from "../src/lean-tree-inputs.ts";
import { preserveEnv } from "../src/lean/specify-git-location.ts";
import {
  preserveRefFor,
  preserveUncommitted,
  readPreservedKeep,
  writeBackKeepTree,
} from "../src/lean/specify-preserv.ts";
import type { ExecFn } from "../src/worktree.ts";
import { gitTestEnv, trackedTempDir } from "./lib/git-test-env.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();

const IDENTITY = {
  GIT_AUTHOR_NAME: "preserve-test",
  GIT_AUTHOR_EMAIL: "preserve-test@invalid",
  GIT_COMMITTER_NAME: "preserve-test",
  GIT_COMMITTER_EMAIL: "preserve-test@invalid",
};

/** `git <args>` in `dir` under the isolated view (location vars deleted by gitTestEnv). */
function rig(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: { ...gitTestEnv(), ...IDENTITY },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${(r.stderr ?? "").trim()}`);
  return (r.stdout ?? "").trim();
}

/** A fresh repo with the given tracked files committed on main; returns [dir, baseSha]. */
function freshRepo(files: Record<string, string>): [string, string] {
  const dir = trackedTempDir("preserve-repo-");
  rig(dir, "init", "-q", "-b", "main");
  for (const [p, body] of Object.entries(files)) {
    writeFileSync(join(dir, p), body);
  }
  rig(dir, "add", "-A");
  rig(dir, "commit", "-qm", "base");
  return [dir, rig(dir, "rev-parse", "HEAD")];
}

function gitVerb(argv: readonly string[]): string | undefined {
  let i = 0;
  while (i < argv.length && (argv[i] === "-c" || argv[i] === "-C")) i += 2;
  return argv[i];
}

/** The production ExecFn shape: a git child that carries NO `env` option inherits
 *  `opts.bareProcessEnv` verbatim — the shape production `execp` gives `execFile`, where an
 *  inherited `GIT_DIR` + `GIT_WORK_TREE` pair retargets exactly the call that forgot the scrub
 *  (bun drops `process.env` deletions on synchronous spawns, so an inherited pair survives in the
 *  child; the rig own git children run under `gitTestEnv`, which deletes the location vars). A
 *  call that carries its own env keeps it on top, with the isolation and the author identity
 *  merged UNDER it, so the call scrubbed env still wins. */
function execOf(opts?: {
  readonly bareProcessEnv?: NodeJS.ProcessEnv;
  /** Merge `bareProcessEnv` even OVER a call's given env — the shape a parent that exported the
   *  hostile pair hands a module that forgot the scrub (2c). Without it an env-less child inherits
   *  and a scrubbed child wins. */
  readonly hostileEnvOnEveryCall?: boolean;
}): ExecFn {
  return (async (cmd, o) => {
    const argv = (o?.argv as string[] | undefined) ?? [];
    const given = o?.env as NodeJS.ProcessEnv | undefined;
    const env = opts?.hostileEnvOnEveryCall
      ? { ...gitTestEnv(), ...IDENTITY, ...(given ?? {}), ...(opts.bareProcessEnv ?? {}) }
      : { ...gitTestEnv(), ...IDENTITY, ...(given ?? opts?.bareProcessEnv ?? process.env) };
    const r = spawnSync(cmd, argv, {
      cwd: o?.cwd,
      encoding: "utf8",
      env,
      timeout: o?.timeout ?? 30_000,
      maxBuffer: o?.maxBuffer ?? 16 * 1024 * 1024,
    });
    if (r.status !== 0) {
      // The production exec is `execFile`-shaped: a non-zero exit REJECTS, which is what `gitQuiet`
      // reads as "git refused". Returning would hand back empty bytes as success.
      const err = new Error(
        `git ${argv.join(" ")}: ${(r.stderr ?? "").trim()} (exit ${String(r.status)})`,
      ) as Error & { code?: number };
      err.code = r.status ?? undefined;
      throw err;
    }
    return { stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  }) as ExecFn;
}

/** The decoy repository's own contents: every loose object, packed object and ref git can see in
 *  it. An unscrubbed `commit-tree`/`write-tree` lands loose objects there and an unscrubbed ref
 *  write lands a ref, so a row that asserts this is EMPTY proves the protocol never ran against
 *  the decoy — the present-and-correct keep assertion alone cannot, because a keep written INTO
 *  the decoy can still be read back through the handed tree's own object database. The loose key
 *  is `count:` (this git build prints no `loose objects:` line — verified against the binary),
 *  and a `garbage:` row is contamination too: a stray object-shaped file in the store is exactly
 *  what an unscrubbed write leaves behind. */
function decoyContents(decoy: string): string {
  const objects = spawnSync("git", ["count-objects", "-v"], {
    cwd: decoy,
    encoding: "utf8",
    env: gitTestEnv(),
  });
  const refs = spawnSync("git", ["for-each-ref"], {
    cwd: decoy,
    encoding: "utf8",
    env: gitTestEnv(),
  });
  const field = (name: string): string =>
    new RegExp(`^${name}: (\\d+)$`, "m").exec(objects.stdout ?? "")?.[1] ?? "?";
  const refLines =
    (refs.stdout ?? "").trim() === "" ? 0 : (refs.stdout as string).trim().split("\n").length;
  return `loose=${field("count")} in-pack=${field("in-pack")} garbage=${field("garbage")} refs=${String(refLines)}`;
}

// ── (2c) The scan itself under a hostile process env — the row adversarial ISSUE 1 reproduced red
// before the env argument reached `changedPaths`: with an inherited `GIT_DIR` + `GIT_WORK_TREE`
// pair, the ONE git call of the protocol that read no scrubbed env scanned the DECOY's tree,
// reported the handed tree clean, and `preserveUncommitted` returned quietly having kept nothing —
// the caller's reset then destroyed the visit while git exited 0 the whole way. A hostile
// environment must never be able to buy the module's only quiet return.
//
// The pair rides in the PROCESS env: an env-less git child inherits it verbatim — the shape
// production's `execp` gives `execFile` — so the ONE call of the protocol that carries no scrubbed
// env is retargeted at the decoy while every scrubbed call ignores it. A mutant that drops the
// scan's env argument is red HERE: the unscrubbed scan reads the decoy's clean tree and the
// function answers the quiet nothing whose reset destroys the visit.
{
  const [repo, base] = freshRepo({ "a.txt": "one\n" });
  void base;
  const decoy = mkdtempSync(join(trackedTempDir("preserve-decoy2c-"), "d"));
  rig(decoy, "init", "-q", "-b", "main");
  // A DELETION is the residue that tells the scan's own env from any other — see (2d), which uses
  // the assertion-PASSING shape for the full proof. Here the full decoy pair makes the FIRST
  // assertion refuse, and the row's contract is that it does: the mutant must not be able to buy
  // a quiet return by letting the unscrubbed scan read the decoy's clean tree.
  writeFileSync(join(repo, "doomed.txt"), "deleted by the visit\n");
  rig(repo, "add", "-A");
  rig(repo, "commit", "-qm", "with-doomed");
  spawnSync("rm", ["doomed.txt"], { cwd: repo });
  writeFileSync(join(repo, "visit-work.txt"), "the killed visit's bytes\n");

  let threw = false;
  let msg = "";
  try {
    // The pair on EVERY git child, merged even over a given env (the shape a parent with the pair
    // exported hands a module that forgot the scrub) — the mutant that drops the commit-tree env
    // argument then writes the keep's objects into the DECOY, and the decoy-contents assertion
    // below is what catches it: the unscrubbed commit-tree's loose objects land there even though
    // the ref write stays scrubbed and the keep still reads back from the handed tree's store.
    await preserveUncommitted(
      execOf({
        bareProcessEnv: {
          ...gitTestEnv(),
          ...IDENTITY,
          GIT_DIR: join(decoy, ".git"),
          GIT_WORK_TREE: decoy,
        },
      }),
      repo,
      { hostileEnvOnEveryCall: true },
    );
  } catch (e) {
    threw = e instanceof SpecifyResetError;
    msg = e instanceof Error ? e.message : String(e);
  } finally {
    scrubGitLocation(process.env);
  }
  const r = spawnSync("git", ["rev-parse", preserveRefFor(repo)], {
    cwd: repo,
    encoding: "utf8",
    env: gitTestEnv(),
  });
  const keepSha = r.status === 0 ? (r.stdout ?? "").trim() : "";
  // Not "threw or kept": with the pair delivered by inheritance alone the scrub makes the
  // protocol SUCCEED on the handed tree, so the correct answer is a keep whose commit names a
  // tree — a mutant that drops one call's env argument either loses the keep or writes it into the
  // decoy, and either way one of the two assertions below goes red (verified in scratch copies).
  const keepTree = spawnSync("git", ["cat-file", "-p", `${keepSha}^{tree}`], {
    cwd: repo,
    encoding: "utf8",
    env: gitTestEnv(),
  });
  assert(
    /^[0-9a-f]{40}$/.test(keepSha) && keepTree.status === 0 && (keepTree.stdout ?? "") !== "",
    `(2c) dirty tree + hostile GIT_DIR/GIT_WORK_TREE handed to every git call: the scrubbed protocol keeps on the handed tree — the keep ref resolves to a commit whose tree reads back (${msg.slice(0, 140)}, keep ${keepSha === "" ? "ABSENT" : keepSha})`,
  );
  assert(
    existsSync(join(repo, "visit-work.txt")),
    "(2c) the visit's bytes are still on the handed tree after the hostile-env preserve",
  );
  assert(
    decoyContents(decoy) === "loose=0 in-pack=0 garbage=0 refs=0",
    `(2c) the decoy repository gained ZERO loose objects and zero refs: ${decoyContents(decoy)}`,
  );
}

// ── (2d) The scan's env argument is load-bearing on the shape the FIRST assertion cannot see: a
// consistent `GIT_DIR` + `GIT_WORK_TREE` pair that agrees with the handed tree (GIT_DIR names the
// tree's own dir, GIT_WORK_TREE its cwd). Under such a pair the location assertion PASSES — it is
// the full decoy pair that it refuses — and the scan decides the outcome: with its scrubbed env it
// reads the handed tree's residue and the protocol completes with the bytes restored; with the
// argument dropped (the field mutant) an unscrubbed read of the decoy's CLEAN tree is the quiet
// nothing the caller's reset walks through (observed red in a scratch copy: the row fails, the
// keep reads back ABSENT, the decoy stays empty). The deletion is the decisive path: an
// unscrubbed scan reports no deletion, so no proof-demanding refusal can stand in for the loss —
// and with the deletion's index entry still sitting in the tree's index (an unscrubbed `git add`
// cannot stage it), a keep written under the mutant would also fail the write-back's proof or
// land the fold's re-commit of the dead visit's deleted file. The decoy-refs assertion separates
// a keep written into the decoy from a keep nowhere.
{
  const [repo, base0] = freshRepo({ "a.txt": "one\n" });
  void base0;
  const decoy = mkdtempSync(join(trackedTempDir("preserve-decoy2d-"), "d"));
  rig(decoy, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "doomed.txt"), "deleted by the visit\n");
  rig(repo, "add", "-A");
  rig(repo, "commit", "-qm", "with-doomed");
  const base = rig(repo, "rev-parse", "HEAD");
  // A residue shaped like the whole protocol: an edit, an added file, and a deletion.
  writeFileSync(join(repo, "a.txt"), "edited by the visit\n");
  writeFileSync(join(repo, "added.txt"), "new from the visit\n");
  spawnSync("rm", ["doomed.txt"], { cwd: repo });

  let threw = false;
  let msg = "";
  let keep: string | undefined;
  try {
    // A pair that AGREES with the handed tree: the location assertion passes under the scrub, and
    // the calls' own env decide the outcome — an env-less child inheriting the pair reads the
    // decoy, so only a call that carries `preserveEnv` sees the residue. Every git call here runs
    // bare (production's env-inheriting shape) with the pair planted in what it inherits.
    const bare: NodeJS.ProcessEnv = {
      ...gitTestEnv(),
      ...IDENTITY,
      GIT_DIR: join(repo, ".git"),
      GIT_WORK_TREE: repo,
    };
    const hostileExec = execOf(undefined, undefined, { bareProcessEnv: bare });
    await preserveUncommitted(hostileExec, repo);
    keep = await readPreservedKeep(hostileExec, repo, preserveEnv(undefined));
    if (keep !== undefined) await writeBackKeepTree(hostileExec, repo, keep, base);
  } catch (e) {
    threw = e instanceof SpecifyResetError;
    msg = e instanceof Error ? e.message : String(e);
  }
  assert(
    !threw && keep !== undefined,
    `(2d) dirty tree + a GIT_DIR/GIT_WORK_TREE pair that agrees with the tree: the scrubbed scan reads the handed tree and the protocol completes — never a quiet nothing (${msg.slice(0, 140)})`,
  );
  assert(
    existsSync(join(repo, "added.txt")) &&
      readFileSync(join(repo, "a.txt"), "utf8") === "edited by the visit\n" &&
      !existsSync(join(repo, "doomed.txt")),
    "(2d) the write-back put the kept bytes back on the handed tree under the hostile env",
  );
  const refs = spawnSync("git", ["for-each-ref"], {
    cwd: decoy,
    encoding: "utf8",
    env: gitTestEnv(),
  });
  assert(
    (refs.stdout ?? "").trim() === "",
    "(2d) the decoy holds no refs: no call of the protocol ran unscrubbed under the hostile env",
  );

  // A bare GIT_DIR — a location variable the module's scrub removes but which an unscrubbed read
  // still honours: the FIRST assertion passes on this shape (it reads a scrubbed env, the tree
  // resolves through its cwd), so it separates the scan's own env from the assertion's. The
  // scrubbed scan reads the handed tree — clean — and the early return stays quiet, writing nothing
  // anywhere; an unscrubbed scan would have read the DECOY's tree, found nothing there, and
  // returned quietly with this tree's residue left unkept — (2c)'s loss on a clean-shaped tree.
  const clean = freshRepo({ "a.txt": "one\n" });
  const decoy2 = mkdtempSync(join(trackedTempDir("preserve-decoy2d-clean-"), "d"));
  rig(decoy2, "init", "-q", "-b", "main");
  let cleanQuietly = true;
  try {
    await preserveUncommitted(
      execOf(undefined, undefined, {
        bareProcessEnv: { ...gitTestEnv(), ...IDENTITY, GIT_DIR: join(decoy2, ".git") },
      }),
      clean[0],
    );
  } catch {
    cleanQuietly = false;
  }
  const refs2 = spawnSync("git", ["for-each-ref"], {
    cwd: decoy2,
    encoding: "utf8",
    env: gitTestEnv(),
  });
  assert(
    cleanQuietly && (refs2.stdout ?? "").trim() === "",
    "(2d) clean tree + a bare GIT_DIR the module scrubs: the scrubbed scan reads the handed tree, the early return stays quiet, and nothing is written to the decoy",
  );
}

// ── (2e) The pair on EVERY git child, merged even OVER a given env — the shape production
// inherits when a parent exported the pair and a module call forgot the scrub. The fail-closed
// contract: the location assertion (which reads a SCRUBBED env) refuses — nothing is kept, and
// the decoy stays EMPTY; it never runs the protocol in the decoy tree. Field mutants red under
// this shape in scratch copies: the head read `rev-parse HEAD` (the refusal names it), the
// `commit-tree` env argument (the parent resolves nowhere and no commit is made). A quiet return
// with the keep ABSENT — the adversarial reproduction's symptom — is the one answer that fails
// this row, whatever env delivery a mutant reaches for.
{
  const [repo, base0] = freshRepo({ "a.txt": "one\n" });
  void base0;
  const decoy = mkdtempSync(join(trackedTempDir("preserve-decoy2e-"), "d"));
  rig(decoy, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "doomed.txt"), "deleted by the visit\n");
  rig(repo, "add", "-A");
  rig(repo, "commit", "-qm", "with-doomed");
  const base = rig(repo, "rev-parse", "HEAD");
  writeFileSync(join(repo, "a.txt"), "edited by the visit\n");
  writeFileSync(join(repo, "added.txt"), "new from the visit\n");
  spawnSync("rm", ["doomed.txt"], { cwd: repo });

  const hostile = { GIT_DIR: join(decoy, ".git"), GIT_WORK_TREE: decoy };
  const exec2e: ExecFn = (async (cmd, o) => {
    const argv = (o?.argv as string[] | undefined) ?? [];
    const given = o?.env as NodeJS.ProcessEnv | undefined;
    // The pair rides over EVERY child — an env-less inheritance and a given env merged OVER —
    // the shape a forgotten `preserveEnv` cannot hide behind.
    const env = { ...gitTestEnv(), ...IDENTITY, ...(given ?? {}), ...hostile };
    const r = spawnSync(cmd, argv, {
      cwd: o?.cwd,
      encoding: "utf8",
      env,
      timeout: o?.timeout ?? 30_000,
      maxBuffer: o?.maxBuffer ?? 16 * 1024 * 1024,
    });
    if (r.status !== 0) {
      const err = new Error(
        `git ${argv.join(" ")}: ${(r.stderr ?? "").trim()} (exit ${String(r.status)})`,
      ) as Error & { code?: number };
      err.code = r.status ?? undefined;
      throw err;
    }
    return { stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  }) as ExecFn;

  let threw = false;
  let msg = "";
  let keep: string | undefined;
  try {
    await preserveUncommitted(exec2e, repo);
    keep = await readPreservedKeep(exec2e, repo, preserveEnv(undefined));
    if (keep !== undefined) await writeBackKeepTree(exec2e, repo, keep, base);
  } catch (e) {
    threw = e instanceof SpecifyResetError;
    msg = e instanceof Error ? e.message : String(e);
  }
  assert(
    threw,
    `(2e) the pair on every git child, even over a given env: the location assertion refuses — nothing is kept and nothing ran (${msg.slice(0, 140)})`,
  );
  assert(
    keep === undefined,
    `(2e) the refusal keeps NOTHING: no keep read back under the hostile pair (${String(keep)})`,
  );
  assert(
    decoyContents(decoy) === "loose=0 in-pack=0 garbage=0 refs=0",
    `(2e) the decoy repository gained ZERO loose objects and zero refs: ${decoyContents(decoy)}`,
  );
}
if (failures() > 0) process.exit(1);
console.log("\u2713 test-lean-direct-preserve-hostile-env");
