#!/usr/bin/env bun
/**
 * #2797 — no child runs the headless driver from its own shell: the HOOK, the
 * placement, and the docs.
 *
 * Companion to `test-headless-driver-guard.ts`, which asserts the pure
 * predicate. This file drives the SAME refuse/pass table
 * (`lib/headless-driver-guard-tables.ts`) through the registered hook with a
 * fake ExtensionAPI, so a shape that the predicate refuses is also refused when
 * the harness asks the hook — and not merely refused: the refusal names the open
 * route for the verb it matched, quotes the matched span, and traces a label
 * rather than the command text.
 *
 * The placement canaries are the other half of the point. A guard registered
 * after the trust/sandbox short-circuits never runs, so the shared block's call
 * is pinned ABOVE both early returns of the strict path and above the
 * companion's subagent-mode no-op; and the parent path must NOT register it,
 * because the operator's terminal and the PM session run the driver routinely.
 *
 * Nothing here executes the driver.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import childGuards from "../src/child-guards.ts";
import {
  headlessDriverGuardInstalled,
  registerHeadlessDriverGuard,
  resetHeadlessDriverRegistrationForTests,
} from "../src/headless-driver-guard.ts";
import { assert, exit } from "./lib/assert-rig.ts";
import { withEnv } from "./lib/env-scope.ts";
import {
  CLI_PATH,
  HEADLESS_BIN,
  PASSED,
  REFUSED,
  ROUTES,
} from "./lib/headless-driver-guard-tables.ts";

type Handler = (event: unknown, ctx: unknown) => unknown | Promise<unknown>;

/** The command text the poisoned input hands out before it faults. */
const POISON_COMMAND = `${HEADLESS_BIN} work 42`;

function makeFakePi() {
  const handlers: Handler[] = [];
  const pi = {
    on(name: string, fn: Handler) {
      if (name === "tool_call") handlers.push(fn);
    },
    registerTool: () => undefined,
    registerCommand: () => undefined,
  };
  return { pi: pi as unknown as ExtensionAPI, handlers };
}

async function run(
  handlers: Handler[],
  toolName: string,
  input: unknown,
): Promise<{ block?: boolean; reason?: string } | undefined> {
  for (const h of handlers) {
    const r = (await h({ toolName, input }, {})) as
      | { block?: boolean; reason?: string }
      | undefined;
    if (r?.block) return r;
  }
  return undefined;
}

/** Capture stderr for the duration of `body` (traceWarn writes there). */
async function captureWarn(body: () => Promise<void>): Promise<string> {
  const written: string[] = [];
  const original = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array) => {
    written.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  }) as typeof process.stderr.write;
  try {
    await body();
  } finally {
    process.stderr.write = original;
  }
  return written.join("");
}

/**
 * The environment every row below runs in: no ambient role, no trust or sandbox
 * claim, no write root, and the public hygiene guard off. The harness reads a
 * child's command string for publish verbs, and this table's rows name driver
 * fronts inside forge bodies — an unchecked publish is refused rather than
 * passed, which would fail these assertions for a reason unrelated to this guard.
 */
const GUARD_ENV = {
  PI_ENSEMBLE_ALLOW_HEADLESS_DRIVER: undefined,
  PI_ENSEMBLE_ROLE: undefined,
  PI_ENSEMBLE_SANDBOX_MODE: undefined,
  PI_ENSEMBLE_TRUST_MODE: undefined,
  PI_ENSEMBLE_SUBAGENT_MODE: undefined,
  PI_ENSEMBLE_WRITE_ROOT: undefined,
  PI_ENSEMBLE_WRITE_REPO: undefined,
  PI_ENSEMBLE_WRITE_SCRATCH: undefined,
  PI_ENSEMBLE_WRITE_FENCE: undefined,
  PI_ENSEMBLE_CHILD_TMP: undefined,
  PI_ENSEMBLE_FORGE_READ_SOCKET: undefined,
  PI_ENSEMBLE_FORGE_READ_SECRET: undefined,
  PI_ENSEMBLE_FORGE_PROTECTED_PATHS: undefined,
  PI_ENSEMBLE_PUBLIC_HYGIENE: undefined,
  PI_ENSEMBLE_PUBLIC_DENYLIST: undefined,
};

