/**
 * lib/lean-blocked-single-claim-golden — the artefacts the widened claim invitation rewrites, captured through
 * the production path: the builder's kickoff prompt and the text `report_blocked` registers with.
 *
 * `test-lean-blocked-single-claim-off-arm.ts` compares both, at `PI_ENSEMBLE_LEAN_BLOCKED_SINGLE_CLAIM=0`,
 * against `fixtures/lean-state/blocked-single-claim-off-2680.json` — captured ONCE from the base commit by
 * `fixtures/lean-state/capture-blocked-single-claim-off.ts`. A golden taken from the build that owns the switch
 * compares the switch with itself, which is why the capture and the comparison never share a tree.
 *
 * The prompt is the one the real step dispatched: `lib/lean-build-fixture.ts` drives the real `build` step over
 * a real temp git repo, with a real frozen script and the real `sh {file}` runner the driver re-runs, and only
 * the model faked. The tool text is the companion's own registration block, which is what Pi hands the model.
 */
import { readFileSync } from "node:fs";
import { BLOCKED_REPORTER_PATH } from "../../src/lean/build-blocked-reporter.ts";
import { withEnv } from "./env-scope.ts";
import { CONFLICT, runSingleClaimBuild } from "./lean-blocked-single-claim.ts";

/** The committed path of the fixture, relative to `smoke-tests/`. */
export const BLOCKED_SINGLE_CLAIM_FIXTURE = "fixtures/lean-state/blocked-single-claim-off-2680.json";
/** The env name the switch reads. */
export const BLOCKED_SINGLE_CLAIM_KNOB = "PI_ENSEMBLE_LEAN_BLOCKED_SINGLE_CLAIM";
/** The commit the golden was captured from — the last one whose invitation names only the conflict shape. */
export const BLOCKED_SINGLE_CLAIM_BASE_COMMIT = "b840e0ef7b";

/** The frozen acceptance test the builder claims cannot pass — also the file the driver ran red. */
export const FROZEN_REL = "tests/AC1-retry.test.sh";

/** The prompt's worktree line, which quotes the run's temp paths verbatim. */
const WORKTREE_LINE = /^Worktree: `.*` — already checked out.*$/m;
/** What the masked worktree line says, the same bytes on both sides of the comparison. */
const WORKTREE_MASKED = "Worktree: `<TMP>` — …";

/**
 * The prompt as the capture stores it, and as the live arm is normalised to: the worktree line masked.
 *
 * The prompt quotes the child's worktree path verbatim, and none of that path is a product byte: the temp root
 * the verify loop exports as `TMPDIR` (wherever the host puts temp — an unset `TMPDIR`, `/tmp`, `/var/tmp/…`,
 * macOS's `/var/folders/…`), the `mkdtemp` suffix of the fixture repo, the `.worktrees/lean-<issue>` leaf, and
 * the `attempt` counter the harness counts from. The masking is this ONE function, which the capture of the
 * golden and the live comparison both call: when each side masked for itself the comparison passed only under
 * the temp layout used at capture time, which is how this test went red in CI while green locally. Every other
 * line — the problem text, the boundary, the claim invitation — is compared literally, including the issue
 * number and the frozen path.
 */
export function normalizeBlockedSingleClaimPrompt(text: string): string {
  return text.replace(WORKTREE_LINE, WORKTREE_MASKED);
}

/** What one arm of the switch leaves: the two texts the builder is offered, and the step record it earned. */
export interface BlockedSingleClaimRecord {
  /** The builder's kickoff prompt, exactly as the step dispatched it. */
  prompt: string;
  /** The companion's registered tool text: label, description, parameter block. */
  tool: string;
  /** The blocked build step's outcome, JSON-normalised, the bytes the run persisted. */
  step: unknown;
}

/** The shape the fixture file holds: both arms, captured from the same (pre-change) tree. */
export type BlockedSingleClaimGolden = Record<"on" | "off", BlockedSingleClaimRecord>;

