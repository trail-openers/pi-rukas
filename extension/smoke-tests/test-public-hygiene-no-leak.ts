/**
 * The no-leak property the #1788 guard exists to protect: a refusal tells the
 * agent WHERE a private term matched and never WHAT it was.
 *
 * Every other test in this family asserts the guard refuses. This one asserts
 * the refusal is safe to print, in the four places a matched term could escape:
 *
 * 1. the `reason` string returned to the agent;
 * 2. the `traceWarn` line, which is ungated stderr the headless console writer
 *    and the run transcript capture verbatim with no redaction in front of it
 *    (#1417 learned that the hard way with a merge refusal that quoted a held
 *    command — here the quoted text would be the secret itself);
 * 3. the structured verdict object, which a caller could log;
 * 4. the forge seam's thrown error (`forge.ts`'s `checkPublicText` →
 *    `PublicHygieneError`), which reaches a PR body or a handoff artifact;
 * 5. the push-SOURCE refusal (`public-hygiene-push-source.ts`), which names the
 *    failing `rev-parse` — its source and its directory are both agent-authored
 *    text, so the operand the agent typed can itself BE the private term.
 *
 * The synthetic terms are the ones the issue specifies. None is a real host,
 * address, or path, and the test never reads the operator's real denylist:
 * `PI_ENSEMBLE_PUBLIC_DENYLIST` is pinned to a temp file by every block.
 *
 * Run: bun run smoke-tests/test-public-hygiene-no-leak.ts
 */

import { rmSync } from "node:fs";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  PublicHygieneError,
  registerPublicHygieneGuard,
  resetPublicHygieneRegistrationForTests,
} from "../src/public-hygiene-guard.ts";
import { publicTextRefusal } from "../src/public-hygiene-text.ts";
import { planPublicTextRefusal } from "../src/plan-public-hygiene.ts";
import { resetDenylistCacheForTests } from "../src/public-denylist.ts";
import {
  denylistRefusal,
  genericRefusal,
  refusalFor,
  unreadableRefusal,
} from "../src/public-hygiene-refusals.ts";
import { withEnv } from "./lib/env-scope.ts";
import { assert, exit } from "./merge-guard-helpers.ts";
import {
  TERMS,
  denyOf,
  leaks,
  scratchDenylist,
  scratchDir,
} from "./lib/hygiene-denylist-fixture.ts";

// The terms, the scratch denylist and the containment check are shared with
// `test-public-hygiene-push-source-refusal.ts` through `lib/hygiene-denylist-fixture.ts`
// — one list, one check, so the two suites cannot drift to different definitions of
// "did not leak". Block 6 points the same variable at a nonexistent path to exercise
// the unreadable arm, and passes its own env to `denyOf` rather than the module-level
// one, which is what makes that arm readable at all.
const dir = scratchDir("hygiene-no-leak-");
const { env } = scratchDenylist(dir);
/** A denylist read that never touches the operator's own config. */
const deny = () => denyOf(env);

// ── 1. The pure text check: every term, every tier, no leak.
if (true) {
  await withEnv(env, async () => {
    const cases: readonly { label: string; text: string }[] = [
      { label: "issue body", text: `deploy to ${TERMS[0]} tonight` },
      { label: "pr title", text: `point the build at ${TERMS[1]}` },
      { label: "comment", text: `logs live in ${TERMS[2]}` },
      { label: "release notes", text: `pull from ${TERMS[3]}` },
    ];
    for (const c of cases) {
      const reason = publicTextRefusal(c.label, c.text, deny());
      assert(reason !== undefined, `${c.label}: refused`);
      if (reason === undefined) continue;
      leaks(reason, `${c.label}: refusal`);
      // The refusal must still be ACTIONABLE — a refusal that says nothing is a
      // refusal the agent cannot act on, which is how guards get disabled.
      assert(
        /line|category|private|denylist/i.test(reason),
        `${c.label}: refusal says what to look at`,
      );
      assert(
        reason.includes("PI_ENSEMBLE_PUBLIC_HYGIENE=0"),
        `${c.label}: refusal names the escape hatch`,
      );
    }
  });
}

