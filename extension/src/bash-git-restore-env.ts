/** Environment handling for scoped Git restore inspection. */
import { GIT_LOCATION_VARS, scrubGitLocation } from "./git-env.ts";

const EXTRA_REDIRECT_VARS = [
  "GIT_EXEC_PATH",
  "GIT_CEILING_DIRECTORIES",
  "GIT_DISCOVERY_ACROSS_FILESYSTEM",
] as const;
const REDIRECT_VARS = [...GIT_LOCATION_VARS, ...EXTRA_REDIRECT_VARS];

function assignmentPattern(names: readonly string[]): RegExp {
  return new RegExp(`(?:^|[\\s;&|('\"])(?:${names.join("|")})(?==|[\\s;)&|]|$)`);
}

const locationAssignment = assignmentPattern(REDIRECT_VARS);
const configAssignment = assignmentPattern(["GIT_CONFIG[A-Z0-9_]*"]);
const configHomeAssignment = assignmentPattern(["HOME", "XDG_CONFIG_HOME"]);

/** Whether the command can redirect Git's repository, index, object store, or config. */
export function hasGitEnvironmentOverride(command: string): boolean {
  return (
    locationAssignment.test(command) ||
    configAssignment.test(command) ||
    configHomeAssignment.test(command)
  );
}

/** Read objects from the command's cwd, never from an inherited repository redirect. */
export function gitProbeEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  scrubGitLocation(env);
  for (const name of EXTRA_REDIRECT_VARS) delete env[name];
  for (const name of Object.keys(env)) {
    if (name.startsWith("GIT_CONFIG")) delete env[name];
  }
  return env;
}
