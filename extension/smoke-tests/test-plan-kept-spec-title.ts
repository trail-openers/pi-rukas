#!/usr/bin/env bun
/**
 * #2940 second micro-fix (F2) — a kept spec is claimed only for the TITLE it was kept
 * for.
 *
 * The final review reproduced this: `findKeptSpec`/`claimKeptSpec` identified a kept
 * spec by the 48-char slug prefix and the newest mtime WITHOUT comparing the stored
 * `title`. Two long titles that share their first 48 slug characters therefore collide,
 * and a confirm of plan A filed plan B's kept bytes — public, irreversible, wrong
 * content. So a candidate whose stored title is not the title asked for is NOT kept for
 * this title: it is put back (it belongs to the other plan) and the scan moves on to the
 * next newest candidate, else answers `undefined`.
 *
 * Rows: two titles with the same 48-char prefix, both filings failed, so two kept files
 * exist. Each confirm files ITS OWN bytes. And a confirm of a title that merely
 * COLLIDES — whose own kept file does not exist — files NOTHING and leaves the other
 * plan's file on disk.
 */
import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { confirmVerbatim } from "../src/plan-confirm.ts";
import type { Forge } from "../src/forge.ts";
import { CLAIM_PREFIX, keptSlug, keptSpecDir, writeKeptSpec } from "../src/plan-kept-spec.ts";
import { setPlanForge } from "../src/plan-filing.ts";
import { type PlanDriverInput, classifyPlanType, planTitle } from "../src/plan-types.ts";
import { installOfflineVipuneStub } from "./plan-test-stubs.ts";

installOfflineVipuneStub();

let exitCode = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exitCode = 1;
  }
}

/** Two descriptors whose derived titles share their first 48 slug characters. */
const PREFIX = "add the kept spec rerun gate to the plan filing seam";
const DESC_A = `${PREFIX} alpha and record the alpha outcome in the report`;
const DESC_B = `${PREFIX} beta and record the beta outcome in the report`;

function titleOf(desc: string): string {
  return planTitle(desc, classifyPlanType(desc, undefined));
}

/** The forge stub: records every create and can be told to fail. */
function stubForge() {
  const created: { title: string; body: string }[] = [];
  const forge = {
    issueCreate: (title: string, body: string) => {
      created.push({ title, body });
      return Promise.reject(new Error("glab: create refused by the proxy 403"));
    },
    issueComment: () => Promise.resolve("https://github.com/t/t/issues/1#note_1"),
    labelList: () => Promise.resolve({ names: ["auto-filed"], truncated: false }),
  } as unknown as Forge;
  return { forge, created };
}

const timings = () => [];
function gitState(repo: string) {
  return { head: "0".repeat(40), defaultBranch: "main", cacheDir: `${repo}/.plan-cache` } as never;
}
function cacheInputs(desc: string) {
  return { type: "feature", descriptor: desc, keySha: "0".repeat(40) } as never;
}
function confirmInput(desc: string): PlanDriverInput {
  return {
    descriptor: desc,
    dryRun: false,
    reviewedDigest: "0".repeat(64),
  } as unknown as PlanDriverInput;
}
async function scratch(): Promise<string> {
  return mkdtemp(`${tmpdir()}/plan-kept-title-`);
}

// The precondition the defect needs: the two titles collide on the 48-char slug.
{
  const a = keptSlug(titleOf(DESC_A));
  const b = keptSlug(titleOf(DESC_B));
  assert(a.length === 48 && b.length === 48, `both slugs are at the 48-char cap (${a.length}, ${b.length})`);
  assert(a === b, `the two titles share one 48-char slug (a=${a} b=${b})`);
  assert(titleOf(DESC_A) !== titleOf(DESC_B), "yet the titles themselves differ");
}

