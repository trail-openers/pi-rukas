#!/usr/bin/env bun
/**
 * test-public-hygiene-read-retry-clause.ts — what a timed-out read may SAY (#2762).
 *
 * `describeTimeout` is the clause a push-source refusal prints when the retry could
 * not clear a wall-clock kill. It is the one place this family prints text it did not
 * write: git's own stderr, or, when the killed process printed nothing, the read's own
 * sentence — which `git-oid-read.ts` builds from the argv git was handed and node
 * builds the same way, so it carries the REF, and a ref is agent-authored text that can
 * itself BE the operator's private term.
 *
 * Three rules, one per direction:
 *
 *   - **judged RAW, then redacted.** Redaction replaces a credential with a marker, so
 *     a term sitting inside the credential is tested against text that no longer holds
 *     it while the un-redacted bytes print. The order is pinned where the 120-character
 *     print bound can hide it: `matchDenylist` matches with `includes`, so a term past
 *     the bound must be judged before the clip, not after.
 *   - **the fallback arm is judged too.** With empty stderr the clause is nothing but
 *     the read's own sentence, so a denylisted ref name must print the withheld phrase
 *     there and an ordinary one must still print, or the arm withholds by shape.
 *   - **no fragment, no withheld phrase.** When nothing was ever there, printing "a name
 *     withheld by the private denylist" tells the operator something was hidden that was
 *     not; a fragment that EXISTS and was withheld still says so.
 *
 * Offline; synthetic terms and tokens only. Split from
 * `test-public-hygiene-read-retry.ts` by the 500-line gate — same family, one
 * concern per file, per AGENTS.md §12.
 */
import { rmSync } from "node:fs";
import { readCommitOid } from "../src/git-oid-read.ts";
import { describeTimeout } from "../src/public-hygiene-read-retry.ts";
import { redactSecrets } from "../src/secret-patterns.ts";
import { withEnv } from "./lib/env-scope.ts";
import {
  TERMS,
  denyOf,
  scratchDenylist,
  scratchDir,
} from "./lib/hygiene-denylist-fixture.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const dir = scratchDir("hygiene-clause-");
const { env } = scratchDenylist(dir);
/** A denylist read that never touches the operator's own config. */
const deny = () => denyOf(env);
/** The operator's entries as a compiled list, for the arm that needs one present. */
const okEntries = denyOf(env).state === "ok" ? denyOf(env).entries : [];