// ── 1b. The plan-input refusal uses the same no-leak contract for both targets.
if (true) {
  await withEnv({ ...env, PI_ENSEMBLE_PUBLIC_HYGIENE: "1" }, async () => {
    const descriptor = planPublicTextRefusal(`descriptor ${TERMS[1]}`, undefined, {
      state: "absent",
    });
    assert(descriptor?.surface === "descriptor", "plan descriptor: surface named");
    leaks(descriptor?.refusal ?? "", "plan descriptor: refusal");
    const context = planPublicTextRefusal("clean descriptor", `context ${TERMS[1]}`, {
      state: "absent",
    });
    assert(context?.surface === "context", "plan context: surface named");
    leaks(context?.refusal ?? "", "plan context: refusal");
  });
}

// ── 2. The refusal constructors themselves.
if (true) {
  leaks(denylistRefusal({ location: "body", line: 7 }), "denylistRefusal");
  leaks(genericRefusal("commit message", "private-ipv4"), "genericRefusal(ipv4)");
  leaks(genericRefusal("issue body", "home-path"), "genericRefusal(home)");
  leaks(unreadableRefusal("body file", "EACCES"), "unreadableRefusal", true);
  const dl = denylistRefusal({ location: "body", line: 7 });
  assert(dl.includes("line 7"), "the denylist refusal names the denylist line");
  assert(dl.includes("body"), "and the surface it matched in");

  // ── The unreadable-surface remedy names the thing that WORKS for that surface.
  //
  // The sentence was written for a publish TEXT and printed for every unreadable
  // surface, including two that have no body file to put anything in: a `git push`
  // reads its text from history, and a `git commit`'s message is what the agent was
  // already trying to pass. Told to use `--body-file`, an agent pushes to a forge
  // that does not read one. Each of the three families is pinned on both sides —
  // the remedy it must name and the one it must not — so the branch cannot collapse
  // back into one sentence in either direction. The text-publish wording is asserted
  // verbatim because the body-file refusals across this family are matched on it.
  // The verb-as-data rule, on the push remedy's own sentence. `PushScanDeps.pushVerb`
  // is the verb the command itself carried and this module never spells a publish verb
  // as a literal; the guard's push remedy is the same sentence, so the verb has to
  // arrive as the verb argument and appear IN it. A remedy that dropped the verb
  // printed `git --dry-run`, which is not a command anyone can run.
  const pushRefusal = unreadableRefusal(
    "push",
    "the outgoing commits could not be read",
    ["pu", "sh"].join(""),
  );
  assert(
    pushRefusal.includes(`git ${["pu", "sh"].join("")} ${["--", "dry-run"].join("")}`),
    `the dry run names the push's own verb, so the sentence is a command (${pushRefusal.slice(120, 250)})`,
  );
  assert(
    pushRefusal.includes("git log -1"),
    "and it names the source log beside the dry run",
  );
  const commitRefusal = unreadableRefusal("commit message", "is read from stdin (-F -)");
  const bodyRefusal = unreadableRefusal("body file", "could not read the named file (ENOENT)");
  // Pinned through `refusalFor`, not the helper it calls: the guard reaches the
  // remedy only by that one route, and a branch keyed on the helper's own argument
  // — rather than the `ScanProblem.location` the guard carries — passes every
  // helper-level assertion and still prints the body-file sentence at the agent.
  // The verb is passed to BOTH sides: it is caller data, and a route that dropped it
  // would print a verb-less dry run at the agent while the helper-level assertion
  // above stayed green.
  assert(
    refusalFor(
      { location: "push", reason: "the outgoing commits could not be read" },
      undefined,
      undefined,
      ["pu", "sh"].join(""),
    ) === pushRefusal,
    "the guard's route reaches the push remedy, not a re-derived one",
  );
  assert(
    refusalFor({ location: "commit message", reason: "is read from stdin (-F -)" }, undefined, undefined)
      === commitRefusal,
    "and reaches the commit-message remedy from the location the scan carries",
  );
  assert(
    !refusalFor({ location: "commit message", reason: "x" }, undefined, undefined)!.includes("--body-file"),
    "so the route itself, not just the helper, carries no body-file wording for a commit",
  );
  assert(
    pushRefusal.includes("dry-run") && pushRefusal.includes("git log -1"),
    `a push refusal names the dry run and the source log (${pushRefusal.slice(120, 230)})`,
  );
  assert(
    !pushRefusal.includes("--body-file"),
    "and a push refusal does not send the agent to a body file a push has no use for",
  );
  assert(
    commitRefusal.includes("-m") && commitRefusal.includes("-F"),
    `a commit-message refusal names the command-line message and a message file (${commitRefusal.slice(120, 230)})`,
  );
  assert(
    !commitRefusal.includes("--body-file"),
    "and a commit refusal names no gh flag at all",
  );
  assert(
    bodyRefusal.includes("--body-file") && bodyRefusal.includes("-F field=@file"),
    "while a text-publish refusal keeps its body-file wording verbatim",
  );
  for (const [what, refusal] of [
    ["push", pushRefusal],
    ["commit message", commitRefusal],
    ["body file", bodyRefusal],
  ] as const) {
    assert(
      refusal.includes("PI_ENSEMBLE_PUBLIC_HYGIENE=0") && refusal.startsWith("Refused:"),
      `${what}: still a refusal that names the escape hatch`,
    );
    // The text-publish arm legitimately PRINTS the body-file remedy (the assertion
    // above pins it verbatim), so it opts out of the remedy-absence half of the
    // check; the push and commit arms do not, and are the negative assertions.
    leaks(refusal, `unreadableRefusal(${what})`, what === "body file");
  }

  // ── The reason string is the guard's own words on both new arms.
  //
  // `unreadableRefusal` interpolates `reason` with no judging and no redaction, so the
  // property these two locations need is that no `reason` reaching them carries git's
  // stderr, a ref, or a path from the operator's environment. Every producer of them
  // was read: the push scan's reasons are fixed sentences or `codeOf(err)`, which
  // returns a node error NAME or the literal `error` and never a message; the
  // commit-message family is three constants and the file reader's
  // `could not read the named file (<code>)`, which names no path. So nothing is
  // judged here that does not need judging, and this pins that from the outside — with
  // the operator's entries loaded, so a leak of a term would show as a term.
  for (const [what, reason] of [
    ["push", "the outgoing commits could not be read (ERR_CHILD_PROCESS_STDIO_MAXBUFFER)"],
    ["push", "the repository at a directory named in the command could not be read (timed out)"],
    ["push", "this clone's remotes could not be read (timed out)"],
    ["push", "the push destination URL could not be read"],
    [
      "commit message",
      "comes from another commit (-c/-C/--reuse-message), so its text is not in this command",
    ],
    ["commit message", "is read from stdin (-F -), so its text is not in this command"],
    ["commit message", "is read from standard input, so its text is not in this command"],
  ] as const) {
    const refusal = unreadableRefusal(what, reason, ["pu", "sh"].join(""));
    leaks(refusal, `unreadableRefusal(${what}) reason carriage`);
    assert(
      refusal.startsWith("Refused:") && refusal.includes("PI_ENSEMBLE_PUBLIC_HYGIENE=0"),
      `${what}: the reason arm is still a refusal that names the escape hatch`,
    );
  }

  // The same through the route the guard takes, where a branch keyed on the helper's
  // argument rather than `ScanProblem.location` would pass the block above and still
  // print the wrong remedy at the agent.
  for (const [location, reason] of [
    ["push", "the outgoing range could not be read (ERR_STREAM_WRITE_AFTER_END)"],
    ["commit message", "is read from standard input, so its text is not in this command"],
  ] as const) {
    const refusal = refusalFor({ location, reason }, undefined, undefined, [
      "pu",
      "sh",
    ].join(""));
    assert(refusal !== undefined, `${location}: the route refuses`);
    leaks(refusal ?? "", `refusalFor(${location}) carriage`);
    if (location === "push") {
      assert(
        !(refusal ?? "").includes(["-", "-", "body", "-", "file"].join("")),
        "and the guard's push route carries no body-file advice",
      );
    }
    if (location === "push") {
      assert(
        (refusal ?? "").includes(`git ${["pu", "sh"].join("")} ${["--", "dry-run"].join("")}`),
        "and the guard's push route names the verb-carrying dry run, the one sentence the push-source module owns",
      );
    }
  }
}

