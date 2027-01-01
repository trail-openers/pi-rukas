#!/usr/bin/env bun
/** Real-git identity fallback for the commits the lean driver still makes. */
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execp } from "../src/exec.ts";
import { gitWithDriverIdentity } from "../src/lean-commit-identity.ts";
import { normaliseDirectBuild } from "../src/lean-direct-fold.ts";
import { normaliseBuild } from "../src/lean/build-normalise.ts";
import { openVisit, saveInterrupted, saveWork } from "../src/lean/keep-work.ts";
import type { ExecFn } from "../src/worktree.ts";
import { withEnv } from "./lib/env-scope.ts";
import { gitTestEnv, trackedTempDir } from "./lib/git-test-env.ts";

const IDENTITY_VARS = [
	"GIT_AUTHOR_NAME",
	"GIT_AUTHOR_EMAIL",
	"GIT_COMMITTER_NAME",
	"GIT_COMMITTER_EMAIL",
	"EMAIL",
] as const;

for (const key of IDENTITY_VARS) delete process.env[key];
const emptyGitConfig = path.join(
	trackedTempDir("lean-commit-identity-empty-"),
	"gitconfig",
);
writeFileSync(emptyGitConfig, "");
process.env.GIT_CONFIG_GLOBAL = emptyGitConfig;
process.env.GIT_CONFIG_NOSYSTEM = "1";

let failed = 0;
function check(condition: boolean, message: string): void {
	if (condition) console.log(`✓ ${message}`);
	else {
		console.error(`✗ ${message}`);
		failed = 1;
	}
}

function envWithoutIdentity(
	extra: Record<string, string> = {},
): Record<string, string> {
	const env = { ...gitTestEnv() };
	for (const key of IDENTITY_VARS) delete env[key];
	return { ...env, ...extra };
}

function git(cwd: string, argv: string[], env: Record<string, string>): string {
	const result = spawnSync("git", argv, { cwd, env, encoding: "utf8" });
	if (result.status !== 0)
		throw new Error(
			`git ${argv.join(" ")} failed: ${result.stderr ?? result.stdout}`,
		);
	return result.stdout.trim();
}

function repo(
	label: string,
	env: Record<string, string>,
): { root: string; base: string } {
	const root = trackedTempDir(`lean-commit-identity-${label}-`);
	git(root, ["init", "-q", "-b", "main"], env);
	mkdirSync(path.join(root, "src"), { recursive: true });
	writeFileSync(path.join(root, "src", "a.txt"), "base\n");
	writeFileSync(path.join(root, "src", "b.txt"), "base\n");
	git(root, ["add", "-A"], env);
	git(
		root,
		[
			"-c",
			"user.name=fixture",
			"-c",
			"user.email=fixture@invalid",
			"commit",
			"-q",
			"-m",
			"base",
		],
		env,
	);
	return { root, base: git(root, ["rev-parse", "HEAD"], env) };
}

function executor(env: Record<string, string>): ExecFn {
	return (cmd, opts = {}) => execp(cmd, { ...opts, env: opts.env ?? env });
}

