#!/usr/bin/env bun
/**
 * smoke-tests/test-lean-direct-preserve-fail-closed — #3058: the keep protocol fails closed.
 *
 * `preserveUncommitted` / `writeBackKeepTree` (`lean/specify-preserv.ts`) run between a killed
 * visit's bytes and the reset that would destroy them, so every arm of them that "could not prove"
 * must THROW rather than continue: a keep that was never written, a keep whose bytes never came
 * back, and — the production-safety arm — a git environment pointed at somebody else's repository.
 * A driver that keeps silence as success here loses the visit's work and says nothing; a driver
 * that honours an inherited `GIT_DIR` writes commits into and deletes files from another tree.
 *
 * Rows drive the two functions directly against real temp trees, one sabotage per row (an exec
 * wrapper that fails the git verb the arm depends on), and assert the refusal AND that the tree's
 * bytes survived. The rename/deletion rows pin the regression: `git add -A` cannot stage a rename
 * source or a deletion, so a proof that asks "is it there" of every changed path turns those
 * residues into a re-entry that fails forever — they must be proven ABSENT from the keep and
 * APPLIED to the tree on write-back.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { scrubGitLocation } from "../src/git-env.ts";
import { SpecifyResetError } from "../src/lean-tree-inputs.ts";
import { assertToplevel, preserveEnv } from "../src/lean/specify-git-location.ts";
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

// ── The rig refuses to run at all before its first git write: its own repo's toplevel must sit
// under its own temp root. If this fails, every row below would be operating on some repository
// the process env points elsewhere — the exact incident this file's GIT_DIR row exists to pin.
// The root is the run's REAL temp dir — `realpath(tmpdir())`, the same resolution git's toplevel
// reports — never a literal: the runner moves TMPDIR (verify-loop allocates `${TMPDIR:-/tmp}/vl.XXXXXX`,
// CI hands /tmp, this host hands /var/tmp/…), so a hardcoded prefix refuses the rig on a healthy
// machine. Both legs matter: equality with the temp root is the location-variable redirect the row
// exists to catch (`rev-parse` then answers whatever GIT_DIR/GIT_WORK_TREE name), and a toplevel
// outside the temp root is a fixture whose repo was not the dir it made.
{
  const tempRoot = realpathSync(tmpdir());
  const refuse = (top: string): boolean => top !== tempRoot && top.startsWith(`${tempRoot}/`);
  const probe = mkdtempSync(join(trackedTempDir("preserve-rig-probe-"), "repo"));
  rig(probe, "init", "-q", "-b", "main");
  const top = rig(probe, "rev-parse", "--show-toplevel");
  assert(
    refuse(top),
    `(rig) the fixture root is a real temp path, not a location-variable redirect (${top} vs ${tempRoot})`,
  );
  // A pure mutant of the gate itself, so the green row above is a gate and not a tautology: the
  // redirect shape (toplevel === the root) and an outside-the-rig path must both be refused.
  assert(
    !refuse(tempRoot) && !refuse("/") && !refuse("/some/other/tree"),
    "(rig) the gate refuses the redirect (toplevel === the temp root) and any path outside it",
  );
  if (failures() > 0) process.exit(1);
}

/** A fresh repo with the given tracked files committed on main; returns [dir, baseSha]. */
function freshRepo(files: Record<string, string>): [string, string] {
  const dir = trackedTempDir("preserve-repo-");
  rig(dir, "init", "-q", "-b", "main");
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), body);
  }
  rig(dir, "add", "-A");
  rig(dir, "commit", "-qm", "base");
  return [dir, rig(dir, "rev-parse", "HEAD")];
}

/** The subcommand of one git call's argv, past every leading `-c <key=value>` pair (`NO_HOOKS`
 *  and the excludesFile option) and past a `-C <path>` — the first word that is neither is git's
 *  own verb. Matching the first word instead reads the config option as the verb and the sabotage
 *  never fires: the arm then exercises the HAPPY path and reports a green fail-closed row. */
