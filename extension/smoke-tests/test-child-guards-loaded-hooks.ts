/**
 * test-child-guards-loaded-hooks.ts — the LOADED hook set of the child-guards
 * companion (#926), split out of `test-child-guards-extension.ts` along the seam
 * of one mechanism per file (AGENTS.md §12: split, never compress).
 *
 * `test-child-guards-extension.ts` keeps the structural half (the exact guard
 * set, the argv shape, the pre-spawn preflight); this file drives the hooks the
 * companion actually installs — how many, what they refuse, that a throwing
 * handler fails closed rather than letting a command through, and that the
 * companion's guard HOOKS all stand down under PI_ENSEMBLE_SUBAGENT_MODE=1
 * (where the full pi-rukas extension registers the same guards and a second set
 * would double-run the merge guard's gh/git exec chain). The companion is not
 * hook-only: it is also the single owner of the `forge_read` tool (#2160), which
 * it registers whenever this child can use the tool — a stripped role with a
 * parent-served broker socket — see the tool rows and section 5 below.
 *
 * Env pins go through `withEnv`, which restores exactly what was there
 * (including an absent variable), so nothing leaks into the next test file.
 * The counted cases pin `PIN_CHILD` the way `test-write-fence-hook.ts` does:
 * the companion's hook set is scoped two ways over and above the guards —
 * `PI_ENSEMBLE_ROLE` (the #1113 push ban and the #2140 reviewer bash bound)
 * and `PI_ENSEMBLE_WRITE_ROOT` (the #1655 fence registers its own `tool_call`
 * hook whenever the dispatch set a root) — and a process this test happens to
 * run inside carries all three, which shifts every count and leaves a hook
 * behind under `PI_ENSEMBLE_SUBAGENT_MODE=1`. The #2200 per-child temp root
 * (`PI_ENSEMBLE_CHILD_TMP`) is pinned too: a child of a real dispatch carries
 * it, and a count that only holds with the whole `WRITE_FENCE_ENV` set cleared
 * is a count that says nothing about the guards.
 *
 * The two hooks that survive the subagent-mode no-op are the #1655 write fence
 * and the #2200 deletion rule: the full pi-rukas extension never registers
 * either, so for a strict/headless child this companion is their only
 * registration site, and a second one would double-refuse. The counted set is
 * therefore the mode-independent guards plus those two, and the no-op count is
 * exactly those two — pinned so a guard that moved above or below the
 * no-op shows up here rather than as a silent shift.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import childGuards, { failClosedPi } from "../src/child-guards.ts";
import { registerMergeGuard } from "../src/merge-guard.ts";
import { withEnv } from "./lib/env-scope.ts";
import { assert } from "./merge-guard-helpers.ts";
import { type Handler, dispatch, makeFakePi } from "./test-child-guards-helpers.ts";

let exit = 0;
function check(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

// Every count below is only stable with the whole role- and fence-scoped set
// cleared: the guards are role-scoped in two places and the fence registers on
// the write root alone, so an ambient developer dispatch environment (role and
// root both set, as a /work child's shell has them) adds two hooks to each.
const PIN_CHILD = {
  PI_ENSEMBLE_ROLE: undefined,
  PI_ENSEMBLE_ALLOW_CLAUDE_AUTH: undefined,
  PI_ENSEMBLE_SUBAGENT_MODE: undefined,
  PI_ENSEMBLE_TRUST_MODE: undefined,
  PI_ENSEMBLE_SANDBOX_MODE: undefined,
  PI_ENSEMBLE_WRITE_ROOT: undefined,
  PI_ENSEMBLE_WRITE_REPO: undefined,
  PI_ENSEMBLE_WRITE_SCRATCH: undefined,
  PI_ENSEMBLE_WRITE_FENCE: undefined,
  PI_ENSEMBLE_CHILD_TMP: undefined,
  // #2160 — the tool's registration is gated on the broker pair the parent
  // hands down (its path AND its per-child secret), so a count is only stable
  // with an ambient pair cleared too.
  PI_ENSEMBLE_FORGE_READ_SOCKET: undefined,
  PI_ENSEMBLE_FORGE_READ_SECRET: undefined,
  // #2638 — the forge read guard registers in every mode and refuses whenever it
  // was handed no harness-owned protected set, so a count is only stable with an
  // ambient set cleared too. Without this, a /work child's own protected set leaks
  // into the rows below and the loaded hooks start refusing ordinary commands.
  PI_ENSEMBLE_FORGE_PROTECTED_PATHS: undefined,
};

/** The env of a helper child whose parent DID serve a forge-read broker. */
const PIN_FORGE_CHILD = {
  ...PIN_CHILD,
  PI_ENSEMBLE_ROLE: "developer",
  PI_ENSEMBLE_FORGE_READ_SOCKET: "/tmp/pi-rukas-forge-read-test/broker.sock",
  PI_ENSEMBLE_FORGE_READ_SECRET: "0123456789abcdef".repeat(4),
  // The set the parent hands a stripped child, as one harness-owned string. These
  // paths are FAKE: no row below reads them, and the guard never prints one.
  PI_ENSEMBLE_FORGE_PROTECTED_PATHS: "/operator/.config/gh:/operator/.config/glab-cli",
};

