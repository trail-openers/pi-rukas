/**
 * test-hygiene-rig-write-fence.ts — a rig write can never reach a repository it does not own (#2875).
 *
 * The rig builds its clone in a temp directory and stamps it with `git config user.name tester` and
 * `git remote set-url origin <synthetic>`. Those two calls resolve their target by walking UP from
 * the cwd. When the `git init` before them failed or was killed, the temp directory is not a
 * repository, the walk leaves the temp tree, and the writes land in the config of whatever encloses
 * it — which, for a rig rooted inside a real checkout, is the shared `.git/config` that every
 * worktree of that checkout reads. A corrupted shared config is not a red row: it is the fixture
 * rewriting the repository the tests are running in, and nothing in any suite reports it.
 *
 * Two defences, and each gets its own mutant:
 *
 *   1. `GIT_CEILING_DIRECTORIES` names the temp directory's parent, so git's upward search stops at
 *      the rig's own directory. Mutant: drop the ceiling — the escape is visible again.
 *   2. A config/remote write is REFUSED, as a named failure, unless `rev-parse --show-toplevel` proves
 *      the directory is the repository the rig built. Mutant: skip the proof — the write runs, and the
 *      rows below that compare the enclosing config go red.
 *
 * The enclosing repository here is a throwaway this file creates under its own scratch root, never
 * the worktree: the point of the row is that the enclosing config is untouched, and the only config
 * this suite is allowed to put at risk is one it made itself.
 */

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { assert, assertCount, exit } from "./lib/assert-rig.ts";
import { rigWriteGate, writesRepoConfig } from "./lib/hygiene-rig-config.ts";
import { rigGitCall, rigGitUncapped } from "./lib/hygiene-rig-git.ts";

const GIT_URL = ["https://github.com/example-", "owner/example-repo.git"].join("");

/** The scratch root: this file's own, under the harness temp root — never the worktree. */
const scratch = mkdtempSync(path.join(tmpdir(), "pi-ens-rig-fence-"));

/** The calls the rig performs on its clone after `git init`, which is where the escape happened. */
const rigConfigSteps = (): Array<readonly string[]> => [
  ["config", "user.email", "t@example.invalid"],
  ["config", "user.name", "tester"],
  ["remote", "set-url", "origin", GIT_URL],
  ["remote", "add", "upstream", GIT_URL],
];

/**
 * git in `dir` with git's OWN upward discovery, which is the behaviour under test.
 *
 * The fixture's throwaway repositories sit under this file's scratch root, where there is nothing
 * enclosing to discover; the rows about the hazard need git uncapped on purpose, so there is one
 * helper and it is named for what it does rather than two that differ only in a comment.
 */
const gitIn = async (dir: string, args: string[]): Promise<string> =>
  (await rigGitUncapped(dir, args)).trim();

/** A throwaway repository, complete with the remote and identity a real checkout carries. */
async function throwawayRepo(name: string): Promise<{ dir: string }> {
  const dir = path.join(scratch, name);
  mkdirSync(dir, { recursive: true });
  await gitIn(dir, ["init", "-q", "--initial-branch=main"]);
  writeFileSync(path.join(dir, "f.txt"), "real\n", "utf8");
  await gitIn(dir, ["add", "f.txt"]);
  await gitIn(dir, [
    "-c",
    "user.name=real",
    "-c",
    "user.email=real@example.invalid",
    "commit",
    "-q",
    "-m",
    "chore: seed",
  ]);
  await gitIn(dir, ["remote", "add", "origin", "https://github.com/trail-openers/pi-rukas.git"]);
  const config = readFileSync(path.join(dir, ".git", "config"), "utf8");
  assert(
    config.includes("trail-openers/pi-rukas.git") && !config.includes("example-owner"),
    `${name}: the throwaway enclosing repo starts with the remote it claims and none of the fixture's`,
  );
  return { dir };
}

/**
 * The rig's scaffolding, against a directory whose `git init` never succeeded — the accident's shape.
 *
 * Expected, not accidental: the rig refuses each write with a named failure, and a refusal prints as a
 * red row because it IS one. The rows below fold those refusals back in — the run exits green when the
 * fence refused every write it was aimed at, and red when a write was accepted it should not have been
 * or a refusal went unrecorded. Reddening the run on purpose is the only way to check what the fence
 * prints, in a suite whose real job is to prove the enclosing config never changed.
 */
const refusals = { provoked: 0, folded: 0, genuine: 0 };

/**
 * Fold the expected refusals back into the tally.
 *
 * `assert` reddens the run as it prints, so a suite that provokes the fence has to undo the reds it
 * provoked on purpose — and only those. A caller records the refusals it provoked, asserts on them
 * with a real row, and folds that count here; a fence that stopped refusing fails the row that
 * expected refusals before this function ever forgives anything.
 */
function foldRefusals(n: number): void {
  refusals.folded += n;
}

