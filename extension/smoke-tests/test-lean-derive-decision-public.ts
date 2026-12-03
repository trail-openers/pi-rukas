#!/usr/bin/env bun
/**
 * lean-derive-publish — the public-hygiene check reads a decision question as the child wrote it, not after
 * `inert` replaced the characters a private term is made of.
 *
 * Every row goes through the real forge adapter (`forgePublishCheck`) with a real denylist file and a public
 * target, on both handoff channels. The term must be in no sink: the comment, `failure`, the host body, or
 * the run's own record. Nor may the refusal's reason hold it, in either spelling.
 */
import { inert } from "../src/lean-derive-inert.ts";
import { FIXTURE_HOME, askReply, driveDerive } from "./lib/lean-derive-decision-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const ISSUE = "Old rows should go.";

const ROWS: [entry: string, term: string, rule: string][] = [
  ["alice@corp.example", "alice@corp.example", "denylist line 2"],
  ["https://intra.corp.example", "https://intra.corp.example", "denylist line 2"],
  ["www.intra-corp.example", "www.intra-corp.example", "denylist line 2"],
  ["cust-4b744f7a9b", "cust-4b744f7a9b", "denylist line 2"],
  ["[FALCON]", "[FALCON]", "denylist line 2"],
  ["$FALCON_KEY", "$FALCON_KEY", "denylist line 2"],
  ["AT&T-falcon", "AT&T-falcon", "denylist line 2"],
  ["falcon!secret", "falcon!secret", "denylist line 2"],
  ["~falcon", "~falcon", "denylist line 2"],
  ["GH-4471", "GH-4471", "denylist line 2"],
  ["regex:falcon\\s*<\\s*eagle", "falcon < eagle", "denylist line 2"],
  ["", "/home/alice/rows", "home-path"],
  // This host's own home: the adapter would rewrite it to `~`, the two other sinks would not.
  ["", `${FIXTURE_HOME}/rows`, "path of this host (home-path)"],
  // A term split by a character `inert` removes is whole again in what it posts.
  ["falconbase", "falcon​base", "denylist line 2"],
];

for (const [entry, term, rule] of ROWS)
  for (const channel of ["forge", "host"] as const)
    for (const [where, reply, issue] of [
      ["question", askReply([`${term} or not?`, ISSUE]), ISSUE],
      ["quote", askReply(["which?", `${term} is first.`]), `${term} is first.`],
      ["refused line", `DECISION:\n${term}`, ISSUE],
    ] as const) {
      const { run, doc, comments } = await driveDerive(reply, channel, issue, {
        denylist: `# private\n${entry}`,
      });
      const reason = run.run.steps[0]?.outcome?.reason ?? "";
      const said = JSON.stringify([run.run, run.run.result, doc, comments]).toLowerCase();
      const spellings = [term, inert(term)].map((s) => s.toLowerCase());
      assert(
        run.code === 10 && !spellings.some((s) => said.includes(s)),
        `${JSON.stringify(term)} in a ${where}, ${channel}: refused and in no sink (${String(run.code)})`,
      );
      assert(
        reason.includes(rule) && !spellings.some((s) => reason.toLowerCase().includes(s)),
        `…and the reason names the rule, not the term (${reason})`,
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

process.exit(failures());
