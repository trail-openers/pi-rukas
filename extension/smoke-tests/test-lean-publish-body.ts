#!/usr/bin/env bun
/**
 * lean/publish-body — the PR description the publish step opens with.
 *
 * Split out of `test-lean-publish.ts` along the seam the module already has:
 * that file drives the STEP (real repo, real push, fake forge) and this one
 * drives the RENDERER — every assertion here is about the bytes of a body built
 * from a given record, with no git and no forge in the room. The two files
 * share `lib/lean-publish-fixture.ts`, so the cases that need the step's own
 * output (the rows a command criterion may colour) run
 * against the same real repo there.
 *
 *   (a) text-fence's two guarantees: a fence opens and clips; `oneLine` flattens
 *       every control character and escapes the pipe that would open a column
 *   (c) column order, and the result cell: a `command` criterion is NEVER the
 *       gate's verdict — it prints `passed (command)` only for a criterion the gate
 *       recorded as executed, and `not executed (command)` for one it did not
 *   (e) a criterion id is untrusted text and goes through `oneLine` like the
 *       criterion's text does
 *   (g) a created PR carries the issue's WHOLE title: never cut, no `…`, no
 *       markdown escape
 *   (r) the review line: the commit the latest completed lens review covered
 *       beside the head published, `stale (head-moved)` when they differ, read by
 *       the step off the review ledger
 */

import { publishBody, refreshPublishBody } from "../src/lean/publish-body.ts";
import type { PublishBodyInput } from "../src/lean/publish-body.ts";
import type { PiSpec } from "../src/lean/spec.ts";
import { fenceText, oneLine } from "../src/lean/text-fence.ts";
import { ROOTS, runPublish } from "./lib/lean-publish-fixture.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

/** Body lines, for the assertions that must be about a LINE, not a substring. */
function lines(body: string): string[] {
  return body.split("\n");
}

/**
 * The line an injected heading must NOT become. Inside a ` ```text ` fence a
 * `### INJ` is inert; what the renderer must refuse is the heading standing
 * UNFENCED, where it becomes a section a reader trusts.
 */
