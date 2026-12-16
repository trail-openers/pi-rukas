/**
 * lean/specify-preserv — keeping a KILLED visit's uncommitted work across a re-entry reset.
 *
 * The engine's kill path persists the log with no outcome (`lean/engine.ts`), so a direct step cut
 * mid-visit leaves its developer's bytes on the tree unfolded. The next visit re-enters the step,
 * whose provisioning puts the worktree back at the run's base — `checkout -f -B` + `reset --hard`
 * + `clean -fdx` — and those bytes die there. This is the one moment between the kill and the reset
 * that can keep them.
 *
 * The keep is one commit: every path git reports as changed (`status --porcelain=v1 -z`, staged or
 * not, tracked or untracked) is staged into a TEMP index, written to objects, and committed with the
 * HEAD the tree sits on as its parent — the commit the re-entered visit reads as its fold base. The
 * commit is parked on a ref no reset and no branch move reaches: moving the RUN's branch instead
 * would be undone by the very `checkout -f -B <base>` the re-entry runs next, and the ownership
 * probe would read an ahead-of-base branch as a head to adopt and then discard. The working tree is
 * touched by nothing here: the caller resets it, and the tree's bytes are already the keep's bytes.
 *
 * The temp index's `core.excludesFile=/dev/null` is what makes `-A` mean "everything git tracks"
 * rather than "every ignored file in the tree": provisioning's dependency links and a child's build
 * output are ignored paths, and a keep commit that baked them in would not be reproducible anywhere.
 * The index file's own name is unique per call (pid plus entropy) and removed in a `finally`, and
 * the env git runs under is the process env with the repository-location variables SCRUBBED
 * (`git-env.ts`) before `GIT_INDEX_FILE` is set — a `{...process.env}` copy would forward an
 * inherited `GIT_DIR` and write the keep into somebody else's object database.
 *
 * The proof is one `ls-files -s` read, not a `cat-file` per path, and it checks the shape of a keep,
 * not just its presence: a path that must EXIST in the keep (added, modified, renamed or copied to,
 * untracked) is proven present, and a DELETION or a rename's SOURCE is proven ABSENT. `git add -A`
 * deliberately does not hold a deletion, so a keep that still carried the deleted path is not the
 * keep this visit made. A proof that checks only existence turns a rename into a permanent re-entry
 * failure — `git add -A` cannot stage `a.txt` after `git mv` moved it.
 *
 * It throws when it could not prove it kept anything, because its caller's only alternative is the
 * reset that discards everything: a re-entry must die rather than walk through over bytes it just
 * destroyed. A clean tree is nothing to keep — the empty porcelain read is the only quiet return.
 *
 * The keep ref (`refs/pi-rukas/lean-keep/<tree>`, one per tree, replaced in place on re-entry) is
 * deliberately NOT deleted after a successful write-back: the fold's own commit is what makes the
 * bytes permanent, but the keep is the evidence they survived until then, so an operator removes it
 * by hand (`git update-ref -d <ref>`); see docs/troubleshooting.md.
 */
import { randomBytes } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { scrubGitLocation } from "../git-env.ts";
import { SpecifyResetError } from "../lean-tree-inputs.ts";
import type { ExecFn } from "../worktree.ts";
import { gitQuiet } from "./specify-reset.ts";
import { type PorcelainEntry, changedPaths } from "./specify-tree.ts";

/** The ref a keep lives on: a name no reset, no `checkout -B` and no branch prune reaches. The name
 *  carries the tree's directory name, which is `lean-<issue>` under `.worktrees/`
 *  (`specifyWorktreePath`) — a per-issue name, so no two trees of a clone share one ref. */
export function preserveRefFor(wt: string): string {
  return `refs/pi-rukas/lean-keep/${wt.replace(/\/+$/g, "").replace(/.*\//, "")}`;
}

