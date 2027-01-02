/**
 * What `judge` prints when the OPERATOR'S ENTRIES FILE is not there.
 *
 * Split out of `test-public-hygiene-push-source-refusal.ts` at the denylist-state
 * seam: that file covers the refusal of a push source whose read failed, judged
 * against the operator's entries; this one covers the same refusal for an operator
 * who has no entries file at all — the normal configuration for a self-hosted run,
 * which is the state the built-in generic tier alone protects.
 *
 * Two of `judge`'s three states are decided by `deny.state`, and the two rules they
 * encode must not be confused:
 *
 *   - **`absent` consults the generic tier.** The generic set needs no file, so the
 *     absence of one is no reason to skip it; `publicTextProblem` returns early only
 *     on `unreadable` and `describeDir` hides a phrase on all three states. A
 *     fragment the generic set classifies is withheld, and one it does not classify
 *     prints.
 *   - **`absent` still does not consult the OPERATOR'S ENTRIES.** There is no list
 *     to consult, and withholding every fragment on that strength would blank every
 *     diagnostic in the module for the commonest configuration. A term the scratch
 *     list would have matched — and the generic set does not classify — therefore
 *     still prints. That half of the asymmetry is deliberate, and the control below
 *     is its pin.
 *
 *   - **`unreadable` withholds everything.** A list the guard could not read is a
 *     list whose entries it cannot rule out, so no fragment is safe to name. This
 *     is the arm the module header calls load-bearing, and it is the one an
 *     inverted state test would silently turn into a printer: the block at the end
 *     drives it directly, since no other suite in this family reaches `judge` in
 *     that state.
 *
 * Terms, env and the containment check come from `lib/hygiene-denylist-fixture.ts`,
 * and the clause reader from `lib/hygiene-refusal-clause.ts` — one definition of
 * "which fragment did this refusal actually print", shared with the sibling suite.
 *
 * Run: bun run smoke-tests/test-public-hygiene-push-source-generic.ts
 */
import { rmSync } from "node:fs";
import { genericCategoryOf, matchDenylist, parseDenylist } from "../src/public-denylist.ts";
import {
  WITHHELD_NAME,
  judge,
  pushSourceDiagnostic,
  pushSourceRefusal,
} from "../src/public-hygiene-push-source.ts";
import { traceVerdict } from "../src/public-hygiene-verdict.ts";
import { withEnv } from "./lib/env-scope.ts";
import {
  PUSH_VERB,
  TERMS,
  denyOf,
  scratchDenylist,
  scratchDir,
} from "./lib/hygiene-denylist-fixture.ts";
import { printedOf } from "./lib/hygiene-refusal-clause.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const dir = scratchDir("hygiene-push-source-generic-");
const { env } = scratchDenylist(dir);
/** A denylist read that never touches the operator's own config. */
const deny = () => denyOf(env);

/** The read the accept arm is driven by: exit 0, non-oid stdout, nothing killed. */
const oddOutput = (stdout: string): Parameters<typeof pushSourceRefusal>[1] => ({
  ok: false,
  kind: "odd-output",
  problem: "rev-parse failed",
  git: {
    flags: ["--verify", "--quiet"],
    code: 0,
    killed: false,
    signal: null,
    stderr: "",
    stdout,
  },
});

/** The refusal for a read that exited 0 and printed `text` on stdout, with no entries file. */
const printed = (text: string): string =>
  pushSourceRefusal(
    {
      subcommand: "rev-parse",
      flags: ["--verify", "--quiet"],
      pushVerb: PUSH_VERB,
      source: "a-source-with-no-private-name",
      cwd: "/tmp/an/ordinary/tree",
      denylist: { state: "absent" },
      standing: "a push source could not be resolved to a commit",
    },
    oddOutput(text),
  );

const ORDINARY = "warning: rev-parse printed unexpected text";

/** Drive the same judged detail through the terminal verdict channel. */
function traceSource(
  facts: Parameters<typeof pushSourceRefusal>[0],
  read: Parameters<typeof pushSourceRefusal>[1],
): void {
  pushSourceRefusal(facts, read);
  traceVerdict({
    kind: "unreadable",
    location: "push",
    length: 0,
    detail: pushSourceDiagnostic(facts, read),
  });
}

