/**
 * lib/lean-land-fake-forge — one fake forge behind BOTH command-line clients.
 *
 * The production forge adapter runs `gh` or `glab`. This module writes both names into a directory
 * a case puts first on PATH, answering from one JSON state file: one PR/MR on the lean branch, whose
 * head is read live from the case's own bare origin, whose draft state and merged state the write
 * commands change. Every argv is recorded, so a case asserts what the run did to the forge and not
 * what it says it did. Any command this stub does not know exits 1 by name: an unexpected call is a
 * failed case, never a silent answer. Nothing here opens a socket.
 */
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { saveForge, withForge } from "./fake-forge-lock.cjs";
import { LEAN_FIXTURE_AUTHOR } from "./lean-gh-payloads.ts";

export interface FakeForgeState {
  origin: string;
  branch: string;
  opened: boolean;
  draft: boolean;
  merged: boolean;
  /** The draft write answers an error, so the PR stays ready. */
  draftFails?: boolean;
  /** Every view that asks for the draft state of a PR that is not a draft answers an error. */
  viewFails?: boolean;
  /** Fields the PR/MR row answers differently; `null` leaves the field out. */
  row?: Record<string, unknown>;
  /** The base commit returned by the conflict-only GitHub pull-request API read. */
  baseHead?: string;
  /** GitHub PRs the list names BEFORE the run's own, as it does for newer ones. Each holds its own draft state. */
  others?: (Record<string, unknown> & { number: number })[];
  /** What GitHub answers differently from the second merge-evidence read on: `ci` takes the first, `land` the
   *  next. `bucket` is the check's. */
  late?: Record<string, unknown>;
  /** The rows GitHub's `pr checks` answers with, when not the one passing `ci`. */
  checks?: Record<string, unknown>[];
  /** What GitHub answers for the target branch and its rules; without them both reads fail. */
  branchRow?: unknown;
  rules?: unknown;
  /** The head a merge was pinned to, as the command carried it. */
  mergedAt?: string;
  /** The commit created by the merge, distinct from the source head. */
  mergeCommitOid?: string | null;
  /** Make the issue-close command fail after a successful merge. */
  issueCloseFails?: boolean;
  /** The description the PR/MR was created with. */
  prBody?: string;
  /** The issue body this stub answers with. The sentinel `"__issueFails"` makes the issue read fail
   *  as a real forge outage does (exit 1, its own stderr), instead of answering a body. */
  issueBody: string;
  /** The issue state returned by issue view; issue close changes it. */
  issueState?: "OPEN" | "CLOSED";
  /** An open issue with this label is listed; without it no issue is. */
  issueLabel?: string;
  comments: string[];
  calls: string[][];
}

