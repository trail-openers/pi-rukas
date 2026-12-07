/**
 * test-git-config-write-guard-mutants — the #2880 guard observed FAILING, and the
 * fail-closed arms that must never be reachable by a fault.
 *
 * A new gate must be seen red in the same change that ships it, so each of the five
 * pre-fix shapes from `lib/git-config-guard-mutant.ts` is asked the question the
 * shipped guard answers "refuse" for, and must NOT refuse. Each mutant changes one
 * decision inside the shipped functions, so the module under test stays the shipped
 * one; `assertMutantsArePreFixShape` is what stops a drifted tree from quietly turning
 * a mutant into a copy of the shipped code.
 *
 * The shipped half of every comparison sits here too, next to the mutant it belongs
 * to: a mutant that fails because nothing registered at all is not a mutant, so the
 * control rows (the shipped block refuses; the shipped resolver says `inside`; the
 * shipped predicate refuses) are what make each red row mean what it says.
 */

import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { ALLOWED, FAIL_CLOSED, REFUSED } from "./lib/git-config-guard-tables.ts";
import { buildGitConfigFixture, materialise, removeGitConfigFixture } from "./lib/git-config-guard-fixture.ts";
import {
  assertMutantsArePreFixShape,
  contextOf,
  registerChildBlockWithoutGuard,
  registerParentWithoutConfigGuard,
  refusalWithFailOpenUnresolved,
  refusalWithTwoValuedContract,
  refusalWithoutCommandEnv,
  resolveIgnoringLinkedWorktrees,
  gitCallsIgnoringSplitPayload,
  judgeWithSplitPayloadIgnored,
  gitCallsIgnoringGluedPayload,
  judgeWithGluedPayloadIgnored,
  shippedExecutor,
} from "./lib/git-config-guard-mutant.ts";
import { askHandlers, counter, fakePi } from "./lib/git-config-guard-harness.ts";
import { registerGitConfigWriteGuard, sharedConfigWriteRefusal } from "../src/git-config-write-guard.ts";
import { resolveTarget } from "../src/git-config-target.ts";
import { type GitCallFound, gitCalls, gitConfigWriteCall } from "../src/git-config-write-classify.ts";
import { COMMAND_ENV_ROWS } from "./lib/git-config-command-env-cases.ts";
import registerChildGuards from "../src/child-guards.ts";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const { check, failures } = counter();
const fx = buildGitConfigFixture();

// ============================================================
// M. The mutants — the gate observed failing.
// ============================================================
{
  const missing = assertMutantsArePreFixShape();
  check(missing.length === 0, `M: every mutant is still the pre-fix shape (${missing.join("; ")})`);
}

// Mutant 1: the child block without the guard must ALLOW what the shipped block refuses.
{
  const { pi, handlers } = fakePi();
  await registerChildBlockWithoutGuard(pi);
  const { blocked, reason } = await askHandlers(handlers, "git config user.name j", fx.main);
  check(
    !blocked || !reason.includes("shared config"),
    `M/mutant 1: the child block WITHOUT the guard lets the write through (observed red; blocked=${blocked} ${reason.slice(0, 60)})`,
  );
  // A child that registered nothing at all would also show `blocked === false`, so a
  // count is checked too. Comparing counts across calls is where this row went wrong
  // twice: a guard inside the block installs once per process on its OWN flag, so any
  // count taken after the first one in the process is short by however many such guards
  // had already registered, and "shipped 12, mutant 11" and "shipped 10, mutant 10" are
  // both reachable without the tree changing. What is sound is the count of THIS call
  // against the number of guards the block names in the source: the row must register
  // every guard it is supposed to, and only the one it removed.
  const declared = (readFileSync(SRC + "subagent-guard-guards.ts", "utf8").match(/^  register[A-Z]\w*\(pi\);$/gm) ?? []);
  check(declared.length >= 10, `M/mutant 1: the block's registrations are countable in the source (${declared.length})`);
  check(
    handlers.length >= declared.length - 1,
    `M/mutant 1: the mutant registered the block's other guards, not nothing (${handlers.length} hooks vs ${declared.length} registrations)`,
  );
  const shipped = fakePi();
  registerChildGuards(shipped.pi);
  const s = await askHandlers(shipped.handlers, "git config user.name j", fx.main);
  check(s.blocked, "M/mutant 1 control: the shipped companion blocks the same command");
}

