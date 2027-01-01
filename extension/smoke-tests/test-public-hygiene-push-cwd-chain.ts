/**
 * The directory a push scan reads when later commands move the shell or git.
 * The push's own segment wins; with no push, the existing last-segment answer
 * is preserved.
 */

import { pushGitCwd } from "../src/public-hygiene-cwd.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const PUSH = ["pu", "sh"].join("");
const cwd = "/session";

const cases = [
  {
    name: "a later non-push git -C does not move the push scan",
    command: `git -C /push ${PUSH} origin main && git -C /other status`,
    expected: "/push",
  },
  {
    name: "a later cd does not move the push scan",
    command: `git -C /push ${PUSH} origin main && cd /other`,
    expected: "/push",
  },
  {
    name: "the last of two pushes supplies the directory",
    command: `git -C /first ${PUSH} origin a && git -C /second ${PUSH} origin b`,
    expected: "/second",
  },
  {
    name: "a cd before the push still moves it",
    command: `cd /before && git ${PUSH} origin main`,
    expected: "/before",
  },
  {
    name: "a command with no push keeps the last-segment fallback",
    command: "git -C /one status && git -C /two log",
    expected: "/two",
  },
] as const;

for (const test of cases) {
  assert(pushGitCwd(cwd, test.command) === test.expected, test.name);
}

process.exit(exit);
