/**
 * The rows that pin the anchored read of a GitLab create reply, driven over
 * BOTH argv transports (issue create and MR create).
 *
 * Both creates read their reply the same way: split the stdout on `\n`, TRIM
 * each line, keep the lines that ARE a URL of the right kind (a whole-line
 * anchor), and answer with the LAST of them. Three constructs carry that
 * contract, and each is one of the rows below:
 *
 * - the **trim**: a reply can well answer `…/issues/42\r\n`, or pad the URL
 *   with a trailing space or tab. Dropping the trim drops every such reply
 *   into the refusal arm, so the acceptance rows below are what a removed
 *   `.map((l) => l.trim())` turns red.
 * - the **kind**: the anchored pattern names ONE URL shape. Widening it to
 *   `issues|merge_requests` makes an issue create report the MR a warning
 *   mentioned (and vice versa), so the wrong-kind rows refuse by name.
 * - **which line**: when a reply carries two real URL lines, the answer is the
 *   LAST (the create's own), not the first. `pop` → `shift` reads a stale line.
 *
 * The battery lives here rather than in either test file so ONE definition
 * drives both transports — a property true of the MR read and not the issue
 * read is then a finding, and only a shared battery makes it visible (the same
 * reason `lib/glab-create-clip-battery.ts` exists).
 */

import type { ForgeExecFn } from "../../src/forge-types.ts";
import { createForge } from "../../src/forge.ts";
import { glDetection } from "../forge-fixtures.ts";

const TITLE = "feat(glab): the anchored reply read";
const BODY = "## Summary\n\n- a body that is not a URL\n";
const BRANCH = "feature/issue-2345-anchor-read";

const ISSUE_42 = "https://gitlab.com/acme/widget/-/issues/42";
const MR_17 = "https://gitlab.com/acme/widget/-/merge_requests/17";

/** One row: a reply `glab` might print, and what the read must answer with. */
export interface ReplyRow {
  label: string;
  /** The stdout bytes the fake executor returns, verbatim. */
  stdout: string;
  /** The number the read must report; undefined when it must refuse. */
  expectedNumber: number | undefined;
  /** What a refusing row's message must name. */
  refusal?: RegExp;
}

/** Every row for the GitLab issue create. */
export function issueReplyRows(): ReplyRow[] {
  return [
    {
      label: "issue: a CRLF-terminated URL reply is the created issue",
      stdout: `Creating issue...\r\n${ISSUE_42}\r\n`,
      expectedNumber: 42,
    },
    {
      label: "issue: a URL line padded with a trailing space/tab is still the answer",
      stdout: `Creating issue...\n${ISSUE_42} \t\n`,
      expectedNumber: 42,
    },
    {
      // The kind is load-bearing: this reply carries a real GitLab URL, and the
      // ONLY URL line in it is an MR. An issue create that read it filed nothing.
      label: "issue: a reply whose only URL line is a merge request is refused by name",
      stdout: "Creating issue...\nhttps://gitlab.com/acme/widget/-/merge_requests/9\n",
      expectedNumber: undefined,
      refusal: /no issue URL/,
    },
    {
      label: "issue: two real issue URL lines answer with the LAST one",
      stdout:
        "https://gitlab.com/acme/widget/-/issues/11\nhttps://gitlab.com/acme/widget/-/issues/22\n",
      expectedNumber: 22,
    },
  ];
}

/** Every row for the GitLab MR create — the mirror image, refusal wording included. */
export function mrReplyRows(): ReplyRow[] {
  return [
    {
      label: "mr: a CRLF-terminated URL reply is the created MR",
      stdout: `Creating merge request...\r\n${MR_17}\r\n`,
      expectedNumber: 17,
    },
    {
      label: "mr: a URL line padded with a trailing space/tab is still the answer",
      stdout: `Creating merge request...\n${MR_17}\t \n`,
      expectedNumber: 17,
    },
    {
      label: "mr: a reply whose only URL line is an issue is refused by name",
      stdout: "Creating merge request...\nhttps://gitlab.com/acme/widget/-/issues/9\n",
      expectedNumber: undefined,
      refusal: /no merge request URL/,
    },
    {
      label: "mr: two real MR URL lines answer with the LAST one",
      stdout:
        "https://gitlab.com/acme/widget/-/merge_requests/11\nhttps://gitlab.com/acme/widget/-/merge_requests/22\n",
      expectedNumber: 22,
    },
  ];
}

/**
 * Run one battery: drive the shipped adapter with a fake executor that answers
 * the row's stdout, and assert the read's verdict. `assert` is the caller's, so
 * each test file keeps its own pass/fail counter and exit code.
 */
export async function runReplyBattery(
  kind: "issue" | "mr",
  rows: ReplyRow[],
  assert: (cond: unknown, msg: string) => void,
): Promise<void> {
  for (const row of rows) {
    const fn: ForgeExecFn = async () => ({ stdout: row.stdout });
    const forge = createForge(glDetection("acme", "widget"), { execFn: fn });
    if (row.expectedNumber === undefined) {
      let rejected: Error | undefined;
      try {
        await invoke(kind, forge);
      } catch (e) {
        rejected = e as Error;
      }
      assert(
        rejected !== undefined && row.refusal !== undefined && row.refusal.test(rejected.message),
        `${row.label} — refused by name (got ${String(rejected?.message).slice(0, 60)})`,
      );
      continue;
    }
    // An acceptance row catches a row that does not throw: the create is
    // awaited INSIDE the assertion condition, so an uncaught refusal fails the
    // row rather than aborting the file before its summary marker.
    let accepted: { number: number; url: string } | Error | undefined;
    try {
      accepted = await invoke(kind, forge);
    } catch (e) {
      accepted = e as Error;
    }
    const number = accepted instanceof Error ? Number.NaN : accepted?.number;
    assert(
      number === row.expectedNumber,
      `${row.label} — number ${String(number)} (expected ${String(row.expectedNumber)})${
        accepted instanceof Error ? ` refused: ${accepted.message.slice(0, 60)}` : ""
      }`,
    );
  }
}

/** The one call each transport makes, with its own required arguments. */
async function invoke(
  kind: "issue" | "mr",
  forge: ReturnType<typeof createForge>,
): Promise<{ number: number; url: string }> {
  return kind === "issue"
    ? await forge.issueCreate(TITLE, BODY)
    : await forge.prCreate(TITLE, BRANCH, BODY, {});
}
