/** The optional direct-gate room policy shared by the roster's base-leg checks. */
export interface RosterRoomOpts {
  baseLegsSkipped?: () => boolean;
  baseSkipReason?: string;
}

/** Read the policy once for the roster's early and later base-leg decisions. */
export function rosterRoom(opts: RosterRoomOpts): { skip: boolean; reason: string } {
  return {
    skip: opts.baseLegsSkipped?.() === true,
    reason: opts.baseSkipReason ?? "base legs skipped to preserve the review reserve",
  };
}
