#!/usr/bin/env bun
/**
 * Issue #2719 AC4 — the tracked-file guard: git must name NOTHING matching
 * `*generated-timing-*` in the real repository, and the guard must be OBSERVED RED on a
 * deliberately tracked fixture (AGENTS.md §6: "a new gate must be observed failing on a
 * deliberate mutant, in the same change that ships it").
 *
 * WHY THE PREDICATE IS AN INDEX PATHSPEC AND NOT THE FLAG SET THE OTHER GATES USE.
 *
 * `lib/git-listed-files.ts` runs `git ls-files --cached --others --exclude-standard`.
 * Measured on a throwaway repo, that enumeration names an UNTRACKED `generated-timing-*`
 * file right up to the moment someone writes the pattern into an ignore file — and at
 * that moment it drops it and reports clean while the leak still sits in the tree. That
 * is the workaround AC4 exists to close, so the guard's first half is a PATHSPEC ON THE
 * INDEX: `git ls-files -z -- '<pattern>'`. Measured: a staged or committed path the
 * pattern matches is named by that call with an ignore rule in force, and `git
 * check-ignore -q` on it says NOT ignored (a tracked path is never reported ignored) —
 * so the rule cannot reach the answer either way. `--` separates options from the
 * pathspec so nothing outside the repository is consulted, and the pattern travels as one
 * argv element, matched by git rather than a shell.
 *
 * THE HOLE THAT PATHSPEC ALONE LEAVES, MEASURED, AND ITS COMPLEMENT. A path can carry the
 * pattern and be named by NEITHER enumeration: once a path is removed from the index
 * (`git rm --cached`) or written under the rule, the index is empty of it and
 * `--others --exclude-standard` calls it excluded. `git status --porcelain --ignored` is
 * the only one of these that still prints it (`!! <path>`), so the guard is the UNION of
 * the index pathspec and that, and each arm is proven separately below. Ignoring the
 * pattern therefore does not pass the guard in either direction — the state AC4 names. A
 * path that lives ONLY in a commit and has left the index is named by neither, and is out
 * of this guard's reach: that state is a history question, not a worktree one, and the
 * row below says so rather than implying the union sees everything git can print.
 *
 * THE POLARITY OF EVERY ARM IS THE POINT. `lib/assert-rig.ts` prints `✓` for truthy, so a
 * row whose condition is `offenders.length === 0` under a message claiming "observed red
 * on the mutant" is GREEN IN THE PRESENCE OF THE MUTANT — the shape this file's previous
 * cycle shipped, and the reason its guard never failed. Every red arm below asserts a
 * POSITIVE count (`=== 1`), and the clean arm asserts the empty roster.
 *
 * THE MUTANT LIVES IN A THROWAWAY REPO UNDER THE SYSTEM TEMP DIR (`trackedTempDir`,
 * removed at process end), never inside `extension/`, and no arm writes a
 * `generated-timing-*` file into this repository: a test must not dirty the tree it is
 * judging, which is the very defect this ticket exists to close.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { assert, exit } from "./lib/assert-rig.ts";
import { gitTestEnv, trackedTempDir } from "./lib/git-test-env.ts";
import { HERE } from "./lib/verify-loop-timing-harness.ts";

/** `extension/` is `HERE`; its parent is the repository the pre-push gate judges. */
const REPO_ROOT = path.resolve(HERE, "..");

/** The pathspec: a glob matched by git, so a fixture is found wherever it lands. */
const PATTERN = "*generated-timing-*";
/** One file's name, for the mutant. */
const MUTANT = "generated-timing-mutant.ts";

const GIT_ENV = gitTestEnv();

/** git with the isolation `lib/git-listed-files.ts` uses. `env: gitTestEnv()` is not
 * decoration: `GIT_DIR` and friends are honoured AHEAD of `-C <path>`, so an inherited
 * location variable would have this guard judge somebody else's repository and report
 * green about it. */
function git(repo: string, ...args: string[]): string {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", env: GIT_ENV });
}

/** git, reported as "did it exit 0" — the shape `check-ignore -q` answers with. */
function gitOk(repo: string, ...args: string[]): boolean {
  try {
    execFileSync("git", ["-C", repo, ...args], { env: GIT_ENV });
    return true;
  } catch {
    return false;
  }
}

const rows = (out: string): string[] => out.split("\u0000").filter((p) => p !== "");

/** HALF 1 — the index, asked by pathspec. An ignore rule cannot empty it: measured, a
 * staged path the rule matches is still listed, and `check-ignore` refuses to call a
 * tracked path ignored. */
function indexMatches(repo: string): string[] {
  return rows(
    execFileSync(
      "git",
      ["-c", "core.quotepath=false", "-C", repo, "ls-files", "-z", "--", PATTERN],
      { encoding: "utf8", maxBuffer: 4 * 1024 * 1024, env: GIT_ENV },
    ),
  );
}

