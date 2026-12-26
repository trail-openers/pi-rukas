#!/usr/bin/env bun
/**
 * lean/continue-pr — the PR a refresh pushes onto is a draft BEFORE the push.
 *
 * A refresh is not followed by a review, so a merged head pushed onto a ready PR is one a
 * repository can merge by itself. The claim is about ORDER: every row records the forge calls,
 * the gate and the push in one log and compares the whole sequence.
 */
import { continuePrOutcome } from "../src/headless/work-lean-continue-pr.ts";
import type { ContinuePrDeps, ContinuePrResult } from "../src/lean/continue-pr.ts";
import { continuePrAdopt } from "../src/lean/continue-pr.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { type FakeForge, fakeForge, fakePr } from "./lib/lean-publish-forge.ts";

const { assert, failures } = makeAssert();

const OLD = "1".repeat(40);
const MERGED = "2".repeat(40);
const BASE = "3".repeat(40);
const BRANCH = "lean/issue-7";
const DRAFTED = "prList gate prView prDraft prView";

interface Row {
  label: string;
  /** The PR's real state on the forge when the refresh starts. */
  draft: boolean;
  calls: string;
  /** The state the PR is left in; absent where the fake forge misreports it. */
  left?: boolean;
  verdict?: "green" | "red" | "unknown";
  /** The list row's own `isDraft`: absent on GitHub, carried by the other forges. */
  listed?: boolean;
  /** The merged head, when it is not a new one. */
  head?: string;
  conflict?: boolean;
  forge?: Parameters<typeof fakeForge>[0];
  onDraft?: (f: FakeForge) => void;
  /** The draft state the result reports; a row without `throws` or `kind` is a landed refresh. */
  reports?: boolean;
  throws?: RegExp;
  kind?: string;
}

const rows: Row[] = [
  { label: "ready, green", draft: false, calls: `${DRAFTED} push`, left: true, reports: true },
  {
    label: "ready, unknown",
    draft: false,
    verdict: "unknown",
    calls: `${DRAFTED} push`,
    left: true,
    reports: true,
  },
  {
    label: "already a draft",
    draft: true,
    calls: "prList gate prView push",
    left: true,
    reports: true,
  },
  {
    label: "listed as a draft, marked ready since",
    draft: false,
    listed: true,
    calls: `${DRAFTED} push`,
    left: true,
    reports: true,
  },
  {
    label: "prDraft fails",
    draft: false,
    forge: { draftThrows: true },
    calls: "prList gate prView prDraft",
    left: false,
    throws: /back to draft/,
  },
  {
    label: "the read-back says ready",
    draft: false,
    forge: { afterDraft: new Map([[55, false]]) },
    calls: DRAFTED,
    throws: /does not report itself a draft/,
  },
  {
    label: "the read-back fails",
    draft: false,
    onDraft: (f) => {
      f.viewThrows = true;
    },
    calls: DRAFTED,
    left: true,
    throws: /does not report itself a draft.*could not reach the host/,
  },
  {
    label: "the draft state is unreadable",
    draft: false,
    forge: { viewThrows: true },
    calls: "prList gate prView",
    left: false,
    throws: /could not tell whether/,
  },
  {
    label: "a red gate",
    draft: false,
    verdict: "red",
    calls: "prList gate",
    left: false,
    kind: "verify",
  },
  {
    label: "a base conflict",
    draft: false,
    conflict: true,
    calls: "prList",
    left: false,
    kind: "base-conflict",
  },
  {
    // The push still runs: it writes nothing, and its lease refuses a branch that moved.
    label: "origin already holds the merged head",
    draft: false,
    head: OLD,
    calls: "prList gate prView push",
    left: false,
    reports: false,
  },
];

for (const row of rows) {
  const log: string[] = [];
  const pr = fakePr(55, "https://forge.example/pull/55", BRANCH, row.draft);
  const f = fakeForge({ prs: [pr], ...row.forge });
  const head = row.head ?? MERGED;
  let tip = OLD;
  const deps: ContinuePrDeps = {
    forge: async () => ({
      prList: async () => {
        log.push("prList");
        return [{ ...pr, isDraft: row.listed }];
      },
      prView: (n: number) => {
        log.push("prView");
        return f.prView(n);
      },
      prDraft: async (n: number) => {
        log.push("prDraft");
        await f.prDraft(n);
        row.onDraft?.(f);
      },
    }),
    now: () => 1000,
    provision: async () => ({ wt: "/wt", linked: [] }),
    verify: async () => {
      log.push("gate");
      return { verdict: row.verdict ?? "green", reason: "" };
    },
    exec: async (_cmd, o) => {
      const argv = o?.argv ?? [];
      if (argv.includes("push")) {
        log.push("push");
        tip = head;
      }
      if (argv.includes("ls-remote")) return { stdout: `${tip}\trefs/heads/${BRANCH}` };
      if (argv.includes("rev-parse")) return { stdout: argv.includes("HEAD") ? head : BASE };
      if (argv.includes("--no-edit") && row.conflict === true) throw new Error("conflict");
      return { stdout: "" };
    },
  };
  let r: ContinuePrResult | undefined;
  let threw = "";
  try {
    r = await continuePrAdopt("/repo", 7, deps);
  } catch (err) {
    threw = (err as Error).message;
  }
  const calls = log.join(" ");
  assert(calls === row.calls, `${row.label}: the order is "${row.calls}" (got "${calls}")`);
  if (row.left !== undefined)
    assert(
      pr.isDraft === row.left,
      `${row.label}: the PR is left ${row.left ? "a draft" : "ready"}`,
    );
  if (row.throws !== undefined) {
    assert(row.throws.test(threw), `${row.label}: the refusal says why (got "${threw}")`);
  } else if (row.kind !== undefined) {
    assert(r?.ok === false && r.kind === row.kind, `${row.label}: answers ${row.kind} (${threw})`);
  } else {
    assert(
      r?.ok === true && r.draft === row.reports,
      `${row.label}: reports draft=${String(row.reports)} (got ${JSON.stringify(r)} ${threw})`,
    );
    const doc = r === undefined ? undefined : continuePrOutcome(7, "/repo", r).doc;
    const state = (doc?.issues as { prState?: string }[] | undefined)?.[0]?.prState;
    assert(
      state === (row.reports ? "draft" : "ready"),
      `${row.label}: the document's prState agrees (got ${String(state)})`,
    );
  }
}

if (failures() === 0) console.log("\nlean continue-pr, draft before push: all assertions passed");
process.exit(failures());
