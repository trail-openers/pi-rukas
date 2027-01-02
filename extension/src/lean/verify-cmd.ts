/**
 * Read the committed `.pi/verify-cmd` used as the full-tier fallback.
 *
 * The config loader and every step that needs the fallback share this reader. A
 * missing path (including a tree, gitlink or symlink) is an ordinary absence;
 * a git or read failure is infrastructure, never an empty tier.
 */
import { NO_HOOKS } from "./specify-reset.ts";
import { parseTreeLine } from "./verify-tree.ts";
import { type VerifyExec, VerifyInfraError } from "./verify-types.ts";

const GIT_SHOW_MAX_BUFFER = 1024 * 1024;
const ABSENT_IN_COMMIT = /does not exist|exists on disk, but not in/i;

function absentVerifyCmd(err: unknown): boolean {
  const e = err as { code?: unknown; stderr?: string; message?: string };
  return e?.code === 128 && ABSENT_IN_COMMIT.test(`${e?.stderr ?? ""}\n${e?.message ?? ""}`);
}

/** Wrap a failed committed-command read as an infrastructure fault. */
export function toVerifyCmdInfra(err: unknown): VerifyInfraError {
  if (err instanceof VerifyInfraError) return err;
  return new VerifyInfraError(
    `could not read .pi/verify-cmd: ${(err as Error)?.message ?? String(err)}`,
  );
}

/** The first non-comment, non-blank line of a committed command file. */
export function firstLine(content: string): string | undefined {
  return content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== "" && !line.startsWith("#"));
}

/** Read the first non-comment line of `.pi/verify-cmd` at `head`. */
export async function verifyCmdAtHead(
  exec: VerifyExec,
  wt: string,
  head: string,
): Promise<string | undefined> {
  const headType = await exec("git", {
    argv: [...NO_HOOKS, "cat-file", "-t", head],
    cwd: wt,
    timeout: 30_000,
    maxBuffer: GIT_SHOW_MAX_BUFFER,
  }).catch((err: unknown) => {
    throw toVerifyCmdInfra(err);
  });
  if (headType === undefined)
    throw new VerifyInfraError("could not read .pi/verify-cmd: git returned no answer");
  if ((headType.stdout ?? "").trim() !== "commit")
    throw new VerifyInfraError(`could not read .pi/verify-cmd: ${head} is not a commit`);
  const listing = await exec("git", {
    argv: [...NO_HOOKS, "ls-tree", head, "--", ".pi/verify-cmd"],
    cwd: wt,
    timeout: 30_000,
    maxBuffer: GIT_SHOW_MAX_BUFFER,
  }).catch((err: unknown) => {
    throw toVerifyCmdInfra(err);
  });
  if (listing === undefined || listing.stdout === undefined)
    throw new VerifyInfraError("could not read .pi/verify-cmd: git returned no answer");
  const entry = listing.stdout.trim();
  if (entry === "") return undefined;
  const parsed = parseTreeLine(entry, ".pi/verify-cmd");
  if (parsed.kind === "unreadable")
    throw new VerifyInfraError(
      "could not read .pi/verify-cmd: git returned an unreadable tree entry",
    );
  // The mode matters as well as the object type: git reports a symlink as a
  // blob, but its link target is not a command file. Trees, gitlinks and other
  // non-regular entries are absent for this fallback, never shell input.
  if (parsed.kind !== "file") return undefined;
  const ref = `${head}:.pi/verify-cmd`;
  const ran = await exec("git", {
    argv: [...NO_HOOKS, "show", ref],
    cwd: wt,
    timeout: 30_000,
    maxBuffer: GIT_SHOW_MAX_BUFFER,
  }).catch((err: unknown) => {
    if (absentVerifyCmd(err)) return null;
    throw toVerifyCmdInfra(err);
  });
  if (ran === null) return undefined;
  if (ran === undefined)
    throw new VerifyInfraError("could not read .pi/verify-cmd: git returned no answer");
  return firstLine(ran.stdout ?? "");
}