// Mutant 2: a resolver that ignores linked worktrees must allow the linked-worktree write.
{
  const before = await resolveIgnoringLinkedWorktrees("git config user.name j", fx.worktree, fx.main);
  check(before !== "inside", `M/mutant 2: a linked-worktree write is NOT inside a main-only set (got ${before})`);
  const real = await resolveTarget(
    gitCalls("git config user.name j")[0] as GitCallFound,
    fx.worktree,
    shippedExecutor(),
    process.env,
    contextOf(fx.main),
  );
  check(real.answer === "inside", `M/mutant 2 control: the shipped resolver says inside (got ${real.answer})`);
}

// Mutant 3: the fail-open unresolved arm.
{
  const mutant = await refusalWithFailOpenUnresolved("git config user.name j", fx.nonrepo, fx.main);
  check(mutant.refused === undefined, "M/mutant 3: an unresolved target is ALLOWED when the arm fails open (observed red)");
  const shipped = await sharedConfigWriteRefusal(
    "git config user.name j",
    fx.nonrepo,
    shippedExecutor(),
    process.env,
    contextOf(fx.main),
  );
  check(shipped.refused !== undefined, "M/mutant 3 control: the shipped predicate refuses the same command");
}

// Mutant 4: the two-valued contract, where anything not provably inside is outside.
{
  const mutant = await refusalWithTwoValuedContract("git config user.name j", fx.nonrepo, fx.main);
  check(mutant.refused === undefined, "M/mutant 4: the two-valued contract lets the incident through (observed red)");
  const two = await refusalWithTwoValuedContract("git config user.name j", fx.main, fx.main);
  check(two.refused !== undefined, "M/mutant 4: the two-valued contract still refuses a provable inside write");
}

// Mutant 5: the parent path without the guard, the child half still armed.
{
  const { pi, handlers } = fakePi();
  await registerParentWithoutConfigGuard(pi);
  const { blocked } = await askHandlers(handlers, "git config user.name j", fx.main);
  check(!blocked, "M/mutant 5: the parent path WITHOUT the guard lets the write through (observed red)");
  const childStill = fakePi();
  registerChildGuards(childStill.pi);
  const c = await askHandlers(childStill.handlers, "git config user.name j", fx.main);
  check(c.blocked, "M/mutant 5 control: the child half stays armed while the parent half is missing");
}

// Mutant 6: a classifier that never delivers the command-word assignments.
//
// The shipped guard and this mutant differ ONLY in whether the `GIT_DIR=` typed on
// the command word reached the resolver, so the row must ask an arm the fallback
// cannot reach. Refusals are useless here — the fallback refuses the same commands
// for its own reasons — so the RED is the arm the assignment OPENS: a command-word
// `GIT_DIR=` naming a verified repository outside the checkout, which the shipped
// guard allows and the mutant judges by the scratch directory.
{
  const shipped = await sharedConfigWriteRefusal(
    `GIT_DIR=${fx.outsideGitDir} git config user.name j`,
    fx.nonrepo,
    shippedExecutor(),
    process.env,
    contextOf(fx.main),
  );
  check(
    shipped.refused === undefined,
    `M/mutant 6 control: the shipped guard allows an assignment aimed at a verified outside repository (got ${shipped.refused ? "refused" : "allowed"})`,
  );
  const mutant = await refusalWithoutCommandEnv(
    `GIT_DIR=${fx.outsideGitDir} git config user.name j`,
    fx.nonrepo,
    fx.main,
  );
  check(
    mutant.refused !== undefined,
    "M/mutant 6: with the assignment never delivered the allowed arm is lost (observed red)",
  );
  // And the shape the defect hid behind: the classifier's own answer, table-driven,
  // so an empty `env` for a spelled assignment is red even where a verdict agrees.
  let missedEnv = 0;
  for (const row of COMMAND_ENV_ROWS) {
    const calls = gitCalls(row.command);
    const call = [...calls].reverse().find((c) => Object.keys(c.env).length > 0) ?? calls[0];
    const got = row.name === undefined ? undefined : call?.env[row.name];
    if (row.name === undefined ? got !== undefined : got?.text !== row.value || got?.dyn !== row.dyn) {
      if (missedEnv < 3) console.log(`  M/mutant 6 env miss: ${row.label}`);
      missedEnv++;
    }
  }
  check(missedEnv === 0, `M/mutant 6: every command-word assignment is delivered (${missedEnv} missed)`);
}

