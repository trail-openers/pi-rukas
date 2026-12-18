#!/usr/bin/env bun
/**
 * The verdict re-ask child is judged by the role its spawner stamped.
 *
 * `test-child-role-inherit.ts` reads the stamp off the stub's env dump to pin
 * the value; the rows here judge what a guard DOES with it. The env every row
 * loads into the companion is the env the PRODUCTION spawn handed the stub —
 * the same `spawnVerdictReaskChild` call, the same recording stub
 * (`lib/adversarial-reask-spawn-fixtures.ts`) — so a mutation of the stamp
 * site is visible here, not only at the dump: on main the site stamped
 * nothing, every row's dump carried no role, and each guard below registered
 * nothing. The two rows the issue's resolutions name:
 *
 *   1. the reviewer write guard, loaded the way the child loads it — the
 *      mode-independent companion's own default entry, so the registration
 *      gates (the role and the switch) are the production ones: a stamped
 *      reviewer-role re-ask child gets the hook and one bash write outside
 *      its cwd and its child tmp is refused; the same spawn's dump WITHOUT
 *      the role registers nothing and the same command passes. The re-ask
 *      child writes nothing (its contract is one prompt and one line), so
 *      confining it to its cwd and child tmp costs it nothing.
 *   2. the `forge_read` registration rule for an explore-role re-ask child,
 *      as registration with an injected broker pair — the shape
 *      `test-child-forge-read-single-owner.ts` uses. The re-ask child itself
 *      receives no pair (`forgeReadChildEnv` deletes both halves when the
 *      caller names no socket), so forge-read stays UNREGISTERED for it
 *      whatever its role; the row pins the role-to-registration rule the
 *      stamp feeds — the explore dump plus a pair registers the tool, the
 *      same dump with the role removed never does, and the dump as the
 *      production spawn handed it never does.
 *   3. the ninth reader: `lean-caller-merge.ts` counts a model child by
 *      `PI_ENSEMBLE_ROLE` among its run marks, so the stamped dump is
 *      recognised as inside a run and `work-lean --merge allowed` is refused
 *      for it — the tightening the PR table names as the ninth row.
 *
 * The dump is the child's own `printenv` record, so the companion reads
 * exactly what the spawned child read — the position of the stamp after the
 * shared copy point's delete is proven by the dump, not asserted by this
 * file. Rows that need a broker pair (the registration rule) add it to the
 * dump; that is the row's stated shape, since the production spawn hands no
 * pair at all.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import childGuards from "../src/child-guards.ts";
import { spawnVerdictReaskChild } from "../src/adversarial-verdict-reask-child.ts";
import { forgeReadChildEnv } from "../src/child-forge-env.ts";
import { CHILD_ROLE_ENV, stampChildRole } from "../src/child-role-env.ts";
import { insideRun, takeCallerMerge } from "../src/lean-caller-merge.ts";
import { CHILD_TMP_ENV } from "../src/write-fence-deletion.ts";
import { createReaskSpawnStage } from "./lib/adversarial-reask-spawn-fixtures.ts";
import { makeForgeCollector } from "./lib/forge-read-collector.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { dispatch, makeFakePi } from "./test-child-guards-helpers.ts";

const { assert, failures } = makeAssert();

const root = mkdtempSync(path.join(tmpdir(), "reask-role-judged-"));
const childTmp = path.join(root, "ct");
const outside = path.join(root, "home", "target.md");
mkdirSync(childTmp, { recursive: true });

/** Spawn the PRODUCTION re-ask child on the recording stub, then run `judge`
 * on the env the child really ran with, plus the tree it started in — all
 * while the stage still exists (the write-guard row chdirs into that tree).
 * One stage per call: each stub records its own invocation, and a shared one
 * would let a later row read an earlier child's dump. */
async function withReaskDump(
  label: string,
  role: string,
  env: Record<string, string | undefined>,
  judge: (dump: Record<string, string>, cwd: string) => Promise<void>,
): Promise<void> {
  const stage = createReaskSpawnStage(label);
  try {
    stage.installStubPi({ hang: false, answer: "VERDICT: APPROVED" });
    let out: { ok: boolean; detail: string } = { ok: false, detail: "the ask never ran" };
    await withEnv(env, async () => {
      const r = await spawnVerdictReaskChild({
        transcriptPath: stage.SESSION,
        role,
        cwd: stage.REVIEW_TREE,
        boundMs: 5_000,
        prompt: "reply with the verdict line",
      });
      out = { ok: r.ok, detail: JSON.stringify(r) };
    });
    if (!out.ok) {
      assert(false, `(${label}) the stub child never started (${out.detail})`);
      return;
    }
    const rec = stage.readRecorded();
    if (Object.keys(rec.env).length === 0) {
      assert(false, `(${label}) the stub recorded no env — the dump is empty`);
      return;
    }
    // The dump carries no child tmp: the production re-ask spawn names none
    // (its contract is one prompt and one line, no scratch). The rows that
    // judge the write guard need a root the guard can honour, and the
    // companion reads the name the same way it reads a normal dispatch's —
    // so the row sets it, stated as the row's shape, exactly as the guard's
    // own tests do.
    await judge({ ...rec.env, [CHILD_TMP_ENV]: childTmp }, rec.cwd);
  } finally {
    stage.dispose();
  }
}