// ============================================================
// 1. Loading with no SUBAGENT_MODE: the mode-independent guards, the one
//    tool, no commands.
// ============================================================
await withEnv(PIN_CHILD, async () => {
  const fake = makeFakePi();
  childGuards(fake as unknown as ExtensionAPI);
  const n = fake.handlers.tool_call?.length ?? 0;
  check(
    n === 14,
    `registers exactly 14 tool_call hooks (the mode-independent guards incl. #1105 review-accept, #1113 developer-push, #1666 vipune-write, the Claude-auth guard, #2381 broadcast-kill, #1788 public-hygiene, #2140 reviewer-bash-timeout, the #2638 forge-config read guard, the #2797 headless-driver guard and the #2880 shared-git-config write guard, plus the #1655 write fence and the #2200 deletion rule; oo-rewrite excluded; got ${n})`,
  );
  // A child with no broker socket gets no tool at all — the tool's registration
  // and its activation share one predicate, so the always-refuses state is not
  // reachable (section 5 pairs the two halves).
  check(
    fake.registeredTools.length === 0,
    `registers no tool without a parent broker socket (got ${JSON.stringify(fake.registeredTools)})`,
  );
  check(fake.registeredCommands.length === 0, "registers no commands");
});

// ============================================================
// 2. The loaded hooks refuse the merge (no ledger → gh pr view fails →
//    refused) and issue creation, and leave a read alone.
// ============================================================
await withEnv(PIN_CHILD, async () => {
  const fake = makeFakePi();
  childGuards(fake as unknown as ExtensionAPI);
  const merge = await dispatch(fake, "bash", "gh pr merge 5 --squash");
  const m = merge as { block?: boolean; reason?: string } | undefined;
  check(m?.block === true, "loaded hooks refuse `gh pr merge 5 --squash` (no ledger → refused)");
  check(
    m && m.reason !== undefined && m.reason.length > 0,
    "the merge refusal carries a reason (fail-closed message)",
  );

  const issue = await dispatch(fake, "bash", "gh issue create -t x");
  const i = issue as { block?: boolean } | undefined;
  check(i?.block === true, "loaded hooks refuse `gh issue create -t x`");

  const view = await dispatch(fake, "bash", "gh pr view 5");
  check(view === undefined, "loaded hooks ignore `gh pr view 5` (a read stays open)");

  const auth = await dispatch(fake, "bash", "claude auth logout");
  check((auth as { block?: boolean })?.block === true, "loaded hooks refuse `claude auth logout`");

  // #2381 — the uid-wide signal is refused by the loaded set, a pid kill is not.
  const broadcast = (await dispatch(fake, "bash", "kill -TERM -1")) as { block?: boolean } | undefined;
  check(broadcast?.block === true, "loaded hooks refuse `kill -TERM -1` (#2381 broadcast-kill guard)");
  const targeted = await dispatch(fake, "bash", "kill -TERM 1234");
  check(targeted === undefined, "loaded hooks leave `kill -TERM 1234` alone");
});

