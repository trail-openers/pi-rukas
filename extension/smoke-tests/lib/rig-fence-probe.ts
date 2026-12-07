/**
 * lib/rig-fence-probe.ts — running the rig's own writes and asking git what landed (#2875).
 *
 * `test-hygiene-rig-write-fence.ts` has to judge a refusal it provoked, and a rig call gives it almost
 * nothing to judge on: `rigGitCall` returns git's stdout — `""` whether the fence refused or git failed
 * — and the pass/fail tally exposes only a count. So the classification cannot come from the rig's own
 * account, which is the exact trust a fence test must not extend to the thing it is testing.
 *
 * This module therefore watches the two things that are not the rig's narration:
 *
 *   - **the rows the call printed.** `captureRows` wraps the recorder for the duration of one call and
 *     counts the fence's own refusal sentence against every other red row. The refusal sentence is read
 *     out of `hygiene-rig-config.ts` rather than hard-coded, so a fence that stopped refusing in that
 *     shape leaves the tag matching nothing — nothing folds and the suite goes red, which is the honest
 *     verdict for a test that can no longer recognise its own subject.
 *   - **what git reads back.** `keyOf` names the config key the call would have written, from git's own
 *     argument roles rather than argv positions, and `probe` and `escaped` ask the target directory and
 *     the repository that ENCLOSES it for that key. A value anywhere is the accident whatever the rig
 *     printed about it, including a refusal — a fence that let the write through while printing the
 *     right words is precisely the bug this file exists to catch, and only git's read-back sees it. A
 *     key the helper cannot name is NOT read as "nothing was written": an argv it cannot parse stays
 *     unverified, which is the conservative direction for a probe whose job is to catch a leak.
 *
 * `rigStep` puts the two together inside one fold window, and releases a forgiven row only once the
 * read-back has verified it: nothing is forgiven that nothing checked.
 *
 * Lives in its own module because it is the harness around the fence rather than the fence, and the
 * suite that judges it is a judge.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { assertCount } from "./assert-rig.ts";
import { gitGlobalOptionSpan } from "./hygiene-rig-config.ts";
import { rigGitCall } from "./hygiene-rig-git.ts";
import {
  foldOutstanding,
  foldProvenFailures,
  foldedRedRows,
  foldingRows,
} from "./rig-fold-ledger.ts";

/** The two shapes a rig call's answer can take, told apart without trusting the rig's prose. */
export type Outcome = { kind: "refused" | "accepted" | "failed"; detail: string };

/**
 * The clause every deliberately-provoked refusal carries, read from the fence's own source.
 *
 * `recordRigRefusal` prefixes the gate's reason with a fixed string and assert-rig prints `✗ ` before
 * that; both halves are cut from `hygiene-rig-config.ts` so the tag is the fence's words and not this
 * file's guess at them. A fence reworded out of that shape throws here, which reddens the suite rather
 * than letting it silently forgive everything.
 */
const REFUSAL_TAG = (() => {
  const cfg = readFileSync(path.join(import.meta.dirname, "hygiene-rig-config.ts"), "utf8");
  const recorder = cfg.match(/assert\(false, `([^$]*)\$\{reason\}`\)/);
  const gate = cfg.match(/refused git /);
  if (recorder === null || gate === null) {
    throw new Error(
      "the fence no longer words its refusal the way the fold expects; update REFUSAL_TAG",
    );
  }
  return recorder[1] + gate[0];
})();

/**
 * Red rows one call printed, counted off the recorder itself.
 *
 * The tally has no list and the rig has no return channel, so the rows are counted while the call runs:
 * `refusals` is what carried the fence's sentence, `other` everything else, `tallyGrew` how many rows the
 * call judged at all. A refusal is one refusal row, no other row, and nothing else judged.
 */
function captureRows<T>(
  body: () => Promise<T>,
): Promise<{ out: T; refusals: number; other: number; tallyGrew: number }> {
  const log = console.log;
  const err = console.error;
  let refused = 0;
  let other = 0;
  const at = assertCount();
  const tally = (print: (m: string) => void) => (m: unknown) => {
    const s = String(m);
    if (s.startsWith("✗ ")) {
      if (s.startsWith(`✗ ${REFUSAL_TAG}`)) refused++;
      else other++;
    }
    print(s);
  };
  console.log = ((...a: unknown[]) => log(...a)) as typeof console.log;
  console.error = tally(err) as typeof console.error;
  return body().then(
    (out) => {
      console.log = log;
      console.error = err;
      return { out, refusals: refused, other, tallyGrew: assertCount() - at };
    },
    (callErr: unknown) => {
      console.log = log;
      console.error = err;
      throw callErr;
    },
  );
}