/** The guard-scoped env cleared, so a hook or tool count says only what this
 * row set (the dump carries the child's own values; the cleared keys here are
 * the ones a leftover from a previous row could contaminate). The role is
 * among them: the companion's guards read `PI_ENSEMBLE_ROLE` off `process.env`,
 * not off the object a row hands them, so under a session-shaped parent an
 * ambient role would stand in for the stamp and the negative-control rows
 * below would judge the parent's role rather than the absence they name. */
const PIN_CLEARED = {
  PI_ENSEMBLE_ROLE: undefined,
  PI_ENSEMBLE_WRITE_ROOT: undefined,
  PI_ENSEMBLE_WRITE_REPO: undefined,
  PI_ENSEMBLE_WRITE_SCRATCH: undefined,
  PI_ENSEMBLE_WRITE_FENCE: undefined,
  PI_ENSEMBLE_FORGE_READ_SOCKET: undefined,
  PI_ENSEMBLE_FORGE_READ_SECRET: undefined,
  PI_ENSEMBLE_FORGE_PROTECTED_PATHS: undefined,
  PI_ENSEMBLE_SUBAGENT_MODE: undefined,
};

// ── 1. The reviewer write guard through the companion, on the stamped role ──
async function loadCompanion(env: Record<string, string | undefined>, cwd: string) {
  const fake = makeFakePi();
  const previousCwd = process.cwd();
  await withEnv({ ...PIN_CLEARED, ...env }, async () => {
    // The companion reads the child's cwd from the process — the tree the
    // spawn gave the child, which `runReaskChild` threads as `args.cwd` and
    // the stub records as its own.
    process.chdir(cwd);
    try {
      childGuards(fake as unknown as ExtensionAPI);
    } finally {
      process.chdir(previousCwd);
    }
  });
  return fake;
}

{
  await withReaskDump(
    "judged-write-guard",
    "adversarial-developer",
    { [CHILD_ROLE_ENV]: "ops" },
    async (dump, cwd) => {
      const fake = await loadCompanion(dump, cwd);
      const hit = await dispatch(fake, "bash", `touch ${outside}`);
      assert(
        (hit as { block?: boolean } | undefined)?.block === true,
        `a stamped adversarial-developer re-ask child is confined: one bash write outside its cwd and child tmp is refused (got ${JSON.stringify(hit)})`,
      );
      assert(
        ((hit as { reason?: string } | undefined)?.reason ?? "").includes("outside"),
        `the refusal names the rule the child can act on (got ${JSON.stringify((hit as { reason?: string } | undefined)?.reason?.slice(0, 60))})`,
      );
      const inside = await dispatch(fake, "bash", `touch ${path.join(cwd, "ok.md")}`);
      assert(
        inside === undefined,
        `a write INSIDE the re-ask's own tree is not refused (got ${JSON.stringify(inside)})`,
      );

      // The SAME spawn's dump with the role removed: the guard registers
      // nothing, so the outside write passes — the defect shape main produced
      // for its un-stamped re-ask, and what the stamp changed.
      const unroled = { ...dump };
      delete unroled[CHILD_ROLE_ENV];
      const bare = await loadCompanion(unroled, cwd);
      const pass = await dispatch(bare, "bash", `touch ${outside}`);
      assert(
        pass === undefined,
        `a role-less re-ask child registers no reviewer write guard — the same command passes (got ${JSON.stringify(pass)})`,
      );
    },
  );
}

// ── 2. The forge-read registration rule for an explore-role re-ask child ────
async function registeredForgeReads(env: Record<string, string | undefined>): Promise<number> {
  const collector = makeForgeCollector();
  await withEnv({ ...PIN_CLEARED, ...env }, async () => {
    childGuards(collector.pi);
  });
  return collector.tools.filter((t) => t.name === "forge_read").length;
}

