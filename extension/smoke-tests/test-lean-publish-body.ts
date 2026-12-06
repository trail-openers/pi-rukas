#!/usr/bin/env bun
/**
 * lean/publish-body — the PR description the publish step opens with.
 *
 * Split out of `test-lean-publish.ts` along the seam the module already has:
 * that file drives the STEP (real repo, real push, fake forge) and this one
 * drives the RENDERER — every assertion here is about the bytes of a body built
 * from a given record, with no git and no forge in the room. The two files
 * share `lib/lean-publish-fixture.ts`, so the cases that need the step's own
 * output (which head a body may print, which rows a verdict colours) run
 * against the same real repo there.
 *
 *   (a) text-fence's two guarantees: a fence opens and clips; `oneLine` flattens
 *       every control character and escapes the pipe that would open a column
 *   (c) column order, and the honest result cell for each `verify` kind — a
 *       `command` criterion is NEVER the gate's verdict — it prints `passed
 *       (command)` only for a criterion the gate recorded as executed, and
 *       `not executed (command)` for one it did not
 *   (d) `verifiedHead` is a green verdict's claim: a red body prints its reason
 *       and says "not verified", never a head
 *   (e) a criterion id is untrusted text and goes through `oneLine` like the
 *       criterion's text does
 *   (g) a created PR carries the issue's WHOLE title: never cut, no `…`, no
 *       markdown escape
 */

import { publishBody } from "../src/lean/publish-body.ts";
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
    // Required in the input type, and the value every call here means: a run
    // that never reached a verdict, so each row reads "not run".
    verifyKind: undefined,
    draft: false,
    version: "1.2.3",
    models: {},
    baseSha: "a".repeat(40),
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
    verifyKind: "red",
    verifyReason: "tail",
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

// ------------------------------------ (c2) the result cell per verify kind, and manual
{
  const greenTest = lines(bodyOf({ spec: spec("test"), verifyKind: "green" }))[6] ?? "";
  const redTest = lines(bodyOf({ spec: spec("test"), verifyKind: "red" }))[6] ?? "";
  const noVerdict = lines(bodyOf({ spec: spec("test") }))[6] ?? "";
  const manual = lines(bodyOf({ spec: spec("manual"), verifyKind: "green" }))[6] ?? "";
  assert(greenTest.endsWith("| green |"), "a test criterion under a green reads green");
  assert(redTest.endsWith("| red |"), "a test criterion under a red reads red");
  assert(noVerdict.endsWith("| not run |"), "with no verdict the row says not run, not green");
  assert(
    manual.endsWith("| manual — needs a human |"),
    "a manual criterion asks for a human even under a green",
  );
}

// ------------------------------------------------- (d) verifiedHead is a green's claim
{
  // The renderer's half: given no head it says so rather than printing nothing,
  // and still prints the red reason. The caller's half (a red run hands in no
  // `verifiedHead` at all) is pinned end-to-end below, against the real step.
  const RED_TAIL = "the assertion at line 4 failed";
  const headSha = "b".repeat(40);
  const redBody = bodyOf({ spec: spec("test"), verifyKind: "red", verifyReason: RED_TAIL });
  assert(
    redBody.includes("not verified (draft)") && redBody.includes(RED_TAIL),
    "a renderer given no verified head says so rather than printing nothing",
  );
  const greenBody = bodyOf({
    spec: spec("test"),
    verifyKind: "green",
    verifiedHead: headSha,
  });
  assert(greenBody.includes(`\`${headSha}\``), "a green verdict prints the head it judged");

  const redRun = await runPublish({ issue: 432, verify: { kind: "red", reason: RED_TAIL } });
  assert(
    redRun.outcome?.kind === "ok",
    `(d) a red run publishes as a draft (got ${redRun.threw?.message})`,
  );
  assert(
    !lines(redRun.body).some((l) => l.startsWith("- head:") && l.includes(redRun.head)) &&
      redRun.body.includes(RED_TAIL),
    `(d) a red body prints its reason but no verified head (${lines(redRun.body).find((l) => l.startsWith("- head:"))})`,
  );
  const greenRun = await runPublish({ issue: 433, verify: { kind: "green" } });
  assert(
    lines(greenRun.body).some((l) => l.startsWith("- head:") && l.includes(greenRun.head)),
    `(d) a green body prints the head its verdict judged (${lines(greenRun.body).find((l) => l.startsWith("- head:"))})`,
  );
}

// -------------------------------------------------- (e) a criterion id is untrusted too
{
  const idBody = bodyOf({
    spec: spec("test", "AC\n### X|y"),
    verifyKind: "green",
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
  const r = await runPublish({ issue: 434, verify: { kind: "green" }, issueTitle: title });
  const got = r.forge.prCreateCalls[0]?.title;
  assert(
    got === `work-lean #434: ${title}`,
    `(g) a ${title.length}-char issue title reaches the PR title whole (got ${got ?? r.threw?.message})`,
  );
}

for (const dir of ROOTS) {
  try {
    (await import("node:fs")).rmSync(dir, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
}
process.exit(exit);