const SCRIPT = String.raw`
const fs = require("node:fs");
const cp = require("node:child_process");
const path = require("node:path");
const file = path.join(__dirname, "state.json");
const cli = path.basename(process.argv[1]);
const a = process.argv.slice(2);
const { holdForge, saveForge } = require(${JSON.stringify(path.join(import.meta.dirname, "fake-forge-lock.cjs"))});
holdForge(file);
const s = JSON.parse(fs.readFileSync(file, "utf8"));
s.calls.push([cli, ...a]);
const save = () => saveForge(file, s);
const out = (v) => { save(); process.stdout.write(typeof v === "string" ? v : JSON.stringify(v)); process.exit(0); };
const fail = (m) => { save(); process.stderr.write(m); process.exit(1); };
if (s.issueBody === "__issueFails" && a[0] === "issue" && a[1] === "view")
  fail("issue view: could not read the issue (HTTP 502)");
const head = () => {
  // Before the run's first push the branch is not there, and the list can hold another PR by then.
  const r = cp.spawnSync("git", ["--git-dir", s.origin, "rev-parse", "--verify", "-q", "refs/heads/" + s.branch], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "c".repeat(40);
};
const has = (f) => a.includes(f);
const val = (f) => a[a.indexOf(f) + 1];
const body = () => fs.readFileSync(val("--body-file"), "utf8");
const at = "2026-01-01T00:00:00Z";
const AUTHOR = ${JSON.stringify(LEAN_FIXTURE_AUTHOR)};
const late = s.calls.filter((c) => c[2] === "view" && c.join(" ").includes("--json mergeStateStatus,")).length > 1 ? s.late || {} : {};
const over = (r) => {
  for (const [k, v] of Object.entries(s.row || {})) if (v === null) delete r[k]; else r[k] = v;
  return r;
};
// The thread holds nothing this account wrote before the run.
const NONE = { nodes: [], pageInfo: { hasPreviousPage: false, startCursor: null } };
if (a[1] === "graphql") {
  const query = a.join(" ");
  if (cli === "gh" && query.includes("viewerDidAuthor"))
    out({ data: { repository: { issue: { comments: { nodes: s.comments.map((body, i) => ({ id: String(i + 1), viewerDidAuthor: true })), pageInfo: { hasPreviousPage: false, startCursor: null } } } } } });
  if (cli === "gh" && query.includes("... on IssueComment"))
    out({ data: { nodes: s.comments.map((body) => ({ body })) } });
  if (cli === "glab" && query.includes("notes(last:"))
    out({ data: { currentUser: { username: AUTHOR }, project: { issue: { notes: { nodes: s.comments.map((body, i) => ({ id: String(i + 1), author: { username: AUTHOR } })), pageInfo: { hasPreviousPage: false, startCursor: null } } } } } });
  out({ data: cli === "gh" ? { repository: { issue: { comments: NONE } } } : { currentUser: { username: AUTHOR }, project: { issue: { notes: NONE } } } });
}
if (cli === "gh") {
  const url = "https://github.com/o/r/pull/42";
  const pr = () => over({ number: 42, title: "t", body: s.prBody ?? "", state: s.merged ? "MERGED" : "OPEN", url, headRefName: s.branch, baseRefName: "main", author: { login: AUTHOR }, mergeable: "MERGEABLE", mergeStateStatus: s.draft ? "DRAFT" : "CLEAN", isDraft: s.draft, labels: [], createdAt: at, updatedAt: at, headRefOid: head(), mergeCommit: s.merged && typeof s.mergeCommitOid === "string" ? { oid: s.mergeCommitOid } : null, isCrossRepository: false, ...late });
  const k = a[0] + " " + a[1];
  const other = a[0] === "pr" && (s.others || []).find((o) => String(o.number) === a[2]);
  const row = (o) => ({ ...pr(), url: "https://github.com/o/r/pull/" + o.number, ...o });
  if (other && k === "pr view") { const r = row(other); out(Object.fromEntries(val("--json").split(",").filter((f) => f in r).map((f) => [f, r[f]]))); }
  if (other && k === "pr ready") { other.isDraft = has("--undo"); out(""); }
  if (k === "issue view") out({ number: 7, title: "fix: the work", body: s.issueBody, state: s.issueState ?? "OPEN", url: "https://github.com/o/r/issues/7", createdAt: at, updatedAt: at, labels: [], author: { login: AUTHOR }, comments: s.comments.map((body, i) => ({ id: i + 1, body, html_url: "https://github.com/o/r/issues/7#issuecomment-" + (i + 1) })) });
  if (k === "issue list") out(s.issueLabel === undefined ? [] : [{ number: 9, title: "paused", body: "", state: "OPEN", url: "https://github.com/o/r/issues/9", createdAt: at, updatedAt: at, labels: [{ name: s.issueLabel }], author: { login: AUTHOR } }]);
  if (k === "pr list") out([...(s.others || []).map(row), ...(s.opened && !s.merged ? [pr()] : [])]);
  if (k === "pr create") { s.prBody = body(); s.opened = true; s.draft = has("--draft"); out(url + "\n"); }
  // As gh does: only the fields the command names.
  if (k === "pr view" && s.viewFails && !s.draft && val("--json").includes("isDraft")) fail("view refused");
  if (k === "pr view") { const row = pr(); out(Object.fromEntries(val("--json").split(",").filter((f) => f in row).map((f) => [f, row[f]]))); }
  if (a[0] === "api" && /\/rules\/branches\/[^/?]+\?/.test(a[1]) && s.rules !== undefined) out(s.rules);
  if (a[0] === "api" && /\/branches\/[^/]+$/.test(a[1]) && s.branchRow !== undefined) out(s.branchRow);
  if (a[0] === "api" && /\/pulls\/42$/.test(a[1])) out({ base: { sha: s.baseHead } });
  if (k === "pr checks") out(s.checks || [{ name: "ci", state: "SUCCESS", bucket: late.bucket || "pass" }]);
  if (k === "pr merge") { s.merged = true; s.mergedAt = val("--match-head-commit"); out(""); }
  if (k === "pr ready") { if (s.draftFails) fail("draft refused"); s.draft = has("--undo"); out(""); }
  if (k === "issue close") { if (s.issueCloseFails) fail("issue close refused"); s.issueState = "CLOSED"; out(""); }
  if (k === "issue comment" || k === "pr comment") { s.comments.push(body()); out("https://github.com/o/r/issues/7#issuecomment-1\n"); }
} else {
  const url = "https://gitlab.com/o/r/-/merge_requests/42";
  const mr = () => over({ iid: 42, id: 4200, source_project_id: 9, target_project_id: 9, title: "t", description: s.prBody ?? "", state: s.merged ? "merged" : "opened", web_url: url, source_branch: s.branch, target_branch: "main", author: { username: AUTHOR }, draft: s.draft, work_in_progress: s.draft, labels: [], created_at: at, updated_at: at, merge_status: "can_be_merged", detailed_merge_status: s.draft ? "draft_status" : "mergeable", has_conflicts: false, blocking_discussions_resolved: true, approvals_left: 0, sha: head(), squash_commit_sha: s.merged ? s.mergeCommitOid ?? null : null, merge_commit_sha: s.merged ? s.mergeCommitOid ?? null : null, diff_refs: { head_sha: head() }, head_pipeline: { id: 5001, sha: head(), status: "success" } });
  const k = a[0] + " " + a[1];
  if (k === "issue view") out({ iid: 7, title: "fix: the work", description: s.issueBody, state: s.issueState === "CLOSED" ? "closed" : "opened", web_url: "https://gitlab.com/o/r/-/issues/7", created_at: at, updated_at: at, labels: [], author: { username: AUTHOR } });
  if (k === "issue list") out(s.issueLabel === undefined ? [] : [{ iid: 9, title: "paused", description: "", state: "opened", web_url: "https://gitlab.com/o/r/-/issues/9", created_at: at, updated_at: at, labels: [s.issueLabel], author: { username: AUTHOR } }]);
  if (k === "mr list") out(s.opened && !s.merged ? [mr()] : []);
  if (k === "mr create") { s.prBody = val("-d"); s.opened = true; s.draft = has("--draft"); out(url + "\n"); }
  if (k === "mr view") out(mr());
  if (k === "mr merge") { s.merged = true; s.mergedAt = val("--sha"); out(""); }
  if (k === "mr update") { if (s.draftFails) fail("draft refused"); s.draft = has("--draft"); out(""); }
  if (k === "issue close") { if (s.issueCloseFails) fail("issue close refused"); s.issueState = "CLOSED"; out(""); }
  if (a[0] === "api" && !has("POST") && /\/issues\/7\/notes\/\d+$/.test(a.join(" "))) {
    const endpoint = a.find((x) => x.includes("/issues/7/notes/")) || "";
    const id = Number(endpoint.split("/").pop());
    out({ id, body: s.comments[id - 1] ?? "" });
  }
  if (a[0] === "api" && !has("POST") && /\/issues\/7\/notes(?:\?|$)/.test(a.join(" ")))
    out(s.comments.map((body, i) => ({ id: i + 1, body })));
  if (a[0] === "api" && has("POST") && /notes$/.test(a.at(-1))) {
    const i = a.findIndex((x) => x.startsWith("body="));
    const v = a[i].slice("body=".length);
    const reads = a[i - 1] === "-F" || a[i - 1] === "--field";
    const text = reads && v.startsWith("@") ? fs.readFileSync(v.slice(1), "utf8") : v;
    s.comments.push(text);
    out({ id: 1, body: text });
  }
  if (a[0] === "api") {
    const e = a.find((x) => x.startsWith("/") || x.startsWith("projects")) || "";
    if (/merge_requests\/42$/.test(e)) out(mr());
    if (/merge_requests\/42\/pipelines/.test(e)) out([{ id: 5001, sha: head(), status: "success" }]);
    if (/pipelines\/5001$/.test(e)) out({ id: 5001, sha: head(), status: "success" });
    if (/pipelines\/5001\/jobs/.test(e)) out([{ name: "ci", status: "success", allow_failure: false }]);
  }
}
fail("fake forge: unknown command " + cli + " " + a.join(" "));
`;

/** Write the two clients and their state into `dir`, and hand back the state's reader and writer. */
export function writeFakeForge(
  dir: string,
  init: Pick<FakeForgeState, "origin" | "branch" | "issueBody"> & Partial<FakeForgeState>,
): { read: () => FakeForgeState; patch: (over: Partial<FakeForgeState>) => void } {
  const file = path.join(dir, "state.json");
  const read = (): FakeForgeState => JSON.parse(readFileSync(file, "utf8")) as FakeForgeState;
  const write = (s: FakeForgeState): void => saveForge(file, s);
  write({ opened: false, draft: false, merged: false, issueState: "OPEN", mergeCommitOid: "d".repeat(40), comments: [], calls: [], ...init });
  for (const name of ["gh", "glab"]) {
    writeFileSync(path.join(dir, name), `#!/usr/bin/env node\n${SCRIPT}`);
    chmodSync(path.join(dir, name), 0o755);
  }
  // Edited under the clients' own lock: a forge read the run did not wait for must not write an
  // older copy back over the case's edit.
  return { read, patch: (over) => withForge(file, () => write({ ...read(), ...over })) };
}
