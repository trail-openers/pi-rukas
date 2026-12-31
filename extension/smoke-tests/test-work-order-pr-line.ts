#!/usr/bin/env bun
/**
 * The Work-Order line on a created pull request.
 *
 * When the container carries TEHAS_WORK_ORDER, the body the create seam
 * publishes ends with one own line, `Work-Order: <id>`, the id verbatim after
 * trimming — the label that lets the work be found again across trackers even
 * without the factory's records. The line is added at the create seam itself,
 * so every driver caller and both forges get it from one mechanised path and
 * every arm is covered here: GitHub's body-file arm, GitLab's argv arm, and
 * the legacy file arm. Without the variable — unset, empty or whitespace — the
 * body is published byte-identical. The create's existing empty-body refusal
 * judges the caller's body before the line exists, so the line never rescues
 * an empty body into a publishable create.
 *
 * Runtime: fakes only. The run seam records the command and answers with a
 * canned reply; the body-file seam records the published body. No CLI, no
 * network.
 */

import type { ForgeType } from "../src/forge-detect.ts";
import { createPullRequest } from "../src/forge-pr-create.ts";
import type { ForgeRunCmd, WithBodyFile } from "../src/forge-pr-create.ts";
import { withEnv } from "./lib/env-scope.ts";
import { primeMergeSubject } from "../src/lean-merge-subject.ts";
import { deriveConsolidationSubject } from "../src/work-driver-handoff-subject.ts";

