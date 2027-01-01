#!/usr/bin/env bun
/**
 * Pin the headless plan duration guidance to the live flag list and input
 * defaults. The legacy PI_ENSEMBLE_PLAN_TIMEOUT_MS setting is named only to
 * make clear that it does not bound this verb. The section checks also run
 * against mutants so a docs edit cannot silently weaken the pin.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { HEADLESS_INPUTS } from "../src/headless/inputs.ts";
import { PLAN_FLAGS } from "../src/headless/plan.ts";
import { PLAN_DISPATCH_TIMEOUT_MS } from "../src/plan-investigate.ts";

let exit = 0;
function assert(cond: boolean, msg: string, needle?: string) {
	if (cond) console.log(`✓ ${msg}`);
	else {
		console.error(
			`✗ ${msg}${needle === undefined ? "" : ` (needle ${JSON.stringify(needle)})`}`,
		);
		exit = 1;
	}
}

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const headless = readFileSync(path.join(ROOT, "docs", "headless.md"), "utf8");
const planStart = headless.indexOf("- **`plan`**");
const researchStart = headless.indexOf("- **`research`**", planStart + 1);
const planSection =
	planStart >= 0 && researchStart > planStart
		? headless.slice(planStart, researchStart)
		: "";

assert(
	planSection.length > 0,
	"docs/headless.md has a plan subcommand section",
);
const timeoutFlag = PLAN_FLAGS.find(
	(flag) => flag === "--timeout" || flag.startsWith("--timeout="),
);
assert(
	timeoutFlag === undefined,
	`PLAN_FLAGS derives that headless plan has no timeout flag (got ${String(timeoutFlag)})`,
);
assert(
	!planSection.includes("--timeout"),
	"the plan section documents no plan timeout flag",
);

const KNOB = "PI_ENSEMBLE_PLAN_TIMEOUT_MS";
const timeoutInput = HEADLESS_INPUTS.find((entry) => entry.name === KNOB);
const defaultMs = timeoutInput?.default;
assert(
	typeof defaultMs === "number",
	`HEADLESS_INPUTS publishes the ${KNOB} default`,
);
const defaultMinutes =
	typeof defaultMs === "number" ? defaultMs / 60_000 : Number.NaN;
const childDefaultMinutes = PLAN_DISPATCH_TIMEOUT_MS / 60_000;
assert(
	defaultMinutes === childDefaultMinutes,
	`the published knob default and per-child bound agree (${defaultMinutes} vs ${childDefaultMinutes} minutes)`,
);
const childDefaultNeedle = `per-child dispatch bound defaults to **${childDefaultMinutes} minutes**`;
const knobDefaultNeedle = `\`${KNOB}\` (default **${defaultMinutes} minutes**)`;
const knobScopeNeedle = `${knobDefaultNeedle} is not a headless \`plan\` timeout and does not bound this verb`;

const requiredNeedles: Array<[string, string]> = [
	[
		"observed field experience",
		"the duration is labelled as observed field experience",
	],
	[
		"25 to 40 minutes per ticket",
		"the observed duration range is 25 to 40 minutes per ticket",
	],
	[
		childDefaultNeedle,
		"the per-child bound default is derived from PLAN_DISPATCH_TIMEOUT_MS",
	],
	[
		knobScopeNeedle,
		"the knob and its derived default are explicitly not a headless plan bound",
	],
	["no overall wall-clock cap", "headless plan has no overall wall-clock cap"],
	["per-child bounds", "only per-child bounds apply"],
	["caller's own timeout", "the caller must set its own timeout"],
	[
		"well above the longest run",
		"the caller timeout must exceed the longest run",
	],
	["60 minutes", "the caller-timeout example is 60 minutes"],
	[
		"share the model endpoint and slow each other",
		"concurrent runs share and slow the model endpoint",
	],
	[
		"run few at a time or raise the caller timeout accordingly",
		"the concurrency advice is to run few at a time or raise the caller timeout",
	],
];

function sectionFailures(section: string): string[] {
	const failures = requiredNeedles
		.filter(([needle]) => !section.includes(needle))
		.map(([, message]) => message);
	if (section.includes("--timeout")) {
		failures.push("the plan section documents no plan timeout flag");
	}
	if (section.split(KNOB).length !== 2) {
		failures.push(
			"the knob appears only in its explicit non-bounding sentence",
		);
	}
	const withoutNoCapClaim = section.replace("no overall wall-clock cap", "");
	if (
		/\b(?:cap|caps|capped|bounded)\b/i.test(withoutNoCapClaim) ||
		/\boverall\b[^.\n]*\bbound(?:s|ed)?\b/i.test(withoutNoCapClaim)
	) {
		failures.push("the plan section makes no additional cap or bound claim");
	}
	return failures;
}

const failures = sectionFailures(planSection);
for (const failure of failures) assert(false, failure);
assert(
	failures.length === 0,
	"the plan section satisfies every duration, cap, timeout and concurrency pin",
);

const mutants: Array<[string, string]> = [
	[
		"adds an overall cap claim",
		`${planSection} An overall wall-clock cap applies.`,
	],
	[
		"adds an overall bound claim",
		`${planSection} An overall wall-clock bound applies.`,
	],
	[
		"changes the observed range",
		planSection.replace(
			"25 to 40 minutes per ticket",
			"20 to 30 minutes per ticket",
		),
	],
	[
		"changes the documented knob default",
		planSection.replace(
			knobDefaultNeedle,
			`\`${KNOB}\` (default **${defaultMinutes + 1} minutes**)`,
		),
	],
	[
		"changes the knob name",
		planSection.replace(KNOB, "PI_ENSEMBLE_PLAN_TIMEOUT_MS_RENAMED"),
	],
];
for (const [label, mutant] of mutants) {
	assert(
		sectionFailures(mutant).length > 0,
		`the docs pin fails when a mutant ${label}`,
	);
}

process.exit(exit);
