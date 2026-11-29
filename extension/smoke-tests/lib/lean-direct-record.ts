/**
 * lib/lean-direct-record — the record a visit that DIED leaves, forged from the bytes a real drive
 * wrote.
 *
 * A re-entered run is not a fixture's to invent: where the second visit resumes is decided by the
 * engine's own fold of the step log, and a snapshot carried over from the dead visit — or hand-written
 * to match a guess — is exactly the forgery `verifiedPosition` exists to refuse. So both shapes here
 * cut the log the drive actually persisted and ask `foldLog` / `foldCounters` where the run stands,
 * overlaying only the facts the dead visit had genuinely settled before it died.
 *
 * The two shapes differ in one thing and one thing only: whether the dead visit's own write-ahead row
 * is still on the log.
 *   - `crashedIn` keeps it — the process died AFTER `startStep` saved the row, so the newest entry is
 *     undecided and the snapshot sits at the position that step's entry edge produced;
 *   - `droppedUndecided` removes it — the shape of a run whose record ends at the last DECIDED row, so
 *     the engine re-runs that step from the fold of the prefix.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { foldLog } from "../../src/lean/resume.ts";
import type { LeanRun, LeanState, Step } from "../../src/lean/state.ts";
import { foldCounters } from "./lean-direct-crash.ts";

/** Rewrite `statePath` into the record a visit that died inside `state` left. */
export function forgeCrashedVisit(
  statePath: string,
  issue: number,
  state: LeanState,
): void {
  const prior = JSON.parse(readFileSync(statePath, "utf8")) as Record<string, unknown>;
  const rows = Array.isArray(prior.steps) ? (prior.steps as Step[]) : [];
  const cut = rows.findIndex((s) => s.state === state);
  if (cut < 0) throw new Error(`no ${state} row on the log to crash in`);
  const kept = rows.slice(0, cut);
  // The position the entry edge produced, from the engine's OWN fold of the prefix that remains, with
  // only the facts that edge settled overlaid: `viaBuild` spends a round on the move into `direct`,
  // and for this run it is the move that sets `draft` — the fold of the kept prefix has neither,
  // because the prefix ends at `ready`.
  const counters = foldCounters(kept, 1, undefined, issue);
  // The write-ahead key `startStep` mints is the NEXT attempt number for the state, counted over the
  // rows that remain — so the fixture counts the same way rather than naming a number.
  const attempt = kept.filter((s) => s.state === state).length;
  prior.steps = [
    ...kept,
    { key: `${String(issue)}:${state}:${String(attempt)}`, state, startedAt: 1 },
  ];
  prior.state = state;
  prior.counters = counters;
  // `result` is a CACHE of a run that reached a terminal state, and this record no longer describes
  // one: the engine refuses a stamped result its own log does not replay to.
  delete prior.result;
  writeFileSync(statePath, JSON.stringify(prior, null, 2));
}

/** Drop the undecided row at the head of the log and set the snapshot to what the fold derives. */
export function forgeDroppedVisit(statePath: string, state: LeanState): void {
  const prior = JSON.parse(readFileSync(statePath, "utf8")) as Record<string, unknown>;
  const rows = Array.isArray(prior.steps) ? (prior.steps as Step[]) : [];
  const last = rows[rows.length - 1];
  if (last === undefined || last.outcome !== undefined || last.state !== state)
    throw new Error(`no undecided ${state} row to drop (newest is ${String(last?.state)})`);
  const kept = rows.slice(0, rows.length - 1);
  // Counters the dead visit had already settled before its row was written — the purse the edge
  // entering the step billed, and the marker that edge set. Everything else is the fold's.
  const counters = foldCounters(kept, 1, true);
  const position = foldLog({ steps: kept } as LeanRun, statePath);
  prior.steps = kept;
  prior.state = position.pos.state;
  prior.counters = { ...position.pos.counters, ...counters };
  delete prior.result;
  writeFileSync(statePath, JSON.stringify(prior, null, 2));
}
