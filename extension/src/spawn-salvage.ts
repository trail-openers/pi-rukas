/**
 * spawn-salvage — finding-bearing assistant text retained for a stopped proof reviewer.
 *
 * The ordinary dispatch result deliberately keeps only the final segment's text. A proof seat can
 * be aborted between turns, however, and an early finding must not disappear with the final prose.
 * This accumulator sees each assistant turn once and keeps only finding-shaped lines and their
 * headings/denials; ordinary prose is not retained. It is enabled only for `reviewerSeat`.
 */
import { createHash } from "node:crypto";
import {
  PROOF_SALVAGE_MAX,
  proofSalvageLines,
  proofSalvageText,
} from "./lean-direct-proof-review-normalise.ts";
import type { PiJsonEvent, PiMessage } from "./pi-event-shapes.ts";
import { redactSecrets } from "./secret-patterns.ts";

export interface ProofSalvage {
  observe(event: PiJsonEvent): void;
  text(): string;
  truncated(): boolean;
}

/** A bounded identity for replay suppression; the message text itself is not retained here. */
function identity(message: PiMessage): string {
  const hash = createHash("sha256");
  for (const block of message.content ?? [])
    if (block.type === "text" && typeof block.text === "string") {
      // Identity is only for replay suppression; bound the bytes hashed as well as the text kept.
      hash.update(block.text.slice(0, 1024));
      hash.update(block.text.slice(-1024));
      hash.update("\0");
    }
  const usage = message.usage;
  hash.update(JSON.stringify([usage?.input, usage?.output, usage?.cacheRead, usage?.cacheWrite]));
  return hash.digest("hex");
}

export function createProofSalvage(): ProofSalvage {
  const parts: string[] = [];
  let retainedBytes = 0;
  let inputTruncated = false;
  let retentionFull = false;
  const live = new Set<string>();
  const retired = new Set<string>();
  let fallback = "";

  const retain = (message: PiMessage): void => {
    if (retentionFull && retainedBytes >= PROOF_SALVAGE_MAX) return;
    for (const block of message.content ?? []) {
      if (block.type !== "text" || typeof block.text !== "string") continue;
      // An input window can be clipped without exhausting the retention capacity. Keep reading
      // later turns while there is room, and skip only the individual lines that do not fit.
      if (block.text.length > PROOF_SALVAGE_MAX) inputTruncated = true;
      const lines = proofSalvageLines(block.text).map((line) => redactSecrets(line).text);
      if (lines.length > 0) {
        for (const line of lines) {
          const extra = line.length + (parts.length === 0 ? 0 : 1);
          if (retainedBytes + extra > PROOF_SALVAGE_MAX) {
            retentionFull = true;
            continue;
          }
          parts.push(line);
          retainedBytes += extra;
        }
      } else {
        const last = redactSecrets(proofSalvageText(block.text)).text;
        if (last !== "") fallback = last;
      }
      if (retentionFull && retainedBytes >= PROOF_SALVAGE_MAX) return;
    }
  };

  return {
    observe(event) {
      if (event.type === "message_end") {
        const message = event.message;
        if (message?.role !== "assistant") return;
        const id = identity(message);
        // The same text and usage in a live segment is a retry replay. A new turn has different
        // usage (or follows a completed segment), and remains evidence even when its text repeats.
        if (live.has(id)) return;
        retired.delete(id);
        live.add(id);
        retain(message);
        return;
      }
      if (event.type !== "agent_end") return;
      const messages = Array.isArray(event.messages) ? event.messages : [];
      for (const message of messages) {
        if (message?.role !== "assistant") continue;
        const id = identity(message);
        if (live.has(id) || retired.has(id)) continue;
        retired.add(id);
        retain(message);
      }
      if (event.willRetry !== true) {
        for (const id of live) retired.add(id);
        live.clear();
      }
    },
    text: () => (parts.length > 0 ? parts.join("\n") : fallback),
    truncated: () => inputTruncated || retentionFull,
  };
}
