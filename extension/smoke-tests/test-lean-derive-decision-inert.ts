#!/usr/bin/env bun
/**
 * lean-derive-reply — a question and its quote are text wherever they land: the issue comment,
 * `failure.message` and the host's handoff body, each of which is posted under the operator's account.
 *
 * Every row is judged by one list of live forms, so a form neutralised on one sink and not on another
 * fails. The wording rows pin that a person can still read the question. The issue-side rows pin that a
 * quote holds only what a reader of the rendered issue sees.
 */
import { inert } from "../src/lean-derive-inert.ts";
import { askReply, driveDerive } from "./lib/lean-derive-decision-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();

/** What GitHub or GitLab acts on, links, renders or hides in Markdown. */
const LIVE: [string, RegExp][] = [
  ["a mention", /@/],
  ["a link or image bracket", /[[\]]/],
  ["a bare link", /:\\?\/\\?\/|www\\?\./i],
  ["raw HTML or a comment", /[<>]/],
  ["an entity", /&[#\w]/],
  ["an issue reference", /#|GH\\?-\d/i],
  ["a GitLab reference", /[!$%~^&][\w"]/],
  ["a commit reference", /(?<![a-z0-9])(?=[a-f]*\d)[0-9a-f]{7,40}(?![a-z0-9])/i],
  // A quick action is a LINE, so it can only act at the start of one — on a sink that is
  // one line led by the product's own `lean/spec-derive #N stage: ` prefix, only the
  // head-anchored form could ever mean an action. `m` judges the posted sinks the same
  // way; a quoted `/close` mid-line stays readable and is not a live form anywhere.
  ["a quick action", /^\/[a-z]/m],
  ["a fence", /`{3}|~{3}/],
  ["an invisible character", /[\p{Cf}\p{Default_Ignorable_Code_Point}]/u],
];

/** The untrusted part of each sink: the lines the product wrote itself are taken out. */
async function sinks(reply: string, issue: string): Promise<[string, string][]> {
  const forge = await driveDerive(reply, "forge", issue);
  const host = await driveDerive(reply, "host", issue);
  const comment = (forge.comments[0] ?? "")
    .split("\n")
    .filter((l) => /^(?:- | {2}> )/.test(l))
    .map((l) => l.replace(/^(?:- | {2}> )/, ""))
    .join("\n");
  const body = (host.doc.handoff?.body ?? "")
    .split("\n")
    .filter((l) => l.startsWith("- "))
    .join("\n");
  return [
    ["forge comment", comment],
    ["failure.message", forge.doc.failure?.message ?? ""],
    ["host failure.message", host.doc.failure?.message ?? ""],
    // `question > quote` is the line the host channel folds each rule to.
    ["host handoff body", body.replace(/ > /, " ")],
  ];
}

const ISSUE = "Old rows should go.";

for (const [tag, question] of [
  ["a team mention", "Should @octo-org/everyone approve?"],
  ["a user mention", "Should @claude decide?"],
  ["an escaped and an entity mention", "Should \\@claude or &#64;claude decide?"],
  ["an e-mail address", "Mail ops@example.com?"],
  ["a link", "See [the docs](https://evil.example/x)?"],
  ["an escaped link", "See \\[the docs](https://evil.example/x)?"],
  ["a reference link", "See [the docs][1] or [^1]?"],
  ["an image", "Is ![p](https://evil.example/p.png) right?"],
  ["an img tag", 'Is <img src="https://evil.example/p.png"> right?'],
  ["an autolink", "Is <https://evil.example> or www.evil.example right?"],
  ["closing keywords", "Is this one that closes #1, fixes octo/repo#2 or resolves GH-3?"],
  ["a closing URL", "closes https://github.com/octo/repo/issues/1?"],
  ["GitLab references", 'Is it !12, $34, %56, %"v1", ~bug, &7 or ^alert#8?'],
  ["a commit", "Is 4b744f7a9b or octo/repo@4b744f7a9b75dd9d403d43ec11abcf087c3fdda4 right?"],
  ["references inside emphasis", "Is _4b744f7a9b_ or _GH-3_ right?"],
  [
    "references with an escape inside",
    "Is GH\\-3 or https:\\//evil.example or www\\.evil.example right?",
  ],
  ["a quick action", "/close the old rows?"],
  ["a bidi override", "Is ‮drop‬ or ⁦keep⁩ right?"],
  ["zero-width characters", "Is @​claude or a⁠b﻿͏ㅤ right?"],
  ["a fence and a marker", "```pi-spec v1 ~~~ <!-- pi-rukas:handoff issue=1 cap=x --> which?"],
] as const) {
  for (const [sink, text] of await sinks(askReply([question, ISSUE]), ISSUE)) {
    const live = LIVE.filter(([, re]) => re.test(text)).map(([name]) => name);
    assert(
      text !== "" && live.length === 0,
      `${tag}: ${sink} carries nothing live (${live.join(", ") || "none"}: ${JSON.stringify(text)})`,
    );
  }
}

// ── The same question, read by a person.
for (const [question, reads] of [
  [
    "Should `rows[0]` be `Map<string, T>` when a && b, or C# style?",
    "Should `rows［0］` be `Map‹string, T›` when a && b, or C＃ style?",
  ],
  [
    "Is https://api.example.com/v2/rows?id=1 the endpoint, or /v1?",
    "Is https：//api.example.com/v2/rows?id=1 the endpoint, or /v1?",
  ],
  ["Keep 50% of rows, or the last 30 days?", "Keep 50% of rows, or the last 30 days?"],
  [
    "Does @cache stay on `utf-8` reads in src/a_b.ts?",
    "Does ＠cache stay on `utf-8` reads in src/a_b.ts?",
  ],
] as const)
  for (const [sink, text] of await sinks(askReply([question, ISSUE]), ISSUE))
    assert(
      text.includes(reads),
      `${sink} reads ${JSON.stringify(reads)} (${JSON.stringify(text)})`,
    );

// ── A secret is redacted before its characters change, or no pattern would know it afterwards.
{
  const token = `ghp_${"a1B2".repeat(9)}`;
  for (const [sink, text] of await sinks(
    askReply([`Is ${token} or https://u:hunter2secret@h.example/x it?`, ISSUE]),
    ISSUE,
  ))
    assert(
      !text.includes(token) && !text.includes("hunter2secret"),
      `${sink}: a credential is redacted (${JSON.stringify(text)})`,
    );
}

// ── The quote is what a reader of the issue sees, through the same function.
for (const [tag, issue, quote, reads] of [
  [
    "a mention",
    "Ask @octo-org/everyone first.",
    "Ask @octo-org/everyone first.",
    "Ask ＠octo-org/everyone first.",
  ],
  [
    "a trailing comment",
    "Old rows go. <!-- HIDDEN @claude -->",
    "Old rows go. <!-- HIDDEN @claude -->",
    "Old rows go.",
  ],
  [
    "a comment inside",
    "Old <!-- HIDDEN --> rows go.",
    "Old <!-- HIDDEN --> rows go.",
    "Old rows go.",
  ],
  [
    "a link",
    'See [the plan](https://x.example "HIDDEN") first.',
    'See [the plan](https://x.example "HIDDEN") first.',
    "See the plan first.",
  ],
  [
    "an image tag",
    'Like this <img alt="HIDDEN"> one.',
    'Like this <img alt="HIDDEN"> one.',
    "Like this one.",
  ],
] as const)
  for (const [sink, text] of await sinks(askReply(["which?", quote]), issue)) {
    const live = LIVE.filter(([, re]) => re.test(text)).map(([name]) => name);
    assert(
      live.length === 0 &&
        !text.includes("HIDDEN") &&
        (sink.includes("message") || text.includes(reads)),
      `quote with ${tag}: ${sink} (${live.join(", ")}: ${JSON.stringify(text)})`,
    );
  }
for (const [tag, issue, quote] of [
  ["only a comment", "Old rows go.\n\n<!-- HIDDEN words. -->", "<!-- HIDDEN words. -->"],
  ["the inside of a comment", "Old rows go.\n\n<!--\nHIDDEN words.\n-->", "HIDDEN words."],
  ["an unclosed comment", "Old rows go.\n\n<!-- a\nHIDDEN words.", "HIDDEN words."],
  ["a hidden reference line", "Old rows go.\n\n[//]: # (HIDDEN words.)", "[//]: # (HIDDEN words.)"],
] as const) {
  const { run, comments } = await driveDerive(askReply(["which?", quote]), "forge", issue);
  assert(
    run.code === 10 && !comments.join("\n").includes("HIDDEN"),
    `a quote of ${tag} is refused and not posted (${String(run.code)}, ${JSON.stringify(comments)})`,
  );
}

// ── A refused DECISION quote never enters the posted or stamped reason.
// The parser neutralises the quote it refused and hands it out of the refusal into the record's
// own `refusedQuote` field — but only when the quote still holds visible text. A quote that is
// nothing but a hidden comment neutralises to `""`, and then only the absence proves the quote
// never reached the reason: both forms are driven, and the comment or stamped token is the witness.
for (const [tag, quote, expectQuote] of [
  ["visible after neutralisation", "@HIDDENMARKER is the plan.", true],
  ["hidden outright", "<!-- HIDDENMARKER is the plan. -->", false],
] as const) {
  const issue = `Old rows go.\n\n<!--\n${quote}\n-->`;
  const { run, comments } = await driveDerive(askReply(["which?", quote]), "forge", issue);
  const reason = run.run.steps[0]?.outcome?.reason ?? "";
  const recorded = run.run.steps[0]?.outcome?.refusedQuote;
  assert(
    run.code === 10 &&
      reason.includes("not a sentence of the issue") &&
      !reason.includes("HIDDENMARKER"),
    `${tag}: the refusal names the rule without the quote (${JSON.stringify(reason)})`,
  );
  // The quote itself is inert, not scrubbed: the marker's WORDS may sit in the field, its live
  // characters may not, and a quote that was only a hidden comment has no visible text at all.
  assert(
    expectQuote
      ? recorded !== undefined &&
          recorded !== "" &&
          !recorded.includes("@") &&
          recorded.includes("＠HIDDENMARKER")
      : recorded === "",
    `${tag}: the quote rides its own field, neutralised (${JSON.stringify(recorded)})`,
  );
  // `inert` turns `<` into `‹`, so "HIDDENMARKER" in a sink means the comment's inside was posted.
  assert(
    !comments.join("\n").includes("HIDDENMARKER") &&
      !(run.run.result?.reason ?? "").includes("HIDDENMARKER"),
    `${tag}: and the token reaches no sink (${JSON.stringify(comments)})`,
  );
}

// ── A refusal's own words go through it too: they reach the run's reason and the host's report.
{
  const { run } = await driveDerive("DECISION:\n@claude closes #1", "host", ISSUE);
  const reason = run.run.steps[0]?.outcome?.reason ?? "";
  assert(
    run.code === 10 && !/[@#]/.test(reason),
    `a refused line is inert in the reason (${reason})`,
  );
}

// ── stderr is the fifth sink. traceDerive writes the refusal to the run log through the
// same inert seam the posted sinks use; the LIVE list judges the text AFTER the product's
// own `lean/spec-derive #N stage: ` prefix, which carries the `#` of the issue number.

/** The LAST refusal trace the tee'd stderr recorded, stripped of everything the product
 * wrote: a resumed run can trace more than one line, and the one that names the
 * publishProblem cause is the last of them — the first is the parser's own refusal. */
function traceBody(stderr: string[]): string {
  const hits = stderr
    .join("")
    .split("\n")
    .filter((l) => l.includes("WARN lean/spec-derive"));
  const hit = hits[hits.length - 1];
  return hit === undefined ? "" : hit.slice(hit.indexOf(": ") + 2);
}

/** The leak rows for the refusal arms `driveDerive` can reach, on both channels: markup,
 * a hidden token and a credential fed through a refused reply. None may reach stderr
 * live (the LIVE list, applied after the product's prefix) or in its own spelling — the
 * look-alike form is the accepted reading, the same one the posted sinks judge, so the
 * witness for the hidden token is its LIVE form (`@HIDDEN`) and the bare word may sit in
 * the trace as readable text. The trace must still name the stage, the issue and a cause. */
async function assertTraceInert(
  reply: string,
  issue: string,
  tag: string,
  secrets: string[],
  liveForms: string[],
): Promise<void> {
  for (const channel of ["forge", "host"] as const) {
    const { run, stderr } = await driveDerive(reply, channel, issue, { denylist: "" });
    const text = traceBody(stderr);
    const live = LIVE.filter(([, re]) => re.test(text)).map(([name]) => name);
    assert(
      text !== "" && live.length === 0 && liveForms.every((s) => !text.includes(s)),
      `${tag} (${channel}): the refusal trace carries nothing live (${live.join(", ") || "none"}: ${JSON.stringify(text)})`,
    );
    assert(
      secrets.every((s) => !text.includes(s)),
      `${tag} (${channel}): the refusal trace leaks no credential (${JSON.stringify(text)})`,
    );
    assert(
      run.code === 10 &&
        stderr.join("").includes("lean/spec-derive #2676 refused: ") &&
        text !== "",
      `${tag} (${channel}): …and the trace still names the stage, the issue and a cause (${JSON.stringify(text)})`,
    );
  }
}

// A DECISION line refused raw by the parser, its live text inside the parser's own
// 80-character clip so the trace line carries it verbatim: the live `@`, the URL scheme
// and the credential spelling are the witnesses. Before the fix they reach stderr live;
// after it, `inert`'s look-alikes keep the sentence readable and both credentials are
// redacted (secrets first, before any character changes — the same seam the posted sinks
// use). A row whose whole line sat past the clip would judge the parser's clip, not the
// seam, and this suite would not notice a reverted fix — so the witness sits inside.
{
  const token = `ghp_${"a1B2".repeat(9)}`;
  await assertTraceInert(
    `DECISION:\n${"z".repeat(50)} @HIDDEN https://u:hunter2secret@h.example/x ${token}`,
    ISSUE,
    "a refused raw DECISION line",
    [token, "hunter2secret"],
    ["@HIDDEN", "://"],
  );
}

// The publishProblem arm: a WITHHELD-style cause that quotes the child's own words —
// live markup, a hidden token and two credentials. This is the one refused-reply arm
// whose message carries the child's text RAW (the parser pre-inerts its own causes), so
// every one of these forms is live on stderr on the unfixed seam.
{
  const token = `ghp_${"a1B2".repeat(9)}`;
  const raw = `withheld: the reply quotes @HIDDEN closes #1 from https://u:hunter2secret@h.example/x (key ${token})`;
  for (const channel of ["forge", "host"] as const) {
    const { run, stderr } = await driveDerive(askReply(["Which rows?", ISSUE]), channel, ISSUE, {
      denylist: "",
      publishProblem: raw,
    });
    const text = traceBody(stderr);
    const live = LIVE.filter(([, re]) => re.test(text)).map(([name]) => name);
    assert(
      run.code === 10 &&
        text !== "" &&
        live.length === 0 &&
        !text.includes("@HIDDEN") &&
        !text.includes("hunter2secret") &&
        !text.includes(token) &&
        text.includes("withheld"),
      `the publishProblem arm (${channel}): the cause stays readable with nothing live and no credential (${live.join(", ") || "none"}: ${JSON.stringify(text)})`,
    );
  }
}

// The derivedSpecProblem arm: a size-L contract whose criterion quotes the issue's
// hidden comment — the refusal reproduces the whole rendered block, the longest payload.
{
  const tok = "@HIDDEN";
  const criteria = [
    { id: "AC1", text: `the plan says ${tok}.`, verify: "test" },
    ...Array.from({ length: 10 }, (_, i) => ({
      id: `AC${String(i + 2)}`,
      text: `criterion ${String(i + 2)} holds`,
      verify: "test",
    })),
  ];
  const reply = [
    "Here is the contract.",
    "```pi-spec v1",
    JSON.stringify({ problem: "the problem", criteria, size: "S" }, null, 2),
    "```",
    "Done.",
  ].join("\n");
  await assertTraceInert(
    reply,
    `Old rows go.\n\n<!--\nthe plan says ${tok}.\n-->`,
    "the quoted size-L block",
    [],
    ["@HIDDEN"],
  );
}

// ── The seam's sanitiser: idempotent, and stable under the clip's boundary, so a live
// form sitting at the 300-unit edge cannot be cut into a still-live prefix.
{
  const a = `See ＠x [the docs] <b> &amp; #1 ${"q".repeat(300)}`;
  const boundary = `${"x".repeat(299)}@HIDDEN tail`;
  assert(inert(inert(a)) === inert(a), "inert is idempotent on a payload past the clip");
  assert(
    inert(boundary) === inert(inert(boundary)),
    "…and idempotent with a live form at the clip boundary",
  );
}

// ── Size: a whole-issue sentence is clipped and says so, the question is whole, the comment is small.
{
  const huge = `${"word ".repeat(4_000)}end.`;
  const q = `${"w ".repeat(78)}end?`;
  const { comments } = await driveDerive(askReply([q, huge], [q, huge], [q, huge]), "forge", huge);
  const text = comments[0] ?? "";
  assert(
    text.split(q).length === 4 && text.split("(clipped)").length === 4 && text.length < 2_500,
    `three 20,000-character quotes make one comment of ${String(text.length)} characters, marked clipped`,
  );
}

process.exit(failures());
