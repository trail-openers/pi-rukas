/**
 * Shell redirections are not push refspecs. Compare each spelling with the
 * redirect-free command, then check the guard's clean, denylist and unresolved
 * source decisions against a real fixture.
 */
import {
	pushRefspecs,
	refspecSource,
	splitPushWords,
} from "../src/public-hygiene-refspecs.ts";
import { pushRemoteName } from "../src/public-hygiene-remote.ts";
import { resolveCommandTarget } from "../src/public-hygiene-target.ts";
import {
	PUSH,
	TERM,
	cleanup,
	commit,
	commitOn,
	git,
	inspect,
	pushCommand,
	reset,
} from "./lib/push-fixture.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const redirects = [
	"2>&1",
	"2>/dev/null",
	"2>file",
	">out",
	"1>&2",
	"&>file",
	"2> file",
	"<< input",
	"<<input",
	"> out",
	"2>& 1",
	"&> file",
] as const;

function refspecs(command: string): string[] {
	const words = splitPushWords(command, PUSH);
	return pushRefspecs(words, PUSH, new Set(["origin"])).refspecs;
}

function sources(command: string): string[] {
	return refspecs(command).map(refspecSource);
}

const cleanRefspec = pushCommand("origin main:refs/heads/topic");
const expectedRefspecs = refspecs(cleanRefspec);
const expectedSources = expectedRefspecs.map(refspecSource);
const expectedWords = splitPushWords(cleanRefspec, PUSH);
for (const redirect of redirects) {
	const command = `${cleanRefspec} ${redirect}`;
	assert(
		JSON.stringify(refspecs(command)) === JSON.stringify(expectedRefspecs),
		`${redirect}: parsed refspecs equal the redirect-free command`,
	);
	assert(
		JSON.stringify(sources(command)) === JSON.stringify(expectedSources),
		`${redirect}: parsed sources equal the redirect-free command`,
	);
	assert(
		JSON.stringify(splitPushWords(command, PUSH)) ===
			JSON.stringify(expectedWords),
		`${redirect}: the word splitter drops the redirect and its target`,
	);
}

// The same word-level rule covers the other shell redirect operators.
for (const redirect of [
	"<<< input",
	"<<<input",
	"<< input",
	"<<input",
	">> out.log",
	">& 2",
	"<in.txt",
	"<& 0",
	"0<> f",
	">|out",
	">&2",
]) {
	assert(
		JSON.stringify(refspecs(`${cleanRefspec} ${redirect}`)) ===
			JSON.stringify(expectedRefspecs),
		`${redirect}: the redirect grammar does not leak a source or destination`,
	);
}

// Removing a redirect before option parsing leaves the option's real operand
// in place; it is not consumed as though the redirect were that operand.
const optionBaseline = pushCommand("origin -o ci.skip main");
for (const redirect of ["2>&1", "2> file"]) {
	assert(
		JSON.stringify(
			refspecs(pushCommand(`origin -o ${redirect} ci.skip main`)),
		) === JSON.stringify(refspecs(optionBaseline)),
		`${redirect}: option parsing sees the same words as the redirect-free command`,
	);
}

// An all-redirect operand list is the same no-range shape as a bare push.
assert(
	JSON.stringify(refspecs(pushCommand("origin >out"))) ===
		JSON.stringify(refspecs(pushCommand("origin"))),
	"an all-redirect operand list does not invent a refspec",
);

// The parser also accepts an already-tokenised argv, not only splitPushWords.
assert(
	JSON.stringify(
		pushRefspecs(
			["git", PUSH, "origin", "main", "2>", "file"],
			PUSH,
			new Set(["origin"]),
		).refspecs,
	) === JSON.stringify(["main"]),
	"a spaced redirect is removed from raw argv too",
);
assert(
	JSON.stringify(
		pushRefspecs(["git", PUSH, "origin", "'>out'"], PUSH, new Set(["origin"]))
			.refspecs,
	) === JSON.stringify([">out"]),
	"a quoted redirect-shaped argv word is a literal ref",
);
assert(
	JSON.stringify(sources(pushCommand("origin '2'>&2"))) ===
		JSON.stringify(["2"]),
	"a quoted numeric prefix stays literal while the unquoted redirect is removed",
);
assert(
	JSON.stringify(sources(pushCommand(`origin "'>out'"`))) === JSON.stringify(["'>out'"]),
	"quote characters inside a quoted literal are preserved",
);
assert(
	JSON.stringify(sources(pushCommand(`origin ""2>/dev/null`))) === JSON.stringify(["2"]),
	"an empty quoted prefix does not turn a literal numeric ref into a file descriptor",
);

