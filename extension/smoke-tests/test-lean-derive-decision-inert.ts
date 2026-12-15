#!/usr/bin/env bun
/**
 * lean-derive-reply — a question and its quote are text wherever they land: the issue comment,
 * `failure.message` and the host's handoff body, each of which is posted under the operator's account.
 *
 * Every row is judged by one list of live forms, so a form neutralised on one sink and not on another
 * fails. The wording rows pin that a person can still read the question. The issue-side rows pin that a
 * quote holds only what a reader of the rendered issue sees.
 */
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
  ["a quick action", /^\/[a-z]/im],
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
  ["references with an escape inside", "Is GH\\-3 or https:\\//evil.example or www\\.evil.example right?"],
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
  ["Does @cache stay on `utf-8` reads in src/a_b.ts?", "Does ＠cache stay on `utf-8` reads in src/a_b.ts?"],
] as const)
  for (const [sink, text] of await sinks(askReply([question, ISSUE]), ISSUE))
    assert(text.includes(reads), `${sink} reads ${JSON.stringify(reads)} (${JSON.stringify(text)})`);

// ── A secret is redacted before its characters change, or no pattern would know it afterwards.
{
  const token = `ghp_${"a1B2".repeat(9)}`;
  for (const [sink, text] of await sinks(askReply([`Is ${token} or https://u:hunter2secret@h.example/x it?`, ISSUE]), ISSUE))
    assert(
      !text.includes(token) && !text.includes("hunter2secret"),
      `${sink}: a credential is redacted (${JSON.stringify(text)})`,
    );
}

// ── The quote is what a reader of the issue sees, through the same function.
for (const [tag, issue, quote, reads] of [
  ["a mention", "Ask @octo-org/everyone first.", "Ask @octo-org/everyone first.", "Ask ＠octo-org/everyone first."],
  ["a trailing comment", "Old rows go. <!-- HIDDEN @claude -->", "Old rows go. <!-- HIDDEN @claude -->", "Old rows go."],
  ["a comment inside", "Old <!-- HIDDEN --> rows go.", "Old <!-- HIDDEN --> rows go.", "Old rows go."],
  ["a link", 'See [the plan](https://x.example "HIDDEN") first.', 'See [the plan](https://x.example "HIDDEN") first.', "See the plan first."],
  ["an image tag", 'Like this <img alt="HIDDEN"> one.', 'Like this <img alt="HIDDEN"> one.', "Like this one."],
] as const)
  for (const [sink, text] of await sinks(askReply(["which?", quote]), issue)) {
    const live = LIVE.filter(([, re]) => re.test(text)).map(([name]) => name);
    assert(
      live.length === 0 && !text.includes("HIDDEN") && (sink.includes("message") || text.includes(reads)),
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
  assert(run.code === 10 && !/[@#]/.test(reason), `a refused line is inert in the reason (${reason})`);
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