/**
 * The `report_blocked` tool as the child sees it, in the same shape on both sides of the comparison.
 *
 * The companion registers its tool when Pi loads it, and the bytes the off arm must reproduce are the bytes Pi
 * was handed. The base capture read them out of the companion's source; the live tree renders them through the
 * renderer that owns the wording (`blocked-claim-invitation.ts`), whose `blockedToolRegistration` prints the
 * very block the source used to spell out inline — so the two sides can be compared byte for byte rather than
 * compared against a transcription. The block runs from `pi.registerTool({` to the start of `execute`, where
 * the text the model reads ends and the reply the tool prints begins.
 */
/** Whether this tree has the renderer, which is the difference between the two capture sides. */
function hasRenderer(): boolean {
  try {
    import.meta.require("../../src/blocked-claim-invitation.ts");
    return true;
  } catch {
    return false;
  }
}

/** The companion's registration block as its SOURCE spells it, for the tree that has no renderer. */
export function blockedToolSource(): string {
  const src = readFileSync(BLOCKED_REPORTER_PATH, "utf8");
  if (!src.includes("pi.registerTool({") || !src.includes("async execute(")) {
    throw new Error("the blocked reporter no longer registers a tool the way the golden was cut");
  }
  // NOT trimmed: the capture cut the block at `async execute(`, and the indentation that sat between the
  // parameter block and it is part of the bytes that tree handed Pi.
  return src.slice(src.indexOf("pi.registerTool({"), src.indexOf("async execute("));
}

/**
 * The same block as the renderers print it, which is what the live tree's companion must hand Pi. Comparing
 * the two says the reporter registers what the switch renders; comparing either with the golden says the off
 * arm is the release's bytes.
 */
export async function blockedToolRender(enabled: boolean): Promise<string> {
  const single = await import("../../src/blocked-claim-invitation.ts");
  return single.blockedToolRegistration(enabled);
}

/**
 * Drive the real build step for a builder that names one frozen file, and capture the two texts beside it.
 *
 * The knob is passed as a literal rather than left to the ambient environment, so the two arms of a test
 * differ by exactly one thing and neither capture can be steered by whatever the caller's shell carried.
 */
export async function captureBlockedSingleClaim(
  issue: number,
  switchValue: string | undefined,
): Promise<BlockedSingleClaimRecord> {
  const r = await withBlockedSingleClaimEnv(switchValue, () => runSingleClaimBuild(issue));
  if (r.threw !== undefined) throw new Error(`build threw: ${r.threw.message}`);
  if (r.outcome?.kind !== "blocked")
    throw new Error(`the builder's claim was not honoured (kind ${r.outcome?.kind ?? "none"})`);
  if (r.outcome.blockedBy?.[FROZEN_REL] !== CONFLICT)
    throw new Error(`the record lost the claimed file (got ${JSON.stringify(r.outcome.blockedBy)})`);
  return {
    // The one mask, applied at capture so the committed fixture carries masked bytes.
    prompt: normalizeBlockedSingleClaimPrompt(r.prompts[0] ?? ""),
    tool: hasRenderer() ? await blockedToolRender(switchValue !== "0") : blockedToolSource(),
    step: JSON.parse(JSON.stringify(r.outcome)) as unknown,
  };
}

/**
 * The run's environment with the lean family pinned, so an arm cannot depend on what the shell happened to
 * carry: the new knob at `v`, the repair round and the roster as `lib/lean-oracle-repair-scenario.ts` pins
 * them, and the build re-ask off so a wasted turn can never add a second child (and a second prompt) to the
 * run whose prompt is compared.
 */
export async function withBlockedSingleClaimEnv<T>(
  v: string | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  return withEnv(
    {
      [BLOCKED_SINGLE_CLAIM_KNOB]: v,
      PI_ENSEMBLE_LEAN_ORACLE_REPAIR: "1",
      PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0",
      PI_ENSEMBLE_LEAN_BUILD_REASK: "0",
    },
    fn,
  );
}
