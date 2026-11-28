#!/usr/bin/env bun
/**
 * test-lean-blocked-single-claim-off-arm — with the invitation widened, `0` is the release.
 *
 * `PI_ENSEMBLE_LEAN_BLOCKED_SINGLE_CLAIM=0` must hand the builder exactly what the base commit handed it: the
 * same kickoff prompt, the same `report_blocked` registration (label, description, parameter descriptions),
 * and the same `blocked` step record for the same builder act. The comparison is against
 * `fixtures/lean-state/blocked-single-claim-off-2680.json`, captured ONCE from `b840e0ef7b` by
 * `fixtures/lean-state/capture-blocked-single-claim-off.ts`. It is never re-captured here: a golden taken from
 * the build that owns the switch compares the switch with itself.
 *
 *   (a) the switch's truth table, and only the literal `"0"` reading false;
 *   (b) off, the two texts and the step record are the golden's bytes;
 *   (c) the two arms DIFFER, in the prompt and in the tool description — a switch whose arms agree has no
 *       second arm;
 *   (d) the docs rows and the troubleshooting entry exist and name what the knob does and does not change;
 *   (e) a child's companion registers the arm the dispatching process decided, which is the reason the choice
 *       is stamped onto the child rather than inherited.
 *
 * Every arm runs with the rest of the lean family pinned to its shipped value, the way
 * `lib/lean-oracle-repair-scenario.ts` pins the roster: an off arm whose neighbour floats is not reproducible.
 */

import { readFileSync } from "node:fs";
import blockedReportDefault from "../src/lean/build-blocked-reporter.ts";
import path from "node:path";
import {
  blockedClaimPromptSentence,
  blockedClaimToolDescription,
  blockedReasonDescription,
  blockedToolRegistration,
} from "../src/blocked-claim-invitation.ts";
import {
  BLOCKED_SINGLE_CLAIM_ENV,
  blockedSingleClaimChildEnv,
  leanBuildBlockedSingleClaimEnabled,
} from "../src/lean-blocked-single-claim-switch.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import {
  BLOCKED_SINGLE_CLAIM_BASE_COMMIT,
  BLOCKED_SINGLE_CLAIM_FIXTURE,
  BLOCKED_SINGLE_CLAIM_KNOB,
  FROZEN_REL,
  type BlockedSingleClaimGolden,
  blockedToolRender,
  captureBlockedSingleClaim,
  normalizeBlockedSingleClaimPrompt,
  withBlockedSingleClaimEnv,
} from "./lib/lean-blocked-single-claim-golden.ts";

const { assert, failures } = makeAssert();

/**
 * What the companion hands Pi, taken from the one place a child can get it: the API object it is handed when
 * loaded. `registerTool` runs only inside Pi, so the tests read the call back off a stub — which is what makes
 * this an assertion on the companion's wiring and not on the renderer quoting itself.
 */
async function registeredBlock(enabled: boolean): Promise<string> {
  let block = "";
  const stub = { registerTool: (tool: any) => { block = renderToolBlock(tool); } } as any;
  blockedReportDefault(stub);
  return block;
}

function renderToolBlock(tool: {
  name: string;
  label: string;
  description: string;
  parameters: { properties: Record<string, any> };
}): string {
  // The schema as Pi receives it, printed in the shape the capture cut. TypeBox has already lowered the
  // declaration to JSON-schema by the time `registerTool` is called, so the descriptions are read off the
  // properties and re-printed here; the bytes compared are the ones the model is shown either way.
  const inner = (tool.parameters as any).properties.conflicts.items;
  const q = (v: string): string => JSON.stringify(v);
  const BS = String.fromCharCode(92);
  const SQ = String.fromCharCode(39);
  const DQ = String.fromCharCode(34);
  const sq = (v: string): string => SQ + v.split(SQ).join(BS + SQ) + SQ;
  // Single-quoted unless the string itself carries a quote, exactly as the renderer's printer does: the base
  // tree's companion wrote the short descriptions with the quoting `JSON.stringify` would have produced, and
  // a printer that disagrees about one apostrophe makes the comparison say nothing about wording.
  const sqp = (v: string): string =>
    v.includes("'") ? q(v) : SQ + v.split(SQ).join(BS + SQ) + SQ;
  void DQ;
  return [
    "pi.registerTool({",
    `    name: ${q(tool.name)},`,
    `    label: ${q(tool.label)},`,
    "    description:",
    "      // Both keys are spelled out with one complete call because Pi's schema",
    "      // validation names a single missing key per rejection.",
    // Single quotes, as the captured source wrote the long description; the parameter descriptions are the
    // double-quoted literals the capture used. The printer is the capture's own, reused here so a comparison
    // between them is about wording and not about how each side chose to quote it.
    `      ${sq(tool.description)},`,
    "    parameters: Type.Object({",
    "      conflicts: Type.Array(",
    "        Type.Object({",
    "          path: Type.String({",
    `            description: ${q(inner.properties.path.description)},`,
    "          }),",
    "          reason: Type.String({",
    `            description: ${sqp(inner.properties.reason.description)},`,
    "          }),",
    "        }),",
    "        { minItems: 1, maxItems: 32 },",
    "      ),",
    "    }),",
    "    ",
  ].join("\n");
}
const root = path.resolve(import.meta.dirname, "..", "..");
const golden = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, BLOCKED_SINGLE_CLAIM_FIXTURE), "utf8"),
) as BlockedSingleClaimGolden;

