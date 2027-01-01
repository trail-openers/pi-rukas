#!/usr/bin/env bun
/** lean/publish: a PR description the public-text check refuses is replaced, and the finished run goes on. */
import { rmSync } from "node:fs";
import type { NormalizedPullRequest } from "../src/forge-types.ts";
import type { Step } from "../src/lean/state.ts";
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

// A refused self-review row is withheld on its own; the other rows stay in the PR.
{
  const privateRow = "HIGH quote 10.0.0.1";
  const publicRow = "HIGH quote public finding";
  const bodies: string[] = [];
  const reviewStep = {
    key: "933:direct:review",
    state: "direct",
    startedAt: 3,
    outcome: {
      kind: "delivered",
      directHead: "c".repeat(40),
      ticketReview: { rounds: 1, complete: true, left: [privateRow, publicRow] },
    },
  } as Step;
  const r = await runPublish({
    issue: 933,
    extraSteps: [reviewStep],
    forgeOver: {
      checkPublicText: async (_label: string, text: string) => {
        if (text.includes("10.0.0.1")) throw new PublicHygieneError("Refused: private IPv4");
        return { text, rewritten: false };
      },
      prCreate: async (_title: string, branch: string, body: string) => {
        bodies.push(body);
        if (body.includes("10.0.0.1")) throw new PublicHygieneError("Refused: private IPv4");
        return fakePr(82, "https://forge.example/pull/82", branch, true) as NormalizedPullRequest;
      },
    },
  });
  const body = bodies[0] ?? "";
  assert(
    r.outcome?.kind === "ok" && bodies.length === 1,
    `an entry-level refusal does not cost the PR (${r.threw?.message ?? String(bodies.length)})`,
  );
  assert(
    !body.includes("10.0.0.1") && body.includes("withheld by the public-text check"),
    "the refused row is replaced by the one withheld sentence",
  );
  assert(body.includes(publicRow), "the row that passed remains in the body");
  assert(
    !/private-ipv4|Refused:|private denylist|line \d/i.test(body),
    "the PR does not identify which public-text rule fired",
  );
}

// The entry check sees the rendered disclosure, so invisible characters cannot hide a refused row.
{
  const privateRow = "HIGH quote 10.\u200b0.0.1";
  const publicRow = "HIGH quote public finding";
  const bodies: string[] = [];
  const reviewStep = {
    key: "934:direct:review",
    state: "direct",
    startedAt: 3,
    outcome: {
      kind: "delivered",
      directHead: "c".repeat(40),
      ticketReview: { rounds: 1, complete: true, left: [privateRow, publicRow] },
    },
  } as Step;
  const r = await runPublish({
    issue: 934,
    extraSteps: [reviewStep],
    forgeOver: {
      checkPublicText: async (_label: string, text: string) => {
        if (text.includes("10.0.0.1")) throw new PublicHygieneError("Refused: private IPv4");
        return { text, rewritten: false };
      },
      prCreate: async (_title: string, branch: string, body: string) => {
        bodies.push(body);
        if (body.includes("10.0.0.1")) throw new PublicHygieneError("Refused: private IPv4");
        return fakePr(83, "https://forge.example/pull/83", branch, true) as NormalizedPullRequest;
      },
    },
  });
  assert(
    r.outcome?.kind === "ok" && bodies.length === 1,
    `a rendered entry refusal is isolated (${r.threw?.message ?? String(bodies.length)})`,
  );
  const body = bodies[0] ?? "";
  assert(
    !body.includes("10.0.0.1") && body.includes(publicRow) && body.includes("withheld by the public-text check"),
    "the rendered refused entry is withheld without losing the passing entry",
  );
}

// The entry probe's returned bytes are the ones the disclosure publishes.
{
  const hostRow = "HIGH quote /host/path";
  const publicRow = "HIGH quote public finding";
  const bodies: string[] = [];
  const reviewStep = {
    key: "935:direct:review",
    state: "direct",
    startedAt: 3,
    outcome: {
      kind: "delivered",
      directHead: "c".repeat(40),
      ticketReview: { rounds: 1, complete: true, left: [hostRow, publicRow] },
    },
  } as Step;
  const r = await runPublish({
    issue: 935,
    extraSteps: [reviewStep],
    forgeOver: {
      checkPublicText: async (_label: string, text: string) => ({
        text: text.replace("/host/path", "~/path"),
        rewritten: true,
      }),
      prCreate: async (_title: string, branch: string, body: string) => {
        bodies.push(body);
        return fakePr(84, "https://forge.example/pull/84", branch, true) as NormalizedPullRequest;
      },
    },
  });
  const body = bodies[0] ?? "";
  assert(
    r.outcome?.kind === "ok" && body.includes("~/path") && !body.includes("/host/path"),
    `the disclosure publishes the text the entry probe checked (${r.threw?.message ?? body})`,
  );
  assert(body.includes(publicRow), "a passing row remains after another row is normalised");
}

for (const dir of ROOTS) rmSync(dir, { recursive: true, force: true });
process.exit(failures() === 0 ? 0 : 1);
