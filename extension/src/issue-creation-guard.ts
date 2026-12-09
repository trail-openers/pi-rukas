/**
 * issue-creation-guard — the mode-independent `tool_call` hook that refuses
 * agent-driven GitHub issue creation.
 *
 * The incident: PM filed three non-trivial issues inline in one session
 * (#591, #592, #594) — no adversarial gap gate, no user confirmation, no
 * structured spec body for /work to consume. The existing "triviality test"
 * in PM doctrine is self-judged with no oracle, and trust mode (the default
 * on an interactive host) makes agents.json deny rules decorative.
 *
 * The fix follows two precedents: `start_work_driver` (a compiled tool
 * replacing a prose workflow) and `registerDestructiveGitGuard` (a
 * mode-independent tool_call hook registered BEFORE the trust-mode bypass).
 * The companion driver is plan-driver.ts / the start_plan_driver tool; this
 * file is the "no other door" half.
 *
 * Mode-independence is load-bearing. The guard registers ahead of:
 *   - the sandbox-mode short-circuit (container default),
 *   - the trust-mode short-circuit (interactive-host default),
 *   - the per-role verdict resolution (project/global overlays layer ON TOP
 *     of agents.json, so a deny in agents.json alone is a soft fence that a
 *     `.pi/permissions.json` override can reopen — the hook cannot be).
 * Neither the container fence, the operator's trust, nor any config override
 * can reopen the door. Only the operator typing `gh issue create` in their
 * own terminal, or the compiled plan driver's child-process exec (which does
 * not pass through this hook — exempt by construction, exactly like the work
 * driver's mechanized `gh pr create`), can create a ticket.
 *
 * Fires for ALL roles (PM, explore, ops, developer, adversarial-developer,
 * code-review-specialist) in ALL modes (trust, strict, headless, sandbox).
 * A subagent that discovers a missing ticket must REPORT it to PM, not open
 * the door itself. Since #926 the guard reaches spawned children too: the
 * child-guards companion extension (child-guards.ts) registers it into every
 * child's argv in every mode, so a trust-mode child — which never receives
 * the full pi-rukas extension — is guarded by this hook the same way.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createsIssue } from "./bash-creates-issue.ts";
import { registerReviewAcceptGuard } from "./review-accept-guard.ts";
import { trace } from "./trace.ts";

/**
 * The two escape hatches, each arming ONE door.
 *
 * `PI_ENSEMBLE_ALLOW_DIRECT_ISSUE_CREATE=1` opens both — the verb door and the REST
 * door — which is what an operator who wants to file tickets by hand asked for.
 * `PI_ENSEMBLE_ALLOW_DIRECT_ISSUE_REST=1` arms the REST door ALONE, so a run can
 * exercise a `gh api`/`glab api` write to the collection while `gh issue create`
 * stays refused. Reading both here, rather than once at registration and returning,
 * is what makes the two independent: a hatch consulted before the hook is registered
 * switches off the other door with it, and a gate that can only be armed whole cannot
 * be tested half-armed.
 */
function commandDoorOpen(): boolean {
  return process.env.PI_ENSEMBLE_ALLOW_DIRECT_ISSUE_CREATE === "1";
}

function restDoorOpen(): boolean {
  return (
    process.env.PI_ENSEMBLE_ALLOW_DIRECT_ISSUE_REST === "1" ||
    process.env.PI_ENSEMBLE_ALLOW_DIRECT_ISSUE_CREATE === "1"
  );
}

export function registerIssueCreationGuard(pi: ExtensionAPI): void {
  // #1105 — the human-only review acceptance refusal rides with the other
  // mode-independent refusals: this function is already the one registration
  // both the parent guard and the subagent guards call, in every mode.
  registerReviewAcceptGuard(pi);
  // Both hatches are read INSIDE the hook, so arming one leaves the other closed.
  if (commandDoorOpen() && restDoorOpen()) {
    trace(
      "issue-creation-guard: PI_ENSEMBLE_ALLOW_DIRECT_ISSUE_CREATE=1 — direct issue creation permitted",
    );
    return;
  }
  pi.on("tool_call", async (event, _ctx) => {
    if (event.toolName !== "bash") return;
    const command = (event.input as { command?: string })?.command ?? "";
    const creating = createsIssue(command, {
      commandDoor: !commandDoorOpen(),
      restDoor: !restDoorOpen(),
    });
    if (!creating) return;
    trace(`issue-creation-guard: BLOCKED issue creation (mode-independent) — ${creating}`);
    return {
      block: true,
      reason: `Issue creation is gated. Use the start_plan_driver tool (or the /plan flow) instead of running \`${creating}\` directly — it runs the adversarial gap gate, the user-confirmation seam, and files via the driver's own exec path, which is exempt from this hook by construction. Editing an existing issue via your forge CLI (gh or glab) stays open.`,
    };
  });
}