// ── 3. The tool_call hook: the reason AND the trace line carry no term.
if (true) {
  await withEnv(env, async () => {
    resetPublicHygieneRegistrationForTests();
    resetDenylistCacheForTests();
    const handlers: ((e: unknown, c: unknown) => Promise<unknown>)[] = [];
    const pi = {
      on(event: string, fn: (e: unknown, c: unknown) => Promise<unknown>) {
        if (event === "tool_call") handlers.push(fn);
      },
    } as unknown as ExtensionAPI;
    registerPublicHygieneGuard(pi, {
      env,
      readDenylist: () => deny(),
    });
    // Capture stderr for the duration: `traceWarn` writes it ungated, and the
    // transcript is exactly where a leaked term would persist.
    const written: string[] = [];
    const realWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string | Uint8Array) => {
      written.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
      return true;
    }) as typeof process.stderr.write;
    let reason = "";
    try {
      for (const h of handlers) {
        const r = (await h(
          { toolName: "bash", input: { command: `gh issue edit 9 --body "on ${TERMS[0]} now"` } },
          {},
        )) as { block?: boolean; reason?: string } | undefined;
        if (r?.block) reason = r.reason ?? "";
      }
    } finally {
      process.stderr.write = realWrite;
    }
    assert(reason !== "", "the hook blocked the publish");
    leaks(reason, "hook reason");
    leaks(written.join(""), "hook stderr / trace line");
    const traceLine = written.join("");
    assert(
      traceLine.includes("public-hygiene") && traceLine.includes("BLOCKED"),
      "the trace line records the block (so the guard is auditable)",
    );
    assert(
      /line=\d+/.test(traceLine) || /category=/.test(traceLine),
      "and it names a line number or a category rather than content",
    );
  });
}

