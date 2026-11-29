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

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { execp } from "../src/exec.ts";
import {
  PublicHygieneError,
  registerPublicHygieneGuard,
  resetPublicHygieneRegistrationForTests,
} from "../src/public-hygiene-guard.ts";
import { scanPushRange } from "../src/public-hygiene-push.ts";
import {
  WITHHELD_NAME,
  judge,
  pushSourceRefusal,
} from "../src/public-hygiene-push-source.ts";
import { publicTextRefusal } from "../src/public-hygiene-text.ts";
import {
  denylistRefusal,
  genericRefusal,
  unreadableRefusal,
} from "../src/public-hygiene-refusals.ts";
import {
  readPublicDenylist,
  resetDenylistCacheForTests,
  type DenylistRead,
} from "../src/public-denylist.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { withEnv } from "./lib/env-scope.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const dir = mkdtempSync(path.join(tmpdir(), "hygiene-no-leak-"));

/**
 * The terms, built from pieces. Assembled rather than literal so this FILE
 * cannot itself become a copy of the strings it is proving do not leak — the
 * public-hygiene guard reads its own denylist, and a real private host typed
 * into a tracked test file is exactly the leak under test.
 */
const TERMS: readonly string[] = [
  ["example", "private", "host"].join("-"),
  "10.1.2.3",
  ["/home/", "alice", "/work"].join(""),
  ["acme", "internal", "registry"].join("."),
];

const denylistPath = path.join(dir, "denylist");
writeFileSync(denylistPath, `${TERMS.join("\n")}\n`, "utf8");
const env = { PI_ENSEMBLE_PUBLIC_DENYLIST: denylistPath };

/** A github.com repository URL — the host the push scan exists to check. */
const GITHUB_URL = `https://github.com/${["example", "owner"].join("-")}/${["example", "repo"].join("-")}.git`;

/** Every string a refusal could print, joined for one containment check. */
function leaks(haystack: string, label: string): void {
  for (const term of TERMS) {
    assert(!haystack.includes(term), `${label}: does not contain ${term.slice(0, 6)}…`);
  }
}

/** A denylist read that never touches the operator's own config. */
function deny(): DenylistRead {
  resetDenylistCacheForTests();
  return readPublicDenylist(env);
}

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

