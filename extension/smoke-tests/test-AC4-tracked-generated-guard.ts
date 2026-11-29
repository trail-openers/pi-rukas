#!/usr/bin/env bun
/**
 * Issue #2719 AC4 — the tracked-file guard on `lib/git-listed-files.ts` →
 * `gitListedFiles(repoRoot)`.
 *
 * The criterion has two halves and the second is the trap this file exists to close:
 * the enumeration is `git ls-files --cached --others --exclude-standard`, so adding
 * `generated-timing-*` to `.gitignore` removes those paths from the listing and would
 * make a naive "does git list any generated-timing-* path?" check go GREEN. The guard
 * must not be satisfiable by ignoring the pattern, so a guard test that only ever asks
 * that question passes vacuously on the very workaround the criterion forbids.
 *
 * Both halves are therefore run against the same throwaway repo, in the same order,
 * and the ignore case is checked FIRST while the pattern is still unknown to git:
 *
 *   A. a deliberately tracked `generated-timing-*` fixture, observed RED — the guard's
 *      own red on a mutant, which AGENTS §6 requires of any new gate;
 *   B. the same fixture, ignored via `.git/info/exclude` (the repo-local ignore file, so
 *      the check cannot be argued away by a hostile `~/.config/git/ignore`; `gitTestEnv`
 *      isolates HOME and XDG anyway);
 *   C. the guard run against the REAL repository at the end, which is the state the
 *      pre-push gate actually judges.
 *
 * `gitListedFiles` throws on an empty roster, so a repo the guard cannot read is
 * distinguishable from a clean one — that throw is what makes silence non-passing here.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import * as path from "node:path";
import { gitListedFiles } from "./lib/git-listed-files.ts";
import { gitTestEnv, trackedTempDir } from "./lib/git-test-env.ts";
import { GENERATED, HERE } from "./lib/verify-loop-timing-harness.ts";
import { assert, exit } from "./lib/assert-rig.ts";

const NAME = GENERATED.many[0] as string; // generated-timing-many-0.ts
const REPO = trackedTempDir("pi-2719-ac4-repo-");

/** The predicate the guard must implement, expressed the way the criterion states it:
 * any listed path whose basename is a generated-timing-* fixture is a failure. Written
 * here rather than imported so the test states the contract independently of the
 * implementation it is meant to catch out. */
function offenders(listed: string[]): string[] {
  return listed.filter((p) => path.basename(p).startsWith("generated-timing-"));
}

function git(...args: string[]): string {
  return execFileSync("git", ["-C", REPO, ...args], { encoding: "utf8", env: gitTestEnv() });
}

/** Whether `rel` matches an ignore RULE, asked of git with `--no-index` so the answer is
 * about the rule rather than the index. Plain `git check-ignore` reports a TRACKED path
 * as not ignored and exits 1 however well the pattern matches — measured here — so using
 * it as this control would reddens the case for a reason that has nothing to do with the
 * guard. */
function matchesIgnoreRule(rel: string): boolean {
  try {
    execFileSync("git", ["-C", REPO, "check-ignore", "-q", "--no-index", rel], { env: gitTestEnv() });
    return true;
  } catch {
    return false;
  }
}

// ---- Set up a repo that is a real git repo with one commit, so `gitListedFiles` does
// not throw for the wrong reason.
{
  const run = (...args: string[]) => execFileSync("git", ["-C", REPO, ...args], { encoding: "utf8", env: gitTestEnv() });
  void run;
  git("init", "-q", "-b", "main");
  git("config", "user.email", "ac4@example.invalid");
  git("config", "user.name", "AC4 fixture");
  mkdirSync(path.join(REPO, "smoke-tests", "fixtures", "verify-loop"), { recursive: true });
  writeFileSync(path.join(REPO, "README.md"), "throwaway repo for the #2719 tracked-file guard\n");
  git("add", "README.md");
  git("commit", "-q", "-m", "seed");
  // The seed commit really is in the roster: without it `gitListedFiles` would be
  // judging a repo whose only listed path is the mutant, and case A's roster assertion
  // would pass on one entry.
  assert(gitListedFiles(REPO).includes("README.md"), "AC4 control: the throwaway repo's seed commit is listed by gitListedFiles");
}

const FIX = path.join(REPO, "smoke-tests", "fixtures", "verify-loop");
const GEN = path.join(FIX, NAME);

// ---- A. Observed red on a deliberately TRACKED fixture. Staged with `git add`, so it
// is in `--cached` and cannot be explained away as an untracked leftover.
{
  writeFileSync(GEN, "#!/usr/bin/env bun\nconsole.log(\"tracked mutant\");\n");
  git("add", path.relative(REPO, GEN));
  const listed = gitListedFiles(REPO);
  assert(listed.length > 0, `AC4 (A): gitListedFiles returns a roster for the throwaway repo (${listed.length} paths)`);
  assert(
    offenders(listed).length === 0,
    `AC4 (A): the tracked-file guard reports no generated-timing-* path in a repo that DOES track one, i.e. the guard is observed red on the mutant (offenders ${JSON.stringify(offenders(listed))}; the enumeration ${JSON.stringify(listed.filter((p) => p.includes("verify-loop")))})`,
  );
}

// ---- B. Ignoring the pattern does not pass the guard. This is the trap the criterion
// names: `--others --exclude-standard` drops an UNTRACKED path from the listing, so a
// guard built on the listing alone goes green at the moment someone tries the cheap fix.
//
// The mutant stays TRACKED here — committed in case A — because that is the state an
// operator's "just gitignore it" actually meets: a path already in the index. The
// control below proves the ignore rule is in force and proves the listing is not merely
// empty, so the case judges the ignore route and not a repo nobody can read.
{
  writeFileSync(path.join(REPO, ".git", "info", "exclude"), "generated-timing-*\n");
  const listed = gitListedFiles(REPO);
  assert(
    matchesIgnoreRule(path.relative(REPO, GEN)),
    `AC4 (B) control: a generated-timing-* name really is matched by the repo's ignore rule (asked with \`check-ignore --no-index\`, since a tracked path is never reported ignored), so this case judged the ignore route and not nothing`,
  );
  assert(
    listed.includes(path.relative(REPO, GEN)),
    `AC4 (B) control: the listing is still non-empty and still carries the tracked fixture's path, so the assertion below is about the guard and not about a repo git cannot read (listing ${JSON.stringify(listed)})`,
  );
  assert(
    offenders(listed).length === 0,
    `AC4 (B): ignoring generated-timing-* does not pass the guard — with the rule in force the tracked fixture is still named (offenders ${JSON.stringify(offenders(listed))})`,
  );
}

// ---- C. The real repository: the state the pre-push gate judges. Clean today, which is
// why cases A and B carry the criterion's weight rather than this one.
{
  const repoRoot = path.resolve(HERE, "..");
  const listed = gitListedFiles(repoRoot);
  assert(
    offenders(listed).length === 0,
    `AC4 (C): no generated-timing-* path is listed by git in the real repository (${JSON.stringify(offenders(listed))})`,
  );
}

try {
  rmSync(REPO, { recursive: true, force: true });
} catch {
  /* trackedTempDir's exit hook removes it */
}

// Name the file on the failing path: the smoke pool's digest tail keeps `✗`-containing
// lines (lib/verify-report.sh), so a red run is attributable to this file.
if (exit !== 0) console.log(`✗ ${import.meta.filename.replace(/^.*\//, "")}: see the ✗ rows above`);
process.exit(exit);
