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
 * Two defences, and this file says plainly WHICH one each mutant trips, because the first draft of
 * these rows claimed a pairing that measurement disproved:
 *
 *   1. `GIT_CEILING_DIRECTORIES` names the temp directory's parent, so git's upward search stops at the
 *      rig's own directory. This is the half that blocks the write: remove only the ceiling and the
 *      fixture's identity and remote URL appear in the enclosing config — rows below read that config
 *      back from git rather than trusting what the rig printed.
 *   2. A config/remote write is REFUSED, as a named failure, unless `rev-parse --show-toplevel` proves
 *      the directory is the repository the rig built. Its own case is a target that IS a repository but
 *      not the one the rig built — reached through a symlink, or nested below the rig's root — where no
 *      ceiling stops the write and only the identity comparison refuses it. The symlinked-view block
 *      below builds exactly that shape, with the ceiling in place, so removing only the proof reddens a
 *      row too.
 *
 * Measured, and the rows carry it: against an ordinary unfinished directory the two defences collapse
 * to one code path (the ceiling makes git answer "no repository", and the proof reports it), so a
 * ceiling-only removal used to be caught only by the config comparison. A claim that the proof alone
 * would have reddened there was wrong, and these rows no longer make it.
 *
 * The enclosing repository here is a throwaway this file creates under its own scratch root, never
 * the worktree: the point of the row is that the enclosing config is untouched, and the only config
 * this suite is allowed to put at risk is one it made itself. Uncapped git runs in this file only
 * through `uncappedWriteRejectedAsNotARepo`, which redirects its write to an absolute throwaway file.
 */

import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { assert, assertCount, exit } from "./lib/assert-rig.ts";
import {
  cappedToplevelAnswer,
  rigWriteGate,
  uncappedWriteRejectedAsNotARepo,
  writesRepoConfig,
} from "./lib/hygiene-rig-config.ts";
import { rigGitCall, rigGitUncapped } from "./lib/hygiene-rig-git.ts";
import { foldBalances, rigStep } from "./lib/rig-fence-probe.ts";
import { foldUnaccounted } from "./lib/rig-fold-ledger.ts";

const GIT_URL = ["https://github.com/example-", "owner/example-repo.git"].join("");

/** The scratch root: this file's own, under the harness temp root — never the worktree. */
const scratch = mkdtempSync(path.join(tmpdir(), "pi-ens-rig-fence-"));

/**
 * The calls the rig performs on its clone after `git init`, which is where the escape happened.
 *
 * Each is a call the fence must name a key for: `rigStep` reads the write back from git by that key, so
 * a step whose key the probe cannot derive is unverifiable and comes back NOT refused (see
 * `keyOf` in `rig-fence-probe.ts`). Keeping the list to four key-naming shapes is what makes `accepted`
 * mean "refused" in the rows below — the classifier's reach is wider than this list (`remote remove` is
 * a config write too) and gets its own rows in the classifier block.
 */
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

/**
 * Refusals this suite VERIFIED — each one confirmed by git's own read-back (nothing written to the
 * target or to the enclosing repository) rather than by the rig's account of itself. The fold may
 * forgive only what this counts, and the final row reconciles the two.
 */
let verified = 0;

/**
 * Run the rig's four config/remote writes against `dir` and account for every one of them.
 *
 * Returns NOTHING if all four were refused, and the reason for each that was not. The rows below assert
 * the returned list is empty rather than comparing a count to zero, because a count is what let an
 * earlier draft look green over a hole: `refused` and the ledger's `forgiven` could disagree and the
 * caller still saw the number it expected. An unverified step is therefore impossible to read as a
 * refusal, and the ledger can never be reconciled against a count that was never the truth.
 */
async function runRigSteps(dir: string): Promise<string[]> {
  // The rig's own refusals print inside the fold window; every row this loop judges is outside it, so a
  // call that wrote a value it should not have written reddens for real.
  const problems: string[] = [];
  for (const argv of rigConfigSteps()) {
    const step = await rigStep(dir, argv, gitIn);
    if (step.kind === "refused") verified++;
    else problems.push(`${argv.join(" ")}: ${step.kind} / ${step.detail.slice(0, 70)}`);
  }
  return problems;
}

