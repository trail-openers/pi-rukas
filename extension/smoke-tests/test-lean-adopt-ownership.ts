#!/usr/bin/env bun
import { type AdoptCheckDeps, type AdoptCheckResult, adoptPrecheck } from "../src/lean/adopt.ts";
/**
 * #2929 AC2/AC4 — the adoption's ownership exception is ONE field wide, and a bad adoption fails
 * closed before any worktree or git is touched.
 *
 * The certificate rules keep the rules; `OWNER_OF_FIELD` relaxes ONLY for the seeded direct
 * outcome. These rows pin both halves of that sentence:
 *
 * (1) the exception is exactly what it says: `ready` may carry `adoptedHead` beside its `adopted`
 *     kind, and nothing else gained ground — the same record with the head on a `publish` step is
 *     still refused as the forgery it is;
 * (2) a forged adoption — a head on any other step, or a non-`adopted` kind carrying one — is
 *     refused at load, because only the seeded `adopted` verdict is the accepted shape;
 * (3) `adoptedHead` is a 40-hex oid or nothing: a truncated, upper-case or missing value is
 *     refused where it is written, not carried;
 * (4) the entry check fails closed on each of AC4's three cases (a head that does not descend from
 *     base, one that touches a gate file, a base the clone cannot resolve), and each refusal names
 *     its cause — with `deps` seams counting every git call, so a refusal that ran a reset or a
 *     provisioning call would show up as a call count, not as a silent pass.
 */
import { outcomeProblem } from "../src/lean/state-outcome.ts";
import { FIXTURE_BASE_SHA, makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const SELF = "test-lean-adopt-ownership.ts";
const check = (cond: boolean, msg: string): void => assert(cond, `${SELF}: ${msg}`);

const HEAD = "d".repeat(40);

const adoptedStep = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  kind: "adopted",
  adoptedHead: HEAD,
  reason: "adopted existing head",
  ...over,
});

// ── (1) The exception, at exactly its stated width.
{
  check(
    outcomeProblem(adoptedStep(), "ready") === undefined,
    "(1) a ready step may record the seeded adoption verdict and head",
  );
  // The relaxation is keyed on the VERDICT, not the field: the same head on any other step's
  // outcome is the forgery the table has always refused.
  for (const state of ["publish", "review", "ci", "handback", "decline", "direct"] as const) {
    const problem = outcomeProblem(adoptedStep(), state);
    check(
      typeof problem === "string" && /adoptedHead/.test(problem),
      `(1) ${state} carrying adoptedHead is refused by the ownership rule (${String(problem)})`,
    );
  }
  // And no other field of a `ready` step's outcome gained an owner: the ordinary ownership
  // refusals still hold on the adoption's own step.
  const forged = outcomeProblem({ ...adoptedStep(), publishedHead: HEAD }, "ready");
  check(
    typeof forged === "string" && /publishedHead/.test(forged),
    `(1) the adoption verdict does not let ready forge a publishedHead (${String(forged)})`,
  );
  const forgedBase = outcomeProblem({ ...adoptedStep(), baseSha: FIXTURE_BASE_SHA }, "ready");
  check(forgedBase === undefined, "(1) ready keeps its own baseSha ownership through the adoption");
}

// ── (2) Only the `adopted` KIND carries the head: a non-adoption outcome cannot borrow it.
{
  const borrowed = outcomeProblem({ kind: "ok", adoptedHead: HEAD, reason: "ready" }, "ready");
  check(
    typeof borrowed === "string" && /adoptedHead/.test(borrowed),
    `(2) an \`ok\` verdict cannot carry an adopted head (${String(borrowed)})`,
  );
  const fellThrough = outcomeProblem({ kind: "adopted", reason: "no head named" }, "ready");
  check(
    typeof fellThrough === "string" && /adoptedHead/.test(fellThrough),
    `(2) an \`adopted\` verdict with no head is refused, not carried (${String(fellThrough)})`,
  );
}

// ── (3) The shape rule: a 40-hex oid or nothing.
for (const bad of [
  "",
  "d1",
  `${"D".repeat(39)}d`,
  `${HEAD}extra`,
  // 40 hex but upper case: `isFullCommitSha` is the loader's own predicate, and a record whose
  // head compares byte-for-byte against git's lowercase answers must be lowercase.
  "D".repeat(40),
]) {
  const problem = outcomeProblem(adoptedStep({ adoptedHead: bad }), "ready");
  check(
    typeof problem === "string",
    `(3) adoptedHead ${JSON.stringify(bad.slice(0, 44))} is refused (${String(problem)})`,
  );
}

