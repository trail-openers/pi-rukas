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
import { execp } from "../src/exec.ts";
import type { ReviewDeps } from "./lib/lean-review-fixtures.ts";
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
	stepGitEnv,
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
	over: { divergeMain?: boolean; exec?: ReviewDeps["exec"] } = {},
): Promise<{ r: ProofRow; o: Record<string, unknown> }> {
	let seen: Record<string, unknown> = {};
	const r = await direct(
		async (_spec: DispatchSpec, o) => {
			seen = { ...((o ?? {}) as Record<string, unknown>) };
			return result({ text: "REVIEW: DONE" });
		},
		{ fetchIssueBody: async () => body, loadConfig: async () => cfg, ...(over.exec ?? {}) },
		() => {},
		(ctx) => {
			// The fixture's run carries no derived contract, and a row's `onCtx` must not stand one in.
			ctx.run.derivedSpec = undefined;
		},
		// The fixture's positional slots. env2 and `step` keep their shipped defaults (the literal
		// `undefined` is what takes env2's default — these rows want the fix loop off), as does `suite`.
		undefined,
		undefined,
		undefined,
		over.divergeMain === true,
	);
	return { r, o: seen };
}

/** A step that gets no merge-base from git: every git call still runs for real through the harness's own
 *  executor, and only the range's own merge-base read is given nothing to print — the shape `gitQuiet`
 *  returns for a git that refused, an unrelated history, or a git that could not run. Blinding the whole
 *  seam would fail the step's head resolution and prove the stub rather than the fallback. */
function blindMergeBase(): Partial<ReviewDeps> {
	return {
		exec: async (cmd, o) => {
			const argv = o?.argv ?? [];
			if (cmd === "git" && argv.includes("merge-base")) {
				return { stdout: "", stderr: "" };
			}
			return execp(cmd, { ...(o ?? {}), env: stepGitEnv() });
		},
	};
}

const briefOf = (r: ProofRow): string => r.briefs[0]?.prompt ?? "";

// ── AC1, criteria arm: the run's diff is the seat's WHOLE scope, the criteria its checklist.
{
	// The fixture's green suite is what gives the base its parent: the branch is cut from behind the base,
	// so this repo needs two commits on `main` before the run starts.
	const { r } = await driven(SPEC, defaultConfig(), { divergeMain: true });
	invariants("AC1 criteria", r);
	const brief = briefOf(r);
	// Derived from the repo the fixture really built — the branch was cut from behind the base and `main`
	// carries a commit the branch never had, so git's own merge-base is NOT the base — and compared as a
	// whole string. A pattern that let anything stand between the range's backtick and `..` stayed green
	// when the range stopped resolving its merge-base.
	assert(
		r.mergeBase !== r.baseSha && /^[0-9a-f]{40}$/.test(r.mergeBase),
		`(AC1) the row's repo has a merge-base other than its base (mb ${r.mergeBase.slice(0, 8)}, base ${r.baseSha.slice(0, 8)})`,
	);
	assert(
		brief.includes(`Your scope is the run's diff \`${r.mergeBase}..${r.head}\` and nothing else`),
		"(AC1) the brief names the run's diff as its whole scope, by the range git's merge-base starts",
	);
	assert(
		!brief.includes(`\`${r.baseSha}..${r.head}\``),
		"(AC1) the scope's range is not spelled from the run's base, which is not the merge-base here",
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

// ── AC1, the documented fallback: a git that prints no merge-base leaves the run's own `base..head`.
{
	const { r } = await driven(SPEC, defaultConfig(), { exec: blindMergeBase() });
	invariants("AC1 no merge-base", r);
	const brief = briefOf(r);
	assert(
		brief.includes(`Your scope is the run's diff \`${r.baseSha}..${r.head}\` and nothing else`),
		"(AC1) with no merge-base to read the brief names the two commits the seat is actually sitting on",
	);
	assert(
		!/Your scope is the run's diff `\.\./.test(brief),
		"(AC1) the fallback range never starts empty — an empty start would name a range the seat cannot read",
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
// The config's `review` row states a turns value no other row of the shipped defaults carries, so the
// brief's number and the dispatch's arms both come from somewhere other than `DEFAULT_BUDGETS`.
{
	const DISTINCTIVE_TURNS = 123;
	const cfg = defaultConfig();
	cfg.budgets.review = {
		turns: DISTINCTIVE_TURNS,
		tokens: 60_000_000,
		minutes: 30,
	};
	const { r, o } = await driven(PROSE, cfg);
	invariants("AC2 budget", r);
	const brief = briefOf(r);
	const armed = o.budgetTurns;
	const stated = brief.match(/You have (\d+) assistant turns/)?.[1];
	assert(
		armed === DISTINCTIVE_TURNS,
		`(AC2) a config whose review row says ${String(DISTINCTIVE_TURNS)} arms that ceiling (arms ${String(armed)})`,
	);
	assert(
		stated !== undefined && Number(stated) === DISTINCTIVE_TURNS,
		`(AC2) the brief states the config's number, not the shipped default (brief ${String(stated)}, config ${String(DISTINCTIVE_TURNS)}, shipped ${String(DEFAULT_BUDGETS.review?.turns)})`,
	);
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