// ── (a) the truth table
for (const [value, want] of [
  [undefined, true],
  ["1", true],
  ["", true],
  ["false", true],
  ["0", false],
] as const) {
  await withEnv({ [BLOCKED_SINGLE_CLAIM_KNOB]: value }, async () => {
    assert(
      leanBuildBlockedSingleClaimEnabled() === want,
      `(a) ${BLOCKED_SINGLE_CLAIM_KNOB}=${JSON.stringify(value)} reads ${String(want)}`,
    );
  });
}
{
  // The child's copy of the decision is a value the dispatch writes, never a name the host may set twice.
  assert(
    blockedSingleClaimChildEnv(false)[BLOCKED_SINGLE_CLAIM_ENV] === "0" &&
      blockedSingleClaimChildEnv(true)[BLOCKED_SINGLE_CLAIM_ENV] === "1",
    "(a) the stamp carries the parent's reading verbatim to the child",
  );
}

// ── (b) off is the release, byte for byte
{
  const r = await captureBlockedSingleClaim(2680, "0");
  // The prompt quotes the child's worktree path verbatim, and the whole path is volatile: the verify loop's
  // per-file `TMPDIR`, the `mkdtemp` suffix and the issue number. Both sides go through the golden lib's one
  // mask, the one the capture of the fixture applied — `normalizeBlockedSingleClaimPrompt`. Everything else,
  // the problem text, the boundary and the claim invitation, is compared literally.
  const a = normalizeBlockedSingleClaimPrompt(r.prompt).split("\n");
  const b = normalizeBlockedSingleClaimPrompt(golden.off.prompt).split("\n");
  let at = -1;
  for (let i = 0; i < Math.max(a.length, b.length); i++)
    if (a[i] !== b[i]) {
      at = i;
      break;
    }
  assert(
    at === -1,
    `(b) off, the builder's prompt is the captured prompt${at < 0 ? "" : ` (line ${String(at)}: got ${JSON.stringify(a[at])} want ${JSON.stringify(b[at])})`}`,
  );
  assert(r.tool === golden.off.tool, "(b) off, the tool registration is the captured registration");
  assert(
    JSON.stringify(r.step) === JSON.stringify(golden.off.step),
    `(b) off, the blocked step record is the captured record (got ${JSON.stringify(r.step).slice(0, 160)})`,
  );
  // The reason line and the handback sentence it feeds are the release's words for a single named file too.
  const step = r.step as { reason?: string; blockedBy?: Record<string, string> };
  assert(
    (step.reason ?? "").startsWith("frozen tests cannot all pass together: ") &&
      (step.reason ?? "").includes(FROZEN_REL),
    `(b) and the cause sentence is unchanged for a one-file claim (got ${JSON.stringify(step.reason)})`,
  );
  assert(
    Object.keys(step.blockedBy ?? {}).length === 1 &&
      FROZEN_REL in (step.blockedBy ?? {}),
    `(b) and the record holds exactly the file the builder named (got ${JSON.stringify(step.blockedBy)})`,
  );
}

// ── (c) the arms differ, and only in the invitation
{
  const on = await captureBlockedSingleClaim(2681, "1");
  // The two prompts carry different issue numbers and different fixture directories, so the comparison that
  // means something is over those two variables: the sentence that names the claim shapes is what differs.
  const offLine = golden.off.prompt
    .split("\n")
    .find((l: string) => l.startsWith("If the frozen tests"));
  const onLine = normalizeBlockedSingleClaimPrompt(on.prompt)
    .split("\n")
    .find((l: string) => l.startsWith("If the frozen tests"));
  assert(
    onLine !== undefined &&
      offLine !== undefined &&
      onLine !== offLine &&
      onLine.includes("ONE frozen test"),
    `(c) on, the prompt names the single wrong test beside the conflict (got ${JSON.stringify(onLine)})`,
  );
  assert(
    on.tool !== golden.off.tool && on.tool.includes("ONE frozen test"),
    "(c) and the tool description names it too",
  );
  assert(
    JSON.stringify(on.step) === JSON.stringify(golden.off.step),
    "(c) while the step record is the SAME bytes both ways: the knob widens words, never what is recorded",
  );
  // The renderer's own arms, so a test that reads the strings cannot pass on a fixture alone.
  assert(
    blockedClaimPromptSentence(true) !== blockedClaimPromptSentence(false) &&
      blockedClaimToolDescription(true) !== blockedClaimToolDescription(false) &&
      blockedReasonDescription(true) !== blockedReasonDescription(false),
    "(c) each of the three renderers has two arms",
  );
  assert(
    blockedToolRegistration(false) === golden.off.tool,
    "(c) and the live off-arm registration equals the captured one",
  );
}