// ── The generic tier applies on `absent` too (#2700 adversarial round 4).
//
// `judge` used to consult only the operator's entries whenever the entries file was
// absent, so in the normal configuration git's own stdout reached the refusal and the
// ungated `traceWarn` unchecked and a private IPv4 or a `/home/<user>/…` path printed
// verbatim. The accept arm (exit 0, non-oid stdout) is the arm the reviewer
// reproduced, and it is driven here by crafted reads because the fragments under
// judgement are printed text, not filesystem state.
if (true) {
  await withEnv(env, async () => {
    // The precondition the block turns on: the arm really is the accept arm, so
    // `WITHHELD_NAME` below cannot be another arm's placeholder.
    assert(
      printedOf(printed(ORDINARY)) === ORDINARY,
      "the accept arm is the one under test: an ordinary stdout prints verbatim on `absent`",
    );
    // Two shapes, two generic categories, each fixture carrying ONE of them so the
    // assertions are independent of each other.
    for (const [what, text] of [
      ["a private IPv4", "fatal: bad object 10.2.3.4"],
      ["a personal home path", "warning: could not read refs under /home/alice/x"],
    ] as const) {
      const refusal = printed(text);
      assert(
        printedOf(refusal) === WITHHELD_NAME,
        `${what} in git's stdout is withheld with no entries file (printed: ${printedOf(refusal).slice(0, 46)}…)`,
      );
      assert(
        refusal.includes("Refused:") && refusal.includes("PI_ENSEMBLE_PUBLIC_HYGIENE=0"),
        `${what}: the withheld stdout still leaves a refusal that names the escape hatch`,
      );
      // The ungated mirror of the same judgement. `traceWarn` prints `source=` and
      // `cwd=` straight out of `judge`, so those two fields are the trace's own copy
      // of the fragment; a crafted read cannot shape them (the scan re-derives both
      // from the command), so the fragment is named where `judge` reads it and the
      // same value is asserted withheld there as here.
      const written: string[] = [];
      const realWrite = process.stderr.write.bind(process.stderr);
      process.stderr.write = ((chunk: string | Uint8Array) => {
        written.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
        return true;
      }) as typeof process.stderr.write;
      try {
        traceSource(
          {
            subcommand: "rev-parse",
            flags: ["--verify", "--quiet"],
            pushVerb: PUSH_VERB,
            source: text,
            cwd: text,
            denylist: { state: "absent" },
            standing: "a push source could not be resolved to a commit",
          },
          oddOutput(""),
        );
      } finally {
        process.stderr.write = realWrite;
      }
      const traceLine = written.join("");
      assert(
        traceLine.includes("public-hygiene: BLOCKED publish unreadable") && !traceLine.includes(text),
        `and the ungated trace line withholds that ${what} from its own copies of the fragment`,
      );
    }
    // The OPERATOR half of the asymmetry, unchanged: a fragment the generic set does
    // not classify still prints with no entries file, even though the scratch list
    // would have matched it. `absent` means the entries are not consulted, and that
    // is deliberate — this assertion is its pin, and it is what keeps the withholdings
    // above from being an arm that withholds by shape.
    const operatorOnly = `warning: rev-parse printed ${TERMS[0]} twice`;
    const entries = deny();
    assert(
      genericCategoryOf(operatorOnly) === undefined &&
        matchDenylist(entries.state === "ok" ? entries.entries : [], operatorOnly) !== undefined,
      "the control fragment is invisible to the generic set and matched by the operator's entries",
    );
    assert(
      printedOf(printed(operatorOnly)) === operatorOnly,
      "so with no entries file it still prints — the generic tier did not turn `absent` into `unreadable`",
    );
    // And an ordinary fragment still prints, so the generic tier did not blank the
    // diagnostics of every operator who has no entries file.
    assert(
      printedOf(printed(ORDINARY)) === ORDINARY,
      "an ordinary non-private fragment still prints on `absent` — diagnostics are not blanked",
    );
  });
}