// ============================================================
// 2a. Fail-closed wrapper (#926 fix round): a guard whose tool_call handler
//     THROWS must never let a command through — Pi's emitToolCall has no
//     per-handler try/catch, so the companion wraps the guard pi with
//     failClosedPi and a thrown handler becomes a { block: true, reason }
//     refusal, not an aborted turn.
// ============================================================
await withEnv(PIN_CHILD, async () => {
  const makeWrapped = (behaviour: "throw" | "block" | "inert") => {
    const handlers: Handler[] = [];
    const spyPi = {
      on(event: string, fn: Handler) {
        if (event === "tool_call") handlers.push(fn);
      },
    } as unknown as ExtensionAPI;
    const underlying: Handler = () => {
      if (behaviour === "throw") throw new Error("boom");
      if (behaviour === "block") return { block: true, reason: "inner" };
      return undefined;
    };
    failClosedPi(spyPi).on("tool_call", underlying);
    return handlers;
  };

  const throwing = makeWrapped("throw");
  const results = await Promise.all(throwing.map((h) => h("x", {})));
  check(
    results.length === 1 &&
      (results[0] as { block?: boolean })?.block === true &&
      /boom/.test((results[0] as { reason?: string })?.reason ?? ""),
    "fail-closed: a throwing guard → block with the reason naming the error, never a rethrow",
  );

  const blocking = makeWrapped("block");
  const rBlock = await Promise.all(blocking.map((h) => h("x", {})));
  check(
    rBlock.length === 1 && (rBlock[0] as { block?: boolean })?.block === true,
    "fail-closed: a well-behaved guard's refusal passes through unchanged",
  );

  const inert = makeWrapped("inert");
  const rInert = await Promise.all(inert.map((h) => h("x", {})));
  check(
    rInert.every((res) => res === undefined),
    "fail-closed: a no-op handler still returns undefined (the wrapper only converts thrown errors)",
  );
});

// ============================================================
// 2b. The merge refusal through the GUARD'S OWN EXEC SEAM (stubbed): no
//     ledger → gh pr view fails → refused. Same hook body the companion
//     registers, driven offline as test-merge-guard.ts drives it.
// ============================================================
{
  const stubExec = async (cmd: string): Promise<{ stdout: string }> => {
    if (cmd.includes("gh pr view")) throw new Error("gh: no pull requests found (stub: no ledger)");
    return { stdout: "" };
  };
  const fake = makeFakePi();
  registerMergeGuard(fake as unknown as ExtensionAPI, { execFn: stubExec as never });
  const merge = await dispatch(fake, "bash", "gh pr merge 5 --squash");
  const m = merge as { block?: boolean; reason?: string } | undefined;
  check(m?.block === true, "merge guard (stubbed exec, no ledger) refuses a merge");
  check(
    m?.reason !== undefined && m.reason.length > 0,
    "the stubbed-exec refusal is fail-closed with a named reason",
  );
}

// ============================================================
// 3. Destructive git: the refused-example from the destructive guard's own
//    test, reached through the companion's hook set.
// ============================================================
await withEnv(PIN_CHILD, async () => {
  const fake = makeFakePi();
  childGuards(fake as unknown as ExtensionAPI);
  const r = await dispatch(fake, "bash", "git reset --hard");
  check((r as { block?: boolean })?.block === true, "loaded hooks refuse `git reset --hard`");
  const ok = await dispatch(fake, "bash", "git status --porcelain");
  check(ok === undefined, "loaded hooks allow `git status --porcelain` (a read stays open)");
});

// ============================================================
// 4. NO-OP: PI_ENSEMBLE_SUBAGENT_MODE=1 → zero guard hooks registered. The
//    tool is NOT part of the no-op: one owner per process (#2382) — the
//    companion registers `forge_read` in every mode and the forwarded extension
//    registers none, so a strict child loads both entry points and still counts
//    exactly one.
// ============================================================
await withEnv(
  { ...PIN_FORGE_CHILD, PI_ENSEMBLE_SUBAGENT_MODE: "1" },
  async () => {
    const fake = makeFakePi();
    childGuards(fake as unknown as ExtensionAPI);
    const n = fake.handlers.tool_call?.length ?? 0;
    check(
      n === 1,
      `no-op under PI_ENSEMBLE_SUBAGENT_MODE=1: only the #2200 deletion rule survives (the guards no-op, the fence has no root here; got ${n})`,
    );
    check(
      fake.registeredTools.length === 1 && fake.registeredTools[0] === "forge_read",
      `no-op still registers forge_read and nothing else (got ${JSON.stringify(fake.registeredTools)})`,
    );
    check(
      fake.registeredCommands.length === 0,
      "no-op registers no commands (the guard no-op is not a tool/command no-op)",
    );
  },
);

