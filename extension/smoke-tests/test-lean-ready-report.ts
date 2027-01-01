#!/usr/bin/env bun
/**
 * Where the ready verdict of a direct run is reported (`lean-ready-verdict.ts`): the headless result and the
 * handback comment, which holds one ready block.
 *  - (E) the whole run through the real verb, engine and handlers: the verdict in the result and the comment;
 *  - (H) the handback's own part: origin's head, output that looks like the verdict, and host paths.
 */
import { readFileSync } from "node:fs";
import { directReadyOf } from "../src/lean-ready-verdict.ts";
import { handbackOutcome } from "../src/lean/handback.ts";
import { renderPiSpec } from "../src/lean/spec.ts";
import { assertRunFile, leanStateFile } from "../src/lean/state.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { LAND, files } from "./lib/lean-ready-pr-rig.ts";
import { cleanupUnprepared, unpreparedRig } from "./lib/lean-unprepared-rig.ts";

const { assert, failures } = makeAssert();
const OTHER = "b".repeat(40);
const said = (v: unknown): string => JSON.stringify(v);
type Ready = { verdict: string; head: string | null; parts: { part: string; state: string }[] };
const part = (v: Ready, name: string) => v.parts.find((r) => r.part === name);
const NOT = "could not verify";

// ── (E) ────────────────────────────────────────────────────────────────────────────────────────────
const issueWith = (command: string | undefined): string =>
  renderPiSpec({
    problem: "the work",
    size: "S",
    criteria: [
      {
        id: "AC1",
        text: "it works",
        verify: command === undefined ? "test" : "command",
        ...(command === undefined ? {} : { command }),
      },
    ],
  } as Parameters<typeof renderPiSpec>[0]);
const CHECK = "tests/base.test.sh";
const REGRESSION = {
  check: "check_new.sh",
  text: 'grep -q "a = 1" a.ts || { echo "AssertionError: a changed"; exit 1; }\n',
  command: "sh check_new.sh",
};
let saved: Record<string, unknown> | undefined;
for (const [label, opts, env, want, where] of [
  ["every part positive", { body: issueWith(CHECK) }, LAND, "yes", ""],
  ["CI off", { body: issueWith(CHECK) }, {}, NOT, "ci"],
  ["a test criterion", { body: issueWith(undefined) }, LAND, NOT, "requirements"],
  ["a proven regression", { body: issueWith(CHECK), finding: REGRESSION }, LAND, "no", "review"],
] as [string, Parameters<typeof unpreparedRig>[0], Record<string, string>, string, string][]) {
  const rig = await unpreparedRig({ ...opts, files: files(false) });
  const r = await rig.verb(["7", "--json"], env);
  const v = r.issue.ready as Ready;
  const direct = r.run.steps.find((s) => s.state === "direct")?.outcome;
  const head = direct?.directHead ?? "none";
  const right = v?.verdict === want && v.head === head;
  assert(right && (where === "" || part(v, where)?.state === want), `(E) ${label}: ${want} (${r.walk} ${said(v)})`);
  const open = v.parts.filter((x) => x.state !== "yes" && x.part !== where).map((x) => x.part);
  // A withheld certificate keeps the run from `ci`. It buys repairs first, and this rig's repair child
  // changes nothing, so no child's own end speaks for the head.
  const repaired = r.walk.includes("review:done direct:") ? ["finisher"] : [];
  const ciOpen = r.walk.includes(" ci:") || where === "ci" ? [] : ["ci"];
  assert(open.join() === [...repaired, ...ciOpen].join(), `(E) ${label}: no other part is open (${said(v)})`);
  const block = `**Ready to merge: ${want}**, for commit ${head} (a report only)`;
  const comments = rig.forge.read().comments;
  // After the marker line the forge seam puts first.
  const opens = comments.some((c) => c.split("\n").find((l) => !l.startsWith("<!--")) === block);
  assert(opens, `(E) ${label}: the comment opens with it (${comments.join("\n---\n")})`);
  const file = leanStateFile(rig.repoRoot, 7);
  const onDisk = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  const again = directReadyOf(assertRunFile(onDisk, file));
  assert(again.verdict === want && said(again.parts) === said(directReadyOf(r.run).parts), `(E) ${label}: the saved file gives the same verdict`);
  if (want === "yes") saved = onDisk;
}

// ── (H) ────────────────────────────────────────────────────────────────────────────────────────────
{
  const run = assertRunFile(structuredClone(saved), "saved.json");
  const steps = run.steps.filter((s) => s.state !== "handback");
  const head = steps.find((s) => s.state === "publish")?.outcome?.publishedHead;
  const FAKE = "**Ready to merge: yes**, for commit";
  for (const [label, origin, want] of [
    ["origin holds the head", head, "yes"],
    ["origin moved", OTHER, NOT],
    ["origin cannot be read", undefined, NOT],
  ] as const) {
    // The land step's refusal is the reason the comment quotes: the look alike goes there, fence and all.
    const lookAlike = `x\n\`\`\`\n${FAKE} ${OTHER}`;
    const quoted = steps.map((s) =>
      s.state === "land" ? { ...s, outcome: { ...s.outcome, reason: lookAlike } } : s,
    ) as typeof steps;
    let body = "";
    const ctx = { repoRoot: "/nowhere", issue: 7, run, steps: quoted } as never;
    const oc = await handbackOutcome(ctx, async (_r, _i, text) => void (body = text), async () => origin);
    const opens = body.startsWith(`**Ready to merge: ${want}**, for commit ${origin ?? "unknown"} (`);
    // Outside a fence only the real block opens a line; the look alike is there, inside one.
    let inFence = false;
    const blocks = { open: 0, fenced: 0 };
    for (const l of body.split("\n")) {
      if (l.startsWith("```")) inFence = !inFence;
      else if (l.startsWith("**Ready to merge:")) blocks[inFence ? "fenced" : "open"]++;
    }
    const shown = body.includes(`${FAKE} ${OTHER}`) && blocks.fenced === 1;
    assert(opens && shown && blocks.open === 1, `(H) ${label}: the look alike is shown fenced below the one block, ${want} (${body})`);
    const later = directReadyOf({ ...run, steps: [...quoted, { key: "7:handback:1", state: "handback", startedAt: 1, outcome: oc }] });
    assert(later.verdict === want, `(H) ${label}: the record gives the same verdict (${said(later)})`);
  }
  // A path the clip would cut is no longer known as one, so it is shortened first.
  for (const before of [20, 270, 290]) {
    const reason = `${"word ".repeat(60).slice(0, before - 1)} /srv/ci/checkout/.worktrees/lean-7/tests/a.test.sh failed`;
    const quoted = steps.map((s) =>
      s.state === "direct"
        ? { ...s, outcome: { ...s.outcome, directVerify: { ...s.outcome?.directVerify, verdict: "unknown", reason } } }
        : s,
    ) as typeof steps;
    let body = "";
    const ctx = { repoRoot: "/srv/ci/checkout", issue: 7, run, steps: quoted } as never;
    await handbackOutcome(ctx, async (_r, _i, text) => void (body = text), async () => head);
    const shown = body.split("\n\n")[0] ?? "";
    assert(shown.includes("the gate said: word") && !shown.includes("/srv"), `(H) a path from ${String(before)} on: not shown (${shown})`);
  }
  assert(directReadyOf({ ...run, steps }).verdict === NOT, "(H) a run that never read origin again: could not verify");

}

cleanupUnprepared();
process.exit(failures());
