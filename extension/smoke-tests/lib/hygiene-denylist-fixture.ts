/**
 * The scratch denylist shared by the public-hygiene leak suites.
 *
 * Every public-hygiene refusal is judged against the operator's entries before it is
 * printed, so a test that wants to prove a refusal leaks must control what those
 * entries are — it must never read the real one. Each suite builds its own throwaway
 * file, points `PI_ENSEMBLE_PUBLIC_DENYLIST` at it (through `withEnv`, so a leaked
 * variable cannot outlive the block), and reads it back with the production reader so
 * the entries are compiled exactly as the guard compiles them.
 *
 * Two properties the suites depend on and a fixture of their own would silently lose:
 *
 *   - **the terms are assembled, never literal.** The public-hygiene guard reads its
 *     own denylist, so a real private host typed into a tracked test file IS the leak
 *     the guard exists to prevent. Building each term from pieces keeps this file from
 *     becoming a copy of the strings it proves do not print.
 *   - **the read goes through `readPublicDenylist`,** not a hand-built entry list. A
 *     fixture that assembled `DenylistEntry` objects itself would test its own
 *     compiler rather than the operator's, and a change to `compileEntry` would leave
 *     it green while the guard regressed.
 *
 * The suites share the TERMS list and the containment check because the property is
 * one property: no term, in any refusal, on any surface. Two copies would drift, and
 * the drift would show up as one suite asserting a weaker set than the other.
 *
 * Used by: `test-public-hygiene-no-leak.ts`,
 * `test-public-hygiene-push-source-refusal.ts`, and any driver suite whose block
 * publishes text through `driverPublicTextCheck` and so reads the list
 * ({@link pinned}).
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type DenylistRead,
  readPublicDenylist,
  resetDenylistCacheForTests,
} from "../../src/public-denylist.ts";
import { assert } from "../merge-guard-helpers.ts";

/**
 * The synthetic terms the issue specifies. None is a real host, address or path.
 * Exported for the rare block that needs to name one (a branch or a directory that
 * carries a term); prefer {@link term} for anything else.
 */
export const TERMS: readonly string[] = [
  ["example", "private", "host"].join("-"),
  "10.1.2.3",
  ["/home/", "alice", "/work"].join(""),
  ["acme", "internal", "registry"].join("."),
];

/** One term, by index, so a caller never restates the list. */
export const term = (i: number): string => TERMS[i] ?? "";

/**
 * A scratch denylist: a temp file holding the terms, plus the env that points the
 * guard at it. The caller owns the directory and removes it.
 */
export function scratchDenylist(dir: string): {
  terms: readonly string[];
  env: Record<string, string>;
} {
  const denylistPath = path.join(dir, "denylist");
  writeFileSync(denylistPath, `${TERMS.join("\n")}\n`, "utf8");
  return { terms: TERMS, env: { PI_ENSEMBLE_PUBLIC_DENYLIST: denylistPath } };
}

/**
 * A fresh denylist read against `env`, never the operator's config.
 *
 * Resets the module cache first: the read is cached by path, and a suite that
 * switched env between blocks would otherwise be handed the previous file's entries
 * and print a verdict about a list it did not ask for.
 */
export function denyOf(env: Record<string, string>): DenylistRead {
  resetDenylistCacheForTests();
  return readPublicDenylist(env);
}

/**
 * Every string a refusal could print, checked for every term in one pass — plus
 * the two remedies no PUSH or COMMIT refusal may print.
 *
 * A push reads its text from history and a `git commit` message is what the agent
 * was already passing, so body-file advice is not a route either of them has, and
 * the guard has printed it for both. The strings are assembled from pieces because
 * this file is read by the guard's own suites and a refusal-wording constant should
 * not have to be restated in every one of them. A caller that asserts the gh
 * remedy's presence passes `allowBodyFile` — the text-publish arm of the check is
 * the one place the wording is correct and must survive.
 */
export function leaks(haystack: string, label: string, allowBodyFile = false): void {
  for (const term of TERMS) {
    assert(!haystack.includes(term), `${label}: does not contain ${term.slice(0, 6)}…`);
  }
  if (allowBodyFile) return;
  for (const remedy of [["-", "-", "body", "-", "file"].join(""), ["field", "=", "@", "file"].join("")]) {
    assert(!haystack.includes(remedy), `${label}: carries no body-file advice`);
  }
}

/** A github.com repository URL — the host the push scan exists to check. */
export const GITHUB_URL = `https://github.com/${["example", "owner"].join("-")}/${["example", "repo"].join("-")}.git`;

/** The push verb, assembled from pieces: the offline harness reads a child's COMMAND STRING. */
export const PUSH_VERB = ["pu", "sh"].join("");

/** A new temp dir for one suite's scratch. */
export function scratchDir(prefix: string): string {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

/**
 * The env that pins every public-text check in the block it wraps, plus the
 * cache reset that makes the pin the first read rather than a stale one.
 *
 * The denylist read is cached process-wide on path + mtime + size, so a block
 * that only sets `PI_ENSEMBLE_PUBLIC_DENYLIST` can be handed the previous
 * block's entries — and a block that sets nothing is handed the operator's own
 * list at its default path. The runner's isolated HOME does not shield that
 * path, because the reader resolves it through `os.homedir()`. So one host entry
 * can refuse a body write that the fixture means to allow, and the suite's
 * verdict becomes a property of the machine. A suite that judges a publish
 * therefore pins the list AND resets the cache, in one call.
 *
 * Terms stay assembled rather than literal (see the module header). A caller
 * that needs its own text refused passes its own `terms`.
 */
export function pinned(
  dir: string,
  terms: readonly string[] = TERMS,
): { env: Record<string, string>; file: string } {
  const file = path.join(dir, "denylist");
  writeFileSync(file, `${terms.join("\n")}\n`, "utf8");
  resetDenylistCacheForTests();
  return { env: { PI_ENSEMBLE_PUBLIC_DENYLIST: file }, file };
}
