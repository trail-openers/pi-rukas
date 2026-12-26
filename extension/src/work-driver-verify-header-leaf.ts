/**
 * work-driver-verify-header-leaf — the Rust/cargo panic HEADER: the one
 * spelling that recognises it, the name it carries, and the per-thread id
 * normaliser that keeps identity stable across runs.
 *
 * Why a leaf, and why it is separate from `work-driver-verify-rust.ts`: every
 * panic decision in the verify layer — the table's `rust-panic` entry, the
 * anywhere-in-text recognizer, the quote veto, the excuse gate, the sameness key
 * and the containment side of `sharesAssertion` — asks the same question about
 * the same token run. The #2341 fix wave (H2) settled that the run has ONE
 * spelling; this module is where it is spelled, so a consumer imports it and can
 * never re-state it. The stream-scanning predicates that ASK it (the per-test
 * verdict correlation over a whole run) stay in `work-driver-verify-rust.ts`,
 * which imports the readers here, as does the table in
 * `work-driver-verify-shapes.ts`. Nothing here imports either of them: the
 * direction is one-way, which is what keeps the module graph a DAG.
 *
 * THE PER-THREAD ID, and why it belongs to the header's owner. A current cargo
 * prints `thread 'tests::failing_unit' (2271626) panicked at src/lib.rs:34:9:`
 * — an OS thread id between the quoted name and `panicked at`, on EVERY header
 * the toolchain prints (`main` and `worker-N` included), per-THREAD rather than
 * per-process, so it differs between two runs of the same failure. Two
 * consequences follow, and both are decided once, here:
 *
 *   - RECOGNITION tolerates it. Make it optional in one matcher only and the
 *     dialect is inert on a current toolchain: the header matches nothing, yet
 *     still opens like a header, so it is unparseable rather than absent — the
 *     name reads `undefined` and the sameness key reads `null`, and every gate
 *     that fails closed on those answers silently stops gating;
 *   - IDENTITY removes it, out of BOTH operands of every comparison. A key with
 *     the id stripped against a haystack that still carries it never contains
 *     each other, so the base excuse silently stops matching while a unit test
 *     on the key alone stays green. `stripRustPanicThreadIds` is therefore asked
 *     of the key AND of the haystack, by the one reader that compares them.
 *
 * The id is never part of a NAME, a KEY, or a CONTAINMENT haystack — and it is
 * never stripped from what the OPERATOR is shown: the published quote keeps the
 * bytes the run printed, because the id is where the operator looks up the
 * thread in the log.
 */

/** The header's opening token up to the quoted name. */
const RUST_PANIC_HEAD_SRC = String.raw`thread\s+'`;
/** The quoted test/thread name, quotes and all — the header's subject. */
const RUST_PANIC_NAME_BODY_SRC = String.raw`[^']+`;
/** …and the same name as group 1, which is the form every reader extracts. */
const RUST_PANIC_NAME_SRC = String.raw`(${RUST_PANIC_NAME_BODY_SRC})`;
/** cargo's per-thread id, `(2271626)`, between the name and `panicked at `. The
 * ID GAP is line-local (`[ \t]`, not `\s+`): the id sits inside one printed
 * line, and a `\s+` here would let a `(\d+)` from a FOLLOWING line weld onto the
 * name, so a record whose raw bytes carry no header could still match — and
 * strip — as one. The open's other separators are `\s+` and do cross newlines,
 * and the welded forms fail closed in both directions by different mechanisms:
 * with the id kept on the name's line and `panicked at` severed to the next,
 * the stripper's line-local gap leaves the id in place and no key contains it;
 * with `thread` severed from its quoted
 * name (`thread` newline `'a::t' (9) panicked at …`), the head `thread\s+'`
 * spans the newline and the stripper DOES strip — the fail-closed anchor there
 * is the surviving newline, which keeps the welded key out of containment with
 * any one-line header. */
const RUST_PANIC_ID_SRC = String.raw`(?:[ \t]+\(\d+\))?`;
/** The verb that separates the header's subject from its location. */
const RUST_PANIC_PANICKED_SRC = String.raw`panicked\s+at\s`;

/**
 * The header's opening token run — the ONE spelling every reader composes from
 * (`RUST_PANIC_RE`, `RUST_PANIC_GLOBAL_RE`, `RUST_PANIC_HEADER_FORM` and the
 * normaliser's `RUST_PANIC_ID_FORM_RE` below). Private to this module on
 * purpose: a consumer that imported the fragment could re-assemble it wrongly,
 * which is the drift the #2341 fix wave (H2) removed. Four literals spelling the
 * same token run is four answers to "is this a panic header", and the drift
 * between them is how a `warning:`-prefixed or record-lifted header ended up
 * neither vetoed as a quote nor gated as an excuse.
 */
const RUST_PANIC_OPEN_SRC = String.raw`${RUST_PANIC_HEAD_SRC}${RUST_PANIC_NAME_SRC}'${RUST_PANIC_ID_SRC}\s+${RUST_PANIC_PANICKED_SRC}`;

/** The header's location token — the separator-free run after `panicked at `. */
const RUST_PANIC_LOC_SRC = String.raw`\S+`;

/**
 * The header anchored at line start — what the failure table's `rust-panic`
 * shape entry asks, and what reads the test name out of a header the caller
 * already holds. A gate's own prefix (`warning:`, a timestamp, `[INFO]`, an
 * ANSI colour, the harness's record sentence) is NOT a panic header in this
 * position; {@link rustPanicHeaderIn} is the arm that sees through one.
 */
export const RUST_PANIC_RE = new RegExp(String.raw`^${RUST_PANIC_OPEN_SRC}${RUST_PANIC_LOC_SRC}`);

/** The test name a panic header carries, or `undefined` if it does not parse. */
export function rustPanicTestName(header: string): string | undefined {
  return RUST_PANIC_RE.exec(header)?.[1];
}
