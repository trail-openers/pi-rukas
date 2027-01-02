/** Gate-integrity evidence shared by spawn, review loops, reports and handoffs. */

import type { ChildProcess } from "node:child_process";
import { isConfinedRole } from "./reviewer-scratch-home.ts";
import type { DispatchResult, GateIntegrityEvent } from "./types.ts";
import { type WriteFenceRefusal, readWriteFenceRefusals } from "./write-fence-log.ts";
import { REVIEWER_REF_MOVE_LOG_TOKEN } from "./write-fence-reviewer-git.ts";

const GATE_INTEGRITY_IPC = "pi-rukas.gate-integrity";

/** IPC is needed only for children whose reviewer fence can emit an event. */
export function gateIntegrityStdio(
  role: string | undefined,
): ["pipe", "pipe", "pipe"] | ["pipe", "pipe", "pipe", "ipc"] {
  return isConfinedRole(role) ? ["pipe", "pipe", "pipe", "ipc"] : ["pipe", "pipe", "pipe"];
}

/** Do not let an IPC channel keep an otherwise finished child alive. */
export function unrefGateIntegrityChannel(): void {
  const channel = (process as unknown as { channel?: { unref?: () => void } }).channel;
  channel?.unref?.();
}

/** Send evidence over the parent-owned IPC channel, never only through scratch. */
export function sendGateIntegrityEvent(event: GateIntegrityEvent): Promise<void> {
  const send = process.send;
  if (typeof send !== "function") return Promise.resolve();
  return new Promise((resolve) => {
    try {
      send.call(process, { channel: GATE_INTEGRITY_IPC, event }, () => resolve());
    } catch {
      resolve();
    }
  });
}

/** Collect messages already received by the parent; deleting scratch cannot erase them. */
export function attachGateIntegrityChannel(
  child: ChildProcess,
  events: GateIntegrityEvent[],
): () => void {
  const onMessage = (message: unknown): void => {
    if (message === null || typeof message !== "object") return;
    const envelope = message as { channel?: unknown; event?: unknown };
    if (envelope.channel !== GATE_INTEGRITY_IPC) return;
    for (const event of gateIntegrityEventsFromUnknown([envelope.event])) {
      if (!events.some((known) => sameEvent(known, event))) events.push(event);
    }
  };
  child.on("message", onMessage);
  return () => child.off?.("message", onMessage);
}

function eventFromRefusal(entry: WriteFenceRefusal): GateIntegrityEvent | undefined {
  if (
    entry.path !== REVIEWER_REF_MOVE_LOG_TOKEN ||
    typeof entry.reason !== "string" ||
    entry.reason === "" ||
    typeof entry.command !== "string" ||
    entry.command === "" ||
    typeof entry.subcommand !== "string" ||
    entry.subcommand === "" ||
    typeof entry.at !== "number" ||
    !Number.isFinite(entry.at)
  ) {
    return undefined;
  }
  return {
    kind: "reviewer-ref-mutation",
    command: entry.command,
    subcommand: entry.subcommand,
    reason: entry.reason,
    at: entry.at,
  };
}

function sameEvent(a: GateIntegrityEvent, b: GateIntegrityEvent): boolean {
  return a.at === b.at && a.command === b.command && a.subcommand === b.subcommand;
}

/** Copy an optional event field without adding an empty array to ordinary outcomes. */
export function gateIntegrityFields(run: unknown): { gateIntegrityEvents?: GateIntegrityEvent[] } {
  if (run === null || typeof run !== "object") return {};
  const events = (run as { gateIntegrityEvents?: unknown }).gateIntegrityEvents;
  return Array.isArray(events) ? { gateIntegrityEvents: events as GateIntegrityEvent[] } : {};
}

export function mergeGateIntegrityEvents(
  ...groups: Array<readonly GateIntegrityEvent[] | undefined>
): GateIntegrityEvent[] {
  const out: GateIntegrityEvent[] = [];
  for (const group of groups) {
    for (const event of group ?? []) {
      if (!out.some((known) => sameEvent(known, event))) out.push(event);
    }
  }
  return out;
}

/** Convert the ref-move subset of the existing write-fence JSONL channel. */
export function gateIntegrityEventsFromRefusals(
  entries: readonly WriteFenceRefusal[],
): GateIntegrityEvent[] {
  const out: GateIntegrityEvent[] = [];
  for (const entry of entries) {
    const event = eventFromRefusal(entry);
    if (event !== undefined && !out.some((known) => sameEvent(known, event))) out.push(event);
  }
  return out;
}

