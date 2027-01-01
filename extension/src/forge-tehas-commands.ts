/**
 * forge-tehas-commands — argv builders for the tehas-forge native face.
 *
 * Every tehas call runs `tehas-forge <noun> <verb> ... --json --forge 1` as
 * ARGV, never as a shell string: each value reaches the CLI as the one word
 * it was, spaces and metacharacters included, and there is no shell to
 * re-parse it. `--json` and the contract major are pinned onto every call so
 * a reply is always exactly one envelope the major-1 mapper reads.
 *
 * The builders are pure (argv arrays only) so the offline suite asserts the
 * exact argv the production path executes — the same shape the gh/glab
 * builders in `forge-commands.ts` are pinned by. `--project` is deliberately
 * absent: it defaults to the configured project, and any other project is
 * refused by the host, so passing nothing is what names this repository.
 * Lists carry `--limit FORGE_LIST_LIMIT` (the parent's cap): a first-N read
 * answers N rows and says `more`; a whole list past its limit exits 2 `cut`,
 * which the mapper reports as unread — never as empty.
 */

import { FORGE_LIST_LIMIT } from "./forge-commands.ts";

/** The executable every builder runs. */
export const TEHAS_CMD = "tehas-forge";

/** The contract major this backend speaks (envelope `forge` is MAJOR.MINOR). */
export const TEHAS_CONTRACT_MAJOR = "1";

/** One call's argv: noun, verb, the call's own args, then the pinned pair. */
export function tehasArgv(noun: string, verb: string, args: string[] = []): string[] {
  return [noun, verb, ...args, "--json", "--forge", TEHAS_CONTRACT_MAJOR];
}

// ── Issues (blueprint = content, ticket = labels/lifecycle) ───────────────

/** `blueprint view N` — the record; the blueprint row carries no labels. */
export function blueprintViewCmd(number: number): string[] {
  return tehasArgv("blueprint", "view", [String(number)]);
}

/** `blueprint comments N [--mine]` — the thread, each row carrying `by_me`. */
export function blueprintCommentsCmd(number: number, mine = false): string[] {
  return tehasArgv("blueprint", "comments", [String(number), ...(mine ? ["--mine"] : [])]);
}

/** `blueprint search WORDS [--state S] --limit N`. */
export function blueprintSearchCmd(words: string, state?: string): string[] {
  return tehasArgv("blueprint", "search", [
    words,
    ...(state === undefined ? [] : ["--state", state]),
    "--limit",
    String(FORGE_LIST_LIMIT),
  ]);
}

/** `ticket view N` — the ticket record, whose labels the blueprint lacks. */
export function ticketViewCmd(number: number): string[] {
  return tehasArgv("ticket", "view", [String(number)]);
}

/** `ticket recent [--state S] --limit N`. */
export function ticketRecentCmd(state?: string): string[] {
  return tehasArgv("ticket", "recent", [
    ...(state === undefined ? [] : ["--state", state]),
    "--limit",
    String(FORGE_LIST_LIMIT),
  ]);
}

/** `ticket marks` — the repo's mark (label) list. */
export function ticketMarksCmd(): string[] {
  return tehasArgv("ticket", "marks");
}

/** `ticket ensure-mark NAME --color C`. */
export function ticketEnsureMarkCmd(name: string, color: string): string[] {
  return tehasArgv("ticket", "ensure-mark", [name, "--color", color]);
}

/** `ticket mark KEY MARK` — on GitHub the ticket KEY is the issue number. */
export function ticketMarkCmd(key: string | number, mark: string): string[] {
  return tehasArgv("ticket", "mark", [String(key), mark]);
}

/** `ticket unmark KEY MARK`. */
export function ticketUnmarkCmd(key: string | number, mark: string): string[] {
  return tehasArgv("ticket", "unmark", [String(key), mark]);
}

/** `blueprint create --title T --body-file F`. */
export function blueprintCreateCmd(title: string, bodyFile: string): string[] {
  return tehasArgv("blueprint", "create", ["--title", title, "--body-file", bodyFile]);
}

/** `blueprint edit N --body-file F`. */
export function blueprintEditCmd(number: number, bodyFile: string): string[] {
  return tehasArgv("blueprint", "edit", [String(number), "--body-file", bodyFile]);
}

/** `blueprint comment N --body-file F`. */
export function blueprintCommentCmd(number: number, bodyFile: string): string[] {
  return tehasArgv("blueprint", "comment", [String(number), "--body-file", bodyFile]);
}