{
  // Two kept files, one per plan, both creations refused. A confirm of A must file A's
  // bytes and a confirm of B must file B's — never the newest file with a matching slug.
  const repo = await scratch();
  const { forge, created } = stubForge();
  setPlanForge(() => Promise.resolve(forge));
  const titleA = titleOf(DESC_A);
  const titleB = titleOf(DESC_B);
  const keptA = await writeKeptSpec(repo, titleA, "A-MARKER-TEXT the alpha draft", "runA");
  const keptB = await writeKeptSpec(repo, titleB, "B-MARKER-TEXT the beta draft", "runB");
  assert(keptA !== undefined && keptB !== undefined, "both kept files exist before the confirms");
  assert(
    keptA !== undefined && keptB !== undefined && keptA !== keptB,
    "and they are two different files (the slug is the same, the suffix differs)",
  );

  const a = await confirmVerbatim(gitState(repo), cacheInputs(DESC_A), confirmInput(DESC_A), repo, timings);
  const mineA = created.filter((c) => c.body.includes("A-MARKER-TEXT"));
  assert(
    mineA.length === 1,
    `row f2-a: a confirm of A filed A's bytes exactly once (${created.length} creates, ${mineA.length} with A's text)`,
  );
  assert(
    created.every((c) => !c.body.includes("B-MARKER-TEXT")) &&
      created.every((c) => !c.body.includes("BETA") && !c.body.toLowerCase().includes("beta draft")),
    `row f2-a: no create carried B's bytes (${created.map((c) => c.body.slice(0, 16)).join(" | ")})`,
  );
  assert(
    a.result?.filingFailure !== undefined,
    `row f2-a: the refused create is reported (got ${String(a.result?.filingFailure?.reason)})`,
  );

  const b = await confirmVerbatim(gitState(repo), cacheInputs(DESC_B), confirmInput(DESC_B), repo, timings);
  const mineB = created.filter((c) => c.body.includes("B-MARKER-TEXT"));
  assert(
    mineB.length === 1,
    `row f2-b: a confirm of B filed B's bytes exactly once (${created.length} creates, ${mineB.length} with B's text)`,
  );
  assert(
    b.result?.filingFailure !== undefined,
    `row f2-b: B's refused create is reported (got ${String(b.result?.filingFailure?.reason)})`,
  );
  assert(
    created.filter((c) => c.body.includes("A-MARKER-TEXT")).length === 1,
    "row f2-b: and A's bytes were not filed a second time by B's confirm",
  );
  setPlanForge(null);
}

{
  // The load-bearing collision row: only the OTHER plan's kept file exists. A confirm of
  // this title files NOTHING (nothing was kept for it) and must not consume, refuse or
  // remove the other plan's file — those bytes are that filing's recovery.
  const repo = await scratch();
  const { forge, created } = stubForge();
  setPlanForge(() => Promise.resolve(forge));
  const titleB = titleOf(DESC_B);
  const keptB = await writeKeptSpec(repo, titleB, "B-MARKER-TEXT the beta draft", "runB");
  assert(keptB !== undefined, "row f2-c: B's kept file exists; A's does not");

  const a = await confirmVerbatim(gitState(repo), cacheInputs(DESC_A), confirmInput(DESC_A), repo, timings);
  assert(
    created.length === 0,
    `row f2-c: a confirm of a merely-colliding title filed NOTHING (${created.length})`,
  );
  assert(
    a.result === undefined || a.result.issueUrl === undefined,
    "row f2-c: and it reports no filed issue",
  );
  const names = await readdir(keptSpecDir(repo));
  const survivors = names.filter((n) => !n.startsWith(CLAIM_PREFIX));
  assert(
    survivors.length === 1,
    `row f2-c: the OTHER plan's kept file is still on disk (${names.join(", ")})`,
  );
  // The survivor must still be B's, unread and unconsumed.
  setPlanForge(null);
  const { forge: forge2, created: created2 } = stubForge();
  setPlanForge(() => Promise.resolve(forge2));
  const b = await confirmVerbatim(gitState(repo), cacheInputs(DESC_B), confirmInput(DESC_B), repo, timings);
  assert(
    created2.some((c) => c.body.includes("B-MARKER-TEXT")),
    `row f2-c: B's own confirm still files its bytes afterwards (${created2.length})`,
  );
  assert(
    b.result?.filingFailure !== undefined,
    `row f2-c: B's filing reports its refused create (got ${String(b.result?.filingFailure?.reason)})`,
  );
  setPlanForge(null);
}

console.log(exitCode === 0 ? "\nOK" : "\nFAILURES");
process.exit(exitCode);
