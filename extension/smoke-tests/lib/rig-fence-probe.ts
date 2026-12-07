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
 *   - **what git reads back.** `probe` and `escaped` ask the target directory and the repository that
 *     ENCLOSES it for the key the call would have written. A value anywhere is the accident whatever the
 *     rig printed about it, including a refusal — a fence that let the write through while printing the
 *     right words is precisely the bug this file exists to catch, and only git's read-back sees it.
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
 * `git remote set-url origin <url>` writes `remote.origin.url` and `git remote add upstream <url>`
 * writes `remote.upstream.url`, so the name is the argument after the verb in both cases. Nothing past
 * it is kept: the URL is the value being written, not part of the key.
 */
export function keyOf(argv: readonly string[]): string[] {
  if (argv[0] === "config") return [argv[1] ?? "", ...argv.slice(3)];
  return ["remote", argv[1] ?? "", "url"];
}

/** What git reads back for the key the call would write, or null where nothing was written. */
export async function probe(
  dir: string,
  argv: readonly string[],
  gitIn: (dir: string, args: string[]) => Promise<string>,
): Promise<string | null> {
  const read = await gitIn(dir, ["config", "--local", "--get", ...keyOf(argv)]).catch(() => "");
  return read.trim() === "" ? null : read.trim();
}

/** The same key read from the directory that ENCLOSES the rig's, where the accident put it. */
export async function escaped(
  dir: string,
  gitIn: (dir: string, args: string[]) => Promise<string>,
): Promise<string | null> {
  const enclosing = path.dirname(path.resolve(dir));
  const read = await gitIn(enclosing, [
    "config",
    "--local",
    "--get",
    ...keyOf(["config", "user.name", "x"]),
  ]).catch(() => "");
  return read.trim() === "" ? null : read.trim();
}

/**
 * Run one of the rig's config/remote calls, classify what git says it did, and account for the row.
 *
 * All three steps happen inside one fold window, in this order, because the window is the only place the
 * ledger means anything:
 *
 *   1. run the rig's call and see whether the row it printed is the fence's OWN refusal sentence;
 *   2. read git back — the key absent from the target AND from the repository enclosing it. That is the
 *      verification: git's answer, not the rig's account, and the only thing that separates a genuine
 *      refusal from a fence that wrote the value while printing a refusal;
 *   3. release exactly the rows step 2 verified, so nothing is forgiven that nothing checked.
 *
 * Anything else — a value anywhere, no refusal row, a second red row nobody provoked — comes back NOT
 * refused. The caller asserts on that outside the window, so it reddens the run and no fold reaches it.
 */
export async function rigStep(
  dir: string,
  argv: readonly string[],
  gitIn: (dir: string, args: string[]) => Promise<string>,
): Promise<Outcome> {
  return foldingRows(REFUSAL_TAG, async () => {
    const call = await captureRows(() => rigGitCall(argv, dir));
    const value = await probe(dir, argv, gitIn);
    const outside = await escaped(dir, gitIn);
    const clean = value === null && outside === null;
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
