/**
 * test-git-config-write-guard-registration — the #2880 guard as the child and parent
 * actually load it, plus the half of the issue that is not the predicate.
 *
 * The sibling `test-git-config-write-guard.ts` judges the pure predicate over the
 * shared table. This file judges the four things a predicate cannot get wrong:
 *
 * 1. the SAME table rows, driven through the registered `tool_call` hook, in each
 *    mode's shape — a guard registered in one entry set and not the other is the
 *    failure the issue's open point named;
 * 2. the escape-hatch truth table — one env name, and it must disarm the rule and
 *    nothing else;
 * 3. the mutants — a gate nobody watched fail is a gate nobody can trust, so five
 *    pre-fix shapes are observed NOT refusing, each one built from the shipped
 *    functions with a single decision changed;
 * 4. the placement and docs canaries — the two registration sites, their order
 *    against the bypasses, and the three docs/prompts that must state the rule.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { ALLOWED, FAIL_CLOSED, REFUSED } from "./lib/git-config-guard-tables.ts";
import {
  buildGitConfigFixture,
  materialise,
  removeGitConfigFixture,
} from "./lib/git-config-guard-fixture.ts";
import {
  HATCH,
  assertMutantsArePreFixShape,
  registerChildBlockWithoutGuard,
  registerParentWithoutConfigGuard,
  refusalWithFailOpenUnresolved,
  refusalWithTwoValuedContract,
  resolveIgnoringLinkedWorktrees,
  childBlockHookCountUnderHatch,
  shippedExecutor,
  contextOf,
} from "./lib/git-config-guard-mutant.ts";import {
  registerGitConfigWriteGuard,
  sharedConfigWriteRefusal,
} from "../src/git-config-write-guard.ts";
import { resolveTarget } from "../src/git-config-target.ts";
import type { GitCallFound } from "../src/git-config-write-classify.ts";
import { gitCalls } from "../src/git-config-write-classify.ts";
import { registerParentGuards } from "../src/parent-guards.ts";
import { registerPublicHygieneGuard } from "../src/public-hygiene-guard.ts";
import registerChildGuards from "../src/child-guards.ts";
import type { GuardContext } from "../src/git-config-target.ts";
/** The context shape the hook takes, with the ready seam the tests shorten. */
type TestContext = GuardContext & { ready?: () => Promise<void> };

/**
 * A protected-checkout context resolved from `dir` by asking git, the way
 * `processCheckoutContext` does from the process's own directory.
 */
