#!/usr/bin/env bun
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
/**
 * Nobody but the account itself decides whether a report is said, and how often: a stranger who writes large
 * or many comments can neither silence it nor make it repeat on every run. Through the real `work-lean`
 * verb, the real adapter and its real output bound, over a forge on disk (`lib/lean-fake-forge.ts`).
 */
import { type ForgeName, container, fakeForge, scripted, verb } from "./lib/lean-fake-forge.ts";

const { assert, failures } = makeAssert();
const BIG = "x".repeat(64 * 1024);

for (const name of ["github", "gitlab"] as ForgeName[]) {
  const forge = fakeForge(name, "prose only");
  const fresh = async () => {
    forge.set({ calls: [] });
    const at = container(forge);
    const r = await verb(forge, at.dir);
    at.cleanup();
    const f = forge.read();
    return {
      ...r,
      comments: f.comments.length,
      reads: f.calls.filter((c) => /graphql|\/notes\/\d/.test(c)),
    };
  };

  // ── Large: nine comments of 64 KB, more than the adapter's output bound together.
  forge.set({ foreign: Array(9).fill(BIG) });
  const large = await fresh();
  assert(
    large.comments === 1 && large.issue.handoff?.bodyError === undefined,
    `${name}, nine 64 KB comments before ours: it is said (${large.comments}, ${String(large.doc.summary)})`,
  );
  forge.set({ later: Array(9).fill(BIG) });
  const again = await fresh();
  assert(
    again.comments === 1,
    `${name}, …and nine more after it: not said again (${again.comments})`,
  );
  assert(
    !again.reads.some((c) => /nodes\{[^}]*\bbody\b/.test(c.replace(/on IssueComment\{body\}/, ""))),
    `${name}, no call asks for a stranger's text`,
  );

  // ── Many: the marker is found some pages back, in a bounded number of calls.
  forge.set({ later: Array(350).fill("+1") });
  const many = await fresh();
  assert(
    many.comments === 1 && many.reads.length <= 5,
    `${name}, 350 comments after ours: found, not repeated (${many.comments}, ${many.reads.length} reads)`,
  );
  // ── Past the bound it is said once more, never left out, and then it is the newest again.
  forge.set({ later: Array(1500).fill("+1") });
  const flood = await fresh();
  assert(
    flood.comments === 2 && flood.reads.length <= 30,
    `${name}, 1500 comments after ours: said once more (${flood.comments}, ${flood.reads.length} reads)`,
  );
  forge.set({ later: [] });
  const after = await fresh();
  assert(after.comments === 2, `${name}, …and only once (${after.comments})`);

  // ── Many of the account's own: still bounded, and the newest ones count.
  forge.set({ comments: [...Array(60).fill("note"), ...forge.read().comments] });
  const busy = await fresh();
  assert(
    busy.comments === 62 && busy.reads.length <= 30,
    `${name}, a busy account: bounded and found (${busy.comments}, ${busy.reads.length} reads)`,
  );

  // ── A forge that does not answer is no stranger's doing: silent, and the result says so.
  for (const fault of [{ failComments: true }, { failComments: false, noIssue: true }]) {
    forge.set({ ...fault, comments: [] });
    const down = await fresh();
    // #2837 decision (d): the answered document carries no top-level summary —
    // the verb's summary rides on issues[0], which the fixture exposes as `issue`.
    assert(
      down.comments === 0 &&
        String(down.issue.summary).includes("earlier comments could not be read"),
      `${name}, an unreadable thread: not said, and why (${String(down.issue.summary)})`,
    );
    assert(
      !/query\(|Command failed/.test(String(down.issue.summary)),
      `${name}, …in the forge's words, without the query (${String(down.issue.summary)})`,
    );
  }
  forge.cleanup();

  // ── The handback reads the same way.
  const other = fakeForge(name, "prose only");
  other.set({ foreign: Array(9).fill(BIG) });
  for (const _ of [1, 2]) {
    const at = container(other);
    await scripted(other, at, {
      ready: async () => ({ kind: "ok" }),
      direct: async () => ({ kind: "fell-through" }),
    });
    at.cleanup();
  }
  assert(
    other.read().comments.length === 1,
    `${name}, a handback under nine 64 KB comments: said once (${other.read().comments.length})`,
  );
  other.cleanup();
}

process.exit(failures());
