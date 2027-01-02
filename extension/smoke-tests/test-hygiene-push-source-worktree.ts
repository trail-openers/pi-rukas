#!/usr/bin/env bun
/**
 * A failed push-source read is diagnosed through the real guard, including the
 * linked-worktree first-push shape. The git failure is scripted: a new branch
 * can be absent from origin without making the local ref unresolvable, so the
 * test forces the exact rev-parse answer rather than relying on a host git.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	readPublicDenylist,
	resetDenylistCacheForTests,
} from "../src/public-denylist.ts";
import {
	registerPublicHygieneGuard,
	resetPublicHygieneRegistrationForTests,
} from "../src/public-hygiene-guard.ts";
import { pushSourceRefusal } from "../src/public-hygiene-push-source.ts";
import type { ExecFn } from "../src/worktree.ts";
import { withEnv } from "./lib/env-scope.ts";
import {
	ScanEnv,
	cleanup,
	fixtureRoot,
	git,
	gitTransport,
	githubUrl,
	repo,
} from "./lib/push-fixture.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

type Handler = (event: unknown, ctx: unknown) => unknown | Promise<unknown>;

const PUSH = ["pu", "sh"].join("");
const wt = path.join(fixtureRoot, "first-push-worktree");
const source = "first-push-only";
const sourceArgv = ["rev-parse", "--verify", "--quiet", `${source}^{commit}`];
const failure = Object.assign(new Error("scripted rev-parse failure"), {
	code: 128,
	killed: false,
	signal: null,
	stderr: "fatal: Needed a single revision\n",
});

await git("worktree", "add", "-q", "-b", source, wt);
const gitfile = readFileSync(path.join(wt, ".git"), "utf8");
assert(
	gitfile.includes(".git/worktrees"),
	"the fixture is a linked worktree with a .git gitfile",
);

const exec = ((cmd: string, opts?: Parameters<ExecFn>[1]) => {
	if (JSON.stringify(opts?.argv) === JSON.stringify(sourceArgv))
		return Promise.reject(failure);
	return gitTransport(wt)(cmd, opts);
}) as ExecFn;
const command = `git -C ${wt} ${PUSH} -u origin ${source}`;
const written: string[] = [];
const realWrite = process.stderr.write.bind(process.stderr);
process.stderr.write = ((chunk: string | Uint8Array) => {
	written.push(
		typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"),
	);
	return true;
}) as typeof process.stderr.write;

try {
	await withEnv({ ...ScanEnv.env(), PI_ENSEMBLE_DEBUG: "1" }, async () => {
		resetDenylistCacheForTests();
		resetPublicHygieneRegistrationForTests();
		const handlers: Handler[] = [];
		registerPublicHygieneGuard(
			{
				on(event: string, fn: Handler) {
					if (event === "tool_call") handlers.push(fn);
				},
			} as unknown as ExtensionAPI,
			{
				execFn: exec,
				remoteUrl: githubUrl,
				visibility: async () => false,
				readDenylist: () => readPublicDenylist(ScanEnv.env()),
			},
		);
		let reason = "";
		for (const handler of handlers) {
			const result = (await handler(
				{ toolName: "bash", input: { command } },
				{ cwd: repo },
			)) as { block?: boolean; reason?: string } | undefined;
			if (result?.block) {
				assert(
					result.block === true,
					"the forced failed read still refuses fail-closed",
				);
				reason = result.reason ?? "";
			}
		}
		assert(
			reason.includes("git rev-parse --verify --quiet"),
			"the refusal names the rev-parse invocation",
		);
		assert(
			reason.includes(`${source}^{commit}`),
			"the refusal names the complete revision argument",
		);
		assert(
			reason.includes(source) && reason.includes(path.basename(wt)),
			"the refusal names the source and cwd",
		);
		assert(
			reason.includes("128") &&
				reason.includes("fatal: Needed a single revision"),
			"the refusal names git's exit and stderr",
		);
		assert(
			!reason.includes("The push a push source"),
			"the refusal has no doubled subject",
		);
		assert(
			(reason.match(/[.!?](?:\s|$)/g) ?? []).length === 1,
			"the push-source refusal is one grammatical sentence",
		);
		assert(
			!reason.includes("--body-file"),
			"the push remedy does not name a body file",
		);

		const debug = written
			.join("")
			.split("\n")
			.find((line) => line.includes("push source read failed"));
		assert(
			debug?.includes(source) && debug.includes("128"),
			"PI_ENSEMBLE_DEBUG carries the read detail",
		);
		assert(
			debug?.includes("fatal: Needed a single revision"),
			"the debug line carries git's stderr",
		);
		const terminalLines = written
			.join("")
			.split("\n")
			.filter(
				(line) =>
					line.includes("BLOCKED publish unreadable") &&
					line.includes("location=push"),
			);
		assert(
			terminalLines.length === 1,
			"a terminal refusal emits exactly one verdict warning",
		);
		const terminal = terminalLines[0];
		assert(
			terminal?.includes("textLength=0"),
			"the terminal verdict keeps its location and textLength",
		);
		assert(
			terminal?.includes(`source=${source}`) && terminal.includes("exit=128"),
			"traceVerdict carries the same read detail",
		);
		assert(
			terminal?.includes("fatal: Needed a single revision"),
			"the terminal trace carries git's stderr too",
		);

		written.length = 0;
		await withEnv({ ...ScanEnv.env(), PI_ENSEMBLE_DEBUG: undefined }, async () => {
			for (const handler of handlers) {
				await handler(
					{ toolName: "bash", input: { command } },
					{ cwd: repo },
				);
			}
		});
		const withoutDebug = written.join("");
		assert(
			!withoutDebug.includes("push source read failed"),
			"the read detail stays gated when PI_ENSEMBLE_DEBUG is unset",
		);
		assert(
			withoutDebug.includes("BLOCKED publish unreadable") &&
				withoutDebug.includes("fatal: Needed a single revision"),
			"the terminal warning is ungated and retains the read detail",
		);

		const home = ["/home/", "alice", "/work"].join("");
		const credential = ["ghp_", "abcdefghijklmnopqrstuvwxyz0123456789"].join(
			"",
		);
		const facts: Parameters<typeof pushSourceRefusal>[0] = {
			subcommand: "rev-parse",
			flags: ["--verify", "--quiet"],
			pushVerb: PUSH,
			source: "ordinary-source",
			cwd: "/tmp/public-tree",
			denylist: { state: "ok", entries: [] },
			standing: "a push source could not be resolved to a commit",
		};
		const readWith = (
			stderr: string,
		): Parameters<typeof pushSourceRefusal>[1] => ({
			ok: false,
			kind: "odd-output",
			problem: "rev-parse failed",
			git: {
				flags: ["--verify", "--quiet"],
				code: 128,
				killed: false,
				signal: null,
				stderr,
				stdout: "",
			},
		});
		const answerRead = (
			git: {
				code: number | null;
				killed: boolean;
				signal: string | null;
				stderr: string;
				stdout: string;
			},
			options: { retriedAfterTimeout?: boolean; problem?: string } = {},
		): Parameters<typeof pushSourceRefusal>[1] => ({
			ok: false,
			kind: "odd-output",
			problem: options.problem ?? "rev-parse failed",
			...(options.retriedAfterTimeout === true ? { retriedAfterTimeout: true } : {}),
			git: {
				flags: ["--verify", "--quiet"],
				...git,
			},
		});
		const unsafe = pushSourceRefusal(
			facts,
			readWith(`fatal: ${home} ${credential}`),
		);
		const credentialOnly = pushSourceRefusal(
			facts,
			readWith(`fatal: ${credential}`),
		);
		assert(
			!unsafe.includes(home),
			"a private path in git stderr is withheld even with an entries file",
		);
		assert(
			!unsafe.includes(credential),
			"a credential beside a withheld path is not printed",
		);
		assert(
			!credentialOnly.includes(credential) &&
				credentialOnly.includes("[REDACTED]"),
			"a credential in git stderr is redacted",
		);
		const echoed = pushSourceRefusal(
			{ ...facts, source, peel: "commit" },
			readWith(`fatal: ${source} is unknown`),
		);
		assert(
			!echoed.includes(`fatal: ${source}`) && echoed.includes("fatal: [REDACTED]"),
			"git stderr does not echo the branch name back into the refusal",
		);
		const spacedSource = "first-push-only  echoed";
		const spaced = pushSourceRefusal(
			{ ...facts, source: spacedSource, peel: "commit" },
			readWith(`fatal: ${spacedSource} is unknown`),
		);
		assert(
			!spaced.includes("fatal: first-push-only echoed") &&
				spaced.includes("fatal: [REDACTED]"),
			"whitespace-collapsed git output cannot bypass source redaction",
		);

		const credentialBody = "abcdefghijklmnop";
		const credentialSubstring = pushSourceRefusal(
			{ ...facts, source: "sk", peel: "commit" },
			readWith(`fatal: sk-${credentialBody}`),
		);
		assert(
			!credentialSubstring.includes(credentialBody) &&
				credentialSubstring.includes("[REDACTED]"),
			"a source inside a credential cannot destroy the credential prefix before judging",
		);
		const privatePath = ["/home/", "ali-ce", "/private-project"].join("");
		const pathSubstring = pushSourceRefusal(
			{ ...facts, source: "ali", peel: "commit" },
			readWith(`fatal: ${privatePath}`),
		);
		assert(
			!pathSubstring.includes("private-project") && !pathSubstring.includes("/home/"),
			"a source inside a home path cannot expose the path suffix",
		);
		const contextualPath = "/srv/private-project";
		const contextualDeny = {
			state: "ok" as const,
			entries: [
				{
					line: 1,
					kind: "regex" as const,
					test: (text: string) =>
						text.includes("ordinary-source") && text.includes(contextualPath),
				},
			],
		};
		const contextual = pushSourceRefusal(
			{ ...facts, denylist: contextualDeny },
			readWith(`fatal: ordinary-source ${contextualPath}`),
		);
		assert(
			!contextual.includes(contextualPath) && contextual.includes("withheld"),
			"source redaction cannot erase the context a denylist entry needs",
		);
		const spacedNoAnswer = pushSourceRefusal(
			{ ...facts, source: spacedSource, peel: "commit" },
			answerRead(
				{
					code: null,
					killed: false,
					signal: null,
					stderr: `fatal: ${spacedSource} is unknown`,
					stdout: "",
				},
				{ problem: `git rev-parse failed: fatal: ${spacedSource} is unknown` },
			),
		);
		assert(
			!spacedNoAnswer.includes("fatal: first-push-only echoed") &&
				spacedNoAnswer.includes("fatal: [REDACTED]"),
			"the no-answer sentence redacts a whitespace-variant source echo",
		);

		const retried128 = pushSourceRefusal(
			facts,
			answerRead(
				{
					code: 128,
					killed: false,
					signal: null,
					stderr: "fatal: second answer",
					stdout: "",
				},
				{ retriedAfterTimeout: true },
			),
		);
		assert(
			retried128.includes("timed out") &&
				retried128.includes("git exited 128") &&
				retried128.includes("fatal: second answer"),
			"a retried non-zero answer keeps the timeout and names its exit and stderr",
		);
		const retriedZero = pushSourceRefusal(
			facts,
			answerRead(
				{
					code: 0,
					killed: false,
					signal: null,
					stderr: "",
					stdout: "not-an-object-id",
				},
				{ retriedAfterTimeout: true },
			),
		);
		assert(
			retriedZero.includes("timed out") &&
				retriedZero.includes("git exited 0") &&
				retriedZero.includes("not-an-object-id") &&
				retriedZero.includes("there was no non-zero exit"),
			"a retried exit-0 answer keeps the timeout and names its output and lack of a non-zero exit",
		);
		const killed128 = pushSourceRefusal(
			facts,
			answerRead({
				code: 128,
				killed: true,
				signal: "SIGKILL",
				stderr: "fatal: broken",
				stdout: "",
			}),
		);
		assert(
			killed128.includes("git could not be asked") &&
				killed128.includes("git exited 128") &&
				killed128.includes("fatal: broken"),
			"a killed read with a numeric exit still names that exit and stderr",
		);

		const odd = pushSourceRefusal(
			{ ...facts, source, peel: "commit" },
			{
				ok: false,
				kind: "odd-output",
				problem: "rev-parse failed",
				git: {
					flags: ["--verify", "--quiet"],
					code: 0,
					killed: false,
					signal: null,
					stderr: "",
					stdout: "not-an-object-id",
				},
			},
		);
		assert(
			odd.includes(`git rev-parse --verify --quiet ${source}^{commit}`) &&
				odd.includes("not-an-object-id") &&
				odd.includes("there was no non-zero exit"),
			"an exit-0 non-OID answer names the read, output, and absence of a non-zero exit",
		);

		const noExit = pushSourceRefusal(
			{ ...facts, source, peel: "commit" },
			{
				ok: false,
				kind: "odd-output",
				problem: "git could not be spawned",
				git: {
					flags: ["--verify", "--quiet"],
					code: null,
					killed: false,
					signal: null,
					stderr: "",
					stdout: "",
				},
			},
		);
		assert(
			noExit.includes("git could not be asked") &&
				!noExit.includes("git exited 0") &&
				!noExit.includes("no non-zero exit"),
			"a read with no exit answer is not mislabeled as an exit-0 non-OID answer",
		);
		const unaskableEcho = pushSourceRefusal(
			{ ...facts, source, peel: "commit" },
			{
				ok: false,
				kind: "odd-output",
				problem: `git rev-parse failed: fatal: ${source}`,
				git: {
					flags: ["--verify", "--quiet"],
					code: null,
					killed: false,
					signal: null,
					stderr: `fatal: ${source}`,
					stdout: "",
				},
			},
		);
		assert(
			!unaskableEcho.includes(`fatal: ${source}`) &&
				unaskableEcho.includes("fatal: [REDACTED]"),
			"the no-answer read sentence also redacts an echoed branch",
		);
	});
} finally {
	process.stderr.write = realWrite;
}

await git("worktree", "remove", "--force", wt).catch(() => {});
cleanup();
process.exit(exit);
