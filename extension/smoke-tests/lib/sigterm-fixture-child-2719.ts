#!/usr/bin/env bun
/**
 * Issue #2719 AC2 — the leak child for `test-AC2-fixture-sweep-default-route.ts`.
 *
 * It writes two of the harness' own generated-fixture names into the tracked fixtures
 * directory and then holds the event loop open forever, so the only thing that ends it is
 * the signal the parent sends. That is the point of it being a FILE rather than an inline
 * `bun -e` script: the routes under test are the runtime's signal dispositions, and a
 * script whose text the parent builds cannot be re-run byte-identically by a reviewer.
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
 * Sleeps are short and bounded; nothing here spawns, hangs unboundedly, or prints the
 * reporter's failure glyph.
 */
import { rmSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { trackGenerated } from "./fixture-sweep.ts";
import { GENERATED, HERE, writeGenerated } from "./verify-loop-timing-harness.ts";

const FIXTURES = path.join(HERE, "fixtures", "verify-loop");
const mode = process.argv[2] ?? "plain";
const NAMES = [GENERATED.many[0] as string, GENERATED.many[1] as string];

if (mode === "hooked") {
  // The shipped owner: `trackGenerated` installs `process.on("exit")` plus `once`
  // SIGINT/SIGTERM on its first call, which is precisely the shape the harness gets from
  // `writeGenerated`. Registered BEFORE the writes so the list is non-empty at the moment
  // of the signal either way.
  for (const n of NAMES) trackGenerated(path.join(FIXTURES, n));
  process.once("SIGTERM", () => {
    // Written to the scratch dir the parent names, as a FILE: bun discards a
    // `console.log` issued before `process.exit`, so stdout cannot witness this line.
    const mark = process.argv[3];
    if (mark) {
      try {
        writeFileSync(mark, "hooked\n");
      } catch {
        /* a scratch witness this host will not take is judged by the directory instead */
      }
    }
  });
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

// Hold the event loop so only a signal ends the child. A timer would end it on its own
// and the parent would judge a clean end rather than a killed process.
await new Promise<never>(() => {});
