#!/usr/bin/env bun
/**
 * test-rig-fence-probe-keys.ts — the probe reads back the key git would actually write (#2875).
 *
 * `lib/rig-fence-probe.ts` decides whether a rig's config write leaked by asking git for the key the
 * call would have written. That makes the key derivation load-bearing in the worst direction: a key
 * that is merely WRONG — plausible, but one `git config --get` has never answered for — reads back
 * "nothing was written", and the probe certifies clean a write that landed. The earlier version
 * derived the key by argv position, which did exactly that: `git remote add upstream <url>` produced a
 * key named `upstream`, and `git config user.name tester` produced `["user.name","tester"]`, a two-part
 * key nothing resolves.
 *
 * So the contract has two halves, and both are rows:
 *
 *   - **the four calls the rig really performs name the right key.** Mutant: hand back argv[1] for a
 *     `remote` call and the `remote.<name>.url` rows go red; drop the value for a `config` call and
 *     its row goes red.
 *   - **anything the helper cannot name returns `null`, never a guessed key.** `null` is the only safe
 *     answer, because `probe` reads `null` as "unverified" while a bogus key reads as "clean".
 *     Mutant: let the fall-through return a positional guess and the null rows go red.
 *
 * The `probe` rows go further than the pure function: they hand a fake git that KNOWS a value and
 * check the probe still reports clean when it was given a key it could not name. That is the false
 * green this file exists to refuse.
 */

import { gitGlobalOptionSpan, writesRepoConfig } from "./lib/hygiene-rig-config.ts";
import { keyOf, probe } from "./lib/rig-fence-probe.ts";

let exit = 0;
const check = (cond: boolean, msg: string): void => {
  if (cond) console.log("\u2713 " + msg);
  else {
    console.error("\u2717 " + msg);
    exit = 1;
  }
};

const json = (v: unknown): string => JSON.stringify(v);

// ── 1. The four rig steps name the key git writes. ────────────────────────────────────────────
{
  const cases: Array<[readonly string[], string[]]> = [
    [["config", "user.email", "t@example.invalid"], ["user.email"]],
    [["config", "user.name", "tester"], ["user.name"]],
    [["remote", "set-url", "origin", "https://example.invalid/o/r.git"], ["remote.origin.url"]],
    [["remote", "add", "upstream", "https://example.invalid/o/r.git"], ["remote.upstream.url"]],
  ];
  for (const [argv, want] of cases) {
    const got = keyOf(argv);
    check(json(got) === json(want), `${json(argv)} names ${json(want)} (${json(got)})`);
  }
  // git's `key=value` form is the other shape a rig could reasonably be written in.
  check(
    json(keyOf(["config", "user.name=tester"])) === json(["user.name=tester"]),
    `the key=value form names its own clause (${json(keyOf(["config", "user.name=tester"]))})`,
  );
}

// ── 2. What the helper cannot name, it refuses to guess. ───────────────────────────────────────
{
  const unnamed: Array<[readonly string[], string]> = [
    [["remote", "remove", "origin"], "remote remove writes no remote.<name>.url"],
    [["remote", "rename", "a", "b"], "remote rename is not a url writer"],
    [["rev-parse", "HEAD"], "a read is not a write"],
    [[], "empty argv"],
    [["config"], "a bare config asks a question, it writes nothing"],
    [["config", "--get", "user.name"], "config --get reads"],
    [["config", "--list"], "config --list reads"],
    // A value-taking flag puts an unflagged PATH in front of the key; a positional scan would hand
    // that path back as a key git never writes. Refusing is correct, guessing is the bug.
    [["config", "--file", "/tmp/x.cfg", "user.name", "t"], "config --file <path> …"],
    [["config", "--global", "user.name", "t"], "config --global …"],
  ];
  for (const [argv, why] of unnamed) {
    const got = keyOf(argv);
    check(got === null, `${json(argv)} has NO key — ${why} (${json(got)})`);
  }
}

// ── 3. An unnamed key is UNVERIFIED, not clean. ───────────────────────────────────────────────
{
  // A git that answers every key with a value: the leak shape. If the probe were handed a key it could
  // not name and treated "no key" as "nothing written", it would report clean while this git is holding
  // the very value the fence exists to keep out.
  const leaking = async (_dir: string, args: string[]): Promise<string> =>
    args[0] === "config" ? "tester" : "";

  const named = await probe("/tmp/does-not-matter", ["config", "user.name", "tester"], leaking);
  check(
    named === "tester",
    `for a key it can name, the probe reports the value that landed (${json(named)})`,
  );

  const unnamed = await probe("/tmp/does-not-matter", ["config", "--file", "/x"], leaking);
  check(
    unnamed === null,
    `for a key it cannot name, the probe reports nothing at all rather than pretending to have looked (${json(unnamed)})`,
  );

  // And the distinction is visible to the caller: a named key that comes back null is the case the
  // caller may read as clean; an unnamed one it may not.
  const quiet = async (_dir: string, _args: string[]): Promise<string> => "";
  check(
    (await probe("/tmp/d", ["config", "user.name", "tester"], quiet)) === null,
    "a named key with nothing written reads back null, which is what a genuine refusal looks like",
  );
}

