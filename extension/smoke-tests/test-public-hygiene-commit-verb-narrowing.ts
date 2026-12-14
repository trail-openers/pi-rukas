#!/usr/bin/env bun
/**
 * public-hygiene-commit-verb-narrowing (#2359 round 3) — git's verb may answer
 * the commit backstop's question only for the flags git reads BEFORE that verb.
 *
 * `public-hygiene-publish-shapes.ts` narrows its commit arm where the segmenter
 * can say what verb git would read. That narrowing is fail-OPEN territory, so the
 * whole of this file is the boundary of one sentence: the verb speaks for git's
 * pre-verb globals (`-C <dir>`, `-c k=v` — the words whose separate operand the
 * walker had to step over, which are why the line reads as a commit at all) and
 * for nothing else. A message flag from the verb onward is one of that verb's own
 * operands, and no verb gets to call its own operands prose.
 *
 * Two failure classes, one per block, and each is the mutant the other cannot
 * catch. Read the rows as answers, not as commands: every refused row is a shape
 * `origin/main` refuses, and an implementation that narrowed on the verb ALONE
 * opens the block-1 rows while an implementation that dropped the narrowing
 * altogether opens nothing but costs the stash rows in block 2.
 *
 * ## Block 1 — a flag with the verb's operands is not git's to explain
 *
 * `gitVerbAt` locates a verb, it does not licence the words after it. Behind a
 * program the strip table does not know (`busybox`, `flock`, `docker`), the words
 * are THAT program's operands and git reads no verb at all; bare, with git's own
 * non-commit verb in front of it, the flag is still the verb's operand. Both read
 * as a publish, and the guard refuses both as a publish it could not see.
 *
 * ## Block 2 — the #2359 trap, still shut
 *
 * `git stash push -u -m "… commit …"` moves work aside and contacts no remote, so
 * it is not a publish and no reader may call it one. `git -C <dir> stash push …`
 * is the row that makes block 1 honest: the narrowing has to reach git's globals
 * past a `-C`, which is why it reads git's argv from the strip table rather than
 * assuming git sits at word zero.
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
import { scanPublishSurfaces } from "../src/public-hygiene-scan.ts";
import { resetVisibilityCacheForTests } from "../src/public-hygiene-visibility.ts";
import type { ExecFn } from "../src/worktree.ts";
import { withEnv } from "./lib/env-scope.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

/** A synthetic term: it appears only in this file and this scratch denylist. */
const TERM = ["example", "private", "host"].join("-");

const dir = mkdtempSync(path.join(tmpdir(), "hygiene-verb-narrow-"));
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

const blocked = (d: Awaited<ReturnType<typeof ask>>): boolean => d !== undefined;

await withEnv(env, async () => {
  // ─────────────────────────────────────────────────────────────────────────
  // 1. A message flag that sits with the verb's OWN operands keeps its refusal,
  //    whether the program ahead of `git` is one the guard can read or not.
  // ─────────────────────────────────────────────────────────────────────────
  const operandFlagRows: readonly { label: string; command: string }[] = [
    {
      label: "busybox ahead of a non-commit verb",
      command: `busybox git status --message=${TERM} commit`,
    },
    {
      label: "flock ahead of a non-commit verb",
      command: `flock /tmp/l git log --message=${TERM} commit`,
    },
    {
      label: "docker ahead of a non-commit verb",
      command: `docker run img git diff --file=${TERM} commit`,
    },
    // Bare: the program IS git, so the strip table's bound alone would not save
    // these — it is the verb position that has to hold the line.
    {
      label: "git's own help verb, flag after it",
      command: `git help commit --message=${TERM}`,
    },
    {
      label: "git's own show verb, flag after it",
      command: `git show commit --message=${TERM}`,
    },
    // The program-word half of the bound. The narrowing reads git's OWN argv, so
    // a foreign program's operand can never be mistaken for one of git's globals:
    // `d` is `busybox`'s argument and its `-m` is not git's to explain away.
    {
      label: "a foreign program's operand read as a git global",
      command: `busybox git d -m ${TERM} commit`,
    },
    {
      label: "an image tag read as a git global",
      command: `docker run img git tag -m ${TERM} commit`,
    },
  ];
  for (const { label, command } of operandFlagRows) {
    assert(looksLikePublish(command), `${label} (${command}): the text is still a publish shape`);
    const d = await ask(command);
    assert(
      blocked(d) && d?.verdict.kind === "unreadable",
      `${label} (${command}): refused as a publish the guard could not see (got ${d?.verdict.kind})`,
    );
  }

  // The same rows where the argv scan does read nothing at all: the behind-a-
  // program ones are the gap the backstop exists for, and the refusal must come
  // from the text arm rather than a surface the scan happened to notice.
  for (const command of [
    `busybox git status --message=${TERM} commit`,
    `flock /tmp/l git log --message=${TERM} commit`,
    `docker run img git diff --file=${TERM} commit`,
  ]) {
    assert(!scanPublishSurfaces(command, dir).publishes, `${command}: the scan sees no surface`);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 2. The #2359 trap stays shut: a stash message that names the commit verb is
  //    git's own pre-verb-flag operand, and the verb DOES answer for it.
  // ─────────────────────────────────────────────────────────────────────────
  const stashRows: readonly { command: string; why: string }[] = [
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
  ];
  for (const { command, why } of stashRows) {
    const d = await ask(command);
    assert(!blocked(d), `stash push allowed (${why}): ${command} (got ${d?.reason?.slice(0, 70)})`);
    assert(!scanPublishSurfaces(command, dir).publishes, `…and the scan records nothing (${why})`);
  }

  // A chain does not launder a commit: `stash` settles its own segment and the
  // segment that commits keeps its refusal, which a reader answering for the
  // whole line would have lost.
  for (const command of [
    `git stash ${PUSH} -m wip && git commit -m ${TERM}`,
    `git commit -m ${TERM} && git stash ${PUSH} -m wip`,
  ]) {
    assert(looksLikePublish(command), `the committing segment still matches: ${command}`);
    const d = await ask(command);
    assert(blocked(d), `the chain is judged on its commit segment: ${command}`);
  }

  // And the boundary of the rows above, stated rather than left to be inferred:
  // a QUOTED stash message that names the commit verb is refused on main too, so
  // it is not in the set #2359 opened. It is pinned refused so a future
  // broadening of the narrowing to quoted runs cannot pass as that fix — the
  // walker's region is git's globals, and quotes are not part of it.
  for (const command of [
    `git stash ${PUSH} -m "a commit"`,
    `git -C d stash ${PUSH} -u -m "a commit"`,
  ]) {
    assert(looksLikePublish(command), `a quoted stash message is refused on main too: ${command}`);
    const d = await ask(command);
    assert(
      blocked(d) && d?.verdict.kind === "unreadable",
      `${command}: refused as a publish, exactly as origin/main refuses it (got ${d?.verdict.kind})`,
    );
  }
});

rmSync(dir, { recursive: true, force: true });
process.exit(exit);
