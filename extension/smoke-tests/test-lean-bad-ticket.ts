#!/usr/bin/env bun
/**
 * A headless lean run that cannot use its ticket: what the host reads and what a person finds.
 *
 * One row per cause, through the real `work-lean` verb or `runLean` with the production handlers, over
 * the real forge adapter and a forge on disk (`lib/lean-fake-forge.ts`). The sibling
 * `test-lean-bad-ticket-rerun.ts` holds the reruns.
 */
import {
  ISSUE,
  type ForgeName,
  container,
  fakeForge,
  scripted,
  verb,
} from "./lib/lean-fake-forge.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const LABEL = "needs-human-attention";
const block = (spec: object): string => `\`\`\`pi-spec v1\n${JSON.stringify(spec)}\n\`\`\``;
const SPEC = { problem: "p", criteria: [{ id: "AC1", text: "a", verify: "test" }], size: "S" };
const OMITTED =
  "pi-spec block omitted: criteria AC2 (900 chars) is over the 500-char bound @someone";
const PR_URL = {
  github: "https://github.com/acme/widgets/pull/9",
  gitlab: "https://gitlab.com/acme/widgets/-/merge_requests/9",
};

/** One refusal cause, on both forges and both channels. */
const CAUSES: [tag: string, body: string, kind: string | undefined, says: string[]][] = [
  [
    "no block",
    "prose only",
    "no-spec",
    ["- no pi-spec v1 block", "lean does not work on it", "plan driver (`/plan`)"],
  ],
  ["blank body", "", "no-spec", ["lean does not work on it"]],
  ["block omitted by the plan driver", `# T\n\n${OMITTED}\n\nmore`, "no-spec", ["AC2", "900 chars"]],
  ["malformed block", "```pi-spec v1\n{nope\n```", undefined, ["not valid JSON", "/plan"]],
  ["contract not ready", block({ ...SPEC, size: "L" }), undefined, ["size L", "/plan"]],
];

