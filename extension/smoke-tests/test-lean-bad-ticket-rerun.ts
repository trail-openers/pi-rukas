#!/usr/bin/env bun
/**
 * A second headless run on a refused ticket: an unchanged one replays with nothing written, a changed
 * one starts fresh, and nothing but a refusal ever restarts. Same rig as `test-lean-bad-ticket.ts`.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { leanStateFile } from "../src/lean/state.ts";
import { ISSUE, type ForgeName, container, fakeForge, scripted, verb } from "./lib/lean-fake-forge.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const READY =
  '```pi-spec v1\n{"problem":"p","criteria":[{"id":"AC1","text":"a","verify":"test"}],"size":"S"}\n```';
const writes = (calls: string[]): number =>
  calls.filter((c) => /comment \d|add-label|POST|add_labels/.test(c)).length;
/** A runner whose probe fails, so a fresh run over a good ticket stops in `specify` before any child. */
const NO_RUNNER = "pytest --no-such-flag {file}";

for (const name of ["github", "gitlab"] as ForgeName[]) {
  const forge = fakeForge(name, "prose only\r\nline two  \r\n");
  const at = container(forge, NO_RUNNER);
  const first = await verb(forge, at.dir);
  const state = (): string => readFileSync(leanStateFile(at.dir, ISSUE), "utf8");
  const record = state();

  // ── Unchanged, its record still there: the same document, no forge write.
  forge.set({ calls: [], body: "prose only\nline two\n\n" });
  const again = await verb(forge, at.dir);
  assert(
    JSON.stringify(again.doc) === JSON.stringify(first.doc) &&
      state() === record &&
      writes(forge.read().calls) === 0,
    `${name}, unchanged but for layout: replayed whole, nothing written (${JSON.stringify(forge.read().calls)})`,
  );

  // ── Unchanged, no record: a fresh container finds the marker and posts nothing more.
  const fresh = container(forge, NO_RUNNER);
  const elsewhere = await verb(forge, fresh.dir);
  assert(
    elsewhere.exitCode === 11 &&
      elsewhere.issue.failure?.kind === "no-spec" &&
      elsewhere.issue.handoff?.labelApplied === true &&
      elsewhere.issue.handoff.bodyError === undefined &&
      forge.read().comments.length === 1,
    `${name}, fresh container, unchanged: same verdict, no second comment (${forge.read().comments.length}, ${JSON.stringify(elsewhere.issue?.handoff)})`,
  );
  fresh.cleanup();

  // ── Unreadable: nobody can say it changed, so it replays.
  forge.set({ failView: true });
  const blind = await verb(forge, at.dir);
  assert(
    blind.exitCode === 11 && state() === record,
    `${name}, ticket unreadable on the rerun: replayed (${blind.exitCode})`,
  );
  forge.set({ failView: false });

  // ── Changed and still bad: judged again, and the new text earns its own comment.
  forge.set({ body: "other prose" });
  const other = await verb(forge, at.dir);
  assert(
    other.exitCode === 11 && forge.read().comments.length === 2,
    `${name}, changed but still no block: one more comment (${forge.read().comments.length})`,
  );

  // ── Fixed: a fresh run, past `ready`, with no file removed by hand.
  forge.set({ body: READY });
  const fixed = await verb(forge, at.dir);
  assert(
    fixed.exitCode === 10 &&
      fixed.issue.steps?.map((s) => s.step).join() === "ready,specify" &&
      fixed.issue.failure?.kind !== "no-spec",
    `${name}, fixed: a fresh run reached specify (${fixed.exitCode}, ${JSON.stringify(fixed.issue?.steps)})`,
  );

  // ── That run ended for another reason: editing the ticket does not restart it.
  const ended = state();
  forge.set({ body: "prose again" });
  const held = await verb(forge, at.dir);
  assert(
    held.exitCode === 10 && state() === ended,
    `${name}, a handed-back run never restarts on an edit (${held.exitCode})`,
  );
  at.cleanup();
  forge.cleanup();
}

// ── `specify` re-reads the ticket and may refuse it too; that refusal is bound to its text as well.
{
  const forge = fakeForge("github", "no block here");
  const at = container(forge, NO_RUNNER);
  const r = await scripted(forge, at, { ready: async () => ({ kind: "ok" }) });
  assert(
    r.code === 11 && r.run.steps[1]?.outcome?.kind === "no-red-test",
    `specify refused the re-read ticket (${r.state}, ${JSON.stringify(r.run.result)})`,
  );
  const record = readFileSync(leanStateFile(at.dir, ISSUE), "utf8");
  await verb(forge, at.dir);
  assert(
    readFileSync(leanStateFile(at.dir, ISSUE), "utf8") === record,
    "specify refusal, unchanged: replayed",
  );
  forge.set({ body: READY });
  const fixed = await verb(forge, at.dir);
  assert(fixed.exitCode === 10, `specify refusal, fixed: a fresh run (${fixed.exitCode})`);
  at.cleanup();
  forge.cleanup();
}

// ── A refusal that read no ticket (the forge was down) binds to no text: the next run asks again.
{
  const forge = fakeForge("github", READY);
  forge.set({ failView: true });
  const at = container(forge, NO_RUNNER);
  const down = await verb(forge, at.dir);
  forge.set({ failView: false });
  const up = await verb(forge, at.dir);
  assert(
    down.exitCode === 11 && up.exitCode === 10,
    `an unreadable ticket is asked again on the next run (${down.exitCode} then ${up.exitCode})`,
  );
  at.cleanup();
  forge.cleanup();
}

// ── A record an earlier release left: `no-spec` with no report and no digest. It is judged again.
{
  const forge = fakeForge("github", "prose only");
  const at = container(forge, NO_RUNNER);
  await verb(forge, at.dir);
  const file = leanStateFile(at.dir, ISSUE);
  const run = JSON.parse(readFileSync(file, "utf8"));
  run.steps = run.steps.slice(0, 1);
  run.steps[0].outcome = { kind: "no-spec", failedRules: ["no pi-spec v1 block"] };
  writeFileSync(file, JSON.stringify(run));
  const { exitCode, doc } = await verb(forge, at.dir);
  assert(
    exitCode === 11 && forge.read().comments.length === 1,
    `an earlier release's no-spec record: judged again, not a crash (${exitCode}, ${JSON.stringify(doc.error)})`,
  );
  at.cleanup();
  forge.cleanup();
}

process.exit(failures());