// ── 2. The refusal constructors themselves.
if (true) {
  leaks(denylistRefusal({ location: "body", line: 7 }), "denylistRefusal");
  leaks(genericRefusal("commit message", "private-ipv4"), "genericRefusal(ipv4)");
  leaks(genericRefusal("issue body", "home-path"), "genericRefusal(home)");
  leaks(unreadableRefusal("body file", "EACCES"), "unreadableRefusal");
  const dl = denylistRefusal({ location: "body", line: 7 });
  assert(dl.includes("line 7"), "the denylist refusal names the denylist line");
  assert(dl.includes("body"), "and the surface it matched in");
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

// ── 7. The push-source refusal: the failing `rev-parse` names no term.
//
// When a push source will not resolve to a commit the scan refuses, and the
// refusal NAMES the read: subcommand, flags, the source the agent typed, the
// directory it ran in, and what git answered. Three of those four are
// agent-authored text, so the operand can itself be the private term — a branch
// or a worktree named after the project the denylist exists to keep out of the
// repo. This block is a real clone (the scan's own directory probe, remote list
// and `rev-parse` must all answer, so a scripted executor that answers nothing
// would be refused for the directory rather than for the source), and the term
// sits in the SOURCE: a directory hit would already have been withheld by
// `describeDir` before this module saw it, and this is the module whose rule is
// "a name withheld", with the ungated `traceWarn` as its dangerous surface.
if (true) {
  await withEnv(env, async () => {
    const clone = mkdtempSync(path.join(tmpdir(), "hygiene-push-source-"));
    const env2 = gitTestEnv();
    const run = (cwd: string, ...args: string[]): Promise<string> =>
      (execp("git", { argv: args, cwd, env: env2 }) as Promise<{ stdout: string }>).then(
        (r) => r.stdout,
      );
    // An empty clone, as `test-public-hygiene-push.ts`'s fixture builds one:
    // `remote add` is what makes the scan's target github.com without the
    // fixture's `remoteUrl` seam, and the branch name is the term.
    await run(clone, "init", "-q", "--initial-branch=main");
    await run(clone, "config", "user.email", "t@example.invalid");
    await run(clone, "config", "user.name", "tester");
    writeFileSync(path.join(clone, "a.txt"), "hello\n", "utf8");
    await run(clone, "add", "a.txt");
    await run(clone, "commit", "-q", "-m", "chore: seed the repository");
    await run(clone, "remote", "add", "origin", GITHUB_URL);
    const secretSource = `${TERMS[0]}-branch`;
    // The push verb assembled from pieces, as `lib/push-fixture.ts` does: the
    // harness that runs the offline suite reads the COMMAND STRING of a child.
    const verb = ["pu", "sh"].join("");
    // The ungated surfaces: the refusal the agent reads AND the stderr the
    // headless console writer and the run transcript capture verbatim.
    const written: string[] = [];
    const realWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string | Uint8Array) => {
      written.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
      return true;
    }) as typeof process.stderr.write;
    let reason = "";
    let control = "";
    try {
      const ask = (source: string) =>
        scanPushRange({
          exec: (cmd, opts) =>
            execp(cmd, {
              argv: opts?.argv,
              cwd: opts?.cwd ?? clone,
              timeout: opts?.timeout,
              maxBuffer: opts?.maxBuffer,
              env: env2,
            }) as Promise<{ stdout: string; stderr?: string }>,
          cwd: clone,
          command: `git ${verb} origin ${source}`,
          pushVerb: verb,
          denylist: deny(),
        });
      const scanned = await ask(secretSource);
      assert(!scanned.scanned, "the unresolvable push source is refused, not passed");
      reason = scanned.problems[0]?.reason ?? "";
      // The control run, on an ordinary source: same scan, same refusal shape.
      control = (await ask("a-source-with-no-private-name")).problems[0]?.reason ?? "";
    } finally {
      process.stderr.write = realWrite;
    }
    const haystack = `${reason}\n${written.join("")}`;
    // The control that keeps the four assertions below from being vacuous: with
    // a source that carries no term the SAME refusal prints that source verbatim
    // — `judge` only withholds a match — so `WITHHELD_NAME` here is the leak rule
    // firing on the term, not an empty fragment or a read that never ran (both of
    // which `judge` also withholds, as "").
    assert(
      control.includes("a-source-with-no-private-name") && !control.includes(WITHHELD_NAME),
      `a source with no private name is still printed verbatim by the same refusal (${control.slice(0, 72)}…)`,
    );
    assert(
      reason.includes(WITHHELD_NAME),
      `and the term-bearing source is withheld in its place (${reason.slice(0, 72)}…)`,
    );
    leaks(reason, "push-source refusal");
    leaks(written.join(""), "push-source refusal / trace lines");
    // The dangerous surface named: `traceWarn` is ungated stderr, so it has to
    // withhold too — and it is the line that carries `source=` verbatim.
    assert(
      written.join("").includes("public-hygiene: BLOCKED push source"),
      "the ungated trace line for the refusal was actually captured",
    );
    assert(
      !haystack.includes(secretSource),
      "neither the refusal nor any captured stderr line prints the source the agent typed",
    );
    // Fail closed must not weaken for being private: the same refusal still
    // refuses and still tells the operator how to switch it off.
    assert(
      reason.includes("PI_ENSEMBLE_PUBLIC_HYGIENE=0"),
      "the withheld-name refusal still names the escape hatch",
    );
    assert(reason.includes("Refused:"), "and still reads as a refusal rather than a pass");
    rmSync(clone, { recursive: true, force: true });
  });
}

