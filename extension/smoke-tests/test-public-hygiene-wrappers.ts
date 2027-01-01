#!/usr/bin/env bun
/**
 * public-hygiene-wrappers (#1788 round 6) — a runner prefix must not put a
 * publish out of the guard's reach, and a publish the guard cannot see is
 * refused rather than passed.
 *
 * ## The bypass this file pins
 *
 * The scan read `argv.slice(commandPrefixLength(argv))`, and the prefix table
 * stripped only `oo` and `NAME=value`. Every process wrapper the memory write
 * guard already sees through — `sudo`, `env`, `timeout`, `nohup`, `watch`,
 * `xargs`, `exec`, `nice`, `command` — left its words in front of `gh`, the noun
 * table found no publish, and the command published unchecked. The fail-closed
 * refusals went with it: `--body-file notes.md` pointing at nothing is a
 * refusal when typed bare and was a pass behind `sudo`.
 *
 * Three rules, three blocks:
 *
 * 1. EVERY wrapper: the prefixed dirty body is BLOCKED, the prefixed missing
 *    body-file is REFUSED as unreadable, and the prefixed clean body is ALLOWED
 *    (a gate that refused everything would pass block 1 and fail nothing).
 * 2. THE BACKSTOP: a publish the stripped view still cannot see
 *    (`python3 -c "gh pr comment …"`, `bash -c "sudo gh …"`) is refused as a
 *    publish the guard could not see, when the RAW text matches a publish shape
 *    (`public-hygiene-publish-shapes.ts`).
 * 3. THE CONTROLS: an ordinary command is untouched, and `echo gh pr comment`
 *    — a publish shape in raw text whose program is `echo` — is pinned. See the
 *    block for which answer this build gives and why.
 *
 * Offline, synthetic terms, a scratch denylist always; no real home path or
 * project name appears anywhere in this file.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readPublicDenylist, resetDenylistCacheForTests } from "../src/public-denylist.ts";
import {
  inspectCommand,
  resetPublicHygieneRegistrationForTests,
} from "../src/public-hygiene-guard.ts";
import { looksLikePublish } from "../src/public-hygiene-publish-shapes.ts";
import { scanPublishSurfaces, commandPushes } from "../src/public-hygiene-scan.ts";
import { resetVisibilityCacheForTests } from "../src/public-hygiene-visibility.ts";
import { commitMessageForPublish } from "../src/work-driver-commit-hygiene.ts";
import type { ExecFn } from "../src/worktree.ts";
import { withEnv } from "./lib/env-scope.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

/** A synthetic term: it appears only in this file and this scratch denylist. */
const TERM = ["example", "private", "host"].join("-");

const dir = mkdtempSync(path.join(tmpdir(), "hygiene-wrappers-"));
const denylistPath = path.join(dir, "denylist");
writeFileSync(denylistPath, `# synthetic list\n${TERM}\n`, "utf8");
const env = { PI_ENSEMBLE_PUBLIC_DENYLIST: denylistPath };

const PUSH = ["pu", "sh"].join("");
const noExec: ExecFn | undefined = undefined;

/** The guard's public entry point, as every other hygiene test drives it. */
async function ask(command: string) {
  resetPublicHygieneRegistrationForTests();
  resetDenylistCacheForTests();
  resetVisibilityCacheForTests();
  return inspectCommand(command, dir, noExec, () => readPublicDenylist(env), {
    pushVerb: PUSH,
    remoteUrl: async () => "https://github.com/example-owner/example-repo.git",
  });
}

/** Blocked = refused at all (a denylist hit or an unreadable surface). */
const blocked = (d: Awaited<ReturnType<typeof ask>>): boolean => d !== undefined;

/**
 * One line, so a test can ask about a phrase in the refusal: the reason arrives
 * with hard-wrapped lines, and a phrase that straddles a break is not in the
 * string.
 */
const flat = (s: string | undefined): string => (s ?? "").replace(/\s+/g, " ");

/** The wrapper forms, each with the option operand its table consumes. */
const WRAPPERS: readonly string[] = [
  "sudo",
  "sudo -u x",
  "sudo -u x --",
  "env FOO=1",
  "env -i",
  "timeout 5",
  "nohup",
  "watch -n 1",
  "xargs -I@",
  "exec sudo",
  "command",
  "nice -n 5",
];

