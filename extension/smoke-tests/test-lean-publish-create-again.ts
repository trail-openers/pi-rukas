#!/usr/bin/env bun
/**
 * lean/publish: a create whose answer was lost is read back first, and never sent twice for one PR.
 *
 * The push is real (a bare origin on disk) and the forge is the recording fake; a case says what each
 * `prCreate` does, whether the PR was opened after all, and what the read-back finds.
 */
import type { NormalizedPullRequest } from "../src/forge-types.ts";
import { TehasForgeError } from "../src/forge-mapping-tehas.ts";
import { createTehasForge } from "../src/forge-tehas.ts";
import { ghDetection } from "./forge-fixtures.ts";
import { ROOTS, runPublish } from "./lib/lean-publish-fixture.ts";
import { fakePr } from "./lib/lean-publish-forge.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const failed = (stderr: string, over: Record<string, unknown> = {}) =>
  Object.assign(new Error(`Command failed: gh pr create\n${stderr}`), { code: 1, stderr, ...over });
const LOST = failed("HTTP 502: Bad Gateway (https://api.github.com/graphql)\n");

interface Case {
  issue: number;
  /** What each create throws; `undefined`, and a create past the list, opens the PR and answers. */
  creates: (Error | undefined)[];
  /** The forge opened the PR although this create (counted from 0) threw. */
  openedBy?: number;
  /** The reads of the open PRs after a lost create that fail, counted from 0. */
  lostReads?: number[];
  /** The list also names an open PR of another branch, before ours. */
  another?: boolean;
  /** The run has the base `main` of its own, and the list names a PR of our branch against another one first. */
  anotherBase?: boolean;
  /** How many lists that answer do not show the PR yet. */
  lateLists?: number;
  /** Throws in place of the next of `creates`, as an adapter would. */
  through?: () => Promise<unknown>;
  /** The draft state the forge reports for the PR it holds. */
  draft?: boolean;
}

/** Runs the step and gives the order of what it asked after the push. */
async function publish(c: Case) {
  const branch = `lean/issue-${String(c.issue)}`;
  const pr = fakePr(81, "https://forge.example/pull/81", branch, c.draft ?? true);
  const { isDraft: _none, ...row } = pr;
  const calls: string[] = [];
  let creates = 0;
  let reads = 0;
  let held = false;
  let late = c.lateLists ?? 0;
  const r = await runPublish({
    issue: c.issue,
    ...(c.anotherBase ? { stackOn: "main" } : {}),
    forgeOver: {
      prList: async () => {
        if (creates === 0) return [];
        calls.push("list");
        if (c.lostReads?.includes(reads++)) throw failed("dial tcp: i/o timeout\n");
        if (late-- > 0) return [];
        const other = fakePr(80, "https://forge.example/pull/80", `${branch}1`, true);
        const based = { ...fakePr(79, "https://forge.example/pull/79", branch, true), baseRefName: "other" };
        return [...(c.another ? [other] : []), ...(c.anotherBase ? [based] : []), ...(held ? [row as NormalizedPullRequest] : [])];
      },
      prCreate: async () => {
        calls.push("create");
        const err = c.creates[creates];
        if (err === undefined || c.openedBy === creates) held = true;
        creates++;
        await c.through?.();
        if (err !== undefined) throw err;
        return row as NormalizedPullRequest;
      },
      prView: async () => pr,
      prDraft: async () => {
        calls.push("draft");
        pr.isDraft = true;
      },
    },
    depsOver: {
      sleep: async () => {
        calls.push("wait");
      },
    },
  });
  return { ...r, calls: calls.join(" ") };
}