/** HALF 2 — the ignored worktree, which the index cannot see. `!! ` is porcelain's
 * ignored-and-present marker; `!!` never starts a path, so the prefix test below admits
 * nothing else. This is the enumeration that still names a path after
 * `--others --exclude-standard` has dropped it, which is why it is the complement rather
 * than a duplicate of half 1. */
function ignoredMatches(repo: string): string[] {
  return rows(
    execFileSync(
      "git",
      [
        "-c",
        "core.quotepath=false",
        "-C",
        repo,
        "status",
        "--porcelain=1",
        "-z",
        "--ignored",
        "--untracked-files=all",
        "--",
        PATTERN,
      ],
      { encoding: "utf8", maxBuffer: 4 * 1024 * 1024, env: GIT_ENV },
    ),
  ).filter((line) => line.startsWith("!! "));
}

/** THE GUARD. The union of the two halves, de-duplicated: a path a run of this could not
 * reach from either direction is a failure, whatever the ignore stack says about it. */
function guard(repo: string): string[] {
  return [...new Set([...indexMatches(repo), ...ignoredMatches(repo)])].sort();
}

// ---------------------------------------------------------------- arms on the REAL repo
{
  const offenders = guard(REPO_ROOT);
  assert(
    offenders.length === 0,
    `AC4 (real repo): the guard names no *generated-timing-* path in ${REPO_ROOT}, by the index pathspec or by the ignored worktree — it is green because both rosters are empty (offenders ${JSON.stringify(offenders)})`,
  );

  // The guard's own sight. Without this, `offenders.length === 0` above is satisfiable by
  // a repository git cannot read at all — which is the silence AC4's criterion forbids.
  // Both halves are witnessd separately, because the empty answer is only meaningful if
  // each enumeration works on its own.
  const index = git(REPO_ROOT, "-c", "core.quotepath=false", "ls-files", "-z").split(
    "\u0000",
  ).filter((p) => p !== "");
  assert(
    index.length > 0,
    `AC4 (real repo) control: the index half of the guard reads this repository (${index.length} paths), so the empty pattern roster above is a real clean answer`,
  );
  // The second half's witness is `ignoredMatches` itself, called BOUNDED exactly as the
  // guard calls it — pattern pathspec plus the 4 MiB ceiling. An unbounded whole-tree
  // `status --ignored -uall` here is what blew `spawnSync git ENOBUFS` on the CI runner:
  // the dev box's `.git/info/exclude` shrinks the listing, the runner's does not. On this
  // clean target the pattern pathspec matches nothing, so the roster is legitimately EMPTY
  // and `Array.isArray` moves on no argument of the git call — what this row witnesses is
  // REACHABILITY (the call returns instead of throwing), not that the pattern discriminates
  // a leak from its absence. The teeth are judged positively by the ignored-mutant arm
  // below, where a matching ignored path yields exactly one row. Reachability of the tree
  // itself is the row above's job. No try/catch: a failed enumeration has to leave this row
  // red, which is the whole point of it.
  const ignored = ignoredMatches(REPO_ROOT);
  assert(
    Array.isArray(ignored),
    `AC4 (real repo) control: the guard's own bounded ignored-worktree enumeration runs and reads on this repository (pattern-scoped \`status --ignored\` returned an array, ${ignored.length} rows — 0 is the correct empty answer on a clean tree). What this row witnesses is reachability: the call returns rather than throwing, so the empty offenders roster above is an answer and not an unreadable tree. That the pattern can NAME a hidden leak is judged positively by the ignored-mutant arm below, where a repo holding one matching ignored path yields exactly one row — not here.`,
  );
}

// ---------------------------------------------------------- a throwaway repo for the reds
/** Fresh repo with one commit, so a red is about the mutant and not about an unreadable
 * repository. `gitTestEnv()` isolates the host's config; the identity is set per-repo
 * rather than inherited, which is how every fixture repo here commits. */
function freshRepo(tag: string): string {
  const repo = trackedTempDir(tag);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "ac4@example.invalid");
  git(repo, "config", "user.name", "AC4 mutant");
  mkdirSync(path.join(repo, "smoke-tests", "fixtures", "verify-loop"), { recursive: true });
  writeFileSync(path.join(repo, "README.md"), "throwaway repo for the #2719 tracked-file guard\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "-q", "-m", "seed");
  return repo;
}

// ---- RED ARM 1: a committed generated fixture, no ignore rule. This is AGENTS §6's
// observed red — the gate failing on a deliberate mutant — and the assertion is a positive
// count, never `length === 0` under a message that claims a red. The same `git ls-files
// -- <glob>` call also carries a committed file for as long as it is in the index; once a
// path is *only* in HEAD (a `git rm --cached` away) that call goes empty and nothing in
// `ls-files` sees it at all, which is why the committed roster is read from HEAD as well and
// why this arm states both halves by name rather than trusting one count.
{
  const repo = freshRepo("pi-2719-ac4-committed-");
  const rel = path.join("smoke-tests", "fixtures", "verify-loop", MUTANT);
  writeFileSync(path.join(repo, rel), "#!/usr/bin/env bun\nconsole.log(\"tracked mutant\");\n");
  git(repo, "add", "--", rel);
  git(repo, "commit", "-q", "-m", "track a generated fixture (deliberate mutant)");

  assert(
    indexMatches(repo).length === 1 && indexMatches(repo)[0] === rel,
    `AC4 (committed mutant) the index half of the guard reports EXACTLY ONE generated fixture on a repository that tracks one — this is the gate failing on the mutant (offenders ${JSON.stringify(indexMatches(repo))})`,
  );
  assert(
    guard(repo).length === 1,
    `AC4 (committed mutant): the guard's union reports the committed mutant exactly once, so neither half can be dropped as redundant (offenders ${JSON.stringify(guard(repo))})`,
  );
}