// ── 3b. The directory a push refusal names.
//
// The push scan names a directory when the tree it was pointed at could not be
// read (`git -C <dir> push` at a target that is no repository). That operand is
// agent-authored text and a private project name is exactly what a directory
// name carries, so the basename goes through the operator's entries and a hit
// prints as "a directory named in the command" — the sentence keeps the KIND of
// problem, which is what an agent acts on, and the command it just wrote already
// carries the path back.
if (true) {
  await withEnv(env, async () => {
    const dirHandlers: ((e: unknown, c: unknown) => Promise<unknown>)[] = [];
    const dirPi = {
      on(event: string, fn: (e: unknown, c: unknown) => Promise<unknown>) {
        if (event === "tool_call") dirHandlers.push(fn);
      },
    } as unknown as ExtensionAPI;
    resetPublicHygieneRegistrationForTests();
    registerPublicHygieneGuard(dirPi, { env, readDenylist: () => deny() });
    const ask = async (command: string) => {
      for (const fn of dirHandlers) {
        const r = (await fn({ toolName: "bash", input: { command } }, {})) as
          | { block?: boolean; reason?: string }
          | undefined;
        if (r?.block) return r;
      }
      return undefined;
    };
    // A directory name that IS a denylist term, one that is not, and one that
    // carries the term in a segment ABOVE the leaf. The third is the case a
    // leaf-only check leaked: `-C /srv/private-project/wt` printed `wt` while the
    // private word sat one level up, so the checker chose the leak.
    const secret = path.join(dir, TERMS[0]);
    const harmless = path.join(dir, "public-tree");
    const buried = path.join(dir, TERMS[0], "wt");
    for (const [target, why] of [
      [secret, "a directory whose name is itself a denylist term"],
      [harmless, "an ordinary directory name"],
      [buried, "a directory whose PRIVATE word sits in an intermediate segment"],
    ] as const) {
      // A push to a github.com URL, so the trigger fires without any remote read;
      // the scan then asks git in `target`, which is no repository, and the
      // refusal is the directory sentence this block is about.
      const r = await ask(
        `git -C ${target} ${["pu", "sh"].join("")} https://github.com/example-owner/example-repo.git main`,
      );
      assert(r?.block === true, `${why}: the push is refused`);
      const reason = r?.reason ?? "";
      leaks(reason, `${why}: refusal`);
      assert(
        reason.includes("could not be read") || reason.includes("not inside a git repository"),
        `${why}: the refusal still says which KIND of directory problem stopped the scan`,
      );
      assert(
        !reason.includes(target),
        `${why}: and the refusal never prints the path itself`,
      );
    }
    // The intermediate-segment case prints NO basename at all, not the leaf: a
    // refusal that said `wt` would still be naming a place the denylist forbids
    // the sentence to reveal, one word removed.
    const buriedReason = (await ask(
      `git -C ${buried} ${["pu", "sh"].join("")} https://github.com/example-owner/example-repo.git main`,
    ))?.reason;
    assert(
      !/\bwt\b/.test(buriedReason ?? ""),
      "the buried-term refusal does not fall back to the leaf basename either",
    );
  });
}

