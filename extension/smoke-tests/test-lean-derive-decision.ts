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
import { askReply as ask, driveDerive as drive } from "./lib/lean-derive-decision-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { deriveReply } from "./lib/lean-spec-intake-fixtures.ts";

const { assert, failures } = makeAssert();

/** A question of exactly `n` characters, so a clip anywhere on the way out shows. */
const long = (n: number, end: string): string => `${"w ".repeat(n)}`.slice(0, n - end.length) + end;
const Q1 = long(160, "first?");
const Q2 = long(160, "second?");
const Q3 = long(160, "third?");
const S1 = "The export should drop old rows.";
const S2 = "It runs nightly, e.g. at 02:00, and writes one file per tenant.";
const S3 = "Rows a user deleted are handled too.";
const THREE = ask([Q1, S1], [Q2, S2], [Q3, S3]);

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
  ["a DECISION beside a broken spec", `${THREE}\n\`\`\`pi-spec v1\n{nope`, "no parsable"],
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

// ── A spec reply behaves as before: posted once, recorded, and the run goes on. A DECISION beside it is
// dropped, never posted too.
for (const reply of [
  deriveReply(["x returns 1"]),
  `${deriveReply(["x returns 1"])}\n${THREE}`,
  `${THREE}\n${deriveReply(["x returns 1"])}`,
]) {
  const { run, doc, specs, comments } = await drive(reply, "forge");
  assert(!comments.some((c) => c.includes(Q1)), "no question is posted beside a derived spec");
  assert(
    run.run.steps[0]?.outcome?.kind === "ok" &&
      run.run.derivedSpec !== undefined &&
      specs.length === 1 &&
      doc.failure?.kind !== ("needs-decision" as string),
    "a spec reply still derives, records and posts its contract",
  );
}

// ── A derive refusal sized too large for one run reaches the reader's eyes, not just the step log.
// The run records the refusal on the `ready` step, but the operator reads the posted comment (forge)
// or the host's handoff body — so the reason must survive to whatever the reporting step says.
{
  // Eleven criteria is more than the derive budget and maps to size L, which readiness refuses.
  const many = deriveReply(Array.from({ length: 11 }, (_, i) => `criterion ${String(i + 1)} holds`));
  for (const channel of ["forge", "host"] as const) {
    const { run, doc, comments } = await drive(many, channel);
    const stepReason = run.run.steps[0]?.outcome?.reason ?? "";
    assert(
      run.state === "handed-back" &&
        run.code === 10 &&
        run.run.steps[0]?.outcome?.kind === "infra",
      `${channel}: a size-L derive refusal hands back at exit 10 (${run.state}/${String(run.code)})`,
    );
    assert(
      stepReason.includes("size L") && stepReason.includes("split"),
      `${channel}: the step names the size and the split (${stepReason})`,
    );
    // The summary line is what the command and the headless verb print, and the state file's
    // stamped reason is what a resume reads back — both worded by `reasonFor`.
    const stamped = run.run.result?.reason ?? "";
    assert(
      stamped.includes("size L") && stamped.includes("split"),
      `${channel}: the run's stamped reason carries it, not just the step (${stamped})`,
    );
    const body =
      channel === "forge" ? comments.join("\n") : ((doc.handoff?.body ?? "") as string);
    assert(
      body.includes("size L") && body.includes("split"),
      `${channel}: the reader's text carries the refusal, not the generic fallback (${body.slice(0, 120)})`,
    );
    assert(
      !body.includes("the run ended without recording why"),
      `${channel}: and never the generic fallback (${body.slice(0, 120)})`,
    );
  }
}

// ── A size-L refusal whose record quotes hidden issue text leaks it to BOTH sinks on the raw path.
// The reader that carries the ready step's refusal into the comment and the stamped reason must send
// it through the SAME neutralisation the fallback path uses (`inert` in `lean-derive-inert.ts`, the
// one the parser applies to a refused quote in `lean-derive-reply.ts`): a readiness refusal reproduces
// the refused contract's rendered block, and a criterion quoting hidden issue text is the child's
// bytes, not product prose. Both sinks are judged — the posted text AND the stamped reason — and the
// AC1 refusal (`size L … split`) survives to both.
{
  const tok = "@HIDDEN";
  // A block whose criteria quote the issue's hidden comment text. The block's own fence makes it a
  // SPEC reply, so the parser's own neutralisation (which runs only on a DECISION reply) never sees
  // it — the only neutralisation between the raw reason and the reader is the handback reader's.
  const reply = deriveReply([
    `the plan says ${tok}.`,
    ...Array.from({ length: 10 }, (_, i) => `criterion ${String(i + 1)} holds`),
  ]);
  const hiddenIssue = `Old rows go.\n\n<!--\nthe plan says ${tok}.\n-->`;
  for (const channel of ["forge", "host"] as const) {
    const { run, doc, comments } = await drive(reply, channel, hiddenIssue, { denylist: "" });
    assert(
      run.state === "handed-back" &&
        run.code === 10 &&
        run.run.steps[0]?.outcome?.kind === "infra",
      `${channel}: the hidden-text size-L refusal hands back at exit 10 (${run.state}/${String(run.code)})`,
    );
    // SINK 1 — the posted comment (forge) / the host's handoff body.
    const body =
      channel === "forge" ? comments.join("\n") : ((doc.handoff?.body ?? "") as string);
    assert(
      !body.includes(tok),
      `${channel}: the reader's text leaks no hidden token (${body.slice(0, 200)})`,
    );
    assert(
      body.includes("size L") && body.includes("split"),
      `${channel}: the reader's text still carries the AC1 refusal (${body.slice(0, 160)})`,
    );
    // SINK 2 — the stamped reason, what a resume reads back and the summary line prints.
    const stamped = run.run.result?.reason ?? "";
    assert(
      !stamped.includes(tok),
      `${channel}: the stamped reason leaks no hidden token (${stamped.slice(0, 200)})`,
    );
    assert(
      stamped.includes("size L") && stamped.includes("split"),
      `${channel}: the stamped reason still carries the AC1 refusal (${stamped.slice(0, 160)})`,
    );
  }
}

process.exit(failures());
