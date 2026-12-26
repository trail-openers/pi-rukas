/**
 * work-driver-cap-checkpoint-typecheck — the one spelling of the typecheck
 * command the driver prescribes (#1414/#1118).
 */

/**
 * #1414/#1118 — the ONE spelling of a typecheck command, and it names the
 * compiler rather than an alias that resolves it.
 *
 * `bun x tsc` does NOT mean "the project's tsc". Bun's x (like `npx`) walks a
 * resolution chain that can answer with something other than the pinned
 * dependency, and on the host this ticket was filed from it answered with a
 * GLOBAL TypeScript 7: the invocation printed its usage and exited 0, so the
 * driver's typecheck gate was a NO-OP that reported every tree as typechecking.
 * The same alias is why the checkpoint used to accuse good code of being broken
 * (#1414 round 1: no hyphenless launcher alias on PATH at all, plus the
 * `--no-emit` flag that is
 * not a tsc flag).
 *
 * So the command spells the compiler as a PATH under the package's own
 * dependency directory. Nothing in it is looked up: no launcher, no hyphenless
 * alias, no `tsc` on PATH, no npx-style cache. `node` is the one name that must
 * resolve, and the sandbox image installs node as a prerequisite. The file it
 * runs is
 * the real CLI shipped by the `typescript` devDependency, so the version that
 * answers is the version `extension/package.json` pins — which is the whole
 * point: a gate cannot pass a tree by running a compiler the project does not
 * have.
 *
 * Written as a bare relative path because every call site runs it with cwd =
 * the `extension/` directory (`.pi/verify-cmd*` `cd extension` first).
 */
const LOCAL_TSC = "node node_modules/typescript/bin/tsc";

/**
 * #1414/#1118 — the same compiler, spelled for the project's `.pi/verify-cmd*`
 * files and any prose site that prescribes a typecheck. One exported string so
 * the tier files, this constant and the docs cannot each keep their own idea
 * of what "run the typecheck" means; the launcher gate in smoke-tests asserts
 * the tier files use exactly this prefix.
 */
export const LOCAL_TSC_CMD = LOCAL_TSC;