/** The env one preserve call's git children run under: the process env with every repository-location
 *  variable removed, then the temp index named. The scrub is not decoration — `GIT_DIR` outranks
 *  `cwd`, and an inherited one would put the keep's objects in another repository. */
function preserveEnv(index: string): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = { ...process.env };
  scrubGitLocation(env);
  env.GIT_INDEX_FILE = index;
  return Object.fromEntries(
    Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined),
  );
}

/** The temp index: inside the common dir (so its objects live where the re-entry reads them),
 *  unique per call (two re-entries of two issues must not stage into one file), and removed by the
 *  caller's `finally` even on the throw paths. */
function uniqueIndexPath(commonReal: string): string {
  return join(
    commonReal,
    `lean-preserve-${String(process.pid)}-${randomBytes(8).toString("hex")}.index`,
  );
}

/** A path the keep must HOLD, versus one it must NOT. A DELETION — unstaged (` D`), staged (`D `),
 *  or staged-then-deleted (`AD`), and a rename/copy's SOURCE (which `parsePorcelainZ` tags `D `) —
 *  is a path `git add -A` cannot stage: the keep is correct when it is gone and wrong when it is
 *  still there. Everything else — added, modified, a rename/copy DESTINATION, untracked — must be
 *  held. The test is the Y position (working-tree state) first: a rename's X is `R` and its Y is a
 *  space, and a rule that read X first would demand the absence of a path the keep must hold. */
function mustExistInKeep(entry: PorcelainEntry): boolean {
  return entry.status[1] !== "D" && entry.status[0] !== "D";
}

/** `git ls-files -s` under the temp index: every staged path, one per line, mode and sha tabbed
 *  ahead of it. One read of the whole index instead of one `cat-file` per path. */
async function stagedPathsOf(
  exec: ExecFn,
  wt: string,
  env: NodeJS.ProcessEnv,
): Promise<Set<string> | undefined> {
  const r = await gitQuiet(exec, wt, ["ls-files", "-z", "--cached"], { env, timeout: 60_000 });
  if (r === undefined) return undefined;
  return new Set(r.stdout.split("\0").filter((p) => p !== ""));
}

/** The realpath of the git directory the tree itself records: a normal repo's `.git` directory,
 *  or a LINKED WORKTREE's `.git` pointer file resolved to the directory its `gitdir:` line names.
 *  Throws on an unreadable tree (the caller's catch turns that into the refusal). */
function ownGitDirRealpath(wtReal: string): string {
  const dotGit = join(wtReal, ".git");
  if (statSync(dotGit).isDirectory()) return realpathSync(dotGit);
  // A pointer file: `gitdir: <path>`, absolute or tree-relative, per the git worktree layout.
  const text = readFileSync(dotGit, "utf8").trim();
  const match = /^gitdir:\s*(.+)$/.exec(text);
  const pointed = match?.[1]?.trim();
  if (pointed === undefined || pointed === "") return realpathSync(dotGit);
  return realpathSync(pointed.startsWith("/") ? pointed : join(wtReal, pointed));
}

/**
 * must name `wt` (realpath equality), AND `rev-parse --absolute-git-dir` must resolve to the git
 * directory the tree itself names. A location variable inherited from the environment outranks
 * `cwd`; the pair that exits 0 while writing elsewhere is `GIT_DIR` + `GIT_WORK_TREE` aimed at
 * another checkout, whose toplevel can read as `wt` while every object and ref lands in the other's
 * object database — which is why the toplevel equality alone is not enough. The tree's own `.git`
 * is the anchor: for a normal repo it is the directory git answers for; for a LINKED WORKTREE it is
 * a file whose `gitdir:` line names the real one, and a linked worktree's git dir sits under the
 * MAIN checkout, not under `wt`, so the containment is against that record rather than `wt/.git`.
 * A function that writes commits into the tree it was handed first proves the repository git answers
 * for is that tree's own.
 */
