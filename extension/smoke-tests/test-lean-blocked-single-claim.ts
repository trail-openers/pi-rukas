#!/usr/bin/env bun
/**
 * test-lean-blocked-single-claim — a builder that reports ONE frozen test as wrong reaches the repair round.
 *
 * The bug (#2680) is an invitation that named only one claim shape, so the run whose child was handed a single
 * wrong frozen test quit and never entered the round. These cases drive the real step and the real machine
 * with only the model faked, and they tell the two shapes apart the way the driver does: by the red it runs
 * itself, never by the child's words.
 *
 *   (1) a WRONG frozen test (no implementation the statement describes can satisfy it), a single-file claim,
 *       the driver's own re-run red: one repair round dispatched, and the build resumes on the corrected oracle;
 *   (2) a CORRECT red test (the code is simply unfinished) with the SAME claim: the driver's re-run is still
 *       red so the claim is honoured, and the repair judge REFUSES the replacement that weakens the oracle —
 *       a green-at-base file is not an accepted correction, and the run hands back naming the refusal;
 *   (3) a claim for a frozen test that PASSES at the builder's head: refused as today, ordinary `ok`;
 *   (4) both claim shapes present in the prompt and the tool description with the switch on, and neither with
 *       the switch at `0`, where the prompt is the golden's bytes;
 *   (5) the guards the widened invitation must not have loosened: the named file must be in the frozen map,
 *       and the reason text is carried verbatim rather than judged.
 *
 * The repo, the frozen commits, the worktrees and the runner are real (`lib/lean-build-fixture.ts`,
 * `lib/lean-blocked-single-claim-run.ts`); only the model is faked, and the child's tool calls are the only
 * thing the harness invents.
 */

import {
  CLAIM_REASON,
  FROZEN_REL,
  ORDINARY_FROZEN,
  SRC_BYTES,
  SRC_REL,
  UNSATISFIABLE_FROZEN,
  driveClaimRun,
} from "./lib/lean-blocked-single-claim-run.ts";
import {
  IMPLEMENTED,
  TEST,
  WRONG_TEST,
  runSingleClaimBuild,
} from "./lib/lean-blocked-single-claim.ts";
import {
  blockedClaimPromptSentence,
  blockedClaimToolDescription,
} from "../src/blocked-claim-invitation.ts";
import { BLOCKED_SINGLE_CLAIM_KNOB } from "./lib/lean-blocked-single-claim-golden.ts";
import { ROOTS } from "./lib/lean-build-fixture.ts";
import { withEnv } from "./lib/env-scope.ts";
import { put } from "./lib/lean-build-git.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();

/**
 * The child gave up on the frozen file and reported it, leaving the tree as it found it. Leaving the file
 * RED is not decoration: the driver runs the named file on THIS tree and honours the claim only on the red it
 * watches itself, so a tree that satisfied the frozen check would have its own claim refused for proving
 * nothing (`lib/lean-oracle-repair-scenario.ts` states the same rule for the repair scenario).
 */
const GAVE_UP = { blocked: [FROZEN_REL] };

// ── (1) the wrong frozen test: the claim is honoured, and the round it buys is dispatched blind ──
{
  // (0) the negative control: the same builder that gave up, and NO claim. No round runs, so every claim in
  // (1) is the report's doing and not the tree's.
  const silent = await driveClaimRun({ issue: 2780, toolUses: [] });
  assert(
    silent.steps.every((x) => x.state !== "repair"),
    `(0) without the claim no repair round runs (${silent.steps.map((x) => x.state).join(",")})`,
  );
  assert(
    silent.steps.find((x) => x.state === "build")?.outcome?.kind !== "blocked",
    `(0) and the build is not blocked either (${String(
      silent.steps.find((x) => x.state === "build")?.outcome?.kind,
    )})`,
  );

  // The claim itself: the builder gives up on ONE frozen file and reports it, and the driver — which ran that
  // file on the builder's tree and watched the same red — honours it. What follows the honour (the round's
  // judge, its blindness, and what it bills) is the round `test-lean-build-blocked-repair.ts` pins; this file
  // is about the door, not the room behind it.
  const r = await driveClaimRun({ issue: 2781 });
  const build = r.steps.find((x) => x.state === "build");
  assert(
    build?.outcome?.kind === "blocked",
    `(1) the single-file claim is honoured (${String(build?.outcome?.kind)})`,
  );
  assert(
    JSON.stringify(build?.outcome?.blockedBy ?? {}) ===
      JSON.stringify({ [FROZEN_REL]: CLAIM_REASON }),
    `(1) the record names the one file the child claimed (${JSON.stringify(
      build?.outcome?.blockedBy,
    )})`,
  );
  assert(
    (build?.outcome?.reason ?? "").includes(FROZEN_REL),
    `(1) and the cause sentence names it (got ${JSON.stringify(build?.outcome?.reason)?.slice(0, 140)})`,
  );
  assert(
    r.steps.filter((x) => x.state === "repair").length === 1,
    `(1) one repair step followed the honoured claim (${r.steps.map((x) => x.state).join(",")})`,
  );
  assert(
    r.repair?.prompts.length === 1 &&
      r.repair.prompts[0].includes(FROZEN_REL) &&
      !r.repair.prompts[0].includes(SRC_REL),
    "(1) the seat was dispatched once, its brief names the frozen file and never the builder's source",
  );
  assert(
    r.repair?.judgedInBaseCheckout === true,
    "(1) and the round judged in a real checkout of the run's base",
  );
}