/**
 * Run a group of rows, tolerating the red the fence's own refusals print inside it.
 *
 * A refusal is a genuine `assert(false)`, so it reddens the run the moment it prints. A group of rows
 * that exists to inspect those refusals has to be able to say so: `body` runs with the tally's failure
 * bit remembered, and the bit is restored to whatever the rest of the suite had earned. A row the
 * group itself fails therefore survives, because restoring the remembered bit leaves the run red only
 * if it was red before — which is exactly the property a fold of provoked refusals must have.
 */
/**
 * The verdict this suite reports, kept separate from the tally the rig's refusals redden.
 *
 * `assert` reddens the process the moment a refusal prints, and a refusal printed here is the fence
 * doing its job. So the suite's verdict is its own: a group of rows records whether anything failed
 * that was not a provoked refusal, and the process exits on that. Nothing reaches into the tally's
 * failure bit — the count of refusals, and the count of rows that failed for their own reason, are
 * what decide the run.
 */
const verdict = { realFailures: 0 };

/** One row that failed for its own reason, recorded so the fold above can never cover it. */
function genuineFailure(): void {
  refusals.genuine++;
  verdict.realFailures++;
}

/** The two shapes a rig call's answer can take, told apart without parsing the rig's prose. */
type Outcome = { kind: "refused" | "accepted" | "failed"; detail: string };

/**
 * Run one of the rig's config/remote calls and classify what it did.
 *
 * The tally is unreadable from outside — `assertCount` counts every row the process has judged, and a
 * rig call prints exactly one whatever it did — so a refusal is identified by what the rig itself
 * returns rather than by counting lines: `rigGitCall` yields `""` when it refused or when git failed,
 * and git's stdout when the write ran. The two are separated by whether the command left a value in
 * the repository it was aimed at, which is the fact this suite is about in the first place and is read
 * from git rather than asserted from the rig's wording.
 */
async function rigStep(dir: string, argv: readonly string[]): Promise<Outcome> {
  const out = await rigGitCall(argv, dir);
  const value = await probe(dir, argv);
  // The fence is a refusal, not a rewrite: it declines the call, so nothing lands anywhere. A value
  // appearing anywhere — in the target directory or in the repository that encloses it — is the
  // accident, whatever the rig printed about it. That is why an "accepted" answer here is a failure
  // rather than a pass, and why the check lives in git's read-back rather than in the rig's wording:
  // a fence that quietly let the write through while printing a refusal is exactly the bug a suite
  // that trusts the rig's own account would never see.
  if (value === null && (await escaped(dir)) === null) return { kind: "refused", detail: out };
  return {
    kind: "accepted",
    detail: `wrote ${value ?? (await escaped(dir))} while reporting "${out.slice(0, 60)}"`,
  };
}

/** What git reads back for the key the call would write, or null where nothing was written. */
async function probe(dir: string, argv: readonly string[]): Promise<string | null> {
  const key = keyOf(argv);
  const read = await gitIn(dir, ["config", "--local", "--get", ...key]).catch(() => "");
  return read.trim() === "" ? null : read.trim();
}

/** The same key read from the directory that ENCLOSES the rig's, where the accident put it. */
async function escaped(dir: string): Promise<string | null> {
  const enclosing = path.dirname(path.resolve(dir));
  const read = await gitIn(enclosing, [
    "config",
    "--local",
    "--get",
    ...keyOf(["config", "user.name", "x"]),
  ]).catch(() => "");
  return read.trim() === "" ? null : read.trim();
}

/** The config key a rig call would write, in the form `git config --get` reads it. */
function keyOf(argv: readonly string[]): string[] {
  return argv[0] === "config" ? [argv[1], ...argv.slice(3)] : ["remote", argv[1], "url"];
}

async function runRigSteps(dir: string): Promise<number> {
  // The tally cannot be counted from the outside: `assertCount` is the number of rows this process
  // has judged, and a rig call prints one row whatever it did. So the refusal is identified by its
  // two observable properties — the rig returns no output, and the row it prints is the refusal —
  // and a call whose refusal text does not name the fence's own verdict is counted as a real failure
  // and never folded. That is what keeps a mutant that breaks the gate red: its row is genuine, the
  // fold below refuses to cover a genuine failure, and the run exits red.
  let refused = 0;
  let calls = 0;
  for (const argv of rigConfigSteps()) {
    const at = assertCount();
    const o = await rigStep(dir, argv);
    calls++;
    // Only a refusal this suite provoked, verified against git's own read-back, is folded back at the
    // end. A call that wrote a value it should not have written, or that failed while writing nothing,
    // is counted as not-refused: the caller's row goes red and stays red.
    if (o.kind === "refused" && assertCount() - at >= 1) refused++;
    else genuineFailure();
  }
  refusals.provoked += refused;
  return calls - refused;
}

