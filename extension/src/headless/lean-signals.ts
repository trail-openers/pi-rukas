/** Headless lean signal arming: abort cooperatively, never kill a process group. */
export const LEAN_SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"] as const;

export interface LeanSignalTarget {
  on(signal: NodeJS.Signals, listener: () => void): unknown;
  off(signal: NodeJS.Signals, listener: () => void): unknown;
}

export interface LeanSignalArm {
  signal: AbortSignal;
  disarm: () => void;
}

/** Arm the three headless lean signals on an injectable target. */
export function armLeanSignals(target: LeanSignalTarget = process): LeanSignalArm {
  const controller = new AbortController();
  let armed = true;
  const onSignal = (): void => {
    if (!controller.signal.aborted) controller.abort("signal");
  };
  const disarm = (): void => {
    if (!armed) return;
    armed = false;
    for (const signal of LEAN_SIGNALS) target.off(signal, onSignal);
  };
  try {
    for (const signal of LEAN_SIGNALS) target.on(signal, onSignal);
  } catch (err) {
    disarm();
    throw err;
  }
  return { signal: controller.signal, disarm };
}