/**
 * The config key a rig call would write, in the form `git config --get` reads it.
 *
 * The two shapes the rig performs are spelled out, not guessed from positions. The first version of
 * this helper indexed argv — `[argv[1], ...argv.slice(3)]`, or `["remote", argv[1], "url"]` — and a key
 * that is merely WRONG is worse than no key at all: `git config --get` answers an unknown key with
 * nothing, so a mis-derived key reads back "nothing was written" for a write that DID land, and the
 * probe certifies clean the very leak it exists to find. Measured against the rig's own steps: a
 * `config <key> <value>` became the two-part key `["user.name","tester"]`, and every `remote` step
 * became `"remote set-url url"` / `"remote add url"` — a key made of the verb and the literal "url"
 * rather than `remote.origin.url`. Those arms never matched the keys git writes, so the remote half of
 * the read-back was silently vacuous while the config half looked sound.
 *
 * So: `git config <key> <value>` is the clause holding `=`, or the clause right after the verb when the
 * rig uses git's three-argument form; `git remote <verb> <name> …` is the name after the verb, and only
 * for the two verbs that write `remote.<name>.url`. Anything else is NO key — `null`, which the callers
 * below treat as "this call cannot be verified", never as "nothing was written".
 *
 * The accepted boundary, stated rather than left to a heuristic: a config call carrying a flag AFTER
 * the verb (`git config --global user.name t`, `git config --file <path> …`) is refused a key. Telling a
 * key apart from the value a value-taking flag carries needs git's own option table, and a wrong guess
 * there reproduces exactly the false "nothing was written" this helper must never produce. `null` is the
 * safe answer: the probe reports the call unverified. No rig performs such a call (see `rigConfigSteps`
 * in the fence's suite), and `test-rig-fence-probe-keys.ts` pins both the arms that DO name a key and the
 * flag forms that must not. Git's GLOBAL options BEFORE the verb (`-c k=v`, `-C <dir>`) are different —
 * they are skipped, so the key of `git -c a=b config user.name t` is still `user.name`; without the skip
 * the read-back would probe nothing for the very calls the fence classifies as writes.
 */
export function keyOf(argv: readonly string[]): string[] | null {
  // Git's global options come before the verb, so `-c k=v config user.name x` is a config call and a
  // reader that keyed on argv[0] would never probe the key it writes. An unclassifiable leading flag
  // gets no key, which `probe` reads as unverified — the conservative direction.
  const span = gitGlobalOptionSpan(argv);
  if (span === null) return null;
  const rest = argv.slice(span);
  if (rest[0] === "config") {
    // git's `--key=<value>` form is the unambiguous one, and where the call carries exactly one such
    // clause that is the key, whatever flags sit around it.
    const assignments = rest.filter((a) => a.includes("="));
    if (assignments.length === 1) return [assignments[0] as string];
    // git's three-argument form: `config [<flags>] <key> <value>`, the key sitting immediately after
    // the verb. Anchored on the verb rather than on "the unflagged arguments", because a flag that TAKES
    // a value (`--file <path>`, `--blob <rev>`) puts an unflagged path in front of the key, and a
    // positional scan would hand that path back as a key git never writes.
    const verb = rest[1];
    if (assignments.length === 0 && verb !== undefined && !verb.startsWith("-")) {
      return [verb];
    }
    return null;
  }
  if (rest[0] === "remote") {
    const verb = rest[1] ?? "";
    const name = rest[2] ?? "";
    return verb === "add" || verb === "set-url" ? [`remote.${name}.url`] : null;
  }
  return null;
}

/**
 * What git reads back for the key the call would write, or null where nothing was written.
 *
 * A key this helper cannot name reads back as null and is therefore NOT counted clean: a probe that
 * guesses a key git never answers for is exactly the false "nothing was written" that would let a
 * leaked write pass as a refusal. An empty key is checked here rather than at the call sites.
 */
export async function probe(
  dir: string,
  argv: readonly string[],
  gitIn: (dir: string, args: string[]) => Promise<string>,
): Promise<string | null> {
  const key = keyOf(argv);
  if (key === null || key.length === 0 || key[0] === "") return null;
  const read = await gitIn(dir, ["config", "--local", "--get", ...key]).catch(() => "");
  return read.trim() === "" ? null : read.trim();
}