async function assertToplevel(
  exec: ExecFn,
  wt: string,
  env: NodeJS.ProcessEnv,
  what: string,
): Promise<void> {
  const top = (
    await gitQuiet(exec, wt, ["rev-parse", "--show-toplevel"], { env, timeout: 30_000 })
  )?.stdout?.trim();
  const gitDir = (
    await gitQuiet(exec, wt, ["rev-parse", "--absolute-git-dir"], { env, timeout: 30_000 })
  )?.stdout?.trim();
  let topReal: string | undefined;
  let wtReal: string | undefined;
  let gitDirReal: string | undefined;
  let ownGitReal: string | undefined;
  try {
    topReal = top === undefined || top === "" ? undefined : realpathSync(top);
    wtReal = realpathSync(wt);
    gitDirReal = gitDir === undefined || gitDir === "" ? undefined : realpathSync(gitDir);
    // A normal repo's `.git` is a directory realpath-resolves to itself; a LINKED WORKTREE's `.git`
    // is a pointer file whose `gitdir:` line names the real git dir, so the pointer's target — not
    // the file — is the anchor a linked worktree matches against.
    ownGitReal = ownGitDirRealpath(wtReal);
  } catch {
    // An unreadable path on any side is not a match; the refusal below is the answer.
  }
  // A normal repo: the git dir IS the tree's `.git`. A linked worktree: `.git` is a pointer file,
  // so realpath resolves to the git dir it points at (git's own answer) — matching it proves the
  // tree records this repository. A decoy's `.git` resolves elsewhere, so the pair fails.
  const sameRepo =
    gitDirReal !== undefined && ownGitReal !== undefined && gitDirReal === ownGitReal;
  if (topReal === undefined || wtReal === undefined || topReal !== wtReal || !sameRepo)
    throw new SpecifyResetError(
      `could not ${what} ${wt}: the repository git answers for is not the tree it was handed (toplevel ${topReal ?? "unreadable"}, git dir ${gitDirReal ?? "unreadable"})`,
    );
}

/**
 * Commit every uncommitted path of `wt` to a keep ref parented at the tree's own HEAD, before the
 * tree is reset away from it. Quiet when the tree holds nothing; throws when the keep could not be
 * proven.
 */
