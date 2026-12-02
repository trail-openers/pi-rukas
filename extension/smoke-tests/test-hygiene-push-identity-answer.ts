/**
 * test-hygiene-push-identity-answer.ts — the identity ANSWER itself, at the module that
 * forms it (#2763 AC2). The scan-level rows in test-hygiene-push-identity.ts ask what the
 * guard reports; these ask what the rule DECIDED, so a rule that quietly stopped excusing
 * anything — or excused a path whose content it never compared — is caught at the decision
 * rather than in a scan whose output happens to look clean.
 *
 * Two answers are load-bearing and each gets its own row:
 *   - the WHOLE-TREE answer. A commit whose tree equals the destination's prints no per-path
 *     numstat rows at all, so the only thing that can excuse it is the tree diff answering
 *     "nothing differs". Drop that arm and every re-emitted line of that commit is reported.
 *   - the `-` ROW. git will not count a binary path, and a rule that read `-` as "zero
 *     added" would excuse content it cannot compare.
 *
 * Synthetic terms only; the push verb is assembled, never written; no assertion prints a term.
 */

import {
  MEASURE_BUFFER,
  PUSH,
  TERM,
  cleanup,
  commitFiles,
  commitOne,
  git,
  listPath,
  inspectWithCommandList,
  listedCommits,
  passThrough,
  remoteHas,
  repo,
  reset,
  scanWith,
  pushCommand,
  transport,
} from "./lib/hygiene-range-rig.ts";
import { parseChunk } from "../src/public-hygiene-chunk.ts";
import { readRangeIdentity, WHOLE_TREE_MATCH } from "../src/public-hygiene-identity.ts";
import { pathsWithAddedLines } from "../src/public-hygiene-identity-reads.ts";
import type { PublishText } from "../src/public-hygiene-types.ts";
import { assert, exit } from "./merge-guard-helpers.ts";
import { isTipRead } from "./lib/hygiene-range-identity-argv.ts";

/** A transport that answers the identity tip read with `stdout` and lets every other read run. */
function spoofedTipRead(stdout: string): typeof passThrough {
  return ((cmd: string, opts: { argv?: string[]; cwd?: string }) => {
    const argv = opts?.argv ?? [];
    if (isTipRead(argv)) return Promise.resolve({ stdout });
    return passThrough(cmd, opts) as never;
  }) as unknown as typeof passThrough;
}

