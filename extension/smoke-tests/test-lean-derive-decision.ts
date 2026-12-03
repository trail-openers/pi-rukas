#!/usr/bin/env bun
/**
 * lean/spec-derive — the child's second reply, `DECISION:`: the issue leaves something open whose answer
 * changes what is built, so the run ends not-ready with the questions instead of building a guess.
 *
 * Driven through `runLean` with the production `ready` and `decline` handlers on both handoff channels, so
 * what is judged is what a person reads (the issue comment, the host's handoff body) and what a host reads
 * (`failure.kind`). The refused shapes must end as any unusable reply does: an infra handback at exit 10,
 * no question on the issue. No model is called.
 */
import { leanIssueResult } from "../src/headless/work-lean-result.ts";
import { type ReadyDeps, phase1Handlers } from "../src/lean/command.ts";
import type { LeanHandlers } from "../src/lean/engine.ts";
import { runLean } from "../src/lean/engine.ts";
import { setLeanCommentPoster } from "../src/lean/io.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { deriveReply, tempGitRepo, worktreeCommit } from "./lib/lean-spec-intake-fixtures.ts";

const { assert, failures } = makeAssert();

const BODY = [
  "# Export",
  "",
  "The export should drop old rows. It runs nightly, e.g. at 02:00, and",
  "writes one file per tenant.",
  "",
  "- Rows a user deleted are handled too.",
  "- Keep the header",
].join("\n");

/** A question of exactly `n` characters, so a clip anywhere on the way out shows. */
const long = (n: number, end: string): string => `${"w ".repeat(n)}`.slice(0, n - end.length) + end;
const Q1 = long(160, "first?");
const Q2 = long(160, "second?");
const Q3 = long(160, "third?");
const ask = (...pairs: [string, string][]): string =>
  ["DECISION:", ...pairs.flatMap(([q, s]) => [`Q: ${q}`, `> ${s}`])].join("\n");
const S1 = "The export should drop old rows.";
const S2 = "It runs nightly, e.g. at 02:00, and writes one file per tenant.";
const S3 = "Rows a user deleted are handled too.";
const THREE = ask([Q1, S1], [Q2, S2], [Q3, S3]);

async function drive(reply: string, channel: "forge" | "host") {
  const { dir, cleanup } = tempGitRepo("derive-decision");
  const base = worktreeCommit(dir, { ".pi/work.json": JSON.stringify({ version: 1 }) });
  const comments: string[] = [];
  const specs: unknown[] = [];
  const undo = setLeanCommentPoster(async (_issue, text) => {
    comments.push(text);
  });
  try {
    const deps: Partial<ReadyDeps> = {
      mainlineWhy: async () => undefined,
      fetchBody: async () => BODY,
      issueTitle: async () => "Export",
      loadConfig: async () => ({
        version: 1,
        autoMerge: false,
        verify: { test: "pytest {file}" },
        budgets: {},
      }),
      dispatch: async () => ({
        role: "explore",
        ok: true,
        text: reply,
        toolUses: [],
        ms: 1,
        exitCode: 0,
      }),
      post: async (...args) => {
        specs.push(args);
      },
    };
    const handlers: LeanHandlers = { ...phase1Handlers(dir, 2676, {}, deps) };
    // A run that got past `ready` is judged by its state; nothing later belongs to this suite.
    handlers.specify = async () => ({ kind: "no-red-test", failedRules: ["out of scope"] });
    let driven: Awaited<ReturnType<typeof runLean>> | undefined;
    await withEnv(
      {
        PI_ENSEMBLE_HANDOFF_CHANNEL: channel,
        PI_ENSEMBLE_FORGE: "none",
        PI_ENSEMBLE_LEAN_SPEC_INTAKE: "derive",
      },
      async () => {
        driven = await runLean({
          repoRoot: dir,
          issue: 2676,
          handlers,
          seed: { version: "test", baseSha: base },
        });
      },
    );
    if (driven === undefined) throw new Error("no run");
    return { run: driven, doc: leanIssueResult(driven.run, driven.code), comments, specs };
  } finally {
    undo();
    cleanup();
  }
}

