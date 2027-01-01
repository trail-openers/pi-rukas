#!/usr/bin/env bun
/**
 * #2880 — no agent writes the SHARED repository configuration: the PREDICATE.
 *
 * Observed 2026-12-07, three times in one day: `.git/config` — the one file every
 * worktree of a checkout reads — carried a fixture identity and a synthetic remote
 * URL written by a rig whose temp repository had not been initialised, a bare
 * local user name written by a reviewer's scratch probe in a directory that was
 * not itself a repository, and placeholder identities from earlier ad-hoc agents.
 * Every one was a `git config` whose repository git found by walking UP out of the
 * directory the agent was standing in.
 *
 * This file is the pure layer: every write form the issue lists behind every
 * global-option prefix, every read form, the redirect, the verified outside
 * repository, and the fail-closed arms — driven through `sharedConfigWriteRefusal`
 * against REAL repositories built under the system temp directory. The registered
 * hook, the per-mode registration rows, the escape hatch, the placement canaries
 * and the mutants live in `test-git-config-write-guard-registration.ts`; both files
 * read one table (`lib/git-config-guard-tables.ts`), so a shape asked of the
 * predicate is asked of the hook too.
 *
 * Nothing here touches a repository of this project: every repository is a
 * throwaway the fixture builds in `mktemp -d` and removes.
 */

import { sharedConfigWriteRefusal } from "../src/git-config-write-guard.ts";
import { assert, exit } from "./lib/assert-rig.ts";
import { COMMAND_ENV_ROWS } from "./lib/git-config-command-env-cases.ts";
import {
  buildGitConfigFixture,
  materialise,
  removeGitConfigFixture,
} from "./lib/git-config-guard-fixture.ts";
import { contextOf, shippedExecutor } from "./lib/git-config-guard-mutant.ts";
import {
  ALLOWED,
  CONTRACT_ARMS,
  FAIL_CLOSED,
  REFUSED,
  type TargetRole,
} from "./lib/git-config-guard-tables.ts";
import { registerGitConfigWriteGuard } from "../src/git-config-write-guard.ts";

/** The bash call's own directory for a row. */
function dir(role: TargetRole, fx: ReturnType<typeof buildGitConfigFixture>): string {
  // A row aimed at the repository DIRECTORY runs from the checkout it belongs to:
  // `--git-dir` is a location, not a place to work, and no agent's cwd is `.git`.
  return role === "gitdir" ? fx.main : fx[role];
}

const fx = buildGitConfigFixture();

/** The one question every row asks. */
async function verdict(command: string, cwd: string): Promise<string> {
  const d = await sharedConfigWriteRefusal(command, cwd, shippedExecutor(), process.env, contextOf(fx.main));
  if (d.faulted === true) return "faulted";
  return d.refused === undefined ? "allowed" : "refused";
}

// ============================================================
// A1. Refused — every write form, behind every prefix, into the checkout set.
// ============================================================
assert(REFUSED.length > 300, `A1: the refused table is the generated product (${REFUSED.length})`);
for (const row of REFUSED) {
  const command = materialise(row.command, fx);
  const v = await verdict(command, dir(row.cwd, fx));
  assert(v === "refused", `A1 refuses: ${row.label} (got ${v})`);
}

// ============================================================
// A2. Refused — the fail-closed arms, including the two incident shapes.
// ============================================================
for (const row of FAIL_CLOSED) {
  const command = materialise(row.command, fx);
  const v = await verdict(command, dir(row.cwd, fx));
  assert(v === "refused", `A2 refuses: ${row.label} (got ${v})`);
}

// ============================================================
// A3. Allowed — every read form, the redirect, the outside repository.
// ============================================================
assert(ALLOWED.length > 100, `A3: the allowed table is the generated product (${ALLOWED.length})`);
for (const row of ALLOWED) {
  const command = materialise(row.command, fx);
  const v = await verdict(command, dir(row.cwd, fx));
  assert(v === "allowed", `A3 allows: ${row.label} (got ${v})`);
}