await withEnv(env, async () => {
  // ─────────────────────────────────────────────────────────────────────────
  // 1. Every wrapper, three assertions each: dirty / unreadable / clean.
  // ─────────────────────────────────────────────────────────────────────────
  for (const w of WRAPPERS) {
    const dirty = await ask(`${w} gh pr comment 3 --body ${TERM}`);
    assert(
      blocked(dirty) && dirty?.verdict.kind === "denylist",
      `${w}: a prefixed dirty --body is BLOCKED against the denylist (got ${dirty?.verdict.kind})`,
    );
    const missing = await ask(`${w} gh pr comment 3 --body-file notes.md`);
    assert(
      blocked(missing) && missing?.verdict.kind === "unreadable",
      `${w}: a prefixed --body-file that cannot be read is REFUSED as unreadable (got ${missing?.verdict.kind})`,
    );
    const clean = await ask(`${w} gh pr comment 3 --body "plain prose"`);
    assert(
      !blocked(clean),
      `${w}: a prefixed clean --body is ALLOWED (got ${clean?.reason?.slice(0, 60)})`,
    );
  }

  // The two shapes the brief names specifically: a wrapped commit message and a
  // wrapped `gh api` field. Both used to publish unchecked.
  const wrappedCommit = await ask(`sudo git commit -m ${TERM}`);
  assert(
    blocked(wrappedCommit) && wrappedCommit?.verdict.kind === "denylist",
    "sudo git commit -m <term> is BLOCKED",
  );
  const wrappedApi = await ask(`sudo gh api -X POST repos/o/r/issues/1/comments -f body=${TERM}`);
  assert(
    blocked(wrappedApi) && wrappedApi?.verdict.kind === "denylist",
    "sudo gh api … -f body=<term> is BLOCKED",
  );

  // The target resolver must agree with the scan, or a wrapped publish escapes
  // the visibility question and a genuinely private repository gets checked (or
  // the reverse: a public one named by nothing). Both wrappers resolve through
  // the clone's own origin.
  const scanWrapped = scanPublishSurfaces(`sudo gh pr comment 3 --body ${TERM}`, dir);
  assert(scanWrapped.publishes, "the scan itself (not only the guard) sees a wrapped publish");

  // ─────────────────────────────────────────────────────────────────────────
  // 2. The backstop: a publish the argv scan cannot see at all.
  // ─────────────────────────────────────────────────────────────────────────
  const unseen: readonly { label: string; command: string }[] = [
    {
      label: "an interpreter running gh",
      command: `python3 -c "gh pr comment 3 --body '${TERM}'"`,
    },
    {
      label: "an interpreter running a wrapped gh",
      command: `python3 -c "sudo gh pr comment 3 --body '${TERM}'"`,
    },
  ];
  for (const { label, command } of unseen) {
    assert(looksLikePublish(command), `${label}: the raw text matches a publish shape`);
    const scan = scanPublishSurfaces(command, dir);
    assert(!scan.publishes, `${label}: the argv scan records no surface (that is the gap)`);
    const d = await ask(command);
    assert(
      blocked(d) && d?.verdict.kind === "unreadable",
      `${label}: refused as a publish the guard could not see (got ${d?.verdict.kind})`,
    );
    assert(
      d !== undefined &&
        !d.reason.includes(TERM) &&
        /could not see the publish/i.test(flat(d.reason)),
      `${label}: the refusal names what the guard could not do, and carries no term`,
    );
  }

  // The commit arm of the same backstop, on the programs the wrapper table does
  // not strip. A `commit` behind `busybox`, `docker`, `flock` or an interpreter
  // payload is a command whose words the guard cannot reduce to git's own argv:
  // the scan reads no surface, and the raw text is the only view that can
  // contradict a scan that saw nothing. The verb narrowing may answer for the
  // message flag git itself reads BEFORE its verb (its globals — `-C <dir>`,
  // `-c k=v`), and for nothing else — not for a program the guard cannot read, and
  // not for a flag that sits with the verb's own operands. That boundary is the
  // subject of its own file, `test-public-hygiene-commit-verb-narrowing.ts`.
  // A WRAPPER the strip table does know is the opposite case and is pinned with
  // it: the wrapper and its operands are stripped, the scan reads the message,
  // and the answer is a denylist block on the term — not the backstop.
  const unseenCommit: readonly { label: string; command: string }[] = [
    { label: "busybox running git", command: `busybox git commit -m ${TERM}` },
    { label: "docker running git", command: `docker run img git commit -m ${TERM}` },
    { label: "flock running git", command: `flock /tmp/l git commit -m ${TERM}` },
    { label: "an interpreter payload", command: `python3 -c "x=1; git commit -m ${TERM}"` },
  ];
  for (const { label, command } of unseenCommit) {
    assert(looksLikePublish(command), `${label}: the raw text still matches the commit shape`);
    const scan = scanPublishSurfaces(command, dir);
    assert(!scan.publishes, `${label}: the argv scan records no surface (that is the gap)`);
    const d = await ask(command);
    assert(
      blocked(d) && d?.verdict.kind === "unreadable",
      `${label} (${command}): refused as a publish the guard could not see (got ${d?.verdict.kind})`,
    );
  }

  // The same commit behind a wrapper WITH an operand is a publish the guard CAN
  // read, so it is judged on its text and never reaches the backstop — pinned so
  // that narrowing the commit arm cannot quietly stop calling these publishes.
  const readableWrappedCommit: readonly { label: string; command: string }[] = [
    { label: "a wrapper with an operand", command: `timeout 10 git commit -m ${TERM}` },
    { label: "sudo with an operand", command: `sudo -u root git commit -m ${TERM}` },
  ];
  for (const { label, command } of readableWrappedCommit) {
    assert(looksLikePublish(command), `${label}: the raw text still matches the commit shape`);
    const d = await ask(command);
    assert(
      blocked(d) && d?.verdict.kind === "denylist",
      `${label} (${command}): BLOCKED against the denylist, so the commit arm still fires (got ${d?.verdict.kind})`,
    );
  }

  // One segment's verb is that segment's answer and nothing else. A chain that
  // stashes AND commits is a commit on the segment that commits: a reader that
  // let `stash` answer for the whole line silenced the backstop for
  // `git stash push -m wip && git commit -m <term>`, and a command the argv scan
  // cannot read went out unscanned because another segment named a different verb.
  const chainCommit: readonly { label: string; command: string }[] = [
    { label: "stash before the commit", command: `git stash push -m wip && git commit -m ${TERM}` },
    { label: "stash after the commit", command: `git commit -m ${TERM} && git stash push -m wip` },
    {
      label: "push, stash, then commit",
      command: `git push && git stash push -m wip && git commit -m ${TERM}`,
    },
  ];
  for (const { label, command } of chainCommit) {
    assert(looksLikePublish(command), `${label}: the committing segment still matches`);
  }

  // `bash -c "sudo gh pr comment 3 --body '<term>'"` is the shape the shell-body
  // rule has always followed, and the wrapper fix reaches one layer DOWN with
  // it: the body is scanned as its own command line and unwrapped there too, so
  // this is a denylist BLOCK on the term itself — not a "could not see" refusal.
  const shellWrapped = await ask(`bash -c "sudo gh pr comment 3 --body '${TERM}'"`);
  assert(
    blocked(shellWrapped) && shellWrapped?.verdict.kind === "denylist",
    `bash -c "sudo gh …" is BLOCKED on the term (got ${shellWrapped?.verdict.kind})`,
  );

  // ─────────────────────────────────────────────────────────────────────────
  // ───────────────────────────────────────────────────────────────
  // 2b. A GLUED SHORT text flag — one word carrying both the flag and its
  // value. `valueAfter` of `-bsecret` returns the word AFTER it, so a glued value
  // was scanned as a body of nothing (the term sat in the flag word, unexamined)
  // while an unrelated argument was collected as the text.
  // ───────────────────────────────────────────────────────────────
  const gluedCases: readonly { label: string; command: string }[] = [
    { label: "gh -b", command: `gh pr comment 3 -b${TERM}` },
    { label: "gh -t plus a second glued flag", command: `gh issue create -t${TERM} -bok` },
    { label: "git -m", command: `git commit -m${TERM}` },
    { label: "gh -n (release notes)", command: `gh release create 1.0 -n${TERM}` },
  ];
  for (const { label, command } of gluedCases) {
    const d = await ask(command);
    assert(
      blocked(d) && d?.verdict.kind === "denylist",
      `${label}: a glued dirty value is BLOCKED (got ${d?.verdict.kind})`,
    );
    const scan = scanPublishSurfaces(command, dir);
    assert(
      scan.texts.some((t) => t.text === TERM),
      `${label}: the scan reads the value out of the FLAG WORD, not the next argument`,
    );
    assert(
      !scan.texts.some((t) => t.text === "3" || t.text === "1.0"),
      `${label}: the next argument is not swallowed as the text`,
    );
  }
  const gluedClean: readonly string[] = [
    "gh pr comment 3 -bclean",
    "git commit -mclean",
    "gh issue create -tclean",
  ];
  for (const command of gluedClean) {
    const d = await ask(command);
    assert(
      !blocked(d),
      `a clean glued value is ALLOWED: ${command} (got ${d?.reason?.slice(0, 50)})`,
    );
  }

  // ───────────────────────────────────────────────────────────────
  // 2c. `gh api --input FILE` IS a write: gh POSTs the file as the request body,
  // so an input with no method and no field flag still publishes. Its texts were
  // collected and then dropped at the `writes` gate, which only counted `-f`/`-F`
  // — the file's contents published unchecked, the unreadable refusal with it.
  // ───────────────────────────────────────────────────────────────
  writeFileSync(path.join(dir, "input-dirty.json"), JSON.stringify({ body: TERM }), "utf8");
  writeFileSync(
    path.join(dir, "input-clean.json"),
    JSON.stringify({ body: "plain prose" }),
    "utf8",
  );
  for (const flag of ["--input", "-i"]) {
    const dirty = await ask(
      `gh api repos/o/r/issues/1/comments ${flag} ${path.join(dir, "input-dirty.json")}`,
    );
    assert(
      blocked(dirty) && dirty?.verdict.kind === "denylist",
      `gh api ${flag} <dirty file> is BLOCKED (got ${dirty?.verdict.kind})`,
    );
    const missing = await ask(
      `gh api repos/o/r/issues/1/comments ${flag} ${path.join(dir, "gone.json")}`,
    );
    assert(
      blocked(missing) && missing?.verdict.kind === "unreadable",
      `gh api ${flag} <missing file> is REFUSED as unreadable (got ${missing?.verdict.kind})`,
    );
    const clean = await ask(
      `gh api repos/o/r/issues/1/comments ${flag} ${path.join(dir, "input-clean.json")}`,
    );
    assert(
      !blocked(clean),
      `gh api ${flag} <clean file> is ALLOWED (got ${clean?.reason?.slice(0, 50)})`,
    );
  }

  // 3. The controls — what must keep running.
  // ─────────────────────────────────────────────────────────────────────────
  const allowed: readonly string[] = [
    "sudo ls",
    "timeout 5 git status",
    'python3 -c "print(1)"',
    "gh pr view 3",
    "gh issue list",
    "git commit --amend --no-edit",
    "sudo gh pr view 3",
  ];
  for (const command of allowed) {
    const d = await ask(command);
    assert(!blocked(d), `control allowed: ${command} (got ${d?.reason?.slice(0, 60)})`);
  }

  // #2359 — `git stash push` moves work aside and contacts no remote, so no
  // reader of this guard may treat it as a publish. Each row is pinned on all
  // three surfaces: the entry point allows it, the push trigger is silent, and
  // the publish scan records nothing (a trigger that answered TRUE here would
  // cost a push scan, and where no git push segment can be located the scan
  // refuses with "the push command could not be parsed" — the refusal a
  // developer actually got for `git -C <dir> stash push -u -m …`).
  const stashAllowed: readonly { command: string; why: string }[] = [
    { command: `git stash ${PUSH} -u -m x`, why: "bare stash push" },
    {
      command: `git stash ${PUSH} -u -m "add ${PUSH} handling and ${PUSH} retry"`,
      why: "a stash message that names the verb (the commit backstop's trap)",
    },
    { command: `git -C d stash ${PUSH} -u -m x`, why: "-C before the sub-verb" },
    {
      command: `git -C d stash ${PUSH} -u -m x -- some/path`,
      why: "-C sub-verb with a pathspec",
    },
    { command: `cd d && git stash ${PUSH} -m x`, why: "a stash push after a cd" },
    {
      command: `git --git-dir=X --work-tree=Y stash ${PUSH} -u -m x`,
      why: "attached refused globals before the sub-verb",
    },
    {
      command: `git --git-dir X --work-tree Y stash ${PUSH} -u -m x`,
      why: "separate refused globals before the sub-verb",
    },
    {
      command: `git --git-dir X stash ${PUSH} -u -m x -- some/path`,
      why: "one refused global and a pathspec",
    },
  ];
  for (const { command, why } of stashAllowed) {
    const d = await ask(command);
    assert(!blocked(d), `stash push allowed (${why}): ${command} (got ${d?.reason?.slice(0, 70)})`);
    assert(!commandPushes(command), `…and no push reader fires for the ${why}`);
    assert(
      !scanPublishSurfaces(command, dir).publishes,
      `…and the publish scan records nothing for the ${why}`,
    );
  }

  // And the pushes those rows must not be confused with: a real push stays
  // refused or scanned, including the `-C` and `cd` spellings whose words are
  // the same words the stash rows carry one place further along.
  for (const command of [
    `git ${PUSH}`,
    `git -C d ${PUSH} origin b`,
    `cd d && git ${PUSH} origin b`,
  ] as const) {
    assert(
      commandPushes(command),
      `a real push is still called a push by the trigger: ${command}`,
    );
  }

  // `echo gh pr comment 3 --body <term>` IS a publish shape in the raw text
  // while being nothing of the kind, so the answer here is a decision and this
  // line pins it. `unwrap` does not strip `echo` (it is not a process wrapper),
  // so the scan records no surface and the backstop refuses it: fail-closed, the
  // same answer the merge guard gives for `echo "gh pr merge 12"`. The remedy
  // for a real publish that reads like prose is one file write.
  const echoPublish = await ask(`echo gh pr comment 3 --body ${TERM}`);
  assert(
    looksLikePublish("echo gh pr comment 3 --body x"),
    "an echo of a publish line matches the raw publish shape",
  );
  assert(
    blocked(echoPublish),
    "an echo of a publish line is REFUSED (accepted fail-closed false positive; " +
      "a publish the guard cannot see is never assumed clean)",
  );
  // And the same prose in a command the scan DOES read is judged on its text —
  // clean prose passes, so the backstop is what refuses and not the matcher.
  const echoWords = await ask("echo gh pr comment 3 --body plain");
  assert(blocked(echoWords), "an echo of a clean publish line is refused on the same rule");

  // ─────────────────────────────────────────────────────────────────────────
  // 4. The driver's own commit sites (#1788 round 6, #1820 round 3): a commit
  //    message built from the issue is checked on the same seam, a refusal means
  //    no commit, and the bytes the site commits are the bytes the seam returned.
  //    Every site now asks `commitMessageForPublish` — the refusal-only wrapper is
  //    gone, because a site that took only the verdict had nothing to make it
  //    commit the rewritten text with. The two driver files are exercised through
  //    it, because their executors reach a real git.
  // ─────────────────────────────────────────────────────────────────────────
  const executed: string[] = [];
  const recording: ExecFn = async (cmd, o) => {
    executed.push(o?.argv ? [cmd, ...o.argv].join(" ") : cmd);
    if (o?.argv?.[0] === "remote" && o.argv[1] === "get-url") {
      return { stdout: "https://github.com/example-owner/example-repo.git\n" };
    }
    if (o?.argv?.[0] === "api") return { stdout: "false\n" };
    return { stdout: "" };
  };
  executed.length = 0;
  const refusedMsg = await commitMessageForPublish(`feat(x): point the build at ${TERM}`, "body", {
    cwd: dir,
    issue: 1788,
    exec: recording,
  });
  assert(refusedMsg.refusal !== undefined, "a driver commit message with a private term is refused");
  assert(
    refusedMsg.refusal !== undefined && !refusedMsg.refusal.includes(TERM),
    "and the refusal carries no term, only the denylist line",
  );
  assert(
    !executed.some((c) => c.startsWith("git commit")),
    "the commit is not made: the check runs before the exec, at both driver sites",
  );
  executed.length = 0;
  const allowedMsg = await commitMessageForPublish(
    "feat(x): point the build at the host",
    "body",
    { cwd: dir, issue: 1788, exec: recording },
  );
  assert(
    allowedMsg.refusal === undefined && allowedMsg.title === "feat(x): point the build at the host",
    "a clean driver commit message passes the same seam and comes back whole",
  );
  // The invariant every commit site now shares: what comes back from the seam is
  // what goes to `git commit -m`. A host path in the subject is folded, and a
  // site that ignored the returned text would publish the unfolded one.
  const homePath = `${dir}/src/deep/file.ts`;
  const folded = await commitMessageForPublish(
    `fix(x): handle ${homePath}`,
    `see ${homePath} for the trace`,
    { cwd: dir, issue: 1788, exec: recording, repoRoot: dir, homeDir: dir },
  );
  assert(
    folded.refusal === undefined &&
      !folded.title.includes(homePath) &&
      !folded.body.includes(homePath) &&
      folded.title.includes("<repo>"),
    `the seam returns the folded message the site must commit (got ${JSON.stringify(folded.title)})`,
  );
  assert(
    !executed.some((c) => c.includes(homePath)),
    "and no site exec carries the unfolded host path",
  );
  // The refusal-only wrapper must not come back: it is the shape that let a site
  // judge one string and publish another.
  assert(
    !(await import("../src/work-driver-commit-hygiene.ts")).commitMessageRefusal,
    "commitMessageRefusal is gone — every driver commit site commits the seam's own text",
  );
});

rmSync(dir, { recursive: true, force: true });
process.exit(exit);