await withEnv(env, async () => {
  const credential = "fatal: could not read from https://user:Hunt2rSecret@db.internal/x";
  const control = describeTimeout(credential, git({ stderr: credential }), { state: "absent" });
  assert(
    control.includes("timed out") && control.includes("Hunt2rSecret") === false,
    `a credential span prints redacted, never verbatim (${control.slice(0, 100)})`,
  );
  assert(
    control.includes("[REDACTED]"),
    "and the redactor's marker is what replaced it, so the sentence says something was withheld there",
  );
  // The precondition that keeps the two below from being an arm that blanks by
  // shape: an ordinary fragment prints verbatim through the same call.
  const ordinary = "fatal: the remote end hung up unexpectedly";
  assert(
    describeTimeout(ordinary, git({ stderr: ordinary }), { state: "absent" }).includes(ordinary),
    "an ordinary stderr fragment prints verbatim on this arm",
  );
  for (const [what, text] of [
    ["a personal home path", "fatal: cannot open /home/alice/x/config for reading"],
    ["a denylist term outside any credential span", `fatal: cannot resolve ${TERMS[0]}-anything`],
    // The case the ordering rule exists for: a term INSIDE the credential, where
    // a redact-then-judge order would test the operator's entries against text the
    // redactor had already blanked and print the un-redacted bytes anyway.
    ["a denylist term inside a credential span", `fatal: auth for https://user:${TERMS[0]}@db.internal/x`],
  ] as const) {
    const refusal = describeTimeout(text, git({ stderr: text }), deny());
    assert(
      refusal.includes("timed out") && !refusal.includes(text),
      `${what}: the fragment is withheld while the cause survives (${refusal.slice(0, 90)})`,
    );
    for (const term of TERMS) {
      assert(!refusal.includes(term), `${what}: and the refusal carries no ${term.slice(0, 6)}…`);
    }
  }
  // The generic tier applies with NO entries file too — a home path is withheld
  // whether or not the operator has a list.
  assert(
    describeTimeout(
      "fatal: cannot open /home/alice/x/config for reading",
      git({ stderr: "fatal: cannot open /home/alice/x/config for reading" }),
      { state: "absent" },
    ).includes("withheld"),
    "a home path is withheld by the built-in generic tier with no entries file",
  );
  // An unreadable list withholds every fragment, which is `judge`'s rule and the
  // reason this arm cannot be reduced to "print the redaction".
  assert(
    describeTimeout(ordinary, git({ stderr: ordinary }), { state: "unreadable", reason: "EACCES" }).includes("withheld"),
    "`unreadable` withholds the fragment an ordinary list prints",
  );
  // Empty stderr AND an empty read sentence — the shape where there was no
  // fragment at all — names the cause and the remedy and prints no withheld
  // clause, because nothing was withheld: there was nothing there.
  const nothing = describeTimeout("", git({ stderr: "" }), deny());
  assert(
    nothing.includes("timed out") && nothing.includes("retry") && !nothing.includes("withheld"),
    `no stderr still produces an actionable clause, and no withheld phrase for a fragment that never existed (${nothing.slice(0, 90)})`,
  );
  // A fragment that EXISTS and was withheld still says so — the arm above must not
  // quiet the phrase that tells the operator something was hidden from them.
  assert(
    describeTimeout("", git({ stderr: "/home/alice/secret" }), deny()).includes("withheld"),
    "a withheld fragment still prints the withheld phrase",
  );
  // The fallback arm of the clause is `problem`, which carries the REF. With empty
  // stderr it is ALL the clause prints, so a denylisted ref name is judged here as it
  // is everywhere else.
  const secretRef = `fatal: rev-parse --verify --quiet feature/${TERMS[0]}-release^{commit} failed: `;
  const secretRefClause = describeTimeout(secretRef, git({ stderr: "" }), deny());
  assert(
    secretRefClause.includes("timed out") && secretRefClause.includes("retry"),
    `a denylisted ref name still names the cause and the remedy (${secretRefClause.slice(0, 90)})`,
  );
  for (const term of TERMS) {
    assert(
      !secretRefClause.includes(term),
      `and the timeout refusal of a denylisted ref prints no ${term.slice(0, 6)}…`,
    );
  }
  assert(
    secretRefClause.includes("withheld"),
    "and says a name was withheld rather than printing the one it refused",
  );
  // The false side: an ordinary ref name on the same arm prints.
  assert(
    describeTimeout(
      "fatal: rev-parse --verify --quiet feature/ordinary-release^{commit} failed: ",
      git({ stderr: "" }),
      deny(),
    ).includes("feature/ordinary-release"),
    "an ordinary ref name on the fallback arm prints verbatim",
  );

  // ── The ordering rule, where the print bound can hide the term.
  //
  // The term sits INSIDE a credential span and past the 120-character print bound,
  // which is the shape that makes the order observable at all: the redactor blanks the
  // span that contains it, so a judge that ran on the redacted bytes tests text that no
  // longer holds the term and prints the head of the very fragment it refused to name.
  // `https://` is a redactor arm of its own, so this is not a hypothetical about what
  // the redactor erases.
  const farTerm = `${"padding of no interest ".repeat(12)}https://user:${TERMS[0]}@db.internal/x`;
  const order = describeTimeout(farTerm, git({ stderr: farTerm }), {
    state: "ok",
    entries: okEntries,
  });
  assert(
    !order.includes(TERMS[0]),
    `a term past the print bound is withheld, not clipped into printability (${order.slice(110, 200)})`,
  );
  assert(
    order.includes("timed out"),
    "and the cause still prints when the fragment cannot",
  );
  // The precondition that keeps the row above from withholding by shape alone: the
  // same bytes with the term OUTSIDE any credential span go through the same operator
  // list, so the list is what decided, not the span.
  const sameLengthNoSpan = `${"padding of no interest ".repeat(12)}${TERMS[0]} and the rest of the line`;
  assert(
    describeTimeout(sameLengthNoSpan, git({ stderr: sameLengthNoSpan }), {
      state: "ok",
      entries: okEntries,
    }).includes("withheld"),
    "and a term outside a span is withheld by the same operator list, on any arm",
  );

  // ── The shared-redactor property, on bytes short enough to survive the bound.
  //
  // Withheld-judging is not redaction: a fragment that SURVIVES judging must still
  // arrive with its credential-shaped span replaced. Asserted against `redactSecrets`
  // on the same bytes, which is the property — not a helper of this suite's own that
  // could quietly agree with itself.
  const token = "ghp_abcdefghijklmnopqrstuvwxyz0123456789ABCD";
  const tokenLine = `fatal: could not authenticate ${token} to origin`;
  const printed = describeTimeout(tokenLine, git({ stderr: tokenLine }), {
    state: "ok",
    entries: okEntries,
  });
  assert(
    !printed.includes(token),
    `a token-shaped span never prints whole (${printed.slice(40, 140)})`,
  );
  assert(
    redactSecrets(tokenLine).text.includes("[REDACTED]") &&
      printed.includes("[REDACTED]") &&
      printed === `git was asked and its read timed out (${redactSecrets(tokenLine).text.slice(0, 120)}); retry the push`,
    `and the clause is the shared redactor's own output for these bytes, marker included (${printed.slice(40, 140)})`,
  );
});

/** The shape `readCommitOid` leaves on a failed read, for the clause's fixtures. */
function git(a: { stderr: string; code?: number; killed?: boolean; signal?: unknown }): NonNullable<
  Exclude<Awaited<ReturnType<typeof readCommitOid>>, { ok: true }>["git"]
> {
  return {
    flags: ["--verify", "--quiet"],
    code: a.code ?? null,
    killed: a.killed ?? true,
    signal: a.signal === undefined ? "SIGKILL" : a.signal,
    stderr: a.stderr,
    stdout: "",
  };
}

rmSync(dir, { recursive: true, force: true });
process.exit(exit);