// ============================================================
// A4. The three-valued contract, one row per arm, on ONE command text.
//
// The same `git config user.name j` refused from a non-repository directory,
// refused from inside the checkout, and allowed from a repository git found
// elsewhere. That is the collision in the issue's open point resolved as data:
// `outside` is reachable only where resolution FOUND a repository.
// ============================================================
{
  const cmd = "git config user.name j";
  const arms = await Promise.all([
    verdict(cmd, fx.main),
    verdict(cmd, fx.outside),
    verdict(cmd, fx.nonrepo),
  ]);
  assert(arms[0] === "refused", `A4 inside-set arm refuses (got ${arms[0]})`);
  assert(arms[1] === "allowed", `A4 verified-outside arm allows (got ${arms[1]})`);
  assert(arms[2] === "refused", `A4 unresolved arm refuses (got ${arms[2]})`);
  assert(
    CONTRACT_ARMS.join(",") === "inside,outside,unresolved",
    "A4: the contract names exactly three arms",
  );
}

// ============================================================
// A5. The refusal text, and what it must never do.
// ============================================================
{
  const d = await sharedConfigWriteRefusal(
    "git config user.name j",
    fx.main,
    shippedExecutor(),
    process.env,
    contextOf(fx.main),
  );
  const reason = d.refused?.reason ?? "";
  assert(
    reason.includes("git -c user.name=") && reason.includes("user.email="),
    `A5: the refusal names the per-command identity alternative (got ${JSON.stringify(reason.slice(0, 120))})`,
  );
  assert(
    /scratch repositor/i.test(reason) && /outside every worktree/i.test(reason),
    "A5: the refusal points config work at a scratch repository outside every worktree",
  );
  assert(/operator/i.test(reason), "A5: the refusal offers asking the operator");
  assert(/every role/i.test(reason), "A5: the refusal says the rule holds for every role");
  assert(
    reason.includes("--file"),
    "A5: the refusal names the --file redirect that stays open",
  );
  assert(
    !reason.includes(fx.main) && !reason.includes(fx.worktree),
    "A5: the refusal echoes no path the child typed",
  );
  assert(
    d.refused?.token === "git config/remote",
    `A5: an inside-set refusal carries the write's own log token (got ${JSON.stringify(d.refused?.token)})`,
  );
}

// ============================================================
// A6. An allowed write records nothing, and a refusal carries a token.
// ============================================================
{
  const allowed = await sharedConfigWriteRefusal(
    "git config --get user.name",
    fx.main,
    shippedExecutor(),
    process.env,
    contextOf(fx.main),
  );
  assert(
    allowed.refused === undefined && allowed.faulted === undefined,
    "A6: a read reports nothing to record",
  );
  const redirected = await sharedConfigWriteRefusal(
    `git config --file ${fx.main}/o.cfg user.name j`,
    fx.main,
    shippedExecutor(),
    process.env,
    contextOf(fx.main),
  );
  assert(
    redirected.refused === undefined,
    "A6: a --file redirect reports nothing to record",
  );
  const unresolved = await sharedConfigWriteRefusal(
    "git config user.name j",
    fx.nonrepo,
    shippedExecutor(),
    process.env,
    contextOf(fx.main),
  );
  assert(
    unresolved.refused?.token === "(not judged)",
    `A6: an unresolved refusal is logged as not judged (got ${JSON.stringify(unresolved.refused?.token)})`,
  );
}

// ============================================================
// A7. The pure halves keep their shape.
// ============================================================
{
  const classify = await import("../src/git-config-write-classify.ts");
  const target = await import("../src/git-config-target.ts");
  const word = (text: string) => [{ text, dyn: false }];
  const aliasArgs = [
    { text: "-c", dyn: false },
    { text: "alias.x=config", dyn: false },
    { text: "x", dyn: false },
  ];
  assert(
    classify.gitConfigWriteCall(word("config").concat([{ text: "user.name", dyn: false }, { text: "j", dyn: false }])).verdict ===
      "write",
    "A7: a positional key and value classifies as a write",
  );
  assert(
    classify.gitConfigWriteCall(word("config").concat(word("--get"))).verdict === "read",
    "A7: --get classifies as a read",
  );
  assert(
    classify.gitConfigWriteCall(aliasArgs).verdict === "unreadable",
    "A7: an argv defining its own alias is not classifiable",
  );
  assert(
    typeof target.resolveTarget === "function" && typeof target.checkoutSet === "function",
    "A7: the resolver exposes the target question and the checkout set",
  );
  // `--` ends git's globals: what follows is the subcommand and its arguments.
  const after = classify.gitConfigWriteCall([
    { text: "--", dyn: false },
    { text: "-x", dyn: false },
    { text: "config", dyn: false },
    { text: "user.name", dyn: false },
    { text: "j", dyn: false },
  ]);
  assert(
    after.verdict === "unreadable" || after.verdict === "write",
    `A7: ` + "`--`" + ` does not hide a config write behind an option-looking word (got ${after.verdict})`,
  );
}