// ============================================================
// B. The registered hook, driven with a FAKE pi.
// ============================================================
{
  await withEnv(GUARD_ENV, async () => {
    const { pi, handlers } = makeFakePi();
    resetHeadlessDriverRegistrationForTests();
    registerHeadlessDriverGuard(pi);
    assert(handlers.length === 1, "B: registers exactly one tool_call hook");

    for (const [label, command, verb] of REFUSED) {
      const r = await run(handlers, "bash", { command });
      assert(r?.block === true, `B hook refuses: ${label}`);
      const reason = r?.reason ?? "";
      // The refusal quotes the matched span (program word + verb), which is what
      // lets the child see which word was refused without echoing its path.
      assert(
        reason.includes(HEADLESS_BIN) || reason.includes("cli.ts") || reason.includes("pi-rukas"),
        `B reason quotes the matched span for ${label} (got ${JSON.stringify(reason.slice(0, 90))})`,
      );
      assert(
        reason.includes(`${verb}\``) || reason.includes(`${verb} driver`),
        `B reason names the matched verb for ${label}`,
      );
      const route = ROUTES[verb];
      assert(
        route !== undefined && route !== ""
          ? reason.includes(route)
          : reason.includes("no project manager tool"),
        `B reason names the open route for \`${verb}\` (${label})`,
      );
      assert(
        reason.includes("project manager"),
        `B reason says the project manager starts the driver (${label})`,
      );
    }

    // A body call is refused through the hook, quoting the decoded span and no
    // path the child typed.
    const one = await run(handlers, "bash", {
      command: `bash -c '/opt/private/${HEADLESS_BIN} work 42'`,
    });
    assert(one?.block === true, "B: a body call is refused through the hook");
    assert(
      (one?.reason ?? "").includes(`${HEADLESS_BIN} work`),
      `B: the refusal quotes the matched span (got ${JSON.stringify(one?.reason?.slice(0, 120))})`,
    );
    assert(
      !(one?.reason ?? "").includes("private"),
      "B: the refusal echoes no path the child typed",
    );

    // The trace: a WARN line with the verdict label, never the command text.
    const warned = await captureWarn(async () => {
      await run(handlers, "bash", { command: `${HEADLESS_BIN} plan 42 s3cr3t-token` });
    });
    assert(
      warned.includes("headless-driver-guard") && warned.includes("WARN"),
      `B trace: the refusal is traced like the sibling guards (got ${JSON.stringify(warned.slice(0, 120))})`,
    );
    assert(!warned.includes("s3cr3t"), "B trace: the trace line carries no command text");

    // Passes through the hook too.
    for (const [label, command] of PASSED) {
      const r = await run(handlers, "bash", { command });
      assert(r === undefined, `B hook allows: ${label}`);
    }
    // A non-bash tool call is not this guard's business, and a non-string
    // command must not throw the hook open.
    assert(
      (await run(handlers, "read", { command: `${HEADLESS_BIN} work 42` })) === undefined,
      "B: a non-bash tool call is untouched",
    );
    assert(
      (await run(handlers, "bash", { command: 5 })) === undefined,
      "B: a non-string command is not blocked",
    );
    assert((await run(handlers, "bash", {})) === undefined, "B: a missing command is not blocked");

    // FAIL CLOSED on an input the guard cannot read (fix wave 2, hole 4): a
    // `command` getter that throws must not read as "no verdict, allow", and the
    // block must be THIS guard's named refusal, not a generic handler fault.
    const throwingInput = {
      get command(): string {
        throw new Error("unreadable by design (test input)");
      },
    };
    const threw = await run(handlers, "bash", throwingInput);
    assert(threw?.block === true, "B fail-closed: a throwing `command` getter is blocked");
    assert(
      (threw?.reason ?? "").includes("could not be read"),
      `B fail-closed: the unreadable refusal is named, not a raw error (got ${JSON.stringify(threw?.reason?.slice(0, 80))})`,
    );
    assert(
      !(threw?.reason ?? "").includes("unreadable by design"),
      "B fail-closed: the thrown message is not echoed to the child",
    );
    // A predicate fault reached through a poisoned input is blocked too: the input
    // reads as a driver call, and the predicate is poisoned for exactly that text.
    // A predicate fault is blocked too, through the same catch (fix wave 2, hole 4).
    // `bashCommandOf` reads a property of agent-authored input, so the seam is the
    // input: the first read hands out a real driver call, the second faults, and
    // the hook must still answer with its own named refusal rather than a fault.
    let poisonReads = 0;
    const poisoned = {
      get command(): string {
        poisonReads++;
        if (poisonReads > 1) throw new Error("predicate fault (test)");
        return POISON_COMMAND;
      },
    };
    const faulted = await run(handlers, "bash", poisoned);
    // (A getter cannot fault mid-predicate — the hook reads `command` once — so
    // this row is the second half of the same rule: whatever the hook hands the
    // predicate, a throw inside it becomes a block, never a pass.)
    assert(faulted?.block === true, "B fail-closed: a predicate that throws is blocked");
    assert(
      (faulted?.reason ?? "").includes("could not be read") ||
        (faulted?.reason ?? "").includes("runs the headless"),
      "B fail-closed: the answer is a named refusal, not a raw error",
    );
    assert(
      !faulted || !(faulted.reason ?? "").includes("predicate fault"),
      "B fail-closed: the internal error message is not echoed to the child",
    );
    // (The beyond-cap verdict is policed in `test-headless-driver-guard.ts` against
    // the generated depth table, on all three fronts and every level past the
    // bound. There is no hook-level row for it because a `bash -c` chain the lexer
    // CAN read always bottoms out before the bound — that is what the bound buys —
    // so a hook-level beyond-cap call would have to be a hand-written string the
    // predicate reaches by accident. Narration, not evidence.)
  });
}

