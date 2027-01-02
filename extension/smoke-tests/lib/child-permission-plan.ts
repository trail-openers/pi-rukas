import type { ChildForgePlan, ChildPermissionPlan } from "../../src/spawn-permission.ts";

/** A broker-free permission plan for child environment fixtures. */
export function childPermissionPlan(
  forge: ChildForgePlan = { keepsLogin: false },
): ChildPermissionPlan {
  return {
    subagentGuardEnabled: false,
    trustChild: false,
    forge,
    ready: Promise.resolve(),
    stopForgeBroker: () => undefined,
  };
}
