#!/usr/bin/env bun
/** lean/publish: a PR description the public-text check refuses is replaced, and the finished run goes on. */
import { rmSync } from "node:fs";
import type { NormalizedPullRequest } from "../src/forge-types.ts";
import { type PublishBodyInput, publishBody, withheldInput } from "../src/lean/publish-body.ts";
import { PublicHygieneError } from "../src/public-hygiene-config.ts";
import { ROOTS, runPublish } from "./lib/lean-publish-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { fakePr } from "./lib/lean-publish-forge.ts";

const { assert, failures } = makeAssert();
const WORD = "example-private-host";
const WITHHELD = "withheld by the public-text check";

{
  const input: PublishBodyInput = {
    issue: 7,
    spec: {
      problem: WORD,
      size: "S",
      criteria: [{ id: "AC1", text: `reach ${WORD}`, verify: "command", command: `ping ${WORD}` }],
    },
    commandNotRunnable: { AC1: `no ${WORD}` },
    ready: [`ready: no, ${WORD}`],
    ticketReview: { rounds: 1, complete: true, left: [`HIGH ${WORD}`], why: `cut at ${WORD}` },
    takenBack: { total: 1, paths: [`docs/${WORD}.md`] },
    draft: true,
    version: "1",
    models: {},
    baseSha: "a".repeat(40),
    head: "b".repeat(40),
  };
  const own = publishBody(input);
  const withheld = publishBody(withheldInput(input));
  assert(own.split(WORD).length === 7, `each part shows its own words (${own})`);
  assert(!withheld.includes(WORD), `none of them is in the replaced description (${withheld})`);
  assert(
    withheld.includes("Closes #7") && withheld.includes("| AC1 |") && withheld.includes(WITHHELD),
    "it still closes the issue, names the criteria and says that words were withheld",
  );
}

for (const refusals of [1, 2]) {
  const issue = 930 + refusals;
  const bodies: string[] = [];
  const r = await runPublish({
    issue,
    forgeOver: {
      prCreate: async (_title: string, branch: string, body: string) => {
        bodies.push(body);
        if (bodies.length <= refusals) throw new PublicHygieneError("Refused: private text");
        return fakePr(81, "https://forge.example/pull/81", branch, true) as NormalizedPullRequest;
      },
    },
  });
  assert(
    bodies.length === 2 && !bodies[0]?.includes(WITHHELD) && bodies[1]?.includes(WITHHELD) === true,
    `a refused description is replaced once (${String(bodies.length)} creates)`,
  );
  assert(
    refusals === 1 ? r.outcome?.kind === "ok" : r.threw?.message.includes("Refused") === true,
    `${refusals === 1 ? "the run goes on" : "a second refusal hands back"} (${r.threw?.message})`,
  );
}

for (const dir of ROOTS) rmSync(dir, { recursive: true, force: true });
process.exit(failures() === 0 ? 0 : 1);
