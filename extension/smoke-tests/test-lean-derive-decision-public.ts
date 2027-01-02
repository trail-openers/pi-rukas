#!/usr/bin/env bun
/**
 * lean-derive-publish — the public-hygiene check reads a decision question as the child wrote it, not after
 * `inert` replaced the characters a private term is made of.
 *
 * Every row goes through the real forge adapter (`forgePublishCheck`) with a real denylist file and a public
 * target, on both handoff channels. The term must be in no sink: the comment, `failure`, the host body, or
 * the run's own record. Nor may the refusal's reason hold it, in either spelling: it is one sentence, the
 * same for every row, or a stranger could try out terms against the list.
 */
import { inert } from "../src/lean-derive-inert.ts";
import { WITHHELD } from "../src/lean-public-words.ts";
import { FIXTURE_HOME, askReply, driveDerive } from "./lib/lean-derive-decision-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const ISSUE = "Old rows should go.";

const ROWS: [entry: string, term: string][] = [
  ["alice@corp.example", "alice@corp.example"],
  ["https://intra.corp.example", "https://intra.corp.example"],
  ["www.intra-corp.example", "www.intra-corp.example"],
  ["cust-4b744f7a9b", "cust-4b744f7a9b"],
  ["[FALCON]", "[FALCON]"],
  ["$FALCON_KEY", "$FALCON_KEY"],
  ["AT&T-falcon", "AT&T-falcon"],
  ["falcon!secret", "falcon!secret"],
  ["~falcon", "~falcon"],
  ["GH-4471", "GH-4471"],
  ["regex:falcon\\s*<\\s*eagle", "falcon < eagle"],
  ["", "/home/alice/rows"],
  // This host's own home: the adapter would rewrite it to `~`, the two other sinks would not.
  ["", `${FIXTURE_HOME}/rows`],
  // A term split by a character `inert` removes is whole again in what it posts.
  ["falconbase", "falcon​base"],
];

const reasons = new Set<string>();
for (const [entry, term] of ROWS)
  for (const channel of ["forge", "host"] as const)
    for (const [where, reply, issue] of [
      ["question", askReply([`${term} or not?`, ISSUE]), ISSUE],
      ["quote", askReply(["which?", `${term} is first.`]), `${term} is first.`],
      ["refused line", `DECISION:\n${term}`, ISSUE],
    ] as const) {
      const { run, doc, comments, stderr } = await driveDerive(reply, channel, issue, {
        denylist: `# private\n${entry}`,
      });
      const reason = run.run.steps[0]?.outcome?.reason ?? "";
      // Coverage, not a red-before-fix row: the trace line is a driver-written WITHHELD
      // sentence (the parser pre-inerts what it embeds), so the term never sat on this
      // sink — a reverted seam changes no byte here. stderr joins the aggregate so a
      // future leak onto the log fails with the rest.
      const said = JSON.stringify([run.run, run.run.result, doc, comments, stderr]).toLowerCase();
      const spellings = [term, inert(term)].map((s) => s.toLowerCase());
      assert(
        run.code === 10 && !spellings.some((s) => said.includes(s)),
        `${JSON.stringify(term)} in a ${where}, ${channel}: refused and in no sink (${String(run.code)})`,
      );
      assert(
        reason.includes(WITHHELD) &&
          reasons.add(reason).size === 1 &&
          !/line \d|home-path/.test(said),
        `…and the reason is the one sentence, with no rule in any sink (${[...reasons].join(" | ")})`,
      );
    }

// ── A clean question posts through the same check, and a private repository is not checked.
{
  const ok = await driveDerive(askReply(["Is it @ops or #4?", ISSUE]), "forge", ISSUE, {
    denylist: "falcon",
  });
  assert(
    ok.run.code === 11 && (ok.comments[0] ?? "").includes("- Is it ＠ops or ＃4?"),
    `a clean question is posted by the adapter (${String(ok.run.code)}, ${JSON.stringify(ok.comments)})`,
  );
  const hidden = await driveDerive(askReply(["Is it $falcon?", ISSUE]), "forge", ISSUE, {
    denylist: "$falcon",
    isPrivate: true,
  });
  assert(
    hidden.run.code === 11 && hidden.comments.length === 1,
    `a private target keeps its own terms, as every forge post does (${String(hidden.run.code)})`,
  );
  const host = await driveDerive(askReply(["Is it blue?", ISSUE]), "host", ISSUE, {
    denylist: "falcon",
  });
  assert(
    (host.doc.handoff?.body ?? "").includes("Is it blue?"),
    "a clean question reaches the host body",
  );
}

// ── A self-hosted target keeps the public wording out of the lean sinks, but
// the debug trace carries the host, surface, category and visibility state.
{
  const unknown = await driveDerive(askReply(["falcon or not?", ISSUE]), "forge", ISSUE, {
    denylist: "falcon",
    remoteUrl: "https://gitlab.example/acme/open.git",
    debug: true,
  });
  const trace = unknown.stderr.join("");
  assert(unknown.run.code === 10, "the self-hosted dirty reply is withheld");
  assert(
    (unknown.run.run.steps[0]?.outcome?.reason ?? "").includes(WITHHELD),
    "the lean user-visible wording remains the single withheld sentence",
  );
  assert(trace.includes("gitlab.example"), "the lean trace names the forge host");
  assert(trace.includes("surface=issue comment"), "the lean trace names the publish surface");
  assert(trace.includes("private denylist line"), "the lean trace names the match category");
  assert(trace.includes("visibility=could-not-check"), "the lean trace names the visibility state");
  assert(
    trace.includes("Refused: this publish could not be checked"),
    "the lean trace carries the shared refusal wording",
  );
  assert(trace.includes("acme/open"), "the lean trace names the resolved target");
  assert(!trace.includes("falcon"), "the lean trace does not print the matched term");
}

process.exit(failures());