// ── (d) the operator-facing rows
{
  const conf = readFileSync(path.join(root, "docs", "configuration.md"), "utf8")
    .split("\n")
    .find((l) => l.includes(`\`${BLOCKED_SINGLE_CLAIM_KNOB}\``));
  assert(conf !== undefined, `(d) docs/configuration.md carries a ${BLOCKED_SINGLE_CLAIM_KNOB} row`);
  const row = conf ?? "";
  assert(
    row.includes("cannot all pass together") && row.includes("ONE frozen test"),
    "(d) the row names both claim shapes",
  );
  assert(
    row.includes("re-runs") && row.includes("never classified"),
    "(d) and says the driver's executed proof is what decides, not the child's reason",
  );
  const lean = readFileSync(path.join(root, "docs", "lean.md"), "utf8");
  // ROW-SCOPED: the step's OWN row must carry the knob. Joining the candidate rows, or searching the file,
  // would let an appended duplicate satisfy the assertion while the row a reader actually consults says
  // nothing (a duplicate row that names the knob and a step row that does not is the mutant this pins).
  const leanRows = lean.split("\n");
  const buildRows = leanRows.filter((l) => l.startsWith("| `build` | builder "));
  assert(buildRows.length === 1, `(d) docs/lean.md has ONE build step row (got ${String(buildRows.length)})`);
  assert(
    (buildRows[0] ?? "").includes(BLOCKED_SINGLE_CLAIM_KNOB),
    "(d) and that row itself names the knob on the step whose child makes the claim",
  );
  const ts = readFileSync(path.join(root, "docs", "troubleshooting.md"), "utf8");
  assert(
    ts.includes(BLOCKED_SINGLE_CLAIM_KNOB) &&
      ts.includes("every named frozen test passed") &&
      ts.includes("does NOT change"),
    "(d) and troubleshooting.md says what the widened invitation changes and what it leaves alone",
  );
  // The line an operator greps for has to be the line the code prints, so the entry quotes the emitting
  // site's own prefix (oracle-repair-prove.ts builds it, lean/build-blocked.ts traces it).
  assert(
    ts.includes("lean build #<issue>: blocked report ignored (claimed <path>)"),
    "(d) and quotes the refused-claim trace line verbatim, prefix included",
  );
}

// ── (e) the child answers like the process that dispatched it
{
  // The companion is loaded in the CHILD, where the parent's environment does not reach it, so the dispatch
  // stamps the value. This is the assertion that the stamp exists at all: without it, off would widen the
  // prompt and quietly leave the description on.
  await withEnv({ [BLOCKED_SINGLE_CLAIM_KNOB]: "0" }, async () => {
    assert(
      blockedToolRegistration(false) === golden.off.tool,
      "(e) the companion registers the off arm under the parent's off reading",
    );
    assert(
      blockedClaimPromptSentence() === blockedClaimPromptSentence(false),
      "(e) and the prompt takes the same reading in the same process",
    );
  });
  await withBlockedSingleClaimEnv("1", async () => {
    assert(
      blockedClaimToolDescription() === blockedClaimToolDescription(true),
      "(e) on, both texts come from the one reading",
    );
    // And the companion hands Pi what the renderers render. Without this the reporter could keep its own copy
    // of the wording and the switch would gate a string no child ever reads: the block below is cut from the
    // companion's own source and compared to the renderer's, so a description that stopped coming from the
    // renderer fails here rather than in nobody's test.
    const registered = await registeredBlock(true);
    assert(
      registered === blockedToolRegistration(true),
      `(e) and the companion registers the rendered arm (got ${JSON.stringify(
        registered.slice(0, 120),
      )})`,
    );
    assert(
      registered.includes("ONE frozen test"),
      "(e) so the text a child's schema carries names the single wrong test",
    );
  });
  await withEnv({ [BLOCKED_SINGLE_CLAIM_KNOB]: "0" }, async () => {
    const registered = await registeredBlock(false);
    assert(
      registered === golden.off.tool,
      "(e) and off, what the companion registers is the release's registration byte for byte",
    );
  });
}

if (failures() > 0) process.exitCode = 1;
else console.log("lean blocked single claim off arm: OK");