// ── (4) The entry check fails closed, naming its cause and touching nothing.
//
// Each case counts every call its `deps` seams received: the check answers from reads, so a run
// that reached a provisioning, reset, or forge-write seam would be seen as a call, not as a pass.
const callCounting = (): {
  deps: AdoptCheckDeps;
  calls: string[];
  script: Record<string, string[]>;
} => {
  const calls: string[] = [];
  const script: Record<string, string[]> = {};
  const deps: AdoptCheckDeps = {
    // `headExists`: `cat-file -e <oid>^{commit}` answers from the script's presence table.
    exists: async (what) => {
      calls.push(`exists:${what.slice(0, 12)}`);
      return (script.exists ?? []).includes(what);
    },
    // The oid the clone holds for a resolvable rev — the record is seeded with this, never the rev.
    resolveRev: async (what) => {
      calls.push(`resolve:${what.slice(0, 12)}`);
      return (script.exists ?? []).includes(what) ? HEAD : "";
    },
    // The three-valued ancestry probe: `yes` / `no` / a throw for a read that could not answer.
    descends: async (base, head) => {
      calls.push(`descends:${base.slice(0, 8)}:${head.slice(0, 8)}`);
      if (script.throw?.includes("descends")) throw new Error("git merge-base could not answer");
      return script.yes?.includes(`${base}:${head}`) === true;
    },
    // The gate-file reader: the paths `base..head` touches; a throw is a read that died.
    touched: async () => {
      calls.push("touched");
      if (script.throw?.includes("touched")) throw new Error("git diff died");
      return script.touched ?? [];
    },
    // The tree's dirt; a throw is a status that could not answer.
    dirty: async () => {
      calls.push("dirty");
      if (script.throw?.includes("dirty")) throw new Error("git status died");
      return script.dirty ?? "";
    },
  };
  return { deps, calls, script };
};

/** The refusal words AC4 names, as each must appear. */
const refusalOf = (r: AdoptCheckResult): string => (r.ok ? "" : `${r.kind} ${r.message}`);

