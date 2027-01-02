/** The observable terminal state of a child process, when one was started. */
export type DispatchTerminal =
  | { kind: "status"; code: number }
  | { kind: "signal"; signal: string }
  | { kind: "none" };

/** Why a dispatch started no child, as a stable enum rather than thrown prose. */
export type DispatchNoChildReason =
  | "guard-companion-missing"
  | "live-spawn-forbidden"
  | "spawn-refused"
  | "preflight-failure"
  | "reporter-extension-missing"
  | "host-spawn-slot-refused"
  | "job-table-full"
  | "aborted-before-start";

/** The closed cause vocabulary for empty dispatch outcomes. */
export type DispatchCause =
  | "output"
  | "provider-error"
  | "no-child-started"
  | "child-exited-with-status"
  | "child-killed-by-signal"
  | "killed-at-bound"
  | "ran-without-output"
  | "reattached-without-replay";