function gitVerb(argv: readonly string[]): string | undefined {
  let i = 0;
  while (i < argv.length && (argv[i] === "-c" || argv[i] === "-C")) i += 2;
  return argv[i];
}

/** The production ExecFn shape over the isolated env; `failVerb` sabotages one git subcommand by
 *  making it reject (git refused). `dropVerb` sabotages it differently: the command reports success
 *  but writes nothing, which is how a checkout that was merely willing to run looks to a caller that
 *  trusts the exit status — the shape the write-back's byte proof exists to catch. A git child
 *  that carries NO `env` option inherits the test process's env verbatim — the shape production's
 *  `execp` gives `execFile`, where an inherited `GIT_DIR` + `GIT_WORK_TREE` pair retargets exactly
 *  the call that forgot the scrub (bun drops `process.env` deletions on synchronous spawns, so an
 *  inherited pair survives in the child; the rows that plant one end scrubbed for the rig's own
 *  git). A call that carries its own env keeps it on top, with the isolation and the author
 *  identity merged UNDER it — a `commit-tree` without one dies in a repo whose commits the rig
 *  authored with it. */
function execOf(
  failVerb?: string,
  dropVerb?: string,
  opts?: { readonly bareProcessEnv?: NodeJS.ProcessEnv },
): ExecFn {
  return (async (cmd, o) => {
    const argv = (o?.argv as string[] | undefined) ?? [];
    const verb = gitVerb(argv);
    if (failVerb !== undefined && verb === failVerb) {
      throw new Error(`sabotage: ${failVerb} refused`);
    }
    if (dropVerb !== undefined && verb === dropVerb) {
      // Success, but the side effect never happened: the tree keeps whatever it had.
      return { stdout: "", stderr: "" };
    }
    const given = o?.env as NodeJS.ProcessEnv | undefined;
    // With `bareProcessEnv`, an env-less git child inherits THAT object verbatim — the production
    // `execFile` shape with a hostile location pair planted in the inherited environment. An
    // unscrubbed git call honours the pair, so every remaining call of the module must carry its
    // own scrubbed env: a field mutant that drops one reads or writes the decoy, and the rows
    // below turn that red (observed in scratch copies: commit-tree green only under the fixture's
    // own isolation, update-ref and the scan both red under this shape).
    const inherited = opts?.bareProcessEnv ?? process.env;
    const env = { ...gitTestEnv(), ...IDENTITY, ...(given ?? inherited) };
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

const throwsResetError = (e: unknown): boolean => e instanceof SpecifyResetError;

// ── (1) The field residue: a rename, a tracked deletion, a staged-then-deleted path, a mode
// change, a binary file, and a path with a space and a unicode name. `git add -A` cannot hold the
// deletion-shaped paths, so the tip-proof loop threw on all of them; the keep must prove them
// ABSENT, and the write-back must apply the deletions.
{
  const [repo, base] = freshRepo({
    "a.txt": "one\n",
    "x.txt": "doomed\n",
    "mode.txt": "same bytes\n",
    "bin.dat": Buffer.from([0, 1, 2, 255]).toString("latin1"),
    "dir/héllo wörld.txt": "unicode name\n",
  });
  writeFileSync(join(repo, "bin.dat"), Buffer.from([9, 8, 7])); // binary edit
  writeFileSync(join(repo, "dir/héllo wörld.txt"), "unicode edited\n");
  rig(repo, "mv", "a.txt", "b.txt"); // rename: R  a.txt -> b.txt
  rig(repo, "rm", "-q", "--cached", "x.txt"); // staged deletion
  spawnSync("rm", ["x.txt"], { cwd: repo }); // ... and gone from disk
  writeFileSync(join(repo, "mode.txt"), "same bytes\n");
  spawnSync("chmod", ["+x", "mode.txt"], { cwd: repo }); // mode change, bytes identical
  writeFileSync(join(repo, "new.txt"), "new file\n"); // added, untracked

  const exec = execOf();
  await preserveUncommitted(exec, repo);
  const keep = await readPreservedKeep(exec, repo, preserveEnv(undefined));
  assert(keep !== undefined, "(1) the keep exists for the rename/deletion residue");
  const keepMode = rig(repo, "ls-tree", keep as string, "mode.txt").split(" ")[0] ?? "";
  assert(
    keepMode === "100755",
    `(1) the keep's tree holds the mode change at 100755 (${keepMode})`,
  );
  const listed = rig(repo, "ls-tree", "-r", "--name-only", `${keep ?? "x"}^{tree}`);
  assert(
    listed.includes("b.txt") &&
      listed.includes("new.txt") &&
      !listed.includes("a.txt") &&
      !listed.includes("x.txt"),
    `(1) the keep holds the destinations and NOT the rename source or the deletion (${JSON.stringify(listed.split("\n"))})`,
  );

  // The reset, then the write-back — the deletions must come BACK off the tree, not be restored.
  rig(repo, "checkout", "-f", "-B", "main", base);
  rig(repo, "reset", "--hard", base);
  rig(repo, "clean", "-qfdx");
  assert(
    existsSync(join(repo, "x.txt")),
    "(1) the reset put the deleted file back (before the write-back)",
  );
  await writeBackKeepTree(exec, repo, keep as string, base);
  assert(
    !existsSync(join(repo, "x.txt")),
    "(1) the write-back applied the deletion: x.txt is gone again, so the fold cannot re-commit it",
  );
  assert(
    !existsSync(join(repo, "a.txt")) && existsSync(join(repo, "b.txt")),
    "(1) the write-back applied the rename: the source stays gone, the destination holds",
  );
  assert(
    existsSync(join(repo, "dir/héllo wörld.txt")) &&
      readFileSync(join(repo, "dir/héllo wörld.txt"), "utf8") === "unicode edited\n",
    "(1) the path with a space and a unicode name came back with the kept bytes",
  );
  assert(
    readFileSync(join(repo, "bin.dat")).equals(Buffer.from([9, 8, 7])),
    "(1) the binary edit came back byte for byte",
  );
  const modeDisk = (spawnSync("test", ["-x", join(repo, "mode.txt")], {}).status ?? 1) === 0;
  assert(modeDisk, "(1) the write-back left the executable bit on mode.txt for the fold to commit");
}

// ── (2) The GIT_DIR row: production code reads `process.env`, so a hostile location variable in
// the TEST PROCESS's env is what a production process with an inherited GIT_DIR looks like. The
// scrub + toplevel assertion must keep the preserve acting on its tree and NEVER on the decoy.
// (A decoy INSIDE the tree cannot pin this: a repo nested under another is a path git itself
// treats as the inner one. The decoy lives in the system temp dir, outside the rig root.)
{
  const [repo, base] = freshRepo({ "a.txt": "one\n" });
  const decoy = mkdtempSync(join(trackedTempDir("preserve-decoy-"), "d"));
  rig(decoy, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "keep-me.txt"), "the visit's work\n");
  const exec = execOf();
  await preserveUncommitted(exec, repo);
  const ref = preserveRefFor(repo);
  const before = rig(repo, "rev-parse", ref);

  // The second preserve needs residue to reach the toplevel assertion — a clean tree is nothing to
  // keep, and the empty porcelain read is the module's only quiet return.
  writeFileSync(join(repo, "second-edit.txt"), "a further edit\n");

  process.env.GIT_DIR = join(decoy, ".git");
  process.env.GIT_WORK_TREE = decoy; // a consistent pair: the retargeting shape git exits 0 on
  try {
    // The scrub (`git-env.ts`) runs FIRST, so a correctly-scrubbed preserve acts on `wt` and is
    // UNTOUCHED by the hostile pair: it must succeed here and the decoy must stay empty. The
    // mutant that drops the scrub has the keep ref, the objects and the second edit land in the
    // decoy instead — which the two assertions below catch, because `rev-parse ref` then fails and
    // the decoy holds a ref.
    await preserveUncommitted(exec, repo);
    assert(
      rig(repo, "rev-parse", ref).length === 40,
      "(2) with GIT_DIR pinned in the process env, the scrub keeps the preserve acting on wt: its keep ref resolves",
    );
    assert(
      rig(decoy, "for-each-ref").trim() === "",
      "(2) the decoy repository holds no refs: the keep never touched it",
    );
    assert(
      !existsSync(join(repo, ".git", "lean-preserve-3058-check")) &&
        existsSync(join(repo, "second-edit.txt")),
      "(2) the visit's uncommitted bytes are still on wt after the hostile-env preserve",
    );
    void base;
  } finally {
    // The rig's own scrubbed view, not the host's: a hostile variable that leaked through the
    // module's scrub would corrupt every git call of the rig itself, which is the incident the
    // toplevel assertion exists to refuse. This loop owns the variables, so it owns their absence.
    scrubGitLocation(process.env);
  }
  // And a clean env still works afterwards — the hostile variable was an env fact, not a broken rig.
  await preserveUncommitted(exec, repo);
  assert(true, "(2) after the hostile-env row, the clean-env path still completes");
}

// ── (2b) The containment arm, run against the assertion directly: `GIT_WORK_TREE=wt GIT_DIR=decoy`
// is the shape toplevel-equality CANNOT catch — `--show-toplevel` still reads `wt`, so a caller that
// trusted the toplevel alone would go on to write objects into the decoy. Only the git-dir
// containment (git's dir must equal the tree's own .git record) refuses it. The env is handed
// UNSCRUBBED to assertToplevel on purpose: this row judges the containment in isolation, the fact
// the scrub exists to make unreachable — a scrub that regressed still has to be caught here.
{
  const [repo, base] = freshRepo({ "a.txt": "one\n" });
  void base;
  const decoy = mkdtempSync(join(trackedTempDir("preserve-decoy2b-"), "d"));
  rig(decoy, "init", "-q", "-b", "main");
  const hostile: NodeJS.ProcessEnv = {
    GIT_WORK_TREE: repo, // toplevel stays the handed tree
    GIT_DIR: join(decoy, ".git"), // objects and refs go to the decoy
  };
  let threw = false;
  let msg = "";
  try {
    // The unscrubbed env: preserveEnv would have removed these; here the assertion sees them and
    // must refuse on the git-dir mismatch, not on the (matching) toplevel.
    await assertToplevel(execOf(), repo, hostile, "preserve the uncommitted work of");
  } catch (e) {
    threw = e instanceof SpecifyResetError;
    msg = e instanceof Error ? e.message : String(e);
  }
  assert(
    threw,
    `(2b) GIT_WORK_TREE=wt + GIT_DIR=decoy is refused by the git-dir containment even though the toplevel matches (${msg.slice(0, 120)})`,
  );
}

// ── (3) The fail-closed arms, one sabotage each: the exec wrapper fails the one git verb the arm
// depends on, and the row asserts a SpecifyResetError AND that the tree's bytes are untouched.
{
  const arms: Array<{
    name: string;
    setup: (repo: string) => void;
    act: (repo: string, base: string) => Promise<void>;
  }> = [
    {
      name: "write-tree fails",
      setup: (r) => writeFileSync(join(r, "u.txt"), "work\n"),
      act: async (r) => preserveUncommitted(execOf("write-tree"), r),
    },
    {
      name: "commit-tree fails",
      setup: (r) => writeFileSync(join(r, "u.txt"), "work\n"),
      act: async (r) => preserveUncommitted(execOf("commit-tree"), r),
    },
    {
      name: "update-ref fails",
      setup: (r) => writeFileSync(join(r, "u.txt"), "work\n"),
      act: async (r) => preserveUncommitted(execOf("update-ref"), r),
    },
    {
      // A kept path whose bytes are absent from the tree the write-back reads: with `checkout`
      // refused, the restore cannot bring them back and the byte proof must refuse the tree.
      name: "checkout fails on a restore",
      setup: (r) => writeFileSync(join(r, "u.txt"), "work\n"),
      act: async (r, base) => {
        const exec = execOf();
        await preserveUncommitted(exec, r);
        const keep = await readPreservedKeep(exec, r, preserveEnv(undefined));
        if (keep === undefined) throw new SpecifyResetError("no keep to write back");
        await writeBackKeepTree(execOf("checkout"), r, keep, base);
      },
    },
    {
      // The byte proof's own arm: `checkout` reports success but writes nothing (a git that was
      // merely willing to run, which a caller that trusts the exit status would accept). The keep
      // added a path over the base; with the restore silently skipped it is absent from the index,
      // and `keepProof`'s restored-path check must refuse the tree rather than hand the fold an
      // empty one. This is the arm that turns the restore-presence proof red when it is neutered.
      name: "checkout succeeds but writes nothing",
      setup: (r) => writeFileSync(join(r, "added-by-visit.txt"), "the visit's new file\n"),
      act: async (r, base) => {
        const exec = execOf();
        await preserveUncommitted(exec, r);
        const keep = await readPreservedKeep(exec, r, preserveEnv(undefined));
        if (keep === undefined) throw new SpecifyResetError("no keep to write back");
        await writeBackKeepTree(execOf(undefined, "checkout"), r, keep, base);
      },
    },
  ];
  for (const arm of arms) {
    const [repo, base] = freshRepo({ "a.txt": "one\n" });
    arm.setup(repo); // the residue the sabotaged verb runs against: a clean tree is nothing to keep
    const bytesBefore = readFileSync(join(repo, "a.txt"), "utf8");
    let threw = false;
    let msg = "";
    try {
      await arm.act(repo, base);
    } catch (e) {
      threw = throwsResetError(e);
      msg = e instanceof Error ? e.message : String(e);
    }
    assert(
      threw && readFileSync(join(repo, "a.txt"), "utf8") === bytesBefore,
      `(3) ${arm.name}: the arm throws SpecifyResetError and the tree's existing bytes survive (${msg.slice(0, 120)})`,
    );
  }
}

// ── (4) The unstage: after a successful write-back the kept work sits on the tree as UNCOMMITTED
// work — `diff --cached --name-only` empty is the whole difference between "a plain dirty tree, as
// a live child leaves one" and "staged bytes the fold claims as its own". A field mutant that drops
// the write-back's `reset HEAD -- <staged>` leaves every kept path staged and this row goes red
// (scratch copy: the row fails naming the staged list).
{
  const [repo, base] = freshRepo({ "a.txt": "one\n" });
  writeFileSync(join(repo, "a.txt"), "edited by the visit\n");
  writeFileSync(join(repo, "keep-me.txt"), "the visit's work\n");
  const exec = execOf();
  await preserveUncommitted(exec, repo);
  const keep = await readPreservedKeep(exec, repo, preserveEnv(undefined));
  assert(keep !== undefined, "(4) the keep exists for the unstage row");
  rig(repo, "reset", "--hard", base);
  rig(repo, "clean", "-qfdx");
  await writeBackKeepTree(exec, repo, keep as string, base);
  const stagedAfter = rig(repo, "diff", "--cached", "--name-only");
  assert(
    stagedAfter === "",
    `(4) after the write-back nothing is staged: the fold sees a plain dirty tree, not staged bytes it would claim (${JSON.stringify(stagedAfter)})`,
  );
  assert(
    existsSync(join(repo, "keep-me.txt")) &&
      readFileSync(join(repo, "a.txt"), "utf8") === "edited by the visit\n",
    "(4) the kept bytes are on the tree as the uncommitted work the unstage left them as",
  );
}

if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-preserve-fail-closed");
