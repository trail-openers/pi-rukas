#!/usr/bin/env bun
/**
 * `work-lean --unprepared draft` end to end, in a repository with no verify settings (#2676): the real
 * verb, engine, handlers, git and forge adapter over `lib/lean-unprepared-rig.ts`. GitHub and GitLab,
 * forge and host channel. The siblings `test-lean-unprepared-run-*.ts` hold the other cases.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { ISSUE, cleanupUnprepared, unpreparedRig } from "./lib/lean-unprepared-rig.ts";
import { SENTENCE, DRAFT, CLAIM, published } from "./lib/lean-unprepared-text.ts";

const { assert, failures } = makeAssert();

// ── direct delivers: a reviewed draft, exit 10, whatever the merge permission ──────────────────────
for (const forge of ["github", "gitlab"] as const)
  for (const channel of ["forge", "host"])
    for (const merge of channel === "forge" ? ["allowed", undefined] : ["allowed"]) {
      const label = `${forge}, ${channel} channel, --merge ${String(merge)}`;
      const rig = await unpreparedRig({ forge });
      const r = await rig.verb(merge === undefined ? DRAFT : [...DRAFT, "--merge", merge], {
        PI_ENSEMBLE_HANDOFF_CHANNEL: channel,
      });
      const f = rig.forge.read();
      assert(
        r.code === 10 &&
          r.walk === "ready:ok direct:delivered publish:ok review:done handback:done" &&
          r.issue.prState === "draft",
        `${label}: a reviewed draft at exit 10 (${r.code} ${r.walk} ${String(r.issue.prState)} ${JSON.stringify(r.doc).slice(0, 900)})`,
      );
      assert(f.opened && f.draft && !f.merged, `${label}: the PR is an unmerged draft`);
      assert(
        !f.calls.some((c) => c.includes("merge") || (c[2] === "ready" && !c.includes("--undo"))),
        `${label}: the forge was never asked to merge or to mark it ready`,
      );
      assert(rig.ranProject().length === 0, `${label}: no project command ran (${rig.ranProject().join()})`);
      assert(
        r.stderr.includes(
          `no verify settings at base ${rig.baseSha}: lean will at most compare the project's tests with the base, by a pytest detected there; this run can end only as a draft.`,
        ),
        `${label}: stderr says so (${r.stderr.slice(0, 300)})`,
      );
      assert((f.prBody ?? "").includes(SENTENCE), `${label}: the PR carries the sentence (${f.prBody})`);
      const report = channel === "host" ? (r.issue.handoff as { body?: string })?.body : f.comments[0];
      assert(
        (report ?? "").includes(SENTENCE) && f.comments.length === (channel === "host" ? 0 : 1),
        `${label}: the report carries it, once (${f.comments.length}: ${report})`,
      );
      assert(
        r.issue.localVerification === "not-configured" && r.issue.localVerificationNote === SENTENCE,
        `${label}: the JSON carries both (${JSON.stringify(r.issue.localVerification)})`,
      );
      assert(
        !CLAIM.test(published(f, r.issue)) && !/verified head: `/i.test(published(f, r.issue)),
        `${label}: no published text claims a pass (${CLAIM.exec(published(f, r.issue))?.[0]})`,
      );
      assert(rig.status() === "", `${label}: git status is clean after the run (${rig.status()})`);
      const rec = r.run as unknown as { unprepared?: string };
      const ready = r.run.steps[0]?.outcome as unknown as { notConfigured?: boolean };
      const gate = r.run.steps[1]?.outcome?.directVerify;
      assert(
        rec.unprepared === "draft" && ready.notConfigured === true && gate?.verdict === "unknown",
        `${label}: the record holds the option and the fact (${JSON.stringify([rec.unprepared, ready, gate])})`,
      );
      const replay = await rig.verb([String(ISSUE)]);
      assert(
        replay.issue.localVerification === "not-configured" && replay.code === 10,
        `${label}: a replay of the record, without the option, says the same`,
      );
    }

// ── direct keeps nothing: one comment, the ticket is not declined, specify is never called ─────────
for (const forge of ["github", "gitlab"] as const) {
  const rig = await unpreparedRig({ forge, edits: false });
  const r = await rig.verb(DRAFT);
  const f = rig.forge.read();
  assert(
    r.code === 10 && r.walk === "ready:ok direct:no-runner handback:done",
    `${forge}, no source change: handed back (${r.code} ${r.walk})`,
  );
  assert(
    f.comments.length === 1 &&
      (f.comments[0] ?? "").includes("the direct attempt kept no source change") &&
      (f.comments[0] ?? "").includes(SENTENCE) &&
      !/not ready to build/.test(f.comments[0] ?? "") &&
      !f.opened,
    `${forge}, no source change: one comment that names the cause, no PR (${f.comments.join("\n---\n")})`,
  );
  assert(
    (r.issue.failure as { kind?: string; message?: string })?.kind === "process" &&
      /kept no source change/.test((r.issue.failure as { message?: string })?.message ?? "") &&
      r.issue.localVerification === "not-configured" &&
      rig.ranProject().length === 0 &&
      rig.status() === "",
    `${forge}, no source change: the JSON names it (${JSON.stringify(r.issue.failure)} ${rig.status()})`,
  );
}

cleanupUnprepared();
cleanupRoots();
process.exit(failures());
