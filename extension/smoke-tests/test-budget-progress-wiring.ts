#!/usr/bin/env bun
/**
 * #1991 — the wiring half: the PM's `maxTurns` / `maxMinutes` actually reach a
 * child, and the child is steered at half and at close-out.
 *
 * The pure logic is pinned by test-budget-progress.ts. This suite pins the
 * places an implementation can pass those unit tests and still never steer a
 * real child:
 *
 *   5. a parameter that is not a whole number in range REFUSES the dispatch on
 *      BOTH tools — a bound the child never got is worse than no bound, because
 *      the PM believes it armed one;
 *   6. a child with no steer seam — a lens / adversarial child, the motivating
 *      overrunners — still receives the progress steer, and the operator's
 *      scrollback line is tagged so it is traceable to this cap.
 *
 * Plus the arm itself: the levers reach `spawnSpecialist` and reach
 * `armChildBounds`, which is the only thing standing between a parameter on
 * a tool schema and a line on a child's screen.
 *
 * The arm's runtime behaviour on a live child (which lever arms, the deck-key
 * path, the stand-down, the minutes lever, caps off, and a refused delivery)
 * is the sibling suite `test-budget-progress-arm.ts`; both call the arm through
 * `lib/budget-progress-harness.ts`, so the call shape is asserted once.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  MAX_MINUTES_DESCRIPTION,
  MAX_TURNS_DESCRIPTION,
  MAX_TURNS_LIMIT,
  maxMinutesLimit,
  budgetArms,
  parseMaxMinutes,
  parseMaxToolCalls,
  parseMaxTurns,
} from "../src/dispatch-budget-params.ts";
import { registerDispatchTools } from "../src/dispatch.ts";
import { childBoundGraceMs, childBoundSchedule } from "../src/spawn-child-bound.ts";
import { spawnBackstopMs } from "../src/spawn-support.ts";
import { withEnv } from "./lib/env-scope.ts";
import { setupSpawnGuard } from "./test-helpers.ts";

// Nothing in this suite may reach a real child: acceptance is pinned at the
// parse level, so an accidental live spawn is a bug in this file, not a case.
setupSpawnGuard();

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}
function eq(actual: unknown, expected: unknown, msg: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) assert(true, msg);
  else {
    console.error(`  expected: ${e}\n  actual:   ${a}`);
    assert(false, msg);
  }
}

const SRC = join(import.meta.dirname, "..", "src");

// ── AC5: a bound the child could never honour is refused at the boundary ──
//
// `undefined` alone means "no bound". Everything else must be a whole number
// inside the range, and the refusal has to NAME the range: a model that gets
// back "invalid maxMinutes" guesses, and a guess costs another dispatch. The
// table pins both halves of that on the parsers, then the `execute` block
// below pins that the refusal happens before either tool has a job to leak.
{
  const refused: Array<[string, unknown, (v: unknown) => unknown]> = [
    ["maxTurns", 0, parseMaxTurns],
    ["maxTurns", MAX_TURNS_LIMIT + 1, parseMaxTurns],
    ["maxTurns", 1.5, parseMaxTurns],
    ["maxTurns", "20", parseMaxTurns],
    ["maxMinutes", 0, parseMaxMinutes],
    ["maxMinutes", -1, parseMaxMinutes],
    ["maxMinutes", "60", parseMaxMinutes],
    ["maxToolCalls", 0, parseMaxToolCalls],
    ["maxToolCalls", 1.5, parseMaxToolCalls],
    ["maxToolCalls", "20", parseMaxToolCalls],
  ];
  for (const [name, value, parse] of refused) {
    let message = "";
    try {
      parse(value);
    } catch (err) {
      message = (err as Error).message;
    }
    assert(
      message.startsWith(name) && /between 1 and|at least 1/.test(message),
      `${name} ${JSON.stringify(value)} refused with the range in the message (${message || "DID NOT THROW"})`,
    );
  }
  eq(parseMaxTurns(1), 1, "maxTurns 1 (the floor) is accepted");
  eq(parseMaxTurns(MAX_TURNS_LIMIT), MAX_TURNS_LIMIT, "maxTurns at its ceiling is accepted");
  eq(parseMaxMinutes(1), 60_000, "maxMinutes 1 (the floor) becomes one minute of childBoundMs");
  eq(parseMaxToolCalls(1), 1, "maxToolCalls 1 (the floor) is accepted");
  eq(budgetArms({ maxToolCalls: 25 }).toolCallCap, 25, "the parsed tool-call cap reaches the spawn options");
  eq(budgetArms({}).budgetProgress, undefined, "no caller bound leaves the spawn options untouched");
  // #2759 — the ceiling exists only under an operator's spawn backstop (no 2 h default).
  eq(maxMinutesLimit(), undefined, "with no spawn backstop, maxMinutes has no ceiling");
  await withEnv({ PI_ENSEMBLE_SPAWN_TIMEOUT_MS: String(2 * 60 * 60_000) }, async () => {
    const limit = maxMinutesLimit() ?? 0;
    eq(
      parseMaxMinutes(limit),
      limit * 60_000,
      "maxMinutes at an operator backstop's ceiling is accepted — the ceiling is derived from the backstop",
    );
    let message = "";
    try {
      parseMaxMinutes(limit + 1);
    } catch (err) {
      message = (err as Error).message;
    }
    assert(message.includes("between 1 and"), `one past that ceiling is refused (${message})`);
  });
}

// The parsers refusing is not enough: the refusal must come out of `execute`,
// before the job exists. A tool that parses the bound AFTER startJob leaves a
// job in the registry whose child got no bound — the PM believes it armed one,
// which is the exact failure this parameter exists to remove. `execute` also
// has to reach the parse for EVERY member of a batch, or a bad member only
// surfaces once its siblings have spawned. The tools' `cwd` is outside every
// live cycle and no /work runs in this process, so nothing is refused for any
// other reason and the messages below can only be the budget's — which is why
// each assertion quotes the parser's own sentence, the parameter name plus
// "between 1 and". Acceptance itself is pinned at the parse level above: this
// block never starts a job, so it never spawns a child.
{
  const tools: Array<{
    name: string;
    parameters: { properties: Record<string, unknown> };
    execute: (id: string, raw: unknown) => Promise<unknown>;
  }> = [];
  // biome-ignore lint/suspicious/noExplicitAny: testing seam — the minimum shape the tools need.
  const pi: any = {
    registerTool: (t: unknown) => tools.push(t as never),
    sendUserMessage: () => {},
  };
  registerDispatchTools(pi as ExtensionAPI);
  const tool = (name: string) => {
    const t = tools.find((x) => x.name === name);
    if (!t) throw new Error(`${name} not registered`);
    return t;
  };
  const refusal = (name: string, raw: unknown): Promise<string> =>
    tool(name)
      .execute("t", raw)
      .then(
        () => "",
        (err: Error) => err.message,
      );
  // The static range is schema, so Pi's validator and codemode's tags carry it
  // on both tools; the live minutes ceiling is the parser's alone.
  const specProps = (name: string) => {
    const props = tool(name).parameters.properties;
    const specs = props.specs as { items?: { properties: Record<string, unknown> } } | undefined;
    return specs?.items?.properties ?? props;
  };
  for (const name of ["dispatch_specialist", "dispatch_parallel"]) {
    const { maxTurns, maxMinutes, maxToolCalls } = specProps(name) as Record<
      string,
      Record<string, unknown>
    >;
    eq(
      [
        maxTurns?.type,
        maxTurns?.minimum,
        maxTurns?.maximum,
        maxMinutes?.type,
        maxMinutes?.minimum,
        maxToolCalls?.type,
        maxToolCalls?.minimum,
      ],
      ["integer", 1, MAX_TURNS_LIMIT, "integer", 1, "integer", 1],
      `${name}'s schema bounds both levers`,
    );
  }
  const ok = { role: "explore", prompt: "read one file", cwd: "/repo" };
  for (const [key, value] of [
    ["maxTurns", MAX_TURNS_LIMIT + 1],
    ["maxMinutes", 1.5],
    ["maxToolCalls", 1.5],
  ] as const) {
    const single = await refusal("dispatch_specialist", { ...ok, [key]: value });
    assert(
      single.includes(key) && /between 1 and|at least 1/.test(single),
      `dispatch_specialist refuses ${key} ${JSON.stringify(value)} through execute (${single || "RETURNED"})`,
    );
    const batch = await refusal("dispatch_parallel", {
      specs: [ok, { ...ok, [key]: value }],
    });
    assert(
      batch.includes(key) && /between 1 and|at least 1/.test(batch),
      `dispatch_parallel refuses a batch carrying ${key} ${JSON.stringify(value)} through execute (${batch || "RETURNED"})`,
    );
  }
}

// Both tools must state the same rule, parse every spec of a parallel batch
// rather than only the first, and hand the parsed values (never the raw ones)
// to the spawn — a bound that survived validation but was dropped on the way is
// the failure this whole guard exists for.
{
  const dispatch = readFileSync(join(SRC, "dispatch.ts"), "utf8");
  const budgetSource = readFileSync(join(SRC, "dispatch-budget-params.ts"), "utf8");
  const armSites = (dispatch + budgetSource).split("budgetArms(").length - 1;
  assert(
    armSites >= 3,
    `both tools validate every spec before anything spawns (${String(armSites)} budgetArms sites: the shared parser plus one per tool)`,
  );
  assert(
    /\{ budgetTurns: turns \}/.test(budgetSource) && /\{ childBoundMs: boundMs \}/.test(budgetSource),
    "the PARSED values are what reach the spawn (childBoundMs ends a child, budgetTurns is the denominator)",
  );
  assert(
    /MAX_TURNS_DESCRIPTION/.test(dispatch) && /MAX_MINUTES_DESCRIPTION/.test(dispatch),
    "both schemas carry the range and the consequence, so the model reads the fix",
  );
  // F3: the descriptions must not promise a kill the lever cannot deliver. A PM
  // that reads "before the bound ends it" on `maxTurns` will believe a turns
  // bound stops a child, and it does not — the caller's abort does.
  assert(
    !/ends it/.test(MAX_TURNS_DESCRIPTION) &&
      /does NOT end the child/i.test(MAX_TURNS_DESCRIPTION) &&
      /steered at 50% and 80%/i.test(MAX_TURNS_DESCRIPTION),
    "maxTurns' description says it paces only, and never claims to end the child",
  );
  assert(
    /ENDED/.test(MAX_MINUTES_DESCRIPTION) && /steered/i.test(MAX_MINUTES_DESCRIPTION),
    "maxMinutes' description says steered first, then ended at the bound",
  );
  const budgetArms = budgetSource.slice(budgetSource.indexOf("function budgetArms"));
  assert(
    /if \(turns === undefined && boundMs === undefined && toolCallCap === undefined\) return \{\}/.test(
      budgetArms,
    ),
    "no bound at all arms nothing — a plain dispatch is unchanged by this feature",
  );
}

// ── the arm: the levers reach the spawn and build a real steer ──────────
{
  const spawn = readFileSync(join(SRC, "spawn.ts"), "utf8");
  assert(
    /armChildBounds\(\{/.test(spawn),
    "spawn.ts arms the child's bounds (without this call the feature is dead code)",
  );
  assert(
    /budgetProgress\.onAssistantTurn\(runningState\.turns/.test(
      readFileSync(join(SRC, "spawn-inflight.ts"), "utf8"),
    ),
    "the steer is driven on the per-assistant-turn seam, beside the turn nudge",
  );
  assert(
    /budgetProgressActive: \(\) => budgetProgress\.armed\(\)/.test(spawn),
    "the spawn tells the cap session when a bound is armed, so the #546 nudge stands down",
  );
  const caps = readFileSync(join(SRC, "spawn-caps.ts"), "utf8");
  assert(
    /if \(opts\.budgetProgressActive\?\.\(\)\) return;/.test(caps),
    "the stand-down lives inside the nudge itself, not at the call site",
  );
  const armSource = readFileSync(join(SRC, "spawn-budget-arms.ts"), "utf8");
  assert(
    /childBoundMs/.test(armSource) && /budgetTurns/.test(armSource),
    "the arm reads BOTH levers — either one alone arms the steer",
  );
  assert(
    /childHasExited\(o\.flags, o\.child\)/.test(armSource),
    "the arm asks the project's one liveness question, the way every other supervisor of this child does",
  );
  // F2: ONE schedule computed once, from one `graceMs` and one `now`, handed to
  // both arms. A second `childBoundSchedule(...)` call in this file would be a
  // second `Date.now()`, and the child would be paced against a bound shorter
  // than the one that ends it.
  const scheduleCalls = (armSource.match(/childBoundSchedule\(/g) ?? []).length;
  eq(scheduleCalls, 1, "the arm asks for the bound's schedule exactly once");
  assert(
    // #2660 refactored the one schedule call into `childBoundScheduleFor(o.opts, o.start)`, which
    // is where the caller's `childBoundGraceMs` is now read. The rule is unchanged: exactly one
    // schedule, built from the caller's grace and the spawn's own start (counted above).
    /childBoundScheduleFor\(\s*o\.opts,\s*o\.start\s*\)/.test(armSource),
    "that one schedule is asked from the single graceMs and the spawn's own start",
  );
  assert(
    /graceMs,\s*\n\s*schedule,/.test(armSource) &&
      /budgetProgressClock\(\s*schedule,\s*o\.start\s*\)/.test(armSource),
    "the SAME schedule object goes to `armChildBound`'s timers and to the progress clock",
  );
}

console.log(`\nexit ${exit}`);
process.exit(exit);
