/**
 * The drafted bodies the default-layout snapshot renders, and the inputs each one
 * is filed with. `test-plan-layout-default.ts` holds every case's filed body to the
 * bytes in `fixtures/plan-layout/default.json`, which were written by the filed-body
 * assembly as it stood BEFORE the layout seam existed: the built-in default layout
 * must reproduce them byte for byte.
 *
 * The cases span what the assembly branches on: a feature, a bug and a real
 * `draftSpec` body that carry the contract block, an epic and a spike that carry
 * none, a criteria-less body, an empty title (the omission line goes above the open
 * points), the pre-contract call shape, and every disclosure section together with
 * image links and the caller's provenance.
 */
import { draftSpec } from "../../src/plan-draft.ts";
import { finalDraftBody } from "../../src/plan-gap-disclosure.ts";
import type { DuplicateRisk } from "../../src/plan-investigate.ts";
import type { PlanProvenance } from "../../src/plan-provenance.ts";
import type { PlanGap } from "../../src/plan-types.ts";
import { draftBody, draftBodyWithDescriptor } from "./plan-pi-spec-fixture.ts";

const PROVENANCE: PlanProvenance = {
  line: "Planned by the layout snapshot",
  marker: { "plan-session": "layout-snapshot" },
};

const RESIDUAL: PlanGap[] = [
  { severity: "HIGH", description: "the boundary is unclear", resolution: "add a criterion" },
];

const OPEN_POINTS: PlanGap[] = [
  { severity: "CRITICAL", description: "who owns the cache", resolution: "the driver owns it" },
];

const RISK: DuplicateRisk = {
  level: "medium",
  rationale: "only the source issue matched",
  downgradedFrom: "high",
  downgradeReason: "every named issue is the source issue",
  excludedIssues: [
    {
      number: 1856,
      state: "OPEN",
      title: "the source issue",
      reason: "the issue this plan is for",
    },
  ],
};

const IMAGES = [
  { file: "shot.png", link: "https://example.invalid/shot.png", mimeType: "image/png", data: "" },
];

const NONE = { risk: undefined, sourceIssue: undefined };

const CRITERIA = ["the planner files the body", "a dry run never files"];

/** A real drafted body: `draftSpec` with operator criteria and no angle findings. */
function draftedBySpec(): string {
  const directives = {
    acceptanceCriteria: CRITERIA,
    pitfalls: [],
    outOfScope: ["the work driver"],
    operatorOutcomes: [],
  };
  return draftSpec("feature", "open a layout seam", [], [], [], [], 0, directives, []).body;
}

/** Each case's name and the body `finalDraftBody` files for it. */
export function layoutCases(): Record<string, string> {
  const feature = draftBodyWithDescriptor(CRITERIA, "open a layout seam");
  return {
    "feature, no provenance": finalDraftBody(feature, [], [], undefined, [], undefined, NONE, {
      type: "feature",
      title: "Plan body: a layout seam",
    }),
    "feature, provenance": finalDraftBody(feature, [], [], undefined, [], PROVENANCE, NONE, {
      type: "feature",
      title: "Plan body: a layout seam",
    }),
    "bug, every disclosure": finalDraftBody(
      draftBody(CRITERIA),
      RESIDUAL,
      OPEN_POINTS,
      "origin could not be read",
      IMAGES,
      PROVENANCE,
      { risk: RISK, sourceIssue: 1856 },
      { type: "bug", title: "Fix the layout seam" },
    ),
    "drafted by draftSpec": finalDraftBody(
      draftedBySpec(),
      [],
      OPEN_POINTS,
      undefined,
      [],
      PROVENANCE,
      NONE,
      { type: "feature", title: "Open a layout seam" },
    ),
    epic: finalDraftBody(draftBody(CRITERIA), [], [], undefined, [], PROVENANCE, NONE, {
      type: "epic",
      title: "Layouts",
    }),
    spike: finalDraftBody(draftBody(CRITERIA), [], [], undefined, [], undefined, NONE, {
      type: "spike",
      title: "Layouts",
    }),
    "no criteria": finalDraftBody(draftBody([]), [], [], undefined, [], PROVENANCE, NONE, {
      type: "feature",
      title: "Layouts",
    }),
    "empty title": finalDraftBody(
      draftBodyWithDescriptor(CRITERIA, ""),
      [],
      OPEN_POINTS,
      undefined,
      [],
      PROVENANCE,
      NONE,
      { type: "feature", title: " " },
    ),
    "no contract input": finalDraftBody(
      draftBody(CRITERIA),
      RESIDUAL,
      [],
      undefined,
      IMAGES,
      PROVENANCE,
      NONE,
    ),
  };
}