function unfenced(ls: string[], heading: string): boolean {
  let open = false;
  for (const l of ls) {
    if (/^```/.test(l)) {
      open = !open;
      continue;
    }
    if (!open && l === heading) return true;
  }
  return false;
}

/**
 * A path the body prints: the brief's print filter, applied verbatim. No
 * whitespace (a space would sit inside a table cell), no shell or markdown
 * metacharacter, no newline that could end the row.
 */
/** A minimal contract with one criterion of the given kind. */
function spec(verify: "test" | "command" | "manual", id = "AC1"): PiSpec {
  return { problem: "p", size: "S", criteria: [{ id, text: "t", verify }] };
}

/** A body built from a record, with every optional field defaulted away. */
function bodyOf(o: Omit<Partial<PublishBodyInput>, "spec"> & { spec: PiSpec }): string {
  return publishBody({
    issue: 1,
    // Required in the input type; with no green gate, each test row says no
    // test is known to hold the criterion.
    draft: false,
    version: "1.2.3",
    models: {},
    baseSha: "a".repeat(40),
    head: "b".repeat(40),
    ...o,
  });
}

// ------------------------------------------------------ (a) text-fence's guarantees
{
  const fenceOnly: unknown[] = [];
  assert(fenceText("a\nb", 100).startsWith("```text\n"), "fenceText opens a text fence");
  // A clip is now LOUD. The old expectation — `…` and nothing else — is the
  // defect: a reader of a 20 KB findings block cannot tell "that is all there
  // was" from "the rest was cut off", and this block is one the lens reviewer is
  // told to weigh as evidence. `…` stays (it marks the cut in the payload itself)
  // and now rides with a line naming the bound that produced it.
  assert(
    fenceText("x".repeat(20), 5) === "```text\nxxxxx…\n[truncated at 5 characters]\n```",
    "fenceText clips with an ellipsis AND says so inside the fence, with the bound",
  );
  assert(!fenceText("```` evil", 100).includes("````"), "fenceText neutralises a run of backticks");
  assert(oneLine("a\n### b\tc", 50) === "a ### b c", "oneLine flattens every control character");
  assert(
    oneLine("a\u2028b\u2029c\u0085d", 50) === "a b c d",
    "oneLine flattens the Unicode line separators U+2028/U+2029/U+0085, which are not \\p{Cc}",
  );
  assert(
    fenceText("a\u2028b\nc", 100) === "```text\na b\nc\n```",
    "fenceText flattens U+2028 but keeps the newlines a fence is allowed to hold",
  );
  assert(oneLine("a|b", 50) === "a\\|b", "oneLine escapes a pipe so a row cannot gain a column");
  assert(oneLine("a".repeat(20), 5).endsWith("…"), "oneLine clips");
  assert(fenceOnly.length === 0, "the fence cases need no fixture — they are pure");
}

// ----------------------------------------------------- (c) column order / result cell
{
  const body = bodyOf({
    spec: spec("command"),
    draft: true,
  });
  const row = lines(body)[6] ?? "";
  assert(
    row.startsWith("| AC1 | t | command |") &&
      row.endsWith("| not executed (command) |"),
    `publishBody renders the row in the promised column order, and never calls an unrun command criterion green (${JSON.stringify(row)})`,
  );
  assert(
    !body.includes("| command | green |") && !body.includes("| command | red |"),
    "publishBody does not borrow the gate's verdict for a command criterion it never executed",
  );
  assert(
    body.includes("- pi-rukas 1.2.3") && body.includes(`- base \`${"a".repeat(40)}\``),
    "publishBody stamps the version and the base sha",
  );
  assert(body.includes("- draft:"), "a draft body says why it is a draft");
}

// ------------------------------------------------------------- (c2) a manual criterion
{
  const manual = lines(bodyOf({ spec: spec("manual") }))[6] ?? "";
  assert(manual.includes("manual"), "a manual criterion asks for a human");
}

// ------------------------------------------- (c3) test-gate status and the ready refresh
{
  const head = "b".repeat(40);
  const unknown = lines(bodyOf({ spec: spec("test"), draft: true }))[6] ?? "";
  assert(
    unknown.endsWith("| no test is known to hold it |"),
    `a test criterion without a green gate says no test is known to hold it (${unknown})`,
  );
  const ready = bodyOf({
    spec: spec("test"),
    draft: true,
    testGateGreenAt: head,
    verified: { head, gate: "direct gate", checks: ["project tests"] },
  });
  assert(
    ready.includes(`| test | test gate green at \`${head}\` |`) &&
      ready.includes(`- head: verified \`${head}\` — gate: direct gate`) &&
      ready.includes("- checks: project tests") &&
      !/\bdraft\b|not verified/i.test(ready),
    "a verified body names its head, gate and checks without draft wording",
  );
  const quoted = bodyOf({
    spec: {
      problem: "p",
      size: "S",
      criteria: [
        { id: "AC1", text: "no draft or not verified wording", verify: "test" },
      ],
    },
    draft: true,
    verified: { head, gate: "direct gate", checks: ["project tests"] },
  });
  assert(
    quoted.includes("- head: verified") && quoted.includes("no draft or not verified wording"),
    "quoted criterion wording does not make a verified body refuse to render",
  );
  const original = bodyOf({
    spec: spec("test"),
    draft: true,
    notConfigured: true,
    specBlock: "host block",
  });
  const refreshed = refreshPublishBody({
    body: original,
    spec: spec("test"),
    head,
    gate: {
      verdict: "green",
      verifiedHead: head,
      reason: "the project tests passed",
      legSeconds: { roster: 1, full: 2 },
      roster: { total: 1, failed: 0, baseVersionRed: 0, editedFiles: [], passed: 1 },
    },
    gateName: "direct gate",
  });
  assert(
    refreshed.includes(`| test | test gate green at \`${head}\` |`) &&
      refreshed.includes(`- head: verified \`${head}\` — gate: direct gate`) &&
      refreshed.includes("project tests") &&
      refreshed.includes("verify.full") &&
      refreshed.includes("host block") &&
      !/\bdraft\b|not verified/i.test(refreshed),
    "refreshing a ready body updates the generated rows and keeps the host block",
  );

  const withAttemptHead = bodyOf({
    spec: spec("test"),
    draft: true,
    ready: ["- head: an attempt note, not the verified head"],
  });
  const refresh = (body: string, gate = {
    verdict: "green" as const,
    verifiedHead: head,
    reason: "the project tests passed",
    roster: { total: 1, failed: 0, baseVersionRed: 0, editedFiles: [], passed: 1 },
  }) =>
    refreshPublishBody({ body, spec: spec("test"), head, gate, gateName: "direct gate", issue: 1 });
  assert(
    refresh(withAttemptHead).includes("- head: an attempt note, not the verified head"),
    "an attempts row that starts with head is not mistaken for the generated head line",
  );
  for (const body of ["", "an intentional host description"]) {
    const rebuilt = refresh(body);
    assert(
      rebuilt.includes("## Acceptance criteria") &&
        rebuilt.includes(`verified \`${head}\``) &&
        rebuilt.includes(body) &&
        !/\bdraft\b|not verified/i.test(rebuilt),
      `a reused body is rebuilt with the verified contract and host text preserved (${JSON.stringify(body)})`,
    );
  }
  let hostDraftRefused = false;
  try {
    refresh(bodyOf({ spec: spec("test"), draft: true, specBlock: "host block\n- draft: old" }));
  } catch {
    hostDraftRefused = true;
  }
  assert(hostDraftRefused, "draft wording in a host block cannot survive a ready write");
  const withoutRoster = refreshPublishBody({
    body: original,
    spec: spec("test"),
    head,
    gate: { verdict: "green", verifiedHead: head, reason: "a review-only green" },
    gateName: "review gate",
  });
  assert(
    withoutRoster.includes("| test | no test is known to hold it |") &&
      !withoutRoster.includes("test gate green at"),
    "a green review gate without test-roster evidence does not colour a test row green",
  );
}

// -------------------------------------------------- (e) a criterion id is untrusted too
{
  const idBody = bodyOf({
    spec: spec("test", "AC\n### X|y"),
  });
  assert(
    !unfenced(lines(idBody), "### X|y") && idBody.includes("| AC ### X\\|y |"),
    "a criterion id is flattened like every other untrusted field, never printed raw",
  );
}

// --------------------- (g) the PR title is the whole issue title
{
  const title =
    "lean publish titles a created PR with the issue's whole title | never cut at seventy-two characters";
  const r = await runPublish({ issue: 434, issueTitle: title });
  const got = r.forge.prCreateCalls[0]?.title;
  assert(
    got === `work-lean #434: ${title}`,
    `(g) a ${title.length}-char issue title reaches the PR title whole (got ${got ?? r.threw?.message})`,
  );
}

// --------------------- (r) the reviewed commit beside the head
{
  const head = "b".repeat(40);
  const reviewLine = (b: string) => lines(b).find((l) => l.startsWith("- review:"));
  assert(
    reviewLine(bodyOf({ spec: spec("test"), reviewedHead: head })) ===
      `- review: reviewed \`${head}\`, head \`${head}\``,
    "(r) a review of the published head prints both shas and no stale mark",
  );
  const old = "c".repeat(40);
  assert(
    reviewLine(bodyOf({ spec: spec("test"), reviewedHead: old })) ===
      `- review: reviewed \`${old}\`, head \`${head}\` — **stale** (head-moved)`,
    "(r) a review of another commit is marked stale with the binding's head-moved word",
  );
  assert(
    reviewLine(bodyOf({ spec: spec("test") })) ===
      `- review: no lens review on file, head \`${head}\``,
    "(r) no review on file says so rather than leaving the line out",
  );
  assert(
    reviewLine(bodyOf({ spec: spec("test"), reviewedHead: "main" })) ===
      `- review: no lens review on file, head \`${head}\``,
    "(r) a reviewed head that is not a full sha is never printed as one",
  );
}

// --------------------- (r2) the step reads the reviewed head off the review ledger
{
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const pathMod = await import("node:path");
  const dir = mkdtempSync(pathMod.join(tmpdir(), "lean-publish-ledger-"));
  ROOTS.push(dir);
  const file = pathMod.join(dir, "review-ledger.json");
  const old = "c".repeat(40);
  const row = (o: Record<string, unknown>) => ({
    branch: "lean/issue-436",
    kind: "lens",
    patchId: "p",
    passed: true,
    detail: "APPROVED",
    ...o,
  });
  writeFileSync(
    file,
    JSON.stringify({
      entries: [
        row({ at: 1, headSha: old }),
        // A newer round that reviewed nothing must not stand in for the review.
        row({ at: 2, detail: "REVIEW_INCOMPLETE", passed: false, headSha: "d".repeat(40) }),
        row({ at: 3, branch: "lean/issue-999", headSha: "e".repeat(40) }),
      ],
    }),
  );
  const prev = process.env.PI_ENSEMBLE_REVIEW_LEDGER_FILE;
  process.env.PI_ENSEMBLE_REVIEW_LEDGER_FILE = file;
  try {
    const r = await runPublish({ issue: 436 });
    const line = lines(r.body).find((l) => l.startsWith("- review:"));
    assert(
      line === `- review: reviewed \`${old}\`, head \`${r.head}\` — **stale** (head-moved)`,
      `(r2) publish prints the branch's last completed lens review beside the pushed head (got ${line ?? r.threw?.message})`,
    );
  } finally {
    if (prev === undefined) delete process.env.PI_ENSEMBLE_REVIEW_LEDGER_FILE;
    else process.env.PI_ENSEMBLE_REVIEW_LEDGER_FILE = prev;
  }
}

for (const dir of ROOTS) {
  try {
    (await import("node:fs")).rmSync(dir, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
}
process.exit(exit);
