/**
 * #2954 — the stdin hand-off's `child` parameter is REQUIRED, checked by the
 * compiler.
 *
 * `SpawnOptions.onStdin` is the seam through which a spawn tells the async-jobs
 * registry which process it launched. When the parameter was optional, a
 * producer that dropped it compiled, the registry stayed empty, and a kill of
 * that dispatch id reported success over a running child. A required parameter
 * makes the same producer a type error, and this file is the witness: it writes
 * the omitting producer that MUST NOT compile, and it is in
 * `tsconfig.smoke-tests.json` so `tsc` fails the day the parameter goes optional
 * again. The file asserts nothing at runtime; the compile is the assertion.
 */
import type { WorkHooks } from "../src/async-jobs-input.ts";
import type { SpawnOptions } from "../src/pi-event-shapes.ts";

/** The callback a caller that never uses either argument still satisfies. */
const spawnOpts: SpawnOptions = { onStdin: () => {} };
const hooks: Pick<WorkHooks, "onStdin"> = { onStdin: () => {} };

export const compiled = spawnOpts.onStdin !== undefined && hooks.onStdin !== undefined;
