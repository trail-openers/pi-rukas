/** The base environment for one spawned child. */

import path from "node:path";
import { forgeReadChildEnv } from "./child-forge-env.ts";
import { FORGE_PROTECTED_HOMES_ENV } from "./child-forge-read-roots.ts";
import { FORGE_CLI_GUARD_REASON_ENV } from "./forge-cli-guard-wrapper.ts";
import { forgeReadRefusalText } from "./forge-read-refusal.ts";
import type { ChildForgePlan } from "./spawn-permission.ts";

/**
 * The env a child starts from: the parent's, with a non-ops child's forge
 * login stripped and its config roots pointed at a fresh empty directory
 * (child-forge-env.ts). Ops keeps every credential; every other helper role
 * loses all five tokens and gains the parent's forge-read socket path so its
 * `forge_read` tool can reach the broker the parent serves.
 */
export function childBaseEnv(
  role: string,
  forge: ChildForgePlan,
  tempRoot?: string,
): Record<string, string> {
  const env = forgeReadChildEnv(
    process.env,
    role,
    forge.socketPath,
    forge.configDir,
    forge.secret,
    tempRoot,
  );
  // #2638 — the remaining forge-read fields are handed down by name so neither
  // has a second spelling: the protected homes the guard judges, and the refusal
  // the CLI stub prints. The dispatch wrapper stamps the protected path set.
  if (forge.protectedHomes !== undefined) env[FORGE_PROTECTED_HOMES_ENV] = forge.protectedHomes;
  if (forge.guardBinDir !== undefined) {
    env[FORGE_CLI_GUARD_REASON_ENV] = forgeReadRefusalText(forge.forgeReadAvailable === true);
    const inherited = env.PATH ?? "";
    env.PATH =
      inherited === "" ? forge.guardBinDir : `${forge.guardBinDir}${path.delimiter}${inherited}`;
  }
  return env;
}
