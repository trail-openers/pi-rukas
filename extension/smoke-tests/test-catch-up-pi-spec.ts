#!/usr/bin/env bun
/** Operator catch-up: dry-run by default, explicit --write, and no criterion cutting. */
import {
  type CatchUpForge,
  hasOmissionLine,
  parseCatchUpArgs,
  rewritePiSpecCatchUp,
  runCatchUp,
} from "../scripts/catch-up-pi-spec.ts";
import { listAllIssues } from "../src/forge-issue-list-all.ts";
import { issueText as joinIssueText, overflowMarker } from "../src/forge-overflow.ts";
import type { NormalizedIssue } from "../src/forge-types.ts";
import { parsePiSpec } from "../src/lean/spec.ts";
import { originalSha256, renderOriginalBlock } from "../src/plan-original.ts";
import { PI_SPEC_CRITERION_MAX_CHARS, PI_SPEC_OMISSION_PREFIX } from "../src/plan-pi-spec.ts";
import { draftBody } from "./lib/plan-pi-spec-fixture.ts";

let failed = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    failed = 1;
    console.error(`✗ ${message}`);
  }
}

function issue(number: number, body: string, state: "OPEN" | "CLOSED" = "OPEN"): NormalizedIssue {
  return {
    number,
    title: `issue ${number}`,
    body,
    state,
    url: `https://forge.invalid/issues/${number}`,
    author: "operator",
    labels: [],
    createdAt: undefined,
    updatedAt: undefined,
  };
}

const criterion = "x".repeat(PI_SPEC_CRITERION_MAX_CHARS - 10);
const repairable = [
  "_automated run_",
  "",
  draftBody([criterion]),
  "",
  `${PI_SPEC_OMISSION_PREFIX} criteria AC1 (490 chars) are over the 400-char bound`,
  "",
  "<!-- pi-rukas:provenance v1 run=plan -->",
].join("\n");
const overLong = [
  draftBody(["x".repeat(PI_SPEC_CRITERION_MAX_CHARS + 1)]),
  "",
  `${PI_SPEC_OMISSION_PREFIX} criteria AC1 (501 chars) are over the 500-char bound`,
].join("\n");

const defaultArgs = parseCatchUpArgs([]);
const writeArgs = parseCatchUpArgs(["--write"]);
assert(
  typeof defaultArgs !== "string" && defaultArgs.write === false,
  "the default is a read-only report",
);
assert(
  typeof writeArgs !== "string" && writeArgs.write === true,
  "--write is the explicit write arm",
);
assert(typeof parseCatchUpArgs(["--unknown"]) === "string", "unknown flags are refused");
assert(
  !hasOmissionLine(["```text", `${PI_SPEC_OMISSION_PREFIX} quoted`, ""].join("\n")),
  "an omission-looking line in an unterminated fence is not a disclosure",
);

const rewritten = rewritePiSpecCatchUp(repairable, "issue 1");
const updated = rewritten.body;
const parsed = parsePiSpec(updated);
assert(
  rewritten.rewritten && parsed.ok && !updated.includes(PI_SPEC_OMISSION_PREFIX),
  "the rewrite installs a readable block and removes the old disclosure",
);
assert(
  parsed.ok && parsed.spec.criteria[0]?.text === criterion,
  "the rewrite keeps the criterion whole rather than clipping it",
);
assert(
  updated.startsWith("_automated run_\n\n## Spec (pi-spec v1)") &&
    updated.trimEnd().endsWith("<!-- pi-rukas:provenance v1 run=plan -->"),
  "the rewrite preserves the provenance brackets",
);
{
  const crlf = repairable.replaceAll("\n", "\r\n");
  const crlfDraft = draftBody([criterion]).replaceAll("\n", "\r\n");
  const result = rewritePiSpecCatchUp(crlf, "issue 1");
  assert(
    result.rewritten && result.body.includes(crlfDraft) && result.body.startsWith("_automated run_"),
    "the rewrite preserves existing CRLF prose and its provenance line",
  );
}
const unrepairable = rewritePiSpecCatchUp(overLong, "issue 2");
assert(
  !unrepairable.rewritten && unrepairable.body === overLong,
  "an over-bound criterion is left untouched rather than cut",
);

