#!/usr/bin/env bun
/**
 * test-tehas-forge-mapping.ts — the tehas backend's issue family, in process.
 *
 * The mapping tier drives `createTehasForge` over `mkTehasExec` recorded
 * envelopes: every answer the adapter reads is one envelope the mapper turns
 * into a normalized value, and every answer it cannot read must arrive as a
 * refusal, never as an empty value. The changes/CI/labels families are the
 * sibling `test-tehas-forge-pr.ts`; the failure matrix is
 * `test-tehas-forge-errors.ts`; the PATH-shim argv tier is
 * `test-tehas-forge-argv.ts`.
 *
 * Run: cd extension && bun run smoke-tests/test-tehas-forge-mapping.ts
 */
import { FORGE_LIST_LIMIT } from "../src/forge-commands.ts";
import type { ForgeDetection } from "../src/forge-detect.ts";
import { overflowMarker } from "../src/forge-overflow.ts";
import { createTehasForge } from "../src/forge-tehas.ts";
import { ghDetection } from "./forge-fixtures.ts";
import { assert, check, forgeExitCode } from "./lib/forge-harness.ts";
import { mkTehasExec, tehasFailText, tehasOkText } from "./lib/tehas-fake-forge.ts";

const det: ForgeDetection = { ...ghDetection("acme", "widget"), backend: "tehas" };

const BLUEPRINT = {
  number: 42,
  title: "A blueprint",
  body: "the issue body",
  state: "OPEN",
  url: "https://github.com/acme/widget/issues/42",
  author: "dev",
  created_at: "2026-09-01T00:00:00Z",
  updated_at: "2026-09-02T00:00:00Z",
};

/** The thread: one row by the author carrying the overflow marker, one foreign, one unnamed. */
const THREAD = {
  comments: [
    {
      id: 11,
      body: `${overflowMarker()}\nthe full spec beyond the body`,
      url: "https://github.com/acme/widget/issues/42#note-11",
      created_at: "2026-09-03T00:00:00Z",
      author: "dev",
      by_me: true,
    },
    {
      id: 12,
      body: `${overflowMarker()}\n somebody else's marker`,
      url: "https://github.com/acme/widget/issues/42#note-12",
      author: "eve",
      by_me: false,
    },
    { id: 13, body: "an ordinary note", author: "dev", by_me: true },
  ],
};

async function refused(fn: () => Promise<unknown>): Promise<Error & Record<string, unknown>> {
  try {
    const value = await fn();
    throw new Error(`expected a refusal, got ${JSON.stringify(value)}`);
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("expected a refusal")) throw e;
    if (e instanceof Error) return e as Error & Record<string, unknown>;
    throw new Error(`refusal was not an Error: ${String(e)}`);
  }
}