// Mutant 7: a classifier that never judges the `env -S` payload.
//
// The shipped scan asks about the payload of `-S` / `--split-string` as a command of
// its own; the pre-fix scan consumed the flag with its value and saw no git behind it.
// The RED is the predicate on the payload's own write: shipped refuses, the mutant
// clears it — env would still have re-split the payload and run the write.
{
  const payload = "env -S 'git config user.name j'";
  const shipped = await sharedConfigWriteRefusal(
    payload,
    fx.main,
    shippedExecutor(),
    process.env,
    contextOf(fx.main),
  );
  check(
    shipped.refused !== undefined,
    "M/mutant 7 control: the shipped guard refuses a write inside an env -S payload",
  );
  const before = await judgeWithSplitPayloadIgnored(payload, fx.main, fx.main);
  const asCommand = gitCallsIgnoringSplitPayload(payload);
  check(
    asCommand.length === 0,
    `M/mutant 7: the pre-fix scan finds no git in the payload (observed red; got ${asCommand.length})`,
  );
  check(
    before.refused === undefined,
    `M/mutant 7: with the payload ignored the write is allowed (observed red; got ${before.refused ? "refused" : "allowed"})`,
  );
  // The same red through the registered hook: the guard must block where the mutant
  // lets the call through.
  const { pi, handlers } = fakePi();
  registerGitConfigWriteGuard(pi, {
    execFn: shippedExecutor(),
    context: contextOf(fx.main),
    cwd: fx.main,
  });
  const hook = await askHandlers(handlers, payload, fx.main);
  check(hook.blocked, "M/mutant 7 control: the registered hook blocks the payload write too");
  const cluster = await sharedConfigWriteRefusal(
    "env -iS 'git config user.name j'",
    fx.main,
    shippedExecutor(),
    process.env,
    contextOf(fx.main),
  );
  check(
    cluster.refused !== undefined,
    "M/mutant 7: a combined -iS cluster carrying the write is refused as well",
  );
}

// Mutant 8: a classifier that never judges the GLUED `env -S` payload — the shape the
// shipped code carried at the head this wave was cut from.
//
// The spaced spelling (`env -S 'git config …'`) was judged; the glued one
// (`env -S'git config …'`) reached the scan as the single word `-Sgit config …`, the
// whole-word cluster matcher rejected it, and the write typed inside ran while the
// predicate said allow and the registered hook said pass. Each spelling below was
// observed writing `.git/config` in a throwaway repository under the system temp dir.
{
  const glued = [
    "env -S'git config user.name j'",
    'env -S"git config user.name j"',
    "env -S'git remote add v https://example.invalid/r'",
    "env -S'env -S git config user.name j'",
    "env -S'GIT_DIR=@gitdir git config user.name j'",
    "env -iS'git config user.name j'",
    "env -S'' git config user.name j",
  ].map((c) => materialise(c, fx));
  for (const command of glued) {
    const shipped = await sharedConfigWriteRefusal(
      command,
      fx.main,
      shippedExecutor(),
      process.env,
      contextOf(fx.main),
    );
    check(
      shipped.refused !== undefined,
      `M/mutant 8 control: the shipped guard refuses ${JSON.stringify(command)}`,
    );
    // The pre-fix scan: no write at all in a command whose payload env execs. A payload
    // that reaches the call as free-standing words (`env -S'' git config …`) is the one
    // spelling the pre-fix walk ALSO judged, by accident — and its red is the predicate
    // row below, which asks the same command the pre-fix scan answered and must clear it.
    const asCalls = gitCallsIgnoringGluedPayload(command);
    const writes = asCalls.filter((c) => gitConfigWriteCall(c.args).verdict === "write");
    const judgedByPreFix = writes.length > 0;
    if (!judgedByPreFix) {
      check(
        asCalls.length === 0 || writes.length === 0,
        `M/mutant 8: the pre-fix glued scan finds no write in ${JSON.stringify(command)} (observed red; got ${writes.length})`,
      );
    }
    const before = await judgeWithGluedPayloadIgnored(command, fx.main, fx.main);
    if (judgedByPreFix) {
      // The accidental-judgement arm, disclosed rather than hidden: the guard at that head
      // caught this spelling, so the row that carries the incident's red is the predicate
      // row for the truly-glued spellings, and this one documents the boundary.
      check(
        before.refused !== undefined,
        `M/mutant 8: the pre-fix scan judged this spelling by accident and still refused it (${JSON.stringify(command)})`,
      );
    } else {
      check(
        before.refused === undefined,
        `M/mutant 8: with the glued payload ignored the write is allowed (observed red; got ${before.refused ? "refused" : "allowed"})`,
      );
    }
    // …and the registered hook let it through, which is the half the issue is about.
    const { pi, handlers } = fakePi();
    registerGitConfigWriteGuard(pi, {
      execFn: shippedExecutor(),
      context: contextOf(fx.main),
      cwd: fx.main,
    });
    const hook = await askHandlers(handlers, command, fx.main);
    check(
      hook.blocked,
      `M/mutant 8 control: the registered hook blocks ${JSON.stringify(command)}`,
    );
  }
  // The fail-closed arm: a glued flag the scan cannot read into a payload, naming git,
  // is refused as an unreadable call rather than cleared — the unforeseen spelling costs a
  // blocked call, never an ungated write. (`-0S` refuses with the inside-set token: its
  // word survives the scan as a payload env never execs, and a write aimed at the checkout
  // is refused on its own merits whatever brought the words there.)
  for (const [command, token] of [
    ["env -S'${X}git config user.name j'", "(not judged)"],
    ["env -S'$(echo git) config user.name j'", "(not judged)"],
    ["env -0S'git config user.name j'", "git config/remote"],
  ] as const) {
    const d = await sharedConfigWriteRefusal(
      command,
      fx.main,
      shippedExecutor(),
      process.env,
      contextOf(fx.main),
    );
    check(
      d.refused !== undefined,
      `F: an unreadable glued split-string flag naming git is refused (${JSON.stringify(command)})`,
    );
    check(
      d.refused?.token === token,
      `F: the unreadable glued flag refuses with the token it owes (${JSON.stringify(command)}, got ${d.refused?.token})`,
    );
  }
}