{
  const r = await publish({ issue: 901, creates: [LOST], openedBy: 0 });
  assert(
    r.outcome?.prUrl === "https://forge.example/pull/81" && r.calls === "create wait list",
    `a PR that was opened after all is taken, not opened twice (${r.calls}; ${r.threw?.message})`,
  );
}
{
  const r = await publish({ issue: 902, creates: [LOST] });
  assert(
    r.outcome?.kind === "ok" && r.calls === "create wait list create",
    `with no PR there the create is asked once more (${r.calls}; ${r.threw?.message})`,
  );
}
for (const [issue, name, err] of [
  [903, "a time limit", failed("", { code: null, killed: true })],
  [904, "a dropped line", failed('Post "https://api.github.com/graphql": EOF\n')],
  [905, "tehas-forge's unavailable", new TehasForgeError("unavailable", "change create: maybe sent")],
] as [number, string, Error][]) {
  const r = await publish({ issue, creates: [err], openedBy: 0 });
  assert(r.outcome?.kind === "ok" && r.calls === "create wait list", `${name} is read back (${r.calls})`);
}
for (const [issue, name, err] of [
  [906, "a refusal by GitHub", failed("pull request create failed: HTTP 422: Validation Failed\n")],
  [907, "a GraphQL refusal", failed("pull request create failed: GraphQL: No commits between main and x\n")],
  [920, "a first create refused because a PR exists", failed("GraphQL: A pull request already exists for acme:x.\n")],
  [908, "a refused login", failed("gh auth login\n", { code: 4 })],
  [922, "a line a restricted gh does not serve", failed("gh: 'pr create' is not in this gh subset, and nothing was asked\n", { code: 64 })],
  [909, "a refusal of the body, before anything is sent", new Error("refusing to open")],
  [910, "a refusal by tehas-forge", new TehasForgeError("denied", "change create: denied")],
] as [number, string, Error][]) {
  const r = await publish({ issue, creates: [err] });
  assert(
    r.threw !== undefined && r.calls === "create" && r.threw.message.includes(err.message),
    `${name} hands back at once (${r.calls}; ${r.threw?.message})`,
  );
}
{
  const r = await publish({ issue: 911, creates: [LOST, LOST, LOST] });
  assert(
    r.calls === "create wait list create wait list" && /on origin, but .*HTTP 502/s.test(r.threw?.message ?? ""),
    `two lost creates with no PR there hand back with the reason (${r.calls}; ${r.threw?.message})`,
  );
}
{
  const r = await publish({ issue: 912, creates: [LOST, LOST], openedBy: 1 });
  assert(r.outcome?.kind === "ok", `the second lost create is read back too (${r.calls}; ${r.threw?.message})`);
}
{
  const r = await publish({ issue: 913, creates: [LOST], openedBy: 0, lostReads: [0, 1] });
  assert(
    r.outcome?.kind === "ok" && r.calls === "create wait list wait list wait list",
    `a read-back that fails is asked again, and nothing is opened meanwhile (${r.calls}; ${r.threw?.message})`,
  );
  const never = await publish({ issue: 914, creates: [LOST], openedBy: 0, lostReads: [0, 1, 2, 3, 4, 5] });
  assert(
    never.calls === "create wait list wait list wait list wait list" &&
      /HTTP 502/.test(never.threw?.message ?? "") &&
      /may have been opened/.test(never.threw?.message ?? ""),
    `a read-back that never answers opens nothing and says so (${never.calls}; ${never.threw?.message})`,
  );
}
{
  // The real adapter over a command that is killed at its time limit: it gives the error a kind of its own.
  const killed = async () => {
    throw Object.assign(new Error("killed"), { killed: true, code: null, stdout: "", stderr: "" });
  };
  const adapter = createTehasForge(
    { ...ghDetection("acme", "widget"), backend: "tehas" },
    { visibility: async () => true, execFn: killed },
  );
  const through = () => adapter.prCreate("t", "lean/issue-916", "body");
  const r = await publish({ issue: 916, creates: [], openedBy: 0, through });
  assert(
    r.outcome?.kind === "ok" && r.calls === "create wait list",
    `a time limit of tehas-forge is read back (${r.calls}; ${r.threw?.message})`,
  );
}
for (const [issue, text] of [
  [917, "pull request create failed: GraphQL: A pull request already exists for acme:x. (createPullRequest)\n"],
  [918, "HTTP 422: Validation Failed\nA pull request already exists for acme:x.\n"],
] as [number, string][]) {
  const r = await publish({ issue, creates: [LOST, failed(text)], openedBy: 0, lateLists: 1 });
  assert(
    r.outcome?.kind === "ok" && r.calls === "create wait list create wait list",
    `a second create refused because the PR exists takes it (${r.calls}; ${r.threw?.message})`,
  );
}
{
  const r = await publish({ issue: 919, creates: [LOST], openedBy: 0, another: true });
  assert(
    r.outcome?.prUrl === "https://forge.example/pull/81",
    `a PR of another branch on the list is not taken (${r.outcome?.prUrl}; ${r.threw?.message})`,
  );
}
{
  const r = await publish({ issue: 921, creates: [LOST], openedBy: 0, anotherBase: true });
  assert(
    r.outcome?.prUrl === "https://forge.example/pull/81",
    `a PR of our branch against another base is not taken (${r.outcome?.prUrl}; ${r.threw?.message})`,
  );
}
{
  const r = await publish({ issue: 915, creates: [LOST], openedBy: 0, draft: false });
  assert(
    r.calls === "create wait list draft" && r.outcome?.draft === true,
    `a PR found ready is set back to draft (${r.calls}; ${r.threw?.message})`,
  );
}

const { rmSync } = await import("node:fs");
for (const dir of ROOTS) rmSync(dir, { recursive: true, force: true });
if (exit === 0) console.log("✓ test-lean-publish-create-again");
process.exit(exit);
