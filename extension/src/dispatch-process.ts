/** Process-terminal facts shared by dispatch classification and rendering. */
import { NO_TEXT_PLACEHOLDER } from "./lens-review-incomplete.ts";
import type { DispatchResult, DispatchTerminal } from "./types.ts";

export const NO_OUTPUT_PLACEHOLDER = "(no output)";

/** The outcome facts readers need; legacy callers may omit unrelated result fields. */
export type DispatchOutcomeFacts = Pick<DispatchResult, "exitCode"> & Partial<DispatchResult>;

export const SYNTHETIC_BOUND_EXIT_CODES: ReadonlySet<number> = new Set([137, 143]);

/** Legacy rows without pid evidence are only trustworthy after this duration. */
export const LEGACY_STATUS_THRESHOLD_MS = 50;

export function isStatusCode(code: unknown): code is number {
  return typeof code === "number" && Number.isInteger(code) && code >= 0;
}

export function isDispatchTerminal(value: unknown): value is DispatchTerminal {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const terminal = value as Record<string, unknown>;
  if (terminal.kind === "none") return true;
  if (terminal.kind === "status") return isStatusCode(terminal.code);
  return (
    terminal.kind === "signal" &&
    typeof terminal.signal === "string" &&
    terminal.signal.length > 0 &&
    !/\p{Cc}/u.test(terminal.signal)
  );
}

/** Record the real process terminal state, refusing invented numeric statuses. */
export function terminalFromExit(
  code: number | null | undefined,
  signal: string | null | undefined,
): DispatchTerminal {
  if (signal) return { kind: "signal", signal };
  if (isStatusCode(code)) return { kind: "status", code };
  return { kind: "none" };
}

function hasDispatchOutput(result: DispatchOutcomeFacts): boolean {
  const text = typeof result.text === "string" ? result.text.trim() : "";
  return (
    (text !== "" && text !== NO_OUTPUT_PLACEHOLDER && text !== NO_TEXT_PLACEHOLDER) ||
    (result.toolUses?.length ?? 0) > 0 ||
    !!result.observedToolCalls
  );
}

/** A legacy non-zero status is evidence only when it is not a fast pid-less row. */
export function legacyTerminal(result: DispatchOutcomeFacts): DispatchTerminal | undefined {
  if (result.terminal !== undefined && isDispatchTerminal(result.terminal)) {
    return result.terminal.kind === "none" ? undefined : result.terminal;
  }
  const code = result.exitCode;
  if (!isStatusCode(code) || SYNTHETIC_BOUND_EXIT_CODES.has(code)) return undefined;
  if (result.started === true) return { kind: "status", code };
  if (result.started === false || code === 0) return undefined;
  if (
    !hasDispatchOutput(result) &&
    result.ms !== undefined &&
    result.ms < LEGACY_STATUS_THRESHOLD_MS
  )
    return undefined;
  return { kind: "status", code };
}

/** The only exit code an operator may read as a real process status. */
export function realExitCode(
  result: Pick<DispatchResult, "started" | "terminal" | "exitCode" | "cause" | "killCause">,
): number | null {
  if (
    result.started === false ||
    result.cause === "no-child-started" ||
    result.cause === "reattached-without-replay"
  )
    return null;
  if (result.terminal !== undefined) {
    return result.terminal.kind === "status" && isStatusCode(result.terminal.code)
      ? result.terminal.code
      : null;
  }
  if (result.started === true) {
    return isStatusCode(result.exitCode) && !SYNTHETIC_BOUND_EXIT_CODES.has(result.exitCode)
      ? result.exitCode
      : null;
  }
  // Older callers did not record pid evidence. Only a non-fast, non-zero
  // legacy status is evidence; zero and synthetic bound statuses are not.
  const legacy = legacyTerminal(result);
  return legacy?.kind === "status" ? legacy.code : null;
}
