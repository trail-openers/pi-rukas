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

process.exit(exit); /* the verdict of every row above */