// ============================================================
// A8. A guard is a function of the command and the directory, not of the process.
// ============================================================
{
  const one = await sharedConfigWriteRefusal(
    "git config user.name j",
    fx.main,
    shippedExecutor(),
    process.env,
    contextOf(fx.main),
  );
  const two = await sharedConfigWriteRefusal(
    "git config user.name j",
    fx.main,
    shippedExecutor(),
    process.env,
    contextOf(fx.main),
  );
  assert(
    one.refused?.reason === two.refused?.reason,
    "A8: the same command from the same directory answers the same way twice",
  );
  assert(
    typeof registerGitConfigWriteGuard === "function",
    "A8: the registration entry point is exported",
  );
}

// ============================================================
// A9. The command-word environment reaches the resolver.
//
// `GIT_DIR=… git …` is the write form whose target lives OUTSIDE git's arguments,
// and the shared prefix strip removes those words. When the strip's output was all
// the resolver saw, `call.env` was empty, the resolver fell back to the call's own
// directory, and the ONE arm the assignment opens — a verified repository outside
// the checkout — was refused while every refusal the assignment caused was
// indistinguishable from the fallback's. These rows ask the classifier directly
// what it delivered, so a silently empty `env` is red here and not a row whose
// verdict happens to match the fallback.
// ============================================================
{
  const { gitCalls } = await import("../src/git-config-write-classify.ts");
  for (const row of COMMAND_ENV_ROWS) {
    const calls = gitCalls(row.command);
    // The row's assignment belongs to the LAST simple command of a chain, and a
    // shell body is its own call; ask the call that carries the write.
    const call = [...calls].reverse().find((c) => c.args.length > 0) ?? calls[0];
    const env = call?.env ?? {};
    const got = row.name === undefined ? undefined : env[row.name];
    if (row.name === undefined) {
      // "No assignment" is a claim about the TWO variables the resolver reads, not
      // about every word of the line: `FOO=1 git …` legitimately delivers `FOO`.
      assert(
        env["GIT_DIR"] === undefined && env["GIT_WORK_TREE"] === undefined,
        `A9: ${row.label} delivers no location assignment (got ${JSON.stringify(Object.keys(env))})`,
      );
      continue;
    }
    assert(
      got?.text === row.value,
      `A9: ${row.label} delivers ${row.name}=${JSON.stringify(row.value)} (got ${JSON.stringify(got?.text)})`,
    );
    assert(
      got !== undefined && got.dyn === row.dyn,
      `A9: ${row.label} keeps the dyn flag ${row.dyn} (got ${got?.dyn})`,
    );
  }
  // The attack the rows above describe, end to end: a scratch cwd, the checkout
  // named only by an assignment. The write must be refused, and the shared config
  // it would have written must be untouched.
  const attack = `GIT_DIR=${fx.gitDir} git config user.name attacker`;
  const v = await verdict(attack, fx.outside);
  assert(v === "refused", `A9: a command-word GIT_DIR into the checkout from a scratch cwd is refused (got ${v})`);
  const envForm = await verdict(`env GIT_DIR=${fx.gitDir} git config user.name attacker`, fx.outside);
  assert(envForm === "refused", `A9: the env spelling is refused too (got ${envForm})`);
  // …and the arm the old code never reached: the same assignment naming a verified
  // repository outside the set is ALLOWED, which is what proves the assignment was
  // read at all rather than the fallback happening to agree.
  const outside = await verdict(`GIT_DIR=${fx.outsideGitDir} git config user.name j`, fx.main);
  assert(outside === "allowed", `A9: a command-word GIT_DIR naming an outside repository is allowed (got ${outside})`);
}

