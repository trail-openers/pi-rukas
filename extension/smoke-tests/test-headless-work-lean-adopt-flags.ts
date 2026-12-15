#!/usr/bin/env bun
/**
 * #2929 AC1 (the flag half) — `--adopt <branch-or-commit>` is a published lean verb flag whose
 * parse reaches the engine, and it is an ENTRY flag: the supervised composition that drives THE
 * RUN refuses it the way it refuses `--restart` and `--continue-pr`, because the verb decides
 * what the run is BEFORE any run starts.
 *
 * The expectations are derived from the exported constants — never copied literals — so the
 * published list cannot drift from the roster without this file going red.
 */
import { buildCapabilities } from "../src/headless/capabilities.ts";
import { EXIT } from "../src/headless/exit-code.ts";
import { planLeanVerb } from "../src/headless/work-lean-plan.ts";
import {
  WORK_LEAN_FLAGS,
  WORK_LEAN_VALUE_FLAGS,
  runWorkLeanVerb,
} from "../src/headless/work-lean.ts";
import { runVerb } from "./headless-verb-harness.ts";
import { REPO, fakeRun, step } from "./lib/work-lean-verb-fixture.ts";

// The parser's caller-command judgement asks whether a RUN is in progress (`lean-caller-merge.ts`
// reads the run's marks from the environment); a test process that inherited a run's marks would
// be taken for one. Cleared here the way `test-lean-caller-verify.ts` clears them.
for (const mark of ["PI_ENSEMBLE_LEAN_RUN", "PI_ENSEMBLE_ROLE", "PI_ENSEMBLE_SUBAGENT_MODE"])
  delete process.env[mark];

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

// ── The roster: `--adopt` is published, takes a value, and shows in capabilities.
assert(
  WORK_LEAN_FLAGS.includes("--adopt" as never),
  "--adopt is published in WORK_LEAN_FLAGS (#2929)",
);
assert(
  WORK_LEAN_VALUE_FLAGS.includes("--adopt" as never),
  "--adopt is published in WORK_LEAN_VALUE_FLAGS (it takes a branch or commit)",
);
const caps = buildCapabilities();
assert(
  JSON.stringify(caps.verbs["work-lean"].flags) === JSON.stringify([...WORK_LEAN_FLAGS]),
  '`verbs["work-lean"].flags` carries --adopt through the live list',
);

// ── The parse: the value reaches the plan; the entry-flag policy refuses it for the composition.
{
  const p = planLeanVerb(["7", "--adopt", "refs/pi-rukas/stop-salvage/issue-7/tree/sha"]);
  assert(
    p.refusal === undefined &&
      p.issue === 7 &&
      p.adopt === "refs/pi-rukas/stop-salvage/issue-7/tree/sha",
    `planLeanVerb parses --adopt into plan.adopt (${JSON.stringify(p).slice(0, 160)})`,
  );
  const bare = planLeanVerb(["7", "--adopt"]);
  assert(bare.refusal !== undefined, "--adopt with no value is refused by the parser");
  // An empty or whitespace value is the same mistake as no value: an adoption that names nothing
  // cannot be checked against anything.
  const empty = planLeanVerb(["7", "--adopt", ""]);
  assert(empty.refusal !== undefined, '--adopt "" is refused by the parser');
  const ws = planLeanVerb(["7", "--adopt", "   "]);
  assert(ws.refusal !== undefined, '--adopt "   " is refused by the parser');
  // The composition that supervises THE RUN refuses the entry flag exactly as it refuses the other
  // two: an unparsable-by-this-caller argument stays distinguishable from every parsed value.
  const comp = planLeanVerb(["7", "--adopt", "abc"], { allowEntryFlags: false });
  assert(comp.refusal !== undefined, "the composition's policy refuses --adopt as an entry flag");
}

// ── The adoption owns the head, and the head it owns is the head CI runs: the caller commands
// that steer a BUILD belong to no adoption, so the parser refuses the combination.
{
  const both = planLeanVerb(["7", "--adopt", "abc", "--verify-full", "npm test"]);
  assert(
    both.refusal !== undefined && both.adopt === undefined && both.commands === undefined,
    `--adopt with --verify-full is refused, and no adoption is planned (${JSON.stringify(both).slice(0, 160)})`,
  );
}

// ── `--unprepared draft` excuses the BUILD's gate; an adoption has no build to excuse, so the
// parser refuses the pair. The argv orders each value's own token: a parser that let one flag
// consume the other's value would plan a run instead of refusing (#3041 AC3).
{
  const unpreparedFirst = planLeanVerb(["7", "--unprepared", "draft", "--adopt", "abc123"]);
  assert(
    unpreparedFirst.refusal !== undefined &&
      unpreparedFirst.refusal.exitCode === EXIT.refused &&
      unpreparedFirst.adopt === undefined &&
      unpreparedFirst.unprepared === undefined &&
      String(unpreparedFirst.refusal.doc?.error?.message ?? "").includes("--unprepared"),
    `--unprepared before --adopt is refused at 40, naming the exclusion (${JSON.stringify(unpreparedFirst).slice(0, 200)})`,
  );
  const adoptFirst = planLeanVerb(["7", "--adopt", "abc123", "--unprepared", "draft"]);
  assert(
    adoptFirst.refusal !== undefined &&
      adoptFirst.refusal.exitCode === EXIT.refused &&
      adoptFirst.adopt === undefined &&
      adoptFirst.unprepared === undefined &&
      String(adoptFirst.refusal.doc?.error?.message ?? "").includes("--unprepared"),
    `--adopt before --unprepared is refused at 40, naming the exclusion (${JSON.stringify(adoptFirst).slice(0, 200)})`,
  );
}

// ── The verb: --adopt reaches the engine entry as a run option; it is not the continue-pr path.
{
  let seenOpts: Record<string, unknown> | undefined;
  const r = await runVerb("work-lean", ["7", "--adopt", "deadbeef"], REPO, (argv, ctx) => {
    void argv;
    return runWorkLeanVerb(argv, ctx, async (_repo, _issue, opts) => {
      seenOpts = opts as unknown as Record<string, unknown>;
      return {
        summary: "work-lean #7: landed (exit 0) — adopted",
        result: fakeRun({
          code: 0,
          state: "landed",
          steps: [step("ready", { kind: "adopted", adoptedHead: "deadbeef" })],
        }),
      };
    });
  });
  assert(
    r.code === 0 && seenOpts?.adopt === "deadbeef",
    `the verb hands plan.adopt to the engine as opts.adopt (code ${r.code}, ${JSON.stringify(seenOpts)?.slice(0, 120)})`,
  );
  // The refusal code for a bad adoption is the parser's, 40, with bad-arguments.
  const bad = await runVerb("work-lean", ["7", "--adopt"], REPO);
  assert(
    bad.code === EXIT.refused && bad.doc.error !== undefined,
    `a bare --adopt exits 40 with the parser's refusal (${r.code})`,
  );
}

console.log(exit === 0 ? "\nOK" : "\nFAILED");
process.exit(exit);