async function main(): Promise<void> {
  console.log("tehas mapping: issues, threads, full text");

  await check("issueView merges the blueprint content with the ticket's marks", async () => {
    const { fn, calls } = mkTehasExec({
      "blueprint view 42": { stdout: tehasOkText(BLUEPRINT) },
      "ticket view 42": { stdout: tehasOkText({ marks: [{ name: "bug" }, "urgent"] }) },
    });
    const forge = createTehasForge(det, { execFn: fn });
    const issue = await forge.issueView(42);
    assert(issue.number === 42, `number: ${String(issue.number)}`);
    assert(issue.title === "A blueprint", `title: ${issue.title}`);
    assert(issue.body === "the issue body", `body: ${issue.body}`);
    assert(issue.state === "OPEN", `state: ${issue.state}`);
    assert(issue.author === "dev", `author: ${String(issue.author)}`);
    assert(
      issue.labels.map((l) => l.name).join(",") === "bug,urgent",
      `labels: ${JSON.stringify(issue.labels)}`,
    );
    assert(
      calls.some((c) => c.includes("blueprint view 42 --json --forge 1")),
      `blueprint read: ${calls.join(" | ")}`,
    );
    assert(
      calls.some((c) => c.includes("ticket view 42")),
      `ticket read: ${calls.join(" | ")}`,
    );
  });

  await check(
    "a ticket the host will not answer is an unread view, not a label-less issue",
    async () => {
      const { fn } = mkTehasExec({
        "blueprint view 42": { stdout: tehasOkText(BLUEPRINT) },
        "ticket view 42": { code: 2, stdout: tehasFailText("unread", "cut") },
      });
      const forge = createTehasForge(det, { execFn: fn });
      const err = await refused(() => forge.issueView(42));
      assert(err.kind === "unread", `kind: ${String(err.kind)}`);
    },
  );

  await check("issueList maps ticket recent rows and carries --state/--limit", async () => {
    const { fn, argvs } = mkTehasExec({
      "ticket recent": {
        stdout: tehasOkText({
          tickets: [BLUEPRINT, { ...BLUEPRINT, number: 43, state: "closed" }],
        }),
      },
    });
    const forge = createTehasForge(det, { execFn: fn });
    const rows = await forge.issueList({ state: "open" });
    assert(rows.length === 2, `rows: ${String(rows.length)}`);
    assert(rows[1]?.state === "CLOSED", `row 2 state: ${String(rows[1]?.state)}`);
    const argv = argvs[0] ?? [];
    const stateAt = argv.indexOf("--state");
    assert(
      stateAt >= 0 && argv[stateAt + 1] === "open",
      `--state and its value are adjacent, not loose tokens: ${JSON.stringify(argv)}`,
    );
    const limitAt = argv.indexOf("--limit");
    assert(
      limitAt >= 0 && argv[limitAt + 1] === String(FORGE_LIST_LIMIT),
      `--limit and the page size are adjacent, not loose tokens: ${JSON.stringify(argv)}`,
    );
  });

  await check("issueListAll returns a short list and refuses a truncated one", async () => {
    const short = mkTehasExec({
      "ticket recent": { stdout: tehasOkText({ tickets: [BLUEPRINT] }) },
    });
    const forge = createTehasForge(det, { execFn: short.fn });
    const rows = await forge.issueListAll?.({ state: "open" });
    assert(rows?.length === 1 && rows[0]?.number === 42, `short rows: ${rows?.length}`);

    const first = Array.from({ length: FORGE_LIST_LIMIT }, (_, i) => ({
      ...BLUEPRINT,
      number: i + 1,
    }));
    const truncated = mkTehasExec({
      "ticket recent": { stdout: tehasOkText({ tickets: first }, { more: true }) },
    });
    const limitedForge = createTehasForge(det, { execFn: truncated.fn });
    const error = await refused(() => limitedForge.issueListAll?.({ state: "open" }));
    assert(
      error.message.includes("truncated") && truncated.calls.length === 1,
      `a truncated list is refused once, not replayed: ${error.message}`,
    );
  });

  await check("issueListRaw answers the WHOLE envelope text, more flag and all", async () => {
    const { fn } = mkTehasExec({
      "ticket recent": { stdout: tehasOkText({ tickets: [BLUEPRINT] }, { more: true }) },
    });
    const forge = createTehasForge(det, { execFn: fn });
    const raw = await forge.issueListRaw();
    assert(raw.includes('"ok":true'), `envelope head: ${raw.slice(0, 60)}`);
    assert(raw.includes('"more":true'), `more flag kept: ${raw.slice(0, 120)}`);
    assert(raw.includes('"tickets"'), `data kept: ${raw.slice(0, 120)}`);
  });

  await check("issueSearch passes allStates as --state all and maps blueprint rows", async () => {
    const { fn, argvs } = mkTehasExec({
      "blueprint search": { stdout: tehasOkText({ issues: [BLUEPRINT] }) },
    });
    const forge = createTehasForge(det, { execFn: fn });
    const rows = await forge.issueSearch("widget", { allStates: true });
    assert(rows.length === 1 && rows[0]?.number === 42, `rows: ${JSON.stringify(rows)}`);
    const argv = argvs[0] ?? [];
    assert(argv[0] === "blueprint" && argv[1] === "search", `noun/verb: ${JSON.stringify(argv)}`);
    assert(argv[2] === "widget", `words are one token: ${JSON.stringify(argv)}`);
    const stateAt = argv.indexOf("--state");
    assert(
      stateAt >= 0 && argv[stateAt + 1] === "all",
      `--state and its value are adjacent, not loose tokens: ${JSON.stringify(argv)}`,
    );
    const limitAt = argv.indexOf("--limit");
    assert(
      limitAt >= 0 && argv[limitAt + 1] === String(FORGE_LIST_LIMIT),
      `--limit and the page size are adjacent, not loose tokens: ${JSON.stringify(argv)}`,
    );
  });

  await check("issueSearchRaw answers the whole envelope text", async () => {
    const { fn } = mkTehasExec({
      "blueprint search": { stdout: tehasOkText({ issues: [BLUEPRINT] }) },
    });
    const forge = createTehasForge(det, { execFn: fn });
    assert((await forge.issueSearchRaw("widget")).includes('"issues"'), "envelope bytes");
  });

  await check("issueComments maps the thread rows", async () => {
    const { fn } = mkTehasExec({ "blueprint comments 42": { stdout: tehasOkText(THREAD) } });
    const forge = createTehasForge(det, { execFn: fn });
    const rows = await forge.issueComments(42);
    assert(rows.length === 3, `rows: ${String(rows.length)}`);
    assert(rows[0]?.id === 11, `id: ${String(rows[0]?.id)}`);
    assert(
      rows[0]?.createdAt === "2026-09-03T00:00:00Z",
      `createdAt: ${String(rows[0]?.createdAt)}`,
    );
    assert(rows[2]?.url === undefined, "missing url stays undefined");
  });

  await check("ownIssueComments asks --mine and returns its rows' bodies", async () => {
    const { fn, argvs } = mkTehasExec({
      "blueprint comments 42 --mine": {
        stdout: tehasOkText({ comments: [{ id: 13, body: "mine", by_me: true }] }),
      },
    });
    const forge = createTehasForge(det, { execFn: fn });
    const bodies = await forge.ownIssueComments(42);
    assert(bodies.join("|") === "mine", `bodies: ${JSON.stringify(bodies)}`);
    assert(argvs[0]?.includes("--mine"), `asked --mine: ${JSON.stringify(argvs[0])}`);
  });

  await check(
    "issueText joins the author's marked overflow comment, and ignores foreign markers",
    async () => {
      const { fn } = mkTehasExec({
        "blueprint view 42": { stdout: tehasOkText(BLUEPRINT) },
        "blueprint comments 42": { stdout: tehasOkText(THREAD) },
      });
      const forge = createTehasForge(det, { execFn: fn });
      const text = await forge.issueText(42);
      assert(text.includes("the issue body"), `body present: ${text.slice(0, 60)}`);
      assert(text.includes("the full spec beyond the body"), "author's marked comment joined");
      assert(
        !text.includes("somebody else's marker"),
        "a marker by another author contributes nothing",
      );
      assert(!text.includes("an ordinary note"), "only marked comments join, not the whole thread");
    },
  );

  await check(
    "issueText refuses when the description names an overflow the thread cannot answer",
    async () => {
      const { fn } = mkTehasExec({
        "blueprint view 42": {
          stdout: tehasOkText({ ...BLUEPRINT, body: `compact\n\n${overflowMarker()}` }),
        },
        "blueprint comments 42": { code: 2, stdout: tehasFailText("unread", "cut") },
      });
      const forge = createTehasForge(det, { execFn: fn });
      const err = await refused(() => forge.issueText(42));
      assert(
        err.message.includes("full spec"),
        `refusal names the overflow: ${err.message.slice(0, 140)}`,
      );
    },
  );

  await check("an unread blueprint row is a refusal, never a default-filled issue", async () => {
    const { fn } = mkTehasExec({
      "blueprint view 42": { stdout: tehasOkText({ title: "stateless thing" }) },
      "ticket view 42": { stdout: tehasOkText({ marks: [] }) },
    });
    const forge = createTehasForge(det, { execFn: fn });
    const err = await refused(() => forge.issueView(42));
    assert(
      err.name === "ForgeFieldError",
      `missing number reads as a field refusal: ${err.name}: ${err.message.slice(0, 80)}`,
    );
  });

  forgeExitCode("tehas mapping: issues OK");
}

void main();