{
  const text = "keep this original request";
  const original = { text, id: "req-1-1", sha256: originalSha256(text) };
  const body = [
    draftBody([criterion]),
    "",
    renderOriginalBlock(original),
    "",
    `${PI_SPEC_OMISSION_PREFIX} criteria AC1 (490 chars) are over the 400-char bound`,
  ].join("\n");
  const rewrite = rewritePiSpecCatchUp(body, "original");
  const back = parsePiSpec(rewrite.body);
  assert(
    rewrite.rewritten &&
      back.ok &&
      back.spec.original?.id === original.id &&
      back.spec.original.sha256 === original.sha256,
    "the rewrite keeps the original request reference in the new spec",
  );
}

const issues = [
  issue(1, repairable),
  issue(2, overLong),
  issue(3, repairable, "CLOSED"),
  issue(4, draftBody(["no omission here"])),
];
const edits: { number: number; body: string }[] = [];
const forge = {
  issueList: async () => issues.map((row) => ({ ...row, body: "" })),
  issueListAll: async () => issues.map((row) => ({ ...row, body: "" })),
  issueView: async (number: number) => {
    const row = issues.find((candidate) => candidate.number === number);
    if (row === undefined) throw new Error(`missing issue ${number}`);
    return row;
  },
  issueText: async (number: number) => {
    const row = issues.find((candidate) => candidate.number === number);
    if (row === undefined) throw new Error(`missing issue ${number}`);
    return row.body;
  },
  issueEdit: async (number: number, body: string) => {
    edits.push({ number, body });
    const row = issues.find((candidate) => candidate.number === number);
    if (row === undefined) throw new Error(`missing issue ${number}`);
    row.body = body;
    return row;
  },
} as CatchUpForge;

const dry = await runCatchUp(forge, false);
assert(dry.code === 0 && edits.length === 0, "the default report performs no issue edits");
assert(
  dry.lines.some((line) => line.includes("#1") && line.includes("would rewrite")),
  "the report lists the repairable issue",
);
assert(
  dry.lines.some((line) => line.includes("#2") && line.includes("skipped")) &&
    !dry.lines.some((line) => line.includes("#3")),
  "the report skips an unrepairable open issue and ignores closed issues",
);

const written = await runCatchUp(forge, true);
assert(
  written.code === 0 && edits.length === 1 && edits[0]?.number === 1,
  "--write edits only the repairable issue",
);
assert(
  !issues[0]?.body.includes(PI_SPEC_OMISSION_PREFIX) && parsePiSpec(issues[0]?.body ?? "").ok,
  "the written body carries a readable spec",
);
assert(issues[1]?.body === overLong, "an unrepairable ticket remains byte-identical");

{
  const compact = issue(
    6,
    [
      draftBody([criterion]),
      "",
      `${PI_SPEC_OMISSION_PREFIX} old omission`,
      "",
      `_[pi-rukas: the full spec is the issue's first comment, marked \`${overflowMarker()}\`]_`,
    ].join("\n"),
  );
  let overflow = `${overflowMarker()}\n\nthe second criterion remains in the overflow`;
  let descriptionEdits = 0;
  let commentEdits = 0;
  const compactForge = {
    issueList: async () => [{ ...compact, body: "" }],
    issueListAll: async () => [{ ...compact, body: "" }],
    issueView: async () => compact,
    issueText: async () => joinIssueText(compact.body, [overflow]),
    issueComments: async () => [
      {
        id: 61,
        body: overflow,
        url: undefined,
        createdAt: undefined,
        author: compact.author,
      },
    ],
    issueCommentEdit: async (_number: number, id: number, body: string) => {
      if (id !== 61) throw new Error("wrong overflow comment");
      commentEdits++;
      overflow = body;
      return body;
    },
    issueEdit: async (_number: number, body: string) => {
      descriptionEdits++;
      compact.body = body;
      return compact;
    },
  } as CatchUpForge;
  const report = await runCatchUp(compactForge, true);
  const actual = joinIssueText(compact.body, [overflow]);
  assert(
    descriptionEdits === 1 &&
      commentEdits === 1 &&
      report.code === 0 &&
      !actual.includes(PI_SPEC_OMISSION_PREFIX) &&
      parsePiSpec(actual).ok,
    "a compacted ticket updates its overflow comment and description consistently",
  );
}