// ── 1. The whole-tree arm. The range adds a file, reformats it, then restores it EXACTLY,
// so the last commit's tree is the destination's. Only that commit can be answered wholesale.
{
  await reset();
  await commitOne("kept/seed.txt", "a public line\n", "chore: the tip holds a file");
  await commitOne("kept/a.txt", `token = ${TERM}\n`, "chore: and the file that carries the term");
  const equalTip = (await git("rev-parse", "HEAD")).trim();
  await remoteHas(equalTip);
  await commitOne("kept/a.txt", `token = ${TERM}\n# touched\n`, "chore: reformat it");
  await commitOne("kept/a.txt", `token = ${TERM}\n`, "chore: restore it exactly");
  const headCommit = (await git("rev-parse", "HEAD")).trim();

  // PRECONDITION: the last commit really holds the tip's TREE, and that tree is not the
  // empty one — a range that added and removed everything would also compare equal and prove
  // nothing about content the destination holds.
  assert(
    (await git("rev-parse", `${headCommit}^{tree}`)) === (await git("rev-parse", `${equalTip}^{tree}`)),
    "PRECONDITION: the range's last commit holds the tip's tree exactly, which is the case the whole-tree arm is for",
  );
  assert(
    (await git("ls-tree", "-r", "--name-only", equalTip)).split("\n").filter((l) => l !== "").length >= 2,
    "PRECONDITION: and that tree is not empty, so the answer is about content the destination holds",
  );

  // PRECONDITION: the commit that CHANGED the file is still reported as adding lines at that
  // path by the reader with no answer consulted. Without this, "excused" would be
  // indistinguishable from "git printed nothing anywhere".
  const reformatChunks: PublishText[] = [];
  for (const commit of (await listedCommits(["main"])).filter((c) => c !== headCommit)) {
    const out = await transport(repo, MEASURE_BUFFER)("git", {
      argv: ["log", "--patch", "--format=", commit, "--not", "--remotes"],
    }).then((r) => r.stdout);
    const texts: PublishText[] = [];
    parseChunk(out, texts, { sha: "", file: "" }, commit, undefined);
    for (const x of texts) if (x.location.includes("kept/a.txt")) reformatChunks.push(x);
  }
  assert(
    reformatChunks.length > 0,
    `PRECONDITION: the commit that changed the file is reported as ${String(reformatChunks.length)} added line(s) at that path (${JSON.stringify(reformatChunks.map((x) => x.text).slice(0, 2))}) — the rule does not silence the range`,
  );

  // PRECONDITION: the per-path read has nothing to say about the tip-equal commit — it prints
  // no rows at all. That is why the whole-tree arm is load-bearing and not a convenience.
  const noRows = await transport(repo, MEASURE_BUFFER)("git", {
    argv: ["diff", "--no-renames", "--numstat", equalTip, headCommit, "--"],
  }).then((r) => r.stdout);
  assert(
    noRows.trim() === "",
    "PRECONDITION: the per-path read prints no rows for a commit whose tree equals the tip's, so only the whole-tree arm can excuse it",
  );

  const wholeTree = await readRangeIdentity({
    command: pushCommand(),
    pushVerb: PUSH,
    remoteNames: ["origin"],
    commits: [headCommit],
    exec: passThrough,
    cwd: repo,
  });
  const answers = [...(wholeTree.answers ?? new Map()).values()];
  assert(
    answers.length === 1 && answers[0].excusable.has(WHOLE_TREE_MATCH),
    `the commit whose tree equals the destination's is answered by the whole-tree arm, not an empty set (${JSON.stringify(answers.map((x) => [...x.excusable]))})`,
  );
  assert(
    answers.length === 1 && answers[0].doubt === undefined,
    "and it is an answer, not a doubt — the tree diff completed and printed no differing path",
  );

  // A reader handed that answer reports none of that commit's re-emitted lines...
  const excusedTexts: PublishText[] = [];
  const headPatch = await transport(repo, MEASURE_BUFFER)("git", {
    argv: ["log", "--patch", "--format=", headCommit, "--not", "--remotes"],
  }).then((r) => r.stdout);
  parseChunk(headPatch, excusedTexts, { sha: "", file: "" }, headCommit, answers[0].excusable);
  assert(
    !excusedTexts.some((x) => x.location.includes("kept/a.txt")),
    `a reader consulting that answer reports none of that commit's lines at the path (${JSON.stringify(excusedTexts.map((x) => x.text).slice(0, 2))})`,
  );
  // ...while the same reader with NO answer reports them, which is what the guard refused
  // before the rule existed.
  const unexcusedTexts: PublishText[] = [];
  parseChunk(headPatch, unexcusedTexts, { sha: "", file: "" }, headCommit, undefined);
  assert(
    unexcusedTexts.some((x) => x.location.includes("kept/a.txt")),
    "and the same reader with no answer does report them — the excuse is what changed, not the patch",
  );

  const equalTree = await scanWith(pushCommand(), passThrough);
  assert(
    !equalTree.problems.some((x) => (x.reason ?? "").toLowerCase().includes("identit")),
    "and the scan that consults the rule completes without an identity problem of its own",
  );
  await reset();
}

