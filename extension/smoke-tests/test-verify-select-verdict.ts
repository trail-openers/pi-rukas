#!/usr/bin/env bun
/**
 * #2450 — the selector's verdict reaches the state file.
 *
 * `planDevelopVerify` decided the develop round's command and then threw the
 * decision away: it pushed a sentence onto the caller's `notes` and returned.
 * Every `verify-started` in a state file therefore showed the full command and
 * nothing distinguished a selected run from a whole-graph fallback — which is
 * precisely how the selector stayed dead for a month unnoticed.
 *
 * So the verdict is recorded as a named `WorkEvent` kind (`verify-select`, on the
 * `driver:base-health` precedent of a driver-labelled record), and this asserts it
 * on every branch the issue's R1 commits to:
 *   - the selected run — mode `selected`, with both counts;
 *   - every fallback that produced a reason — mode `full`, naming it;
 *   - the three selection-NOT-attempted paths — no event at all, byte-identical to
 *     today.
 * The note strings stay verbatim beside the structured record (R5): docs quote
 * them, so a test pins them rather than trusting a reword to have been harmless.
 *
 * The #2766 block drives the same seam for a change that ADDS a smoke test, from
 * the production entry (`planDevelopVerify`), because a field cycle added one test
 * and still ran the whole suite: the plan is where the tree that gets read is
 * chosen, and a selection made against a tree without the added file is the shape
 * that cost the cycle its 60-minute suite bound.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runDevelopVerifyCommandChain } from "../src/work-driver-verify-develop-cmd.ts";
import { recordDevelopGateEvents } from "../src/work-driver-verify-events.ts";
import type { VerifyDevelopOutcomeOptions } from "../src/work-driver-verify-develop-options.ts";
import { planDevelopVerify } from "../src/work-driver-verify-select-develop.ts";
import type { SelectedVerifyPlan } from "../src/work-driver-verify-select-develop.ts";
import { makeVerifySelectEvent } from "../src/workflow-state-events-verify-select.ts";
import type { VerifySelectEvent } from "../src/workflow-state-events-verify-select.ts";
import { initialState } from "../src/workflow-state.ts";

let exit = 0;
const assert = (c: boolean, m: string) => {
  if (c) console.log(`✓ ${m}`);
  else {
    console.error(`✗ ${m}`);
    exit = 1;
  }
};

const VERIFY_CMD = "bash smoke-tests/lib/verify-loop.sh smoke-tests/test-x.ts";
const FAST_CMD = "node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json";

/** A repo shaped like this one enough for the selector to run against it. */
function makeRepo(opts: {
  verifyCmd?: boolean;
  fastCmd?: boolean;
  optIn?: boolean;
}): { repoRoot: string; ext: string } {
  const root = mkdtempSync(path.join(tmpdir(), "pi-verify-verdict-"));
  const ext = path.join(root, "extension");
  const put = (rel: string, text: string) => {
    const file = path.join(ext, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text, "utf8");
  };
  mkdirSync(path.join(root, ".pi"), { recursive: true });
  put("src/a.ts", "export const a = 1;\n");
  put("src/dead.ts", "export const dead = 1;\n");
  put("smoke-tests/test-a.ts", 'import { a } from "../src/a.ts";\nvoid a;\n');
  if (opts.verifyCmd !== false) writeFileSync(path.join(root, ".pi", "verify-cmd"), `${VERIFY_CMD}\n`);
  if (opts.fastCmd !== false) writeFileSync(path.join(root, ".pi", "verify-cmd-fast"), `${FAST_CMD}\n`);
  if (opts.optIn !== false) writeFileSync(path.join(root, ".pi", "verify-select"), "");
  return { repoRoot: root, ext };
}

