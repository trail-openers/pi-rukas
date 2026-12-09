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
  extra?: { env?: NodeJS.ProcessEnv },
) => Promise<T>;

/**
 * A trimmed stdout line that IS an issue URL, and nothing else. The whole-line
 * anchor is load-bearing, and is the same reason its MR sibling carries one: the
 * unanchored read handed the whole stdout to `parsePrNumberFromResponse`, which
 * matches `/issues/N` ANYWHERE, so a `glab` warning that merely quoted some other
 * issue's URL was read as the issue this create filed — and a reply that printed
 * no URL at all still produced a number.
 */
const GL_ISSUE_URL_LINE = /^https?:\/\/\S+\/-\/issues\/\d+$/;

/** Write `body` to a scratch file and hand its path to `use`. */
export type WithIssueBodyFile = <T>(
  name: string,
  body: string,
  use: (file: string) => Promise<T>,
) => Promise<T>;

/**
 * The reply as a `mapGlIssue` row, or `undefined` when the bytes are not one.
 *
 * `undefined` means "not a row", never "a row with no fields": the caller
 * decides what an unreadable reply means, and a mapper that answered an empty
 * object for prose would report a created issue that was never parsed.
 */
function safeGlIssue(stdout: string): NormalizedIssue | undefined {
  try {
    return mapGlIssue(asRecord(stdout));
  } catch {
    return undefined;
  }
}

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
  // The env the GitLab create is exec'd with, supplied by the adapter so a test
  // states it rather than inheriting whatever the suite process carries. The
  // production value is `glabCreateEnv()` — the run's own credentials, which is
  // what a create on a private project needs; see its comment for why an explicit
  // env is also what closes this call's stdin. The file arms never use it.
  createEnv: () => { env: Record<string, string> },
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
    if (forge === "github") return { ...makeMinimalIssue(parsed), body };
    // The GitLab arm tolerates BOTH shapes — the bare URL and a JSON row — because
    // its own `prCreate` sibling already does; a row the `issue view` mapper can
    // read is a better answer than the URL alone. The row's `body` is the string this
    // create handed its transport, in both branches and on both arms: neither CLI's
    // create answers a description, so the reply has none to carry, and the caller's
    // confirmation compares the bytes the transport ACTUALLY carried — the clipped `-d`
    // element on the argv arm, the file's whole contents on the file arms — against
    // what the forge kept. A reply's own description is still what `mapGlIssue` reads
    // for every other issue read; this only fills the field the reply cannot answer.
    try {
      return { ...mapGlIssue(asRecord(stdout)), body };
    } catch {
      return { ...makeMinimalIssue(parsed), body };
    }
  };
  if (forge === "gitlab" && glabIssueCreateArgvEnabled()) {
    // The argv arm needs no temp file, so it allocates none: the body is ONE
    // element of `-d` and `execFile` never re-parses it. Its reply is read the
    // way the MR sibling reads its own — the LAST line that IS an issue URL, so a
    // line that only mentions one is prose and a reply with no such line is a
    // named refusal rather than a number lifted out of the middle of a sentence.
    const { env } = createEnv();
    // Same rule on the argv arm: the `-d` element the builder emits — clipped, with
    // its disclosure note — is what the forge keeps, so that is the row's body.
    // Located by its FLAG, not by position: the argv is
    // ["issue","create","-t",title,"-d",body,"-l",…] and the title sits at index 3.
    const argvOfCreate = cmds.issueCreateCmd(forge, title, body, labels).argv ?? [];
    const carried = argvOfCreate[argvOfCreate.indexOf("-d") + 1] ?? body;
    const created = await run(
      cmds.issueCreateCmd(forge, title, body, labels),
      (stdout) => {
        // A JSON row the `issue view` mapper can read is an answer on this arm
        // too — the shape its own `prCreate` sibling tolerates, and the one two
        // existing rows drive — so it is tried FIRST. What must never happen is a
        // number lifted out of prose: with no JSON row, the answer has to be a
        // line that IS an issue URL.
        const jsonRow = safeGlIssue(stdout);
        if (jsonRow) return { ...jsonRow, body: carried };
        const line = stdout
          .split("\n")
          .map((l) => l.trim())
          .filter((l) => GL_ISSUE_URL_LINE.test(l))
          .pop();
        const parsed = line ? parsePrNumberFromResponse(line) : undefined;
        if (!parsed) {
          throw new Error(
            `forge issue create: glab printed no issue URL: ${stdout.trim().slice(0, 120)}`,
          );
        }
        return { ...makeMinimalIssue(parsed), body: carried };
      },
      { env },
    );
    return created;
  }
  // GitHub, and the switch's off arm: both take a body FILE, exactly as before.
  return await withBodyFile(`create-${title.slice(0, 16)}`, body, (file) =>
    run(cmds.issueCreateCmd(forge, title, file, labels), map),
  );
}