// ── 8. A term beyond the printed bound is still withheld (#2700).
//
// The 120-char bound in `judge` bounds what a refusal and the ungated `traceWarn`
// may PRINT, not what is TESTED: a literal entry matches with
// `text.includes(needle)`, so an entry the cut already removed is never matched and
// the sentence prints the head of the fragment it refused to name. An entry is a
// substring, so where it sits in a long fragment is its author's business — hence
// one the cut lands in the middle of, and one entirely past it. Both fragments are
// shapes the module is really handed: `facts.cwd` is the full directory the agent
// named, and the accept arm hands `judge` git's WHOLE stdout, the text
// `git-oid-read.ts` exists to quote. Each is read back out of the clause the
// refusal printed it in, so an assertion means THAT fragment was withheld.
{
  /** A working tree `n` levels deep under `/tmp`, named `leaf`. */
  const tree = (n: number, leaf: string): string =>
    path.join("/tmp", ...Array.from({ length: n }, (_u, i) => `wtree-${String(i)}`), leaf);
  const cut = tree(12, TERMS[0]); // 123 chars: the cut falls INSIDE the entry
  const deep = tree(16, TERMS[0]); // 159 chars: the entry sits wholly past it
  // The refusal for a push source that exited `code` and printed `text` on one
  // stream: `"stderr"` for an absent ref, `"stdout"` for the accept arm.
  const gitSays = (cwd: string, code: number, stream: "stdout" | "stderr", text: string) =>
    pushSourceRefusal(
      {
        subcommand: "rev-parse",
        flags: ["--verify", "--quiet"],
        pushVerb: ["pu", "sh"].join(""),
        source: "a-source-with-no-private-name",
        cwd,
        denylist: deny(),
        standing: "a push source could not be resolved to a commit",
      },
      {
        ok: false,
        kind: "odd-output",
        problem: "rev-parse failed",
        git: {
          flags: ["--verify", "--quiet"],
          code,
          killed: false,
          signal: null,
          stderr: stream === "stderr" ? text : "",
          stdout: stream === "stdout" ? text : "",
        },
      },
    );
  // The judged fragment a refusal printed between two phrases it owns: asserting on
  // THAT clause means the fragment was withheld, not that the term died elsewhere.
  const between = (t: string, open: string, close: string): string => {
    const at = t.indexOf(open);
    const rest = at < 0 ? "" : t.slice(at + open.length);
    const stop = rest.indexOf(close);
    return stop < 0 ? rest : rest.slice(0, stop);
  };
  // The precondition the case turns on. Without it `WITHHELD_NAME` below could be
  // some other arm's answer rather than the leak rule firing on a past-bound match.
  assert(
    cut.length === 123 && deep.length === 159 && cut.indexOf(TERMS[0]) === 103,
    `both directories exceed the printed bound, one with the entry the cut lands in (${cut.length}/${deep.length} chars, entry at ${cut.indexOf(TERMS[0])})`,
  );
  for (const [what, dir] of [
    ["an entry the cut lands in the middle of", cut],
    ["an entry lying entirely past the bound", deep],
  ] as const) {
    const refusal = gitSays(dir, 1, "stderr", "");
    leaks(refusal, `the refusal naming a ${dir.length}-character directory`);
    const printed = between(refusal, "run in ", ": git says");
    assert(printed === WITHHELD_NAME, `${what} is withheld (printed: ${printed.slice(0, 46)}…)`);
    assert(
      refusal.includes("Refused:") && refusal.includes("PI_ENSEMBLE_PUBLIC_HYGIENE=0"),
      `${what}: the refusal still refuses and names the escape hatch`,
    );
  }
  const stdout = `warning: rev-parse could not pick one: HEAD under ${deep} matches a stale ref`;
  const accepted = gitSays("/tmp/an/ordinary/tree", 0, "stdout", stdout);
  leaks(accepted, "the accept-arm refusal whose stdout carries an entry past the bound");
  const printedStdout = between(accepted, "git exited 0 and printed ", ", which is not");
  assert(
    printedStdout === WITHHELD_NAME,
    `that stdout is withheld, not printed up to the bound (printed: ${printedStdout.slice(0, 46)}…)`,
  );
  // And the same length with no entry prints, clipped to the bound — so the
  // withholdings above are matches, not an arm that withholds by shape.
  const benign = tree(16, "public-tree");
  assert(
    judge(benign, deny()) === benign.slice(0, 120),
    "a long fragment with no entry still prints, clipped to the printed bound",
  );
}

