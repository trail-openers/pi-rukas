#!/usr/bin/env bun
/**
 * test-lean-direct-parts-plant — the breaks of the issue's parts come from a child of their own, sent
 * after the proof review with a short, fresh brief (`lean-direct-parts-plant.ts`).
 *
 * One direct-only review of a two criterion issue, with a judge wired and the land switch on:
 *
 *  - (REVIEW BRIEF) the proof reviewer's brief holds no PLANT instructions;
 *  - (PLANT BRIEF) one more child is sent after it, in the same scratch tree, with the issue's
 *    criteria verbatim, the run's diff and the PLANT form, and its cost row is billed apart;
 *  - (FLOW) its breaks reach the judge as before, and the judge's rows ride the review's outcome;
 *  - (REVIEWER LINES) PLANT lines in the proof reviewer's own reply are not read as breaks;
 *  - (FAILED) a plant child that fails leaves every criterion not judged, with why, and the judge is
 *    given no break: no part is ever unseen because nobody broke it;
 *  - (COVERED) a child that says the tests cover every part and breaks none still leaves a row per
 *    part it named, "no break written for this part"; (UNNAMED) one that names none leaves a row per
 *    criterion; (CAP) a named part past the sixth break is "past the cap".
 */
import { unbrokenParts } from "../src/lean-direct-parts-plant.ts";
import type { PartRow } from "../src/lean-direct-parts-record.ts";
import type { PartPlant } from "../src/lean-direct-parts.ts";
import { defaultConfig } from "../src/lean/config.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { gated, issue } from "./lib/lean-direct-certificate-run-rig.ts";
import { direct } from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { type DispatchSpec, cleanupRoots, git, result } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();

const AC1 = "Each name's addresses are kept in the resolver's order";
const AC2 = "An empty answer from the resolver is reported as no address, not as an error";
const BODY = issue([
  { id: "AC1", text: AC1, verify: "test" },
  { id: "AC2", text: AC2, verify: "test" },
]);
const LIB =
  "pub fn resolve(v: &mut Vec<u32>) -> Vec<u32> {\n    if v.is_empty() { return vec![]; }\n    v.sort();\n    v.clone()\n}\n";
const probe = (w: string) => `#[cfg(test)]\nmod probe_${w} {\n    #[test]\n    fn t() {}\n}\n`;
const FILES: Record<string, string> = {
  "plants/order.json": JSON.stringify({
    criterion: "AC1",
    file: "src/lib.rs",
    old: "v.sort();",
    new: "v.reverse();",
    probe_file: "src/lib.rs",
    probe: "plants/order.rs",
  }),
  "plants/order.rs": probe("order"),
};
const PLANTS = ["PLANT: AC1 | a list not already in the resolver's order | plants/order.json"];
const isPlanter = (s: DispatchSpec): boolean => s.prompt.includes("## Test the tests");

async function review(o: { planter: "ok" | "fail"; reviewerPlants?: true; reply?: string }) {
  const prompts: string[] = [];
  const cwds: string[] = [];
  let judged: PartPlant[] | undefined;
  const r = await direct(
    async (spec) => {
      prompts.push(spec.prompt);
      cwds.push(spec.cwd as string);
      if (!isPlanter(spec))
        return result({
          role: "developer",
          text: [...(o.reviewerPlants ? PLANTS : []), "REVIEW: DONE"].join("\n"),
        });
      if (o.planter === "fail")
        return result({ role: "developer", ok: false, killCause: "inactivity", text: "" });
      for (const [name, body] of Object.entries(FILES)) put(spec.cwd as string, name, body);
      const text = o.reply ?? [...PLANTS, "REVIEW: DONE"].join("\n");
      return result({ role: "developer", text });
    },
    {
      fetchIssueBody: async () => BODY,
      loadConfig: async () => ({ ...defaultConfig(), autoMerge: true }),
      readyPr: async () => undefined,
      commentPr: async () => undefined,
      readComments: async () => [],
      judgeParts: async (plants): Promise<PartRow[]> => {
        judged = [...plants];
        return plants.map((p) => ({ ...p.row, class: "held", why: "held by tests::kept" }));
      },
    },
    (root) => {
      put(root, "src/lib.rs", LIB);
      git(root, "add", "-A");
      git(root, "commit", "-q", "-m", "feat: a resolver");
      git(root, "push", "-q", "origin", "main");
    },
    (ctx) => {
      gated({ legSeconds: { unit: 600 } })(ctx);
      const published = ctx.steps.findLast((s) => s.state === "publish")?.outcome;
      if (published !== undefined) published.prUrl = "https://github.com/o/r/pull/42";
    },
    { PI_ENSEMBLE_LEAN_DIRECT_LAND: "1" },
  );
  return { r, prompts, cwds, judged };
}

