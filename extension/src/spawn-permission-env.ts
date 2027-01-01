/**
 * spawn-permission-env — the child-environment mutation for a permission plan.
 * Kept beside the plan's types so planning and environment assembly stay under
 * the source-file size cap without changing their caller-facing imports.
 */

import { FORGE_READ_SECRET_ENV, FORGE_READ_SOCKET_ENV } from "./child-forge-read-activation.ts";
import type { ChildPermissionPlan } from "./spawn-permission.ts";

/** Clear the forge-read pair when the plan does not own a bound socket. */
export function applyChildForgeReadEnv(
  childEnv: NodeJS.ProcessEnv,
  plan: ChildPermissionPlan,
): void {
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
  // BOTH halves are deleted here, never the socket alone. `buildChildEnv`
  // (spawn-child-env.ts) calls the permission marker and this cleanup after the
  // base env was built — so together they are the last seam to mutate the pair.
  // `applyChildPermissionEnv` (spawn-permission.ts) can ADD `PI_ENSEMBLE_PERM_SOCKET`;
  // this cleanup deletes both halves when no bound socket exists. A path with no
  // key leaves the child unable to authenticate whoever
  // answers it; a key with no path is a secret with nothing to prove. Enforcing
  // the pairing rule here means it does not depend on the order of the earlier
  // delete in `buildChildForgeEnv`.
  if (plan.forge.keepsLogin || !plan.forge.socketPath) {
    Reflect.deleteProperty(childEnv, FORGE_READ_SOCKET_ENV);
    Reflect.deleteProperty(childEnv, FORGE_READ_SECRET_ENV);
  }
}
