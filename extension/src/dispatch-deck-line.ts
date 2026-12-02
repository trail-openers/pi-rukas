/**
 * Single-row terminal-safe rendering for untrusted content (#839 live view,
 * deck roster rows, steer prompts).
 *
 * pi-tui's differential renderer requires every string returned by
 * `render(width)` (or stored in a widget Text row) to be exactly ONE
 * terminal row whose `visibleWidth` is ≤ the column budget. A raw newline,
 * carriage return, tab, C0/C1 control character, or a stray ANSI escape
 * from UNTRUSTED content (child assistant text, tool arguments, tool results,
 * entry labels, key fragments) desyncs its line accounting — the overlay
 * text interleaves with the main chat, every 1 s re-render leaves a new
 * ghost copy in scrollback, and the ghosting survives the overlay close.
 *
 * These helpers sanitise untrusted text idempotently at BOTH the feed
 * boundary and the render boundary so no deck surface can emit a line that
 * violates the invariant:
 *
 *   - `sanitizeText`   — normalise + strip control chars / ANSI escapes
 *   - `toTerminalLine` — the one-line form: newlines → ` ⏎ `, width-bounded
 *   - `toTerminalLines` — the wrapping form (split on newlines, each row
 *                        width-bounded) for surfaces that may render
 *                        multiple rows (#916 full wrapping)
 *   - `collapseToSpaces` — whitespace-collapses to ONE line (feeds the deck
 *                        row hint / live-view arg preview); the ` ⏎ ` newline
 *                        separator belongs to `toTerminalLine`, NOT here
 *
 * All functions are pure and synchronous (render hot path, 1 s cadence).
 */

import { truncateToWidth } from "@earendil-works/pi-tui";

/**
 * The visible separator `toTerminalLine` inserts where a newline used to be,
 * so multi-line tool results stay readable on one overlay row.
 */
export const NEWLINE_SEP = " ⏎ ";

// ANSI / control-char stripping is a plain character scanner (no regexes,
// so no control characters appear in the source at all): the scanner
// recognises ESC (0x1b) sequences — CSI (`[`), OSC (`]`), or a single
// following char — plus C1 CSI (0x9b `[`) the same way, and drops remaining
// C0/C1 code points (a lone 0x9b is a stray C1 char, dropped alone — the
// same shape the pre-#927 regex pipeline produced, where only `ESC [` was
// a CSI escape and a bare `9b` fell to the C0/C1 sweep).
const CODE_ESC = 0x1b;
const CODE_CSI_C1 = 0x9b;
const CODE_BEL = 0x07;

/**
 * Drop ANSI escape sequences and stray C0/C1 control characters from ONE line.
 *
 * Exported for the other reader of untrusted runner output that must judge the
 * bytes rather than their decoration (`work-driver-verify-env-fault.ts`): a
 * classifier that reads a line starting with an escape sees a different line
 * than the operator did, and the two readers of the same stream must not
 * disagree about what a row is. The contract a judgement-making caller relies
 * on: it is ONE left-to-right pass (no repeated slicing, so a line dense in
 * escapes costs its length and not its length squared), it recognises CSI to
 * ANY final byte in 0x40–0x7e (not only SGR `m`), OSC terminated by BEL or
 * `ESC \`, two-char escapes, and C1 — and it never drops `\n` or `\t`, since
 * the caller splits lines and may tab-align. `\r` IS dropped, which is why the
 * caller that judges a row asks of the raw line as well as the stripped one
 * (a progress overwrite puts the row after the last `\r`).
 */
export function stripAnsiAndControl(text: string): string {
  let out = "";
  // Bounded scan: each escape skip loop runs at most this many chars before
  // giving up — so a runaway payload (no terminator) can't make the scan
  // quadratic in pathological cases, only linearly longer by the cap.
  const SCAN_CAP = 256;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (
      ch === CODE_ESC ||
      (ch === CODE_CSI_C1 && (text.charCodeAt(i + 1) === 0x5b || text.charCodeAt(i + 1) === 0x5d))
    ) {
      const next = text.charCodeAt(i + 1);
      if (next === 0x5b) {
        // CSI: skip through the final byte (0x40–0x7e).
        let stopped = false;
        const limit = Math.min(i + 2 + SCAN_CAP, text.length);
        for (let j = i + 2; j < limit; j++) {
          if (text.charCodeAt(j) >= 0x40 && text.charCodeAt(j) <= 0x7e) {
            i = j;
            stopped = true;
            break;
          }
        }
        if (!stopped) i += 1; // cap hit: drop the escape introducer only
      } else if (next === 0x5d) {
        // OSC: skip until BEL or the ST sequence (ESC `\`).
        let stopped = false;
        const limit = Math.min(i + 2 + SCAN_CAP, text.length);
        for (let j = i + 2; j < limit; j++) {
          if (text.charCodeAt(j) === CODE_BEL) {
            i = j;
            stopped = true;
            break;
          }
          if (text.charCodeAt(j) === CODE_ESC && text.charCodeAt(j + 1) === 0x5c) {
            i = j + 1;
            stopped = true;
            break;
          }
        }
        if (!stopped) i += 1; // cap hit: drop the escape introducer only
      } else {
        // ESC + single char: drop both (also a lone ESC at end of string).
        i += 1;
      }
    } else if ((ch < 0x20 && ch !== 0x0a && ch !== 0x09) || (ch >= 0x7f && ch <= 0x9f)) {
      // Remaining C0 (except \n / \t, handled separately) and C1: drop.
    } else {
      out += text.charAt(i);
    }
  }
  return out;
}

