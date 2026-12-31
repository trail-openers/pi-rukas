/**
 * dispatch-deck-types — the deck entry contracts.
 *
 * These types live in a leaf module because dispatch-deck.ts is already at
 * the repository's 500-line source-file cap. dispatch-deck.ts re-exports
 * them, so existing importers keep their original import path.
 */
import type { RunningState } from "./progress.ts";

export interface DeckEntry {
  key: string;
  label: string;
  state: RunningState;
  seq: number;
  startedAt: number;
  batchKey?: string;
  /** The async job that dispatched this child, when one exists. */
  parentKey?: string;
}

export interface StartEntryOpts {
  label: string;
  role: string;
  tag?: string;
  batchKey?: string;
  parentKey?: string;
}