// ── Changes (pull requests / merge requests) ──────────────────────────────

/** `change view N`. */
export function changeViewCmd(number: number): string[] {
  return tehasArgv("change", "view", [String(number)]);
}

/** `change list [--state S] [--head B] --limit N`. */
export function changeListCmd(opts?: { state?: string; head?: string }): string[] {
  return tehasArgv("change", "list", [
    ...(opts?.state === undefined ? [] : ["--state", opts.state]),
    ...(opts?.head === undefined ? [] : ["--head", opts.head]),
    "--limit",
    String(FORGE_LIST_LIMIT),
  ]);
}

/** `change create --head H [--base B] --title T --body-file F [--draft]`. */
export function changeCreateCmd(input: {
  head: string;
  base?: string;
  title: string;
  bodyFile: string;
  draft?: boolean;
}): string[] {
  return tehasArgv("change", "create", [
    "--head",
    input.head,
    ...(input.base === undefined ? [] : ["--base", input.base]),
    "--title",
    input.title,
    "--body-file",
    input.bodyFile,
    ...(input.draft === true ? ["--draft"] : []),
  ]);
}

/** `change edit N --body-file F`. */
export function changeEditCmd(number: number, bodyFile: string): string[] {
  return tehasArgv("change", "edit", [String(number), "--body-file", bodyFile]);
}

/** `change ready N [--undo]` — ready, or the draft direction with `--undo`. */
export function changeReadyCmd(number: number, undo = false): string[] {
  return tehasArgv("change", "ready", [String(number), ...(undo ? ["--undo"] : [])]);
}

/**
 * `change merge N --head-commit OID --how HOW [--subject S] --delete-branch`.
 *
 * The head pin is not optional and never defaulted: a merge that cannot name
 * the commit it approves is refused before this builder runs. `--subject` is
 * present exactly when a non-blank subject exists (absent, never empty), and
 * `--delete-branch` is always passed — the GitHub arm passes it unconditionally,
 * and a tehas merge that left the branch behind would diverge from every cycle.
 */
export function changeMergeCmd(
  number: number,
  headOid: string,
  how: "merge" | "squash" | "rebase",
  subject?: string,
): string[] {
  const trimmed = subject?.trim();
  return tehasArgv("change", "merge", [
    String(number),
    "--head-commit",
    headOid,
    "--how",
    how,
    ...(trimmed === undefined || trimmed === "" ? [] : ["--subject", trimmed]),
    "--delete-branch",
  ]);
}

/** `change diff N`. */
export function changeDiffCmd(number: number): string[] {
  return tehasArgv("change", "diff", [String(number)]);
}

/** `change checks N`. */
export function changeChecksCmd(number: number): string[] {
  return tehasArgv("change", "checks", [String(number)]);
}

/** `change conversation N` — the discussion rows. */
export function changeConversationCmd(number: number): string[] {
  return tehasArgv("change", "conversation", [String(number)]);
}

/** `change reviews N` — the verdict rows. */
export function changeReviewsCmd(number: number): string[] {
  return tehasArgv("change", "reviews", [String(number)]);
}

/** `change comment N --body-file F`. */
export function changeCommentCmd(number: number, bodyFile: string): string[] {
  return tehasArgv("change", "comment", [String(number), "--body-file", bodyFile]);
}

/** `change mark N MARK`. */
export function changeMarkCmd(number: number, mark: string): string[] {
  return tehasArgv("change", "mark", [String(number), mark]);
}

/** `change unmark N MARK`. */
export function changeUnmarkCmd(number: number, mark: string): string[] {
  return tehasArgv("change", "unmark", [String(number), mark]);
}

// ── Runs (CI) ─────────────────────────────────────────────────────────────

/** `run view ID` — one run, the shape the watch loop polls. */
export function runViewCmd(id: number): string[] {
  return tehasArgv("run", "view", [String(id)]);
}

/** `run log ID --failed` — the failed-job log. */
export function runLogCmd(id: number): string[] {
  return tehasArgv("run", "log", [String(id), "--failed"]);
}

// ── Repo facts ────────────────────────────────────────────────────────────

/** `code facts` — the repository record. */
export function codeFactsCmd(): string[] {
  return tehasArgv("code", "facts");
}

/** `code merge-ways` — the merge ways this repo allows. */
export function codeMergeWaysCmd(): string[] {
  return tehasArgv("code", "merge-ways");
}