/**
 * One line, terminal-safe, and judged on the bytes a person would have seen.
 *
 * The two consumers of untrusted runner text need the SAME line and cannot keep
 * two rules: the deck renders it (`toTerminalLine`), and the verify fault
 * classifier judges whether it names a failing test
 * (`work-driver-verify-env-fault.ts`) — a line the deck shows as a row and the
 * classifier reads as prose is the same defect either way. pi-tui keeps the
 * escapes it understands for their width, so the stripping has to be the
 * scanner's, applied once.
 *
 * The carriage return is the caller's question, not this function's: a runner
 * overwrites its progress line and puts its verdict after the last `\r`, so the
 * caller that judges a row asks of the LAST segment (what a terminal showed)
 * AND of the whole line, and a row found on either reading is a row. `segments`
 * says how many readings there were, so the caller can ask the second question
 * only when there is a second reading to ask.
 */
export function judgedLine(text: string): { line: string; segments: number } {
  return { line: stripAnsiAndControl(text), segments: 1 + countCarriageReturns(text) };
}

/** How many `\r` a line carries, in one pass (the caller needs the count, not the split). */
function countCarriageReturns(text: string): number {
  let n = 0;
  for (let i = text.indexOf("\r"); i >= 0; i = text.indexOf("\r", i + 1)) n++;
  return n;
}

/**
 * Sanitise untrusted text into terminal-safe characters:
 *
 *   - normalise `\r\n` / `\r` to `\n`;
 *   - replace tabs with single spaces;
 *   - strip ANSI escape sequences (CSI / OSC / other ESC sequences) — the
 *     text comes from child tool output and assistant text, NOT from the
 *     component's own theme styling;
 *   - strip remaining C0/C1 control characters (BEL, NUL, etc.).
 *
 * Deliberately does NOT touch `\n` — the row-shaping is the caller's call
 * (collapse vs split).
 */
export function sanitizeText(text: string): string {
  const normalised = text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  return stripAnsiAndControl(normalised).replaceAll("\t", " ");
}

/**
 * Width-bound a terminal-safe string with a visible ellipsis. Uses pi-tui's
 * `truncateToWidth`, so CJK / emoji wide characters are measured by
 * `visibleWidth`, not by char count. A ≤0 width yields an empty string, so
 * an over-full row can never overflow its budget.
 *
 * The input is BOUND before sanitising (O(width) instead of O(full string)
 * per render on huge rows): sanitising beyond the truncation point cannot
 * change the visible output — the ellipsis replaces everything after
 * `width` visible columns — and the `width * 4 + 64` headroom covers wide
 * characters (≤2 columns each) plus control characters that sanitising
 * strips entirely. (The result is re-sanitised, mirroring the
 * pre-truncation sanitise — the head can end mid-escape, which the plain
 * scanner cannot always complete on truncated input.)
 */
export function boundedLine(text: string, width: number): string {
  if (width <= 0) return "";
  const capped = text.length > width * 4 + 64 ? text.slice(0, width * 4 + 64) : text;
  return sanitizeText(truncateToWidth(sanitizeText(capped), width, "…"));
}

/**
 * One terminal-safe line, width-bounded. Newlines inside the text collapse
 * to the visible ` ⏎ ` separator (the live-view overlay's layout — one row
 * per event; #916 adds real wrapping via `toTerminalLines`). The result is
 * guaranteed: no `\n` / `\r` / control chars, `visibleWidth` ≤ `width`.
 */
export function toTerminalLine(text: string, width: number): string {
  return boundedLine(sanitizeText(text).replace(/\n+/g, NEWLINE_SEP), width);
}

/**
 * Multiple terminal-safe lines, each width-bounded, split on newlines of the
 * sanitised text. For surfaces that render a wrapped multi-line block
 * (#916) — every returned row independently satisfies the single-row
 * invariant `toTerminalLine` enforces.
 */
export function toTerminalLines(text: string, width: number): string[] {
  const rows = sanitizeText(text).split("\n");
  return rows.map((r) => (r.length === 0 ? " " : boundedLine(r, width)));
}

/**
 * Whitespace-collapse to a single line (the shape the deck roster hint and
 * the live-view arg preview already used, `replaceAll(/\s+/g, " ")`), with
 * the full sanitisation applied FIRST so control chars and ANSI escapes
 * cannot survive into the deck row or the overlay. The caller bounds the
 * length; the width-bound (CJK safety) is applied at render time by the
 * surface that knows its own column budget.
 */
export function collapseToSpaces(text: string): string {
  return sanitizeText(text).replaceAll(/\s+/g, " ").trim();
}

/**
 * The LIVE-BUFFER feed-time sanitisation, shared by the live-buffer
 * storage sites (dispatch-deck-live.ts and its feed module,
 * dispatch-deck-live-feed.ts; #1032): control-char/ANSI strip + newline
 * collapse to the ` ⏎ ` separator. The nested `tool_execution_start`
 * branch drifted from it (raw `JSON.stringify`, no sanitisation), so the
 * helper now lives here rather than being inlined.
 */
export function sanitizeForStorage(text: string): string {
  return sanitizeText(text).replace(/\n+/g, NEWLINE_SEP);
}