// ── the shape of the accident ────────────────────────────────────────────────────────────────
//
// A directory inside a real repository which is not itself a repository is what a failed or killed
// `git init` leaves behind. This block runs a config write at that directory as git would run it with
// NO ceiling, redirected to an absolute throwaway file so nothing can be damaged. It is the ceiling
// mutant, observed rather than asserted: uncapped git resolves the unfinished directory to the
// enclosing repository and writes successfully, while the gate refuses the same call. Both answers are
// pinned, because a fixture that could not reproduce the accident proves nothing about the defence that
// stops it — and the first draft's row here claimed the accident was unreachable and passed vacuously.
{
  const enclosing = await throwawayRepo("enclosed");
  const notARepo = path.join(enclosing.dir, "rig");
  mkdirSync(notARepo, { recursive: true });
  const before = readFileSync(path.join(enclosing.dir, ".git", "config"), "utf8");

  const top = await gitIn(notARepo, ["rev-parse", "--show-toplevel"]);
  assert(
    path.resolve(top) === path.resolve(enclosing.dir),
    `git's own discovery resolves the rig's unfinished temp dir to the enclosing repository (${top}) — the shape the accident needs`,
  );

  const escapeAttempt = await uncappedWriteRejectedAsNotARepo(
    notARepo,
    path.join(notARepo, "leaked.cfg"),
  );
  assert(
    escapeAttempt.code === 0 && escapeAttempt.stderr === "",
    `uncapped, the config write SUCCEEDS against the unfinished directory — this is the accident the fence exists to stop (${JSON.stringify(escapeAttempt)})`,
  );
  assert(
    readFileSync(path.join(enclosing.dir, ".git", "config"), "utf8") === before,
    "and the probe left the enclosing .git/config byte-identical, because --file redirects the write to a throwaway",
  );

  const capped = await rigStep(notARepo, ["config", "user.name", "tester"], gitIn);
  if (capped.kind === "refused") verified++;
  assert(
    capped.kind === "refused",
    `capped, the rig runs no git at all against the unfinished directory and nothing lands anywhere (${capped.detail.slice(0, 80)} / ${capped.kind})`,
  );
  // The same write with git's global options in front of it. The classifier used to read argv[0], saw
  // `-c` and called it a read — the fence never ran and git walked out of the temp tree. A mutant that
  // judges the subcommand at argv[0] reddens this row and nothing else here, because every other write
  // in the file is spelled with its verb first. `rigStep` verifies the refusal through git's own read-back
  // of `user.name` in the target and in the enclosing config, and the two rows below re-read the enclosing
  // `.git/config` outright: git's bytes, not the rig's account, are the evidence.
  const flagPrefixed = ["-c", "user.name=tester", "config", "user.name", "tester"];
  const outsideBefore = readFileSync(path.join(enclosing.dir, ".git", "config"), "utf8");
  const flagged = await rigStep(notARepo, flagPrefixed, gitIn);
  if (flagged.kind === "refused") verified++;
  assert(
    flagged.kind === "refused",
    `a config write behind git's global options is refused too, not waved through as a read (${flagged.kind} / ${flagged.detail.slice(0, 80)})`,
  );
  assert(
    readFileSync(path.join(enclosing.dir, ".git", "config"), "utf8") === outsideBefore,
    "and the flag-prefixed write left the enclosing .git/config byte-identical — argv[0] would have run it",
  );
  const flaggedDir = ["-C", notARepo, "config", "user.name", "tester"];
  const flagged2 = await rigStep(notARepo, flaggedDir, gitIn);
  if (flagged2.kind === "refused") verified++;
  assert(
    flagged2.kind === "refused",
    `a config write behind -C <dir> is refused as well (${flagged2.kind} / ${flagged2.detail.slice(0, 80)})`,
  );
  assert(
    readFileSync(path.join(enclosing.dir, ".git", "config"), "utf8") === outsideBefore,
    "and after the -C form the enclosing .git/config is still byte-identical",
  );
  assert(
    readFileSync(path.join(enclosing.dir, ".git", "config"), "utf8") === before,
    "and after both probes the enclosing repository's .git/config is still byte-identical",
  );

  // WHICH half of the fence stopped it, named rather than inferred. Remove the ceiling from
  // `cappedGitEnv` and this row reddens on its own, because git resolves the unfinished directory to
  // the repository that encloses it and the gate's reason changes shape: it no longer says git named
  // no repository, it names a repository the rig does not own. The two defences collapse to one code
  // path only when the ceiling is in place, which is the fact the first draft of this suite asserted
  // the wrong way round.
  const why = await rigWriteGate(notARepo, ["config", "user.name", "tester"]);
  assert(
    why.ok === false && why.reason.includes("could not name a repository there at all"),
    `the ceiling, not the identity check, is what refused the ordinary unfinished directory (${why.ok ? "accepted" : why.reason.slice(0, 150)})`,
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
    accepted.length === 0,
    `every config/remote write the rig was aimed at the unfinished directory was refused (${accepted.join(" | ")})`,
  );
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
  assert(
    accepted.length === 0,
    `no write was accepted against a directory that is not a repository (${accepted.join(" | ")})`,
  );
  assert(assertCount() > before, "the rig's refusal is recorded as rows rather than swallowed");
  const gate = await rigWriteGate(notARepo, ["config", "user.name", "tester"]);
  assert(gate.ok === false, "the gate itself reports the unfinished directory as a refusal");
  // The gate has three refusal reasons, and an unfinished directory under the ceiling can only ever
  // produce the FIRST: the ceiling stops git's discovery, so git names no repository and the empty-
  // answer branch is the one that fires. The branch that says "a repository the rig does not own" is
  // NOT reachable from this fixture, so it gets its own fixture below rather than a row here that
  // could never reach it — a first draft asserted this sentence against a branch `execp` never lets
  // return (git exits 128, the promise rejects), which printed red inside a green run.
  assert(
    gate.ok === false && gate.reason.includes("could not name a repository there at all"),
    `against an unfinished directory the gate says git named no repository at all (${gate.ok ? "accepted" : gate.reason.slice(0, 140)})`,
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
  // The accepted path runs real git and prints a GREEN row; no fold window here, because a fence that
  // wrongly refused it would print a tagged red row nobody folds and redden the run.
  await rigGitCall(["config", "user.name", "tester"], own);
  assert(
    (await gitIn(own, ["config", "--local", "--get", "user.name"])) === "tester",
    "an accepted write lands in the rig's own config",
  );
}

// ── the proof's own case: a repository the rig does not own ───────────────────────────
//
// The identity half of the fence has one job the ceiling cannot do: refuse a target that IS a git
// repository, but is not the one under the rig's root. A temp root reached through a symlink is that
// shape — the same directory, a different name for it — and it is a real risk, not a thought experiment:
// on macOS `/tmp` is itself a symlink, so every rig whose temp root is handed back through `realpath`
// differs from the path git prints. The ceiling cannot save this case (the target is a repository), so
// a mutant that removes the proof — or makes it compare unresolved paths — reddens here and nowhere
// else. With the ceiling removed this fixture leaks nothing either, which is what makes the pairing
// honest: this is the proof's case, not the ceiling's.
{
  const linkRoot = path.join(scratch, "via-link");
  const realRoot = path.join(scratch, "via-real");
  mkdirSync(path.join(realRoot, "repo"), { recursive: true });
  const realRepo = path.join(realRoot, "repo");
  await gitIn(realRepo, ["init", "-q", "--initial-branch=main"]);
  mkdirSync(linkRoot, { recursive: true });
  const linked = path.join(linkRoot, "repo");
  try {
    symlinkSync(realRepo, linked);
  } catch (err) {
    assert(false, `the fixture could not build the symlinked view of its own repo: ${String(err)}`);
  }

  // The proof's read really does see a foreign toplevel here — otherwise the refusal below would be
  // the empty-answer branch again and this fixture would prove nothing about the identity comparison.
  const seen = await cappedToplevelAnswer(linked);
  const seenTop = "top" in seen ? seen.top : "";
  assert(
    seenTop !== "" && path.resolve(seenTop) === path.resolve(realRepo),
    `the capped proof read names the repository under its REAL path, which is not the rig's own directory (${JSON.stringify(seen)})`,
  );
  assert(
    path.resolve(linked) !== path.resolve(seenTop),
    "and that name differs from the directory the rig was aimed at — the difference the identity check exists to catch",
  );

  const gate = await rigWriteGate(linked, ["config", "user.name", "tester"]);
  assert(
    gate.ok === false &&
      gate.reason.includes("a repository the rig does not own") &&
      gate.reason.includes(realRepo),
    `the proof refuses it by name, not by absence (${gate.ok ? "accepted" : gate.reason.slice(0, 170)})`,
  );

  const before = readFileSync(path.join(realRepo, ".git", "config"), "utf8");
  const refused = await rigStep(linked, ["config", "user.name", "tester"], gitIn);
  if (refused.kind === "refused") verified++;
  assert(refused.kind === "refused", "and the rig runs no git for it");
  assert(
    readFileSync(path.join(realRepo, ".git", "config"), "utf8") === before,
    "the foreign repository's .git/config is byte-identical — removing the proof would put the fixture's identity here",
  );
  assert(
    (await rigWriteGate(realRepo, ["config", "user.name", "tester"])).ok === true,
    "the same repository asked for under its own name is accepted — the check is about the name it was handed, not about the directory",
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

// The fold's ledger is the tally's own, not a count this file asserts: `foldingRows` forgave a red row
// only where the fence's own sentence appeared inside a window, and `rigStep` released a row only after
// git's read-back confirmed the write landed nowhere. So `verified` here is how many refusals were
// checked, and the ledger says how many were forgiven — they must be the same rows. `foldUnaccounted`
// is the other half: a red row no fold was entitled to forgive, which no amount of folding hides.
const balances = foldBalances(verified);
assert(
  balances.balanced,
  `every refusal the tally forgave is one this suite verified against git's read-back (${JSON.stringify(balances)})`,
);
assert(
  foldUnaccounted() === 0,
  `no row failed outside what the fold was entitled to forgive (${String(foldUnaccounted())})`,
);
process.exit(balances.balanced && foldUnaccounted() === 0 ? exit : 1);