{
  // The rule the stamp feeds: a stripped role AND a parent-served pair. With
  // an injected pair (the row's shape, as the single-owner file's rows use —
  // the re-ask spawn itself never passes one), the explore dump's stamped
  // role registers the tool; the same dump without the role never does.
  const PAIR = {
    PI_ENSEMBLE_FORGE_READ_SOCKET: path.join(root, "broker.sock"),
    PI_ENSEMBLE_FORGE_READ_SECRET: "0123456789abcdef".repeat(4),
  };
  await withReaskDump("judged-forge-read", "explore", { [CHILD_ROLE_ENV]: "ops" }, async (dump) => {
    assert(
      (await registeredForgeReads({ ...dump, ...PAIR })) === 1,
      "an explore-role re-ask child's stamped env plus an injected pair registers forge_read (the role-to-registration rule the stamp feeds)",
    );
    const unroled = { ...dump };
    delete unroled[CHILD_ROLE_ENV];
    assert(
      (await registeredForgeReads({ ...unroled, ...PAIR })) === 0,
      "a role-less child registers no forge_read even with a pair — the role half of the predicate is the stamp's",
    );
    assert(
      (await registeredForgeReads(dump)) === 0,
      "the re-ask child's own env carries no pair (forgeReadChildEnv deletes both halves), so forge_read stays unregistered for it whatever its role",
    );
  });
}

// ── 2b. The blank-role arms ──────────────────────────────────────────────────────
// An empty or whitespace role is no stamp — neither the dispatched role nor
// the ambient parent's may stand, and the key must be ABSENT, not a blank
// value. A blank role can never reach a stub child (`writeReviewerPromptFile`
// refuses a role that is neither reviewer nor explore, and the ask returns
// `spawn-failed` before any spawn), so the arms are proven in-process on the
// exact delete-then-stamp composition `runReaskChild` performs, under the
// ambient parent — the same reading the file's other rows take from the
// dump, applied where the stub cannot go.
for (const blank of ["", "   "]) {
  const env = forgeReadChildEnv({ ...process.env, [CHILD_ROLE_ENV]: "ops" }, blank);
  stampChildRole(env, blank);
  assert(
    !(CHILD_ROLE_ENV in env) && !Object.keys(env).includes(CHILD_ROLE_ENV),
    `the re-ask's env composition for a blank role ${JSON.stringify(blank)} carries no PI_ENSEMBLE_ROLE key (present: ${String(CHILD_ROLE_ENV in env)}, value ${JSON.stringify(env[CHILD_ROLE_ENV])})`,
  );
  assert(
    env[CHILD_ROLE_ENV] !== "" && env[CHILD_ROLE_ENV] !== "undefined",
    `the blank role ${JSON.stringify(blank)} leaves no empty or "undefined" value standing for the deleted key`,
  );
}

// ── 3. The ninth reader: `insideRun` recognises a stamped re-ask child ─────
// `lean-caller-merge.ts` counts a model child by `PI_ENSEMBLE_ROLE` among its
// run marks. On main the site stamped nothing, so the dump carried none, a
// child that ran `work-lean --merge allowed` was not recognised as inside a
// run, and the caller-grant refusal did not fire for it; with the stamp the
// dump is recognised and the grant is refused — the tightening the PR table
// names as the ninth row.
{
  await withReaskDump(
    "judged-inside-run",
    "adversarial-developer",
    { [CHILD_ROLE_ENV]: "ops" },
    async (dump) => {
      const argv = ["7", "--merge", "allowed"];
      assert(
        insideRun(dump) === true,
        `the stamped re-ask child's dump IS recognised as inside a run (role ${JSON.stringify(dump[CHILD_ROLE_ENV])})`,
      );
      const refused = takeCallerMerge(argv, "allowed", { ...dump });
      assert(
        "error" in refused,
        `work-lean --merge allowed is refused for a stamped re-ask child (got ${JSON.stringify(refused)})`,
      );
      const unroled = { ...dump };
      delete unroled[CHILD_ROLE_ENV];
      assert(
        insideRun(unroled) === false,
        "the same dump with the role removed is NOT recognised as inside a run (the shape main produced: the grant would not have been refused)",
      );
      const notRefused = takeCallerMerge(argv, "allowed", unroled);
      assert(
        "value" in notRefused && notRefused.value === "allowed",
        `the unstamped arm still takes the grant — the refusal is the stamp's doing, not the verb's (got ${JSON.stringify(notRefused)})`,
      );
    },
  );
}

rmSync(root, { recursive: true, force: true });

console.log(
  `\nre-ask role judged ${failures() === 0 ? "green" : "RED"} (${String(failures())} failing)`,
);
process.exit(failures());
