#!/usr/bin/env bun
/**
 * The proof reviewer's brief scopes the seat and states its ceiling (#3011).
 *
 * Three field reviewers reached a bound with no verdict; the one that came back had been handed a hard
 * scope — the diff, the ticket's criteria as its checklist, a stated turn budget. So the brief carries
 * all three, and the ceiling is ONE number read twice: `arms.budgetTurns` is what the dispatch arms the
 * child with and what the budget-progress steer divides by, so prose and steer cannot disagree.
 *
 * The rows drive the real step through `lib/lean-direct-proof-fixture.ts` — no child process, no token —
 * and read back the one DispatchSpec the seam recorded beside the options it was dispatched under. That
 * is what makes the budget row a one-source row rather than two needles a reword slips past: both sides
 * of the comparison come from the same run.
 */
import { DEFAULT_BUDGETS, defaultConfig } from "../src/lean/config.ts";
import { renderPiSpec } from "../src/lean/spec.ts";
import {
	type ProofRow,
	direct,
	invariants as holds,
} from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import {
	type DispatchSpec,
	cleanupRoots,
	result,
} from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const invariants = (tag: string, r: ProofRow) => holds(assert, tag, r);

/** The contract the criteria arm is driven with: bullets the checklist must print verbatim. */
const SPEC = renderPiSpec({
	problem: "add() adds its two numbers",
	size: "S",
	criteria: [
		{ id: "AC1", text: "the sum is returned", verify: "test" },
		{ id: "AC2", text: "a non-numeric operand is refused", verify: "manual" },
	],
});
/** No `pi-spec v1` block, and no derived spec on the record: the no-criteria arm. */
const PROSE =
	"Make add() add its two numbers, and do not break the callers that pass strings.";

/**
 * One driven review of a run whose issue body is `body`, with no derived contract on the record.
 *
 * Returns the outcome with the briefs the fixture recorded, plus the options the dispatch seam received
 * — the armed levers, including `budgetTurns`. `cfg` overrides the project config for a row that wants a
 * review row of its own.
 */
async function driven(
	body: string,
	cfg = defaultConfig(),
): Promise<{ r: ProofRow; o: Record<string, unknown> }> {
	let seen: Record<string, unknown> = {};
	const r = await direct(
		async (_spec: DispatchSpec, o) => {
			seen = { ...((o ?? {}) as Record<string, unknown>) };
			return result({ text: "REVIEW: DONE" });
		},
		{ fetchIssueBody: async () => body, loadConfig: async () => cfg },
		() => {},
		(ctx) => {
			// The fixture's run carries no derived contract, and a row's `onCtx` must not stand one in.
			ctx.run.derivedSpec = undefined;
		},
	);
	return { r, o: seen };
}

const briefOf = (r: ProofRow): string => r.briefs[0]?.prompt ?? "";

// ── AC1, criteria arm: the run's diff is the seat's WHOLE scope, the criteria its checklist.
{
	const { r } = await driven(SPEC);
	invariants("AC1 criteria", r);
	const brief = briefOf(r);
	assert(
		/Your scope is the run's diff `[^`]*\.\.[0-9a-f]{40}` and nothing else/.test(
			brief,
		),
		"(AC1) the brief names the run's diff as the reviewer's whole scope, by its range",
	);
	assert(
		brief.includes("the criteria above") &&
			brief.includes(
				"every finding names the criterion it holds the change to",
			),
		"(AC1) the criteria are the checklist every finding reports against",
	);
	assert(
		brief.includes("**AC1** [test] the sum is returned") &&
			brief.includes("**AC2** [manual] a non-numeric operand is refused"),
		"(AC1) every criterion of the contract is listed in the brief",
	);
	assert(
		!/origin\/main|origin\/HEAD/.test(brief),
		"(AC1) the range is never phrased as a ref the scratch clone cannot resolve",
	);
}

// ── AC1, no-criteria arm: the brief says so outright and sends the seat to the diff alone.
{
	const { r } = await driven(PROSE);
	invariants("AC1 no criteria", r);
	const brief = briefOf(r);
	assert(
		brief.includes("no parsable criteria") &&
			brief.includes("review the diff alone"),
		"(AC1) with nothing parsable the brief says so and sends the reviewer to the diff alone",
	);
	assert(
		brief.includes(PROSE.slice(0, 30)),
		"(AC1) …and still shows the issue's own words as the problem it states",
	);
}

// ── AC2: the number in the prose is the number the dispatch armed.
{
	const { r, o } = await driven(PROSE);
	invariants("AC2 budget", r);
	const brief = briefOf(r);
	const armed = o.budgetTurns;
	const shipped = DEFAULT_BUDGETS.review?.turns;
	assert(
		armed === shipped && shipped !== undefined,
		`(AC2) the child is dispatched with the shipped review row's turns (${String(armed)} vs ${String(shipped)})`,
	);
	const stated = brief.match(/You have (\d+) assistant turns/)?.[1];
	assert(
		stated !== undefined && Number(stated) === armed,
		`(AC2) the brief states the very number the dispatch armed (brief ${String(stated)}, arms ${String(armed)})`,
	);
	assert(
		brief.includes("## Turn budget") &&
			brief.includes("write your findings and end your turn"),
		"(AC2) the stated ceiling carries the close-out the progress steer asks for",
	);
}

// ── AC2, the arm with no turns ceiling: the brief states no number at all.
{
	const cfg = defaultConfig();
	cfg.budgets.review = { turns: 0, tokens: 60_000_000, minutes: 30 };
	const { r, o } = await driven(PROSE, cfg);
	invariants("AC2 no ceiling", r);
	const brief = briefOf(r);
	assert(
		o.budgetTurns === undefined,
		`(AC2) a turns-free review row arms no turns ceiling (got ${String(o.budgetTurns)})`,
	);
	assert(
		!/You have \d+ assistant turns/.test(brief) &&
			!brief.includes("## Turn budget"),
		"(AC2) with no ceiling armed the brief states no turn number rather than one the steer will not print",
	);
}

cleanupRoots();
if (failures() > 0) process.exit(1);
