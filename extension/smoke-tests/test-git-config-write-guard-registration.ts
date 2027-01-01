/**
 * test-git-config-write-guard-registration — the #2880 guard as the child and parent
 * actually load it: the half of the issue that is not the predicate.
 *
 * The sibling `test-git-config-write-guard.ts` judges the pure predicate over the
 * shared table, and `test-git-config-write-guard-mutants.ts` watches the gate fail.
 * This file judges the four things a predicate cannot get wrong:
 *
 * 1. the SAME table rows, driven through the registered `tool_call` hook — a guard
 *    registered in one entry set and not the other is the failure the issue's open
 *    point named, and a hook that reads the wrong field passes a predicate test;
 * 2. idempotence, per API object rather than per process (the companion is loaded
 *    more than once in one host process, by design);
 * 3. the escape-hatch truth table — one env name, which must disarm this rule and
 *    nothing else;
 * 4. placement and docs canaries — the two registration sites, and the docs and
 *    prompts that must state the rule and the routes that stay open.
 */

import { mkdirSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ALLOWED, REFUSED } from "./lib/git-config-guard-tables.ts";
import {
  buildGitConfigFixture,
  materialise,
  removeGitConfigFixture,
} from "./lib/git-config-guard-fixture.ts";
import { HATCH, shippedExecutor } from "./lib/git-config-guard-mutant.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import {
  askHandlers,
  askRow,
  checkoutContext,
  counter,
  dirOf,
  fakePi,
  installShipped,
  withEnv,
} from "./lib/git-config-guard-harness.ts";
import { registerGitConfigWriteGuard } from "../src/git-config-write-guard.ts";
import { registerParentGuards } from "../src/parent-guards.ts";
import registerChildGuards from "../src/child-guards.ts";

const { check, failures } = counter();
const fx = buildGitConfigFixture();
const parentOpts = {
  execFn: shippedExecutor(),
  context: checkoutContext(fx.main),
  cwd: fx.main,
};

