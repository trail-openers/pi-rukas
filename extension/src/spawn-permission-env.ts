/**
 * spawn-permission-env — the child-environment mutation for a permission plan.
 * Kept beside the plan's types so planning and environment assembly stay under
 * the source-file size cap without changing their caller-facing imports.
 */

import { FORGE_READ_SECRET_ENV, FORGE_READ_SOCKET_ENV } from "./child-forge-read-activation.ts";
import type { ChildPermissionPlan } from "./spawn-permission.ts";

/** Write the plan's marker into the child env. Trust children never carry a socket. */
export function applyChildPermissionEnv(
  childEnv: NodeJS.ProcessEnv,
  plan: ChildPermissionPlan,
): void {
  if (plan.subagentGuardEnabled) {
    childEnv.PI_ENSEMBLE_SUBAGENT_MODE = "1";
    if (plan.permSocketPath) childEnv.PI_ENSEMBLE_PERM_SOCKET = plan.permSocketPath;
  } else if (plan.trustChild) {
    // Propagate trust mode so the child's own pi-rukas load (if any) short-circuits
    // the same way the parent does. An inherited socket must not survive into a
    // trust child: the broker it names is not this child's.
    // Sandbox sessions already set PI_ENSEMBLE_SANDBOX_MODE on every child via the wrapper env, so this covers the host case.
    childEnv.PI_ENSEMBLE_TRUST_MODE = "1";
    Reflect.deleteProperty(childEnv, "PI_ENSEMBLE_PERM_SOCKET");
  }
  // #2160 — a child carries a forge-read socket ONLY when this plan bound one.
  // The variable is what gates the tool at both of its sites (registration and
  // activation read it), so deleting it is what keeps both wrong cases off the
  // parent's broker: an ops child (which holds its own login and needs no
  // proxy), and a helper whose broker did not bind — an inherited path from an
  // outer pi-rukas process would name a daemon that is not this child's parent,
  // the takeover the broker's naming rule exists to prevent. A bind failure
  // leaves the variable unset in the first place; this arm is what makes an
  // INHERITED one impossible.
  //
  // BOTH halves are deleted here, never the socket alone. This is the last seam
  // to mutate the pair — `buildChildEnv` (spawn-child-env.ts) calls it after the
  // base env was built — so it is the one site that could hand a child half a
  // pair, and the one site that can ADD the socket (the block above adds
  // `PI_ENSEMBLE_PERM_SOCKET` the same way) while its delete names one of two
  // variables. A path with no key leaves the child unable to authenticate whoever
  // answers it; a key with no path is a secret with nothing to prove. Enforcing
  // the pairing rule here means it does not depend on the order of the earlier
  // delete in `buildChildForgeEnv`.
  if (plan.forge.keepsLogin || !plan.forge.socketPath) {
    Reflect.deleteProperty(childEnv, FORGE_READ_SOCKET_ENV);
    Reflect.deleteProperty(childEnv, FORGE_READ_SECRET_ENV);
  }
}
