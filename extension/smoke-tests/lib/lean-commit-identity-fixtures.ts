import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execp } from "../../src/exec.ts";
import type { ExecFn } from "../../src/worktree.ts";
import { gitTestEnv, trackedTempDir } from "./git-test-env.ts";

export const IDENTITY_VARS = [
	"GIT_AUTHOR_NAME",
	"GIT_AUTHOR_EMAIL",
	"GIT_COMMITTER_NAME",
	"GIT_COMMITTER_EMAIL",
	"EMAIL",
] as const;

export function envWithoutIdentity(
	extra: Record<string, string> = {},
): Record<string, string> {
	const env = { ...gitTestEnv() };
	for (const key of IDENTITY_VARS) delete env[key];
	return { ...env, ...extra };
}

export function git(
	cwd: string,
	argv: string[],
	env: Record<string, string>,
): string {
	const result = spawnSync("git", argv, { cwd, env, encoding: "utf8" });
	if (result.status !== 0)
		throw new Error(
			`git ${argv.join(" ")} failed: ${result.stderr ?? result.stdout}`,
		);
	return result.stdout.trim();
}

export function repo(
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

export function executor(env: Record<string, string>): ExecFn {
	return (cmd, opts = {}) => execp(cmd, { ...opts, env: opts.env ?? env });
}

export function ambientIdentity(env: Record<string, string>): void {
	for (const key of IDENTITY_VARS) {
		const value = env[key];
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
}