// env -S splits its payload into argv; it does not give that payload to a shell.
// Redirect-shaped payload words therefore remain literal git arguments.
for (const flag of ["-S", "--split-string"]) {
	for (const source of [">out", "2>&1"]) {
		const command = `env ${flag} '${pushCommand(`origin ${source}`)}'`;
		assert(
			JSON.stringify(sources(command)) === JSON.stringify([source]),
			`${flag}: a redirect-shaped payload word stays a literal refspec`,
		);
	}
	assert(
		JSON.stringify(refspecs(`env ${flag} '${pushCommand("origin -o >out main")}'`)) ===
			JSON.stringify(["main"]),
		`${flag}: a literal redirect-shaped option value is not removed`,
	);
}

// A redirect target is not adopted as the push destination.
assert(
	pushRemoteName(
		[
			"git",
			PUSH,
			"main",
			"2>",
			"https://github.com/example-owner/example-repo.git",
		],
		PUSH,
		new Set(),
	) === "origin",
	"a redirect target is not adopted as the push destination",
);

const targetUrl = async (name: string): Promise<string> =>
	name === "origin"
		? "https://git.invalid/example-owner/private.git"
		: "https://github.com/example-owner/example-repo.git";
const quotedOptionTarget = await resolveCommandTarget(
	pushCommand(
		"--push-option '>out' https://github.com/example-owner/example-repo.git main",
	),
	"/tmp",
	undefined,
	{ pushVerb: PUSH, remoteUrl: targetUrl },
);
assert(
	JSON.stringify(quotedOptionTarget) ===
		JSON.stringify({
			host: "github.com",
			owner: "example-owner",
			repo: "example-repo",
		}),
	"a quoted redirect-shaped option value does not hide the public destination",
);
const plainTarget = await resolveCommandTarget(
	pushCommand("origin main"),
	"/tmp",
	undefined,
	{
		pushVerb: PUSH,
		remoteUrl: targetUrl,
	},
);
const wrappedTarget = await resolveCommandTarget(
	`env -S '${pushCommand("origin main")}' 2>&1`,
	"/tmp",
	undefined,
	{ pushVerb: PUSH, remoteUrl: targetUrl },
);
assert(
	JSON.stringify(wrappedTarget) === JSON.stringify(plainTarget),
	"an env -S tail redirect does not change target resolution",
);

const directCommand = pushCommand("https://github.com/example-owner/example-repo.git main");
const directBaseline = await resolveCommandTarget(directCommand, "/tmp", undefined, {
	pushVerb: PUSH,
	remoteUrl: targetUrl,
});
for (const redirect of redirects) {
	const target = await resolveCommandTarget(`${directCommand} ${redirect}`, "/tmp", undefined, {
		pushVerb: PUSH,
		remoteUrl: targetUrl,
	});
	assert(
		JSON.stringify(target) === JSON.stringify(directBaseline),
		`${redirect}: a direct destination has the same target as without the redirect`,
	);
}

const quotedDirectories: string[] = [];
await resolveCommandTarget(`git -C '>out' ${PUSH} origin main 2>&1`, "/tmp", undefined, {
	pushVerb: PUSH,
	remoteUrl: async (name, dir) => {
		quotedDirectories.push(dir);
		return targetUrl(name);
	},
});
assert(
	JSON.stringify(quotedDirectories) === JSON.stringify(["/tmp/>out"]),
	"a quoted redirect-shaped -C operand stays literal while a real redirect is removed",
);

