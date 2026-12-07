/**
 * The two hand-maintained live-shape roster sets, in one module the live test
 * and the offline gate both import — the live file sits exactly on the
 * 500-line cap, so neither list may grow there, and a copy read out of the
 * live file's source by regex would let a biome reformat or a const rename
 * make the offline gate vacuous (#2822).
 *
 * The two sets are NOT interchangeable:
 *
 *   - `EXPECTED_ROSTER` — parent-session tools the live child must OFFER. The
 *     live test iterates it and asserts each name appears in the child's
 *     captured toolset.
 *   - `COMPANION_TOOLS` — child-companion names exempted from that scan. The
 *     live child never loads them, so they are compared by name only and must
 *     never enter the live presence loop.
 *
 * The offline gate (`test-live-roster-offline.ts`) asserts the union of the
 * two equals the set `registeredToolNames` finds under `extension/src`, so a
 * new registration cannot leave the live test red where CI never looks
 * (live tests are excluded from verify-loop and CI by their suffix).
 */

/** Parent-session tools the live shape child must offer; live-presence loop iterates this. */
export const EXPECTED_ROSTER = [
  "agents_md_run",
  "adversarial_loop",
  "check_review_cap",
  "dispatch_peek",
  "dispatch_parallel",
  "dispatch_lens_review",
  "dispatch_specialist",
  "dispatch_steer",
  "dispatch_kill",
  "dispatch_status",
  "load_workflow_doctrine",
  "start_work_driver",
  "start_plan_driver",
  "start_research_driver",
  "start_lean_driver",
  "question",
] as const;

/**
 * Child-companion names exempt from the live-presence scan; compared by name
 * only. A companion is registered by a file the live parent-shaped child does
 * not load — a `--extension` entrypoint dispatched into a child, or a
 * role-gated registration such as `forge_read`, which
 * `child-forge-read-activation.ts` registers for children only — so the live
 * presence loop must never iterate them. The offline gate
 * `test-live-roster-offline.ts` fails if a registered name lands in neither
 * set.
 */
export const COMPANION_TOOLS = new Set([
  "report_finding",
  "report_policy",
  "report_facts",
  "report_plan_item",
  "report_research_claim",
  "report_workstream",
  "forge_read",
]);
