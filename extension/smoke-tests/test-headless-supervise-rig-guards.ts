#!/usr/bin/env bun
/**
 * #2836 — the sibling suites and the shared rig that `test-headless-supervise.ts`
 * used to guard from inside itself.
 *
 * `test-headless-supervise.ts` owns the child's answer and its code: what a
 * supervised run hands the host when the child writes, garbles, or dies. This
 * file owns the structural pins around that contract — that the per-engine
 * crash-projection suite still asks the projection per engine, that the shared
 * dying-child rig is still the shipped `superviseWork` with a real child it
 * spawned and observed, and that the prose-forwarding suite still reads the
 * stream through the real parser. Those are the assertions a refactor breaks by
 * deleting a file or quietly replacing a rig, and they read source text rather
 * than driving a child, so they live apart from the behaviour they protect.
 *
 * The guards are the BEHAVIOURAL spellings, not the option names: a file that
 * merely mentions `engine` in a comment satisfies no assertion below, while one
 * that stopped asking the projection per engine — or stopped reporting the death
 * it caused — fails here even with the words still in it. Every needle and every
 * message is the one that ran in the supervise suite before this split; a moved
 * assertion that changed its wording would stop being the guard people reviewed.
 *
 * Nothing here spawns a child or executes the driver: these are text reads, so
 * the suite runs in milliseconds.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

let exit = 0;
function assert(cond: boolean, msg: string, actual?: unknown) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}${actual !== undefined ? ` (got ${JSON.stringify(actual)})` : ""}`);
    exit = 1;
  }
}

// ── #2836's per-engine crash projection lives in its own suite
// (`test-headless-lean-crash-projection.ts`): the supervise suite owns the child's
// answer and its code, that one owns which record the projection reads. A refactor
// that silently deletes it must fail here as well as there. The guards are the
// BEHAVIOURAL spellings, not the option name: a file that merely mentions
// `engine` in a comment satisfies no assertion below, while one that stopped
// asking the projection per engine — or stopped reporting the death it caused —
// fails here even with the words still in it.
{
  const perEngine = readFileSync(
    path.join(import.meta.dirname, "test-headless-lean-crash-projection.ts"),
    "utf8",
  );
  assert(
    perEngine.includes("dyingChild(") &&
      perEngine.includes("projectIssuesFromRecords") &&
      perEngine.includes("seen.request.engine") &&
      perEngine.includes("seen.spawned") &&
      perEngine.includes("project(root, engine") &&
      perEngine.includes('"lean-state"') &&
      perEngine.includes("driver"),
    "the per-engine crash-projection suite exists, derives its expected projection from the shipped projection, and asserts the engine of the request and the real child's death",
  );
  const rig = readFileSync(path.join(import.meta.dirname, "lib", "dying-child.ts"), "utf8");
  assert(
    rig.includes("superviseWork({") &&
      // The engine option travels into the request the shipped tier receives —
      // conditionally, so an unstated engine stays absent rather than `undefined`.
      rig.includes("{ engine: opts.engine }") &&
      // The child's argv reaches the tier from the SAME array the rig reports,
      // so there is no second copy of it a mutant could swap for a live child.
      rig.includes("command,\n") &&
      // The child is started by THIS rig, on the request's own argv, and handed
      // to the tier to reap — one process per call, so `spawned` evidences the
      // death of the child the supervisor waited for and not of a second process.
      rig.includes("function spawnChild(") &&
      rig.includes("spawnChild: () => child") &&
      // …and the rig hands over THAT handle unconditionally: no spread after the
      // option, no caller-supplied override. A rig that let someone substitute a
      // different child would report a death the tier never reaped.
      !/\.\.\.opts/.test(rig.slice(rig.indexOf("superviseWork({"), rig.indexOf("const lines ="))) &&
      // The tier's own default spawn must stay the shipped one — the rig spells
      // its copy of the env/stdio, and `supervise.ts` keeps the production arm.
      rig.includes('[SUPERVISED_ENV]: "1"') &&
      // The death is observed by the rig's own listeners on that handle.
      rig.includes('child.once("spawn"') &&
      rig.includes('child.once("close"') &&
      rig.includes("spawned: { started:") &&
      // The document the case reads is checked against the caller's own
      // projection before the rig hands it over.
      rig.includes("opts.expected") &&
      // The rig may not answer the call itself. `expected` is computed by the
      // same shipped projection the tier calls, so a rig-built document matches
      // it; only a capture of the sink the tier was handed tells the two apart,
      // which is why the capture and BOTH comparisons must be spelled here.
      rig.includes("supervisorWrote += s") &&
      rig.includes('supervisorWrote.trim() === ""') &&
      rig.includes("out !== supervisorWrote"),
    "the shared dying-child rig is the shipped superviseWork, carries the engine option, spawns and observes the child it reports, verifies the document against the caller's projection, and refuses an answer the tier did not write",
  );
}

// ── the text-mode prose rules live in their own suite (#1866 follow-up and
// the lens round-1 fixes): the supervise suite owns "did the child answer, and
// with what code", that one owns WHICH bytes of a text-mode stream the host
// reads. A refactor that silently deletes it must fail here as well as there.
{
  const prose = readFileSync(
    path.join(import.meta.dirname, "test-headless-supervise-prose.ts"),
    "utf8",
  );
  assert(
    prose.includes("superviseWork(") &&
      prose.includes("parseResultLine") &&
      prose.includes("proseLinesBefore") &&
      prose.includes("resultDocument("),
    "the prose-forwarding suite exists, exercises the locator and the whitelist, and builds its fixtures with the real resultDocument builder",
  );
}

process.exit(exit);