/** The chain's arguments with this fixture's plan, options and no-op exec. */
function chainArgs(plan: SelectedVerifyPlan, options: VerifyDevelopOutcomeOptions) {
  return {
    ctx: { repoRoot: "/nonexistent-fixture" } as never,
    state: initialState(4245),
    execFn: (async () => ({ stdout: "", stderr: "" })) as never,
    plan,
    worktrees: {},
    baseSha: undefined,
    changedWorktrees: [],
    workstreamBaseShas: undefined,
    touchedPaths: [],
    getGitReadFailed: () => false,
    failures: [] as string[],
    notes: [] as string[],
    options,
    baselineLeg: { red: false, established: false },
    onBaseHealth: () => {},
  };
}

/** Run one plan and hand its verdict to the recording seam, as the gate does. */
async function planAndRecord(repoRoot: string, touched: string[]): Promise<{
  notes: string[];
  verdict: unknown;
  kinds: string[];
  events: VerifySelectEvent[];
}> {
  const notes: string[] = [];
  const noopExec = (async () => ({ stdout: "", stderr: "" })) as never;
  const plan = await planDevelopVerify(
    { repoRoot } as never,
    touched,
    {},
    undefined,
    noopExec,
    notes,
  );
  // The chain fills the caller's sink from the plan it holds (the hand-off lives in
  // runDevelopVerifyCommandChain, the module that has both), and the caller passes
  // what it read to the seam that owns the state write. A plan with no command
  // reaches no gate at all — the whole-suite fallback always has one.
  const sink: { verdict?: SelectedVerifyPlan["verdict"] } = {};
  await runDevelopVerifyCommandChain(chainArgs(plan, { verifySelectSink: sink }));
  const before = initialState(4245);
  const after = recordDevelopGateEvents(before, {
    ...(sink.verdict !== undefined ? { verifySelect: sink.verdict } : {}),
  });
  const events = after.eventLog.filter(
    (e): e is VerifySelectEvent => e.kind === "verify-select",
  );
  return { notes, verdict: sink.verdict, kinds: after.eventLog.map((e) => e.kind), events };
}