for (const name of ["github", "gitlab"] as ForgeName[]) {
  for (const [tag, body, kind, says] of CAUSES) {
    const forge = fakeForge(name, body);
    const at = container(forge);
    const on = `${name}, ${tag}`;
    try {
      const { exitCode, issue } = await verb(forge, at.dir);
      const f = forge.read();
      const comment = f.comments[0] ?? "";
      assert(
        exitCode === 11 && issue.status === "aborted" && issue.failure?.kind === kind,
        `${on}: exit 11, kind ${String(kind)} (${exitCode}, ${JSON.stringify(issue.failure)})`,
      );
      assert(f.comments.length === 1, `${on}: one comment (${f.comments.length})`);
      const missing = says.filter((s) => !comment.includes(s));
      assert(
        missing.length === 0 && comment.includes(`issue #${ISSUE} is not ready`),
        `${on}: says what is missing and the next step (absent: ${missing.join(" | ")}; ${comment})`,
      );
      assert(
        /^<!-- pi-rukas:not-ready issue=7 text=[0-9a-f]{64} -->\n/.test(comment),
        `${on}: opens with its machine marker (${comment.slice(0, 60)})`,
      );
      assert(
        !/\bderiv|GitHub|\bgh\b|lean (?:will|can) write|@someone/i.test(comment),
        `${on}: forge-neutral, promises no written spec, mentions nobody`,
      );
      assert(f.labels.issue?.includes(LABEL) === true, `${on}: the issue carries ${LABEL}`);
      assert(
        issue.handoff?.channel === "forge" &&
          issue.handoff.labelApplied === true &&
          issue.handoff.bodyError === undefined,
        `${on}: the result says comment and label arrived (${JSON.stringify(issue.handoff)})`,
      );
    } finally {
      at.cleanup();
      forge.cleanup();
    }

    const hosted = fakeForge(name, body);
    const there = container(hosted);
    try {
      const { exitCode, issue } = await verb(hosted, there.dir, {
        PI_ENSEMBLE_HANDOFF_CHANNEL: "host",
      });
      const f = hosted.read();
      const text = issue.handoff?.body ?? "";
      assert(
        exitCode === 11 &&
          f.comments.length === 0 &&
          Object.keys(f.labels).length === 0 &&
          issue.failure?.kind === kind,
        `${on}, host channel: exit 11, nothing written to the forge`,
      );
      assert(
        issue.handoff?.channel === "host" &&
          issue.handoff.labelSkipped === "host-channel" &&
          says.every((s) => text.includes(s)) &&
          text.includes("pi-rukas:not-ready"),
        `${on}, host channel: the result carries the same report and marker (${text})`,
      );
    } finally {
      there.cleanup();
      hosted.cleanup();
    }
  }

  // ── A setup fault is the repository's: no comment and no label on the issue.
  const forge = fakeForge(name, "prose only");
  const bare = container(forge, "");
  const setup = await verb(forge, bare.dir);
  assert(
    setup.exitCode === 10 &&
      setup.issue.failure?.kind === "setup" &&
      forge.read().comments.length === 0 &&
      Object.keys(forge.read().labels).length === 0,
    `${name}, setup: exit 10, no comment, no label (${JSON.stringify(setup.issue.failure)})`,
  );
  bare.cleanup();

  // ── A handback: comment on the issue, label on the issue, and on the PR when there is one.
  for (const withPr of [false, true]) {
    forge.set({ comments: [], labels: {} });
    const at = container(forge);
    const r = await scripted(forge, at, {
      ready: async () => ({ kind: "ok" }),
      specify: async () =>
        withPr
          ? { kind: "ok" }
          : { kind: "red-test-gap", failedRules: ["criterion AC1 has no red test"] },
      build: async () => ({ kind: "ok" }),
      challenge: async () => ({ kind: "none" }),
      verify: async () => ({ kind: "green" }),
      publish: async () => ({ kind: "ok", prUrl: PR_URL[name] }),
      review: async () => ({ kind: "done" }),
      ci: async () => ({ kind: "red", reason: "check x failed" }),
    });
    const f = forge.read();
    assert(
      r.code === 10 &&
        f.comments.length === 1 &&
        f.labels.issue?.includes(LABEL) === true &&
        (f.labels.pr?.includes(LABEL) ?? false) === withPr &&
        r.issue.handoff?.labelApplied === true,
      `${name}, handback ${withPr ? "with a PR" : "without one"}: labelled (${JSON.stringify([r.state, f.labels, r.issue.handoff])})`,
    );
    at.cleanup();
  }

  // ── A landed run writes neither.
  forge.set({ comments: [], labels: {} });
  const done = container(forge);
  const landed = await scripted(forge, done, {
    ready: async () => ({ kind: "ok" }),
    specify: async () => ({ kind: "ok" }),
    build: async () => ({ kind: "ok" }),
    challenge: async () => ({ kind: "none" }),
    verify: async () => ({
      kind: "green",
      projectRoster: {
        command: "pytest",
        total: 1,
        baseTotal: 1,
        passed: 1,
        failed: [],
        baseFailed: [],
        files: ["t.py"],
        fileCount: 1,
      } as never,
    }),
    publish: async () => ({ kind: "ok", prUrl: PR_URL[name] }),
    review: async () => ({ kind: "done" }),
    ci: async () => ({ kind: "green" }),
    land: async () => ({ kind: "merged" }),
  });
  assert(
    landed.code === 0 &&
      forge.read().comments.length === 0 &&
      Object.keys(forge.read().labels).length === 0,
    `${name}, landed: no comment, no label (${landed.state}, ${landed.run.result?.reason})`,
  );
  done.cleanup();
  forge.cleanup();
}

// ── What could not be written is reported, and changes no verdict.
for (const [tag, fault, commented, labelled] of [
  ["the comment fails", { failComment: true }, 0, true],
  ["the earlier comments cannot be read", { failComments: true }, 0, true],
  ["the label fails", { failLabel: true }, 1, false],
  ["both fail", { failComment: true, failLabel: true }, 0, false],
] as const) {
  const forge = fakeForge("github", "prose only");
  forge.set(fault);
  const at = container(forge);
  const { exitCode, issue, doc } = await verb(forge, at.dir);
  const f = forge.read();
  assert(
    exitCode === 11 && issue.failure?.kind === "no-spec" && f.comments.length === commented,
    `${tag}: still exit 11 no-spec, ${commented} comment(s) (${exitCode}, ${f.comments.length})`,
  );
  assert(
    issue.handoff?.labelApplied === labelled &&
      (issue.handoff.bodyError === "not-recorded") === (commented === 0) &&
      (commented === 1 || String(doc.summary).includes("comment not posted")),
    `${tag}: the result says so (${JSON.stringify(issue.handoff)}; ${String(doc.summary)})`,
  );
  at.cleanup();
  forge.cleanup();
}

// ── A person closed the issue: no label is owed, and the result tells that from a failure.
{
  const forge = fakeForge("github", "prose only");
  forge.set({ closed: true });
  const at = container(forge);
  const { issue } = await verb(forge, at.dir);
  assert(
    forge.read().labels.issue === undefined && issue.handoff?.labelSkipped === "issue-closed",
    `closed issue: the label is declined, not failed (${JSON.stringify(issue.handoff)})`,
  );
  at.cleanup();
  forge.cleanup();
}

process.exit(failures());
