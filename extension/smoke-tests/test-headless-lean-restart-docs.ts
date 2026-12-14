#!/usr/bin/env bun
/**
 * #3011 — the docs say the lean work verb takes `--restart` / `--continue-pr`.
 *
 * The lean `work` / `work-lean` verb accepts both flags (`WORK_LEAN_FLAGS`) and the agent-callable start
 * tool takes `restart`, so the sentences that told a host the lean verb refuses them were lies read before
 * the caller is written. The flag names in every needle below come from the live lists, so a row goes red
 * when the document and the build disagree, not when a sentence is reworded around a copied literal.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { WORK_CLASSIC_FLAGS } from "../src/headless/capabilities.ts";
import { WORK_LEAN_FLAGS } from "../src/headless/work-lean.ts";

let exit = 0;
function assert(cond: boolean, msg: string, detail?: string) {
	if (cond) console.log(`✓ ${msg}`);
	else {
		console.error(`✗ ${msg}${detail === undefined ? "" : ` (${detail})`}`);
		exit = 1;
	}
}

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const read = (rel: string): string =>
	readFileSync(path.join(ROOT, rel), "utf8");
const headless = read("docs/headless.md");
const lean = read("docs/lean.md");

/** The two flags are the bridge's own; their names arrive from the live list, never as copied literals. */
const [RESTART = "", CONTINUE_PR = ""] = WORK_CLASSIC_FLAGS;
assert(
	WORK_LEAN_FLAGS.includes(RESTART as (typeof WORK_LEAN_FLAGS)[number]) &&
		WORK_LEAN_FLAGS.includes(CONTINUE_PR as (typeof WORK_LEAN_FLAGS)[number]),
	`the lean verb's own flag list publishes ${RESTART} and ${CONTINUE_PR}, so the docs' claim has a source`,
);

const f = (flag: string): string => flag.replace(/-/g, "\\-");
/** The four shapes a stale refusal of a flag takes. Each needs BOTH the flag and the lean verb on the
 *  line, which is what leaves the honest neighbours alone: `refuses with exit 40 until --restart` names no
 *  lean verb, and `the repository cannot run lean, so ready refused it` names no flag. A line that also
 *  says the verb takes or accepts the flag is the corrected sentence. */
const SHAPES = (flag: string): RegExp[] => [
	new RegExp(
		`\\blean\\b[^.\\n]{0,40}\\b(?:has no|have no|lacks?|does not (?:accept|have|take|support))\\b[^.\\n]{0,24}\`?${f(flag)}\`?`,
		"i",
	),
	new RegExp(
		`\\b(?:refus\\w*|reject\\w*)\\b[^.\\n]{0,24}\\b(?:it|them|the flags?|neither)\`?\\b[^.\\n]{0,60}\`?${f(flag)}\`?`,
		"i",
	),
	new RegExp(
		`\`?${f(flag)}\`?[^.\\n]{0,40}\\b(?:is|are)?\\s*unknown to\\b[^.\\n]{0,24}\\blean\\b`,
		"i",
	),
	new RegExp(
		`\`?${f(flag)}\`?[^.\\n]{0,40}\\bbelongs? to\\b[^.\\n]{0,24}(?:\`work-classic\`|the bridge)`,
		"i",
	),
];
const ACCEPTS =
	/\b(takes?|accept\w*|includes?|included|accepted|publish\w*|as well as)\b/i;

/** The lines of `doc` that refuse `flag` to the lean verb. */
function denials(doc: string, flag: string): string[] {
	const shapes = (
		flag === RESTART ? [RESTART, CONTINUE_PR] : [CONTINUE_PR, RESTART]
	).flatMap(SHAPES);
	return doc
		.split("\n")
		.map((l) => l.trim())
		.filter(
			(l) =>
				l.includes(flag) &&
				/\blean\b|work-classic|the bridge/i.test(l) &&
				!ACCEPTS.test(l) &&
				shapes.some((re) => re.test(l)),
		);
}

for (const [docName, doc] of [
	["docs/headless.md", headless],
	["docs/lean.md", lean],
] as const) {
	for (const flag of [RESTART, CONTINUE_PR]) {
		const found = denials(doc, flag);
		assert(
			found.length === 0,
			`${docName} refuses nothing about ${flag} to the lean verb`,
			found.map((l) => JSON.stringify(l.slice(0, 110))).join(" | "),
		);
	}
}

// ── The five places that carried the stale claim now state the true one.
assert(
	headless.includes(`which includes \`${RESTART}\` and \`${CONTINUE_PR}\``),
	"docs/headless.md's verb entry states the lean flag list includes both flags",
);
assert(
	/verb takes the same flag/.test(headless) &&
		/start_lean_driver` tool's `restart` option/.test(headless),
	`docs/headless.md's ${RESTART} section says the lean verb takes the flag and names the tool's option`,
);
assert(
	/verb takes it too/.test(headless),
	`docs/headless.md's ${CONTINUE_PR} section says the lean verb takes the flag`,
);
assert(
	headless.includes(
		`\`${RESTART}\` and \`${CONTINUE_PR}\` are accepted here as well as by \`work-classic\``,
	),
	"the capabilities row a host reads says both flags are accepted on the lean verb as well",
);
assert(
	/accepted by the lean verb too/.test(lean) &&
		/`start_work_driver`/.test(lean) &&
		/`restart`/.test(lean),
	"docs/lean.md says the lean verb accepts the bridge's two entry flags, and names the tool's option",
);

process.exit(exit);
