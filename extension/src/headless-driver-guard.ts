/**
 * headless-driver-guard — the mode-independent `tool_call` hook that refuses a
 * child bash call whose executed program is the headless driver (#2797).
 *
 * The field shape (2026-12-03): a developer child ran the headless driver's work
 * verb for an issue number from its own shell as a probe, believing an environment
 * variable would make the run safe. No such variable exists, and nothing
 * refused the call: the shared child guard block covered destructive git,
 * issue creation, merge, developer push, memory write, broadcast kill, public
 * hygiene, review bash timeout and forge read — none of them a driver
 * invocation — and the PM prompt was the only text that forbade it. The cycle
 * completed in the main worktree and posted a real handoff comment on a public
 * issue, from a child that had no business starting a cycle.
 *
 * ## Why the refusal cannot live anywhere else
 *
 * Trust mode is the default on an interactive host and sandbox mode the default
 * in a container, and both return before any verdict resolution, so the
 * allowlist is decorative there. So the ban sits in
 * `registerModeIndependentGuards` (subagent-guard-guards.ts), the one block both
 * child entry points reach ahead of every bypass — the same placement as #926's
 * destructive-git guard, #912's merge guard and #1113's developer push ban.
 *
 * ## Why it is ROLE AGNOSTIC
 *
 * Every child role is judged, `ops` included. The push ban is the block's one
 * role-scoped member because ops pushes by design; nothing in any role's job
 * description runs the driver — a driver started by a helper is the incident
 * this guard exists for, whoever the helper is. The predicate therefore reads the
 * command string only: no `PI_ENSEMBLE_ROLE`, no other environment, no git, no
 * network.
 *
 * ## What is exempt by construction
 *
 * - The operator's own terminal and the PM session: the PARENT path
 *   (`registerPermissionGuard` → `registerParentGuards`) does not register this
 *   guard, so an operator running `pi-rukas-headless work-lean 42` by hand is
 *   untouched, and the PM's `start_work_driver` / `start_plan_driver` /
 *   `start_research_driver` / `start_lean_driver` / `agents_md_run` /
 *   `dispatch_lens_review` tools run the driver in-process, never through bash.
 * - The driver's own spawns and its supervisor's re-spawn (`headless/supervise.ts`)
 *   are `execFile`/`spawn` calls made by the runner process, not `tool_call`
 *   events, so they cannot reach this hook — the same exemption the merge and
 *   push guards rely on, and pinned by a source canary that neither the
 *   supervisor module nor the cli entry imports this guard.
 *
 * ## The residual
 *
 * A call hidden inside a script file the child wrote passes by design: the
 * predicate reads command strings, never file contents. That is documentation
 * text (`docs/headless.md`, `docs/troubleshooting.md`, the ops prompt), not part
 * of the refusal — a child has no use for the enumeration of what got past.
 *
 * ## Operator escape hatch
 *
 * `PI_ENSEMBLE_ALLOW_HEADLESS_DRIVER=1` makes the hook inert for the whole
 * session, checked at REGISTRATION (the same seam as
 * `PI_ENSEMBLE_ALLOW_DEVELOPER_PUSH` / `PI_ENSEMBLE_ALLOW_DESTRUCTIVE_GIT`). Only
 * the exact `1` disables it. The variable is the operator's to set in their own
 * shell; a harness-set value would be the bypass itself.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  DRIVER_ROUTES,
  type HeadlessDriverCall,
  MAX_BODY_DEPTH,
  headlessDriverCall,
} from "./headless-driver-command.ts";
import { bashCommandOf } from "./memory-write-guard.ts";
import { trace, traceWarn } from "./trace.ts";

/** Operator-only opt-out, read at registration (see the module header). */
function driverRunAllowed(): boolean {
  return process.env.PI_ENSEMBLE_ALLOW_HEADLESS_DRIVER === "1";
}

/**
 * Whether THIS process has already installed the hook.
 *
 * One intended registration per process, two reachable sites — the companion
 * (`child-guards.ts`) and `registerSubagentGuard` — and a strict/headless child
 * can load both entry points. The flag is process-wide (`Symbol.for`) so a
 * second copy of this module cannot let a double registration through, the same
 * seam `public-hygiene-guard.ts` carries.
 */
const INSTALLED_KEY = Symbol.for("pi-rukas.headlessDriver.installed");

/** The process-wide record, created on first touch. */
function installedFlag(): { value: boolean } {
  const g = globalThis as Record<symbol, { value: boolean } | undefined>;
  g[INSTALLED_KEY] ??= { value: false };
  return g[INSTALLED_KEY] as { value: boolean };
}

/** Test seam: forget that this process registered the guard. */
export function resetHeadlessDriverRegistrationForTests(): void {
  installedFlag().value = false;
}