{
  // The clean path first, so a refusal that fires on every case cannot pass as these rows.
  const c = callCounting();
  c.script.exists = [HEAD, FIXTURE_BASE_SHA];
  c.script.yes = [`${FIXTURE_BASE_SHA}:${HEAD}`];
  c.script.touched = ["src/thing.ts", "README.md"];
  const ok = await adoptPrecheck(
    {
      repoRoot: "/unused",
      issue: 7,
      baseSha: FIXTURE_BASE_SHA,
      rev: HEAD,
    },
    c.deps,
  );
  check(
    ok.ok === true,
    `(4a) an adopted head that descends, is clean, touches nothing: accepted (${refusalOf(ok)})`,
  );
  // The accepted path answers from SIX reads and nothing else: two resolutions (the rev and the
  // base, each a `cat-file` and a `rev-parse`'s share of them), the probe, the range, the dirt.
  check(
    c.calls.length === 6 && !c.calls.some((x) => /reset|worktree|push|commit|update-ref/i.test(x)),
    `(4a) the accepted check answered from its own six reads and nothing else (${c.calls.join(",")})`,
  );

  // AC4: a head that does NOT descend from base is refused — and the refusal says so.
  const nd = callCounting();
  nd.script.exists = [HEAD, FIXTURE_BASE_SHA];
  const no = await adoptPrecheck(
    { repoRoot: "/unused", issue: 7, baseSha: FIXTURE_BASE_SHA, rev: HEAD },
    nd.deps,
  );
  check(
    no.ok === false && no.kind === "not-descendant",
    `(4b) a head off the base's history is refused (${refusalOf(no)})`,
  );
  check(
    /descend/.test(refusalOf(no)),
    `(4b) the refusal names the descent it could not see (${refusalOf(no)})`,
  );

  // AC4: an unreadable ancestry read is refused too — a probe that could not answer is never "no",
  // and never "yes": its own words come back under a kind that is not the accepted arm.
  const tr = callCounting();
  tr.script.exists = [HEAD, FIXTURE_BASE_SHA];
  tr.script.throw = ["descends"];
  const unreadable = await adoptPrecheck(
    { repoRoot: "/unused", issue: 7, baseSha: FIXTURE_BASE_SHA, rev: HEAD },
    tr.deps,
  );
  check(
    unreadable.ok === false &&
      /could not tell|could not answer|exited/i.test(refusalOf(unreadable)),
    `(4c) an ancestry read that could not answer is refused as a dead read, never as the definitive no and never as a pass (${refusalOf(unreadable)})`,
  );

  // AC4: a head that touches a gate file is refused, and the refusal lists it.
  const gf = callCounting();
  gf.script.exists = [HEAD, FIXTURE_BASE_SHA];
  gf.script.yes = [`${FIXTURE_BASE_SHA}:${HEAD}`];
  gf.script.touched = ["src/thing.ts", ".github/workflows/ci.yml", "AGENTS.md"];
  const gate = await adoptPrecheck(
    { repoRoot: "/unused", issue: 7, baseSha: FIXTURE_BASE_SHA, rev: HEAD },
    gf.deps,
  );
  check(
    gate.ok === false && gate.kind === "gate-files",
    `(4d) a head that touches gate files is refused (${refusalOf(gate)})`,
  );
  check(
    refusalOf(gate).includes("ci.yml") && refusalOf(gate).includes("AGENTS.md"),
    `(4d) the refusal lists the gate files it found (${refusalOf(gate)})`,
  );

  // A gate-file read that could not answer is also a refusal: an unreadable diff is not an empty one.
  const tu = callCounting();
  tu.script.exists = [HEAD, FIXTURE_BASE_SHA];
  tu.script.yes = [`${FIXTURE_BASE_SHA}:${HEAD}`];
  tu.script.throw = ["touched"];
  const touchedUnreadable = await adoptPrecheck(
    { repoRoot: "/unused", issue: 7, baseSha: FIXTURE_BASE_SHA, rev: HEAD },
    tu.deps,
  );
  check(
    touchedUnreadable.ok === false,
    `(4e) a gate-file read that died is refused, never read as clean (${refusalOf(touchedUnreadable)})`,
  );

  // AC4: a dirty tree is refused — the bytes no commit holds cannot be adopted by a record that
  // says they were. The dirt is named.
  const dr = callCounting();
  dr.script.exists = [HEAD, FIXTURE_BASE_SHA];
  dr.script.yes = [`${FIXTURE_BASE_SHA}:${HEAD}`];
  dr.script.dirty = " M src/thing.ts";
  const dirty = await adoptPrecheck(
    { repoRoot: "/unused", issue: 7, baseSha: FIXTURE_BASE_SHA, rev: HEAD },
    dr.deps,
  );
  check(
    dirty.ok === false && dirty.kind === "dirty",
    `(4f) a dirty run worktree is refused (${refusalOf(dirty)})`,
  );
  check(
    refusalOf(dirty).includes("src/thing.ts"),
    `(4f) the refusal names the dirt (${refusalOf(dirty)})`,
  );

  // A status that could not answer is not a clean tree.
  const du = callCounting();
  du.script.exists = [HEAD, FIXTURE_BASE_SHA];
  du.script.yes = [`${FIXTURE_BASE_SHA}:${HEAD}`];
  du.script.throw = ["dirty"];
  const dirtUnreadable = await adoptPrecheck(
    { repoRoot: "/unused", issue: 7, baseSha: FIXTURE_BASE_SHA, rev: HEAD },
    du.deps,
  );
  check(
    dirtUnreadable.ok === false,
    `(4g) a status that could not answer is refused, never read as clean (${refusalOf(dirtUnreadable)})`,
  );

  // A head the clone cannot resolve at all is refused before ancestry is even asked.
  const ne = callCounting();
  ne.script.exists = [FIXTURE_BASE_SHA];
  const missing = await adoptPrecheck(
    { repoRoot: "/unused", issue: 7, baseSha: FIXTURE_BASE_SHA, rev: HEAD },
    ne.deps,
  );
  check(
    missing.ok === false && missing.kind === "unknown-head",
    `(4h) a head that names no commit is refused (${refusalOf(missing)})`,
  );
  check(
    ne.calls.length === 1 && ne.calls[0] === `exists:${HEAD.slice(0, 12)}`,
    `(4h) nothing else was asked once the head proved unresolvable (${ne.calls.join(",")})`,
  );

  // An unresolvable BASE is refused too: the descent check has no floor, and "unknown base" is not
  // "base reached".
  const nb = callCounting();
  nb.script.exists = [HEAD];
  const badBase = await adoptPrecheck(
    { repoRoot: "/unused", issue: 7, baseSha: FIXTURE_BASE_SHA, rev: HEAD },
    nb.deps,
  );
  check(
    badBase.ok === false && badBase.kind === "unknown-base",
    `(4i) a base the clone cannot resolve is refused (${refusalOf(badBase)})`,
  );
}

process.exit(failures.length > 0 ? 1 : 0);