// --- the selected run --------------------------------------------------------
{
  const { repoRoot } = makeRepo({});
  try {
    const r = await planAndRecord(repoRoot, ["extension/src/a.ts"]);
    assert(
      r.events.length === 1,
      `a selected run records exactly one verify-select event (got ${r.events.length})`,
    );
    const e = r.events[0];
    assert(
      e?.mode === "selected" && e.selected === 1 && e.alwaysRun === 0,
      `the event carries mode and both counts (got ${JSON.stringify(e)})`,
    );
    assert(e?.fallbackReason === undefined, "a selected event carries no fallbackReason");
    assert(e?.step === "develop", "the event names its step");
    // R5: the operator-facing note is unchanged, and sits BESIDE the record.
    assert(
      r.notes.some((n) =>
        /^verify selection ran 1 test\(s\) plus 0 always-run, not the full suite \(PI_ENSEMBLE_VERIFY_SELECT=0 restores it\)$/.test(
          n,
        ),
      ),
      `the selected note string is verbatim (got ${JSON.stringify(r.notes)})`,
    );
    assert(
      r.kinds.includes("verify-select"),
      "the verdict lands on the state's eventLog, not only on the notes",
    );
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
}

// --- a reasoned fallback ----------------------------------------------------
{
  const { repoRoot } = makeRepo({});
  try {
    // A changed file the classification table sends to the full suite: configuration,
    // recorded with the reason that names it (#2649 — before the ticket this path
    // answered `outside-graph:README.md`, pinned in the off-arm block below).
    const r = await planAndRecord(repoRoot, ["agents.json"]);
    const e = r.events[0];
    assert(
      r.events.length === 1 && e?.mode === "full" && e.fallbackReason === "config-file:agents.json",
      `a reasoned fallback records mode full with its reason (got ${JSON.stringify(e)})`,
    );
    assert(
      e?.selected === 0,
      "a fallback records selected: 0 rather than omitting the count",
    );
    assert(
      r.notes.some((n) =>
        /^verify selection fell back to the full suite \(config-file:agents\.json\)$/.test(n),
      ),
      `the fallback note string is verbatim (got ${JSON.stringify(r.notes)})`,
    );
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
}

// --- the pre-#2649 fallback reason, under the switch's off arm ---------------
// `README.md` is a text file the classification places (its readers are selected)
// since #2649, so the OLD answer — `outside-graph:README.md`, and the note that
// quotes it — is pinned here rather than dropped.
{
  const { repoRoot } = makeRepo({});
  const prior = process.env.PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS;
  process.env.PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS = "0";
  try {
    const r = await planAndRecord(repoRoot, ["README.md"]);
    const e = r.events[0];
    assert(
      r.events.length === 1 && e?.mode === "full" && e.fallbackReason === "outside-graph:README.md",
      `with the switch at 0 a README change records the pre-#2649 outside-graph fallback (got ${JSON.stringify(e)})`,
    );
    assert(
      r.notes.some((n) =>
        /^verify selection fell back to the full suite \(outside-graph:README\.md\)$/.test(n),
      ),
      `the off arm's note string is verbatim (got ${JSON.stringify(r.notes)})`,
    );
  } finally {
    if (prior === undefined) delete process.env.PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS;
    else process.env.PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS = prior;
    rmSync(repoRoot, { recursive: true, force: true });
  }
}

// --- #2766: a change that ADDS a smoke test is selected, not the full suite ----
// The field shape ran mode `full` with `selected: 0`, `alwaysRun` at the whole
// roster and `fallbackReason` naming the added test, and on a loaded host the full
// suite then hit the 60-minute bound and the cycle died. These drive the production
// entry, `planDevelopVerify`, because that is the call that chooses which tree the
// selector reads; the off-arm row is the one that reds a plan-side change to the
// fallback ordering.
{
  const { repoRoot } = makeRepo({});
  const added = "smoke-tests/test-added-2766.ts";
  // A reader as well as an importer, so the new test lands in both halves of the
  // verdict and the recorded integers are separately checkable.
  writeFileSync(
    path.join(repoRoot, "extension", added),
    'import { readFileSync } from "node:fs";\nimport { a } from "../src/a.ts";\nvoid [a, readFileSync("src/a.ts", "utf8")];\n',
    "utf8",
  );
  try {
    const r = await planAndRecord(repoRoot, ["extension/src/a.ts", `extension/${added}`]);
    const e = r.events[0];
    assert(
      r.events.length === 1 && e?.mode === "selected",
      `#2766 a change that adds one smoke test and edits a module it imports records mode selected, not a full-suite fallback (got ${JSON.stringify(e)})`,
    );
    // The integers come from THIS fixture tree: the new file plus `test-a.ts` are its
    // importers, and `test-added-2766.ts` is its only text reader.
    assert(
      e?.selected === 2 && e.alwaysRun === 1,
      `#2766 the event reports the new file plus its importers, and the fixture's own always-run count (got ${JSON.stringify(e)})`,
    );
    // AC2 — the change's ONLY file is the new test. This fixture tree has no module with a
    // non-literal dynamic import and no other reader, so the selection is the added file
    // alone: the counts are the fixture's own integers, stated exactly.
    const onlyNew = await planAndRecord(repoRoot, [`extension/${added}`]);
    const onlyEvent = onlyNew.events[0];
    assert(
      onlyNew.events.length === 1 &&
        onlyEvent?.mode === "selected" &&
        onlyEvent.selected === 1 &&
        onlyEvent.alwaysRun === 1,
      `#2766 a change whose only file is a new smoke test selects that file alone (got ${JSON.stringify(onlyEvent)})`,
    );
    // AC7 (the off arm): the switch at 0 must still answer with a selection, which is
    // only observable here — the fixture's `verify-cmd` is a sentinel, so a fallback
    // is distinguishable from a selection in the recorded command.
    const prior = process.env.PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS;
    process.env.PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS = "0";
    let offCmd: string | undefined;
    try {
      const notes0: string[] = [];
      const offPlan = await planDevelopVerify(
        { repoRoot } as never,
        ["extension/src/a.ts", `extension/${added}`],
        {},
        undefined,
        (async () => ({ stdout: "", stderr: "" })) as never,
        notes0,
      );
      offCmd = offPlan.cmd;
      offPlan.finish();
    } finally {
      if (prior === undefined) delete process.env.PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS;
      else process.env.PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS = prior;
    }
    assert(
      offCmd !== undefined &&
        !offCmd.includes("echo full-suite") &&
        offCmd.includes("verify-loop.sh") &&
        offCmd.includes(`"$PWD/${added}"`),
      `#2766 with PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS=0 a change adding a test still selects it rather than running the full suite (got ${offCmd ?? "-"})`,
    );
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
}

// --- a touched test the read tree lacks still falls back, and is never selected --
{
  const { repoRoot } = makeRepo({});
  try {
    // `test-gone-2766.ts` is a node-shaped name this tree never held — the deleted
    // test, and equally the new test a plan read the wrong tree for. Running a file
    // verify-loop does not have is not a verdict on the diff, so it falls back.
    const r = await planAndRecord(repoRoot, [
      "extension/src/a.ts",
      "extension/smoke-tests/test-gone-2766.ts",
    ]);
    const e = r.events[0];
    assert(
      r.events.length === 1 &&
        e?.mode === "full" &&
        e.fallbackReason === "outside-graph:smoke-tests/test-gone-2766.ts" &&
        e.selected === 0,
      `#2766 a touched test absent from the read tree records the full suite with the reason that names it (got ${JSON.stringify(e)})`,
    );
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
}

// --- selection not attempted: three paths, no event, no note ----------------
for (const [label, opts, env] of [
  ["no .pi/verify-select", { optIn: false }, undefined],
  ["no .pi/verify-cmd", { verifyCmd: false }, undefined],
  ["PI_ENSEMBLE_VERIFY_SELECT=0", {}, "0"],
] as const) {
  const { repoRoot } = makeRepo(opts);
  const prev = process.env.PI_ENSEMBLE_VERIFY_SELECT;
  if (env !== undefined) process.env.PI_ENSEMBLE_VERIFY_SELECT = env;
  try {
    const r = await planAndRecord(repoRoot, ["extension/src/a.ts"]);
    assert(
      r.events.length === 0 && r.verdict === undefined,
      `${label}: no verify-select event and no verdict (got ${JSON.stringify(r.verdict)}) — R1's selection-not-attempted carve-out`,
    );
    if (label === "no .pi/verify-select" || label === "no .pi/verify-cmd") {
      assert(
        r.notes.length === 0,
        `${label}: not even a note — the pre-#1647 round is byte-identical (got ${JSON.stringify(r.notes)})`,
      );
    } else {
      assert(
        r.notes.some((n) => n.includes("PI_ENSEMBLE_VERIFY_SELECT=0")),
        `${label}: the escape hatch keeps its note and gains no event (got ${JSON.stringify(r.notes)})`,
      );
    }
  } finally {
    if (prev === undefined) delete process.env.PI_ENSEMBLE_VERIFY_SELECT;
    else process.env.PI_ENSEMBLE_VERIFY_SELECT = prev;
    rmSync(repoRoot, { recursive: true, force: true });
  }
}

// --- the factory keeps the shape honest -------------------------------------
{
  const selected = makeVerifySelectEvent({ mode: "selected", selected: 3, alwaysRun: 9 });
  assert(
    !("fallbackReason" in selected),
    `makeVerifySelectEvent leaves fallbackReason ABSENT rather than undefined-present (got ${JSON.stringify(selected)}) — a pre-fix reader and a post-fix reader render the same bytes`,
  );
  const full = makeVerifySelectEvent({
    mode: "full",
    fallbackReason: "unlexable:src/x.ts",
    selected: 0,
    alwaysRun: 9,
  });
  assert(
    full.fallbackReason === "unlexable:src/x.ts" && full.selected === 0,
    "a fallback event carries the selector's reason string through unchanged",
  );
}

console.log(exit === 0 ? "\nAll verify-select recording checks passed." : "\nFAILED");
process.exit(exit);