let exit = 0;
function assert(cond: unknown, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const BODY = "## Summary\n\nThe driver-built body.";
const ORDERED = `${BODY}\nWork-Order: WO-77`;
const GH_REPLY = '{"number": 42, "url": "https://github.com/acme/widget/pull/42"}';
const GL_REPLY = "https://gitlab.com/acme/widget/-/merge_requests/42";

/**
 * Publish `body` through the create seam with `env` pinned, and report what
 * the seam handed the transport. `env` always names TEHAS_WORK_ORDER — a row
 * that wants it absent passes `undefined`, so no ambient value decides a row.
 */
async function publish(
  forge: ForgeType,
  body: string,
  env: Record<string, string | undefined>,
): Promise<{
  prNumber: number;
  issued: Array<{ cmd: string; argv?: string[] }>;
  bodies: string[];
}> {
  const issued: Array<{ cmd: string; argv?: string[] }> = [];
  const bodies: string[] = [];
  const run: ForgeRunCmd = async (cmd, map) => {
    issued.push(typeof cmd === "string" ? { cmd } : { cmd: cmd.cmd, argv: cmd.argv });
    return map(forge === "github" ? GH_REPLY : GL_REPLY);
  };
  const withBodyFile: WithBodyFile = async (_name, b, use) => {
    bodies.push(b);
    return use("/tmp/fake-pr-body");
  };
  const pr = await withEnv(env, () =>
    createPullRequest(forge, "T", "feature/x", body, {}, run, withBodyFile, () => ({ env: {} })),
  );
  return { prNumber: pr.number, issued, bodies };
}

/** The `-d` element of a GitLab argv create, where every body must ride whole. */
function dElement(argv: string[] | undefined): string | undefined {
  return argv ? argv[argv.indexOf("-d") + 1] : undefined;
}

// ── GitHub: the body-file seam carries the published bytes ──────────────────

{
  const withOrder = await publish("github", BODY, { TEHAS_WORK_ORDER: "WO-77" });
  const ghCmd = withOrder.issued[0];
  assert(
    withOrder.bodies[0] === ORDERED,
    `github with the variable: the body-file gets the body plus its final line (${JSON.stringify(withOrder.bodies[0]?.slice(-30))})`,
  );
  assert(
    withOrder.issued.length === 1 &&
      ghCmd !== undefined &&
      ghCmd.cmd.startsWith("gh pr create") &&
      ghCmd.cmd.includes("/tmp/fake-pr-body"),
    `github with the variable: the create still goes through the body-file (${ghCmd?.cmd.slice(0, 60)})`,
  );
  assert(
    withOrder.prNumber === 42,
    "github with the variable: the create still reads its number back",
  );

  const without = await publish("github", BODY, { TEHAS_WORK_ORDER: undefined });
  assert(
    without.bodies[0] === BODY,
    `github without the variable: the body is published byte-identical (${JSON.stringify(without.bodies[0])})`,
  );
}

// ── GitLab argv arm: the `-d` element carries the published bytes ───────────

{
  const withOrder = await publish("gitlab", BODY, { TEHAS_WORK_ORDER: "WO-77" });
  assert(
    dElement(withOrder.issued[0]?.argv) === ORDERED,
    `gitlab argv with the variable: the -d element is the body plus its final line (${JSON.stringify(dElement(withOrder.issued[0]?.argv)?.slice(-30))})`,
  );
  assert(
    withOrder.issued[0]?.cmd === "glab" && withOrder.issued[0]?.argv?.includes("-y") === true,
    "gitlab argv with the variable: the create keeps its non-interactive argv shape",
  );

  const without = await publish("gitlab", BODY, { TEHAS_WORK_ORDER: undefined });
  assert(
    dElement(without.issued[0]?.argv) === BODY,
    `gitlab argv without the variable: the -d element is byte-identical (${JSON.stringify(dElement(without.issued[0]?.argv))})`,
  );

  // An empty or whitespace-only value is an absent one: nothing changes.
  for (const value of ["", "   ", "\t"]) {
    const blank = await publish("gitlab", BODY, { TEHAS_WORK_ORDER: value });
    assert(
      dElement(blank.issued[0]?.argv) === BODY,
      `gitlab argv with TEHAS_WORK_ORDER=${JSON.stringify(value)}: treated as absent, body byte-identical`,
    );
  }

  // The id is the variable verbatim after trimming its surrounding space; the
  // body before the line is untouched, its own shape included.
  const spaced = await publish("gitlab", BODY, { TEHAS_WORK_ORDER: "  WO-9 spaced  " });
  const ordered = dElement(spaced.issued[0]?.argv);
  assert(
    ordered === `${BODY}\nWork-Order: WO-9 spaced`,
    `gitlab argv: the id is verbatim minus its surrounding space (${JSON.stringify(ordered?.slice(-25))})`,
  );
}

// ── GitLab legacy file arm: the same line on the pre-fix command ────────────

{
  const withOrder = await publish("gitlab", BODY, {
    TEHAS_WORK_ORDER: "WO-77",
    PI_ENSEMBLE_GLAB_MR_CREATE: "0",
  });
  assert(
    withOrder.bodies[0] === ORDERED,
    `gitlab legacy file arm with the variable: the body-file gets the body plus its final line (${JSON.stringify(withOrder.bodies[0]?.slice(-30))})`,
  );
  const without = await publish("gitlab", BODY, {
    TEHAS_WORK_ORDER: undefined,
    PI_ENSEMBLE_GLAB_MR_CREATE: "0",
  });
  assert(
    without.bodies[0] === BODY,
    "gitlab legacy file arm without the variable: the body is published byte-identical",
  );
}

// ── The empty-body refusal stays ahead of the line ──────────────────────────

// The refusal judges the caller's body, so the Work-Order line can never
// rescue an empty body — and a refusal must issue no command at all.
for (const [forge, label] of [
  ["github", "github"],
  ["gitlab", "gitlab argv"],
] as const) {
  for (const empty of ["", "-", "  "]) {
    const issued: Array<{ cmd: string }> = [];
    const bodies: string[] = [];
    const run: ForgeRunCmd = async (cmd, map) => {
      issued.push(typeof cmd === "string" ? { cmd } : { cmd: cmd.cmd });
      return map(forge === "github" ? GH_REPLY : GL_REPLY);
    };
    const withBodyFile: WithBodyFile = async (_n, b, use) => {
      bodies.push(b);
      return use("/tmp/fake-pr-body");
    };
    let message: string | undefined;
    try {
      await withEnv({ TEHAS_WORK_ORDER: "WO-77" }, () =>
        createPullRequest(forge, "T", "feature/x", empty, {}, run, withBodyFile, () => ({
          env: {},
        })),
      );
    } catch (e) {
      message = (e as Error).message;
    }
    assert(
      message !== undefined &&
        /empty body/.test(message) &&
        issued.length === 0 &&
        bodies.length === 0,
      `${label}: a body of ${JSON.stringify(empty)} stays refused with the variable set, and nothing is built (${String(message).slice(0, 60)})`,
    );
  }
}

for (const [title, expected] of [
  ["Bug: Bug", "fix(work): issue #818"],
  ["feat: Feature", "feat(work): issue #818"],
  ["chore: Chore", "chore(work): issue #818"],
  ["Bug:", "fix(work): issue #818"],
] as const) {
  assert(
    deriveConsolidationSubject(title, undefined, 818) === expected,
    `${JSON.stringify(title)} falls back to the issue number (got ${JSON.stringify(deriveConsolidationSubject(title, undefined, 818))})`,
  );
}
assert(
  deriveConsolidationSubject("Bug: the parser drops a row") ===
    "fix(work): the parser drops a row",
  "a readable plan title keeps its derived description",
);
assert(
  deriveConsolidationSubject("Bug: Bug: the parser drops a row", undefined, 818) ===
    "fix(work): the parser drops a row",
  "a doubled plan prefix is stripped before the subject is derived",
);
assert(
  deriveConsolidationSubject("fix(spawn): close stdin", undefined, 818) ===
    "fix(spawn): close stdin",
  "an existing conventional scope is preserved",
);
assert(
  deriveConsolidationSubject("fix(work)!: close stdin", undefined, 818) ===
    "fix(work)!: close stdin",
  "a scoped breaking conventional prefix keeps its type, scope and marker",
);

{
  const resolve = async () =>
    ({
      forge: "github" as const,
      issueView: async () => ({ title: "Bug: Bug" }),
    }) as never;
  const subject = await primeMergeSubject("/tmp/lean-title-stub", 818, resolve);
  assert(
    subject === "fix(work): issue #818",
    `primeMergeSubject uses the stub fallback (got ${JSON.stringify(subject)})`,
  );
}
{
  const resolve = async () =>
    ({
      forge: "github" as const,
      issueView: async () => ({ title: "fix(work)!: close stdin" }),
    }) as never;
  const subject = await primeMergeSubject("/tmp/lean-title-breaking", 818, resolve);
  assert(
    subject === "fix(work)!: close stdin",
    `primeMergeSubject preserves a scoped breaking prefix (got ${JSON.stringify(subject)})`,
  );
}
{
  const previous = process.env.PI_ENSEMBLE_CONVENTIONAL_COMMITS;
  process.env.PI_ENSEMBLE_CONVENTIONAL_COMMITS = "0";
  const resolve = async () =>
    ({
      forge: "github" as const,
      issueView: async () => ({ title: "Bug: Bug" }),
    }) as never;
  const subject = await primeMergeSubject("/tmp/lean-title-stub-plain", 819, resolve);
  if (previous === undefined) delete process.env.PI_ENSEMBLE_CONVENTIONAL_COMMITS;
  else process.env.PI_ENSEMBLE_CONVENTIONAL_COMMITS = previous;
  assert(
    subject === "issue #819",
    `the non-conventional squash path also refuses the stub (got ${JSON.stringify(subject)})`,
  );
}

process.exit(exit);