// ============================================================
// 5. #2160 — the tool's REGISTRATION and its ACTIVATION are one predicate.
//    A child that gets the tool can always reach a broker; a child that cannot
//    is never offered it. Ops is the negative arm: it keeps its own login, so
//    the spawn never gives it a socket and the companion never registers the
//    tool (agents.json does not grant it either).
// ============================================================
await withEnv(PIN_FORGE_CHILD, async () => {
  const fake = makeFakePi();
  childGuards(fake as unknown as ExtensionAPI);
  const n = fake.handlers.tool_call?.length ?? 0;
  // Thirteen, not section 1's fourteen: this env names `developer`, so the #2200
  // deletion rule's `ops` cwd carve-out is off and the #1655 fence self-gates off
  // (no `PI_ENSEMBLE_WRITE_ROOT`), leaving the mode-independent guards plus the
  // deletion rule. The control below is the load-bearing half: the same env with
  // a write root MUST add a hook, so this number cannot be reached by the fence
  // or the deletion rule quietly failing to register.
  check(
    n === 13,
    `a stripped child with a broker socket registers the guards plus the #2200 deletion rule (got ${n})`,
  );
  await withEnv({ ...PIN_FORGE_CHILD, PI_ENSEMBLE_WRITE_ROOT: "/tmp" }, async () => {
    const fenced = makeFakePi();
    childGuards(fenced as unknown as ExtensionAPI);
    check(
      (fenced.handlers.tool_call?.length ?? 0) === n + 1,
      `control: the same child with a write root registers one hook more — the #1655 fence (got ${fenced.handlers.tool_call?.length ?? 0}, want ${n + 1})`,
    );
  });
  check(
    fake.registeredTools.length === 1 && fake.registeredTools[0] === "forge_read",
    `a stripped child with a broker socket registers exactly one tool, forge_read (got ${JSON.stringify(fake.registeredTools)})`,
  );
});
await withEnv({ ...PIN_FORGE_CHILD, PI_ENSEMBLE_ROLE: "ops" }, async () => {
  const fake = makeFakePi();
  childGuards(fake as unknown as ExtensionAPI);
  // Even handed a socket by a caller that should not have, ops — the role that
  // keeps its login — is not given the proxy.
  check(
    fake.registeredTools.length === 0,
    `ops registers no forge_read even with a socket present (got ${JSON.stringify(fake.registeredTools)})`,
  );
});
await withEnv({ ...PIN_CHILD, PI_ENSEMBLE_ROLE: "developer" }, async () => {
  const fake = makeFakePi();
  childGuards(fake as unknown as ExtensionAPI);
  check(
    fake.registeredTools.length === 0,
    `a stripped child whose bind FAILED registers no forge_read (got ${JSON.stringify(fake.registeredTools)})`,
  );
});
// #2160 adversarial round 1 — HALF a pair is no pair. A child handed the socket
// but not the key has nothing to authenticate whoever answers with, so its every
// call would be a refusal: registration refuses, exactly as it does for a child
// with no broker at all. The converse (a key and no path) is the same case.
await withEnv(
  { ...PIN_FORGE_CHILD, PI_ENSEMBLE_FORGE_READ_SECRET: undefined },
  async () => {
    const fake = makeFakePi();
    childGuards(fake as unknown as ExtensionAPI);
    check(
      fake.registeredTools.length === 0,
      `a socket without its secret registers no forge_read (got ${JSON.stringify(fake.registeredTools)})`,
    );
  },
);
await withEnv(
  { ...PIN_FORGE_CHILD, PI_ENSEMBLE_FORGE_READ_SOCKET: undefined },
  async () => {
    const fake = makeFakePi();
    childGuards(fake as unknown as ExtensionAPI);
    check(
      fake.registeredTools.length === 0,
      `a secret without its socket registers no forge_read (got ${JSON.stringify(fake.registeredTools)})`,
    );
  },
);

if (exit === 0) console.log("✓ all loaded-hook assertions passed");
process.exit(exit);