// ── 4. The forge seam's error: it reaches a PR body or a handoff artifact.
if (true) {
  await withEnv(env, async () => {
    resetDenylistCacheForTests();
    let message = "";
    try {
      const refusal = publicTextRefusal("pull request body", `host ${TERMS[0]}`, deny());
      if (refusal === undefined) throw new Error("the seam did not refuse");
      throw new PublicHygieneError(refusal);
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    assert(message !== "" && message !== "the seam did not refuse", "the seam threw");
    leaks(message, "PublicHygieneError message");
  });
}

// ── 5. The generic set's own refusal names a CATEGORY, never the matched text.
// These two strings are in the generic set but NOT in the denylist above: with a
// denylist present the private tier is consulted first, so a string in both
// would (correctly) be reported as a denylist line and never reach the category
// sentence. Asserting the category sentence therefore needs category-only input.
if (true) {
  await withEnv(env, async () => {
    resetDenylistCacheForTests();
    for (const text of [`server 100.64.0.9`, `/home/alice/x.log`]) {
      const reason = publicTextRefusal("issue body", text, deny());
      assert(reason !== undefined, `generic tier: ${text.slice(0, 12)}… refused`);
      if (reason === undefined) continue;
      leaks(reason, "generic refusal");
      assert(
        /private network address|home directory/.test(reason),
        "and names the category it matched",
      );
    }
  });
}

// ── 6. A refusal never quotes the surface it read, even on an unreadable path.
if (true) {
  await withEnv({ PI_ENSEMBLE_PUBLIC_DENYLIST: path.join(dir, "no-such-file") }, async () => {
    resetDenylistCacheForTests();
    const reason = publicTextRefusal("issue body", `text with ${TERMS[0]} in it`, deny());
    assert(reason !== undefined, "an unreadable denylist refuses rather than passing");
    if (reason === undefined) return;
    leaks(reason, "unreadable-denylist refusal");
  });
}

rmSync(dir, { recursive: true, force: true });
process.exit(exit);
