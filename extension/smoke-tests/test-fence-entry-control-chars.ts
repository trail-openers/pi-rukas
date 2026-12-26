#!/usr/bin/env bun
/**
 * #3143: `neutraliseFenceEntry` cleans text that reaches a prompt or a log line
 * (a new `$HOME` entry's name, an out-of-scope entry). A raw control character
 * in it can repaint a terminal or hide text from a reader, so each run of them
 * becomes one space. The tests that pinned this were removed with the code they
 * also covered; this file keeps the surviving behaviour pinned.
 *
 * Run: cd extension && bun run smoke-tests/test-fence-entry-control-chars.ts
 */
import assert from "node:assert/strict";
import { neutraliseFenceEntry } from "../src/plan-fence-render.ts";

const cases: Array<[string, string, string]> = [
  ["escape sequence", "a\u001b[31mb", "a [31mb"],
  ["a run of control characters is one space", "a\u0000\u0007\u001bb", "a b"],
  ["delete and C1 controls", "a\u007fb\u009bc", "a b c"],
  ["line and paragraph separators", "a\u2028b\u2029c", "a b c"],
  ["word joiner and byte-order mark", "a\u2060b\ufeffc", "a b c"],
  ["newline and carriage return", "a\r\nb", "a b"],
  ["a tab stays white space", "a\tb", "a b"],
  ["backticks can not close a code span", "a`b`", "a'b'"],
  ["plain text is untouched", "src/plain-name.ts", "src/plain-name.ts"],
];
for (const [name, input, want] of cases) {
  assert.equal(neutraliseFenceEntry(input), want, name);
}
console.log(`ok: ${cases.length} cases`);
