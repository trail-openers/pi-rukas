/**
 * test-git-config-write-guard-mutants — the #2880 guard observed FAILING, and the
 * fail-closed arms that must never be reachable by a fault.
 *
 * A new gate must be seen red in the same change that ships it, so each of the pre-fix
 * shapes from `lib/git-config-guard-mutant.ts` is asked the question the
 * shipped guard answers "refuse" for, and must NOT refuse. Each mutant changes one
 * decision inside the shipped functions, so the module under test stays the shipped
 * one; `assertMutantsArePreFixShape` is what stops a drifted tree from quietly turning
 * a mutant into a copy of the shipped code. The three `env` split-string mutants (7–9)
 * are the subject of their own file, `test-git-config-write-guard-env-mutants.ts`.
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
  contextOf,
  registerChildBlockWithoutGuard,
  registerParentWithoutConfigGuard,
  refusalWithFailOpenUnresolved,
  refusalWithTwoValuedContract,
  refusalWithoutCommandEnv,
  resolveIgnoringLinkedWorktrees,
  shippedExecutor,
  targetChosenOverRunDir,
} from "./lib/git-config-guard-mutant.ts";
import { assertMutantsArePreFixShape } from "./lib/git-config-guard-shape.ts";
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

// Mutant 12 (#2889): a resolver that lets a work-tree override move the target.
//
// The flipped rows are the two command texts the pre-fix guard ALLOWED from the
// checkout directory: the assignment spelling and the option spelling. The shipped
// resolver reports them `inside` (a refusal, the control row); the mutant asks git
// about the tree the override names and reports `outside`, which is how a write into
// the shared `.git/config` was cleared.
{
  for (const command of [
    `GIT_WORK_TREE=${fx.outside} git config user.name j`,
    `git --work-tree=${fx.outside} config user.name j`,
  ]) {
    const shipped = await resolveTarget(
      gitCalls(command)[0] as GitCallFound,
      fx.main,
      shippedExecutor(),
      process.env,
      contextOf(fx.main),
    );
    check(
      shipped.answer === "inside",
      `M/mutant 12 control: the shipped resolver resolves the tree override into the checkout (got ${shipped.answer})`,
    );
    // The pre-fix arm, restored exactly as `treeLocation` chose it before #2889:
  // `chosen = unknowable ?? repository ?? tree`, asked un-named so the tree becomes
  // the directory git is asked about.
  const pre = await targetChosenOverRunDir(command, fx.main, fx.main);
    check(
      pre === "outside",
      `M/mutant 12: a resolver that asks the tree answers outside the checkout (got ${pre})`,
    );
    const shippedVerdict = await sharedConfigWriteRefusal(
      command,
      fx.main,
      shippedExecutor(),
      process.env,
      contextOf(fx.main),
    );
    check(
      shippedVerdict.refused !== undefined,
      `M/mutant 12 control: the shipped guard refuses the flipped row (got ${shippedVerdict.refused ? "refused" : "allowed"})`,
    );
  }
  // The arm the fix must not break: with an explicit git directory the named
  // repository still wins, and the unknowable marker still refuses.
  const named = await resolveTarget(
    gitCalls(`git --git-dir=${fx.outsideGitDir} --work-tree=${fx.main} config user.name j`)[0] as GitCallFound,
    fx.main,
    shippedExecutor(),
    process.env,
    contextOf(fx.main),
  );
  check(named.answer === "outside", `M/mutant 12: a work tree beside a git directory leaves the named repository outside (got ${named.answer})`);
  const dynamic = await resolveTarget(
    gitCalls("GIT_WORK_TREE=$LOC git config user.name j")[0] as GitCallFound,
    fx.outside,
    shippedExecutor(),
    process.env,
    contextOf(fx.main),
  );
  check(dynamic.answer === "unresolved", `M/mutant 12: a dynamic work tree stays unresolved rather than falling back to the run directory (got ${dynamic.answer})`);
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

  const quoted = "cat > f <<'EOF'\n`classname::name` {file} `tests/test_x.py::TestClass::test_y` `\nEOF";
  const write = await sharedConfigWriteRefusal(
    `git config user.name j && ${quoted}`,
    fx.main,
    shippedExecutor(),
    process.env,
    contextOf(fx.main),
  );
  const writeReason = write.refused?.reason ?? "";
  check(
    writeReason.includes("shared repository configuration") && !writeReason.includes("could not be read"),
    "F: a real write beside an inert body keeps the write refusal, not the unreadable one",
  );
  const after = await sharedConfigWriteRefusal(
    `${quoted}\ngit config user.name j`,
    fx.main,
    shippedExecutor(),
    process.env,
    contextOf(fx.main),
  );
  const afterReason = after.refused?.reason ?? "";
  check(
    afterReason.includes("shared repository configuration") && !afterReason.includes("could not be read"),
    "F: a real write after an inert body keeps the write refusal, not the unreadable one",
  );
  for (const command of [
    quoted,
    "cat > f <<'EOF'\nthe child's file\nEOF",
    "cat > f <<'EOF'\ngit config user.name j\nEOF",
  ]) {
    // Restoring the old reader means re-lexing the body: removing the delimiter
    // quotes reaches that same path and must refuse these shapes.
    const before = await sharedConfigWriteRefusal(
      command.replace("<<'EOF'", "<<EOF"),
      fx.main,
      shippedExecutor(),
      process.env,
      contextOf(fx.main),
    );
    check(before.refused !== undefined, "F mutant: re-lexing a quoted body is refused");
  }
  const mixed = gitCalls(
    "bash <<'EOF'\ngit config user.name j\nEOF\ncat <<'EOF'\na ` b\nEOF",
  );
  check(
    mixed.some((call) => !call.unlexable && gitConfigWriteCall(call.args).verdict === "write") &&
      !mixed.some((call) => call.unlexable),
    "F: a shell stdin body is judged without re-lexing a later data body",
  );
  const unterminated = await sharedConfigWriteRefusal(
    "cat > f <<'EOF'\nbody without a delimiter",
    fx.main,
    shippedExecutor(),
    process.env,
    contextOf(fx.main),
  );
  check(
    unterminated.refused?.reason.includes("could not be read") === true,
    "F: an unterminated heredoc fails closed as unreadable",
  );
  const early = await sharedConfigWriteRefusal(
    "cat > f <<'EOF'\nintro\nEOF\n'unterminated",
    fx.main,
    shippedExecutor(),
    process.env,
    contextOf(fx.main),
  );
  check(
    early.refused?.reason.includes("could not be read") === true,
    "F: text after an early delimiter still fails closed when it does not lex",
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