// ============================================================
// R1. The registered hook, over the same table the predicate test uses.
// ============================================================
{
  const { handlers } = installShipped(fx);
  check(handlers.length === 1, `R1: the guard registers exactly one tool_call hook (got ${handlers.length})`);

  // The whole refused table, through the hook. A row the predicate refused but the hook
  // allowed is a registration that inspects the wrong field.
  let missed = 0;
  for (const row of REFUSED) {
    const { blocked } = await askRow(handlers, row, fx);
    if (!blocked) {
      if (missed < 3) console.log(`  R1 miss: ${row.label}`);
      missed++;
    }
  }
  check(missed === 0, `R1: every refused row is blocked through the hook (${REFUSED.length} rows, ${missed} missed)`);

  let leaked = 0;
  for (const row of ALLOWED) {
    const { blocked, reason } = await askRow(handlers, row, fx);
    if (blocked) {
      if (leaked < 3) console.log(`  R1 leak: ${row.label} — ${reason.slice(0, 90)}`);
      leaked++;
    }
  }
  check(leaked === 0, `R1: no allowed row is blocked through the hook (${ALLOWED.length} rows, ${leaked} blocked)`);

  // The refusal text names what to do instead: the per-command identity and the
  // scratch-repository route. An agent that cannot see the way round a refusal re-runs
  // the same command until the budget dies.
  const { reason } = await askHandlers(handlers, "git config user.name j", fx.main);
  check(reason.includes("git config"), "R1: the refusal names the guarded command");
  check(reason.includes("-C"), "R1: the refusal shows the scratch-repository route");
  check(reason.includes("--file"), "R1: the refusal shows the --file redirect");
  check(reason.includes("--get"), "R1: the refusal says the reads stay open");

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

// An unrelated enclosing repository must not become the protected checkout.
{
  const nested = path.join(fx.outside, "nested-nonrepo");
  mkdirSync(nested, { recursive: true });
  const { pi, handlers } = fakePi();
  registerGitConfigWriteGuard(pi, {
    execFn: shippedExecutor(),
    cwd: nested,
    env: gitTestEnv(),
  });
  const result = await askHandlers(
    handlers,
    `git -C ${fx.main} config user.name reviewer`,
    nested,
  );
  check(result.blocked, "R1: an unrelated enclosing repo must not displace the protected checkout");
}

// ============================================================
// R2. Idempotence per API object, and independence across objects.
// ============================================================
{
  const { pi, handlers } = installShipped(fx);
  registerGitConfigWriteGuard(pi, { execFn: undefined });
  check(handlers.length === 1, `R2: the second call with the same API adds no hook (got ${handlers.length})`);
  // The child and parent sites share one API object in a strict child, and the smoke
  // fixtures load the companion repeatedly in one process. A process-wide flag collapsed
  // both: the second load registered nothing.
  const second = installShipped(fx);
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
      const { handlers } = installShipped(fx);
      check(
        handlers.length === (expectHook ? 1 : 0),
        `R3: ${JSON.stringify(value)} → ${expectHook ? "armed" : "disarmed"} (got ${handlers.length} hook(s))`,
      );
    }
    // Disarmed means THIS rule is gone and no other rule went with it — stated as a
    // VERDICT comparison rather than a hook count, because this extension's own guards
    // install once per process on their own flags: a second `registerParentGuards` in
    // one process registers one hook fewer for that reason alone, so "first call 2,
    // second call 0" is exactly what the hatch looks like when it is not the cause.
    // Asking a real write at both registrations, and asking a command this guard does
    // NOT judge at both, isolates the one rule the hatch governs.
    const probe = "git config user.name j";
    const notMine = "git config --global user.name j";
    const armedParent = fakePi();
    delete process.env[HATCH];
    registerParentGuards(armedParent.pi, parentOpts);
    process.env[HATCH] = "1";
    const disarmedParent = fakePi();
    registerParentGuards(disarmedParent.pi, parentOpts);
    check((await askHandlers(armedParent.handlers, probe, fx.main)).blocked, "R3: the armed parent refuses a shared-config write");
    const off = await askHandlers(disarmedParent.handlers, probe, fx.main);
    check(
      !off.blocked || !off.reason.includes("shared repository configuration"),
      `R3: the hatch removes THIS rule and no other (${off.blocked ? off.reason.slice(0, 50) : "not blocked"})`,
    );
    const a2 = await askHandlers(armedParent.handlers, notMine, fx.main);
    const b2 = await askHandlers(disarmedParent.handlers, notMine, fx.main);
    check(a2.blocked === b2.blocked, `R3: a command outside this guard is judged the same with and without the hatch (${a2.blocked} vs ${b2.blocked})`);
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
    registerParentGuards(parent.pi, parentOpts);
    const p = await askHandlers(parent.handlers, "git remote set-url origin https://example.invalid/r", fx.main);
    check(p.blocked, `R4/${mode}: the parent path refuses a remote write`);
    // The parent must not depend on the child half, or a cycle that loads only one entry
    // set enforces half the rule.
    const childless = fakePi();
    registerParentGuards(childless.pi, parentOpts);
    const c = await askHandlers(childless.handlers, "git config user.name j", fx.main);
    check(c.blocked, `R4/${mode}: the parent path enforces on its own, with no child block`);
  });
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
  check(
    /registerGitConfigWriteGuard\(pi(?:,\s*opts)?\)/.test(parent),
    "R7: the parent path registers the guard",
  );
  // Registration SITES, not file order: the block is called at the top of the strict
  // path (before its trust/sandbox short-circuit) and by the trust-mode companion, so
  // the ordering property that matters is membership in that one list. Comparing two
  // call sites inside one file asserted nothing about bypasses at all.
  const strict = read("extension/src/permission-subagent-guard.ts");
  const companion = read("extension/src/child-guards.ts");
  const shortCircuit = strict.indexOf("isInTrustMode");
  check(
    /registerModeIndependentGuards\(pi\)/.test(strict) &&
      strict.indexOf("registerModeIndependentGuards(pi)") < (shortCircuit >= 0 ? shortCircuit : strict.length),
    "R7: the strict path calls the block before its trust/sandbox short-circuit",
  );
  check(
    /registerModeIndependentGuards\(failClosedPi\(pi\)\)|registerModeIndependentGuards\(pi\)/.test(companion),
    "R7: the trust-mode companion calls the same block, so a trust child is guarded too",
  );

  // The guard must not lean on the write fence, which self-gates off without a root.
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
    // The two residuals the review named, stated in present tense in the entry an
    // agent reads before it retries a refusal through another route.
    ["docs/troubleshooting.md", "GIT_CONFIG_GLOBAL"],
    ["docs/troubleshooting.md", "judged spelling for a write aimed at an outside repository"],
    // #2889 — the rule the resolver enforces, in the operator-facing copy of it. Both
    // the troubleshooting entry and the escape-hatch row in configuration.md state it.
    ["docs/troubleshooting.md", "never moves the target of a config or remote write"],
    ["docs/configuration.md", "never moves the target of the write"],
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

  // #2880 — the rule a bash hook CANNOT enforce. A mutation or probe experiment
  // that writes git config itself is not a bash tool call this guard sees, so the
  // same change must put the throwaway-clone rule in the prompts of every role
  // that runs such an experiment: the developer and ops (who run mutants and rigs)
  // and the two reviewers (whose scratch probes were two of the three incidents).
  // Asserted against the BUILT prompts — rebuilt here, the way the other prompt
  // gates do, so the rows judge what the build actually assembled — and not the
  // sources: a sentence in a module no manifest loads protects nothing, and a
  // module loaded twice would say it twice.
  execFileSync("bash", [repo + "build.sh"], {
    cwd: repo,
    env: { ...process.env, PI_ENSEMBLE_BASE: repo, PROMPTS_DIR: repo + "dist/prompts" },
    stdio: "ignore",
  });
  for (const role of ["developer", "ops", "adversarial-developer", "code-review-specialist"]) {
    const built = read(`dist/prompts/standard/${role}.md`);
    check(built !== "", `R7: the built prompt for ${role} exists (run bun run build)`);
    // The rule is ONE sentence and a prose-wrapped one, so the unit is the
    // sentence, not the line: a row that matched per line failed whenever the
    // source wrapped, which is how a prompt gate ends up pinning formatting.
    const sentences = built
      .replace(/\s+/g, " ")
      .split(/(?<=\.)\s+/)
      .filter((s) => /throwaway clone|protected path passed as a PARAMETER/i.test(s));
    // The rule is TWO sentences in one paragraph — where the experiment lives, and how a
    // bypass of it gets proved — so the unit pinned is the pair, once each. A module loaded
    // twice says both twice; a role that lost one says one.
    check(
      sentences.length === 2,
      `R7: ${role}: the built prompt states the throwaway-clone rule and its bypass-proof sentence exactly once each (got ${sentences.length})`,
    );
    const line = sentences.join(" ");
    for (const [needle, label] of [
      [/throwaway clone[^.]*linked worktree/i, "its own linked worktree"],
      [/under the system temporary directory/i, "the system temporary directory"],
      [/never in a worktree of the real repository/i, "never in a worktree of the real repository"],
      [/nested inside any worktree/i, "never nested inside a worktree"],
      [/never run `git config` or `git remote` against the real repository/i, "no git config or git remote against the real repository"],
      [/protected path passed as a PARAMETER to the guard under test/i, "the protected path passed as a parameter to the guard under test"],
      [/never by running the exploit against the real repository/i, "never running the exploit against the real repository"],
    ] as Array<[RegExp, string]>) {
      check(needle.test(line), `R7: ${role}: the throwaway-clone rule names ${label}`);
    }
  }

  // The hatch is a single name and appears nowhere as a default-on value.
  check(
    read("extension/src/git-config-write-guard.ts").includes("PI_ENSEMBLE_ALLOW_SHARED_GIT_CONFIG_WRITE"),
    "R7: the hatch name is in the guard",
  );
  check(
    !/PI_ENSEMBLE_ALLOW_SHARED_GIT_CONFIG_WRITE\s*=\s*["']?1/.test(read("extension/src/spawn.ts")),
    "R7: no spawn path arms the hatch",
  );
}

removeGitConfigFixture(fx);
const n = failures();
console.log(n === 0 ? "✓ test-git-config-write-guard-registration: all rows pass" : `${n} failure(s)`);
if (n > 0) process.exit(1);