// ── `unreadable` withholds every fragment (#2700 adversarial round 5).
//
// The three states of `judge` are decided by two comparisons, and the second one
// (`deny.state !== "absent"`) is what keeps a denylist file the guard could not read
// from becoming a permission slip. Flipping it to `=== "absent"` keeps every `absent`
// and every `ok` assertion in this family green — the two arms above pass either way,
// because they exercise the other two states — and turns the state `public-denylist.ts`
// says "must not read as 'no list'" into exactly that: every source, directory and git
// answer printed verbatim for an operator whose denylist is unreadable. `readPublicDenylist`
// cannot produce that state on demand here (a missing file is ENOENT, which is
// `absent`), so the state is constructed, as `public-denylist.ts`'s own header says the
// states are:
//   - the pure control, on the same fragment the `absent` arm prints, so the withheld
//     answer is the STATE and not the fragment's shape;
//   - the same fragment through the refusal's accept arm, which is the surface that
//     prints it (and the ungated `traceWarn`'s copy of it), so the assertion is on
//     where the leak would actually appear.
{
  assert(
    judge(ORDINARY, { state: "unreadable", reason: "EACCES" }) === WITHHELD_NAME,
    "`unreadable` withholds a fragment that `absent` prints",
  );
  const unreadable = (text: string): string =>
    pushSourceRefusal(
      {
        subcommand: "rev-parse",
        flags: ["--verify", "--quiet"],
        pushVerb: PUSH_VERB,
        source: "a-source-with-no-private-name",
        cwd: "/tmp/an/ordinary/tree",
        denylist: { state: "unreadable", reason: "EACCES" },
        standing: "a push source could not be resolved to a commit",
      },
      oddOutput(text),
    );
  // Precondition: the same fragment does print on `absent`, in this same arm, so the
  // withheld answer below cannot come from the fragment or the arm.
  assert(
    printedOf(printed(ORDINARY)) === ORDINARY && printedOf(unreadable(ORDINARY)) === WITHHELD_NAME,
    "same fragment, same arm: printed on `absent`, withheld on `unreadable` — the state decides",
  );
  // And the term-bearing fragment, which the generic set does not classify, so the
  // withhold cannot be credited to the generic tier either: on `unreadable` an
  // ordinary-looking fragment goes too, which is the whole point of the arm.
  assert(
    printedOf(unreadable(`warning: rev-parse printed ${TERMS[0]} twice`)) === WITHHELD_NAME,
    "a fragment only the operator's entries would catch is withheld on `unreadable` too",
  );
}

{
  const privateCwd = "/srv/private-project/wt";
  const denylist = { state: "ok" as const, entries: parseDenylist("regex:^private-project$") };
  const facts: Parameters<typeof pushSourceRefusal>[0] = {
    subcommand: "rev-parse",
    flags: ["--verify", "--quiet"],
    peel: "commit",
    pushVerb: PUSH_VERB,
    source: "ordinary-source",
    cwd: "/tmp/public-tree",
    denylist,
    standing: "a push source could not be resolved to a commit",
  };
  const read: Parameters<typeof pushSourceRefusal>[1] = {
    ok: false,
    kind: "odd-output",
    problem: "rev-parse failed",
    git: {
      flags: ["--verify", "--quiet"],
      code: 128,
      killed: false,
      signal: null,
      stderr: `fatal: could not read ${privateCwd}`,
      stdout: "",
    },
  };
  const detail = pushSourceDiagnostic(facts, read);
  const written: string[] = [];
  const realWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array) => {
    written.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  }) as typeof process.stderr.write;
  try {
    pushSourceRefusal(facts, read);
    traceVerdict({ kind: "unreadable", location: "push", length: 0, detail });
  } finally {
    process.stderr.write = realWrite;
  }
  const terminal = written.join("");
  assert(terminal.includes("BLOCKED publish unreadable"), "the terminal verdict is traced");
  assert(!terminal.includes("private-project"), "an anchored path entry cannot leak through git stderr");
}

rmSync(dir, { recursive: true, force: true });
process.exit(exit);
