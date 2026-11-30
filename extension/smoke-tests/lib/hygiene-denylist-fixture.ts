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
 * `test-public-hygiene-push-source-refusal.ts`.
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

/** Every string a refusal could print, checked for every term in one pass. */
export function leaks(haystack: string, label: string): void {
  for (const term of TERMS) {
    assert(!haystack.includes(term), `${label}: does not contain ${term.slice(0, 6)}…`);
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