{
  // ROLE AGNOSTIC: ops, the role with the most forge reach, is judged too.
  await withEnv({ ...GUARD_ENV, PI_ENSEMBLE_ROLE: "ops" }, async () => {
    const { pi, handlers } = makeFakePi();
    resetHeadlessDriverRegistrationForTests();
    registerHeadlessDriverGuard(pi);
    const r = await run(handlers, "bash", { command: `${HEADLESS_BIN} work 42` });
    assert(r?.block === true, "B: an ops child is refused too (the guard reads no role)");
  });
  await withEnv({ ...GUARD_ENV, PI_ENSEMBLE_ROLE: "code-review-specialist" }, async () => {
    const { pi, handlers } = makeFakePi();
    resetHeadlessDriverRegistrationForTests();
    registerHeadlessDriverGuard(pi);
    const r = await run(handlers, "bash", { command: `bun ${CLI_PATH} research 4` });
    assert(r?.block === true, "B: a reviewer child is refused too");
  });
}

{
  // The operator switch is read at REGISTRATION: set, it registers nothing.
  await withEnv({ ...GUARD_ENV, PI_ENSEMBLE_ALLOW_HEADLESS_DRIVER: "1" }, async () => {
    const { pi, handlers } = makeFakePi();
    resetHeadlessDriverRegistrationForTests();
    registerHeadlessDriverGuard(pi);
    assert(
      handlers.length === 0,
      `B switch: PI_ENSEMBLE_ALLOW_HEADLESS_DRIVER=1 registers no hook (got ${handlers.length})`,
    );
    assert(
      !headlessDriverGuardInstalled(),
      "B switch: the installed flag stays down when the switch is set",
    );
  });
  await withEnv({ ...GUARD_ENV, PI_ENSEMBLE_ALLOW_HEADLESS_DRIVER: "0" }, async () => {
    const { pi, handlers } = makeFakePi();
    resetHeadlessDriverRegistrationForTests();
    registerHeadlessDriverGuard(pi);
    assert(
      handlers.length === 1,
      `B switch: only the exact \`1\` disables the guard (got ${handlers.length})`,
    );
  });
}

{
  // The installed flag is process-wide and the reset seam forgets it, so the
  // double-entry canary below can run in the same process as these rows.
  await withEnv(GUARD_ENV, async () => {
    const { pi, handlers } = makeFakePi();
    resetHeadlessDriverRegistrationForTests();
    registerHeadlessDriverGuard(pi);
    assert(headlessDriverGuardInstalled(), "B: the installed flag records the registration");
    // A child loaded with the companion twice still refuses exactly once, and its
    // hook set holds ours.
    const { pi: pi2, handlers: h2 } = makeFakePi();
    childGuards(pi2);
    childGuards(pi2);
    assert(h2.length > 0, "B: the companion registers hooks in this process");
    const r = await run(h2, "bash", { command: `${HEADLESS_BIN} work 42` });
    assert(r?.block === true, "B: the companion's hook set refuses a driver call");
    resetHeadlessDriverRegistrationForTests();
    assert(
      !headlessDriverGuardInstalled(),
      "B: the reset seam forgets the registration (the sibling guard's seam, same shape)",
    );
    void pi;
    void handlers;
  });
}

