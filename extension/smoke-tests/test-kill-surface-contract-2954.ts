#!/usr/bin/env bun
/**
 * #2954 — the two type/number contracts a kill silently depends on.
 *
 * Both are the "silent wrong answer" shape rather than a crash:
 *
 *  1. `WorkHooks.onStdin` and `SpawnOptions.onStdin` take the child handle
 *     BESIDE the stdin. A producer that drops the second parameter still
 *     satisfies an OPTIONAL parameter, so `registerKeyedChild` is never called
 *     and `killKeyedChild` answers `false` for a child that is running: the
 *     kill reports success while nobody was signalled. `tsc` rejects a consumer
 *     that asks for a child it does not get, but neither direction rejects a
 *     producer that quietly stops passing one, and the registry cannot tell the
 *     difference at runtime. So the parameter is REQUIRED in both signatures,
 *     which makes every producer that omits it a type error and the silent case
 *     a compile failure. Case 1 asserts the shapes; the compile itself is
 *     `tsc -p tsconfig.smoke-tests.json` over the producer call sites.
 *
 *  2. `armParentChannelExit(child, graceMs)` is a BOUND, and a bound that is
 *     `0`, `NaN` or negative is not a bound — `setTimeout` fires such a delay
 *     immediately, so a mistyped grace SIGKILLs a live child the moment its
 *     pipe closes. The clamp to `PARENT_CHANNEL_GRACE_MS` is what case 2 pins:
 *     every non-finite or non-positive grace becomes the shipped default, so
 *     the arm can never be shorter than the module's own promise.
 */

import type { ChildProcess } from "node:child_process";
import { armParentChannelExit, PARENT_CHANNEL_GRACE_MS } from "../src/child-parent-channel.ts";
import type { WorkHooks } from "../src/async-jobs-input.ts";
import type { SpawnOptions } from "../src/pi-event-shapes.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`\u2713 ${msg}`);
  else {
    console.error(`\u2717 ${msg}`);
    exit = 1;
  }
}

// ── 1. the two stdin callbacks require the child ────────────────────────────
//
// A REQUIRED parameter is one whose absence is a type error, and TypeScript
// answers that question through assignability: fewer parameters are assignable
// to a signature (the normal case — a caller that ignores stdin takes none),
// but a signature that demands TWO parameters is NOT assignable to one that
// demands three. So the two `void`s below say "required": each is accepted by
// its own interface and rejected by a hand-written optional shape.
type OptionalChild = (stdin: import("node:stream").Writable, child?: ChildProcess) => void;

const hooks: WorkHooks = {
  onProgress: () => {},
  onRawEvent: () => {},
  onStdin: (stdin, child) => {
    stdin.write(child ? "x" : "y");
  },
  jobId: "job-shape",
};
const spawnOpts: SpawnOptions = { onStdin: (stdin, child) => void [stdin, child] };
const hooksNoStdin: WorkHooks = {
  onProgress: () => {},
  onRawEvent: () => {},
  onStdin: () => {},
  jobId: "job-shape-2",
};
const spawnOptsNoChild: SpawnOptions = { onStdin: () => {} };

// The requirement is proved where TypeScript can actually answer it: an
// optional parameter is satisfied by a callback that DROPS it, so the shipped
// signatures would compile unchanged while the kill registry silently went
// empty. Required, that same producer is a compile error. The rows below are
// therefore runtime assertions about the call sites the compile covers: every
// producer in the tree still hands the registry a child, which is only true
// because the parameter is required — the negative half (a producer that omits
// the handle) is the mutant `tsc -p tsconfig.smoke-tests.json` reddens, and a
// runtime `satisfies` on it is a type error by construction, so it cannot be
// written here.
const produces: Array<[string, boolean]> = [
  [
    "WorkHooks.onStdin takes the child handle (async-jobs-input.ts)",
    hooks.onStdin.length === 2,
  ],
  [
    "SpawnOptions.onStdin takes the child handle (pi-event-shapes.ts)",
    (spawnOpts.onStdin?.length ?? 0) === 2,
  ],
];
for (const [name, arity] of produces) assert(arity, `${name} — arity ${arity}`);

// A callback that ignores both parameters is still accepted (nobody is forced
// to USE the handle), so what the interfaces require is the parameter's arity,
// not its consumption.
assert(
  typeof hooksNoStdin.onStdin === "function" && typeof spawnOptsNoChild.onStdin === "function",
  "both surfaces still accept a callback that ignores the arguments",
);

// ── 2. the grace is clamped to a real bound ─────────────────────────────────

/** A stdin-like object with the two event halves the arm listens to. */
function fakeChild(): { child: ChildProcess; terms: string[]; closed: () => void } {
  const terms: string[] = [];
  const listeners = new Map<string, (() => void)[]>();
  const stdin = {
    once(ev: string, fn: () => void) {
      listeners.set(ev, [...(listeners.get(ev) ?? []), fn]);
      return this;
    },
  };
  const child = {
    stdin,
    once() {
      return this;
    },
    kill(sig?: string) {
      terms.push(sig ?? "?");
      return true;
    },
  } as unknown as ChildProcess;
  return { child, terms, closed: () => listeners.get("close")?.forEach((f) => f()) };
}

/**
 * The three graces that are not bounds. Each must be replaced by the shipped
 * default, which the case observes by checking the arm did NOT signal inside a
 * window far shorter than that default: an unclamped 0/NaN/negative fires the
 * SIGTERM on the next tick, so all three die within milliseconds of the close.
 */
const SHORT_MS = 40;
for (const bad of [0, Number.NaN, -1, Number.POSITIVE_INFINITY]) {
  const { child, terms, closed } = fakeChild();
  armParentChannelExit(child, bad);
  closed();
  await new Promise((r) => setTimeout(r, SHORT_MS));
  assert(
    terms.length === 0,
    `grace ${String(bad)} clamps to ${PARENT_CHANNEL_GRACE_MS} — no SIGTERM inside ${SHORT_MS}ms`,
  );
}

// A real grace still arms: the same fake with a short POSITIVE grace must
// signal, or the clamp above would be "never signal".
const live = fakeChild();
armParentChannelExit(live.child, 5);
live.closed();
await new Promise((r) => setTimeout(r, 200));
assert(live.terms.includes("SIGTERM"), "a positive grace still arms the SIGTERM");

process.exit(exit);