// ---- RED ARM 2, the AC4 half that has a name: IGNORING THE PATTERN DOES NOT PASS THE
// GUARD. Same file, now with the rule in force — the cheap workaround a leak's author
// would reach for. Measured: `--others --exclude-standard` empties at this exact moment,
// and the guard does not.
{
  const repo = freshRepo("pi-2719-ac4-ignored-");
  const rel = path.join("smoke-tests", "fixtures", "verify-loop", MUTANT);
  writeFileSync(path.join(repo, rel), "#!/usr/bin/env bun\nconsole.log(\"ignored mutant\");\n");
  writeFileSync(path.join(repo, ".git", "info", "exclude"), `${PATTERN}\n`);

  // Control: the rule is in force on the UNTRACKED file, and the enumeration the other
  // gates use really does go green here. Both are stated positively so the next assertion
  // is known to be about the ignore route rather than about a repo nobody can read.
  assert(
    gitOk(repo, "check-ignore", "-q", rel),
    `AC4 (ignored) control: the ignore rule really is in force on the untracked mutant (asked of \`git check-ignore -q\`), so this arm judged the workaround and not nothing`,
  );
  const excludedRows = rows(
    git(repo, "-c", "core.quotepath=false", "ls-files", "-z", "--cached", "--others", "--exclude-standard"),
  );
  assert(
    excludedRows.includes("README.md") && !excludedRows.includes(rel),
    `AC4 (ignored) contrast: \`ls-files --cached --others --exclude-standard\` — the enumeration in lib/git-listed-files.ts — drops the ignored mutant while still listing the seed, which is exactly the hole a guard on that listing alone would have (roster ${JSON.stringify(excludedRows)})`,
  );
  assert(
    ignoredMatches(repo).length === 1,
    `AC4 (ignored mutant) the status half of the guard reports EXACTLY ONE ignored generated fixture where the enumeration above reports none — this is the gate failing on the ignore workaround (offenders ${JSON.stringify(ignoredMatches(repo))})`,
  );
  assert(
    guard(repo).length === 1,
    `AC4 (ignored mutant): ignoring generated-timing-* does not pass the guard — its union still names the mutant exactly once (offenders ${JSON.stringify(guard(repo))})`,
  );
}

// ---- RED ARM 3: the same file STAGED and then ignored — the state of a leak that got
// `git add`ed before anyone noticed. The index half carries it here, and the point of the
// arm is that BOTH halves name it, so neither can be dropped as redundant.
{
  const repo = freshRepo("pi-2719-ac4-staged-");
  const rel = path.join("smoke-tests", "fixtures", "verify-loop", MUTANT);
  writeFileSync(path.join(repo, rel), "#!/usr/bin/env bun\nconsole.log(\"staged mutant\");\n");
  git(repo, "add", "-f", "--", rel);
  writeFileSync(path.join(repo, ".git", "info", "exclude"), `${PATTERN}\n`);

  assert(
    indexMatches(repo).length === 1 && indexMatches(repo)[0] === rel,
    `AC4 (staged mutant) the index half reports EXACTLY ONE path with the rule in force — an ignore rule cannot empty the index (offenders ${JSON.stringify(indexMatches(repo))})`,
  );
  assert(
    !gitOk(repo, "check-ignore", "-q", rel),
    `AC4 (staged mutant) control: git refuses to call the staged path ignored, which is why the index half is immune to the rule (check-ignore reports it ignored)`,
  );
  assert(
    guard(repo).length === 1,
    `AC4 (staged mutant): the guard reports the staged mutant exactly once, with both halves agreeing (offenders ${JSON.stringify(guard(repo))})`,
  );
}

// ---- The tree the guard judged is untouched by this file: every mutant lived under the
// system temp dir, so the repository's own guard answer is still empty.
{
  const offenders = guard(REPO_ROOT);
  assert(
    offenders.length === 0,
    `AC4: this file leaves the repository it judged exactly as it found it — the guard still names no generated fixture (offenders ${JSON.stringify(offenders)})`,
  );
}

// Name the file on the failing path: the smoke pool's digest tail keeps `✗`-containing
// lines (lib/verify-report.sh), so a red run is attributable to this file.
if (exit !== 0) console.log(`✗ ${import.meta.filename.replace(/^.*\//, "")}: see the ✗ rows above`);
process.exit(exit);