// ── 4. Git's global options before the verb do not hide a write. ───────────────────────────
//
// Git parses global options ahead of the subcommand, so the verb is not necessarily argv[0]. A
// classifier that looked only at argv[0] called every call below a read and ran it ungated — the fence
// skipped a config write because of a `-c` in front of it. The reads in the same block pin that the
// skip is not just "anything starting with a dash is a write".
{
  const writes: Array<readonly string[]> = [
    ["-c", "protocol.version=2", "config", "user.name", "x"],
    ["-cuser.name=tester", "config", "user.name", "x"],
    ["-C", "dir", "config", "user.name", "x"],
    ["--git-dir=repo/.git", "config", "user.name", "x"],
    ["--git-dir", "repo/.git", "config", "user.name", "x"],
    ["--work-tree=repo", "config", "user.name", "x"],
    ["--work-tree", "repo", "config", "user.name", "x"],
    ["--namespace", "ns", "config", "user.name", "x"],
    // Bare `--exec-path` takes no argument of its own (git's synopsis: `--exec-path[=<path>]`), so the
    // path-bearing form has to be spelled with `=`; the separate-token form is pinned in block 6 below.
    ["--exec-path=/usr/lib/git-core", "config", "user.name", "x"],
    ["--super-prefix", "", "config", "user.name", "x"],
    ["--config-env", "GIT_DIR=ENVVAR", "config", "user.name", "x"],
    ["--no-pager", "config", "user.name", "x"],
    ["--paginate", "config", "user.name", "x"],
    ["-p", "config", "user.name", "x"],
    ["-P", "config", "user.name", "x"],
    ["--no-replace-objects", "config", "user.name", "x"],
    ["--bare", "config", "user.name", "x"],
    ["--literal-pathspecs", "config", "user.name", "x"],
    ["--glob-pathspecs", "config", "user.name", "x"],
    ["--noglob-pathspecs", "config", "user.name", "x"],
    ["--icase-pathspecs", "config", "user.name", "x"],
    ["--no-optional-locks", "config", "user.name", "x"],
    ["--no-lazy-fetch", "config", "user.name", "x"],
    ["--no-advice", "config", "user.name", "x"],
    ["-c", "a=b", "--no-pager", "-C", "d", "config", "user.name", "x"],
    ["-C", "dir", "remote", "set-url", "origin", "https://example.invalid/o/r.git"],
    ["--git-dir=repo/.git", "remote", "remove", "origin"],
  ];
  for (const argv of writes) {
    check(
      writesRepoConfig(argv) === true,
      `${json(argv)} is a config-writing call (${String(writesRepoConfig(argv))})`,
    );
  }

  const reads: Array<readonly string[]> = [
    ["status"],
    ["rev-parse", "--show-toplevel"],
    ["-C", "dir", "status"],
    ["-c", "a=b", "log"],
    ["--no-pager", "rev-parse", "HEAD"],
    ["-C", "dir", "rev-parse", "--show-toplevel"],
    ["--git-dir", "repo/.git", "rev-list", "--tags"],
  ];
  for (const argv of reads) {
    check(
      writesRepoConfig(argv) === false,
      `${json(argv)} is not a config-writing call (${String(writesRepoConfig(argv))})`,
    );
  }

  // A leading flag the classifier does not know is REFUSED, i.e. treated as a write. Silencing a
  // git option that turns out to write config is the expensive mistake; refusing a fixture call is
  // a red row someone reads.
  const unclassifiable: Array<readonly string[]> = [
    ["--secrets", "config", "user.name", "x"],
    ["--secrets=1", "remote", "set-url", "origin", "u"],
    ["-Z", "config", "user.name", "x"],
  ];
  for (const argv of unclassifiable) {
    check(
      writesRepoConfig(argv) === true,
      `${json(argv)} has a leading flag nobody knows, so it is refused as a write (${String(writesRepoConfig(argv))})`,
    );
  }

  // The span is the shared half of the two helpers, so the probe's read-back keys the same call the
  // fence gated. Without the skip, `keyOf` answers null for a flag-prefixed write and the probe
  // reports "unverified" for the very call whose leak it exists to see.
  check(
    gitGlobalOptionSpan(["-c", "a=b", "config", "user.name", "x"]) === 2,
    "-c <k=v> spans two tokens",
  );
  check(gitGlobalOptionSpan(["-ca=b", "config", "user.name"]) === 1, "-c<k=v> spans one token");
  check(gitGlobalOptionSpan(["--git-dir=d", "config"]) === 1, "--git-dir=<d> spans one token");
  check(gitGlobalOptionSpan(["--git-dir", "d", "config"]) === 2, "--git-dir <d> spans two tokens");
  check(
    gitGlobalOptionSpan(["--no-pager", "-C", "d", "config"]) === 3,
    "a valueless global and a value-taking one both skip",
  );
  check(
    gitGlobalOptionSpan(["--secrets", "config"]) === null,
    "an unknown leading flag spans nothing classifiable",
  );
  // The key git would write, for the calls the fence now gates. The `=`-clause count is taken over the
  // tokens AFTER the verb, so `-c`'s own `k=v` cannot be mistaken for the config key: with the skip in
  // place exactly one clause remains and the key is named. Without it `keyOf` answers null for these
  // calls and the read-back probes nothing for a write the fence just gated.
  check(
    json(keyOf(["-c", "protocol.version=2", "config", "user.name", "x"])) === json(["user.name"]),
    "a -c-prefixed config write with an unambiguous key still names user.name",
  );
  check(
    json(keyOf(["-C", "dir", "remote", "set-url", "origin", "https://example.invalid/o/r.git"])) ===
      json(["remote.origin.url"]),
    "a -C-prefixed remote set-url still names remote.origin.url",
  );
  check(
    keyOf(["--secrets", "config", "user.name", "x"]) === null,
    "an unclassifiable leading flag names no key, which the probe reads as unverified and never clean",
  );
}