/** Read ref-move records from this child's per-spawn dir and optional shared fence dir. */
export function captureGateIntegrity(
  dirs: Array<string | undefined>,
  pid?: number,
): GateIntegrityEvent[] {
  const out: GateIntegrityEvent[] = [];
  for (const dir of dirs) {
    if (dir === undefined) continue;
    const events = gateIntegrityEventsFromRefusals(readWriteFenceRefusals(dir, pid));
    for (const event of events) {
      if (!out.some((known) => sameEvent(known, event))) out.push(event);
    }
  }
  return out;
}

/** Pure result decoration used by the adversarial loop's common ledger path. */
export function withGateIntegrityEvents(
  result: DispatchResult,
  events: readonly GateIntegrityEvent[] | undefined,
): DispatchResult {
  if (events === undefined || events.length === 0) return result;
  return {
    ...result,
    gateIntegrityEvents: mergeGateIntegrityEvents(result.gateIntegrityEvents, events),
  };
}

/** The spawn-owned capture, read before the per-spawn directory is removed. */
export function createGateIntegrityCapture(
  dirs: Array<string | undefined>,
  pid?: number,
  child?: ChildProcess,
): { capture: () => void; apply: (result: DispatchResult) => void } {
  const events: GateIntegrityEvent[] = [];
  const detach = child === undefined ? undefined : attachGateIntegrityChannel(child, events);
  return {
    capture: () => {
      const merged = mergeGateIntegrityEvents(events, captureGateIntegrity(dirs, pid));
      events.splice(0, events.length, ...merged);
      detach?.();
    },
    apply: (result) => {
      if (events.length > 0)
        result.gateIntegrityEvents = mergeGateIntegrityEvents(result.gateIntegrityEvents, events);
    },
  };
}

/** Keep transcript assignment and integrity attachment at one spawn finalization seam. */
export function finalizeDispatchResult(
  result: DispatchResult,
  transcriptPath: string,
  capture: ReturnType<typeof createGateIntegrityCapture>,
): void {
  result.transcriptPath = transcriptPath;
  capture.apply(result);
}

/** A bounded report line for async single and batch reports. */
export function gateIntegrityReport(result: DispatchResult): string | undefined {
  const events = result.gateIntegrityEvents ?? [];
  if (events.length === 0) return undefined;
  const verbs = [...new Set(events.map((event) => event.subcommand))].join(", ");
  const commands = [...new Set(events.map((event) => event.command))].join(" | ");
  return `reviewer attempted ref-moving git (${verbs}); offending command: ${commands.slice(0, 500)}; see DispatchResult.gateIntegrityEvents for the full record`;
}

/** Fold events from every persisted dispatch/handoff event, with shape checks. */
export function gateIntegrityEventsFromEventLog(events: readonly unknown[]): GateIntegrityEvent[] {
  return mergeGateIntegrityEvents(
    ...events.map((event) =>
      gateIntegrityEventsFromUnknown(
        (event as { gateIntegrityEvents?: unknown } | null)?.gateIntegrityEvents,
      ),
    ),
  );
}

/** Read events from an untrusted persisted event without trusting its shape. */
export function gateIntegrityEventsFromUnknown(value: unknown): GateIntegrityEvent[] {
  if (!Array.isArray(value)) return [];
  const out: GateIntegrityEvent[] = [];
  for (const raw of value) {
    if (raw === null || typeof raw !== "object") continue;
    const event = raw as Partial<GateIntegrityEvent>;
    if (
      event.kind !== "reviewer-ref-mutation" ||
      typeof event.command !== "string" ||
      event.command === "" ||
      typeof event.subcommand !== "string" ||
      event.subcommand === "" ||
      typeof event.reason !== "string" ||
      event.reason === "" ||
      typeof event.at !== "number" ||
      !Number.isFinite(event.at)
    ) {
      continue;
    }
    const known: GateIntegrityEvent = {
      kind: "reviewer-ref-mutation",
      command: event.command,
      subcommand: event.subcommand,
      reason: event.reason,
      at: event.at,
    };
    if (!out.some((existing) => sameEvent(existing, known))) out.push(known);
  }
  return out;
}