// ============================================================
// F. Fail-closed: a guard that cannot answer is a refusal, not a pass.
// ============================================================
{
  const { pi, handlers } = fakePi();
  registerGitConfigWriteGuard(pi, {
    execFn: async () => {
      throw new Error("git is not here");
    },
    context: { protectedRoot: () => fx.main },
    cwd: fx.main,
  });
  const { blocked, reason } = await askHandlers(handlers, "git config user.name j", fx.main);
  check(blocked, "F: an executor that throws does not let the write through");
  check(reason.length > 0, `F: the fault names a reason (${reason.slice(0, 60)})`);

  // The unlexable command: no parse, so no judgement, so a refusal.
  const un = await askHandlers(handlers, "git config user.name 'j", fx.main);
  check(un.blocked, "F: a command that will not lex is refused");
  check(
    un.reason.includes("could not be read") || un.reason.includes("not judged"),
    `F: the unlexable refusal says it was not judged (${un.reason.slice(0, 70)})`,
  );
}

// ============================================================
// T. The table's own shape: a hand-typed list hides a missing shape.
// ============================================================
{
  const labels = new Set(REFUSED.map((r) => r.label));
  check(labels.size === REFUSED.length, "T: no two refused rows share a label (a duplicate hides a shape)");
  // The aims are named from the row's own `behind <aim> (cwd …)` span. A `[^ ]+`
  // capture silently dropped the aims whose name contains a space, so the row counted
  // seven of eight and passed on an accident of parsing.
  const aims = new Set<string>();
  for (const r of REFUSED) {
    const m = /behind (.+?) \(cwd/.exec(r.label);
    if (m?.[1] !== undefined) aims.add(m[1]);
  }
  check(aims.size === 8, `T: every aim appears in the refused table (${aims.size}: ${[...aims].join(", ")})`);
  const roles = new Set(
    REFUSED.map((r) => r.label.match(/-> (\w+) behind/)?.[1]).filter((x): x is string => x !== undefined),
  );
  check(roles.size >= 4, `T: every checkout role is refused into (${[...roles].sort().join(", ")})`);
  check(REFUSED.length > 400, `T: the refused table is generated (${REFUSED.length} rows)`);
  check(ALLOWED.length > 250, `T: the allowed table is generated (${ALLOWED.length} rows)`);
  check(FAIL_CLOSED.length >= 15, `T: the fail-closed arms are enumerated (${FAIL_CLOSED.length})`);
  // The command-word environment rows are their own contract: an assignment that
  // never reaches the resolver is invisible to a verdict that agrees by accident.
  check(COMMAND_ENV_ROWS.length >= 10, `T: the command-word env rows are enumerated (${COMMAND_ENV_ROWS.length})`);
  const envNames = new Set(COMMAND_ENV_ROWS.map((r) => r.name ?? "(none)"));
  check(
    envNames.has("GIT_DIR") && envNames.has("GIT_WORK_TREE") && envNames.has("(none)"),
    `T: the command-word env rows cover an assignment, the work-tree form and no assignment (${[...envNames].join(", ")})`,
  );
}

removeGitConfigFixture(fx);
const n = failures();
console.log(n === 0 ? "✓ test-git-config-write-guard-mutants: all rows pass" : `${n} failure(s)`);
if (n > 0) process.exit(1);