// (REVIEW BRIEF) (PLANT BRIEF) (FLOW)
{
  const { r, prompts, cwds, judged } = await review({ planter: "ok" });
  const reviewer = prompts.find((p) => p.includes("You are the one reviewer"));
  const planter = prompts.filter((p) => p.includes("## Test the tests"));
  assert(
    reviewer !== undefined && !reviewer.includes("PLANT") && !reviewer.includes("Test the tests"),
    `(REVIEW BRIEF) the proof reviewer's brief holds no PLANT instructions (${prompts.length} briefs)`,
  );
  const at = prompts.findIndex((p) => p.includes("## Test the tests"));
  assert(
    planter.length === 1 &&
      at > prompts.indexOf(reviewer ?? "") &&
      cwds[at] === cwds[prompts.indexOf(reviewer ?? "")] &&
      (planter[0] ?? "").includes(AC1) &&
      (planter[0] ?? "").includes(AC2) &&
      (planter[0] ?? "").includes("PLANT: <criterion id> |") &&
      (planter[0] ?? "").includes("+export const add = (a: number, b: number) => a - b;") &&
      !(planter[0] ?? "").includes("FINDING:"),
    `(PLANT BRIEF) one plant child after the review, in its tree, with the criteria verbatim, the diff and the PLANT form (${planter[0]?.slice(0, 400)})`,
  );
  const parts = r.outcome?.directParts ?? [];
  assert(
    judged?.length === 1 &&
      judged[0]?.old === "v.sort();" &&
      parts.length === 2 &&
      parts[1]?.why === "no part of this criterion was named or broken" &&
      parts[0]?.class === "held" &&
      parts[0]?.part === "a list not already in the resolver's order",
    `(FLOW) the plant child's break reaches the judge, and its row the outcome (${JSON.stringify(parts)}; ${r.outcome?.reason ?? r.threw?.message})`,
  );
  const usage = JSON.stringify(r.outcome ?? {});
  assert(
    usage.includes("proof-planter"),
    "(PLANT BRIEF) the plant child's cost row is billed apart",
  );
}

// (REVIEWER LINES)
{
  const { r, judged } = await review({ planter: "fail", reviewerPlants: true });
  assert(
    (judged ?? []).length === 0 &&
      (r.outcome?.directParts ?? []).every((p) => p.class === "not-judged"),
    `(REVIEWER LINES) PLANT lines of the proof reviewer's own reply are not read (${JSON.stringify(r.outcome?.directParts)})`,
  );
}

// (FAILED)
{
  const { r, judged } = await review({ planter: "fail" });
  const parts = r.outcome?.directParts ?? [];
  assert(
    r.outcome?.kind === "done" &&
      judged === undefined &&
      parts.length === 2 &&
      parts.map((p) => p.criterion).join() === "AC1,AC2" &&
      parts.every(
        (p) =>
          p.class === "not-judged" &&
          p.why.startsWith("no part was broken: ") &&
          p.why.includes("inactivity"),
      ),
    `(FAILED) a failed plant child leaves every criterion not judged, never unseen (${JSON.stringify(parts)}; ${r.outcome?.reason ?? r.threw?.message})`,
  );
}

// (COVERED) (UNNAMED)
{
  const covered = await review({
    planter: "ok",
    reply: [
      "The tests already cover every part, so no break is needed.",
      "PART: AC1 | a list not already in the resolver's order",
      "PART: AC2 | an empty answer",
      "REVIEW: DONE",
    ].join("\n"),
  });
  const rows = covered.r.outcome?.directParts ?? [];
  assert(
    rows.map((r) => `${r.criterion}|${r.part}|${r.class}|${r.why}`).join("\n") ===
      [
        "AC1|a list not already in the resolver's order|not-judged|no break written for this part",
        "AC2|an empty answer|not-judged|no break written for this part",
      ].join("\n"),
    `(COVERED) a child that says the tests cover everything still leaves a row per part it named (${JSON.stringify(rows)})`,
  );
  const unnamed = await review({
    planter: "ok",
    reply: "The tests cover everything.\nREVIEW: DONE",
  });
  const none = unnamed.r.outcome?.directParts ?? [];
  assert(
    none.length === 2 &&
      none.every((r) => r.why === "no part of this criterion was named or broken"),
    `(UNNAMED) with no part named and none broken, each criterion is a row of its own (${JSON.stringify(none)})`,
  );
  const half = await review({
    planter: "ok",
    reply: [
      "PART: AC1 | a list not already in the resolver's order",
      "PART: AC1 | a name with two addresses",
      ...PLANTS,
      "REVIEW: DONE",
    ].join("\n"),
  });
  const mixed = (half.r.outcome?.directParts ?? []).map((r) => `${r.criterion}|${r.part}|${r.why}`);
  assert(
    JSON.stringify(mixed) ===
      JSON.stringify([
        "AC1|a list not already in the resolver's order|held by tests::kept",
        "AC1|a name with two addresses|no break written for this part",
        "AC2||no part of this criterion was named or broken",
      ]),
    `(COVERED) a broken part is judged, a named one with no break and an unnamed criterion are rows (${JSON.stringify(mixed)})`,
  );
}

// (CAP)
{
  const named = Array.from({ length: 7 }, (_, i) => ({
    criterion: "AC1",
    part: `part ${String(i)}`,
  }));
  const plants = named.slice(0, 6).map((n) => `PLANT: AC1 | ${n.part} | p${n.part.slice(5)}.json`);
  const rows = unbrokenParts([{ id: "AC1", text: AC1, verify: "test" }] as never, named, plants);
  assert(
    rows.length === 1 && rows[0]?.part === "part 6" && rows[0]?.why === "past the cap",
    `(CAP) a named part past the sixth break is not judged: past the cap (${JSON.stringify(rows)})`,
  );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-parts-plant");
