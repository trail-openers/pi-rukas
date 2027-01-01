/**
 * lib/git-config-guard-harness — the shared rig the two #2880 registration files run on.
 *
 * The guard is judged in two files (`test-git-config-write-guard-registration.ts`
 * for the shipped hook in both entry sets,
 * `test-git-config-write-guard-mutants.ts` for the pre-fix shapes that must NOT
 * refuse), because each half is its own contract and neither should be read as
 * decoration around the other. What they share is this rig: a fake `ExtensionAPI`
 * that records `tool_call` handlers, a way to ask those handlers about one bash call
 * as Pi would, and the fixture's directory roles.
 *
 * Kept in `lib/` for the size cap is the wrong reason to share it; the right reason
 * is that a rig copied twice drifts, and a mutant row that quietly asks its question
 * a different way from the shipped row is a row that proves nothing.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { RefuseRow, TargetRole } from "./git-config-guard-tables.ts";
import { type GitConfigFixture, materialise } from "./git-config-guard-fixture.ts";
import { registerGitConfigWriteGuard } from "../../src/git-config-write-guard.ts";
import type { GuardContext } from "../../src/git-config-target.ts";
import { shippedExecutor } from "./git-config-guard-mutant.ts";
import type { FailureAccessor } from "./failure-accessor.ts";

/** A handler as Pi hands it: `(event, ctx) => {block?, reason?} | undefined`. */
export type ToolCallHandler = (event: unknown, ctx: unknown) => unknown;

/** The verdict of asking the registered handlers about one bash call. */
export interface Verdict {
  blocked: boolean;
  reason: string;
}

/** A minimal ExtensionAPI that records the `tool_call` handlers it is given. */
export function fakePi(): { pi: ExtensionAPI; handlers: ToolCallHandler[] } {
  const handlers: ToolCallHandler[] = [];
  const pi = {
    on: (event: string, handler: ToolCallHandler) => {
      if (event === "tool_call") handlers.push(handler);
    },
    registerTool: () => undefined,
    registerCommand: () => undefined,
  } as unknown as ExtensionAPI;
  return { pi, handlers };
}

/** The directory a row's bash call runs in. */
export function dirOf(role: TargetRole, fx: GitConfigFixture): string {
  // `--git-dir` is a location rather than a place to work, so such a row runs from the
  // checkout whose repository it names.
  return role === "gitdir" ? fx.main : fx[role];
}

/** Ask every registered handler about one bash call, and report the first refusal. */
export async function askHandlers(
  handlers: ToolCallHandler[],
  command: string,
  cwd: string,
): Promise<Verdict> {
  for (const h of handlers) {
    const r = (await h({ toolName: "bash", toolCallId: "t", input: { command } }, { cwd })) as
      | { block?: boolean; reason?: string }
      | undefined;
    if (r?.block === true) return { blocked: true, reason: r.reason ?? "" };
  }
  return { blocked: false, reason: "" };
}

/** Ask a row's command from its own fixture directory. */
export function askRow(
  handlers: ToolCallHandler[],
  row: RefuseRow | { command: string; cwd: TargetRole },
  fx: GitConfigFixture,
): Promise<Verdict> {
  return askHandlers(handlers, materialise(row.command, fx), dirOf(row.cwd, fx));
}

/** The context shape the hook takes, with the readiness seam the tests shorten. */
export type TestContext = GuardContext & { ready?: () => Promise<void> };

/**
 * A protected-checkout context resolved from `dir` by asking git, the way
 * `processCheckoutContext` does from the process's own directory.
 *
 * A test `chdir` is not a substitute: the extension's own module state, and every git
 * child, keep seeing the directory the process started in, so a hook whose checkout
 * came from a `chdir`-ed process judged the real host repository instead of the
 * fixture's.
 */
export function checkoutContext(dir: string): TestContext {
  const ask = shippedExecutor();
  let known: string | undefined;
  const settled = (async () => {
    const r = await ask("git", {
      argv: ["rev-parse", "--show-toplevel"],
      cwd: dir,
      env: {},
      timeout: 10_000,
      maxBuffer: 1024 * 1024,
    });
    known = r.stdout.trim();
  })();
  return { protectedRoot: () => known ?? "", ready: () => settled };
}

/**
 * Register the shipped hook against the fixture's main checkout: the same
 * registration the child block and the parent path make, with the protected root and
 * the executor named the way production names them.
 */
export function installShipped(fx: GitConfigFixture): {
  pi: ExtensionAPI;
  handlers: ToolCallHandler[];
} {
  const { pi, handlers } = fakePi();
  registerGitConfigWriteGuard(pi, {
    execFn: shippedExecutor(),
    context: checkoutContext(fx.main),
    cwd: fx.main,
  });
  return { pi, handlers };
}

/** Set env variables for the duration of `run`, restoring whatever was there before. */
export async function withEnv<T>(
  overrides: Record<string, string | undefined>,
  run: () => Promise<T>,
): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(overrides)) {
    saved.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await run();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

/** The failure counter a suite reports through: a non-zero count fails the file. */
export function counter(): {
  check: (ok: boolean, label: string) => void;
  failures: FailureAccessor<number>;
} {
  let failures = 0;
  return {
    check: (ok, label) => {
      if (ok) return;
      failures++;
      console.log(`✗ ${label}`);
    },
    failures: (() => failures) as FailureAccessor<number>,
  };
}