// ── 9. The read's OWN sentence is judged against the operator's entries.
//
// `problem` is not "git's wording around something already truncated": it is built
// from the argv git was handed — `git <argv> failed: <stderr>` in `readCommitOid`,
// and the leading-dash refusal with the ref cut to 60 — and on the killed arm where
// stderr is empty its tail falls back to the executor's rejection message, which
// node assembles from that same argv. So the agent's own source is inside it on both
// arms, unjudged unless this call site passes the operator's entries. Judge it with
// an EMPTY list and both arms print the term — which is why the control below asserts
// the same clause prints verbatim when the fragment carries no entry.
if (true) {
  await withEnv(env, async () => {
    const verb = ["pu", "sh"].join("");
    const dashRef = `-${TERMS[0]}-x`;
    const refused: Parameters<typeof pushSourceRefusal>[1] = {
      ok: false,
      kind: "refused",
      problem: `ref "${dashRef.slice(0, 60)}" begins with "-"`,
    };
    // The killed arm as the executor reports it: no exit code, `killed` set, and
    // `problem` falling back to the rejection message because git printed no stderr.
    const killed: Parameters<typeof pushSourceRefusal>[1] = {
      ok: false,
      kind: "odd-output",
      problem: `Command failed: git rev-parse --verify --quiet ${dashRef}`,
      git: {
        flags: ["--verify", "--quiet"],
        code: null,
        killed: true,
        signal: "SIGKILL",
        stderr: "",
        stdout: "",
      },
    };
    /** The `git could not be asked at all (…)` clause, where `problem` is printed. */
    const clause = (t: string): string => {
      const at = t.indexOf("asked at all (");
      return at < 0 ? "" : t.slice(at + "asked at all (".length).split(")")[0] ?? "";
    };
    const ask = (
      source: string,
      read: Parameters<typeof pushSourceRefusal>[1],
      list = deny(),
    ): string =>
      pushSourceRefusal(
        {
          subcommand: "rev-parse",
          flags: ["--verify", "--quiet"],
          pushVerb: verb,
          source,
          cwd: "/tmp/an/ordinary/tree",
          denylist: list,
          standing: "a push source could not be resolved to a commit",
        },
        read,
      );
    // Both shapes reach the same clause — the arm's own words, not another arm's
    // placeholder — so an assertion on it pins THIS fragment.
    assert(
      clause(ask(dashRef, refused)).length > 0 &&
        clause(ask(`-another-${TERMS[0]}-y`, killed)).length > 0,
      "the no-answer clause is the one that prints the read's own sentence",
    );
    for (const [what, source, read] of [
      ["a ref refused for its leading dash", dashRef, refused],
      ["a read the harness killed", `-${TERMS[0]}-killed`, killed],
    ] as const) {
      const refusal = ask(source, read);
      leaks(refusal, `the refusal whose read's sentence carries the term (${what})`);
      // The fact survives the detail: the clause this module owns still says git was
      // not asked, and the refusal is still a refusal with its escape hatch.
      assert(
        refusal.includes("git could not be asked at all"),
        `${what}: the arm's own words survive withholding`,
      );
      assert(
        refusal.includes("Refused:") && refusal.includes("PI_ENSEMBLE_PUBLIC_HYGIENE=0"),
        `${what}: it still refuses and names the escape hatch`,
      );
      const printed = clause(refusal);
      assert(
        printed === WITHHELD_NAME,
        `${what}: the read's own sentence is withheld, not printed (${printed.slice(0, 60)}…)`,
      );
    }
    // The control that keeps the withholdings above from being an arm that blanks by
    // shape: the SAME arm, driven by the SAME facts object, with the operator's list
    // swapped for a bare `{state:"absent"}` (what an operator with no entries file
    // has — `deny()` has entries, so it cannot express this) prints the sentence
    // verbatim. Same code path in, opposite bit out, so the bit is the list.
    // `ask(..., refused)` is the leading-dash arm; `judge` on the executor's message
    // is the killed arm, whose sentence `ask` builds from its own `source`.
    assert(
      clause(ask(dashRef, refused, { state: "absent" })) ===
        `ref "${dashRef.slice(0, 60)}" begins with "-"`,
      "the same arm prints that sentence verbatim when the list holds no entry",
    );
    assert(
      judge(killed.problem, { state: "absent" }) === killed.problem,
      "and the same for the killed read's message",
    );
  });
}

rmSync(dir, { recursive: true, force: true });
process.exit(exit);