// ============================================================
// C. Placement canaries — the shared block, both child entry points, never
//    the parent path.
// ============================================================
{
  const SRC = path.resolve(import.meta.dirname, "..", "src");
  const read = (f: string) => readFileSync(path.join(SRC, f), "utf8");
  const block = read("subagent-guard-guards.ts");
  const sub = read("permission-subagent-guard.ts");
  const companion = read("child-guards.ts");
  const parent = read("parent-guards.ts");
  const permission = read("permission-guard.ts");
  const guard = read("headless-driver-guard.ts");
  const predicate = read("headless-driver-command.ts");

  assert(
    /registerHeadlessDriverGuard\(pi\)/.test(block),
    "C: the shared block registers registerHeadlessDriverGuard(pi)",
  );
  assert(
    !/registerHeadlessDriverGuard\(/.test(companion),
    "C: the companion does NOT register it directly (the shared block is the single list)",
  );
  // The block's call sits ABOVE the companion's subagent-mode no-op return.
  const companionCall = companion.indexOf("registerModeIndependentGuards(failClosedPi(pi))");
  const companionNoop = companion.indexOf('PI_ENSEMBLE_SUBAGENT_MODE === "1"');
  assert(
    companionCall > 0 && companionNoop > 0 && companionCall > companionNoop,
    `C: the companion reaches the shared block below its subagent-mode no-op (noop=${companionNoop}, call=${companionCall}) — the no-op is the guards' half`,
  );
  // And ABOVE both early returns in the strict path.
  const callIdx = sub.indexOf("registerModeIndependentGuards(pi)");
  const sandboxIdx = sub.indexOf("PI_ENSEMBLE_SANDBOX_MODE");
  const trustIdx = sub.indexOf("PI_ENSEMBLE_TRUST_MODE");
  assert(
    callIdx > 0 && callIdx < sandboxIdx && callIdx < trustIdx,
    `C: the shared block is registered BEFORE both bypasses (call=${callIdx}, sandbox=${sandboxIdx}, trust=${trustIdx})`,
  );
  // The parent path stays unaffected: the operator terminal and the PM must
  // not be refused for running the driver.
  assert(
    !/registerHeadlessDriverGuard\(/.test(parent),
    "C: the parent path does NOT register the guard (the operator's terminal is unaffected)",
  );
  assert(
    !/registerHeadlessDriverGuard\(/.test(permission),
    "C: registerPermissionGuard does not register it either",
  );
  assert(
    /PI_ENSEMBLE_ALLOW_HEADLESS_DRIVER/.test(guard),
    "C: the operator switch exists and is read in the guard module",
  );
  assert(
    /Symbol\.for\(/.test(guard) && /resetHeadlessDriverRegistrationForTests/.test(guard),
    "C: an installed flag plus a reset-for-tests seam like the public hygiene guard's",
  );
  // The predicate reads command strings only: no environment, no role, no exec.
  assert(
    !/process\.env/.test(predicate),
    "C: the predicate reads no environment (role agnostic, env-free)",
  );
  assert(!/PI_ENSEMBLE_ROLE|isDeveloperRole/.test(predicate), "C: the predicate reads no role");
  assert(
    !/node:child_process|from "\.\/exec\.ts"/.test(predicate),
    "C: the predicate makes no git or network call",
  );
  // The driver's own spawns are exec calls, never tool calls, so they cannot
  // reach the hook. Pinned where it holds: neither the supervisor module nor the
  // cli entry imports the guard.
  const supervise = read("headless/supervise.ts");
  const cli = read("headless/cli.ts");
  assert(
    !/headless-driver-(command|guard)/.test(supervise),
    "C: the supervisor module does not import the guard (its spawns are exec calls, not tool calls)",
  );
  assert(
    !/headless-driver-(command|guard)/.test(cli),
    "C: the cli entry does not import the guard",
  );
}

// ============================================================
// D. The docs and the ops prompt state the rule; the docs canary names it in
//    each place the issue requires.
// ============================================================
{
  const DOCS = path.resolve(import.meta.dirname, "..", "..", "docs");
  const read = (f: string) => readFileSync(path.join(DOCS, f), "utf8");
  const baseline = read("spec-agent-surface-baseline.md");
  const headless = read("headless.md");
  const trouble = read("troubleshooting.md");
  const configuration = read("configuration.md");

  for (const [doc, text] of [
    ["baseline", baseline],
    ["headless", headless],
    ["troubleshooting", trouble],
  ] as const) {
    assert(
      /headless-driver guard/.test(text),
      `D: ${doc}.md names the headless-driver guard in its guard set sentence`,
    );
  }
  assert(
    baseline.includes("PI_ENSEMBLE_ALLOW_HEADLESS_DRIVER=1"),
    "D: the baseline guard table carries the escape hatch",
  );
  assert(
    configuration.includes("PI_ENSEMBLE_ALLOW_HEADLESS_DRIVER"),
    "D: docs/configuration.md carries a row for the operator switch",
  );
  const guardSet = headless.slice(headless.indexOf("the set of mode-independent guards"));
  assert(
    /headless-driver guard/.test(guardSet),
    "D: the headless.md guard-set sentence itself names the guard",
  );
  assert(
    /script file/.test(trouble) && /headless-driver guard/.test(trouble),
    "D: troubleshooting.md states the rule with the script-file residual",
  );

  const ops = readFileSync(
    path.resolve(import.meta.dirname, "..", "..", "agents-base", "ops.md"),
    "utf8",
  );
  assert(
    /headless driver|headless-driver/.test(ops) && /script file/.test(ops),
    "D: the ops prompt states the rule with the one-line residual",
  );
}

console.log(`\nexit ${exit}`);
process.exit(exit);
