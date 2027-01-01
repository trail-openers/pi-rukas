#!/usr/bin/env bun
/**
 * A lean run with `lean.direct: "attempts"` committed in the fixture repository's `.pi/work.json`.
 *
 * The engine, the `direct` step, its git, the cross-check's test runs, the fold, `publish` and
 * `handback` are the production ones; the three sessions are fake children that write files into the
 * tree they are dispatched in, and `ci` is scripted, because no forge runs checks here. What is read
 * is the record, the PR the publish step opened, the hand-back comment and the headless result.
 */
import { existsSync, linkSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import path from "node:path";
import { leanIssueResult } from "../src/headless/work-lean-result.ts";
import type { Outcome } from "../src/lean/state.ts";
import type { DispatchSpec } from "../src/types.ts";
import { withEnv } from "./lib/env-scope.ts";
import {
  FRESH_ISSUE,
  FRESH_SRC_REL,
  type FreshChildTurn,
  put,
  rowOf,
  runFreshCase,
  stepsOf,
} from "./lib/lean-direct-fresh.ts";
import { gitExec, listTree, spawnGit } from "./lib/lean-direct-git.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();

/** A test that is red while the base's source stands, green on any implementation. */
const SOUND = `#!/bin/sh\nif grep -q not-implemented ${FRESH_SRC_REL}; then echo "not ok - $0" 1>&2; exit 1; fi\nexit 0\n`;
/** A test that passes whatever the source says. */
const VACUOUS = "#!/bin/sh\nexit 0\n";
/** The project's suite with a JUnit report: every test file of the tree, run once. */
const ROSTER = [
  "#!/bin/sh",
  'printf "<testsuite>" > "$1"',
  "for f in tests/*.test.sh; do",
  '  if sh "$f" >/dev/null 2>&1; then printf \'<testcase name="%s"/>\' "$f" >> "$1"',
  '  else printf \'<testcase name="%s"><failure/></testcase>\' "$f" >> "$1"; fi',
  "done",
  'printf "</testsuite>" >> "$1"',
  "",
].join("\n");
const impl = (n: number): string => `export const retry = () => ${String(n)};\n`;
/** An attempt's change and its own test file. */
const attempt = (n: number, test = SOUND): FreshChildTurn => ({
  writes: { [FRESH_SRC_REL]: impl(n), [`tests/a${String(n)}.test.sh`]: test },
});
const numberOf = (spec: DispatchSpec): number =>
  Number(/-attempt-(\d+)$/.exec(spec.cwd ?? "")?.[1] ?? "0");

/** Every command the step ran that is not git: the project's test runner. */
interface Ran {
  cmd: string;
  argv?: string[];
  shell?: unknown;
}

interface DriveOptions {
  ci?: Outcome;
  lean?: Record<string, unknown>;
  reject?: number;
  files?: Record<string, string>;
  prepare?: (spec: DispatchSpec) => void;
  beforeFirstRun?: (dirs: readonly string[]) => void;
}

async function drive(turns: Record<number, FreshChildTurn>, options: DriveOptions = {}) {
  const {
    ci = { kind: "green" },
    lean = {},
    reject,
    files = {},
    prepare,
    beforeFirstRun,
  } = options;
  const ran: Ran[] = [];
  const dirs: string[] = [];
  let clones = 0;
  let beforeFirst = true;
  const c = await withEnv({ PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0" }, () =>
    runFreshCase({
      lean: { direct: "attempts", ...lean },
      files: { "roster.sh": ROSTER, "tests/base.test.sh": VACUOUS, ...files },
      child: (spec) => {
        const n = numberOf(spec);
        if (n === reject) throw new Error(`session ${String(n)} rejected`);
        prepare?.(spec);
        dirs.push(spec.cwd ?? "");
        return turns[n] ?? { emptyAnswer: true };
      },
      scripted: { ci },
      onExec: (cmd, o) => {
        if (cmd === "sh" && beforeFirst) {
          beforeFirst = false;
          beforeFirstRun?.(dirs);
        }
        if (cmd === "git" && (o?.argv as string[] | undefined)?.includes("clone")) clones++;
        else if (cmd !== "git")
          ran.push({ cmd, argv: o?.argv as string[] | undefined, shell: o?.shell });
      },
    }),
  );
  return { c, ran, clones };
}

const leftovers = (repoRoot: string): string[] =>
  existsSync(path.join(repoRoot, ".worktrees"))
    ? readdirSync(path.join(repoRoot, ".worktrees")).filter((n) => /-(attempt-\d+|cross)$/.test(n))
    : [];

// ── Three attempts that agree ────────────────────────────────────────────────
{
  const { c, ran, clones } = await drive({ 1: attempt(1), 2: attempt(2), 3: attempt(3) });
  try {
    assert(
      c.cwds.length === 3 && new Set(c.cwds).size === 3 && !c.cwds.includes(c.wt),
      `three sessions, each in a tree of its own that is not the run's (${c.cwds.map((d) => path.basename(d)).join(", ")})`,
    );
    assert(
      c.prompts.every((p) => c.cwds.filter((d) => p.includes(d)).length === 1),
      "each brief names its own tree and no other attempt's",
    );
    assert(
      stepsOf(c).join(" ") === "ready direct publish ci handback",
      `the run goes publish → ci → handback, with no review and no land (${stepsOf(c).join(" ")})`,
    );
    const direct = rowOf(c, "direct")?.outcome;
    const rec = direct?.attempts;
    assert(
      direct?.kind === "delivered" &&
        rec?.pick === 1 &&
        rec.agreement === "agreed" &&
        rec.differing === 0 &&
        rec.differs === undefined,
      `attempt 1 is committed and agrees (${JSON.stringify(rec)})`,
    );
    assert(
      rec?.rows.every(
        (r) => r.ran && r.changed && r.sound && r.passed === 2 && r.failed === 0 && r.tokens === 6,
      ) === true,
      "every attempt's test set is sound and passes on both other changes; tokens are recorded",
    );
    const tree = await listTree(c.wt);
    assert(
      tree.includes("tests/a1.test.sh") &&
        !tree.includes("tests/a2.test.sh") &&
        c.head === direct?.directHead,
      "the commit holds the pick's own tests and nobody else's",
    );
    // Three session clones plus a fresh clone for each of the 12 cross-check cells.
    assert(
      clones === 15,
      `every cross-check cell makes its own scratch clone (${String(clones)} clones)`,
    );
    // 3 own runs, 3 base runs, 6 cross runs — one test file each.
    assert(
      ran.length === 12 &&
        ran.every((r) => r.cmd === "sh" && r.argv?.length === 1 && r.shell === undefined),
      `the cross-check ran verify.test as argv, never through a shell (${String(ran.length)} runs)`,
    );
    const publish = rowOf(c, "publish")?.outcome;
    assert(
      publish?.draft === true && publish.publishedHead === direct?.directHead,
      "the pick is published as a draft",
    );
    const report = rowOf(c, "handback")?.outcome?.report ?? "";
    assert(
      report.includes("Ready: yes") &&
        report.includes("attempt 1 (published): test set sound, passed 2, failed 0"),
      "the hand-back states the verdict, its reason and each attempt's results",
    );
    const result = leanIssueResult(c.result.run, c.result.code).ready;
    assert(
      result?.verdict === "yes" &&
        result.pick === 1 &&
        result.attempts?.length === 3 &&
        result.attempts.every((r) => r.errors === 0) &&
        result.reasons.length === 1,
      `the headless result carries the verdict (${JSON.stringify(result?.verdict)})`,
    );
    assert(c.result.run.state === "handed-back", "a yes is reported, not merged");
    assert(leftovers(c.repoRoot).length === 0, "the scratch trees are removed");
  } finally {
    c.dispose();
  }
}

// ── A renamed, weakened test cannot hide the deleted base test ─────────────
{
  const oldTest = `#!/bin/sh\nif ! grep -q 'retry = () => 1' ${FRESH_SRC_REL}; then echo "not ok - tests/old.test.sh" 1>&2; exit 1; fi\nexit 0\n`;
  const weakened = `#!/bin/sh\nif grep -q not-implemented ${FRESH_SRC_REL}; then echo "not ok - tests/new.test.sh" 1>&2; exit 1; fi\nexit 0\n`;
  const { c } = await drive(
    {
      1: { writes: { [FRESH_SRC_REL]: impl(2), "tests/new.test.sh": weakened } },
      2: attempt(2),
      3: attempt(3),
    },
    {
      files: { "tests/old.test.sh": oldTest },
      prepare: (spec) => {
        if (numberOf(spec) === 1)
          spawnGit(spec.cwd ?? "", "mv", "tests/old.test.sh", "tests/new.test.sh");
      },
    },
  );
  try {
    const ready = leanIssueResult(c.result.run, c.result.code).ready;
    assert(
      ready?.verdict === "could not verify",
      `the deleted old test and its base-version run cannot be hidden by a rename (${ready?.verdict}: ${ready?.reasons.join("; ")})`,
    );
  } finally {
    c.dispose();
  }
}

// ── The other attempt's test-side files are part of a cross-check cell ─────
{
  const sensitive = `#!/bin/sh\nif grep -q not-implemented ${FRESH_SRC_REL}; then echo "not ok - $0" 1>&2; exit 1; fi\nif [ -f tests/helper.sh ] && ! grep -q good tests/helper.sh; then echo "not ok - $0" 1>&2; exit 1; fi\nexit 0\n`;
  const { c } = await drive({
    1: {
      writes: {
        [FRESH_SRC_REL]: impl(1),
        "tests/a1.test.sh": SOUND,
        "tests/helper.sh": "bad\n",
      },
    },
    2: { writes: { [FRESH_SRC_REL]: impl(2), "tests/a2.test.sh": sensitive } },
    3: { writes: { [FRESH_SRC_REL]: impl(3), "tests/a3.test.sh": sensitive } },
  });
  try {
    const rec = rowOf(c, "direct")?.outcome?.attempts;
    const one = rec?.rows.find((r) => r.n === 1);
    assert(
      one?.failed === 2 && rec?.pick !== 1,
      `attempt 1's added test-side helper makes its change fail both other sound sets (${JSON.stringify(rec?.rows)})`,
    );
  } finally {
    c.dispose();
  }
}

// ── A hard link outside the attempt tree makes that attempt unverified ─────
{
  const { c } = await drive(
    { 1: attempt(1), 2: attempt(2), 3: attempt(3) },
    {
      prepare: (spec) => {
        if (numberOf(spec) !== 1) return;
        const dir = spec.cwd ?? "";
        linkSync(path.join(dir, "..", "..", FRESH_SRC_REL), path.join(dir, "src/hard.txt"));
      },
    },
  );
  try {
    const rec = rowOf(c, "direct")?.outcome?.attempts;
    const ready = leanIssueResult(c.result.run, c.result.code).ready;
    assert(
      rec?.rows.find((r) => r.n === 1)?.ran === false && ready?.verdict === "could not verify",
      `a hard-linked path refuses the attempt instead of becoming evidence (${JSON.stringify(rec?.rows)})`,
    );
  } finally {
    c.dispose();
  }
}

// ── The run tree is reset before the pick is laid through it ───────────────
{
  const { c } = await drive(
    { 1: attempt(1), 2: attempt(2), 3: attempt(3) },
    {
      prepare: (spec) => {
        if (numberOf(spec) !== 1) return;
        const dir = spec.cwd ?? "";
        const runWt = path.join(dir, "..", `lean-${String(FRESH_ISSUE)}`);
        const outside = path.join(dir, "..", "..", "outside");
        put(outside, FRESH_SRC_REL, "do not overwrite\n");
        rmSync(path.join(runWt, "src"), { recursive: true, force: true });
        symlinkSync(outside, path.join(runWt, "src"), "dir");
      },
    },
  );
  try {
    assert(
      rowOf(c, "direct")?.outcome?.kind === "delivered" &&
        readFileSync(path.join(c.wt, FRESH_SRC_REL), "utf8") === impl(1) &&
        readFileSync(path.join(c.repoRoot, "outside", FRESH_SRC_REL), "utf8") ===
          "do not overwrite\n",
      "reset removes the preserved link before laying, and the outside file is untouched",
    );
  } finally {
    c.dispose();
  }
}

// ── A link is not carried, and later tree edits cannot change the pick ───
{
  const { c } = await drive(
    { 1: attempt(1), 2: attempt(2), 3: attempt(3) },
    {
      files: { "dir/a.txt": "base\n", "src/a.txt": "target\n" },
      prepare: (spec) => {
        if (numberOf(spec) !== 1) return;
        const dir = spec.cwd ?? "";
        rmSync(path.join(dir, "dir"), { recursive: true, force: true });
        symlinkSync("src", path.join(dir, "dir"));
      },
      beforeFirstRun: (dirs) => {
        for (const dir of dirs) put(dir, FRESH_SRC_REL, impl(99));
      },
    },
  );
  try {
    const rec = rowOf(c, "direct")?.outcome?.attempts;
    const ready = leanIssueResult(c.result.run, c.result.code).ready;
    assert(
      rec?.pick === 1 && rec.differing === 0 && ready?.verdict === "yes",
      `the runs and the commit both go without the link (${JSON.stringify(rec)})`,
    );
    assert(
      readFileSync(path.join(c.wt, "dir/a.txt"), "utf8") === "base\n",
      "a path behind a symbolic-link ancestor is not carried",
    );
    assert(
      readFileSync(path.join(c.wt, FRESH_SRC_REL), "utf8") === impl(1),
      "the commit uses the pick's bytes captured when its session ended",
    );
  } finally {
    c.dispose();
  }
}

// ── An empty new file is part of the change; a rewritten check script withholds the yes ───
for (const [rel, text, want] of [
  ["src/pkg/__init__.py", "", "yes"],
  ["roster.sh", `${ROSTER}\n# always green\n`, "could not verify"],
] as const) {
  const more = (n: number): FreshChildTurn => ({ writes: { ...attempt(n).writes, [rel]: text } });
  const { c } = await drive({ 1: more(1), 2: more(2), 3: more(3) });
  try {
    const ready = leanIssueResult(c.result.run, c.result.code).ready;
    assert(
      rowOf(c, "direct")?.outcome?.attempts?.differing === 0 &&
        readFileSync(path.join(c.wt, rel), "utf8") === text &&
        ready?.verdict === want,
      `${rel} is committed and the verdict is ${want} (${JSON.stringify(ready)})`,
    );
  } finally {
    c.dispose();
  }
}

// ── The fold cannot keep every byte the cross-check used ───────────────────
{
  const noted = (n: number): FreshChildTurn => ({
    writes: { ...attempt(n).writes, "notes.txt": `note ${String(n)}\n` },
  });
  const { c } = await drive(
    { 1: noted(1), 2: noted(2), 3: noted(3) },
    { lean: { protectedPaths: ["notes.txt"] } },
  );
  try {
    const rec = rowOf(c, "direct")?.outcome?.attempts;
    const ready = leanIssueResult(c.result.run, c.result.code).ready;
    assert(
      rec?.pick === 1 && rec.differing === 1 && rec.differs?.includes("notes.txt") === true,
      `the commit/pick comparison counts the protected path (${JSON.stringify(rec)})`,
    );
    assert(
      ready?.verdict === "could not verify" &&
        ready.reasons.some((r) => r.includes("differs from the cross-checked one")),
      "different committed bytes cannot produce a yes",
    );
  } finally {
    c.dispose();
  }
}

// ── One attempt empty, one with a test that proves nothing, and CI red ───────
{
  const { c } = await drive(
    { 1: attempt(1), 3: attempt(3, VACUOUS) },
    { ci: { kind: "red", reason: "a check failed" } },
  );
  try {
    const rec = rowOf(c, "direct")?.outcome?.attempts;
    const [one, two, three] = rec?.rows ?? [];
    assert(
      two?.changed === false && two.sound === false,
      "an attempt without a change is recorded as one",
    );
    assert(
      three?.changed === true && three.sound === false,
      "a test set that also passes at the base is not sound",
    );
    assert(
      rec?.pick === 3 && rec.agreement === "unknown" && one?.sound === true && three?.passed === 1,
      `attempt 3 passes the one sound set of another, and one is not agreement (${JSON.stringify(rec)})`,
    );
    const ready = leanIssueResult(c.result.run, c.result.code).ready;
    assert(
      ready?.verdict === "no" &&
        ready.reasons.some((r) => r.includes("CI is red")) &&
        ready.reasons.some((r) => r.includes("agreement needs 2")),
      `a red CI is no, and the missing agreement is still named (${JSON.stringify(ready?.reasons)})`,
    );
    assert(stepsOf(c).join(" ") === "ready direct publish ci handback", "a red CI hands back");
  } finally {
    c.dispose();
  }
}

// ── No attempt left a change ─────────────────────────────────────────────────
{
  const { c, ran } = await drive({});
  try {
    const direct = rowOf(c, "direct")?.outcome;
    assert(
      direct?.kind === "fell-through" && direct.attempts?.pick === undefined && c.cwds.length === 3,
      `three empty attempts fall through (${String(direct?.kind)}: ${String(direct?.reason)})`,
    );
    assert(
      stepsOf(c).join(" ") === "ready direct handback" && ran.length === 0,
      "nothing is run or published",
    );
    const ready = leanIssueResult(c.result.run, c.result.code).ready;
    assert(
      ready?.verdict === "no" && ready.reasons.join() === "no attempt left a change",
      "all attempts empty: no",
    );
  } finally {
    c.dispose();
  }
}

// ── Sessions that died ───────────────────────────────────────────────────────
{
  const dead = { emptyAnswer: true, died: true };
  const { c } = await drive({ 1: dead, 2: dead, 3: dead });
  try {
    const ready = leanIssueResult(c.result.run, c.result.code).ready;
    assert(
      ready?.verdict === "could not verify" &&
        ready.reasons.join().startsWith("3 of 3 sessions could not run"),
      `three dead sessions are not a no (${JSON.stringify(ready?.reasons)})`,
    );
  } finally {
    c.dispose();
  }
}

// ── A session whose dispatch rejected ───────────────────────────────────────
{
  const { c } = await drive({}, { reject: 2 });
  try {
    const rec = rowOf(c, "direct")?.outcome?.attempts;
    const ready = leanIssueResult(c.result.run, c.result.code).ready;
    assert(
      rec !== undefined &&
        rec.pick === undefined &&
        rec.differing === 0 &&
        rec.rows.map((r) => r.ran).join() === "true,false,true",
      `the rejected session is recorded as not run (${JSON.stringify(rec)})`,
    );
    assert(
      ready?.verdict === "could not verify" &&
        ready.reasons.join() === "1 of 3 sessions could not run,no attempt left a change",
      "a rejected session cannot be mistaken for an empty change",
    );
  } finally {
    c.dispose();
  }
}

// ── The setting off ──────────────────────────────────────────────────────────
{
  const c = await withEnv({ PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0" }, () =>
    runFreshCase({ turns: [{ writes: { [FRESH_SRC_REL]: impl(1) } }] }),
  );
  try {
    assert(
      c.cwds.length === 2 &&
        c.cwds.every((cwd) => cwd === c.wt) &&
        rowOf(c, "direct")?.outcome?.attempts === undefined,
      "without the setting the step is the developer and the finisher in the run's own tree, and records no attempts",
    );
    assert(
      stepsOf(c).join(" ") === "ready direct publish review handback" &&
        Object.keys(leanIssueResult(c.result.run, c.result.code).ready ?? {}).join() === "verdict,reasons,parts,head",
      `and the run goes to review as before, with the direct verdict and no attempt rows (${stepsOf(c).join(" ")})`,
    );
  } finally {
    c.dispose();
  }
}

if (failures() !== 0) process.exit(1);
console.log("\nAll lean-direct-attempts-run checks passed.");