await reset();
await commit("redirect-clean.txt", "public\n", "chore: clean redirect fixture");
const clean = pushCommand("origin main");
const expectedCleanWords = splitPushWords(clean, PUSH);
assert(
	(await inspect(clean)) === undefined,
	"the redirect-free clean push passes",
);
assert(
	(await inspect(pushCommand("origin"))) === undefined,
	"the bare clean push passes",
);
assert(
	(await inspect(pushCommand("origin >out"))) === undefined,
	"an all-redirect operand list has the bare push's verdict",
);
for (const redirect of redirects) {
	assert(
		(await inspect(`${clean} ${redirect}`)) === undefined,
		`${redirect}: a clean push has the same verdict as without the redirect`,
	);
}
for (const flag of ["-S", "--split-string"]) {
	for (const redirect of ["2>&1", "2> file"]) {
		const wrapped = `env ${flag} '${clean}' ${redirect}`;
		assert(
			JSON.stringify(splitPushWords(wrapped, PUSH)) ===
				JSON.stringify(expectedCleanWords),
			`${flag} ${redirect}: an env tail redirect is not a refspec`,
		);
		assert(
			(await inspect(wrapped)) === undefined,
			`${flag} ${redirect}: a clean env push passes`,
		);
	}
}
for (const source of [">out", "2>&1"]) {
	const quoted = pushCommand(`origin '${source}'`);
	assert(
		JSON.stringify(sources(quoted)) === JSON.stringify([source]),
		`${source}: quoted literal stays a refspec`,
	);
	const hit = await inspect(quoted);
	assert(
		hit?.verdict.kind === "unreadable",
		`${source}: a missing quoted ref is refused`,
	);
	assert(
		hit?.reason.includes(source),
		`${source}: the refusal names the literal ref`,
	);
}
await reset();

await commitOn(
	"redirect-dirty",
	"redirect-dirty.txt",
	`host = ${TERM}\n`,
	"chore: dirty redirect fixture",
);
const dirty = pushCommand("origin redirect-dirty");
const dirtyBaseline = await inspect(dirty);
assert(
	dirtyBaseline?.verdict.kind === "denylist",
	"the redirect-free dirty push is refused",
);
for (const redirect of redirects) {
	const hit = await inspect(`${dirty} ${redirect}`);
	assert(
		hit?.verdict.kind === "denylist",
		`${redirect}: the dirty push is still refused`,
	);
	assert(
		hit?.reason === dirtyBaseline?.reason,
		`${redirect}: the refusal is unchanged`,
	);
}
for (const flag of ["-S", "--split-string"]) {
	const wrapped = `env ${flag} '${pushCommand("origin -o >out redirect-dirty")}'`;
	const hit = await inspect(wrapped);
	assert(
		hit?.verdict.kind === "denylist",
		`${flag}: a literal redirect-shaped option value does not hide the dirty ref`,
	);
}
await git("branch", "-D", "redirect-dirty");
await reset();

// These are real, dirty refs whose names look like shell redirects. env -S
// passes the payload as argv, and an empty quoted prefix does not make a shell
// file-descriptor redirect, so each push must scan its named ref.
const literalCases = [
	{ source: ">out", command: `env -S '${pushCommand("origin >out")}'` },
	{ source: "2>&1", command: `env --split-string '${pushCommand("origin 2>&1")}'` },
	{ source: "2", command: pushCommand(`origin ""2>/dev/null`) },
];
for (const { source, command } of literalCases) {
	await commitOn(
		source,
		"redirect-literal.txt",
		`host = ${TERM}\n`,
		"chore: literal redirect ref fixture",
	);
	const hit = await inspect(command);
	assert(
		hit?.verdict.kind === "denylist",
		`${source}: the guard scans the literal pushed ref instead of HEAD`,
	);
	await git("branch", "-D", source);
	await reset();
}

const missing = "no-such-redirect-source";
const missingCommand = pushCommand(`origin ${missing}`);
const unresolvedBaseline = await inspect(missingCommand);
const unresolved = await inspect(`${missingCommand} 2>&1`);
assert(
	unresolvedBaseline?.verdict.kind === "unreadable",
	"the redirect-free missing source is refused",
);
assert(
	unresolved?.verdict.kind === "unreadable",
	"an unresolved source is still refused",
);
assert(
	unresolved?.reason === unresolvedBaseline?.reason,
	"the redirect does not change the fail-closed refusal",
);
assert(
	unresolved?.reason.includes(
		"a push source could not be resolved to a commit",
	),
	"the fail-closed source refusal is retained",
);
assert(
	unresolved?.reason.includes(missing),
	"the refusal names the source word it tried",
);

cleanup();
process.exit(exit);
