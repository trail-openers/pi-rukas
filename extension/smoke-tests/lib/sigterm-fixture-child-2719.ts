#!/usr/bin/env bun
/**
 * Issue #2719 AC2 — the leak child for `test-AC2-fixture-sweep-default-route.ts`.
 *
 * It writes two `generated-timing-*` files into the tracked fixtures directory and then
 * holds the event loop open forever, so the only thing that ends it is the signal the
 * parent sends. That is the point of it being a FILE rather than an inline `bun -e`
 * script: the routes under test are the runtime's signal dispositions, and a script whose
 * text the parent builds cannot be re-run byte-identically by a reviewer.
 *
 * THE NAMES COME FROM THE PARENT, they are not invented here. The smoke pool runs test
 * files in parallel and every process that calls `writeGenerated` installs an exit-time
 * sweep over the paths it wrote, so two children writing the same well-known name in the
 * shared fixtures directory means one arm's fixtures are reaped by a sibling job's sweep
 * before the parent gets to judge them. argv[4] carries the names the parent chose and
 * argv[3] is its per-parent token — `generated-timing-*` names carrying that token are
 * this arm's alone, so no sibling's sweep can name them. A name the child invented would
 * leave the parent unable to assert on what the child actually wrote, so an arm that
 * reaches here without two well-formed names from its parent exits rather than judging a
 * directory nothing wrote.
 *
 * WHAT THE MODES ARE, and why both are needed:
 *
 *   * `plain`  — installs no handler at all. This is the leak arm: SIGKILL reaches it,
 *                no hook runs, and the two fixtures stay in the directory. That leftover
 *                is the abandonment route #2719 is about, and the parent asserts it as a
 *                LEAK rather than as a cleanup.
 *   * `hooked` — installs exactly the hooks the shipped sweep installs (`exit`, plus
 *                `once` SIGTERM exiting 143), by IMPORTING the module that owns them.
 *                The parent SIGTERMs this arm and asserts the directory is clean, which
 *                is the distinction AC1's route list and AC5's disclosure both rest on:
 *                the routes an in-process hook can reach, against the one it cannot.
 *
 * THE ABANDONMENT CASE IS BOUNDED BY THE PARENT, NOT BY THIS CHILD. The hold below is a
 * timer, not `await new Promise<never>(() => {})`: a promise that never settles keeps the
 * event loop open past its parent, so a child whose parent was killed mid-arm is reparented
 * to init and burns a core until something outside this repository notices. But what makes
 * the parent's `!r.timedOut` verdict PASS rather than time out is the PARENT, not this
 * timer: under `await` the resolve is a microtask that runs regardless of the handle's
 * refcount, so `unref()` cannot drain the loop here, and the child falls through into a
 * never-settling promise that holds a core on its own. Measured on bun 1.4.5: an
 * unsignalled child of this shape is still alive at 8 s, and one with a plain ref'd timer
 * at the same spot is indistinguishable from it — what drains the loop is an unref'd timer
 * that is never awaited, which this line is not. What the timer DOES do is resolve at 8 s,
 * which ends the process and lets its own `exit` sweep clear the fixtures well inside the
 * parent's 10 s `EXIT_DEADLINE_MS` — that margin is the only reason `!r.timedOut` is a
 * meaningful row rather than a permanent red. So the timer is the hold and what ends the
 * process; the parent is what bounds and judges the case. The trade is that the arm can
 * only prove what it observes: the parent must report the signal as DELIVERED for a row to
 * report the signal as DELIVERED for a row to count, since a child nobody ever killed is
 * otherwise indistinguishable from one the parent killed.
 *
 * Sleeps are short and bounded; nothing here spawns, hangs unboundedly, or prints the
 * reporter's failure glyph. The child writes no reporter glyph either: it is the process
 * the parent judges, and its own stdout is not the evidence.
 */
import { rmSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { trackGenerated } from "./fixture-sweep.ts";
import { HERE, writeGenerated } from "./verify-loop-timing-harness.ts";

const FIXTURES = path.join(HERE, "fixtures", "verify-loop");
const mode = process.argv[2] ?? "plain";
/** The names, as the parent named them. A token-less argv[4] falls back to the plain
 * harness names, which is the shape that collides with a sibling job's sweep — reachable
 * only by hand, and the parent always passes both arguments. */
const NAMES = (process.argv[4] ?? "").split(",").filter(Boolean);

if (mode === "hooked") {
  // Registered BEFORE `trackGenerated`, and the order is the mechanism, not a preference.
  // bun dispatches a synchronous signal in registration order and the shipped sweep's own
  // SIGTERM handler ends the process (it must — a handler that only swept would leave the
  // run hanging for the pool's watchdog to pay a second grace). A handler registered AFTER
  // that one is never reached: the sweep exits the process before dispatch walks to it, and
  // a witness written there is a row that can never go green. Measured both ways on this
  // host: registered first the mark lands, registered last it does not.
  // Written to the scratch dir the parent names, as a FILE: bun discards a
  // `console.log` issued before `process.exit`, so stdout cannot witness this line.
  process.once("SIGTERM", () => {
    const mark = process.argv[3];
    if (mark) {
      try {
        writeFileSync(mark, "hooked\n");
      } catch {
        /* a scratch witness this host will not take is judged by the directory instead */
      }
    }
  });
  // The shipped owner: `trackGenerated` installs `process.on("exit")` plus `once`
  // SIGINT/SIGTERM on its first call, which is precisely the shape the harness gets from
  // `writeGenerated`. Registered before the writes so the list is non-empty at the moment
  // of the signal either way.
  for (const n of NAMES) trackGenerated(path.join(FIXTURES, n));
} else if (NAMES.length !== 2 || NAMES.some((n) => !/^generated-timing-.*\.ts$/.test(n))) {
  // The parent must be able to name what it judges. Missing, single or misshapen names
  // would make the leak arm judge a directory that nothing wrote, so this fails loudly
  // instead of running an arm on the wrong input.
  console.error(`sigterm-fixture-child-2719: parent must pass two generated-timing-*.ts names, got ${JSON.stringify(process.argv[4] ?? "")}`);
  process.exit(2);
} else if (mode !== "plain") {
  // An unknown mode is a caller bug, and silently running the `plain` arm would make the
  // leak assertion judge the wrong process. Fail loudly, and remove what was not written.
  for (const n of NAMES) {
    try {
      rmSync(path.join(FIXTURES, n), { force: true });
    } catch {
      /* never created on this path */
    }
  }
  console.error(`sigterm-fixture-child-2719: unknown mode ${JSON.stringify(mode)}`);
  process.exit(2);
}

// The leak itself: the same bytes the harness would have written, written here.
for (const n of NAMES) writeGenerated(n, 10);

/** How long the hold lasts: several times the parent's `HOLD_MS`, so during a normal run
 * the parent's signal always lands first and is what ends the child. It does NOT bound an
 * abandoned child — see the jsdoc: awaited, this timer only delays the fall-through into
 * the never-settling hold below, and the bound on that case is the parent's
 * `EXIT_DEADLINE_MS`. */
const PARENT_DEADLINE_MS = 8_000;

// Hold the event loop open until the parent's signal ends the child — see the jsdoc: a
// never-settling promise keeps a reparented child spinning on a core indefinitely, and no
// process in this repository can reap one whose name carries a dead parent's pid tag.
// `unref()` is kept for what it costs nothing to keep (it would let the process drain if
// this line were ever the last statement) and claims nothing: awaited, it changes nothing.
await new Promise<void>((resolve) => setTimeout(resolve, PARENT_DEADLINE_MS).unref?.());