// ── A DECISION reply: exit 11, the typed kind, every question whole on each channel, no spec posted.
for (const channel of ["forge", "host"] as const) {
  const { run, doc, comments, specs } = await drive(THREE, channel);
  assert(
    run.state === "not-ready" && run.code === 11 && doc.status === "aborted",
    `${channel}: a DECISION reply ends not-ready at exit 11 (${run.state}/${String(run.code)})`,
  );
  assert(
    doc.failure?.kind === ("needs-decision" as string),
    `${channel}: the result carries failure.kind "needs-decision" (${JSON.stringify(doc.failure)})`,
  );
  const body = channel === "host" ? (doc.handoff?.body ?? "") : comments.join("\n");
  for (const [i, q] of [Q1, Q2, Q3].entries()) {
    assert(body.includes(q), `${channel}: question ${String(i + 1)} is whole in the report`);
    assert(
      (doc.failure?.message ?? "").includes(q),
      `${channel}: question ${String(i + 1)} is whole in failure.message`,
    );
  }
  assert(
    comments.length === (channel === "host" ? 0 : 1),
    `${channel}: ${channel === "host" ? "no comment" : "one comment"} (${String(comments.length)})`,
  );
  assert(
    specs.length === 0 && !body.includes("```pi-spec v1") && run.run.derivedSpec === undefined,
    `${channel}: no derived spec is posted or recorded beside the questions`,
  );
  assert(
    run.run.steps[0]?.outcome?.failedRules?.length === 3 &&
      run.run.steps[0]?.outcome?.dispatches?.length === 1,
    `${channel}: one rule per question, and the child's cost row is on the step`,
  );
  if (channel === "forge") {
    assert([S1, S2, S3].every((s) => body.includes(s)), "forge: each question quotes its sentence");
    assert(
      body.includes("issue body") && !body.includes("Fix the `pi-spec v1` block"),
      "forge: the comment says where to answer, not to fix a block the issue never had",
    );
  }
}

// ── Text a model wrote cannot open a fence or spoof the handoff marker in the comment.
{
  const { comments } = await drive(
    ask(["```pi-spec v1 <!-- pi-rukas:handoff issue=1 cap=x --> which?", S1]),
    "forge",
  );
  assert(
    comments.length === 1 && !/```|<!--/.test(comments[0] ?? ""),
    `a question is text in the comment (${JSON.stringify(comments)})`,
  );
}

// ── A list item, a line with no full stop and a sentence with "e.g." are each a sentence to quote.
{
  const { run } = await drive(ask(["a?", "- Keep the header"], ["b?", `"${S2}"`]), "host");
  assert(run.code === 11, `the issue's own layout does not refuse a true quote (${run.run.steps[0]?.outcome?.reason})`);
}

// ── Every unusable DECISION reply is an infra handback at 10: no question reaches the issue as a refusal.
const four = ask(["a?", S1], ["b?", S1], ["c?", S1], ["d?", S1]);
for (const [tag, reply, why] of [
  ["a quote the issue does not hold", ask(["which rows?", "Old rows go away."]), "not a sentence"],
  ["a quote that is part of a sentence", ask(["which?", "drop old rows"]), "not a sentence"],
  ["half of a wrapped sentence", ask(["which?", "writes one file per tenant."]), "not a sentence"],
  ["two sentences as one quote", ask(["which?", `${S1} ${S2}`]), "not a sentence"],
  ["a quoted heading", ask(["which?", "# Export"]), "not a sentence"],
  ["an empty quote", ask(["which?", ""]), "not a sentence"],
  ["no quote", "DECISION:\nQ: which?", "quote"],
  ["four questions", four, "more than 3"],
  ["no question", "DECISION:\n", "no question"],
  ["an empty question", ask(["", S1]), "empty question"],
  ["a question past the bound", ask([long(161, "?"), S1]), "longer than 160"],
  ["a question, then prose", `${THREE}\nHope this helps.`, "unexpected line"],
  ["both shapes, spec first", `${deriveReply(["x returns 1"])}\n${THREE}`, "both"],
  ["both shapes, DECISION first", `${THREE}\n${deriveReply(["x returns 1"])}`, "both"],
  ["a DECISION beside a broken spec", `${THREE}\n\`\`\`pi-spec v1\n{nope`, "both"],
] as const) {
  const { run, doc, comments, specs } = await drive(reply, "forge");
  const reason = run.run.steps[0]?.outcome?.reason ?? "";
  assert(
    run.state === "handed-back" &&
      run.code === 10 &&
      run.run.steps[0]?.outcome?.kind === "infra" &&
      doc.failure?.kind !== ("needs-decision" as string),
    `${tag}: refused as an infra handback (${run.state}/${String(run.code)})`,
  );
  assert(reason.includes(why), `${tag}: …naming ${JSON.stringify(why)} (${reason})`);
  assert(
    specs.length === 0 && !comments.some((c) => c.includes("is not ready to build from")),
    `${tag}: …and neither a spec nor a not-ready comment is posted`,
  );
}

// ── A spec reply behaves as before: posted once, recorded, and the run goes on.
{
  const { run, doc, specs } = await drive(deriveReply(["x returns 1"]), "forge");
  assert(
    run.run.steps[0]?.outcome?.kind === "ok" &&
      run.run.derivedSpec !== undefined &&
      specs.length === 1 &&
      doc.failure?.kind !== ("needs-decision" as string),
    "a spec reply still derives, records and posts its contract",
  );
}

process.exit(failures());
