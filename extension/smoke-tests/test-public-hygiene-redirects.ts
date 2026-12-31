/**
 * Shell redirects are not refspecs. These rows compare a push with each
 * redirect spelling against the same push without one, then exercise the
 * guard's clean, denylist and unresolved-source decisions on a real fixture.
 */
import { pushRefspecs, refspecSource, splitPushWords } from "../src/public-hygiene-refspecs.ts";
import { pushRemoteName } from "../src/public-hygiene-remote.ts";
import {
  PUSH,
  TERM,
  cleanup,
  commit,
  commitOn,
  git,
  inspect,
  pushCommand,
  reset,
} from "./lib/push-fixture.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const redirects = [
  "2>&1",
  "2>/dev/null",
  "2>file",
  ">out",
  "1>&2",
  "&>file",
  "2> file",
  "> out",
  "2>& 1",
  "&> file",
] as const;

function sources(command: string): string[] {
  const words = splitPushWords(command, PUSH);
  return pushRefspecs(words, PUSH, new Set(["origin"])).refspecs.map(refspecSource);
}

const cleanRefspec = pushCommand("origin main:refs/heads/topic");
const expected = sources(cleanRefspec);
const expectedWords = splitPushWords(cleanRefspec, PUSH);
for (const redirect of redirects) {
  const command = `${cleanRefspec} ${redirect}`;
  const actual = sources(command);
  assert(
    JSON.stringify(actual) === JSON.stringify(expected),
    `${redirect}: parsed sources ${JSON.stringify(actual)} equal ${JSON.stringify(expected)}`,
  );
  assert(
    JSON.stringify(splitPushWords(command, PUSH)) === JSON.stringify(expectedWords),
    `${redirect}: the word splitter drops the redirect`,
  );
}

// Destination resolution sees the same redirect-free argv as source resolution.
assert(
  pushRemoteName(
    ["git", PUSH, "main", "2>", "https://github.com/example-owner/example-repo.git"],
    PUSH,
    new Set(),
  ) === "origin",
  "a redirect target is not adopted as the push destination",
);

// The parser also accepts an already-tokenised argv, not only splitPushWords.
assert(
  JSON.stringify(
    pushRefspecs(
      ["git", PUSH, "origin", "main", "2>", "file"],
      PUSH,
      new Set(["origin"]),
    ).refspecs.map(refspecSource),
  ) === JSON.stringify(["main"]),
  "a spaced redirect is removed from raw argv too",
);
assert(
  JSON.stringify(
    pushRefspecs(["git", PUSH, "origin", "'>out'"], PUSH, new Set(["origin"])).refspecs.map(
      refspecSource,
    ),
  ) === JSON.stringify([">out"]),
  "a quoted redirect-shaped argv word is a literal ref",
);

await reset();
await commit("redirect-clean.txt", "public\n", "chore: clean redirect fixture");
const clean = pushCommand("origin main");
assert((await inspect(clean)) === undefined, "the redirect-free clean push passes");
for (const redirect of redirects) {
  assert(
    (await inspect(`${clean} ${redirect}`)) === undefined,
    `${redirect}: a clean push has the same verdict as without the redirect`,
  );
}
// Quoting makes a redirect-shaped word a literal ref, not a shell redirect.
for (const source of [">out", "2>&1"]) {
  const quoted = pushCommand(`origin '${source}'`);
  assert(
    JSON.stringify(sources(quoted)) === JSON.stringify([source]),
    `${source}: a quoted literal remains a refspec`,
  );
  const hit = await inspect(quoted);
  assert(hit?.verdict.kind === "unreadable", `${source}: a missing quoted ref is refused`);
  assert(hit?.reason.includes(source), `${source}: the refusal names the literal ref`);
}
await reset();

await commitOn(
  "redirect-dirty",
  "redirect-dirty.txt",
  `host = ${TERM}\n`,
  "chore: dirty redirect fixture",
);
const dirty = pushCommand("origin redirect-dirty");
const dirtyBaseline = await inspect(dirty);
assert(dirtyBaseline?.verdict.kind === "denylist", "the redirect-free dirty push is refused");
for (const redirect of redirects) {
  const hit = await inspect(`${dirty} ${redirect}`);
  assert(hit?.verdict.kind === "denylist", `${redirect}: the dirty push is still refused`);
  assert(hit?.reason === dirtyBaseline?.reason, `${redirect}: the refusal is unchanged`);
}
await git("branch", "-D", "redirect-dirty");
await reset();

const missing = "no-such-redirect-source";
const missingCommand = pushCommand(`origin ${missing}`);
const unresolvedBaseline = await inspect(missingCommand);
const unresolved = await inspect(`${missingCommand} 2>&1`);
assert(
  unresolvedBaseline?.verdict.kind === "unreadable",
  "the redirect-free missing source is refused",
);
assert(unresolved?.verdict.kind === "unreadable", "an unresolved source is still refused");
assert(
  unresolved?.reason === unresolvedBaseline?.reason,
  "the redirect does not change the fail-closed refusal",
);
assert(
  unresolved?.reason.includes("a push source could not be resolved to a commit"),
  "the fail-closed source refusal is retained",
);
assert(unresolved?.reason.includes(missing), "the refusal names the source word it tried");

cleanup();
process.exit(exit);