// ── 2. The `-` row, at the unit the rule reads it, against git's own row shapes so the
// assertion does not depend on this fixture's git guessing at whether a payload is text.
{
  const binaryRow = pathsWithAddedLines("-\t-\tbin/blob.dat\n");
  assert(
    binaryRow !== undefined && binaryRow.has("bin/blob.dat"),
    `a binary numstat row counts as ADDED, never excused on a count git would not give (${JSON.stringify(binaryRow ? [...binaryRow] : null)})`,
  );
  const mixedRow = pathsWithAddedLines("-\t-\tbin/blob.dat\n0\t0\tkept/a.txt\n");
  assert(
    mixedRow !== undefined && mixedRow.size === 1 && mixedRow.has("bin/blob.dat"),
    `and a counted-zero row beside it is still excused, so the binary rule is not a rule that excuses nothing (${JSON.stringify(mixedRow ? [...mixedRow] : null)})`,
  );
  assert(
    pathsWithAddedLines("") === undefined,
    "and a numstat read that printed no rows is a doubt, not an answer of nothing-was-added",
  );

  // The same shape question at the tip read, whose whole job is to answer with ONE object
  // id. `--quiet` makes an absent ref an empty answer, and a git that echoes its options or
  // warns answers with text. Neither is a tip, and a rule that took any non-empty stdout as
  // one would compare every path against a tree nobody named — and an empty answer that
  // became the empty TREE would excuse a whole commit against nothing at all.
  // `--quiet` makes an absent ref an empty answer, and a git that echoes its options or warns
  // answers with text. Neither is a tip, and a rule that took any non-empty stdout as one
  // would compare every path against a tree nobody named.
  // A tip that is not an object id is DOUBT recorded per commit, and the scan that sees it
  // reads every line: a rule that took any non-empty stdout as a tip would resolve one,
  // diff every path against a tree nobody named, and excuse the ones that matched.
  await commitFiles(
    [
      ["shape/held.txt", `endpoint = ${TERM}\n`],
      ["shape/plain.txt", "a public line\n"],
    ],
    "chore: the destination holds this content",
  );
  const shapeTip = (await git("rev-parse", "HEAD")).trim();
  await remoteHas(shapeTip);
  await commitOne("shape/new.txt", `token = ${TERM}\n`, "chore: add a genuinely new file");
  const shapeCommit = (await git("rev-parse", "HEAD")).trim();
  // PRECONDITION: the range really does hold a path the destination lacks, so "excused"
  // below could only come from a tip the rule invented.
  assert(
    (await git("ls-tree", "-r", "--name-only", shapeTip)).split("\n").every((l) => !l.includes("shape/new.txt")),
    "PRECONDITION: the added path is not in the destination's tree, so a rule with no tip has nothing it could excuse it against",
  );
  for (const [label, stdout] of [
    ["a usage line", "usage: git rev-parse [<options>] <args>\n"],
    ["an empty answer", ""],
    ["a warning line", "warning: ignoring extra argument\n"],
  ] as const) {
    const answered = await readRangeIdentity({
      command: pushCommand(),
      pushVerb: PUSH,
      remoteNames: ["origin"],
      commits: [shapeCommit],
      exec: spoofedTipRead(stdout),
      cwd: repo,
    });
    const answers = [...(answered.answers ?? new Map()).values()];
    assert(
      answered.problem === undefined &&
        answers.length === 1 &&
        answers[0].excusable.size === 0 &&
        !answers[0].excusable.has(WHOLE_TREE_MATCH) &&
        answers[0].doubt !== undefined,
      `a tip read answering ${label} leaves the commit unanswered with the doubt recorded, and never earns the whole-tree excuse (${JSON.stringify(answers.map((x) => [...x.excusable]))}, doubt ${JSON.stringify(answers.map((x) => x.doubt))})`,
    );
    const scan = await scanWith(pushCommand(), spoofedTipRead(stdout));
    assert(
      scan.texts.some((x) => x.text.includes(TERM) && x.location.includes("shape/new.txt")) &&
        !scan.texts.some((x) => x.location.includes("shape/held.txt")) &&
        scan.problems.length === 0,
      `and the scan that sees it reads the whole range — the added path is named, and the push is not refused for a read that merely went quiet (${label}: ${JSON.stringify(scan.texts.filter((x) => x.location.startsWith("added")).map((x) => x.location.slice(-22)))})`,
    );
    const guard = await inspectWithCommandList(pushCommand(), spoofedTipRead(stdout), listPath);
    assert(
      guard !== undefined && (guard.reason ?? "").includes("shape/new.txt"),
      `and the guard still refuses it on content, naming the path (${label})`,
    );
  }
  await reset();
}

cleanup();
process.exit(exit);