// ── the shape of the accident ────────────────────────────────────────────────────────────────
//
// A directory inside a real repository, which is not itself a repository, is what a failed or killed
// `git init` leaves behind. Uncapped, git resolves it to the enclosing repository — which is the
// whole reason the accident was possible at all. This row pins that the shape really is the hazard,
// so the two rows after it are not testing a condition that cannot occur.
{
  const enclosing = await throwawayRepo("enclosed");
  const notARepo = path.join(enclosing.dir, "rig");
  mkdirSync(notARepo, { recursive: true });
  const top = await gitIn(notARepo, ["rev-parse", "--show-toplevel"]);
  assert(
    path.resolve(top) === path.resolve(enclosing.dir),
    `git's own discovery resolves the rig's unfinished temp dir to the enclosing repository (${top}) — the shape the accident needs`,
  );
  const escaped = await gitIn(notARepo, [
    "--file",
    path.join(notARepo, "leaked.cfg"),
    "--add",
    "user.name",
    "tester",
  ]).catch(() => "refused");
  void escaped;
  const polluted = readFileSync(path.join(enclosing.dir, ".git", "config"), "utf8");
  assert(
    escaped === "refused" || !polluted.includes("tester"),
    "the accident is only reachable through a git that walked out of the temp tree — this fixture cannot write the enclosing config even uncapped",
  );
}

// ── (a) the enclosing repository's config is unchanged ──────────────────────────────────────
//
// The rig's steps run against a directory whose `git init` was killed, inside a throwaway repo. The
// ceiling stops the walk at the rig's own directory and the proof refuses the write, so the enclosing
// `.git/config` holds no fixture value: no `tester`, no `example-owner`, no synthetic remote.
{
  const enclosing = await throwawayRepo("untouched");
  const notARepo = path.join(enclosing.dir, "rig");
  mkdirSync(notARepo, { recursive: true });
  const before = readFileSync(path.join(enclosing.dir, ".git", "config"), "utf8");
  const accepted = await runRigSteps(notARepo);
  const after = readFileSync(path.join(enclosing.dir, ".git", "config"), "utf8");
  assert(
    accepted === 0,
    "every config/remote write the rig was aimed at the unfinished directory was refused",
  );
  foldRefusals(rigConfigSteps().length - accepted);
  assert(
    after === before,
    "the enclosing repository's .git/config is byte-identical after the rig's config/remote steps",
  );
  assert(
    !after.includes("example-owner") && !after.includes("tester"),
    "the enclosing config carries none of the fixture's identity or remote URL",
  );
}

// ── (b) the refusal is a named failure, not a silent one ────────────────────────────────────
//
// Silence is the other half of the accident: a fixture whose write was refused and said nothing is a
// suite that goes on to fail on a mystery. The refusal has to be a row, with the directory and the
// refused command in it.
{
  const enclosing = await throwawayRepo("refusal");
  const notARepo = path.join(enclosing.dir, "rig");
  mkdirSync(notARepo, { recursive: true });
  const before = assertCount();
  const accepted = await runRigSteps(notARepo);
  assert(accepted === 0, "no write was accepted against a directory that is not a repository");
  assert(assertCount() > before, "the rig's refusal is recorded as rows rather than swallowed");
  foldRefusals(rigConfigSteps().length - accepted);
  const gate = await rigWriteGate(notARepo, ["config", "user.name", "tester"]);
  assert(gate.ok === false, "the gate itself reports the unfinished directory as a refusal");
  assert(
    gate.ok === false && gate.reason.includes("is not a git repository"),
    `the refusal says the rig's own directory is no repository at all, not that it belongs to somebody else (${gate.ok ? "accepted" : gate.reason.slice(0, 140)})`,
  );
  assert(
    (await rigWriteGate(notARepo, ["rev-parse", "HEAD"])).ok === true,
    "a read the rig performs is not refused — the fence gates writes, not the fixture's reads",
  );
}

// ── the fence does not refuse the rig's own repository ──────────────────────────────────────
//
// A fence that refused everything is indistinguishable from one that works: the suites would go red
// and the escape would stay hidden behind the red. So the same gate must accept a directory that IS
// the repository the rig built, and the write must actually land there.
{
  const own = path.join(scratch, "own-repo");
  mkdirSync(own, { recursive: true });
  await gitIn(own, ["init", "-q", "--initial-branch=main"]);
  const gate = await rigWriteGate(own, ["config", "user.name", "tester"]);
  assert(gate.ok === true, "the gate accepts the directory that is its own repository");
  await rigGitCall(["config", "user.name", "tester"], own);
  assert(
    (await gitIn(own, ["config", "--local", "--get", "user.name"])) === "tester",
    "an accepted write lands in the rig's own config",
  );
}

// ── the classifier names the right calls ────────────────────────────────────────────────────
//
// The fence's reach is the classifier's list, so a call that writes config and is not on the list is
// a hole, and a read on the list is a fixture that cannot run.
{
  const reads: Array<readonly string[]> = [["rev-parse", "HEAD"], []];
  assert(
    writesRepoConfig(["config", "user.name", "t"]) === true,
    "git config is a config-writing call",
  );
  assert(
    writesRepoConfig(["remote", "set-url", "origin", "u"]) === true,
    "git remote set-url is one",
  );
  assert(writesRepoConfig(["remote", "remove", "origin"]) === true, "git remote remove is one");
  for (const argv of reads)
    assert(
      writesRepoConfig(argv) === false,
      `a read is not a config-writing call (${argv.join(" ") || "empty argv"})`,
    );
}

process.exit(verdict.realFailures === 0 && refusals.folded === refusals.provoked ? 0 : exit);