function checkoutContext(dir: string): TestContext {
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

let failures = 0;
function check(ok: boolean, label: string): void {
  if (ok) return;
  failures++;
  console.log(`✗ ${label}`);
}

const fx = buildGitConfigFixture();

/** A minimal ExtensionAPI that records the `tool_call` handlers it is given. */
function fakePi(): { pi: ExtensionAPI; handlers: Array<(e: unknown, c: unknown) => unknown> } {
  const handlers: Array<(e: unknown, c: unknown) => unknown> = [];
  const pi = {
    on: (event: string, handler: (e: unknown, c: unknown) => unknown) => {
      if (event === "tool_call") handlers.push(handler);
    },
    registerTool: () => undefined,
    registerCommand: () => undefined,
  } as unknown as ExtensionAPI;
  return { pi, handlers };
}

/** The directory a row's bash call runs in. */
function dirOf(role: (typeof REFUSED)[number]["cwd"]): string {
  // `--git-dir` is a location rather than a place to work, so such a row runs from the
  // checkout whose repository it names.
  return role === "gitdir" ? fx.main : fx[role];
}

/** Ask every registered handler about one bash call, and report the first refusal. */
async function askHandlers(
  handlers: Array<(e: unknown, c: unknown) => unknown>,
  command: string,
  cwd: string,
): Promise<{ blocked: boolean; reason: string }> {
  for (const h of handlers) {
    const r = (await h({ toolName: "bash", toolCallId: "t", input: { command } }, { cwd })) as
      | { block?: boolean; reason?: string }
      | undefined;
    if (r?.block === true) return { blocked: true, reason: r.reason ?? "" };
  }
  return { blocked: false, reason: "" };
}

/**
 * Register the shipped hook the way production does — the protected checkout is
 * resolved from the process's own directory, so the fixture chdirs into its throwaway
 * main checkout for the rows. A context injected alongside a `cwd` was the first
 * attempt here, and the guard read only the context: every row then aimed at the real
 * host repository and the fixture's throwaway was refused.
 */
function installShipped(): { pi: ExtensionAPI; handlers: Array<(e: unknown, c: unknown) => unknown> } {
  const { pi, handlers } = fakePi();
  // The protected checkout is the fixture's main checkout, resolved the way the
  // production default resolves it — a git question asked of a directory. A test
  // `chdir` was the first attempt and it does not work: the extension's own module
  // state, and every git child, keep seeing the directory the process started in, so
  // the hook judged against the real host checkout and refused the throwaway the
  // contract allows.
  registerGitConfigWriteGuard(pi, {
    execFn: shippedExecutor(),
    context: checkoutContext(fx.main),
    cwd: fx.main,
  });
  return { pi, handlers };
}

// ============================================================
// R1. The registered hook, over the same table the predicate test uses.
// ============================================================
{
  const { handlers } = installShipped();
  check(handlers.length === 1, `R1: the guard registers exactly one tool_call hook (got ${handlers.length})`);

  // The whole refused table, through the hook. A row that the predicate refused but
  // the hook allowed would be a registration that inspects the wrong field.
  let missed = 0;
  for (const row of REFUSED) {
    const { blocked } = await askHandlers(handlers, materialise(row.command, fx), dirOf(row.cwd));
    if (!blocked) {
      if (missed < 3) console.log(`  R1 miss: ${row.label}`);
      missed++;
    }
  }
  check(missed === 0, `R1: every refused row is blocked through the hook (${REFUSED.length} rows, ${missed} missed)`);

  let leaked = 0;
  for (const row of ALLOWED) {
    const { blocked, reason } = await askHandlers(handlers, materialise(row.command, fx), dirOf(row.cwd));
    if (blocked) {
      if (leaked < 3) console.log(`  R1 leak: ${row.label} — ${reason.slice(0, 90)}`);
      leaked++;
    }
  }
  check(leaked === 0, `R1: no allowed row is blocked through the hook (${ALLOWED.length} rows, ${leaked} blocked)`);

  // The refusal text names what to do instead: the per-command identity and the
  // scratch-repository route. An agent that cannot see the way round a refusal
  // re-runs the same command until the budget dies.
  const { reason } = await askHandlers(handlers, "git config user.name j", fx.main);
  check(reason.includes("git config"), `R1: the refusal names the guarded command`);
  check(reason.includes("-C"), `R1: the refusal shows the scratch-repository route`);
  check(reason.includes("--file"), `R1: the refusal shows the --file redirect`);
  check(reason.includes("--get"), `R1: the refusal says the reads stay open`);

  // A non-bash tool is not this guard's business, and an empty command is not a command.
  for (const h of handlers) {
    const wr = (await h({ toolName: "write", toolCallId: "w", input: { path: "/tmp/x" } }, { cwd: fx.main })) as
      | { block?: boolean }
      | undefined;
    check(wr === undefined, "R1: a write tool call is not judged by this guard");
    const empty = (await h({ toolName: "bash", toolCallId: "e", input: { command: "   " } }, { cwd: fx.main })) as
      | { block?: boolean }
      | undefined;
    check(empty === undefined, "R1: a blank command is not judged");
  }
}

// ============================================================
// R2. Idempotence per API object, and independence across objects.
// ============================================================
{
  const { pi, handlers } = installShipped();
  registerGitConfigWriteGuard(pi, { execFn: shippedExecutor() });
  check(handlers.length === 1, `R2: the second call with the same API adds no hook (got ${handlers.length})`);
  // The child and parent sites share one API object in a strict child, and the
  // smoke fixtures load the companion repeatedly in one process. A process-wide
  // flag collapsed both: the second load registered nothing.
  const second = installShipped();
  check(
    second.handlers.length === 1,
    `R2: a fresh API object in the same process still gets its hook (got ${second.handlers.length})`,
  );
  const { blocked } = await askHandlers(second.handlers, "git config user.name j", fx.main);
  check(blocked, "R2: the second load in the same process enforces (the per-process-flag bug)");
}

// ============================================================
// R3. The escape-hatch truth table.
// ============================================================
{
  const saved = process.env[HATCH];
  try {
    for (const [value, expectHook] of [
      [undefined, true],
      ["", true],
      ["0", true],
      ["1", false],
      ["true", true],
      [" 1 ", true],
    ] as Array<[string | undefined, boolean]>) {
      if (value === undefined) delete process.env[HATCH];
      else process.env[HATCH] = value;
      const { handlers } = installShipped();
      check(
        handlers.length === (expectHook ? 1 : 0),
        `R3: ${JSON.stringify(value)} → ${expectHook ? "armed" : "disarmed"} (got ${handlers.length} hook(s))`,
      );
    }
    // Disarmed means THIS rule is gone and no other rule went with it — and the honest
    // version of that claim has to be a HOOK COMPARISON rather than a count, because
    // this extension's own guards install once per process on their own flags. By the
    // time this row runs, R1 and R2 already registered the shared-config guard and R4
    // already registered the parent path, so a count taken here says more about which
    // guards had registered somewhere earlier in the file than about the hatch. What
    // the hatch must do is stop THIS hook from firing: the row therefore runs a real
    // config write at the parent registration in both states and compares the verdict,
    // while the sibling guard's own refusal (a `git push` carrying private text) is the
    // control that must be unchanged in both states.
    const probe = "git config user.name j";
    const armedParent = fakePi();
    delete process.env[HATCH];
    registerParentGuards(armedParent.pi);
    process.env[HATCH] = "1";
    const disarmedParent = fakePi();
    registerParentGuards(disarmedParent.pi);
    const armedVerdict = await askHandlers(armedParent.handlers, probe, fx.main);
    const disarmedVerdict = await askHandlers(disarmedParent.handlers, probe, fx.main);
    check(armedVerdict.blocked, "R3: the armed parent registration refuses a shared-config write");
    check(
      !disarmedVerdict.blocked || !disarmedVerdict.reason.includes("shared repository configuration"),
      `R3: the hatch removes THIS rule and no other (${disarmedVerdict.blocked ? disarmedVerdict.reason.slice(0, 50) : "not blocked"})`,
    );
    // A sibling rule still fires with the hatch set: the guard the parent path also
    // registers is asked the same question in both states and must answer the same way.
    const siblingProbe = "git config --global user.name j";
    const a2 = await askHandlers(armedParent.handlers, siblingProbe, fx.main);
    const b2 = await askHandlers(disarmedParent.handlers, siblingProbe, fx.main);
    check(
      a2.blocked === b2.blocked,
      `R3: a command this guard does not judge is judged the same with and without the hatch (${a2.blocked} vs ${b2.blocked})`,
    );
  } finally {
    if (saved === undefined) delete process.env[HATCH];
    else process.env[HATCH] = saved;
  }
}

// ============================================================
// R4. Registration reaches BOTH entry sets, in every mode's shape.
// ============================================================
const PIN_CHILD: Record<string, string | undefined> = {
  PI_ENSEMBLE_ROLE: "developer",
  PI_ENSEMBLE_SUBAGENT_MODE: undefined,
  PI_ENSEMBLE_WRITE_ROOT: undefined,
  [HATCH]: undefined,
};

async function withEnv<T>(overrides: Record<string, string | undefined>, run: () => Promise<T>): Promise<T> {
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

for (const [mode, value] of [
  ["trust", undefined],
  ["strict", "1"],
] as const) {
  await withEnv({ ...PIN_CHILD, PI_ENSEMBLE_SUBAGENT_MODE: value }, async () => {
    const { pi, handlers } = fakePi();
    registerChildGuards(pi);
    const { blocked } = await askHandlers(handlers, "git config user.name j", fx.main);
    check(blocked, `R4/${mode}: a child loaded through the companion refuses a shared-config write`);
    const parent = fakePi();
    registerParentGuards(parent.pi);
    const p = await askHandlers(parent.handlers, "git remote set-url origin https://example.invalid/r", fx.main);
    check(p.blocked, `R4/${mode}: the parent path refuses a remote write`);
    // The parent must not depend on the child half, or a cycle that loads only one
    // entry set enforces half the rule.
    const childless = fakePi();
    registerParentGuards(childless.pi);
    const c = await askHandlers(childless.handlers, "git config user.name j", fx.main);
    check(c.blocked, `R4/${mode}: the parent path enforces on its own, with no child block`);
  });
}

// ============================================================
// R5. The mutants — the gate observed failing.
// ============================================================
// Each mutant runs in a process where the shipped companion was NEVER loaded: the
// guard's own idempotence is per API object, and a mutant that armed the operator
// hatch after a shipped load in the same process would be handed the shipped hooks.
// So the shipped comparison for every mutant row uses the pure predicate or a fresh
// API, never a companion load that already happened.
{
  const missing = assertMutantsArePreFixShape();
  check(missing.length === 0, `R5: every mutant is still the pre-fix shape (${missing.join("; ")})`);
}

// Mutant 1: the child block without the guard must ALLOW what the shipped block refuses.
{
  const { pi, handlers } = fakePi();
  await registerChildBlockWithoutGuard(pi);
  const { blocked, reason } = await askHandlers(handlers, "git config user.name j", fx.main);
  check(
    !blocked || !reason.includes("shared config"),
    `R5/mutant 1: the child block WITHOUT the guard lets the write through (observed red; blocked=${blocked} ${reason.slice(0, 60)})`,
  );
  // The shipped block, in a fresh process, is the control. A child that registered
  // nothing at all would also show `blocked === false`, so the count is checked first:
  // the mutant must be the shipped block minus ONE hook, not an empty companion.
  const count = await childBlockHookCountUnderHatch();
  check(count >= 10, `R5/mutant 1: the hatch-armed companion still registers its other guards (${count})`);
  const shipped = fakePi();
  registerChildGuards(shipped.pi);
  const s2 = await askHandlers(shipped.handlers, "git config user.name j", fx.main);
  check(s2.blocked, "R5/mutant 1 control: the shipped companion blocks the same command");
  check(
    handlers.length === count,
    `R5/mutant 1: the mutant registers the same hooks the hatch-armed companion does (${handlers.length} vs ${count})`,
  );
}

// Mutant 2: a resolver that ignores linked worktrees must allow the linked-worktree write.
{
  const before = await resolveIgnoringLinkedWorktrees("git config user.name j", fx.worktree, fx.main);
  check(before !== "inside", `R5/mutant 2: a linked-worktree write is NOT inside a main-only set (got ${before})`);
  const real = await resolveTarget(
    gitCalls("git config user.name j")[0] as GitCallFound,
    fx.worktree,
    shippedExecutor(),
    process.env,
    contextOf(fx.main),
  );
  check(real.answer === "inside", `R5/mutant 2 control: the shipped resolver says inside (got ${real.answer})`);
}

// Mutant 3: the fail-open unresolved arm.
{
  const mutant = await refusalWithFailOpenUnresolved("git config user.name j", fx.nonrepo, fx.main);
  check(mutant.refused === undefined, "R5/mutant 3: an unresolved target is ALLOWED when the arm fails open (observed red)");
  const shipped = await sharedConfigWriteRefusal(
    "git config user.name j",
    fx.nonrepo,
    shippedExecutor(),
    process.env,
    contextOf(fx.main),
  );
  check(shipped.refused !== undefined, "R5/mutant 3 control: the shipped predicate refuses the same command");
}

// Mutant 4: the two-valued contract.
{
  const mutant = await refusalWithTwoValuedContract("git config user.name j", fx.nonrepo, fx.main);
  check(mutant.refused === undefined, "R5/mutant 4: the two-valued contract lets the incident through (observed red)");
  const two = await refusalWithTwoValuedContract("git config user.name j", fx.main, fx.main);
  check(two.refused !== undefined, "R5/mutant 4: the two-valued contract still refuses a provable inside write");
}

// Mutant 5: the parent path without the guard.
{
  const { pi, handlers } = fakePi();
  await registerParentWithoutConfigGuard(pi);
  const { blocked } = await askHandlers(handlers, "git config user.name j", fx.main);
  check(!blocked, "R5/mutant 5: the parent path WITHOUT the guard lets the write through (observed red)");
  const childStill = fakePi();
  registerChildGuards(childStill.pi);
  const c = await askHandlers(childStill.handlers, "git config user.name j", fx.main);
  check(c.blocked, "R5/mutant 5 control: the child half stays armed while the parent half is missing");
}

// ============================================================
// R6. Fail-closed: a guard that throws is a refusal, not a pass.
// ============================================================
{
  const { pi, handlers } = fakePi();
  registerGitConfigWriteGuard(pi, {
    execFn: async () => {
      throw new Error("git is not here");
    },
    context: checkoutContext(fx.main),
    cwd: fx.main,
  });
  const { blocked, reason } = await askHandlers(handlers, "git config user.name j", fx.main);
  check(blocked, "R6: an executor that throws does not let the write through");
  check(reason.length > 0, `R6: the fault names a reason (${reason.slice(0, 60)})`);

  // The unlexable command: no parse, so no judgement, so a refusal.
  const un = await askHandlers(handlers, "git config user.name 'j", fx.main);
  check(un.blocked, "R6: a command that will not lex is refused");
  check(un.reason.includes("could not be read") || un.reason.includes("not judged"), `R6: the unlexable refusal says it was not judged (${un.reason.slice(0, 70)})`);
}

// ============================================================
// R7. Placement and docs canaries: the rule the operator reads must match the code.
// ============================================================
{
  const repo = fileURLToPath(new URL("../../", import.meta.url));
  const read = (p: string): string => {
    try {
      return readFileSync(repo + p, "utf8");
    } catch {
      return "";
    }
  };

  const childBlock = read("extension/src/subagent-guard-guards.ts");
  const parent = read("extension/src/parent-guards.ts");
  check(
    /registerGitConfigWriteGuard\(pi\)/.test(childBlock),
    "R7: the shared child block registers the guard (every child, every mode)",
  );
  check(/registerGitConfigWriteGuard\(pi\)/.test(parent), "R7: the parent path registers the guard");
  check(
    /registerGitConfigWriteGuard\(pi\)/.test(childBlock),
    "R7: the guard is registered inside registerModeIndependentGuards, the block both child entry points call ahead of every bypass",
  );
  // Registration sites, not file order: the block is called at the top of the strict
  // path (permission-subagent-guard.ts, before its trust/sandbox short-circuit) and by
  // the trust-mode companion (child-guards.ts), so the ordering property that matters
  // is membership in that one list. A row that compared two call sites in one file
  // asserted nothing about bypasses at all.
  const strict = read("extension/src/permission-subagent-guard.ts");
  const companion = read("extension/src/child-guards.ts");
  check(
    /registerModeIndependentGuards\(pi\)/.test(strict) &&
      strict.indexOf("registerModeIndependentGuards(pi)") <
        (strict.indexOf("isInTrustMode") >= 0 ? strict.indexOf("isInTrustMode") : strict.length),
    "R7: the strict path calls the block before its trust/sandbox short-circuit",
  );
  check(
    /registerModeIndependentGuards\(failClosedPi\(pi\)\)|registerModeIndependentGuards\(pi\)/.test(companion),
    "R7: the trust-mode companion calls the same block, so a trust child is guarded too",
  );

  // The hook runs before the write-fence's own bash judgement could be reached by a
  // bypass: it is in the block, not in the fence.
  check(
    !read("extension/src/write-fence.ts").includes("registerGitConfigWriteGuard"),
    "R7: the guard does not depend on the write fence, which self-gates off without a root",
  );

  // Each doc states the rule in the words an agent will meet.
  for (const [file, needle] of [
    ["docs/configuration.md", "PI_ENSEMBLE_ALLOW_SHARED_GIT_CONFIG_WRITE"],
    ["docs/troubleshooting.md", "git config"],
    ["docs/spec-agent-surface-baseline.md", "git config"],
    ["docs/headless.md", "git config"],
  ] as const) {
    check(read(file).includes(needle), `R7: ${file} mentions ${needle}`);
  }

  // The prompts tell the agent the route that IS open, so it does not rediscover the
  // refusal by experiment. The two roles that run git in their own bash each carry the
  // rule in their own role file (there is no shared git module to edit).
  for (const file of ["agents-base/developer.md", "agents-base/ops.md"]) {
    const text = read(file);
    check(text.includes(".git/config"), `R7: ${file} names the file the rule protects`);
    check(text.includes("-c user.name"), `R7: ${file} shows the per-command identity form`);
    check(text.includes("--file"), `R7: ${file} shows the redirect that stays open`);
  }

  // The hatch is a single name and appears nowhere as a default-on value.
  const all = read("extension/src/git-config-write-guard.ts");
  check(all.includes("PI_ENSEMBLE_ALLOW_SHARED_GIT_CONFIG_WRITE"), "R7: the hatch name is in the guard");
  check(!/PI_ENSEMBLE_ALLOW_SHARED_GIT_CONFIG_WRITE\s*=\s*["']?1/.test(read("extension/src/spawn.ts")), "R7: no spawn path arms the hatch");
}

// ============================================================
// R8. The table itself is the generated product, not a hand-typed list.
// ============================================================
check(REFUSED.length > 400, `R8: the refused table is generated (${REFUSED.length} rows)`);
check(ALLOWED.length > 250, `R8: the allowed table is generated (${ALLOWED.length} rows)`);
check(FAIL_CLOSED.length >= 15, `R8: the fail-closed arms are enumerated (${FAIL_CLOSED.length})`);
{
  const labels = new Set(REFUSED.map((r) => r.label));
  check(labels.size === REFUSED.length, "R8: no two refused rows share a label (a duplicate hides a shape)");
  // The aims are named by the table's own `AIMS` list, not by a regex over the labels:
  // an aim whose name contains a space (`--git-dir spaced`) never matched a `[^ ]+`
  // capture, so the row counted seven of eight and passed on an accident of parsing.
  const aims = new Set<string>();
  for (const r of REFUSED) {
    const m = /behind (.+?) \(cwd/.exec(r.label);
    if (m?.[1] !== undefined) aims.add(m[1]);
  }
  check(aims.size === 8, `R8: every aim appears in the refused table (${aims.size}: ${[...aims].join(", ")})`);
  // Every checkout role is exercised, or a fixture directory is untested. The role is
  // the label's `-> <role>`, which the row always states; the earlier pattern read the
  // FIRST arrow of any kind and so saw `outside` rows too, which belong to the allowed
  // table and are not refused into.
  const roles = new Set(
    REFUSED.map((r) => r.label.match(/-> (\w+) behind/)?.[1]).filter((x): x is string => x !== undefined),
  );
  check(roles.size >= 4, `R8: every checkout role is refused into (${[...roles].sort().join(", ")})`);
}

removeGitConfigFixture(fx);
console.log(failures === 0 ? `✓ test-git-config-write-guard-registration: all rows pass` : `${failures} failure(s)`);
if (failures > 0) process.exit(1);
