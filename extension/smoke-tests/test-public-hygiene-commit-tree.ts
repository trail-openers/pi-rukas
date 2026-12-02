/**
 * test-public-hygiene-commit-tree.ts — the plumbing verb that writes a COMMIT
 * object is scanned like `git commit` (#2672 slice 2, AC3).
 *
 * `git commit-tree <tree> -p <parent> -m <msg>` sat in the gap between the two
 * halves of the guard: the commit reader declined it (git's own verb word there is
 * `commit-tree`, not `commit`) while the raw-text backstop matched it, so every
 * form of it — `-m`, `-F`, the glued and the bundled spellings — was refused as a
 * publish the guard could not see, body-file advice and all. Meanwhile a term in
 * that message reached the remote through the guard's silence about the message
 * itself. Three rules, three blocks:
 *
 * 1. THE MESSAGE IS READ: `-m`, `--message`, `-F`, `--file`, their glued and
 *    bundled forms, behind a wrapper, and behind a `git -C <dir>`. A denylisted
 *    message refuses with the denylist LINE NUMBER and nothing else; the refusal
 *    carries no body-file advice (the whole-refusal arm), and no term.
 * 2. THE SURFACE THE MESSAGE REFUSES IS NOT A VISIBILITY ANSWER. Every
 *    executor-bearing row here pins the visibility seam — `public` refuses,
 *    `private` excuses — so a refusal is proven to come from the message and not
 *    from a fallback path that happens to check.
 * 3. THE CONTROLS: a clean message passes with NO unseen-publish refusal, the
 *    driver's own in-process plumbing shape passes, the tree operand is never read
 *    as the message, and `git commit -a` / `git commit -o x` / `git status` / a
 *    non-git `commit` stay non-publishes.
 *
 * Offline, synthetic terms, a scratch denylist always. The verbs are assembled
 * because the harness that runs this suite guards a child's publish verbs by
 * reading the command string.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readPublicDenylist, resetDenylistCacheForTests } from "../src/public-denylist.ts";
import {
  inspectCommand,
  resetPublicHygieneRegistrationForTests,
} from "../src/public-hygiene-guard.ts";
import {
  COMMIT_TREE_VERB,
  commitTreeMessageReason,
  isCommitTreeArgv,
} from "../src/public-hygiene-plumbing.ts";
import { refusalFor } from "../src/public-hygiene-refusals.ts";
import { scanPublishSurfaces } from "../src/public-hygiene-scan.ts";
import {
  type VisibilityFn,
  resetVisibilityCacheForTests,
} from "../src/public-hygiene-visibility.ts";
import type { ExecFn } from "../src/worktree.ts";
import { withEnv } from "./lib/env-scope.ts";
import { leaks, scratchDenylist, scratchDir } from "./lib/hygiene-denylist-fixture.ts";
import { between } from "./lib/hygiene-refusal-clause.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const GIT = ["gi", "t"].join("");
const COMMIT = ["commi", "t"].join("");
const TREE = ["tr", "ee"].join("");
const MSG = ["-", "m"].join("");
const FILE = ["-", "F"].join("");
const AM = ["-a", "m"].join("");
const PUSH = ["pu", "sh"].join("");
/** The renderer's body-file advice, assembled so a refusal that prints it is caught. */
const BODY_FILE = ["--", "body", "-", "file"].join("");
const FIELD_FILE = ["field", "=", "@", "file"].join("");
/** The subject this module's own sentence prints, spelled the same way here. */
const LOCATION_PHRASE = ["commit", "message"].join(" ");

/** A tree object id: the operand that must never be read as the message. */
const TREE_OID = "0123456789abcdef0123456789abcdef01234567";
const PARENT = "fedcba9876543210fedcba9876543210fedcba98";

const dir = scratchDir("hygiene-commit-tree-");
const { env, terms } = scratchDenylist(dir);
const TERM = terms[0] ?? "";
const deny = () => readPublicDenylist(env);
const noExec: ExecFn | undefined = undefined;

/** A message file whose content is the publish, for the `-F`/`--file` forms. */
writeFileSync(path.join(dir, "msg.txt"), `deploy to ${TERM} tonight\n`, "utf8");
writeFileSync(path.join(dir, "clean.txt"), "chore: a perfectly public note\n", "utf8");

/** The plumbing command, built from the same fragments every row uses. */
const ct = (flags: string): string =>
  `${GIT} ${COMMIT_TREE_VERB} ${TREE_OID} -p ${PARENT} ${flags}`;

async function ask(command: string, visibility?: VisibilityFn) {
  resetPublicHygieneRegistrationForTests();
  resetDenylistCacheForTests();
  resetVisibilityCacheForTests();
  return inspectCommand(command, dir, noExec, deny, {
    pushVerb: PUSH,
    remoteUrl: async () => "https://github.com/example-owner/example-repo.git",
    visibility,
  });
}

