/**
 * forge-issue-create — the issue-create seam, split out of `forge.ts` at the seam
 * the GitLab argv transport opened (AGENTS.md §12: split, never compress), exactly
 * as `forge-pr-create.ts` did for the MR create.
 *
 * This is the second forge write whose command shape differs per forge, and the
 * difference bit the same way twice: `gh issue create` takes a body FILE, while
 * `glab issue create` has no file form every supported version knows and takes its
 * description as a literal `-d`. Pattern-matching the GitLab arm on the GitHub one
 * produced #2345 — the GitLab arm handed the temp file's PATH behind `-d @`, a
 * convention that flag does not have, and every GitLab issue the drivers filed
 * carried the path as its description. So the two shapes are written side by side
 * here and judged against the real CLI by `smoke-tests/test-glab-flags.ts`.
 */

import * as cmds from "./forge-commands.ts";
import type { ForgeArgvCmd } from "./forge-commands.ts";
import type { ForgeType } from "./forge-detect.ts";
import {
  asRecord,
  makeMinimalIssue,
  mapGlIssue,
  parsePrNumberFromResponse,
} from "./forge-mapping.ts";
import type { NormalizedIssue } from "./forge-types.ts";
import { glabIssueCreateArgvEnabled } from "./gl-issue-create-switch.ts";

/** Run one forge command and map its stdout — the adapter's `run` seam. */
export type ForgeIssueRunCmd = <T>(
  cmd: string | ForgeArgvCmd,
  map: (stdout: string) => T,
) => Promise<T>;

/** Write `body` to a scratch file and hand its path to `use`. */
export type WithIssueBodyFile = <T>(
  name: string,
  body: string,
  use: (file: string) => Promise<T>,
) => Promise<T>;

/**
 * The create itself, after the caller's public-text checks.
 *
 * `run` and `withBodyFile` come from the adapter so the timeout, cwd and buffer
 * policy stay in one place; this module owns only the per-forge command shape, the
 * body's route to it, and its reply mapping.
 *
 * The bytes sent are the bytes the caller checked: the argv arm passes the checked
 * string itself, the file arms write that same string to the temp file first.
 */
export async function createIssue(
  forge: ForgeType,
  title: string,
  body: string,
  labels: string[],
  run: ForgeIssueRunCmd,
  withBodyFile: WithIssueBodyFile,
): Promise<NormalizedIssue> {
  // An empty body is not an issue with no description — it is the driver having
  // lost the body, and a create with an empty `-d` (or, worse, `-d -`, which
  // `glab issue create` documents as "Set to \"-\" to open an editor") is a record
  // nobody can read. Refused before any command is built, so nothing reaches the
  // forge. Same rule as the MR create's.
  if (body.trim() === "" || body.trim() === "-") {
    throw new Error(
      `forge issue create: refusing to file an issue with an empty body (title ${title.slice(0, 60)})`,
    );
  }
  const map = (stdout: string): NormalizedIssue => {
    // Neither CLI's create answers JSON: `gh issue create` has no `--json` and
    // `glab issue create` has no `--output json` — both print the created issue's
    // URL as plain text. `parsePrNumberFromResponse` handles the bare URL and, for
    // forward-compat, a JSON payload; a stdout carrying neither must REJECT rather
    // than map silently to number 0, which would read as "issue #0 exists".
    const parsed = parsePrNumberFromResponse(stdout);
    if (!parsed) {
      throw new Error(
        `forge issue create: could not parse issue number from response: ${stdout
          .trim()
          .slice(0, 120)}`,
      );
    }
    if (forge === "github") return makeMinimalIssue(parsed);
    // The GitLab arm tolerates BOTH shapes — the bare URL and a JSON row — because
    // its own `prCreate` sibling already does; a row the `issue view` mapper can
    // read is a better answer than the URL alone.
    try {
      return mapGlIssue(asRecord(stdout));
    } catch {
      return makeMinimalIssue(parsed);
    }
  };
  if (forge === "gitlab" && glabIssueCreateArgvEnabled()) {
    // The argv arm needs no temp file, so it allocates none: the body is ONE
    // element of `-d` and `execFile` never re-parses it.
    return run(cmds.issueCreateCmd(forge, title, body, labels), map);
  }
  // GitHub, and the switch's off arm: both take a body FILE, exactly as before.
  return withBodyFile(`create-${title.slice(0, 16)}`, body, (file) =>
    run(cmds.issueCreateCmd(forge, title, file, labels), map),
  );
}