/**
 * Whether the hook is installed in this process.
 *
 * Its consumers are the test rows that assert the guard registered, and the
 * same-process double-entry canary in `test-headless-driver-guard.ts` (companion
 * and strict site loaded into one process must still hold exactly one hook).
 * A guard with no early return installs one hook per registration call, so the
 * flag records that this process registered it rather than gating a second hook.
 */
export function headlessDriverGuardInstalled(): boolean {
  return installedFlag().value;
}

/**
 * The refusal for one matched call.
 *
 * It quotes the matched SPAN — the program word and the verb from the decoded
 * text — so the child sees which word was refused, and it names the route that
 * stays OPEN for the verb it matched, because an agent told only "denied" retries
 * the same act through another route: a child that needs a cycle reports to PM,
 * and the PM starts it with its own tool. `wiki`, `ask` and the deterministic
 * merge verbs have no project-manager tool, so their refusals say so rather than
 * naming a tool that does not exist. No path the
 * child typed is echoed: a path is agent-authored text and can itself be the
 * thing a refusal must not repeat.
 */
function refusalFor(hit: HeadlessDriverCall): string {
  const route = DRIVER_ROUTES[hit.verb] ?? "";
  // The trace names the verb only: the command text is untrusted, may hold
  // secrets, and is the agent's own words (the sibling guards' rule).
  const routeLine =
    route === ""
      ? `\`${hit.verb}\` has no project manager tool, so there is no route for you to take: report to the project manager what you needed and let it decide.`
      : `What to do instead: report to the project manager what you needed. The project manager starts the driver itself with \`${route}\`.`;
  return `Refused: \`${hit.span}\` runs the headless ${hit.verb} driver from a child's own shell. A child cannot start a /work cycle, plan or research run: it has no cycle context, its writes are fenced to its own worktree, and the run it starts posts to the real forge — the incident this guard exists for was a developer's "probe" that completed a cycle in the MAIN worktree and posted a handoff comment on a public issue. ${routeLine}\n\nStill open to you: implement your task and commit it in your own worktree, run the project's verify command, and say in your report what you needed a driver to do.`;
}

/**
 * The refusal for a bash command whose own input could not be read.
 *
 * Same shape as every other refusal here (named, actionable, no command text), and
 * the same rule as the beyond-cap refusal: an unreadable command is not an
 * allowed one. The child's legitimate moves — read files, run the project's verify
 * command, report — all still work, because none of them needs a `command` the
 * guard cannot read.
 */
function unreadableReason(): string {
  return "Refused: this bash call could not be read, and a driver guard that cannot read a command cannot clear it either. Nothing in the command was inspected, so this is not a finding about what it runs. Run the command again as a plain literal command line; if you did not intend to run the headless driver, that will pass. To do driver work, report to the project manager what you needed — the project manager starts the driver itself with its own tool.";
}

/**
 * Refuse a bash call that runs the headless driver.
 *
 * Call from `registerModeIndependentGuards`, ahead of every bypass, or in
 * practice it never runs.
 */
export function registerHeadlessDriverGuard(pi: ExtensionAPI): void {
  if (driverRunAllowed()) {
    trace(
      "headless-driver-guard: PI_ENSEMBLE_ALLOW_HEADLESS_DRIVER=1 — a child may run the driver",
    );
    return;
  }
  installedFlag().value = true;
  pi.on("tool_call", async (event, _ctx) => {
    if (event.toolName !== "bash") return;
    // A guard whose evaluation throws REFUSES. `bashCommandOf` reads a property of
    // agent-authored input, and a `command` accessor that throws (or a predicate
    // fault of any kind) must never read as "no verdict, allow": the child entry
    // points convert a rejected handler into a block through `failClosedPi`, but
    // only the hook that owns this rule can name the refusal the child sees, and
    // only it can guarantee the block on every registration path.
    let hit: HeadlessDriverCall | undefined;
    try {
      hit = headlessDriverCall(bashCommandOf(event.input));
    } catch {
      traceWarn("headless-driver-guard: BLOCKED an unreadable bash command (unreadable input)");
      return { block: true, reason: unreadableReason() };
    }
    if (hit === undefined) return;
    // traceWarn, not trace: a refusal changes what the child runs, and an
    // operator debugging one has no reason to enable PI_ENSEMBLE_DEBUG first.
    // The label only — never the command text, which is untrusted and may hold
    // secrets (the sibling guards' rule). A beyond-cap refusal says so, so an
    // operator can tell a nesting bound from a match.
    traceWarn(
      `headless-driver-guard: BLOCKED a child running the driver (${hit.verb}${
        hit.beyondDepth === undefined ? "" : `, nesting past the ${MAX_BODY_DEPTH}-level bound`
      })`,
    );
    return { block: true, reason: refusalFor(hit) };
  });
}