{
  const rows = Array.from({ length: 101 }, (_, i) => issue(100 + i, repairable));
  const pageForge = {
    issueList: async () => [],
    issueListPage: async (opts?: { state?: string; page: number }) => {
      const page = opts?.page ?? 1;
      return rows.slice((page - 1) * 100, page * 100).map((row) => ({ ...row, body: "" }));
    },
    issueView: async (number: number) => {
      const row = rows.find((candidate) => candidate.number === number);
      if (row === undefined) throw new Error(`missing issue ${number}`);
      return row;
    },
    issueText: async (number: number) => {
      const row = rows.find((candidate) => candidate.number === number);
      if (row === undefined) throw new Error(`missing issue ${number}`);
      return row.body;
    },
    issueEdit: async () => {
      throw new Error("dry run must not edit");
    },
  } as CatchUpForge;
  const report = await runCatchUp(pageForge, false);
  assert(
    report.candidates === 101 && report.lines.some((line) => line.includes("#200")),
    "catch-up advances past a full first page and reports every candidate",
  );
}

{
  const changed = repairable.replace(criterion, "changed criterion");
  let views = 0;
  let staleEdits = 0;
  const staleForge = {
    issueListAll: async () => [{ ...issue(7, repairable), body: "" }],
    issueView: async () => {
      views++;
      return issue(7, views === 1 ? repairable : changed);
    },
    issueText: async () => (views === 1 ? repairable : changed),
    issueEdit: async () => {
      staleEdits++;
      return issue(7, changed);
    },
  } as CatchUpForge;
  await runCatchUp(staleForge, true);
  assert(staleEdits === 0, "a body changed after the full read is not overwritten");
}

{
  let listCalls = 0;
  const noCompleteList = {
    issueList: async () => {
      listCalls++;
      return [issue(8, repairable)];
    },
    issueView: async () => issue(8, repairable),
    issueText: async () => repairable,
    issueEdit: async () => {
      throw new Error("dry run must not edit");
    },
  } as CatchUpForge;
  const report = await runCatchUp(noCompleteList, false);
  assert(
    report.code === 1 &&
      listCalls === 0 &&
      report.lines.some((line) => line.includes("complete issue listing")),
    "an adapter without a complete-list contract is refused rather than paged blindly",
  );
}

{
  const rawIssue = (number: number) => ({
    number,
    title: `issue ${number}`,
    body: "body",
    state: "open",
    html_url: `https://forge.invalid/issues/${number}`,
    user: { login: "author" },
    labels: [],
  });
  const first = Array.from({ length: 100 }, (_, i) =>
    i === 0 ? { ...rawIssue(1), pull_request: {} } : rawIssue(i + 1),
  );
  const second = [rawIssue(101), rawIssue(102)];
  const commands: string[] = [];
  const rows = await listAllIssues(
    "github",
    async (cmd, map) => {
      commands.push(cmd);
      return map(JSON.stringify(commands.length === 1 ? first : second));
    },
    "owner",
    "repo",
    { state: "open" },
  );
  assert(
    rows.length === 101 &&
      rows[0]?.number === 2 &&
      rows.at(-1)?.number === 102 &&
      commands.length === 2 &&
      commands[0]?.includes("page=1") === true &&
      commands[1]?.includes("page=2") === true,
    "the forge adapter follows a full raw page and excludes pull requests",
  );
}

{
  let command = "";
  await listAllIssues(
    "gitlab",
    async (cmd, map) => {
      command = cmd;
      return map("[]");
    },
    "group",
    "repo",
    { state: "open" },
  );
  assert(
    command.includes("/projects/:id/issues") && command.includes("state=opened"),
    "the GitLab REST page maps the normalized open state to opened",
  );
}

process.exit(failed);