/**
 * The `user.name` read from the directory that ENCLOSES the rig's, where the accident put it.
 *
 * The accident always put the same thing there — `user.name` — so the key is named outright rather than
 * derived from the argv being probed: a row about the enclosing repository has one question and it is
 * not about which key this particular call wrote.
 */
export async function escaped(
  dir: string,
  gitIn: (dir: string, args: string[]) => Promise<string>,
): Promise<string | null> {
  const enclosing = path.dirname(path.resolve(dir));
  const read = await gitIn(enclosing, ["config", "--local", "--get", "user.name"]).catch(() => "");
  return read.trim() === "" ? null : read.trim();
}

/** Both read-backs for one call: the key inside the target, and `user.name` in the enclosing repo. */
export type ReadBacks = { inTarget: string | null; inEnclosing: string | null };

/**
 * Both read-backs taken BEFORE the call runs.
 *
 * A refusal has to be verified as "git's answers did not change", not as "the key is empty", because a
 * rig write can legitimately target a key that already holds a value: `git remote set-url origin <url>`
 * rewrites a `remote.origin.url` every clone already has, and the fence's own fixture gives its
 * enclosing throwaway a real remote on purpose. Read after the call alone, that key is non-empty
 * whether the fence refused or accepted — so an emptiness test reports a leaked `remote set-url` as a
 * clean refusal, which is the false green this module must not produce. Same for `user.name` in the
 * enclosing config: the accident is that key CHANGING there, not its being non-empty.
 */
export async function baseline(
  dir: string,
  argv: readonly string[],
  gitIn: (dir: string, args: string[]) => Promise<string>,
): Promise<ReadBacks> {
  return { inTarget: await probe(dir, argv, gitIn), inEnclosing: await escaped(dir, gitIn) };
}

/** Did either read-back move off what it held before the call? That is the leak, and only that is. */
function moved(before: ReadBacks, after: ReadBacks): boolean {
  return before.inTarget !== after.inTarget || before.inEnclosing !== after.inEnclosing;
}

/**
 * Run one of the rig's config/remote calls, classify what git says it did, and account for the row.
 *
 * All three steps happen inside one fold window, in this order, because the window is the only place the
 * ledger means anything:
 *
 *   1. take both read-backs BEFORE the call, then run the rig's call and see whether the row it printed
 *      is the fence's OWN refusal sentence;
 *   2. take them again — a refusal is verified when NEITHER answer MOVED. That is the verification:
 *      git's answer, not the rig's account, and the only thing that separates a genuine refusal from a
 *      fence that wrote the value while printing a refusal;
 *   3. release exactly the rows step 2 verified, so nothing is forgiven that nothing checked.
 *
 * Anything else — a read-back that moved, no refusal row, a second red row nobody provoked, or a call
 * whose key this file cannot name — comes back NOT refused. The caller asserts on that outside the
 * window, so it reddens the run and no fold reaches it.
 */
export async function rigStep(
  dir: string,
  argv: readonly string[],
  gitIn: (dir: string, args: string[]) => Promise<string>,
): Promise<Outcome> {
  return foldingRows(REFUSAL_TAG, async () => {
    const before = await baseline(dir, argv, gitIn);
    const call = await captureRows(() => rigGitCall(argv, dir));
    const after = await baseline(dir, argv, gitIn);
    // A key this file cannot name is UNVERIFIED, never clean: `keyOf` returning null means the probe
    // did not look, and "did not look" must not certify a write.
    const verifiedKey = keyOf(argv) !== null;
    const clean = verifiedKey && !moved(before, after);
    const value = after.inTarget;
    const outside = after.inEnclosing;
    const printedRefusal = call.refusals === 1 && call.other === 0 && call.tallyGrew === 1;
    if (clean && printedRefusal && foldOutstanding() >= 1) {
      foldProvenFailures(1);
      return { kind: "refused", detail: call.out };
    }
    return {
      kind: clean ? "failed" : "accepted",
      detail: clean
        ? `${call.out} (refusal rows: ${String(call.refusals)}, other rows: ${String(call.other)})`
        : `wrote ${value ?? outside} while reporting "${call.out.slice(0, 60)}"`,
    };
  });
}

/** The fold's ledger, as the suite must read it at the end: nothing owed, nothing unexplained. */
export function foldBalances(verified: number): {
  verified: number;
  forgiven: number;
  outstanding: number;
  balanced: boolean;
} {
  const forgiven = foldedRedRows();
  const outstanding = foldOutstanding();
  return {
    verified,
    forgiven,
    outstanding,
    balanced: verified === forgiven && outstanding === 0,
  };
}
