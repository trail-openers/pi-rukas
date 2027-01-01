import assert from "node:assert/strict";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import childGuards from "../src/child-guards.ts";
import { withEnv } from "./lib/env-scope.ts";
import { dispatch, makeFakePi } from "./test-child-guards-helpers.ts";

await withEnv(
	{
		PI_ENSEMBLE_ALLOW_CLAUDE_AUTH: undefined,
		PI_ENSEMBLE_ROLE: "developer",
		PI_ENSEMBLE_SUBAGENT_MODE: undefined,
		PI_ENSEMBLE_TRUST_MODE: "1",
		PI_ENSEMBLE_SANDBOX_MODE: undefined,
		PI_ENSEMBLE_STRICT_PERMISSIONS: undefined,
		PI_ENSEMBLE_WRITE_ROOT: undefined,
		PI_ENSEMBLE_WRITE_REPO: undefined,
		PI_ENSEMBLE_WRITE_SCRATCH: undefined,
		PI_ENSEMBLE_WRITE_FENCE: undefined,
		PI_ENSEMBLE_CHILD_TMP: undefined,
		PI_ENSEMBLE_FORGE_READ_SOCKET: undefined,
		PI_ENSEMBLE_FORGE_READ_SECRET: undefined,
		PI_ENSEMBLE_FORGE_PROTECTED_PATHS: undefined,
		PI_ENSEMBLE_PUBLIC_HYGIENE: undefined,
		PI_ENSEMBLE_PUBLIC_DENYLIST: undefined,
	},
	async () => {
		const fake = makeFakePi();
		childGuards(fake as unknown as ExtensionAPI);
		const result = await dispatch(
			fake,
			"bash",
			"source <(echo 'claude auth logout')",
		);
		assert.equal((result as { block?: boolean } | undefined)?.block, true);
		const nested = await dispatch(
			fake,
			"bash",
			`source \${x:-<(echo 'claude auth logout')}`,
		);
		assert.equal((nested as { block?: boolean } | undefined)?.block, true);
		const literal = await dispatch(
			fake,
			"bash",
			`source "\${x:-<(echo 'claude auth logout')}"`,
		);
		assert.equal(literal, undefined);
	},
);