const blocked = (d: Awaited<ReturnType<typeof ask>>): boolean => d !== undefined;

/** The visibility seam every executor-bearing row pins (decision 5). */
const PUBLIC: VisibilityFn = async () => false;
const PRIVATE: VisibilityFn = async () => true;

await withEnv(env, async () => {
  // ─────────────────────────────────────────────────────────────────────────
  // 1. THE MESSAGE IS READ, and a denylisted one refuses on the line number only.
  // ─────────────────────────────────────────────────────────────────────────
  const dirtyForms: readonly { label: string; command: string }[] = [
    { label: "-m separate", command: ct(`${MSG} wire-${TERM}-in`) },
    { label: "--message", command: ct(`--message deploy-to-${TERM}`) },
    { label: "-m glued", command: ct(`${MSG}${TERM}`) },
    { label: "-m bundled cluster", command: ct(`${AM}${TERM}`) },
    { label: "-F file", command: ct(`${FILE} msg.txt`) },
    { label: "-F glued file", command: ct(`${FILE}msg.txt`) },
    { label: "--file", command: ct("--file msg.txt") },
    { label: "wrapped by sudo", command: `sudo ${ct(`${MSG}${TERM}`)}` },
    {
      label: "absolute git path",
      command: `/usr/bin/${GIT} ${COMMIT_TREE_VERB} ${TREE_OID} -p ${PARENT} ${MSG} ${TERM}`,
    },
    {
      label: "git -C <dir>",
      command: `${GIT} -C ${dir} ${COMMIT_TREE_VERB} ${TREE_OID} -p ${PARENT} ${MSG} ${TERM}`,
    },
  ];
  for (const { label, command } of dirtyForms) {
    const d = await ask(command, PUBLIC);
    assert(
      blocked(d) && d?.verdict.kind === "denylist",
      `${label}: a denylisted commit-tree message is BLOCKED against the denylist (got ${d?.verdict?.kind ?? "allow"})`,
    );
    assert(
      (d?.reason ?? "").includes("denylist line 1"),
      `${label}: the refusal names the denylist line number of the entry that fired (line 1 is this fixture's term)`,
    );
    assert(!(d?.reason ?? "").includes(TERM), `${label}: the refusal carries no term`);
    assert(
      !(d?.reason ?? "").includes("--body-file"),
      `${label}: a commit-tree refusal sends the agent to no body file`,
    );
    assert(
      !(d?.reason ?? "").includes("-F field=@file"),
      `${label}: and no gh field-file advice either`,
    );
    leaks(d?.reason ?? "", `commit-tree ${label}`);
    assert(
      d?.verdict.kind === "denylist" && d.verdict.location.includes("commit message"),
      `${label}: the refusal names the commit message as the surface`,
    );
    assert(
      (d?.reason ?? "").includes("PI_ENSEMBLE_PUBLIC_HYGIENE=0"),
      `${label}: the refusal still names the escape hatch`,
    );
  }

  // The whole-refusal arm, read back as the agent reads it. A denylist MATCH on a
  // message is decided by the SHARED hit pass (`firstHit()` ->
  // `publicTextProblem()`), not by this module - the module header names the
  // suites that police that line - so what is pinned here is the arm this module
  // does own: a problem that carries its own whole refusal, `selfRefusal`, which
  // `refusalFor()` prints verbatim. Drop the marking and the renderer wraps the
  // clause in its own subject and appends the body-file remedy, so the row below
  // reddens on exactly that mutation. A message refusal's clause is driven through
  // the shared readers with an operand the guard cannot open at all: that is what
  // makes the problem arm, and `location: "commit message"` is the one location
  // whose generic remedy already mentions `-m` and `-F` - so the body-file and
  // gh-field phrases below can only ever come from the generic arm, never from the
  // sentence this module prints.
  //
  // `between` is used the way the push-source suites use it: an assertion that some
  // phrase appears somewhere in a refusal proves nothing, because every arm can
  // print it for an unrelated reason. The fragment between the two phrases this
  // module owns is the answer, and it is the cause plus the denylist LINE NUMBER.
  const unreadable = await ask(ct(`${FILE} ${path.join(dir, "no-such-message-file.txt")}`), PUBLIC);
  assert(
    blocked(unreadable) && unreadable?.verdict.kind === "unreadable",
    `the message-file arm of the refusal is reached (got ${unreadable?.verdict?.kind ?? "allow"})`,
  );
  const reason = unreadable?.reason ?? "";
  const printed = between(
    reason,
    `The ${LOCATION_PHRASE} of the ${COMMIT_TREE_VERB.toLowerCase()} `,
    ".",
  );
  assert(
    printed !== "" &&
      !printed.includes(BODY_FILE) &&
      !printed.includes(FIELD_FILE) &&
      !printed.includes(FILE),
    `the clause this module prints carries no body-file, gh-field or message-file advice (${JSON.stringify(printed)})`,
  );
  // The two phrases the generic renderer owns, and the two the commit-message
  // remedy owns. They are assembled here so the row below can name them: a
  // commitment this module never printed any of them is what the marking buys, and
  // the arm that prints them is the arm the marking closes.
  const GENERIC_ADVICE = [
    ["--", "body"].join(""),
    ["fiel", "d="].join(""),
    ["@", "file"].join(""),
    ["put the bo", "dy"].join(""),
  ];
  for (const advice of [...GENERIC_ADVICE, BODY_FILE, FIELD_FILE]) {
    assert(
      !reason.includes(advice),
      `the printed refusal carries no ${advice} advice, which is what drops selfRefusal prints`,
    );
  }
  assert(
    !printed.includes("the added lines") && !reason.includes("added lines ("),
    "a message refusal cites no path and no sha - those belong to an added line",
  );
  // The denylist arm of the same sentence, and the one locator it is allowed to
  // print: the denylist entry's LINE NUMBER, and neither the term nor a path nor a
  // sha. `denylist line 9` is the row of the scratch list this fixture matches (the
  // fixture writes its terms one per line, and line 9 of the file is the last).
  const cited = commitTreeMessageReason("a private-denylist entry matched it", 9);
  assert(
    cited.includes("denylist line 9)"),
    `the match sentence cites the entry's line number (${JSON.stringify(cited.slice(0, 160))})`,
  );
  for (const advice of [BODY_FILE, FIELD_FILE, `${FILE} `, `${FILE}=`]) {
    assert(!cited.includes(advice), `the match sentence carries no ${advice.trim()} advice`);
  }
  assert(
    !cited.includes("the added lines") && !cited.includes("added lines ("),
    "and cites no path and no sha",
  );
  leaks(cited, "the denylist match sentence");
  // The renderer honours the marking: a problem that owns its refusal comes back
  // from `refusalFor()` verbatim, which is the only route the guard takes.
  assert(
    refusalFor(
      { location: LOCATION_PHRASE, reason: cited, selfRefusal: true },
      undefined,
      undefined,
    ) === cited,
    "the guard's renderer prints this module's sentence verbatim",
  );

  // The reader, not just the verdict: the message the guard matched is the message
  // git would write. `-am<term>` publishes `<term>` (getopt hangs the value on the
  // cluster's `m`), and the tree operand is never collected as prose.
  const scan = scanPublishSurfaces(ct(`${MSG} hello-${TERM}`), dir);
  assert(scan.publishes, "a commit-tree with a message is a publish");
  assert(scan.publishKind === "commit message", "and its kind is a commit message");
  assert(
    scan.texts.some((t) => t.text === `hello-${TERM}`),
    "the -m value is the text the scan reads",
  );
  assert(
    !scan.texts.some((t) => t.text.includes(TREE_OID)),
    "the tree operand is never read as the message",
  );
  assert(!scan.texts.some((t) => t.text.includes(PARENT)), "nor is the -p parent operand");
  assert(
    scanPublishSurfaces(ct(`${AM}q${TERM}`), dir).texts.some((t) => t.text === `q${TERM}`),
    "a bundled cluster keeps the letters after m in the message, as getopt parses them",
  );

  // The verb answer, on its own terms: git's globals consume their followers, and
  // a `commit-tree` that is only an operand of another program is not the verb.
  assert(
    isCommitTreeArgv([GIT, COMMIT_TREE_VERB, TREE_OID, "-p", "HEAD", MSG, "x"]),
    "the plumbing verb is recognised after git and its globals",
  );
  assert(
    isCommitTreeArgv([GIT, "-C", "/w", COMMIT_TREE_VERB, TREE_OID]),
    "a -C consumes its directory and the verb is still the verb",
  );
  assert(
    !isCommitTreeArgv([GIT, "log", COMMIT_TREE_VERB]),
    "a commit-tree that is an operand of another git verb is not the plumbing verb",
  );
  assert(
    !isCommitTreeArgv(["docker", "run", "image", COMMIT_TREE_VERB, MSG, "x"]),
    "a non-git program whose operand is the verb publishes nothing",
  );
  assert(
    !isCommitTreeArgv([GIT, COMMIT, "-m", "x"]),
    "the plain commit verb is not the plumbing verb",
  );

  // ─────────────────────────────────────────────────────────────────────────
  // 2. THE VISIBILITY SEAM IS PINNED, so a refusal is proven to come from the
  //    message and not from a fallback that never answered the visibility question.
  // ─────────────────────────────────────────────────────────────────────────
  const dirty = ct(`${MSG} ${TERM}`);
  const checked = await ask(dirty, PUBLIC);
  assert(
    blocked(checked) && checked?.verdict.kind === "denylist",
    "a repo the resolver says is PUBLIC has its commit-tree message checked",
  );
  const excused = await ask(dirty, PRIVATE);
  assert(
    !blocked(excused),
    `the SAME command on a repo the resolver says is PRIVATE is excused (${excused?.reason?.slice(0, 70)})`,
  );
  // The control that makes the pair above mean something: with no answer at all
  // the guard checks (its standing rule), so the two rows cannot both be the
  // result of the visibility question being skipped.
  const unknown = await ask(dirty, async () => {
    throw new Error("no answer");
  });
  assert(blocked(unknown), "a visibility lookup that fails still checks the message");

  // ─────────────────────────────────────────────────────────────────────────
  // 3. THE CONTROLS: clean messages pass, and nothing ordinary became a publish.
  // ─────────────────────────────────────────────────────────────────────────
  const allowed: readonly { label: string; command: string }[] = [
    { label: "clean -m", command: ct(`${MSG} chore-a-perfectly-public-note`) },
    { label: "clean --message", command: ct("--message chore-a-perfectly-public-note") },
    { label: "clean -F", command: ct(`${FILE} clean.txt`) },
    {
      label: "no message flag at all",
      command: `${GIT} ${COMMIT_TREE_VERB} ${TREE_OID} -p ${PARENT}`,
    },
    {
      label: "the driver's own in-process shape",
      command: `${GIT} ${COMMIT_TREE_VERB} ${TREE_OID}^{${TREE}} -p ${PARENT} ${MSG} feat(scope): a public subject`,
    },
    { label: "git status", command: `${GIT} status -s` },
    { label: "commit with no message flag", command: `${GIT} ${COMMIT} -a` },
    { label: "commit cluster with no m/F", command: `${GIT} ${COMMIT} -o x` },
    { label: "a non-git commit", command: `docker run image ${COMMIT}` },
  ];
  for (const { label, command } of allowed) {
    const d = await ask(command, PUBLIC);
    assert(!blocked(d), `${label}: ALLOWED (got ${d?.reason?.slice(0, 80)})`);
    // The old symptom was the opposite of a denylist block: an unseen-publish
    // refusal. Pin its absence by its own words, so a clean plumbing call can
    // never regress into "the guard could not see the publish".
    assert(
      !/could not see the publish/i.test(d?.reason ?? ""),
      `${label}: no unseen-publish refusal for a commit-tree message`,
    );
  }
  // A clean commit-tree message is a publish the scan READ, not one it skipped:
  // `publishes` with a text is the difference between "scanned and clean" and "no
  // surface named, nothing to check".
  const cleanScan = scanPublishSurfaces(ct(`${MSG} chore-a-perfectly-public-note`), dir);
  assert(
    cleanScan.publishes && cleanScan.texts.length === 1,
    "a clean commit-tree message is recorded as a scanned text",
  );

  // The shapes whose message is nowhere the guard can reach stay REFUSALS, and
  // they refuse without the backstop's body-file advice.
  for (const [label, command] of [
    ["a message from standard input", ct(`${FILE} -`)],
    ["a reused message (-C)", ct(`-C ${PARENT}`)],
    ["a reused message (--reuse-message)", ct(`--reuse-message=${PARENT}`)],
  ] as const) {
    const d = await ask(command, PUBLIC);
    assert(
      blocked(d) && d?.verdict.kind === "unreadable",
      `${label}: REFUSED as unreadable (got ${d?.verdict?.kind ?? "allow"})`,
    );
    assert(!(d?.reason ?? "").includes("--body-file"), `${label}: no body-file advice`);
    assert(!(d?.reason ?? "").includes("-F field=@file"), `${label}: no gh field advice`);
    assert(!/could not see the publish/i.test(d?.reason ?? ""), `${label}: the verb WAS seen`);
    leaks(d?.reason ?? "", `commit-tree ${label}`);
    const s = scanPublishSurfaces(command, dir);
    assert(
      s.publishes && s.problems.length > 0 && s.texts.length === 0,
      `${label}: the scan records a problem and reads no text`,
    );
    assert(
      s.problems.every((p) => p.selfRefusal === true),
      `${label}: the problem carries its own whole refusal`,
    );
  }

  // The tree operand is an object id, not a path: a row whose only positional is
  // the tree must not be read as a message file the guard could not open.
  const treeOnly = `${GIT} ${COMMIT_TREE_VERB} ${TREE_OID}`;
  assert(
    !scanPublishSurfaces(treeOnly, dir).problems.some((p) => p.reason.includes("file")),
    "the tree operand is not read as a file operand",
  );
});

rmSync(dir, { recursive: true, force: true });
process.exit(exit);