export async function preserveUncommitted(exec: ExecFn, wt: string): Promise<void> {
  // FIRST, before a single read or write — ahead of even the porcelain scan: the location assertion
  // proves the repository git answers for is the tree it was handed. Ahead of the clean-tree quiet
  // return is the point — with an inherited `GIT_DIR` + `GIT_WORK_TREE` pair the porcelain read
  // would run in the OTHER tree, report it clean, and the function would return having kept nothing
  // while its caller resets this one. A hostile environment is refused whether or not this tree
  // holds anything to keep.
  await assertToplevel(exec, wt, preserveEnv(""), "preserve the uncommitted work of");
  const changed = await changedPaths(exec, wt);
  if (changed.length === 0) return;
  const head = (
    (await gitQuiet(exec, wt, ["rev-parse", "HEAD"], { timeout: 30_000 }))?.stdout ?? ""
  ).trim();
  // The keep is parented on the commit the fold diffs against; a tree not sitting at a named commit
  // has no history to join, and is refused rather than guessed at.
  if (!/^[0-9a-f]{40}$/.test(head))
    throw new SpecifyResetError(
      `could not preserve the uncommitted work of ${wt}: git would not name the commit the tree sits on`,
    );
  // A temp index OUTSIDE the tree, so staging never touches the one the caller's git reads and the
  // reset's `clean -fdx` has nothing of ours to take. The common dir is asked of git and proven
  // before a path is built from its words: a read that named somewhere else would put the index
  // (and the objects `git add` writes through it) outside the repository, where the keep survives
  // nowhere the re-entry can read.
  const common = (
    (
      await gitQuiet(exec, wt, ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
        timeout: 30_000,
      })
    )?.stdout ?? ""
  ).trim();
  let commonReal: string;
  try {
    commonReal = realpathSync(common);
  } catch {
    throw new SpecifyResetError(
      `could not preserve the uncommitted work of ${wt}: the common directory git named (${common === "" ? "nothing" : common}) is not there`,
    );
  }
  const index = uniqueIndexPath(commonReal);
  const env = preserveEnv(index);
  // FIRST thing before a single write: prove git answers for the tree it was handed and not for a
  // repository some inherited GIT_DIR names (the scrub above removed the variables, the assertion
  // proves the scrub held — an env copy that kept one would act on the other repository).
  await assertToplevel(exec, wt, env, "preserve the uncommitted work of");
  try {
    const staged =
      (await gitQuiet(exec, wt, ["-c", "core.excludesFile=/dev/null", "add", "-A", "--"], {
        env,
      })) !== undefined;
    const tree = (
      (await gitQuiet(exec, wt, ["-c", "core.excludesFile=/dev/null", "write-tree"], { env }))
        ?.stdout ?? ""
    ).trim();
    if (!staged || !/^[0-9a-f]{40}$/.test(tree))
      throw new SpecifyResetError(
        `could not preserve the uncommitted work of ${wt}: no tree could be written from it`,
      );
    const sha = (
      (
        await gitQuiet(exec, wt, [
          "commit-tree",
          tree,
          "-p",
          head,
          "-m",
          "lean: uncommitted work of a visit that never folded",
        ])
      )?.stdout ?? ""
    ).trim();
    if (!/^[0-9a-f]{40}$/.test(sha))
      throw new SpecifyResetError(
        `could not preserve the uncommitted work of ${wt}: no commit could be made from its tree`,
      );
    // ONE read of the temp index proves every path the visit changed — the additions and edits it
    // must hold, and the deletions and rename sources it must NOT. Per-path `cat-file -e` could only
    // ever ask "is it there", which is unanswerable for a deletion and turned a renamed residue into
    // a re-entry that failed forever.
    const held = await stagedPathsOf(exec, wt, env);
    if (held === undefined)
      throw new SpecifyResetError(
        `could not preserve the uncommitted work of ${wt}: the keep ${sha} could not be read back`,
      );
    for (const entry of changed) {
      const present = held.has(entry.path);
      if (present === mustExistInKeep(entry)) continue;
      throw new SpecifyResetError(
        mustExistInKeep(entry)
          ? `could not preserve the uncommitted work of ${wt}: the keep commit ${sha} does not hold ${entry.path}`
          : `could not preserve the uncommitted work of ${wt}: the keep commit ${sha} still holds ${entry.path}, which the visit removed`,
      );
    }
    const ref = preserveRefFor(wt);
    // Written by DELETE then CREATE. `update-ref` answers success for a move whose expected value
    // equals what the ref already holds, so one call cannot tell "the ref now names the keep" from
    // "the ref already named something and the move was a no-op I agreed to" — an earlier keep that
    // survived, or a stale ref of the same name, would read as this visit's proof. Deleting first and
    // creating from nothing makes every claim below a git action that had to happen. The keep is
    // deliberately NOT removed after the write-back: the fold's own commit is what makes the bytes
    // permanent, and the ref is the evidence they survived until then.
    await gitQuiet(exec, wt, ["update-ref", "-d", ref]);
    const written = await gitQuiet(exec, wt, ["update-ref", ref, sha, "0".repeat(40)]);
    const now = ((await gitQuiet(exec, wt, ["rev-parse", ref]))?.stdout ?? "").trim();
    if (written === undefined || now !== sha)
      throw new SpecifyResetError(
        `could not preserve the uncommitted work of ${wt}: the keep ref ${ref} does not name ${sha}`,
      );
  } finally {
    await exec("rm", { argv: ["-f", index], cwd: wt, timeout: 30_000 }).catch(() => undefined);
  }
}

/** The keep this tree's previous visit left, or `undefined` when nothing waits. A keep whose commit
 *  no longer names a tree is no keep at all: the ref is dropped and the re-entry proceeds at base. */