// ============================================================
// A10. Quoted heredoc bodies are data to the git-call classifier.
// ============================================================
{
  const command =
    "cat > f <<'EOF'\nplain `word`\nthe child's file\nodd ` tick\n{file} classname::name tests/test_x.py::A::B\nEOF";
  const { gitCalls } = await import("../src/git-config-write-classify.ts");
  const { lex } = await import("../src/write-fence-bash-lex.ts");
  const incomplete = lex("cat > f <<'EOF'\nplain body");
  assert(
    incomplete?.unterminated === true && incomplete.bodies.length === 1,
    "A10: an unterminated body stays available to read judges while being marked",
  );
  assert(
    gitCalls(command).every((call) => !call.unlexable),
    "A10: an inert quoted body does not become an unlexable git call",
  );
  // Bisect the trigger: one unescaped backtick is enough; a paired one is not special.
  assert(
    gitCalls("cat > f <<'EOF'\nodd ` tick\nEOF").every((call) => !call.unlexable),
    "A10: one unescaped backtick in a quoted body is inert",
  );
  assert(
    gitCalls("cat > f <<'EOF'\n`paired`\nEOF").every((call) => !call.unlexable),
    "A10: a paired backtick in a quoted body is inert too",
  );
  const allowed = await sharedConfigWriteRefusal(
    command,
    fx.main,
    shippedExecutor(),
    process.env,
    contextOf(fx.main),
  );
  assert(allowed.refused === undefined, `A10: the inert body is allowed (got ${JSON.stringify(allowed)})`);
  for (const withWrite of [
    `git config user.name j && ${command}`,
    `${command}\ngit config user.name j`,
  ]) {
    const write = await sharedConfigWriteRefusal(
      withWrite,
      fx.main,
      shippedExecutor(),
      process.env,
      contextOf(fx.main),
    );
    assert(
      write.refused !== undefined &&
        write.refused.reason.includes("shared repository configuration") &&
        !write.refused.reason.includes("could not be read"),
      "A10: a real write beside the body keeps the write refusal, not the unreadable refusal",
    );
  }
  for (const command of [
    "<<'EOF' bash\ngit config user.name j\nEOF",
    "bash -c bash <<'EOF'\ngit config user.name j\nEOF",
    "bash /dev/stdin <<'EOF'\ngit config user.name j\nEOF",
    ...[
      "xargs -I % bash -c '%'",
      "xargs -i=% bash -c '%'",
      "xargs --replace=% bash -c '%'",
      "xargs -I q bash -c 'q'",
    ].map((prefix) => `${prefix} <<'EOF'\ngit config user.name j\nEOF`),
  ]) {
    const result = await sharedConfigWriteRefusal(
      command,
      fx.main,
      shippedExecutor(),
      process.env,
      contextOf(fx.main),
    );
    assert(
      result.refused !== undefined &&
        result.refused.reason.includes("shared repository configuration") &&
        !result.refused.reason.includes("could not be read"),
      `A10: shell/xargs heredoc keeps the write refusal (${JSON.stringify(command.split("\n")[0])})`,
    );
  }
  for (const malformed of [
    "cat > f <<'EOF'",
    "cat > f <<'EOF'\nplain body",
    "cat > f <<'EOF'\nintro\nEOF\n'",
  ]) {
    const unreadable = await sharedConfigWriteRefusal(
      malformed,
      fx.main,
      shippedExecutor(),
      process.env,
      contextOf(fx.main),
    );
    assert(
      unreadable.refused?.reason.includes("could not be read") === true,
      `A10: malformed heredoc fails closed as unreadable (${JSON.stringify(malformed)})`,
    );
  }
  for (const [label, command, expected] of [
    [
      "an escaped space belongs to the delimiter, so the following write runs",
      "cat > f <<E\\ OF\nE OF\ngit config user.name j\nE",
      "refused",
    ],
    [
      "an ANSI-C quoted delimiter is quoted too",
      "cat > f <<$'EOF'\nodd ` tick\nEOF",
      "allowed",
    ],
    [
      "an escaped-space delimiter closes on the full word",
      "cat > f <<E\\ OF\nbody\nE OF",
      "allowed",
    ],
  ] as const) {
    const result = await sharedConfigWriteRefusal(
      command,
      fx.main,
      shippedExecutor(),
      process.env,
      contextOf(fx.main),
    );
    const got = result.faulted === true ? "faulted" : result.refused === undefined ? "allowed" : "refused";
    assert(got === expected, `A10: ${label} (got ${got})`);
    if (expected === "refused") {
      assert(
        result.refused?.reason.includes("shared repository configuration") === true,
        `A10: ${label} keeps the write refusal`,
      );
    }
  }
}

removeGitConfigFixture(fx);
console.log(`\nexit ${exit}`);
process.exit(exit);