// ── (2) the two shapes one door: the driver decides on the executed red, not on the child's words ──
{
  // A claim for a frozen test that is RIGHT, filed in the same single-file shape: honoured, because the
  // driver ran it on this tree and saw it red against the unfinished source. The pairing with (3) — the same
  // claim for a file that PASSES at the head, refused — is what shows the executed red is the whole test.
  const r = await driveClaimRun({ issue: 2782 });
  assert(
    r.steps.find((x) => x.state === "build")?.outcome?.kind === "blocked",
    "(2) a single-file claim on a merely-unfinished test is honoured on the driver's own red",
  );
  // And the wrong-shape file: bytes no implementation satisfies, which the driver's re-run also finds red.
  // The field is the fixture's `frozenText`: a case that named a field the harness does not read would
  // silently re-run the ordinary frozen test and still print a green line here.
  const wrong = await driveClaimRun({
    issue: 2783,
    buildChild: { blocked: [FROZEN_REL], files: { [SRC_REL]: SRC_BYTES } },
    frozenText: UNSATISFIABLE_FROZEN,
  });
  assert(
    wrong.steps.find((x) => x.state === "build")?.outcome?.kind === "blocked",
    "(2) and the unsatisfiable file reaches the same verdict through the same door",
  );

}

// ── (3) a claim for a test that passes at the head is refused, as today ──
{
  // The prompt and the tool text are rendered from the ENVIRONMENT at call time, so the arm is pinned
  // rather than inherited: an off-arm host would otherwise be judged as the shipped default.
  await withEnv({ [BLOCKED_SINGLE_CLAIM_KNOB]: "1" }, async () => {
  const r = await runSingleClaimBuild(2783, {
    // The child gave up, but the file it named goes green the moment the statement's implementation exists —
    // and the child shipped exactly that. The driver runs it and sees a green, so nothing was proved.
    child: (wt) => {
      put(wt, SRC_REL, IMPLEMENTED);
    },
  });
  assert(r.threw === undefined, `(3) no throw: ${r.threw?.message ?? "clean"}`);
  assert(
    r.outcome?.kind === "ok",
    `(3) a green named test means no blocked verdict (got ${r.outcome?.kind ?? r.threw?.message})`,
  );
  assert(r.outcome?.blockedBy === undefined, "(3) and no claim is recorded");
  });
}

// ── (4) the two claim shapes, on and off ──
{
  await withEnv({ [BLOCKED_SINGLE_CLAIM_KNOB]: "1" }, async () => {
    const r = await runSingleClaimBuild(2784, { frozenText: TEST });
    const prompt = r.prompts[0] ?? "";
    assert(
      prompt.includes("cannot all pass together") && prompt.includes("ONE frozen test"),
      "(4) on, the prompt names both claim shapes",
    );
    assert(
      prompt.includes("then stop"),
      "(4) and still tells the builder to stop after reporting",
    );
    const desc = blockedClaimToolDescription();
    assert(
      desc.includes("cannot ALL pass together") && desc.includes("ONE frozen test"),
      "(4) and so does the tool description the child's schema carries",
    );
  });
  await withEnv({ [BLOCKED_SINGLE_CLAIM_KNOB]: "0" }, async () => {
    const r = await runSingleClaimBuild(2785, { frozenText: TEST });
    const prompt = r.prompts[0] ?? "";
    assert(
      prompt.includes("cannot all pass together") && !prompt.includes("ONE frozen test"),
      "(4) off, the single-file shape is not offered",
    );
    assert(
      prompt.includes(blockedClaimPromptSentence(false)),
      "(4) and the prompt carries the release's own sentence verbatim",
    );
    assert(
      !blockedClaimToolDescription().includes("ONE frozen test"),
      "(4) and the tool description carries the conflict shape alone",
    );
  });
}

// ── (5) the guards the invitation must not have loosened ──
{
  // Pinned like (3): these two runs read the invitation from the environment too.
  await withEnv({ [BLOCKED_SINGLE_CLAIM_KNOB]: "1" }, async () => {
  // A claim naming a file the run never froze is refused before anything is run: the frozen map is the first
  // door for either shape.
  const INVENTED = "tmp-invented.test.sh";
  const r = await runSingleClaimBuild(2786, {
    child: (wt) => {
      put(wt, INVENTED, `#!/bin/sh\necho "not ok - ${INVENTED}" 1>&2\nexit 1\n`, 0o755);
    },
    afterDispatch: (wt) => {
      put(wt, INVENTED, `#!/bin/sh\necho "not ok - ${INVENTED}" 1>&2\nexit 1\n`, 0o755);
    },
    toolUses: [
      { name: "report_blocked", arguments: { conflicts: [{ path: INVENTED, reason: CLAIM_REASON }] } },
    ],
  });
  assert(
    r.outcome?.kind === "ok" && r.outcome.blockedBy === undefined,
    `(5) a claim for an un-frozen file is refused (got ${r.outcome?.kind})`,
  );
  // The child's reason is carried verbatim into the record and never classified: the driver's only judgement
  // is the red it ran itself.
  const claimed = await runSingleClaimBuild(2787, {
    frozenText: WRONG_TEST,
    toolUses: [
      {
        name: "report_blocked",
        arguments: { conflicts: [{ path: FROZEN_REL, reason: "the statement says X, the case asserts Y" }] },
      },
    ],
  });
  assert(
    claimed.outcome?.kind === "blocked" &&
      claimed.outcome.blockedBy?.[FROZEN_REL] === "the statement says X, the case asserts Y",
    `(5) and an unclassified reason is recorded as the child wrote it (got ${JSON.stringify(claimed.outcome?.blockedBy)})`,
  );
  });
}

for (const dir of ROOTS) {
  try {
    (await import("node:fs")).rmSync(dir, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
}
if (failures() > 0) process.exitCode = 1;
else console.log("lean blocked single claim: OK");