// ── 5. An `alias.` definition on argv cannot be used to hide the verb. ──────────────────────
//
// Git resolves aliases AFTER the verb lookup, so `git -c alias.x=config x user.name y` RUNS a config
// write while the classifier sees the verb `x` and calls it a read. Measured against the installed git:
// the value lands in the local config. The fence therefore refuses any argv that DEFINES an alias on
// its own command line — it does not resolve aliases, because a resolver would be a second git whose
// answer can disagree with git's. See the module header of `hygiene-rig-config.ts` for what remains out
// of reach.
{
  const aliasPrefixed: Array<readonly string[]> = [
    ["-c", "alias.x=config", "x", "user.name", "y"],
    ["-calias.x=config", "x", "user.name", "y"],
    ["--config-env", "alias.x=ENVV", "x", "user.name", "y"],
    ["--config-env=alias.x=ENVV", "x", "user.name", "y"],
    // git's config keys are ASCII-case-insensitive, so the section name arrives upper-cased just as
    // well and resolves to the same alias.
    ["-c", "ALIAS.x=config", "x", "user.name", "y"],
    ["-c", "Alias.x=config", "x", "user.name", "y"],
  ];
  for (const argv of aliasPrefixed) {
    check(
      writesRepoConfig(argv) === true,
      `${json(argv)} defines an alias on argv, so it is refused as a write (${String(writesRepoConfig(argv))})`,
    );
    check(
      keyOf(argv) === null,
      `${json(argv)} names no key — an aliased verb is not a verb this file can key on (${json(keyOf(argv))})`,
    );
  }

  // The rule is about `alias.`, not about `-c`. A fixture passes ordinary `-c` options on every commit
  // it makes (`-c user.name=…`), and refusing those would stop the rigs rather than the escape.
  check(
    writesRepoConfig(["-c", "a.b=c", "log"]) === false,
    `a NON-alias -c prefix still classifies by its verb (${String(writesRepoConfig(["-c", "a.b=c", "log"]))})`,
  );
  check(gitGlobalOptionSpan(["-c", "a.b=c", "log"]) === 2, "and still spans its two tokens");
}
// ── 6. `--exec-path` has an OPTIONAL value, so the bare form eats no token. ─────────────────
//
// git's own synopsis spells it `--exec-path[=<path>]`. Listed as value-taking, the bare form swallowed
// the following verb as its "value", so `git --exec-path config user.name t` was classified by the token
// AFTER the verb (`user.name`) and answered READ — the fence skipped it. The fence's direction is the one
// that matters: a form git runs and the classifier calls a read is the escape, a form the classifier
// calls a write only costs a refused fixture call.
//
// Both forms are therefore pinned as writes, and the reason each one is safe to refuse is measured
// against the installed git rather than asserted: bare `--exec-path` prints the exec dir, exits 0 and
// runs NO subcommand (so the argv writes nothing anywhere), and `--exec-path=<path>` runs the `config`
// verb for real. Mutant: put `--exec-path` back in the value-taking table and the span rows answer 2 and
// both write rows answer false — the bare form swallowing the verb, the `=<path>` form swallowing `config`.
const optionalValueCases: Array<[readonly string[], number]> = [
  [["--exec-path", "config"], 1],
  [["--exec-path=/x", "config"], 1],
];
for (const [argv, want] of optionalValueCases) {
  check(
    gitGlobalOptionSpan(argv) === want,
    `${json(argv)} spans ${String(want)} (${String(gitGlobalOptionSpan(argv))})`,
  );
}
check(
  writesRepoConfig(["--exec-path", "config", "user.name", "t"]) === true,
  `git --exec-path config user.name t is refused as a config write (${String(writesRepoConfig(["--exec-path", "config", "user.name", "t"]))})`,
);
check(
  writesRepoConfig(["--exec-path=/usr/lib/git-core", "config", "user.name", "t"]) === true,
  "and so is the =<path> form, which git really does run",
);

process.exit(exit); /* the verdict of every row above */