export async function readPreservedKeep(exec: ExecFn, wt: string): Promise<string | undefined> {
  const ref = preserveRefFor(wt);
  const sha = (
    (await gitQuiet(exec, wt, ["rev-parse", ref], { timeout: 30_000 }))?.stdout ?? ""
  ).trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) return undefined;
  const tree = (
    (await gitQuiet(exec, wt, ["cat-file", "-p", `${sha}^{tree}`], { timeout: 30_000 }))?.stdout ??
    ""
  ).trim();
  if (tree === "") {
    await gitQuiet(exec, wt, ["update-ref", "-d", ref]);
    return undefined;
  }
  return sha;
}

/** `git ls-tree -r <rev>`: every path the rev's tree holds, mapped to its blob sha. `blob:<sha>`
 *  for a mode-only change. One read per tree, not one process per path; `undefined` when git
 *  refused to name the tree at all. */
async function treePaths(
  exec: ExecFn,
  wt: string,
  rev: string,
): Promise<Map<string, string> | undefined> {
  const r = await gitQuiet(exec, wt, ["ls-tree", "-r", "-z", rev], {
    timeout: 60_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (r === undefined) return undefined;
  const out = new Map<string, string>();
  for (const rec of r.stdout.split("\0")) {
    if (rec === "") continue;
    // `<mode> <type> <sha>\t<path>`
    const meta = rec.split("\t");
    if (meta.length < 2) continue;
    const path = meta[1] ?? "";
    if (path === "") continue;
    out.set(path, meta[0] ?? "");
  }
  return out;
}

/** A path the bytes on the tree do not match, in the message's words. */
function missingBytesError(wt: string, missing: string[]): SpecifyResetError {
  return new SpecifyResetError(
    `could not put the kept work of ${wt} back on the tree: ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ` (+${String(missing.length - 5)} more)` : ""} ${missing.length === 1 ? "does" : "do"} not match the keep`,
  );
}

/**
 * Put the kept tree's bytes back on the worktree as its OWN uncommitted work: the tree is reset to
 * `baseSha` first — the state provisioning just made — and then the keep's paths are checked out of
 * the keep commit. The keep commit itself is left in place: it is the evidence the bytes survived,
 * and the visit's own fold commits the same paths next. Deleting the ref here would destroy the
 * proof before the fold could be seen keeping the bytes.
 *
 * The lists come from `ls-tree` of the KEEP against the BASE, never `diff HEAD <sha>` — a diff
 * reports only paths whose bytes differ, so a path it drops is never checked out, and a deletion it
 * drops leaves the file the visit deleted sitting on the tree for the fold to re-commit. Paths the
 * keep holds and the base does not are checked out; paths the base holds and the keep does not are
 * DELETED from the tree (tracked files via `git rm`, anything still sitting there is removed) — a
 * write-back that only ever added would make the fold re-commit files the dead visit deleted as
 * restorations. A checkout whose exit status is green but whose bytes are absent is the failure this
 * function exists to refuse, so every restored path is re-read from the keep's tree afterwards, and
 * the unstage result is checked: a keep that cannot be put back fails the re-entry rather than
 * letting it proceed over bytes it just destroyed.
 *
 * `--literal-pathspecs` everywhere a kept path reaches argv: kept paths are child-authored text, and
 * a path that reads as a glob would act on files nobody wrote.
 *
 * Throws when the tree would not take the bytes: a re-entry that cannot put the work back is not a
 * re-entry that may proceed over an empty tree.
 */
export async function writeBackKeepTree(
  exec: ExecFn,
  wt: string,
  sha: string,
  baseSha: string,
): Promise<void> {
  // FIRST, before a single path is checked out or removed: prove git answers for the tree it was
  // handed, under the same scrubbed env — a write-back that acted on the repository an inherited
  // GIT_DIR named would delete files in somebody else's tree.
  await assertToplevel(exec, wt, preserveEnv(""), "put the kept work of");
  const keep = await treePaths(exec, wt, `${sha}^{tree}`);
  const base = await treePaths(exec, wt, `${baseSha}^{tree}`);
  if (keep === undefined || base === undefined)
    throw new SpecifyResetError(
      `could not put the kept work of ${wt} back on the tree: the keep ${sha} or the base ${baseSha} could not be listed`,
    );
  // The keep's OWN state — the residue preserveUncommitted proved when it wrote the commit — as
  // whole-tree reads: the paths the keep added over the base, the paths it deleted under it, and
  // the paths it changed in place (bytes or mode; `ls-tree` carries the mode and blob per path).
  // Byte-identical paths are deliberately absent: the reset already put their bytes on the tree,
  // and `diff`/porcelain would have dropped them here too — that is why the lists come from the
  // trees, not from a diff of HEAD against the keep, which silently loses exactly those paths.
  const added = [...keep.keys()].filter((p) => !base.has(p));
  const deleted = [...base.keys()].filter((p) => !keep.has(p));
  const changed = [...keep.keys()].filter((p) => base.has(p) && base.get(p) !== keep.get(p));
  // Pathspec magic (`:(literal)`) rather than the `--literal-pathspecs` option: `checkout <treeish>
  // -- <path>` and `rm` accept no such option, and a child-authored path that reads as a glob
  // (`*`, `[a-z]`) would otherwise act on files nobody wrote.
  const literal = (paths: string[]): string[] => paths.map((p) => `:(literal)${p}`);
  const restore = [...added, ...changed];
  if (restore.length > 0) {
    // `-f`: the tree sits at the base after the reset, and the bytes the checkout writes must win
    // over whatever the reset left at those paths — a refusal here would be the reset's bytes
    // surviving, which is the loss this whole module exists to prevent.
    const done = await gitQuiet(exec, wt, ["checkout", "-f", sha, "--", ...literal(restore)]);
    if (done === undefined)
      throw new SpecifyResetError(`could not put the kept work of ${wt} back on the tree`);
  }
  if (deleted.length > 0) {
    // First from the INDEX (`git rm --cached`: a tracked file must be gone from the index or the
    // fold re-commits it), then from DISK with plain `rm -f`. A second `git rm -f` is NOT the disk
    // pass: after the cached pass the path is gone from the index, and `git rm` answers 0 while
    // leaving the file on disk for a path it no longer tracks — the residue the fold would
    // re-commit as a restoration. `rm -f` has no index precondition: it takes the bytes, and the
    // proof below is the verdict. `--ignore-unmatch` on the index pass because a submodule gitlink
    // is listed by ls-tree and is not a removable path.
    const untracked = await gitQuiet(exec, wt, [
      "rm",
      "-f",
      "--cached",
      "--ignore-unmatch",
      "--",
      ...literal(deleted),
    ]);
    if (untracked === undefined)
      throw new SpecifyResetError(
        `could not drop the files the kept visit deleted from the index of ${wt}: ${deleted.slice(0, 5).join(", ")}`,
      );
    // The disk pass is a FILESYSTEM unlink, not another `git rm`: after the cached pass the path is
    // gone from the index, and `git rm` answers 0 while leaving the file on disk for a path it no
    // longer tracks — the residue the fold would re-commit as a restoration. A pathspec-quoted
    // `:(literal)…` is meaningless to `rm` (it is a path with those characters), so the unlink
    // takes the RAW names: they came from `ls-tree`, which prints them verbatim.
    const removed = await exec("rm", {
      argv: ["-f", "--", ...deleted],
      cwd: wt,
      timeout: 60_000,
    }).catch(() => undefined);
    if (removed === undefined)
      throw new SpecifyResetError(
        `could not remove the files the kept visit deleted from ${wt}: ${deleted.slice(0, 5).join(", ")}`,
      );
  }
  // Prove the BYTES, not the exit status: git answers 0 for a checkout it was merely willing to
  // make. Every path the keep added over the base must now sit on the tree — and no path the keep
  // removed may still be there. A keep whose bytes are absent is exactly the sabotage this catches
  // before the fold reads an empty tree and calls the attempt empty.
  const proof = await keepProof(exec, wt, keep, restore, deleted);
  if (proof !== undefined) {
    if (proof.length > 0) throw missingBytesError(wt, proof);
  } else {
    // A whole-tree read git refused is not an empty list standing in for a verified tree: a
    // write-back that cannot be proven is a write-back that did not happen.
    throw new SpecifyResetError(
      `could not prove the kept work of ${wt} came back: the tree could not be read`,
    );
  }
  const staged = (
    (await gitQuiet(exec, wt, ["diff", "--cached", "--name-only"], { timeout: 60_000 }))?.stdout ??
    ""
  )
    .split("\n")
    .filter((l) => l !== "");
  // A keep that came back as nothing but staged bytes is the same shape as one that came back as
  // nothing at all to the fold's read of the WORKING tree; unstage so the fold sees a plain dirty
  // tree exactly as a live child leaves one. Scoped to the paths the index itself reports — a bare
  // `reset HEAD` would take the whole index, including bytes staged before this keep existed — and
  // the result is checked: an unstage that did not happen leaves staged bytes the fold would claim
  // as its own.
  if (staged.length > 0) {
    const unstaged = await gitQuiet(exec, wt, ["reset", "-q", "HEAD", "--", ...literal(staged)]);
    if (unstaged === undefined)
      throw new SpecifyResetError(
        `could not unstage the kept work on the tree of ${wt}: the fold would read staged bytes as its own`,
      );
  }
}

/**
 * The write-back's byte proof, as the list of paths that failed (the caller owns the error). Two
 * batched whole-tree reads, never a process per path:
 *
 *   - the INDEX (`git ls-files -z`) — a restored path git does not track is a `checkout` that wrote
 *     nothing (a checkout stages what it writes, so presence in the index IS the bytes arriving);
 *     and a deleted path the index still tracks is a `git rm` that missed, the fold would re-commit
 *     it as a restoration.
 *   - the WORKING BYTES (`git status --porcelain=v1 -z`) — the restored path must still read as the
 *     tree's own uncommitted work the way a live child leaves it: tracked and, unless the keep's
 *     bytes happen to equal HEAD's, reported dirty. A path neither dirty nor byte-equal-to-keep is
 *     unknowable here and is left to the fold, which reads the tree itself.
 *
 * `undefined` when a read git refused leaves the proof unknowable — never an empty list standing in
 * for an unread tree.
 */
async function keepProof(
  exec: ExecFn,
  wt: string,
  keep: Map<string, string>,
  restore: string[],
  deletePaths: string[],
): Promise<string[] | undefined> {
  const indexed = await gitQuiet(exec, wt, ["ls-files", "-z"], {
    timeout: 60_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  const status = await gitQuiet(exec, wt, ["status", "--porcelain=v1", "-z", "--untracked=all"], {
    timeout: 60_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (indexed === undefined || status === undefined) return undefined;
  const tracked = new Set(indexed.stdout.split("\0").filter((p) => p !== ""));
  const dirty = new Set<string>();
  const fields = status.stdout.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const rec = fields[i];
    if (rec === undefined || rec.length < 4) continue;
    const xy = rec.slice(0, 2);
    if (xy[0] === " " && xy[1] === " ") continue;
    if (xy[0] === "R" || xy[0] === "C") i++; // consume the source field; its path is not this question
    dirty.add(rec.slice(3));
  }
  const missing: string[] = [];
  for (const p of restore) {
    // A path the keep does not even hold could never have been restored honestly; a path the index
    // does not track is a checkout that wrote nothing.
    if (!keep.has(p) || !tracked.has(p)) missing.push(p);
  }
  for (const p of deletePaths) {
    if (tracked.has(p)) missing.push(p);
  }
  return missing;
}
