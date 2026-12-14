#!/usr/bin/env bun
/**
 * #2940 fix wave (A5, A6) — a kept spec is filed by exactly one confirm, behind the
 * same label gate every other filing pass runs.
 *
 * A5 (reproduced): `fileKeptSpec` claimed the FILE and filed it, but a confirm whose
 * create FAILED released nothing, and two confirms of the same kept spec reached the
 * forge twice — the duplicate the cache path's `concurrentFilingOf` exists to
 * refuse. The kept path now goes through the same claim marker: a second confirm of
 * the same kept spec is refused (concurrentFilingOf-style), and a failed create puts
 * the claim back so the operator's rerun still has its bytes.
 *
 * A6: every other pass that files runs `labelGate` first (a label the repo does not
 * have halts filing before a create). The kept path filed with `input.labels` and no
 * gate, so a rerun of a kept spec could create an issue with labels the driver was
 * built to refuse.
 *
 * findKeptSpec must also skip the claim markers themselves by name: they are in the
 * same directory, they are `.json`, and a claim whose slug matched would otherwise
 * be "found" as a kept spec.
 */
import { mkdtemp, readdir, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { confirmVerbatim } from "../src/plan-confirm.ts";
import type { Forge } from "../src/forge.ts";
import {
  claimName,
  CLAIM_PREFIX,
  keptSpecDir,
  writeKeptSpec,
} from "../src/plan-kept-spec.ts";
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

const DESC = "add a kept-spec rerun gate to the plan filing seam in extension";

/** A forge stub that records every create and can be told to fail. */
function stubForge(opts: { fail?: unknown; labels?: string[] } = {}) {
  const created: { title: string; body: string; labels?: string[] }[] = [];
  const forge = {
    issueCreate: (title: string, body: string, o?: { labels?: string[] }) => {
      created.push({ title, body, labels: o?.labels });
      return opts.fail === undefined
        ? Promise.resolve({ url: "https://github.com/t/t/issues/42", number: 42 })
        : Promise.reject(opts.fail);
    },
    issueComment: () => Promise.resolve("https://github.com/t/t/issues/42#note_1"),
    labelList: () => Promise.resolve({ names: opts.labels ?? ["auto-filed"], truncated: false }),
  } as unknown as Forge;
  return { forge, created };
}

const timings = () => [];

/**
 * The git state the kept path needs: a cache directory under a temp root, and a
 * lineage with NO entry in it. Absence is the one condition that opens the kept arm
 * (an entry that exists but is refused is the cache's own answer), and a cache dir
 * under the temp root keeps every artefact out of the checkout the suite runs from.
 */
function gitState(repo: string) {
  return {
    head: "0".repeat(40),
    defaultBranch: "main",
    cacheDir: `${repo}/.plan-cache`,
  } as never;
}

/** The inputs the confirm keys its lineage on — no entry is ever written for them. */
function cacheInputs() {
  return {
    type: "feature",
    descriptor: DESC,
    keySha: "0".repeat(40),
  } as never;
}

/** The confirm-shaped input that reaches the kept path: a digest, no cache entry. */
function confirmInput(labels?: string[]): PlanDriverInput {
  return {
    descriptor: DESC,
    dryRun: false,
    reviewedDigest: "0".repeat(64),
    ...(labels ? { labels } : {}),
  } as unknown as PlanDriverInput;
}

/** The title the confirm derives from DESC — the slug `findKeptSpec` scans for. */
function expectedTitle(): string {
  return planTitle(DESC, classifyPlanType(DESC, undefined));
}

async function scratch(): Promise<string> {
  return mkdtemp(`${tmpdir()}/plan-kept-claim-`);
}

// ------------------- a created-comment-failed kept filing keeps its bytes AND its marker

{
  // #2940 review round 3 (M1, error-handling lens): the kept filing decided filed vs
  // restore on `url !== undefined`, but `fileIssue` returns a url on the
  // `created-comment-failed` arm too — the issue exists and the report tells the
  // operator to POST THE KEPT TEXT as the first comment and NOT to re-file. Filing
  // that outcome by url deleted the very bytes the report names, and a second confirm
  // saw "nothing was kept" and reached the forge a second time. The branch is on the
  // OUTCOME: the filed marker goes (so a rerun cannot refile) and the kept file goes
  // back (so the report's remedy still has its bytes).
  const repo = await scratch();
  const commentFailure = new Error("glab: comment endpoint refused");
  const created: { title: string; body: string }[] = [];
  const forge = {
    issueCreate: (title: string, body: string) => {
      created.push({ title, body });
      return Promise.resolve({ url: "https://github.com/t/t/issues/77", number: 77 });
    },
    issueComment: () => Promise.reject(commentFailure),
    labelList: () => Promise.resolve({ names: ["auto-filed"], truncated: false }),
  } as unknown as Forge;
  setPlanForge(() => Promise.resolve(forge));
  // Over the byte budget, so the filing is a SPLIT one: the comment it cannot post
  // is the full text, and the kept file is the only complete copy of it.
  const fullText = `## Acceptance criteria\n\n${"- one\n".repeat(200)}\n${"y".repeat(20000)}`;
  const kept = await writeKeptSpec(repo, expectedTitle(), fullText, "run6");
  assert(kept !== undefined, "row: the kept file exists before the confirm");

  const first = await confirmVerbatim(
    gitState(repo),
    cacheInputs(),
    confirmInput(),
    repo,
    timings,
  );
  const after = await readdir(keptSpecDir(repo));
  assert(created.length === 1, `the gap filing made one create (${created.length})`);
  assert(
    first.result?.filingFailure?.reason === "created-comment-failed",
    `row: the filing reports the comment gap (${String(first.result?.filingFailure?.reason)})`,
  );
  assert(
    first.result?.issueUrl === "https://github.com/t/t/issues/77",
    `row: the issue that exists is named (${String(first.result?.issueUrl)})`,
  );

  const { readFile } = await import("node:fs/promises");
  // A restored kept file is renamed back with a FRESH run suffix (`claimKeptSpec`
  // consumes the claimed copy), so it is found by what it holds, not by the name it
  // had before the confirm.
  const survivor = after.find((n) => !n.startsWith(CLAIM_PREFIX));
  assert(
    survivor !== undefined,
    `row: the kept file is STILL on disk — the report names it as the only complete copy (${after.join(", ")})`,
  );
  if (survivor !== undefined) {
    const row = JSON.parse(await readFile(`${keptSpecDir(repo)}/${survivor}`, "utf8")) as {
      spec?: string;
    };
    assert(
      row.spec === fullText,
      `and it still holds the bytes the operator must post (${String(
        row.spec?.length,
      )} chars)`,
    );
  }
  assert(
    after.some((n) => n.startsWith(CLAIM_PREFIX) && n.endsWith(".filed")),
    `row: the filed marker is written, so a second confirm cannot re-file (${after.join(", ")})`,
  );

  // The load-bearing half: the rerun refuses rather than filing a duplicate of an
  // issue that already exists. The refusal is what must not consume the bytes: the
  // claim step renames the file away, and a refusal of a CLAIMED file must put it
  // back the way the failed-create and label-gate refusals already do — otherwise the
  // operator follows the report to a file that is gone.
  const second = await confirmVerbatim(
    gitState(repo),
    cacheInputs(),
    confirmInput(),
    repo,
    timings,
  );
  setPlanForge(null);
  assert(
    created.length === 1,
    `row: a second confirm of the gapped filing made NO second create (${created.length})`,
  );
  assert(
    second.result?.issueUrl === undefined,
    `and it filed nothing (${String(second.result?.issueUrl)})`,
  );
  const still = await readdir(keptSpecDir(repo));
  assert(
    survivor !== undefined && still.includes(survivor),
    `row: the refusal left the bytes the report names on disk (${still.join(", ")})`,
  );
}

// ------------------------- a CLEAN kept filing removes the kept file (the control)

{
  // The other half of the branch: a filing that landed has nothing left to post, so
  // its bytes are removed — a file left behind would file a COMPLETED plan's draft
  // to a later run. Without this row, always-restore would satisfy the gap row too.
  const repo = await scratch();
  const { forge, created } = stubForge();
  setPlanForge(() => Promise.resolve(forge));
  const kept = await writeKeptSpec(repo, expectedTitle(), "bytes that landed", "run7");
  assert(kept !== undefined, "row: the kept file exists before the confirm");
  const r = await confirmVerbatim(
    gitState(repo),
    cacheInputs(),
    confirmInput(),
    repo,
    timings,
  );
  setPlanForge(null);
  assert(created.length === 1, `the clean filing made one create (${created.length})`);
  assert(r.result?.issueUrl !== undefined, "and it landed");
  const after = await readdir(keptSpecDir(repo));
  assert(
    !after.some((n) => !n.startsWith(CLAIM_PREFIX)),
    `row: a clean filing removes the kept file (${after.join(", ")})`,
  );
}

// ------------------------------------------------- A5: a double confirm files once

{
  const repo = await scratch();
  const { forge, created } = stubForge();
  setPlanForge(() => Promise.resolve(forge));
  const kept = await writeKeptSpec(repo, expectedTitle(), "the drafted spec bytes", "run1");
  assert(kept !== undefined, "the kept file exists before either confirm");

  const first = await confirmVerbatim(
    gitState(repo),
    cacheInputs(),
    confirmInput(),
    repo,
    timings,
  );
  const second = await confirmVerbatim(
    gitState(repo),
    cacheInputs(),
    confirmInput(),
    repo,
    timings,
  );
  setPlanForge(null);

  assert(
    created.length === 1,
    `two confirms of one kept spec made exactly ONE create (${created.length})`,
  );
  assert(first.result?.issueUrl === "https://github.com/t/t/issues/42", "the first confirm filed");
  assert(
    second.result === undefined || second.result.issueUrl === undefined,
    `the second confirm filed nothing (${String(second.result?.issueUrl)})`,
  );
  // What makes the second confirm refuse is the pair of markers the filing left: the
  // claim row is removed when the create answers and the `.filed` row takes its
  // place. That row is the reason, and its absence from disk is what would let a
  // second create through.
  const { readdir } = await import("node:fs/promises");
  const after = await readdir(keptSpecDir(repo));
  assert(
    after.some((n) => n.startsWith(CLAIM_PREFIX) && n.endsWith(".filed")),
    `the landed filing left its filed marker, the row a second confirm refuses against (${after.join(", ")})`,
  );
  assert(
    !after.some((n) => n.startsWith(CLAIM_PREFIX) && n.endsWith(".json")),
    "the in-flight claim row itself is gone once the create answered",
  );
}

{
  // A failed create RESTORES the claim: the operator's rerun still has its bytes, and
  // a rerun files them rather than paying the investigation again.
  const repo = await scratch();
  const { forge, created } = stubForge({ fail: new Error("glab: refused") });
  setPlanForge(() => Promise.resolve(forge));
  await writeKeptSpec(repo, expectedTitle(), "bytes to recover", "run2");
  const first = await confirmVerbatim(
    gitState(repo),
    cacheInputs(),
    confirmInput(),
    repo,
    timings,
  );
  assert(created.length === 1, "the failing confirm attempted one create");
  assert(first.result?.issueUrl === undefined, "nothing was filed");

  const names = await (await import("node:fs/promises")).readdir(keptSpecDir(repo));
  assert(
    names.some((n) => !n.includes(".claimed.")),
    `the kept bytes are back on disk after the failed create (${names.join(", ")})`,
  );

  // Swap in a healthy forge: the rerun of the SAME kept spec files it.
  const ok = stubForge();
  setPlanForge(() => Promise.resolve(ok.forge));
  const again = await confirmVerbatim(
    gitState(repo),
    cacheInputs(),
    confirmInput(),
    repo,
    timings,
  );
  setPlanForge(null);
  assert(
    ok.created.length === 1,
    `the rerun after a failed create filed the kept bytes (${ok.created.length})`,
  );
  assert(again.result?.issueUrl !== undefined, "and reported the issue it filed");
}

// --------------------------------------- findKeptSpec must skip claim markers by name

{
  const repo = await scratch();
  const { readdir, writeFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { forge, created } = stubForge();
  setPlanForge(() => Promise.resolve(forge));
  const kept = await writeKeptSpec(repo, expectedTitle(), "the real bytes", "run3");
  assert(kept !== undefined, "the kept file was written");
  // A claim marker for the SAME slug, sitting in the same directory — the shape
  // `writeKeptClaim` produces. A name-prefix scan that takes any `.json` would open
  // this one, find no spec, and answer "nothing was kept".
  const dir = keptSpecDir(repo);
  await writeFile(
    join(dir, claimName(expectedTitle(), "zzz9")),
    JSON.stringify({ v: 1, title: expectedTitle(), at: new Date().toISOString() }),
  );
  // Age the marker past the freshness window: a claim older than that belongs to a
  // process that died, and must not refuse a rerun forever. What this row pins is
  // that the MARKER is never taken for a kept spec — the kept file still files.
  const stale = new Date(Date.now() - 11 * 60_000);
  await utimes(join(dir, claimName(expectedTitle(), "zzz9")), stale, stale);
  const r = await confirmVerbatim(
    gitState(repo),
    cacheInputs(),
    confirmInput(),
    repo,
    timings,
  );
  setPlanForge(null);
  assert(created.length === 1, `a claim marker did not mask the kept spec (${created.length})`);
  assert(r.result?.issueUrl !== undefined, "the real kept spec was found and filed");
  const names = await readdir(dir);
  assert(
    created[0]?.body === "the real bytes",
    `and the bytes that were filed are the kept ones (${JSON.stringify(created[0])}; dir ${names.join(", ")})`,
  );
}

// ---------------------------------------------------------- A6: the label gate runs

{
  const repo = await scratch();
  const { forge, created } = stubForge({ labels: ["existing"] });
  setPlanForge(() => Promise.resolve(forge));
  await writeKeptSpec(repo, expectedTitle(), "spec bytes", "run4");
  const r = await confirmVerbatim(
    gitState(repo),
    cacheInputs(),
    confirmInput(["nope"]),
    repo,
    timings,
  );
  setPlanForge(null);
  assert(created.length === 0, `a kept-spec filing with a missing label made NO create (${created.length})`);
  assert(
    r.result?.filingFailure?.reason === "label-missing",
    `the kept path reports the gate's own reason (${String(r.result?.filingFailure?.reason)})`,
  );
  assert(
    r.result === undefined || r.result.issueUrl === undefined,
    "and nothing was filed",
  );
}

{
  // The gate must not refuse what it would let through: existing labels file.
  const repo = await scratch();
  const { forge, created } = stubForge({ labels: ["auto-filed", "kind: bug"] });
  setPlanForge(() => Promise.resolve(forge));
  await writeKeptSpec(repo, expectedTitle(), "spec bytes ok", "run5");
  const r = await confirmVerbatim(
    gitState(repo),
    cacheInputs(),
    confirmInput(["kind: bug"]),
    repo,
    timings,
  );
  setPlanForge(null);
  assert(created.length === 1, `labels that exist still file (${created.length})`);
  assert(
    JSON.stringify(created[0]?.labels) === JSON.stringify(["kind: bug"]),
    `and the create carried them (${JSON.stringify(created[0]?.labels)})`,
  );
  assert(r.result?.issueUrl !== undefined, "the kept filing landed");
}

console.log(exitCode === 0 ? "\nOK" : "\nFAILURES");
process.exit(exitCode);
