/**
 * The push-SOURCE refusal is safe to print, and it classifies what it prints.
 *
 * Split from `test-public-hygiene-no-leak.ts` at the module seam (#2700): that file
 * covers the leak property for a refusal of a SURFACE (a text, a file, a directory),
 * and this one covers the same property plus the CLASSIFICATION for
 * `public-hygiene-push-source.ts`, the refusal of a failed `git rev-parse`. The
 * module owns two rules and they need different controls:
 *
 *   - **no term** — its source, its directory and git's own output are all
 *     agent-authored or agent-influenced text, and the ungated `traceWarn` that
 *     mirrors them reaches the headless console and the run transcript verbatim;
 *   - **the right side of the divide** — "git says the ref is absent" sends the agent
 *     to their refspec, "git could not be asked" sends them to their git, and both are
 *     refusals, so getting them backwards leaks nothing and passes nothing. It is still
 *     a confident wrong answer about a ref, which is the one thing a diagnostic exists
 *     not to be.
 *
 * Terms, env and the containment check come from `lib/hygiene-denylist-fixture.ts`:
 * the same list the rest of this family checks, so the two suites cannot drift to
 * different definitions of "did not leak".
 *
 * Run: bun run smoke-tests/test-public-hygiene-push-source-refusal.ts
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execp } from "../src/exec.ts";
import { scanPushRange } from "../src/public-hygiene-push.ts";
import { traceVerdict } from "../src/public-hygiene-verdict.ts";
import {
  WITHHELD_NAME,
  judge,
  pushSourceRefusal,
} from "../src/public-hygiene-push-source.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { withEnv } from "./lib/env-scope.ts";
import { assert, exit } from "./merge-guard-helpers.ts";
import {
  GITHUB_URL,
  PUSH_VERB,
  TERMS,
  denyOf,
  leaks,
  scratchDenylist,
  scratchDir,
} from "./lib/hygiene-denylist-fixture.ts";
import { between } from "./lib/hygiene-refusal-clause.ts";

const dir = scratchDir("hygiene-push-source-");
const { env } = scratchDenylist(dir);
/** A denylist read that never touches the operator's own config. */
const deny = () => denyOf(env);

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
      assert(
        !written.join("").includes("BLOCKED"),
        "a non-terminal scan does not emit a BLOCKED verdict",
      );
      const problem = scanned.problems[0];
      if (problem) {
        traceVerdict({
          kind: "unreadable",
          location: problem.location,
          length: 0,
          ...(problem.detail === undefined ? {} : { detail: problem.detail }),
        });
      }
      reason = problem?.reason ?? "";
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
      written.join("").includes("public-hygiene: BLOCKED publish unreadable"),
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

// ── 10. Git's generic fatal exit is "could not be asked", never "the ref is
// absent" (#2700 adversarial round 2).
//
// `verdictOf` used to accept exit 128 as one git reserves for a missing ref. It is
// not: 128 is git's FATAL exit, and the broken-clone complaints live in it — `not a
// git repository`, `dubious ownership`, an unreadable object store. A broken clone was
// reported as `git says the ref is absent (git exited 128 saying fatal: not a git
// repository …)`, which sends the agent to their refspec for a repository git could not
// open. Neither fail-open (the verdict stays `unreadable`) nor a leak (stderr is
// judged) — and still the wrong instruction to act on. Reachable from the read AS IT
// RUNS, not only from a hypothetical `quiet: false` call: measured against the real
// executor below, `--quiet` does not keep a broken `GIT_DIR` from exiting 128 with that
// stderr, and `execp` hands the shape back verbatim.
//
// The two shapes must land on OPPOSITE sentences, so the rule's false side is caught
// too: exit 1 with no stderr — git's absent-ref answer under `--quiet` — still reads as
// an absent ref. Every assertion is on the clause the module owns (which side it chose),
// never on a substring another arm also prints.
if (true) {
  await withEnv(env, async () => {
    /**
     * The refusal for a read that exited `code` and printed `text` on stderr, in a
     * readable tree with an ordinary source: the only variables are the exit and what
     * git said beside it.
     */
    const said = (code: number | null, text: string): string =>
      pushSourceRefusal(
        {
          subcommand: "rev-parse",
          flags: ["--verify", "--quiet"],
          pushVerb: PUSH_VERB,
          source: "a-source-with-no-private-name",
          cwd: "/tmp/an/ordinary/tree",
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
            stderr: text,
            stdout: "",
          },
        },
      );
    /** Which side of the divide a refusal landed on. */
    const side = (t: string): string =>
      t.includes("git says the ref is absent")
        ? "absent"
        : t.includes("git could not be asked")
          ? "unaskable"
          : "neither";
    // The precondition the case turns on. Without it "unaskable" below could come from
    // another arm rather than from the exit rule under test.
    assert(
      side(said(1, "")) === "absent",
      "git's own absent-ref exit still reads as an absent ref",
    );
    for (const [what, stderr] of [
      ["a non-repository", "fatal: not a git repository: '/nonexistent/gitdir-xyz'"],
      ["a dubious ownership", "fatal: detected dubious ownership in repository at '/tmp/x'"],
      ["an unreadable object store", "fatal: unable to read tree object"],
    ] as const) {
      const refusal = said(128, stderr);
      assert(
        side(refusal) === "unaskable",
        `${what}: exit 128 is a git that broke, not an answer about the ref (${side(refusal)})`,
      );
      assert(
        refusal.includes("git exited 128"),
        `${what}: the refusal still owes the agent the exit git reported`,
      );
      leaks(refusal, `the refusal for ${what}`);
    }
    // The same exit on the executor's own shape — the real read against a broken
    // `GIT_DIR`, as `execp` reports it — classifies the same way, so the pin is not
    // about a hand-written fixture git could not have produced.
    const real = await execp("git", {
      argv: ["rev-parse", "--verify", "--quiet", "nope-no-such-ref^{commit}"],
      cwd: "/tmp",
      env: { ...gitTestEnv(), GIT_DIR: `${"/nonexistent"}/gitdir-xyz` },
    }).then(
      (r) => ({ code: 0 as number | null, stderr: r.stderr ?? "" }),
      (e: { code?: number; stderr?: string }) => ({
        code: (typeof e.code === "number" ? e.code : null) as number | null,
        stderr: e.stderr ?? "",
      }),
    );
    assert(
      real.code === 128 && real.stderr.includes("not a git repository"),
      `the real read reaches the shape under test (exit ${String(real.code)}: ${real.stderr.slice(0, 40)}…)`,
    );
    const fromReal = said(real.code, real.stderr);
    assert(
      side(fromReal) === "unaskable",
      "and that real answer classifies as a git that could not be asked",
    );
    leaks(fromReal, "the refusal for the real broken-clone answer");
  });
}

rmSync(dir, { recursive: true, force: true });
process.exit(exit);