function ambientIdentity(env: Record<string, string>): void {
	for (const key of IDENTITY_VARS) {
		const value = env[key];
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
}

const noIdentity = envWithoutIdentity();
{
	const { root, base } = repo("fold", noIdentity);
	writeFileSync(path.join(root, "src", "a.txt"), "changed\n");
	try {
		await normaliseDirectBuild({
			exec: executor(noIdentity),
			wt: root,
			repoRoot: root,
			branch: "",
			headBefore: base,
			verify: {},
			attempt: 1,
			issue: 1,
		});
		const ident = git(
			root,
			["log", "-1", "--format=%an|%ae|%cn|%ce"],
			noIdentity,
		);
		check(
			ident === "pi-rukas|driver@localhost|pi-rukas|driver@localhost",
			`the fold supplies an identity without one configured (${ident})`,
		);
	} catch (err) {
		check(
			false,
			`the fold commits without an ambient identity (${(err as Error).message})`,
		);
	}
}

{
	const { root, base } = repo("saved", noIdentity);
	const exec = executor(noIdentity);
	try {
		await openVisit(exec, root, 42, base);
		writeFileSync(path.join(root, "src", "a.txt"), "saved\n");
		await saveWork(exec, root, 42, base);
		const ident = git(
			root,
			[
				"log",
				"-1",
				"--format=%an|%ae|%cn|%ce",
				"refs/pi-rukas/lean-keep/lean-42",
			],
			noIdentity,
		);
		check(
			ident === "pi-rukas|driver@localhost|pi-rukas|driver@localhost",
			`the saved-work commit supplies an identity (${ident})`,
		);
	} catch (err) {
		check(
			false,
			`the saved-work commit runs without an ambient identity (${(err as Error).message})`,
		);
	}
}

{
	const config = trackedTempDir("lean-commit-identity-saved-email-config-");
	const configFile = path.join(config, "gitconfig");
	writeFileSync(configFile, "[user]\n\tname = Configured Author\n");
	const configured = envWithoutIdentity({
		GIT_CONFIG_GLOBAL: configFile,
		EMAIL: "environment@invalid",
	});
	const { root, base } = repo("saved-email", configured);
	const exec = executor(configured);
	try {
		await openVisit(exec, root, 44, base);
		writeFileSync(path.join(root, "src", "a.txt"), "saved with email\n");
		const overrides: Record<string, string | undefined> = {
			GIT_CONFIG_GLOBAL: configFile,
			GIT_CONFIG_NOSYSTEM: "1",
			EMAIL: "environment@invalid",
		};
		for (const key of IDENTITY_VARS) if (key !== "EMAIL") overrides[key] = undefined;
		await withEnv(overrides, () => saveWork(exec, root, 44, base));
		const ident = git(
			root,
			["log", "-1", "--format=%an|%ae|%cn|%ce", "refs/pi-rukas/lean-keep/lean-44"],
			configured,
		);
		check(
			ident === "Configured Author|environment@invalid|Configured Author|environment@invalid",
			`saved work keeps a configured name and EMAIL (${ident})`,
		);
	} catch (err) {
		check(false, `the saved-work configured-email commit (${(err as Error).message})`);
	}
}

{
	const { root, base } = repo("interrupted", noIdentity);
	const exec = executor(noIdentity);
	try {
		await openVisit(exec, root, 43, base);
		writeFileSync(path.join(root, "src", "a.txt"), "saved a\n");
		writeFileSync(path.join(root, "src", "b.txt"), "saved b\n");
		await saveWork(exec, root, 43, base);
		git(
			root,
			[
				"-c",
				"user.name=fixture",
				"-c",
				"user.email=fixture@invalid",
				"stash",
				"-u",
			],
			noIdentity,
		);
		writeFileSync(path.join(root, "src", "a.txt"), "current a\n");
		rmSync(path.join(root, "src", "b.txt"));
		await saveInterrupted(exec, root, 43, base);
		const ident = git(
			root,
			[
				"log",
				"-1",
				"--format=%an|%ae|%cn|%ce",
				"refs/pi-rukas/lean-keep/lean-43",
			],
			noIdentity,
		);
		check(
			ident === "pi-rukas|driver@localhost|pi-rukas|driver@localhost",
			`the interrupted-work commit supplies an identity (${ident})`,
		);
	} catch (err) {
		check(
			false,
			`the interrupted-work commit runs without an ambient identity (${(err as Error).message})`,
		);
	}
}

{
	const config = trackedTempDir("lean-commit-identity-config-");
	const configFile = path.join(config, "gitconfig");
	writeFileSync(
		configFile,
		"[user]\n\tname = Configured Author\n\temail = configured@invalid\n",
	);
	const configured = envWithoutIdentity({ GIT_CONFIG_GLOBAL: configFile });
	const { root, base } = repo("configured", configured);
	writeFileSync(path.join(root, "src", "a.txt"), "configured\n");
	try {
		await normaliseBuild({
			exec: executor(configured),
			wt: root,
			repoRoot: root,
			branch: "",
			headBefore: base,
			frozen: {},
			attempt: 1,
			issue: 2,
		});
		const ident = git(
			root,
			["log", "-1", "--format=%an|%ae|%cn|%ce"],
			configured,
		);
		check(
			ident ===
				"Configured Author|configured@invalid|Configured Author|configured@invalid",
			`an existing configured identity is left unchanged (${ident})`,
		);
	} catch (err) {
		check(
			false,
			`the configured-identity fold commits (${(err as Error).message})`,
		);
	}
}

{
	const config = trackedTempDir("lean-commit-identity-config-empty-");
	const configFile = path.join(config, "gitconfig");
	writeFileSync(
		configFile,
		"[user]\n\tname = Configured Author\n\temail = configured@invalid\n",
	);
	const configured = envWithoutIdentity({ GIT_CONFIG_GLOBAL: configFile });
	const emptyOverride = { ...configured, GIT_AUTHOR_NAME: "" };
	const { root, base } = repo("configured-empty-env", configured);
	writeFileSync(path.join(root, "src", "a.txt"), "configured empty env\n");
	const previousGlobal = process.env.GIT_CONFIG_GLOBAL;
	process.env.GIT_CONFIG_GLOBAL = configFile;
	ambientIdentity(emptyOverride);
	try {
		await normaliseBuild({
			exec: executor(emptyOverride),
			wt: root,
			repoRoot: root,
			branch: "",
			headBefore: base,
			frozen: {},
			attempt: 1,
			issue: 8,
		});
		const ident = git(
			root,
			["log", "-1", "--format=%an|%ae|%cn|%ce"],
			configured,
		);
		check(
			ident ===
				"Configured Author|configured@invalid|Configured Author|configured@invalid",
			`an empty environment override does not replace a configured identity (${ident})`,
		);
	} catch (err) {
		check(
			false,
			`the configured-identity empty-environment fold commits (${(err as Error).message})`,
		);
	} finally {
		process.env.GIT_CONFIG_GLOBAL = previousGlobal;
		ambientIdentity(noIdentity);
	}
}

{
	const environment = envWithoutIdentity({
		GIT_AUTHOR_NAME: "Environment Author",
		GIT_AUTHOR_EMAIL: "environment@invalid",
		GIT_COMMITTER_NAME: "Environment Committer",
		GIT_COMMITTER_EMAIL: "committer@invalid",
	});
	const { root, base } = repo("environment", environment);
	writeFileSync(path.join(root, "src", "a.txt"), "environment\n");
	try {
		await normaliseBuild({
			exec: executor(environment),
			wt: root,
			repoRoot: root,
			branch: "",
			headBefore: base,
			frozen: {},
			attempt: 1,
			issue: 3,
		});
		const ident = git(
			root,
			["log", "-1", "--format=%an|%ae|%cn|%ce"],
			environment,
		);
		check(
			ident ===
				"Environment Author|environment@invalid|Environment Committer|committer@invalid",
			`environment identity is left unchanged (${ident})`,
		);
	} catch (err) {
		check(
			false,
			`the environment-identity fold commits (${(err as Error).message})`,
		);
	}
}

{
	const partial = envWithoutIdentity({
		GIT_AUTHOR_NAME: "Partial Author",
		GIT_AUTHOR_EMAIL: "partial@invalid",
	});
	ambientIdentity(partial);
	const { root, base } = repo("partial", partial);
	writeFileSync(path.join(root, "src", "a.txt"), "partial\n");
	try {
		await normaliseBuild({
			exec: executor(partial),
			wt: root,
			repoRoot: root,
			branch: "",
			headBefore: base,
			frozen: {},
			attempt: 1,
			issue: 4,
		});
		const ident = git(root, ["log", "-1", "--format=%an|%ae|%cn|%ce"], partial);
		check(
			ident === "Partial Author|partial@invalid|pi-rukas|driver@localhost",
			`a complete author environment identity is kept while the missing committer is supplied (${ident})`,
		);
	} catch (err) {
		check(
			false,
			`the partial-identity fold commits (${(err as Error).message})`,
		);
	}
	ambientIdentity(noIdentity);
}

{
	const committerOnly = envWithoutIdentity({
		GIT_COMMITTER_NAME: "Environment Committer",
		GIT_COMMITTER_EMAIL: "committer@invalid",
	});
	ambientIdentity(committerOnly);
	const { root, base } = repo("committer-only", committerOnly);
	writeFileSync(path.join(root, "src", "a.txt"), "committer only\n");
	try {
		await normaliseBuild({
			exec: executor(committerOnly),
			wt: root,
			repoRoot: root,
			branch: "",
			headBefore: base,
			frozen: {},
			attempt: 1,
			issue: 5,
		});
		const ident = git(
			root,
			["log", "-1", "--format=%an|%ae|%cn|%ce"],
			committerOnly,
		);
		check(
			ident ===
				"pi-rukas|driver@localhost|Environment Committer|committer@invalid",
			`a complete committer environment identity is kept while the missing author is supplied (${ident})`,
		);
	} catch (err) {
		check(false, `the committer-only fold commits (${(err as Error).message})`);
	}
	ambientIdentity(noIdentity);
}

{
	const incomplete = envWithoutIdentity({
		GIT_AUTHOR_NAME: "Incomplete Author",
	});
	ambientIdentity(incomplete);
	const { root, base } = repo("incomplete", incomplete);
	writeFileSync(path.join(root, "src", "a.txt"), "incomplete\n");
	try {
		await normaliseBuild({
			exec: executor(incomplete),
			wt: root,
			repoRoot: root,
			branch: "",
			headBefore: base,
			frozen: {},
			attempt: 1,
			issue: 6,
		});
		const ident = git(
			root,
			["log", "-1", "--format=%an|%ae|%cn|%ce"],
			incomplete,
		);
		check(
			ident === "pi-rukas|driver@localhost|pi-rukas|driver@localhost",
			`an incomplete environment identity cannot produce a half-authored commit (${ident})`,
		);
	} catch (err) {
		check(
			false,
			`the incomplete-identity fold commits (${(err as Error).message})`,
		);
	}
	ambientIdentity(noIdentity);
}

{
	const { root, base } = repo("repo-partial", noIdentity);
	git(root, ["config", "user.name", "Repo Only"], noIdentity);
	writeFileSync(path.join(root, "src", "a.txt"), "repo partial\n");
	try {
		await normaliseBuild({
			exec: executor(noIdentity),
			wt: root,
			repoRoot: root,
			branch: "",
			headBefore: base,
			frozen: {},
			attempt: 1,
			issue: 7,
		});
		const ident = git(
			root,
			["log", "-1", "--format=%an|%ae|%cn|%ce"],
			noIdentity,
		);
		check(
			ident === "pi-rukas|driver@localhost|pi-rukas|driver@localhost",
			`a partial repository identity cannot produce a half-authored commit (${ident})`,
		);
	} catch (err) {
		check(
			false,
			`the partial-repository fold commits (${(err as Error).message})`,
		);
	}
}

{
	const calls: string[][] = [];
	const exec: ExecFn = async (_cmd, opts = {}) => {
		calls.push(opts.argv ?? []);
		throw new Error("fatal: Author identity unknown");
	};
	await gitWithDriverIdentity(exec, "/repo", ["add", "--", "commit"]).catch(
		() => undefined,
	);
	check(calls.length === 1, "a non-commit failure is not retried");
}

{
	const calls: string[][] = [];
	const exec: ExecFn = async (_cmd, opts = {}) => {
		calls.push(opts.argv ?? []);
		if (calls.length === 1) throw new Error("fatal: unrelated commit failure");
		return { stdout: "ok" };
	};
	await gitWithDriverIdentity(exec, "/repo", ["commit", "-m", "x"]).catch(
		() => undefined,
	);
	check(calls.length === 1, "an unrelated commit failure is not retried");
}

{
	const calls: string[][] = [];
	const exec: ExecFn = async (_cmd, opts = {}) => {
		calls.push(opts.argv ?? []);
		throw new Error("fatal: Committer identity unknown");
	};
	await gitWithDriverIdentity(exec, "/repo", ["commit", "-m", "x"]).catch(() => undefined);
	check(calls.length === 2 && calls[1]?.[0] === "-c", "a missing committer identity is retried");
}

process.exit(failed);
